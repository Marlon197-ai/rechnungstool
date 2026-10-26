-- Spec 19, Teil 2 — der Worker uebernimmt PDF-Eingangsrechnungen ohne XML
--
--   1  `import_jobs.worker_route`: Ob ein Eingangs-Job zum Worker darf. Setzt
--      nur der Serverpfad (`route_incoming_job_to_worker`, Gate
--      `incoming_checks`), einmal, nachdem er die Datei gelesen und keine
--      eingebettete XML gefunden hat. Ohne die Spalte entschiede ein
--      Wettlauf: Realtime meldet den Upload dem Worker in derselben Sekunde,
--      in der die Web-Stufe die Datei erst oeffnet — und eine ZUGFeRD-Datei
--      mit vollstaendiger XML wuerde als `pdf_llm` geschaetzt statt gelesen.
--      Das waere mehr als ein Umweg: `pdf_llm` ist im Review bearbeitbar,
--      das XML-Original nicht (Review Spec 18, D1b).
--   2  `claim_import_job` nimmt Eingangs-Jobs mit `worker_route = 'full'`.
--   3  Persistenz: Der Einfuegeteil von `persist_incoming_invoice` wandert in
--      `private.persist_incoming_rows`; zwei Einstiege rufen ihn.
--        - `persist_incoming_invoice` (Serverpfad, Gate, Status `parsing`)
--          wie bisher — nimmt aber keine `pdf_llm`-Belege mehr an.
--        - `persist_incoming_extraction` (nur `service_role`, wie
--          `claim_import_job`): Status `extracting`, Lease beim
--          aufrufenden Worker, nur `pdf_llm`. Kein Gate-Secret in der
--          Umgebung des Workers (Nutzerentscheidung 25.10.2026).
--
-- `lines_only` (ZUGFeRD MINIMUM/BASIC WL) ist bewusst noch kein Wert der
-- Spalte: Dort existiert der Beleg schon aus der XML, und wie LLM-Positionen
-- zum Abgleich Datei ↔ Datenbank (D1) stehen, ist eine eigene Entscheidung.

-- ============================================================================
-- 1 — Route
-- ============================================================================
alter table public.import_jobs
  add column worker_route text check (worker_route in ('full'));

comment on column public.import_jobs.worker_route is
  'Spec 19: Eingangs-Job darf zum Worker (full = ganze Extraktion per LLM). Setzt nur route_incoming_job_to_worker, einmal; fuer outgoing_draft immer null.';

create or replace function private.guard_import_job_worker_route()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_routing boolean := current_setting('incoming.routing_job', true) is not distinct from new.id::text;
begin
  if tg_op = 'INSERT' then
    if new.worker_route is not null then
      raise exception 'Import-Job: die Route zum Worker setzt nur die Web-Stufe'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if new.worker_route is not distinct from old.worker_route then
    return new;
  end if;

  if old.worker_route is null and v_routing and new.kind = 'incoming_invoice' then
    return new;
  end if;

  raise exception 'Import-Job: die Route zum Worker ist unveraenderbar'
    using errcode = '42501';
end;
$$;

revoke execute on function private.guard_import_job_worker_route() from public, anon, authenticated;

create trigger import_jobs_worker_route_guard
  before insert or update of worker_route on public.import_jobs
  for each row execute function private.guard_import_job_worker_route();

