-- Spec 17 — Review 04.10.2026, Befund S1 (references/review-spec17-2026-10-04.md)
--
-- Die Angaben des **Ausstellers** (Name, Anschrift, USt-IdNr., Steuernummer,
-- IBAN — § 14 Abs. 4 Nr. 1 und 2 UStG) standen nur im Lieferanten-Stammsatz.
-- Der wird beim ersten Beleg angelegt, danach nicht ueberschrieben und bleibt
-- fuer Mitglieder pflegbar. Folgen: Nach dem Export liessen sich die
-- Ausstellerangaben eines Belegs nachtraeglich aendern (Anzeige und
-- Buchungstext zeigten den neuen Stand), und eine neue IBAN auf einer
-- Rechnung stand nirgends in der Datenbank.
--
-- Umsetzung:
--   1  Snapshot am Beleg (`supplier_*`, analog zu `buyer_*`), geschrieben von
--      `persist_incoming_invoice` aus derselben Quelle wie der uebrige Inhalt.
--      Der Guard aus Spec 17/20 behandelt jede Spalte ausser dem Status als
--      Inhalt; die Spaltenrechte aus Review Spec 18 (D1a) lassen Nutzer sie
--      nicht schreiben. Damit gilt fuer den Snapshot dieselbe
--      Unveraenderbarkeit wie fuer Betraege und Positionen.
--   2  Der Abgleich Datei ↔ Datenbank (Review Spec 18, D1b) vergleicht den
--      Snapshot mit.
--   3  `suppliers.supplier_key` ist unveraenderbar: Er verbindet Stammsatz,
--      Beleg (`incoming_invoices.supplier_key`) und Duplikatpruefung.
--   4  Neue Befundart `supplier_mismatch` fuer die Pruefstufe (Spec 20):
--      Weicht die IBAN der Rechnung vom Stammsatz ab, entsteht eine
--      quittierbare Warnung (`supplier_iban_changed`) — die Freigabe verlangt
--      ihre Quittierung.
--
-- Altbestand: kein Nachtragen aus dem Stammsatz. Dessen heutiger Stand ist
-- nicht, was auf dem Beleg stand; ihn als Snapshot einzutragen, haette genau
-- die Vermischung festgeschrieben, die S1 beschreibt. Ohne Snapshot zeigt die
-- Oberflaeche den Stammsatz und sagt das dazu.

alter type public.incoming_finding_type add value if not exists 'supplier_mismatch';

-- ============================================================================
-- 1 — Snapshot am Beleg
-- ============================================================================
-- Grenzen wie in `suppliers` (Spec 17).
alter table public.incoming_invoices
  add column supplier_name          text check (char_length(supplier_name) between 1 and 200),
  add column supplier_address_line1 text check (char_length(supplier_address_line1) <= 200),
  add column supplier_address_line2 text check (char_length(supplier_address_line2) <= 200),
  add column supplier_postal_code   text check (char_length(supplier_postal_code) <= 20),
  add column supplier_city          text check (char_length(supplier_city) <= 100),
  add column supplier_country_code  char(2) check (supplier_country_code ~ '^[A-Z]{2}$'),
  add column supplier_vat_id        text check (char_length(supplier_vat_id) <= 30),     -- BT-31
  add column supplier_tax_number    text check (char_length(supplier_tax_number) <= 30), -- BT-32
  add column supplier_iban          text check (char_length(supplier_iban) <= 34);       -- BT-84

comment on column public.incoming_invoices.supplier_name is
  'Review Spec 17 (S1): Ausstellerangaben, wie sie auf dem Beleg stehen. Unveraenderbar wie der uebrige Inhalt; der Stammsatz in suppliers bleibt davon getrennt pflegbar.';

-- ============================================================================
-- 2 — Einlesen schreibt den Snapshot
-- ============================================================================
-- Unveraendert aus 20261004200000 bis auf die Snapshot-Spalten; sie kommen
-- mit `p_invoice` (toPersistPayload), nicht aus dem Stammsatz.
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
       supplier_name, supplier_address_line1, supplier_address_line2, supplier_postal_code,
       supplier_city, supplier_country_code, supplier_vat_id, supplier_tax_number, supplier_iban,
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
           r.supplier_name, r.supplier_address_line1, r.supplier_address_line2, r.supplier_postal_code,
           r.supplier_city, r.supplier_country_code, r.supplier_vat_id, r.supplier_tax_number, r.supplier_iban,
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

  -- Review Spec 22 (L1): Die Verknuepfung Job ↔ Beleg setzt nur diese
  -- Funktion, einmal, unter der Marke `incoming.linking_job`.
  perform set_config('incoming.linking_job', p_job_id::text, true);
  update public.import_jobs
     set status              = 'extracted',
         incoming_invoice_id = v_invoice,
         error_text          = null,
         error_code          = null
   where id = p_job_id;
  perform set_config('incoming.linking_job', '', true);

  return jsonb_build_object('status', 'created', 'invoiceId', v_invoice);
