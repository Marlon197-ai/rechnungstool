-- Spec 21 — Eingang: Bestellungen & Abgleich (DB-Anteil)
--
-- Was nur die Datenbank zusichern kann:
--
--   1  Bestellungen und ihre Positionen gehoeren einem Mandanten — auch eine
--      Zuordnung per manueller ID ueber PostgREST erreicht keine fremde
--      Bestellung (zusammengesetzte Fremdschluessel, Muster Spec 17).
--   2  Ein Sync schreibt eine Bestellung atomar: Kopf und Positionen oder
--      nichts. Unveraenderter Inhalt schreibt gar nicht (idempotent).
--   3  Das Abgleichsergebnis (Zuordnung, Positions-Matches, `po_mismatch`-
--      Befunde) kommt nur aus dem Serverpfad (Gate `incoming_checks`).
--   4  Der Status einer Bestellung wird aus den freigegebenen Mengen
--      abgeleitet, nie von Hand gepflegt.
--   5  Toleranzen je Mandant, validiert, jede Aenderung protokolliert.

-- ============================================================================
-- 0 — Positionsanker auf der Eingangsseite (BT-155, BT-132)
-- ============================================================================
alter table public.incoming_invoice_lines
  add column article_number       text check (char_length(article_number) <= 200),        -- BT-155
  add column order_line_reference text check (char_length(order_line_reference) <= 200); -- BT-132

-- Zielschluessel fuer die Positions-Matches (zusammengesetzt, s. u.).
alter table public.incoming_invoice_lines
  add constraint incoming_invoice_lines_id_org_uq unique (id, organization_id);


-- Die Persistenz aus Spec 18 schreibt die beiden Anker mit (sonst unveraendert).
create or replace function public.persist_incoming_invoice(
  p_job_id      uuid,
  p_file_sha256 text,
  p_supplier    jsonb,
  p_invoice     jsonb,
  p_lines       jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_job      public.import_jobs;
  v_supplier uuid;
  v_invoice  uuid;
  v_key      text := p_supplier ->> 'supplier_key';
begin
  select * into v_job
    from public.import_jobs
   where id = p_job_id
   for update;

  if v_job.id is null then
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

-- ============================================================================
-- 1 — Bestellungen
-- ============================================================================
create type public.purchase_order_status as enum ('open', 'partially_invoiced', 'closed');
create type public.po_match_status as enum ('matched', 'partial', 'mismatch', 'no_po');

create table public.purchase_orders (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete restrict,

  -- Herkunft: `csv` heute, spaeter ein ERP-Adapter. `external_id` ist die
  -- Kennung in der Quelle; (Mandant, Quelle, Kennung) ist der Sync-Schluessel.
  source      text not null check (source ~ '^[a-z][a-z0-9_]{0,31}$'),
  external_id text not null check (char_length(external_id) between 1 and 200),

  order_number            text not null check (char_length(order_number) between 1 and 200),
  order_number_normalized text not null check (order_number_normalized ~ '^[0-9A-Z]{1,200}$'),
  order_date              date check (order_date between date '2000-01-01' and date '2099-12-31'),

  -- Lieferant ueber denselben Schluessel wie auf der Eingangsseite
  -- (`supplierKey()` in src/lib/incoming/schema.ts) — kein Fremdschluessel auf
  -- `suppliers`: Eine Bestellung kann vor dem ersten Beleg des Lieferanten
  -- existieren.
  supplier_key    text not null check (char_length(supplier_key) between 1 and 200),
  supplier_name   text check (char_length(supplier_name) <= 200),
  supplier_vat_id text check (char_length(supplier_vat_id) <= 30),

  -- Abgeleitet (Abschnitt 4), nie aus der Quelle uebernommen.
  status    public.purchase_order_status not null default 'open',
  synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),

  unique (organization_id, source, external_id),
  unique (id, organization_id)
);

create index purchase_orders_org_number_idx   on public.purchase_orders (organization_id, order_number_normalized);
create index purchase_orders_org_supplier_idx on public.purchase_orders (organization_id, supplier_key, status);

create table public.purchase_order_lines (
  id                uuid primary key default gen_random_uuid(),
  purchase_order_id uuid not null,
  organization_id   uuid not null,
  line_number    int  not null check (line_number between 1 and 9999),
  article_number text check (char_length(article_number) <= 200),
  description    text not null check (char_length(description) between 1 and 1000),
  quantity       numeric(14,4) not null check (quantity > 0),
  unit_code      text check (unit_code ~ '^[A-Z0-9]{1,3}$'),
  unit_price     numeric(14,4) not null check (unit_price >= 0),  -- netto je Einheit
  tax_rate       numeric(5,2) check (tax_rate is null or tax_rate between 0 and 100),
  foreign key (purchase_order_id, organization_id)
    references public.purchase_orders (id, organization_id) on delete cascade,
  unique (purchase_order_id, line_number),
  unique (id, organization_id)
);

