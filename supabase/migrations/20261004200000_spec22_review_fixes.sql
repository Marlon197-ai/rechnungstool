-- Spec 22 — Review 04.10.2026, Befunde L1, L2, K2 (references/review-spec22-2026-10-04.md)
--
--   L1  Die Verknuepfung Upload-Job ↔ Beleg ist nach dem Anlegen unveraenderbar.
--       Bisher konnte ein Mitglied einen eigenen Job (mit untergeschobener
--       Datei) an einen freigegebenen Beleg haengen und den Original-Job loesen;
--       der Export haette die falsche Datei gepackt. Die Gegenpruefung des
--       Hashes im Exportlauf steht im Code (`datev/run.ts`).
--   L2  Kontierungs-Guard liest den Belegstatus mit Zeilensperre — eine
--       Aenderung waehrend eines laufenden Exports wartet und wird danach
--       abgewiesen, statt neben dem Lauf stehen zu bleiben.
--   K2  Kontierungen sind waehrend der Loesch-Karenz nicht loeschbar.

-- ============================================================================
-- L1 — Verknuepfung nur ueber persist_incoming_invoice
-- ============================================================================
create or replace function private.guard_import_job_invoice_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_linking boolean := current_setting('incoming.linking_job', true) is not distinct from new.id::text;
begin
  if tg_op = 'INSERT' then
    if new.incoming_invoice_id is not null and not v_linking then
      raise exception 'Import-Job: die Verknuepfung zum Beleg setzt nur das Einlesen'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if new.incoming_invoice_id is not distinct from old.incoming_invoice_id then
    return new;
  end if;

  -- Erstes Setzen durch die Persistenz.
  if old.incoming_invoice_id is null and v_linking then
    return new;
  end if;

  -- Loesen nur, wenn der Beleg selbst weggefallen ist (`on delete set null`,
  -- Verwerfen vor der ersten Pruefung, Review Spec 17 S3).
  if new.incoming_invoice_id is null and not exists (
    select 1 from public.incoming_invoices i where i.id = old.incoming_invoice_id
  ) then
    return new;
  end if;

  raise exception 'Import-Job: die Verknuepfung zum Beleg ist unveraenderbar'
    using errcode = '42501';
end;
$$;

create trigger import_jobs_invoice_link_guard
  before insert or update on public.import_jobs
  for each row execute function private.guard_import_job_invoice_link();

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
-- L2 — Kontierungs-Guard mit Zeilensperre
-- ============================================================================
create or replace function private.guard_incoming_invoice_accounts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.incoming_invoice_status;
begin
  -- `for share` kollidiert mit dem `for update` des Exportlaufs: Laeuft er,
  -- wartet diese Aenderung und liest danach den festgeschriebenen Status.
  select i.status into v_status
    from public.incoming_invoices i
   where i.id = coalesce(new.incoming_invoice_id, old.incoming_invoice_id)
     for share;

  if v_status = 'exported' then
    raise exception 'GoBD: die Kontierung einer exportierten Eingangsrechnung ist unveraenderbar'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  if tg_op = 'UPDATE' and (new.incoming_invoice_id <> old.incoming_invoice_id
                           or new.organization_id <> old.organization_id) then
    raise exception 'Kontierung: Beleg und Mandant sind unveraenderbar' using errcode = '42501';
  end if;

  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end;
$$;

-- ============================================================================
-- K2 — Kein Loeschen waehrend der Loesch-Karenz
-- ============================================================================
create policy supplier_accounts_delete_not_locked on public.supplier_accounts
  as restrictive for delete to authenticated
  using (not private.account_locked());
create policy incoming_invoice_accounts_delete_not_locked on public.incoming_invoice_accounts
  as restrictive for delete to authenticated
  using (not private.account_locked());
