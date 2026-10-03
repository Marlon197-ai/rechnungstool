-- Spec 18 — Review 04.10.2026, Befunde D1 und D2 (references/review-spec18-2026-10-04.md)
--
--   D2  persist_incoming_invoice nur noch aus dem Serverpfad (Gate), Hash
--       muss dem Upload entsprechen, file_sha256 am Job unveraenderbar
--   D1  Inhalt von Belegen und Positionen schreibt nur noch der Serverpfad
--       (Spaltenrechte); die Validierungsstufe haelt die gespeicherten Zeilen
--       gegen die frisch gelesene Datei (Befund stored_differs_from_source)

-- ============================================================================
-- D2 — persist_incoming_invoice mit Gate
-- ============================================================================
drop function public.persist_incoming_invoice(uuid, text, jsonb, jsonb, jsonb);

create or replace function public.persist_incoming_invoice(
  p_job_id      uuid,
  p_file_sha256 text,
  p_supplier    jsonb,
  p_invoice     jsonb,
  p_lines       jsonb,
  p_gate_token  text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job      public.import_jobs;
  v_supplier uuid;
  v_invoice  uuid;
  v_key      text := p_supplier ->> 'supplier_key';
begin
  -- Review Spec 18, D2: Nur der Serverpfad speichert — er hat die Datei
  -- gelesen, deren Inhalt hier ankommt. Direkt ueber PostgREST liess sich
  -- sonst beliebiger Inhalt zu einem eigenen Job ablegen.
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  select * into v_job
    from public.import_jobs
   where id = p_job_id
   for update;

  -- SECURITY DEFINER laeuft an der RLS vorbei: Mandant und Sperre explizit.
  if v_job.id is null
     or (auth.uid() is not null
         and (not private.is_member(v_job.organization_id) or private.account_locked())) then
    raise exception 'persist_incoming_invoice: Job nicht gefunden' using errcode = '42501';
  end if;
  if v_job.kind <> 'incoming_invoice' then
    raise exception 'persist_incoming_invoice: kein Eingangs-Job' using errcode = '42501';
  end if;

  -- Idempotenz: Der zweite Aufruf derselben Stufe liefert denselben Beleg.
  if v_job.incoming_invoice_id is not null then
    return jsonb_build_object('status', 'created', 'invoiceId', v_job.incoming_invoice_id);
  end if;

  if v_job.status <> 'parsing' then
    raise exception 'persist_incoming_invoice: Job steht auf %, erwartet parsing', v_job.status
      using errcode = '42501';
  end if;
  if p_file_sha256 is null or p_file_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'persist_incoming_invoice: Hash fehlt oder ist ungueltig' using errcode = '22023';
  end if;
  -- Der Server bildet den Hash an den gespeicherten Bytes; er muss dem
  -- entsprechen, der beim Upload am Inhalt gebildet wurde. Ein frei gewaehlter
  -- Hash (Duplikatpruefung umgehen, fremden Hash vorbelegen) faellt hier.
  if v_job.file_sha256 is distinct from p_file_sha256 then
    raise exception 'persist_incoming_invoice: Datei weicht vom Upload ab' using errcode = '42501';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'persist_incoming_invoice: p_lines muss ein Array sein' using errcode = '22023';
  end if;

  select i.id into v_invoice
    from public.incoming_invoices i
   where i.organization_id = v_job.organization_id
     and i.file_sha256 = p_file_sha256;

  if v_invoice is not null then
    return jsonb_build_object('status', 'duplicate', 'invoiceId', v_invoice);
  end if;

  -- Lieferant: anlegen oder wiederverwenden. Ein vorhandener Stammsatz wird
  -- nicht ueberschrieben — eine geaenderte Anschrift auf einem neuen Beleg ist
  -- kein Grund, die Angaben frueherer Belege still mitzuaendern.
  insert into public.suppliers
    (organization_id, supplier_key, name, address_line1, address_line2, postal_code,
     city, country_code, vat_id, tax_number, iban)
  select v_job.organization_id, v_key, s.name, s.address_line1, s.address_line2,
         s.postal_code, s.city, s.country_code, s.vat_id, s.tax_number, s.iban
    from jsonb_populate_record(null::public.suppliers, p_supplier) s
  on conflict (organization_id, supplier_key) do nothing
  returning id into v_supplier;

  if v_supplier is null then
    select id into v_supplier
      from public.suppliers
     where organization_id = v_job.organization_id
       and supplier_key = v_key;
  end if;

  begin
    insert into public.incoming_invoices
      (organization_id, supplier_id, status, source, document_type,
       external_number, external_number_normalized, supplier_key,
       issue_date, service_date, service_period_start, service_period_end,
       buyer_reference, purchase_order_reference, currency,
       document_line_total, document_tax_basis_total, document_tax_total,
       document_grand_total, document_due_payable, tax_breakdown,
       buyer_name, buyer_address_line1, buyer_address_line2, buyer_postal_code,
       buyer_city, buyer_country_code, buyer_vat_id,
       document_allowance_total, document_charge_total, document_prepaid_amount,
       document_rounding_amount, document_allowance_charges,
       file_sha256, profile_id)
    select v_job.organization_id, v_supplier, 'extracted', r.source, r.document_type,
           r.external_number, r.external_number_normalized, v_key,
           r.issue_date, r.service_date, r.service_period_start, r.service_period_end,
           r.buyer_reference, r.purchase_order_reference, r.currency,
           r.document_line_total, r.document_tax_basis_total, r.document_tax_total,
           r.document_grand_total, r.document_due_payable, r.tax_breakdown,
           r.buyer_name, r.buyer_address_line1, r.buyer_address_line2, r.buyer_postal_code,
           r.buyer_city, r.buyer_country_code, r.buyer_vat_id,
           r.document_allowance_total, r.document_charge_total, r.document_prepaid_amount,
           r.document_rounding_amount, r.document_allowance_charges,
           p_file_sha256, r.profile_id
      from jsonb_populate_record(null::public.incoming_invoices, p_invoice) r
    returning id into v_invoice;
  exception when unique_violation then
    -- Zwei gleichzeitige Stufen mit derselben Datei: der Verlierer verweist.
    select i.id into v_invoice
      from public.incoming_invoices i
     where i.organization_id = v_job.organization_id
       and i.file_sha256 = p_file_sha256;
    if v_invoice is null then
      raise;
    end if;
    return jsonb_build_object('status', 'duplicate', 'invoiceId', v_invoice);
  end;

  insert into public.incoming_invoice_lines
    (incoming_invoice_id, organization_id, position, article_number, order_line_reference,
     description, quantity, unit_code,
     unit_price, price_base_quantity, allowance_total, charge_total,
     tax_rate, tax_category, line_net)
  select v_invoice, v_job.organization_id, l.position, l.article_number, l.order_line_reference,
         l.description, l.quantity, l.unit_code,
         l.unit_price, l.price_base_quantity, l.allowance_total, l.charge_total,
         l.tax_rate, l.tax_category, l.line_net
    from jsonb_populate_recordset(null::public.incoming_invoice_lines, p_lines) l;

  update public.import_jobs
     set status              = 'extracted',
         incoming_invoice_id = v_invoice,
         error_text          = null,
         error_code          = null
   where id = p_job_id;

  return jsonb_build_object('status', 'created', 'invoiceId', v_invoice);
end;
$$;


comment on function public.persist_incoming_invoice(uuid, text, jsonb, jsonb, jsonb, text) is
  'Spec 18: legt Lieferant (falls neu), Eingangsbeleg und Positionen atomar an und verknuepft den Job. Idempotent je Job; bei gleicher Datei status=duplicate. Seit Review 04.10.2026 (D2) nur mit Gate-Secret (incoming_checks) und nur mit dem Hash des Uploads.';

revoke execute on function public.persist_incoming_invoice(uuid, text, jsonb, jsonb, jsonb, text) from public, anon;
grant  execute on function public.persist_incoming_invoice(uuid, text, jsonb, jsonb, jsonb, text) to authenticated, service_role;

-- Der Fingerabdruck des Uploads ist Nachweis: einmal gesetzt, nie geaendert.
create or replace function private.guard_import_job_hash()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.file_sha256 is not null and new.file_sha256 is distinct from old.file_sha256 then
    raise exception 'Import-Job: file_sha256 ist unveraenderbar' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger import_jobs_hash_guard
  before update on public.import_jobs
  for each row execute function private.guard_import_job_hash();

-- ============================================================================
-- D1a — Inhalt nur ueber den Serverpfad
-- ============================================================================
-- Bisher durfte `authenticated` Kopf und Positionen vor der Freigabe frei
-- aendern; die Pruefstufe prueft aber die Datei, nicht die Zeilen. Jetzt
-- schreibt Inhalt nur noch `persist_incoming_invoice` (Gate). Die App selbst
-- setzt nur Zustand und Entscheidung: Freigabe/Ablehnung (Spec 20) und die
-- manuelle Bestellzuordnung (Spec 21). `rejected_at/by` setzt der Trigger.
-- Korrekturen an LLM-Belegen (Spec 19) bekommen eine eigene RPC mit Gate.
revoke insert, update on public.incoming_invoices from authenticated;
grant update (status, rejection_reason, rejection_note, purchase_order_id, po_assignment)
  on public.incoming_invoices to authenticated;

revoke insert, update, delete on public.incoming_invoice_lines from authenticated;

-- ============================================================================
-- D1b — Gespeicherte Zeilen gegen die Datei halten
-- ============================================================================
drop function public.apply_incoming_validation(uuid, jsonb, text);

create or replace function public.apply_incoming_validation(
  p_invoice_id uuid,
  p_findings   jsonb,
  p_invoice    jsonb,
  p_lines      jsonb,
  p_gate_token text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.incoming_invoices;
  v_source  public.incoming_invoices;
  v_differs boolean;
begin
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  select * into v_invoice
    from public.incoming_invoices
   where id = p_invoice_id
   for update;

  if v_invoice.id is null
     or (auth.uid() is not null and not private.is_member(v_invoice.organization_id)) then
    raise exception 'apply_incoming_validation: Beleg nicht gefunden' using errcode = '42501';
  end if;

  if v_invoice.status not in ('extracted', 'checked', 'needs_review') then
    raise exception 'apply_incoming_validation: ein Beleg im Status % wird nicht validiert', v_invoice.status
      using errcode = '42501';
  end if;

  if p_findings is null or jsonb_typeof(p_findings) <> 'array' then
    raise exception 'apply_incoming_validation: p_findings muss ein Array sein' using errcode = '22023';
  end if;
  if jsonb_array_length(p_findings) > 500 then
    raise exception 'apply_incoming_validation: zu viele Befunde' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_findings) as f(type text)
     where f.type is distinct from 'validation'
  ) then
    raise exception 'apply_incoming_validation: unzulaessige Befundart' using errcode = '22023';
  end if;

  -- Review Spec 18, D1: Gespeicherte Zeilen gegen die frisch gelesene Datei.
  -- `p_invoice`/`p_lines` sind dieselbe Form, die `persist_incoming_invoice`
  -- bekommt (`toPersistPayload`); verglichen werden genau die Spalten, die
  -- jene Funktion aus der Datei schreibt. `numeric` vergleicht nach Wert
  -- (100 = 100.00), jsonb nach Inhalt.
  if p_invoice is null or jsonb_typeof(p_invoice) <> 'object'
     or p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'apply_incoming_validation: Quelle fehlt' using errcode = '22023';
  end if;

  v_source := jsonb_populate_record(null::public.incoming_invoices, p_invoice);

  v_differs :=
       (v_source.source,                    v_source.document_type,            v_source.external_number,
        v_source.external_number_normalized, v_source.issue_date,              v_source.service_date,
        v_source.service_period_start,      v_source.service_period_end,       v_source.buyer_reference,
        v_source.purchase_order_reference,  v_source.currency,                 v_source.document_line_total,
        v_source.document_tax_basis_total,  v_source.document_tax_total,       v_source.document_grand_total,
        v_source.document_due_payable,      v_source.tax_breakdown,            v_source.buyer_name,
        v_source.buyer_address_line1,       v_source.buyer_address_line2,      v_source.buyer_postal_code,
        v_source.buyer_city,                v_source.buyer_country_code,       v_source.buyer_vat_id,
        v_source.document_allowance_total,  v_source.document_charge_total,    v_source.document_prepaid_amount,
        v_source.document_rounding_amount,  v_source.document_allowance_charges)
    is distinct from
       (v_invoice.source,                    v_invoice.document_type,            v_invoice.external_number,
        v_invoice.external_number_normalized, v_invoice.issue_date,              v_invoice.service_date,
        v_invoice.service_period_start,      v_invoice.service_period_end,       v_invoice.buyer_reference,
        v_invoice.purchase_order_reference,  v_invoice.currency,                 v_invoice.document_line_total,
        v_invoice.document_tax_basis_total,  v_invoice.document_tax_total,       v_invoice.document_grand_total,
        v_invoice.document_due_payable,      v_invoice.tax_breakdown,            v_invoice.buyer_name,
        v_invoice.buyer_address_line1,       v_invoice.buyer_address_line2,      v_invoice.buyer_postal_code,
        v_invoice.buyer_city,                v_invoice.buyer_country_code,       v_invoice.buyer_vat_id,
        v_invoice.document_allowance_total,  v_invoice.document_charge_total,    v_invoice.document_prepaid_amount,
        v_invoice.document_rounding_amount,  v_invoice.document_allowance_charges)
    or exists (
      (select l.position, l.article_number, l.order_line_reference, l.description, l.quantity, l.unit_code,
              l.unit_price, l.price_base_quantity, l.allowance_total, l.charge_total,
              l.tax_rate, l.tax_category, l.line_net
         from jsonb_populate_recordset(null::public.incoming_invoice_lines, p_lines) l)
      except
      (select l.position, l.article_number, l.order_line_reference, l.description, l.quantity, l.unit_code,
              l.unit_price, l.price_base_quantity, l.allowance_total, l.charge_total,
              l.tax_rate, l.tax_category, l.line_net
         from public.incoming_invoice_lines l
        where l.incoming_invoice_id = p_invoice_id)
    )
    or exists (
      (select l.position, l.article_number, l.order_line_reference, l.description, l.quantity, l.unit_code,
              l.unit_price, l.price_base_quantity, l.allowance_total, l.charge_total,
              l.tax_rate, l.tax_category, l.line_net
         from public.incoming_invoice_lines l
        where l.incoming_invoice_id = p_invoice_id)
      except
      (select l.position, l.article_number, l.order_line_reference, l.description, l.quantity, l.unit_code,
              l.unit_price, l.price_base_quantity, l.allowance_total, l.charge_total,
              l.tax_rate, l.tax_category, l.line_net
         from jsonb_populate_recordset(null::public.incoming_invoice_lines, p_lines) l)
    );

  -- Ein `error` sperrt die Freigabe (Guard aus Spec 20) und bleibt stehen,
  -- solange die Abweichung besteht: Er gehoert zu den `validation`-Befunden,
  -- die jeder Lauf ersetzt.
  if v_differs then
    p_findings := p_findings || jsonb_build_array(jsonb_build_object(
      'type', 'validation', 'severity', 'error', 'code', 'stored_differs_from_source',
      'fieldPath', null, 'legalBasis', null));
  end if;

  delete from public.incoming_invoice_findings x
   where x.incoming_invoice_id = p_invoice_id
     and x.finding_type = 'validation'
     and not exists (
       select 1
         from jsonb_to_recordset(p_findings) as f(
                type text, severity text, code text, "fieldPath" text, "legalBasis" text)
        where f.severity = x.severity::text
          and f.code = x.code
          and f."fieldPath" is not distinct from x.field_path
          and f."legalBasis" is not distinct from x.legal_basis
     );

  insert into public.incoming_invoice_findings
    (incoming_invoice_id, organization_id, finding_type, severity, code, field_path, legal_basis)
  select p_invoice_id, v_invoice.organization_id, 'validation',
         f.severity::public.incoming_finding_severity, f.code, f."fieldPath", f."legalBasis"
    from jsonb_to_recordset(p_findings) as f(
           type text, severity text, code text, "fieldPath" text, "legalBasis" text)
  on conflict do nothing;

  -- Der Vermerk ist ein Pruefergebnis wie `checked_at`: Er laeuft unter
  -- derselben Kennung wie der Prueflauf aus Spec 20, damit der Guard ihn nicht
  -- als inhaltliche Aenderung liest und den Beleg als „veraltet geprueft"
  -- markiert.
  perform set_config('incoming.applying_checks', p_invoice_id::text, true);
  update public.incoming_invoices
     set validated_at = now()
   where id = p_invoice_id;
  perform set_config('incoming.applying_checks', '', true);
end;
$$;

comment on function public.apply_incoming_validation(uuid, jsonb, jsonb, jsonb, text) is
  'Spec 18: ersetzt die validation-Befunde eines Eingangsbelegs. Nur mit Gate-Secret (incoming_checks). Seit Review 04.10.2026 (D1) mit der frisch gelesenen Datei (p_invoice/p_lines): weichen die gespeicherten Zeilen ab, entsteht der Fehlerbefund stored_differs_from_source.';

revoke execute on function public.apply_incoming_validation(uuid, jsonb, jsonb, jsonb, text) from public, anon;
grant  execute on function public.apply_incoming_validation(uuid, jsonb, jsonb, jsonb, text) to authenticated, service_role;