create or replace function public.route_incoming_job_to_worker(
  p_job_id     uuid,
  p_gate_token text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.import_jobs;
begin
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  select * into v_job
    from public.import_jobs
   where id = p_job_id
   for update;

  if v_job.id is null
     or auth.uid() is null
     or not private.is_member(v_job.organization_id)
     or private.account_locked() then
    raise exception 'route_incoming_job_to_worker: Job nicht gefunden' using errcode = '42501';
  end if;
  if v_job.kind <> 'incoming_invoice' or v_job.file_type <> 'pdf' then
    raise exception 'route_incoming_job_to_worker: nur PDF-Eingangsbelege' using errcode = '42501';
  end if;

  -- Idempotent: Die Stufe darf zweimal anstossen.
  if v_job.worker_route = 'full' then
    return;
  end if;

  if v_job.status <> 'uploaded' or v_job.incoming_invoice_id is not null then
    raise exception 'route_incoming_job_to_worker: Job steht auf %, erwartet uploaded', v_job.status
      using errcode = '42501';
  end if;

  perform set_config('incoming.routing_job', p_job_id::text, true);
  update public.import_jobs
     set worker_route = 'full',
         error_code   = null,
         error_text   = null
   where id = p_job_id;
  perform set_config('incoming.routing_job', '', true);
end;
$$;

comment on function public.route_incoming_job_to_worker(uuid, text) is
  'Spec 19: PDF-Eingangsbeleg ohne eingebettete XML an den Worker geben. Nur der Serverpfad (Gate incoming_checks), nur Mitglieder, nur aus uploaded.';

revoke execute on function public.route_incoming_job_to_worker(uuid, text) from public, anon;
grant execute on function public.route_incoming_job_to_worker(uuid, text) to authenticated;

-- ============================================================================
-- 2 — Claim
-- ============================================================================
create or replace function public.claim_import_job(
  p_job_id uuid,
  p_worker text,
  p_lease_seconds integer default 600
)
returns public.import_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.import_jobs;
begin
  if p_worker is null or length(trim(p_worker)) = 0 then
    raise exception 'claim_import_job: p_worker fehlt' using errcode = '22023';
  end if;

  update public.import_jobs j
     set status     = 'extracting',
         claimed_by = p_worker,
         claimed_at = now()
   where j.id = p_job_id
     and j.file_type = 'pdf'
     and (j.kind = 'outgoing_draft'
          or (j.kind = 'incoming_invoice' and j.worker_route = 'full'))
     and (
       j.status = 'uploaded'
       or (j.status = 'extracting'
           and j.claimed_at < now() - make_interval(secs => p_lease_seconds))
     )
  returning j.* into v_job;

  -- Kein Treffer heisst: schon vergeben, falsche Art, keine Route, falscher
  -- Typ oder falscher Zustand. Das ist die normale Antwort im Wettlauf.
  return v_job;
end;
$$;

comment on function public.claim_import_job(uuid, text, integer) is
  'guidelines 008: atomarer Claim eines PDF-Jobs mit Lease. Nur fuer den Worker (service_role). Ausgangsseite immer, Eingangsseite seit Spec 19 nur mit worker_route = full.';

revoke execute on function public.claim_import_job(uuid, text, integer) from public, anon, authenticated;
grant  execute on function public.claim_import_job(uuid, text, integer) to service_role;

-- ============================================================================
-- 3 — Persistenz
-- ============================================================================
-- Der Einfuegeteil, unveraendert aus 20261019120000. Aufrufer haben den Job
-- gesperrt (`for update`) und Mandant, Art und Status geprueft.
create or replace function private.persist_incoming_rows(
  p_job         public.import_jobs,
  p_file_sha256 text,
  p_supplier    jsonb,
  p_invoice     jsonb,
  p_lines       jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_supplier uuid;
  v_invoice  uuid;
  v_key      text := p_supplier ->> 'supplier_key';
begin
  if p_file_sha256 is null or p_file_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'persist_incoming_invoice: Hash fehlt oder ist ungueltig' using errcode = '22023';
  end if;
  -- Der Aufrufer bildet den Hash an den gespeicherten Bytes; er muss dem
  -- entsprechen, der beim Upload am Inhalt gebildet wurde.
  if p_job.file_sha256 is distinct from p_file_sha256 then
    raise exception 'persist_incoming_invoice: Datei weicht vom Upload ab' using errcode = '42501';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'persist_incoming_invoice: p_lines muss ein Array sein' using errcode = '22023';
  end if;

  select i.id into v_invoice
    from public.incoming_invoices i
   where i.organization_id = p_job.organization_id
     and i.file_sha256 = p_file_sha256;

  if v_invoice is not null then
    return jsonb_build_object('status', 'duplicate', 'invoiceId', v_invoice);
  end if;

  insert into public.suppliers
    (organization_id, supplier_key, name, address_line1, address_line2, postal_code,
     city, country_code, vat_id, tax_number, iban)
  select p_job.organization_id, v_key, s.name, s.address_line1, s.address_line2,
         s.postal_code, s.city, s.country_code, s.vat_id, s.tax_number, s.iban
    from jsonb_populate_record(null::public.suppliers, p_supplier) s
  on conflict (organization_id, supplier_key) do nothing
  returning id into v_supplier;

  if v_supplier is null then
    select id into v_supplier
      from public.suppliers
     where organization_id = p_job.organization_id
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
       file_sha256, profile_id, source_snapshot, field_confidence)
    select p_job.organization_id, v_supplier, 'extracted', r.source, r.document_type,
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
           p_file_sha256, r.profile_id,
           jsonb_build_object(
             'supplier', p_supplier,
             'invoice',  p_invoice - 'field_confidence',
             'lines',    p_lines),
           r.field_confidence
      from jsonb_populate_record(null::public.incoming_invoices, p_invoice) r
    returning id into v_invoice;
  exception when unique_violation then
    select i.id into v_invoice
      from public.incoming_invoices i
     where i.organization_id = p_job.organization_id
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
  select v_invoice, p_job.organization_id, l.position, l.article_number, l.order_line_reference,
         l.description, l.quantity, l.unit_code,
         l.unit_price, l.price_base_quantity, l.allowance_total, l.charge_total,
         l.tax_rate, l.tax_category, l.line_net
    from jsonb_populate_recordset(null::public.incoming_invoice_lines, p_lines) l;

  perform set_config('incoming.linking_job', p_job.id::text, true);
  update public.import_jobs
     set status              = 'extracted',
         incoming_invoice_id = v_invoice,
         error_text          = null,
         error_code          = null
   where id = p_job.id;
  perform set_config('incoming.linking_job', '', true);

  return jsonb_build_object('status', 'created', 'invoiceId', v_invoice);
end;
$$;

revoke execute on function private.persist_incoming_rows(public.import_jobs, text, jsonb, jsonb, jsonb)
  from public, anon, authenticated;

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
  v_job public.import_jobs;
begin
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  select * into v_job
    from public.import_jobs
   where id = p_job_id
   for update;

  if v_job.id is null
     or (auth.uid() is not null
         and (not private.is_member(v_job.organization_id) or private.account_locked())) then
    raise exception 'persist_incoming_invoice: Job nicht gefunden' using errcode = '42501';
  end if;
  if v_job.kind <> 'incoming_invoice' then
    raise exception 'persist_incoming_invoice: kein Eingangs-Job' using errcode = '42501';
  end if;

  if v_job.incoming_invoice_id is not null then
    return jsonb_build_object('status', 'created', 'invoiceId', v_job.incoming_invoice_id);
  end if;

  if v_job.status <> 'parsing' then
    raise exception 'persist_incoming_invoice: Job steht auf %, erwartet parsing', v_job.status
      using errcode = '42501';
  end if;
  -- Spec 19: Dieser Weg liest Dateien deterministisch. Ein geschaetzter Beleg
  -- kommt nur vom Worker — sonst liesse sich eine XML-Rechnung als `pdf_llm`
  -- ablegen und danach im Review frei bearbeiten.
  if coalesce(p_invoice ->> 'source', '') not in ('xrechnung_cii', 'xrechnung_ubl', 'zugferd') then
    raise exception 'persist_incoming_invoice: Quelle % gehoert nicht zu diesem Weg', p_invoice ->> 'source'
      using errcode = '42501';
  end if;

  return private.persist_incoming_rows(v_job, p_file_sha256, p_supplier, p_invoice, p_lines);
end;
$$;

revoke execute on function public.persist_incoming_invoice(uuid, text, jsonb, jsonb, jsonb, text) from public, anon;
grant execute on function public.persist_incoming_invoice(uuid, text, jsonb, jsonb, jsonb, text) to authenticated;

create or replace function public.persist_incoming_extraction(
  p_job_id      uuid,
  p_worker      text,
  p_file_sha256 text,
  p_supplier    jsonb,
  p_invoice     jsonb,
  p_lines       jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.import_jobs;
begin
  select * into v_job
    from public.import_jobs
   where id = p_job_id
   for update;

  if v_job.id is null
     or v_job.kind <> 'incoming_invoice'
     or v_job.worker_route is distinct from 'full' then
    raise exception 'persist_incoming_extraction: kein Eingangs-Job fuer den Worker' using errcode = '42501';
  end if;

  -- Idempotenz: Ein Lauf nach Lease-Ablauf findet den Beleg des ersten.
  if v_job.incoming_invoice_id is not null then
    return jsonb_build_object('status', 'created', 'invoiceId', v_job.incoming_invoice_id);
  end if;

  -- Die Lease gehoert dem Aufrufer. Ein Worker, dessen Lease abgelaufen und
  -- neu vergeben ist, schreibt nicht mehr — sonst stuende die langsamere
  -- Extraktion ueber der schnelleren.
  if v_job.status <> 'extracting' or v_job.claimed_by is distinct from p_worker then
    raise exception 'persist_incoming_extraction: Lease gehoert nicht diesem Worker' using errcode = '42501';
  end if;
  if p_invoice ->> 'source' is distinct from 'pdf_llm' then
    raise exception 'persist_incoming_extraction: nur pdf_llm' using errcode = '42501';
  end if;

  return private.persist_incoming_rows(v_job, p_file_sha256, p_supplier, p_invoice, p_lines);
end;
$$;

comment on function public.persist_incoming_extraction(uuid, text, text, jsonb, jsonb, jsonb) is
  'Spec 19: Ergebnis der LLM-Extraktion als Eingangsbeleg speichern. Nur fuer den Worker (service_role), nur mit eigener Lease, nur pdf_llm.';

revoke execute on function public.persist_incoming_extraction(uuid, text, text, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.persist_incoming_extraction(uuid, text, text, jsonb, jsonb, jsonb)
  to service_role;

-- ============================================================================
-- 4 — PII-Inventar
-- ============================================================================
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','import_jobs','worker_route','keine pii','Technische Route des Jobs (fester Wert).');