-- ============================================================================
-- 2 — Zuordnung am Eingangsbeleg
-- ============================================================================
alter table public.incoming_invoices
  add column purchase_order_id uuid,
  add column po_match_status   public.po_match_status,
  -- `auto`: der Abgleich hat zugeordnet. `manual`: der Nutzer hat gesetzt
  -- oder ausdruecklich geloest (dann `purchase_order_id` null) — der naechste
  -- automatische Lauf respektiert das.
  add column po_assignment text check (po_assignment in ('auto', 'manual')),
  add constraint incoming_invoices_purchase_order_fk
    foreign key (purchase_order_id, organization_id)
    references public.purchase_orders (id, organization_id) on delete restrict;

create index incoming_invoices_purchase_order_idx
  on public.incoming_invoices (purchase_order_id) where purchase_order_id is not null;

-- Befunde koennen auf eine Bestellung zeigen (Kandidatenliste bei
-- mehrdeutiger Zuordnung). Der Unique-Index der Befunde nimmt die Spalte auf,
-- sonst kollidierten zwei Kandidaten desselben Codes.
alter table public.incoming_invoice_findings
  add column related_purchase_order_id uuid,
  add constraint incoming_findings_related_po_fk
    foreign key (related_purchase_order_id, organization_id)
    references public.purchase_orders (id, organization_id) on delete restrict;