end;
$$;

-- ============================================================================
-- 3 — Abgleich Datei ↔ Datenbank mit Snapshot
-- ============================================================================
-- Unveraendert aus 20261004140000 bis auf die Snapshot-Spalten im Vergleich.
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
        v_source.document_rounding_amount,  v_source.document_allowance_charges,
        v_source.supplier_name,             v_source.supplier_address_line1,   v_source.supplier_address_line2,
        v_source.supplier_postal_code,      v_source.supplier_city,            v_source.supplier_country_code,
        v_source.supplier_vat_id,           v_source.supplier_tax_number,      v_source.supplier_iban)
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
        v_invoice.document_rounding_amount,  v_invoice.document_allowance_charges,
        v_invoice.supplier_name,             v_invoice.supplier_address_line1,   v_invoice.supplier_address_line2,
        v_invoice.supplier_postal_code,      v_invoice.supplier_city,            v_invoice.supplier_country_code,
        v_invoice.supplier_vat_id,           v_invoice.supplier_tax_number,      v_invoice.supplier_iban)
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

-- ============================================================================
-- 4 — Pruefstufe: Befundart `supplier_mismatch`
-- ============================================================================
-- Unveraendert aus 20261002120000 bis auf die Liste der eigenen Befundarten.
create or replace function public.apply_incoming_checks(
  p_invoice_id      uuid,
  p_findings        jsonb,
  p_duplicate_of_id uuid,
  p_gate_token      text
)
returns public.incoming_invoice_status
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.incoming_invoices;
  v_target  public.incoming_invoice_status;
  v_holder  uuid;
  v_constraint text;
begin
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  select * into v_invoice
    from public.incoming_invoices
   where id = p_invoice_id
   for update;

  -- Unbekannt und fremd sind dieselbe Antwort: Die Funktion verraet nicht,
  -- welche Belege es in anderen Mandanten gibt. `auth.uid()` ist NULL fuer den
  -- Worker (service_role, Spec 19) — der hat keinen Mandanten, sondern einen Job.
  if v_invoice.id is null
     or (auth.uid() is not null and not private.is_member(v_invoice.organization_id)) then
    raise exception 'apply_incoming_checks: Beleg nicht gefunden'
      using errcode = '42501';
  end if;

  if v_invoice.status not in ('extracted', 'checked', 'needs_review') then
    raise exception 'apply_incoming_checks: ein Beleg im Status % wird nicht geprueft', v_invoice.status
      using errcode = '42501';
  end if;

  if p_findings is null or jsonb_typeof(p_findings) <> 'array' then
    raise exception 'apply_incoming_checks: p_findings muss ein Array sein'
      using errcode = '22023';
  end if;

  if jsonb_array_length(p_findings) > 2000 then
    raise exception 'apply_incoming_checks: zu viele Befunde'
      using errcode = '22023';
  end if;

  -- Nur die eigenen Arten. `validation` (18) und `po_mismatch` (21) gehoeren
  -- anderen Stufen; ueber diesen Weg darf weder einer entstehen noch einer
  -- verschwinden.
  if exists (
    select 1 from jsonb_to_recordset(p_findings) as f(type text)
     where f.type is null or f.type not in ('duplicate', 'missing_field', 'calc_mismatch', 'supplier_mismatch')
  ) then
    raise exception 'apply_incoming_checks: unzulaessige Befundart'
      using errcode = '22023';
  end if;

  -- --- Befunde ersetzen ----------------------------------------------------
  -- Entfernt wird, was nicht mehr zutrifft; was unveraendert zutrifft, bleibt
  -- dieselbe Zeile — samt Quittung. Ein zweiter Lauf ohne Aenderung am Beleg
  -- aendert damit nichts.
  delete from public.incoming_invoice_findings x
   where x.incoming_invoice_id = p_invoice_id
     and x.finding_type in ('duplicate', 'missing_field', 'calc_mismatch', 'supplier_mismatch')
     and not exists (
       select 1
         from jsonb_to_recordset(p_findings) as f(
                type text, severity text, code text,
                "fieldPath" text, "legalBasis" text, "relatedInvoiceId" uuid)
        where f.type = x.finding_type::text
          and f.severity = x.severity::text
          and f.code = x.code
          and f."fieldPath" is not distinct from x.field_path
          and f."legalBasis" is not distinct from x.legal_basis
          and f."relatedInvoiceId" is not distinct from x.related_incoming_invoice_id
     );

  insert into public.incoming_invoice_findings
    (incoming_invoice_id, organization_id, finding_type, severity, code,
     field_path, legal_basis, related_incoming_invoice_id)
  select p_invoice_id, v_invoice.organization_id,
         f.type::public.incoming_finding_type,
         f.severity::public.incoming_finding_severity,
         f.code, f."fieldPath", f."legalBasis", f."relatedInvoiceId"
    from jsonb_to_recordset(p_findings) as f(
           type text, severity text, code text,
           "fieldPath" text, "legalBasis" text, "relatedInvoiceId" uuid)
  on conflict do nothing;

  -- --- Status ableiten ------------------------------------------------------
  -- Aus **allen** Befunden, auch denen anderer Stufen: Ein KoSIT-Fehler (18)
  -- ist genauso ein Grund hinzusehen wie ein Rechenfehler.
  v_target := case
    when p_duplicate_of_id is not null
      or exists (
           select 1 from public.incoming_invoice_findings f
            where f.incoming_invoice_id = p_invoice_id
              and (f.severity = 'error'
                   or (f.finding_type = 'duplicate' and f.severity = 'warning'))
         )
    then 'needs_review'::public.incoming_invoice_status
    else 'checked'::public.incoming_invoice_status
  end;

  perform set_config('incoming.applying_checks', p_invoice_id::text, true);

  begin
    update public.incoming_invoices
       set status          = v_target,
           duplicate_of_id = p_duplicate_of_id,
           checks_stale    = false,
           checked_at      = now()
     where id = p_invoice_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint is distinct from 'incoming_invoices_business_key_uq' then
      raise;
    end if;

    -- Verlorener Wettlauf: Ein anderer Lauf hat denselben Beleg zwischen
    -- Abfrage der Kandidaten und diesem Update zum Original gemacht. Kein 500,
    -- sondern das Ergebnis, das der Lauf mit aktuellen Kandidaten gehabt haette.
    select i.id into v_holder
      from public.incoming_invoices i
     where i.organization_id = v_invoice.organization_id
       and i.supplier_key = v_invoice.supplier_key
       and i.external_number_normalized = v_invoice.external_number_normalized
       and i.status in ('checked', 'needs_review', 'approved', 'exported')
       and i.duplicate_of_id is null
       and i.id <> p_invoice_id;

    insert into public.incoming_invoice_findings
      (incoming_invoice_id, organization_id, finding_type, severity, code,
       field_path, related_incoming_invoice_id)
    values
      (p_invoice_id, v_invoice.organization_id, 'duplicate', 'error',
       'duplicate_external_number', 'externalNumber', v_holder)
    on conflict do nothing;

    v_target := 'needs_review';

    update public.incoming_invoices
       set status          = v_target,
           duplicate_of_id = v_holder,
           checks_stale    = false,
           checked_at      = now()
     where id = p_invoice_id;
  end;

  perform set_config('incoming.applying_checks', '', true);

  return v_target;