drop index public.incoming_invoice_findings_key_uq;
create unique index incoming_invoice_findings_key_uq
  on public.incoming_invoice_findings (
    incoming_invoice_id,
    finding_type,
    code,
    coalesce(field_path, ''),
    coalesce(related_incoming_invoice_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(related_purchase_order_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

create table public.incoming_invoice_po_matches (
  id                      uuid primary key default gen_random_uuid(),
  organization_id         uuid not null,
  incoming_invoice_id     uuid not null,
  incoming_invoice_line_id uuid not null,
  purchase_order_line_id  uuid not null,
  -- Woran die Position erkannt wurde — fuer die Anzeige und die Nachvollziehbarkeit.
  matched_by text not null check (matched_by in ('order_line_reference', 'article_number', 'description')),
  created_at timestamptz not null default now(),
  foreign key (incoming_invoice_id, organization_id)
    references public.incoming_invoices (id, organization_id) on delete cascade,
  foreign key (incoming_invoice_line_id, organization_id)
    references public.incoming_invoice_lines (id, organization_id) on delete cascade,
  -- restrict: Eine Bestellposition, auf die eine Rechnung verweist, verschwindet
  -- nicht still durch einen Sync (Abschnitt 6 meldet es).
  foreign key (purchase_order_line_id, organization_id)
    references public.purchase_order_lines (id, organization_id) on delete restrict,
  unique (incoming_invoice_line_id)
);

create index incoming_invoice_po_matches_po_line_idx on public.incoming_invoice_po_matches (purchase_order_line_id);
create index incoming_invoice_po_matches_invoice_idx on public.incoming_invoice_po_matches (incoming_invoice_id);

-- Freigegeben/exportiert ist eingefroren — auch die Matches (Muster Spec 20).
create or replace function private.guard_incoming_po_match()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.incoming_invoice_status;
begin
  if tg_op = 'UPDATE' then
    raise exception 'Ein Positions-Match wird ersetzt, nicht geaendert' using errcode = '42501';
  end if;

  select i.status into v_status
    from public.incoming_invoices i
   where i.id = coalesce(new.incoming_invoice_id, old.incoming_invoice_id);

  if v_status in ('approved', 'exported') then
    raise exception 'Der Bestellabgleich einer freigegebenen Eingangsrechnung ist nicht mehr aenderbar'
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

create trigger incoming_invoice_po_matches_guard
  before insert or update or delete on public.incoming_invoice_po_matches
  for each row execute function private.guard_incoming_po_match();

-- ============================================================================
-- 3 — Toleranzen je Mandant, protokolliert
-- ============================================================================
-- Prozentwerte als Prozent (0.5 = 0,5 %), Betrag in Euro. Defaults laut Spec:
-- Menge 0 %, Preis 0,5 % bzw. 1,00 € (es gilt die grosszuegigere der beiden).
create table public.purchase_order_tolerances (
  organization_id   uuid primary key references public.organizations (id) on delete restrict,
  price_relative    numeric(7,4)  not null default 0.5  check (price_relative between 0 and 100),
  price_absolute    numeric(14,2) not null default 1.00 check (price_absolute between 0 and 1000000),
  quantity_relative numeric(7,4)  not null default 0    check (quantity_relative between 0 and 100),
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.purchase_order_tolerance_log (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete restrict,
  changed_at      timestamptz not null default now(),
  changed_by      uuid,
  old_values      jsonb,
  new_values      jsonb not null
);

create index purchase_order_tolerance_log_org_idx on public.purchase_order_tolerance_log (organization_id, changed_at);

create or replace function private.log_purchase_order_tolerance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();

  insert into public.purchase_order_tolerance_log (organization_id, changed_by, old_values, new_values)
  values (
    new.organization_id,
    auth.uid(),
    case when tg_op = 'UPDATE'
         then jsonb_build_object('price_relative', old.price_relative, 'price_absolute', old.price_absolute,
                                 'quantity_relative', old.quantity_relative)
    end,
    jsonb_build_object('price_relative', new.price_relative, 'price_absolute', new.price_absolute,
                       'quantity_relative', new.quantity_relative)
  );
  return new;
end;
$$;

create trigger purchase_order_tolerances_log
  before insert or update on public.purchase_order_tolerances
  for each row execute function private.log_purchase_order_tolerance();

create or replace function private.enforce_tolerance_log_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Das Toleranz-Protokoll ist nur fortschreibbar' using errcode = '42501';
end;
$$;

create trigger purchase_order_tolerance_log_append_only
  before update or delete on public.purchase_order_tolerance_log
  for each row execute function private.enforce_tolerance_log_append_only();

-- ============================================================================
-- 4 — Importlaeufe
-- ============================================================================
-- `problems` traegt Zeilennummer, Feld und Code — nie den Zellinhalt.
create table public.purchase_order_sync_runs (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete restrict,
  source          text not null check (source ~ '^[a-z][a-z0-9_]{0,31}$'),
  started_at      timestamptz not null default now(),
  rows_total      int not null default 0 check (rows_total >= 0),
  orders_created   int not null default 0 check (orders_created >= 0),
  orders_updated   int not null default 0 check (orders_updated >= 0),
  orders_unchanged int not null default 0 check (orders_unchanged >= 0),
  orders_rejected  int not null default 0 check (orders_rejected >= 0),
  problems jsonb not null default '[]'
    check (jsonb_typeof(problems) = 'array' and jsonb_array_length(problems) <= 1000),
  created_by uuid default auth.uid()
);

create index purchase_order_sync_runs_org_idx on public.purchase_order_sync_runs (organization_id, started_at desc);

-- ============================================================================
-- 5 — Bestellstatus: abgeleitet aus freigegebenen Mengen
-- ============================================================================
-- Freigegeben heisst `approved` oder `exported`. Gutschriften (381) zaehlen
-- nicht als Fakturierung; der Abgleich ordnet sie ohnehin nicht zu.
create or replace function private.refresh_purchase_order_status(p_purchase_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target public.purchase_order_status;
begin
  if p_purchase_order_id is null then
    return;
  end if;

  with invoiced as (
    select l.id, l.quantity,
           coalesce(sum(il.quantity) filter (
             where i.status in ('approved', 'exported') and i.document_type <> 381
           ), 0) as done
      from public.purchase_order_lines l
      left join public.incoming_invoice_po_matches m on m.purchase_order_line_id = l.id
      left join public.incoming_invoice_lines il on il.id = m.incoming_invoice_line_id
      left join public.incoming_invoices i on i.id = m.incoming_invoice_id
     where l.purchase_order_id = p_purchase_order_id
     group by l.id, l.quantity
  )
  select case
           when count(*) > 0 and bool_and(done >= quantity) then 'closed'
           when bool_or(done > 0) then 'partially_invoiced'
           else 'open'
         end::public.purchase_order_status
    into v_target
    from invoiced;

  update public.purchase_orders
     set status = coalesce(v_target, 'open')
   where id = p_purchase_order_id
     and status is distinct from coalesce(v_target, 'open');
end;
$$;

revoke execute on function private.refresh_purchase_order_status(uuid) from public, anon, authenticated;

create or replace function private.refresh_po_status_on_invoice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.refresh_purchase_order_status(new.purchase_order_id);
  if old.purchase_order_id is distinct from new.purchase_order_id then
    perform private.refresh_purchase_order_status(old.purchase_order_id);
  end if;
  return null;
end;
$$;

create trigger incoming_invoices_refresh_po_status
  after update of status, purchase_order_id on public.incoming_invoices
  for each row
  when (old.purchase_order_id is not null or new.purchase_order_id is not null)
  execute function private.refresh_po_status_on_invoice();

-- ============================================================================
-- 6 — Sync: eine Bestellung atomar und idempotent schreiben
-- ============================================================================
-- SECURITY DEFINER mit ausdruecklicher Mandantenpruefung: Die Funktion leitet
-- am Ende den Bestellstatus ab (`private.refresh_purchase_order_status`), und
-- `authenticated` hat bewusst keine Nutzungsrechte auf das Schema `private`.
-- Geprueft wird deshalb hier, was sonst die RLS entschiede: Mitgliedschaft im
-- Mandanten und keine Karenzsperre. Ein spaeterer ERP-Sync im Worker
-- (service_role, ohne `auth.uid()`) uebergibt den Mandanten ausdruecklich.
--
-- Rueckgabe: `created`, `updated` oder `unchanged`. Bei `unchanged` wird nichts
-- geschrieben, auch `synced_at` nicht — „zweimaliger Import derselben Datei
-- aendert nichts" (Spec 21).
create or replace function public.upsert_purchase_order(
  p_organization_id uuid,
  p_source          text,
  p_external_id     text,
  p_header          jsonb,
  p_lines           jsonb
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id     uuid;
  v_head   public.purchase_orders;
  v_old    jsonb;
  v_new    jsonb;
  v_result text;
begin
  if auth.uid() is not null
     and (not private.is_member(p_organization_id) or private.account_locked()) then
    raise exception 'upsert_purchase_order: kein Zugriff auf diesen Mandanten' using errcode = '42501';
  end if;
  if p_source is null or p_source !~ '^[a-z][a-z0-9_]{0,31}$' then
    raise exception 'upsert_purchase_order: ungueltige Quelle' using errcode = '22023';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'upsert_purchase_order: eine Bestellung braucht mindestens eine Position'
      using errcode = '22023';
  end if;
  if jsonb_array_length(p_lines) > 9999 then
    raise exception 'upsert_purchase_order: zu viele Positionen' using errcode = '22023';
  end if;

  v_head := jsonb_populate_record(null::public.purchase_orders, p_header);

  select id into v_id
    from public.purchase_orders
   where organization_id = p_organization_id
     and source = p_source
     and external_id = p_external_id
   for update;

  -- Vergleichsform: Kopf ohne Verwaltungsspalten, Positionen nach Nummer.
  v_new := jsonb_build_object(
    'head', jsonb_build_object(
      'order_number', v_head.order_number,
      'order_number_normalized', v_head.order_number_normalized,
      'order_date', v_head.order_date,
      'supplier_key', v_head.supplier_key,
      'supplier_name', v_head.supplier_name,
      'supplier_vat_id', v_head.supplier_vat_id),
    'lines', (
      select jsonb_agg(jsonb_build_object(
               'line_number', l.line_number, 'article_number', l.article_number,
               'description', l.description, 'quantity', l.quantity, 'unit_code', l.unit_code,
               'unit_price', l.unit_price, 'tax_rate', l.tax_rate) order by l.line_number)
        from jsonb_populate_recordset(null::public.purchase_order_lines, p_lines) l));

  if v_id is null then
    insert into public.purchase_orders
      (organization_id, source, external_id, order_number, order_number_normalized, order_date,
       supplier_key, supplier_name, supplier_vat_id)
    values
      (p_organization_id, p_source, p_external_id, v_head.order_number, v_head.order_number_normalized,
       v_head.order_date, v_head.supplier_key, v_head.supplier_name, v_head.supplier_vat_id)
    returning id into v_id;
    v_result := 'created';
  else
    select jsonb_build_object(
      'head', jsonb_build_object(
        'order_number', o.order_number,
        'order_number_normalized', o.order_number_normalized,
        'order_date', o.order_date,
        'supplier_key', o.supplier_key,
        'supplier_name', o.supplier_name,
        'supplier_vat_id', o.supplier_vat_id),
      'lines', (
        select jsonb_agg(jsonb_build_object(
                 'line_number', l.line_number, 'article_number', l.article_number,
                 'description', l.description, 'quantity', l.quantity, 'unit_code', l.unit_code,
                 'unit_price', l.unit_price, 'tax_rate', l.tax_rate) order by l.line_number)
          from public.purchase_order_lines l where l.purchase_order_id = o.id))
      into v_old
      from public.purchase_orders o
     where o.id = v_id;

    if v_old = v_new then
      return 'unchanged';
    end if;

    update public.purchase_orders
       set order_number            = v_head.order_number,
           order_number_normalized = v_head.order_number_normalized,
           order_date              = v_head.order_date,
           supplier_key            = v_head.supplier_key,
           supplier_name           = v_head.supplier_name,
           supplier_vat_id         = v_head.supplier_vat_id,
           synced_at               = now()
     where id = v_id;
    v_result := 'updated';
  end if;

  -- Positionen: nach Nummer aktualisieren, neue anlegen, entfallene loeschen.
  -- Eine entfallene Position, auf die eine Rechnung verweist, laesst der
  -- Fremdschluessel nicht gehen — die ganze Bestellung scheitert dann und
  -- wird im Importlauf gemeldet, statt halb geschrieben zu werden.
  delete from public.purchase_order_lines l
   where l.purchase_order_id = v_id
     and l.line_number not in (
       select (x ->> 'line_number')::int from jsonb_array_elements(p_lines) x);

  insert into public.purchase_order_lines
    (purchase_order_id, organization_id, line_number, article_number, description,
     quantity, unit_code, unit_price, tax_rate)
  select v_id, p_organization_id, l.line_number, l.article_number, l.description,
         l.quantity, l.unit_code, l.unit_price, l.tax_rate
    from jsonb_populate_recordset(null::public.purchase_order_lines, p_lines) l
  on conflict (purchase_order_id, line_number) do update
     set article_number = excluded.article_number,
         description    = excluded.description,
         quantity       = excluded.quantity,
         unit_code      = excluded.unit_code,
         unit_price     = excluded.unit_price,
         tax_rate       = excluded.tax_rate;

  perform private.refresh_purchase_order_status(v_id);
  return v_result;
end;
$$;

comment on function public.upsert_purchase_order(uuid, text, text, jsonb, jsonb) is
  'Spec 21: schreibt eine Bestellung samt Positionen atomar; unveraenderter Inhalt schreibt nichts (unchanged).';

revoke execute on function public.upsert_purchase_order(uuid, text, text, jsonb, jsonb) from public, anon;
grant  execute on function public.upsert_purchase_order(uuid, text, text, jsonb, jsonb) to authenticated, service_role;

grant execute on function private.refresh_purchase_order_status(uuid) to service_role;

-- ============================================================================
-- 7 — Abgleichsergebnis speichern (nur Serverpfad)
-- ============================================================================
create or replace function public.apply_po_match(
  p_invoice_id        uuid,
  p_purchase_order_id uuid,
  p_assignment        text,
  p_match_status      text,
  p_matches           jsonb,
  p_findings          jsonb,
  p_gate_token        text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.incoming_invoices;
begin
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  select * into v_invoice
    from public.incoming_invoices
   where id = p_invoice_id
   for update;

  if v_invoice.id is null
     or (auth.uid() is not null and not private.is_member(v_invoice.organization_id)) then
    raise exception 'apply_po_match: Beleg nicht gefunden' using errcode = '42501';
  end if;
  if v_invoice.status not in ('extracted', 'checked', 'needs_review') then
    raise exception 'apply_po_match: ein Beleg im Status % wird nicht abgeglichen', v_invoice.status
      using errcode = '42501';
  end if;
  if p_assignment is not null and p_assignment not in ('auto', 'manual') then
    raise exception 'apply_po_match: unzulaessige Zuordnungsart' using errcode = '22023';
  end if;
  if p_match_status is not null and p_match_status not in ('matched', 'partial', 'mismatch', 'no_po') then
    raise exception 'apply_po_match: unzulaessiger Abgleichsstatus' using errcode = '22023';
  end if;
  if jsonb_typeof(p_matches) <> 'array' or jsonb_typeof(p_findings) <> 'array'
     or jsonb_array_length(p_matches) > 400 or jsonb_array_length(p_findings) > 2000 then
    raise exception 'apply_po_match: Matches und Befunde muessen Arrays begrenzter Groesse sein'
      using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_findings) as f(type text)
              where f.type is distinct from 'po_mismatch') then
    raise exception 'apply_po_match: unzulaessige Befundart' using errcode = '22023';
  end if;

  -- Die Bestellung muss im Mandanten des Belegs liegen (der Fremdschluessel
  -- sagt es ohnehin; hier mit lesbarer Meldung).
  if p_purchase_order_id is not null and not exists (
    select 1 from public.purchase_orders o
     where o.id = p_purchase_order_id and o.organization_id = v_invoice.organization_id) then
    raise exception 'apply_po_match: Bestellung nicht gefunden' using errcode = '42501';
  end if;

  -- Jeder Match verbindet eine Position DIESES Belegs mit einer Position
  -- DIESER Bestellung.
  if exists (
    select 1
      from jsonb_to_recordset(p_matches) as m("invoiceLineId" uuid, "purchaseOrderLineId" uuid, "matchedBy" text)
      left join public.incoming_invoice_lines il
             on il.id = m."invoiceLineId" and il.incoming_invoice_id = p_invoice_id
      left join public.purchase_order_lines pl
             on pl.id = m."purchaseOrderLineId" and pl.purchase_order_id = p_purchase_order_id
     where il.id is null or pl.id is null) then
    raise exception 'apply_po_match: Match verweist ausserhalb von Beleg oder Bestellung' using errcode = '42501';
  end if;

  delete from public.incoming_invoice_po_matches where incoming_invoice_id = p_invoice_id;

  insert into public.incoming_invoice_po_matches
    (organization_id, incoming_invoice_id, incoming_invoice_line_id, purchase_order_line_id, matched_by)
  select v_invoice.organization_id, p_invoice_id, m."invoiceLineId", m."purchaseOrderLineId", m."matchedBy"
    from jsonb_to_recordset(p_matches) as m("invoiceLineId" uuid, "purchaseOrderLineId" uuid, "matchedBy" text);

  delete from public.incoming_invoice_findings x
   where x.incoming_invoice_id = p_invoice_id
     and x.finding_type = 'po_mismatch'
     and not exists (
       select 1
         from jsonb_to_recordset(p_findings) as f(
                severity text, code text, "fieldPath" text, "relatedPurchaseOrderId" uuid)
        where f.severity = x.severity::text
          and f.code = x.code
          and f."fieldPath" is not distinct from x.field_path
          and f."relatedPurchaseOrderId" is not distinct from x.related_purchase_order_id);

  insert into public.incoming_invoice_findings
    (incoming_invoice_id, organization_id, finding_type, severity, code, field_path, related_purchase_order_id)
  select p_invoice_id, v_invoice.organization_id, 'po_mismatch',
         f.severity::public.incoming_finding_severity, f.code, f."fieldPath", f."relatedPurchaseOrderId"
    from jsonb_to_recordset(p_findings) as f(
           severity text, code text, "fieldPath" text, "relatedPurchaseOrderId" uuid)
  on conflict do nothing;

  -- Unter der Kennung des Prueflaufs: Das Abgleichsergebnis ist ein
  -- Pruefergebnis und keine inhaltliche Aenderung des Belegs.
  perform set_config('incoming.applying_checks', p_invoice_id::text, true);
  update public.incoming_invoices
     set purchase_order_id = p_purchase_order_id,
         po_match_status   = p_match_status::public.po_match_status,
         po_assignment     = p_assignment
   where id = p_invoice_id;
  perform set_config('incoming.applying_checks', '', true);
end;
$$;

comment on function public.apply_po_match(uuid, uuid, text, text, jsonb, jsonb, text) is
  'Spec 21: ersetzt Zuordnung, Positions-Matches und po_mismatch-Befunde eines Eingangsbelegs. Nur mit Gate-Secret (incoming_checks); den Status setzt danach apply_incoming_checks.';

revoke execute on function public.apply_po_match(uuid, uuid, text, text, jsonb, jsonb, text) from public, anon;
grant  execute on function public.apply_po_match(uuid, uuid, text, text, jsonb, jsonb, text) to authenticated, service_role;

-- ============================================================================
-- 8 — RLS und Grants
-- ============================================================================
alter table public.purchase_orders              enable row level security;
alter table public.purchase_order_lines         enable row level security;
alter table public.incoming_invoice_po_matches  enable row level security;
alter table public.purchase_order_tolerances    enable row level security;
alter table public.purchase_order_tolerance_log enable row level security;
alter table public.purchase_order_sync_runs     enable row level security;

create policy purchase_orders_all on public.purchase_orders
  for all using (private.is_member(organization_id))
        with check (private.is_member(organization_id) and not private.account_locked());
create policy purchase_order_lines_all on public.purchase_order_lines
  for all using (private.is_member(organization_id))
        with check (private.is_member(organization_id) and not private.account_locked());
create policy incoming_invoice_po_matches_select on public.incoming_invoice_po_matches
  for select using (private.is_member(organization_id));
create policy purchase_order_tolerances_all on public.purchase_order_tolerances
  for all using (private.is_member(organization_id))
        with check (private.is_member(organization_id) and not private.account_locked());
create policy purchase_order_tolerance_log_select on public.purchase_order_tolerance_log
  for select using (private.is_member(organization_id));
create policy purchase_order_sync_runs_select on public.purchase_order_sync_runs
  for select using (private.is_member(organization_id));
create policy purchase_order_sync_runs_insert on public.purchase_order_sync_runs
  for insert with check (private.is_member(organization_id) and not private.account_locked());

-- Bestellungen: lesen und ueber `upsert_purchase_order` schreiben. Direktes
-- Aendern des abgeleiteten Status bleibt aussen vor (Spaltenrecht).
grant select, insert, delete on public.purchase_orders to authenticated;
grant update (order_number, order_number_normalized, order_date, supplier_key, supplier_name,
              supplier_vat_id, synced_at) on public.purchase_orders to authenticated;
grant select, insert, update, delete on public.purchase_order_lines to authenticated;
-- Matches und Protokoll: nur lesen; geschrieben wird ueber die RPC bzw. den Trigger.
grant select on public.incoming_invoice_po_matches  to authenticated;
grant select on public.purchase_order_tolerance_log to authenticated;
grant select, insert, update on public.purchase_order_tolerances to authenticated;
grant select, insert on public.purchase_order_sync_runs to authenticated;

revoke all on public.purchase_orders, public.purchase_order_lines, public.incoming_invoice_po_matches,
              public.purchase_order_tolerances, public.purchase_order_tolerance_log,
              public.purchase_order_sync_runs from anon;
revoke references, trigger, truncate on public.purchase_orders, public.purchase_order_lines,
              public.incoming_invoice_po_matches, public.purchase_order_tolerances,
              public.purchase_order_tolerance_log, public.purchase_order_sync_runs from authenticated;
grant select, insert, update, delete, truncate on public.purchase_orders, public.purchase_order_lines,
              public.incoming_invoice_po_matches, public.purchase_order_tolerances,
              public.purchase_order_tolerance_log, public.purchase_order_sync_runs to service_role;

-- ============================================================================
-- 9 — PII-Inventar
-- ============================================================================
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','incoming_invoice_lines','article_number','aufbewahren','Artikelnummer des Ausstellers (BT-155), Bestandteil des Belegs.'),
('public','incoming_invoice_lines','order_line_reference','aufbewahren','Bezug auf die Bestellposition (BT-132), Bestandteil des Belegs.'),
('public','incoming_invoices','purchase_order_id','aufbewahren','Zuordnung zur Bestellung, GoBD-Nachvollziehbarkeit der Rechnungspruefung.'),
('public','incoming_invoices','po_match_status','aufbewahren','Ergebnis des Bestellabgleichs, GoBD-Nachvollziehbarkeit der Rechnungspruefung.'),
('public','incoming_invoices','po_assignment','aufbewahren','Ob die Zuordnung automatisch oder von Hand entstand, GoBD-Nachvollziehbarkeit.'),
('public','incoming_invoice_findings','related_purchase_order_id','aufbewahren','Verweis eines Pruefvermerks auf eine Bestellung, GoBD-Nachvollziehbarkeit.'),
('public','purchase_orders','id','keine pii','Technischer Schluessel.'),
('public','purchase_orders','organization_id','keine pii','Technischer Schluessel.'),
('public','purchase_orders','source','keine pii','Herkunft der Bestellung (Quelle), Steuerwert ohne Personenbezug.'),
('public','purchase_orders','external_id','aufbewahren','Kennung der Bestellung in der Quelle; Wiedergabe eines abgesandten Geschaeftsbriefs, § 147 Abs. 1 Nr. 3 AO.'),
('public','purchase_orders','order_number','aufbewahren','Bestellnummer; Wiedergabe eines abgesandten Geschaeftsbriefs, § 147 Abs. 1 Nr. 3 AO.'),
('public','purchase_orders','order_number_normalized','aufbewahren','Normalisierte Fassung derselben Nummer; teilt deren Schicksal.'),
('public','purchase_orders','order_date','aufbewahren','Bestelldatum, § 147 Abs. 1 Nr. 3 AO.'),
('public','purchase_orders','supplier_key','aufbewahren','Abgeleitet aus den Steuermerkmalen, der IBAN oder der Firmierung des Lieferanten; teilt deren Schicksal (guidelines 028).'),
('public','purchase_orders','supplier_name','aufbewahren','Name des Lieferanten auf der Bestellung, § 147 Abs. 1 Nr. 3 AO.'),
('public','purchase_orders','supplier_vat_id','aufbewahren','USt-IdNr. des Lieferanten auf der Bestellung, § 147 Abs. 1 Nr. 3 AO.'),
('public','purchase_orders','status','keine pii','Abgeleiteter Fakturierungsstand der Bestellung.'),
('public','purchase_orders','synced_at','keine pii','Zeitpunkt des letzten inhaltlichen Syncs.'),
('public','purchase_orders','created_at','keine pii','Entstehungszeitpunkt des Datensatzes.'),
('public','purchase_order_lines','id','keine pii','Technischer Schluessel.'),
('public','purchase_order_lines','purchase_order_id','keine pii','Technischer Schluessel.'),
('public','purchase_order_lines','organization_id','keine pii','Technischer Schluessel.'),
('public','purchase_order_lines','line_number','keine pii','Positionsnummer der Bestellung.'),
('public','purchase_order_lines','article_number','aufbewahren','Artikelnummer auf der Bestellung, § 147 Abs. 1 Nr. 3 AO.'),
('public','purchase_order_lines','description','aufbewahren','Positionstext der Bestellung; kann Namen enthalten. § 147 Abs. 1 Nr. 3 AO.'),
('public','purchase_order_lines','quantity','aufbewahren','Bestellte Menge, § 147 Abs. 1 Nr. 3 AO.'),
('public','purchase_order_lines','unit_code','keine pii','Mengeneinheit (UN/ECE Rec 20).'),
('public','purchase_order_lines','unit_price','aufbewahren','Bestellter Nettopreis, § 147 Abs. 1 Nr. 3 AO.'),
('public','purchase_order_lines','tax_rate','keine pii','Steuersatz der Position.'),
('public','incoming_invoice_po_matches','id','keine pii','Technischer Schluessel.'),
('public','incoming_invoice_po_matches','organization_id','keine pii','Technischer Schluessel.'),
('public','incoming_invoice_po_matches','incoming_invoice_id','aufbewahren','Zuordnung des Abgleichs zum aufbewahrten Beleg, GoBD-Nachvollziehbarkeit.'),
('public','incoming_invoice_po_matches','incoming_invoice_line_id','aufbewahren','Zuordnung zur Belegposition, GoBD-Nachvollziehbarkeit.'),
('public','incoming_invoice_po_matches','purchase_order_line_id','aufbewahren','Zuordnung zur Bestellposition, GoBD-Nachvollziehbarkeit.'),
('public','incoming_invoice_po_matches','matched_by','keine pii','Woran die Position erkannt wurde; Steuerwert ohne Personenbezug.'),
('public','incoming_invoice_po_matches','created_at','keine pii','Zeitpunkt des Abgleichs.'),
('public','purchase_order_tolerances','organization_id','keine pii','Technischer Schluessel.'),
('public','purchase_order_tolerances','price_relative','keine pii','Konfigurationswert.'),
('public','purchase_order_tolerances','price_absolute','keine pii','Konfigurationswert.'),
('public','purchase_order_tolerances','quantity_relative','keine pii','Konfigurationswert.'),
('public','purchase_order_tolerances','updated_at','keine pii','Zeitpunkt der letzten Aenderung.'),
('public','purchase_order_tolerances','updated_by','aufbewahren','Nutzerkennung der aendernden Person; pseudonym. Nachvollziehbarkeit der Pruefregeln.'),
('public','purchase_order_tolerance_log','id','keine pii','Technischer Schluessel.'),
('public','purchase_order_tolerance_log','organization_id','keine pii','Technischer Schluessel.'),
('public','purchase_order_tolerance_log','changed_at','keine pii','Zeitpunkt der Aenderung.'),
('public','purchase_order_tolerance_log','changed_by','aufbewahren','Nutzerkennung der aendernden Person; pseudonym. Nachvollziehbarkeit der Pruefregeln (GoBD).'),
('public','purchase_order_tolerance_log','old_values','keine pii','Vorherige Konfigurationswerte.'),
('public','purchase_order_tolerance_log','new_values','keine pii','Neue Konfigurationswerte.'),
('public','purchase_order_sync_runs','id','keine pii','Technischer Schluessel.'),
('public','purchase_order_sync_runs','organization_id','keine pii','Technischer Schluessel.'),
('public','purchase_order_sync_runs','source','keine pii','Herkunft des Laufs.'),
('public','purchase_order_sync_runs','started_at','keine pii','Zeitpunkt des Laufs.'),
('public','purchase_order_sync_runs','rows_total','keine pii','Zaehler.'),
('public','purchase_order_sync_runs','orders_created','keine pii','Zaehler.'),
('public','purchase_order_sync_runs','orders_updated','keine pii','Zaehler.'),
('public','purchase_order_sync_runs','orders_unchanged','keine pii','Zaehler.'),
('public','purchase_order_sync_runs','orders_rejected','keine pii','Zaehler.'),
('public','purchase_order_sync_runs','problems','keine pii','Zeilennummer, Feld und Fehlercode; nie Zellinhalt.'),
('public','purchase_order_sync_runs','created_by','hart loeschen','Nutzerkennung der importierenden Person; Betriebsprotokoll ohne Aufbewahrungspflicht.');