end;
$$;

-- ============================================================================
-- 5 — Lieferantenschluessel unveraenderbar
-- ============================================================================
create or replace function private.guard_supplier_key()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.supplier_key is distinct from old.supplier_key then
    raise exception 'Der Lieferantenschluessel ist unveraenderbar' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger suppliers_key_guard
  before update on public.suppliers
  for each row execute function private.guard_supplier_key();

-- ============================================================================
-- 6 — PII-Inventar
-- ============================================================================
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','incoming_invoices','supplier_name','aufbewahren','Name des Ausstellers, wie auf dem Beleg (BT-27), § 14 Abs. 4 Nr. 1 UStG; § 147 Abs. 1 Nr. 1 AO.'),
('public','incoming_invoices','supplier_address_line1','aufbewahren','Anschrift des Ausstellers, wie auf dem Beleg (BT-35), § 14 Abs. 4 Nr. 1 UStG.'),
('public','incoming_invoices','supplier_address_line2','aufbewahren','Anschrift des Ausstellers, wie auf dem Beleg (BT-36), § 14 Abs. 4 Nr. 1 UStG.'),
('public','incoming_invoices','supplier_postal_code','aufbewahren','Postleitzahl des Ausstellers, wie auf dem Beleg (BT-38), § 14 Abs. 4 Nr. 1 UStG.'),
('public','incoming_invoices','supplier_city','aufbewahren','Ort des Ausstellers, wie auf dem Beleg (BT-37), § 14 Abs. 4 Nr. 1 UStG.'),
('public','incoming_invoices','supplier_country_code','aufbewahren','Land des Ausstellers, wie auf dem Beleg (BT-40).'),
('public','incoming_invoices','supplier_vat_id','aufbewahren','USt-IdNr. des Ausstellers, wie auf dem Beleg (BT-31), § 14 Abs. 4 Nr. 2 UStG.'),
('public','incoming_invoices','supplier_tax_number','aufbewahren','Steuernummer des Ausstellers, wie auf dem Beleg (BT-32), § 14 Abs. 4 Nr. 2 UStG.'),
('public','incoming_invoices','supplier_iban','aufbewahren','Bankverbindung des Ausstellers, wie auf dem Beleg (BT-84); Abgleich mit dem Stammsatz (Betrugspraevention). § 147 Abs. 1 Nr. 1 AO.');
