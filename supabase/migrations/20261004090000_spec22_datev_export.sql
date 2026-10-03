-- Spec 22 — Eingang: DATEV-Export (formatunabhaengiger Teil)
--
-- Inhalt:
--   0  Bucket: ZIP zulassen, Pfad fuer Exportpakete (Insert-Policy)
--   1  DATEV-Einstellungen je Mandant
--   2  Kontierung: Standard je Lieferant, Abweichung je Eingangsrechnung
--   3  Beleg-ID je Eingangsrechnung, `exported` nur ueber den Exportlauf
--   4  Exportlaeufe und ihre Belege (append-only)
--   5  RPC `export_incoming_invoices` — alles oder nichts
--   6  RLS und Grants
--   7  PII-Inventar
--
-- **Was hier bewusst fehlt:** jede Aussage ueber das DATEV-Dateiformat
-- (Header, Felder, Laengen, Schluesselwerte). Die offizielle Formatquelle war
-- bei der Umsetzung nicht erreichbar (Egress-Policy, 04.10.2026), und Spec 22
-- verbietet Formatdetails aus dem Gedaechtnis. Die Grenzen unten sind
-- Plausibilitaetsgrenzen, keine Formatgrenzen; die Formatversion eines Laufs
-- liefert der Code, sobald es einen Schreiber gibt.

-- ============================================================================
-- 0 — Storage
-- ============================================================================
-- Das Paket liegt im Bucket `invoices` unter {org}/datev-exports/{export}.zip,
-- also im Ordner des Mandanten: Die SELECT-Policy aus Spec 07 greift
-- unveraendert. UPDATE und DELETE gibt es weiterhin nicht (GoBD).
update storage.buckets
   set allowed_mime_types = (
         select array_agg(distinct m order by m)
           from unnest(coalesce(allowed_mime_types, '{}'::text[]) || array['application/zip']) as m
       )
 where id = 'invoices';

-- Darf an diesen Pfad ein Exportpaket? Nur ins eigene Mandantenverzeichnis,
-- nur mit einer UUID als Dateiname und nur, solange es zu dieser UUID noch
-- keinen Lauf gibt — ein festgeschriebener Lauf laesst sich so nicht
-- nachtraeglich mit einer anderen Datei hinterlegen.
create or replace function private.is_datev_export_path(
  p_org     text,
  p_segment text,
  p_file    text
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org    uuid;
  v_export uuid;
begin
  if p_org is null or p_segment is distinct from 'datev-exports'
     or p_file !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.zip$' then
    return false;
  end if;

  begin
    v_org := p_org::uuid;
    v_export := left(p_file, 36)::uuid;
  exception when invalid_text_representation then
    return false;
  end;

  if not private.is_member(v_org) or private.account_locked() then
    return false;
  end if;

  return not exists (select 1 from public.datev_exports e where e.id = v_export);
end;
$$;

-- ============================================================================
-- 1 — DATEV-Einstellungen
-- ============================================================================
-- Eine Zeile je Mandant. Ohne Zeile ist der Export gesperrt (RPC, Abschnitt 5).
create table public.datev_settings (
  organization_id   uuid primary key references public.organizations (id) on delete restrict,
  -- Plausibilitaetsgrenzen (positive ganze Zahlen, begrenzte Stellen). Die
  -- genauen Wertebereiche des Formats folgen mit der Formatquelle.
  consultant_number integer not null check (consultant_number between 1 and 99999999),
  client_number     integer not null check (client_number between 1 and 99999999),
  -- Beginn des Wirtschaftsjahres: immer ein Monatserster.
  fiscal_year_start date not null check (extract(day from fiscal_year_start) = 1),
  gl_account_length smallint not null check (gl_account_length between 4 and 9),
  chart_of_accounts text not null check (chart_of_accounts in ('SKR03', 'SKR04')),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid()
);

create or replace function private.touch_datev_settings()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end;
$$;

create trigger datev_settings_touch
  before insert or update on public.datev_settings
  for each row execute function private.touch_datev_settings();

-- ============================================================================
-- 2 — Kontierung
-- ============================================================================
-- Kontonummern als Ziffernfolge (Text, damit fuehrende Nullen erhalten
-- bleiben). Konten kommen ausschliesslich aus dieser Tabelle und aus der
-- Nutzerauswahl — nie aus einem Modell (Spec 22, Out of Scope).

-- Ziel der zusammengesetzten Fremdschluessel unten (Muster aus Spec 17).
alter table public.suppliers
  add constraint suppliers_id_organization_uq unique (id, organization_id);

create table public.supplier_accounts (
  supplier_id      uuid primary key,
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  creditor_account text not null check (creditor_account ~ '^[0-9]{1,9}$'),
  expense_account  text not null check (expense_account ~ '^[0-9]{1,9}$'),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  foreign key (supplier_id, organization_id)
    references public.suppliers (id, organization_id) on delete cascade
);

-- Abweichende Kontierung einer einzelnen Rechnung. Jede Spalte darf fehlen:
-- Dann gilt der Standard des Lieferanten.
create table public.incoming_invoice_accounts (
  incoming_invoice_id uuid primary key,
  organization_id     uuid not null references public.organizations (id) on delete restrict,
  creditor_account    text check (creditor_account ~ '^[0-9]{1,9}$'),
  expense_account     text check (expense_account ~ '^[0-9]{1,9}$'),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  foreign key (incoming_invoice_id, organization_id)
    references public.incoming_invoices (id, organization_id) on delete cascade
);

create or replace function private.touch_account_row()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end;
$$;

create trigger supplier_accounts_touch
  before insert or update on public.supplier_accounts
  for each row execute function private.touch_account_row();

-- Die Kontierung einer Rechnung ist ab `exported` Teil der Aufzeichnung: Der
-- Exportlauf hat sie in `datev_export_items` festgehalten, und eine spaetere
-- Aenderung hier wuerde der Anzeige etwas anderes sagen lassen als dem Export.
create or replace function private.guard_incoming_invoice_accounts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.incoming_invoice_status;
begin
  select i.status into v_status
    from public.incoming_invoices i
   where i.id = coalesce(new.incoming_invoice_id, old.incoming_invoice_id);

  -- NULL: Der Beleg faellt im Cascade weg; das hat sein Guard entschieden.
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

create trigger incoming_invoice_accounts_guard
  before insert or update or delete on public.incoming_invoice_accounts
  for each row execute function private.guard_incoming_invoice_accounts();

-- ============================================================================
-- 3 — Beleg-ID und der Uebergang nach `exported`
-- ============================================================================
-- Die Beleg-ID verknuepft Buchungssatz und Belegdatei im Paket. Sie entsteht
-- mit dem Beleg und aendert sich nie — ein zweiter Export (ueber den
-- gespeicherten Lauf) traegt dieselbe ID.
alter table public.incoming_invoices
  add column datev_document_id uuid not null default gen_random_uuid();

alter table public.incoming_invoices
  add constraint incoming_invoices_datev_document_id_uq unique (datev_document_id);

-- Bisher erlaubte der Guard aus Spec 17/20 `approved -> exported` jedem
-- Mitglied per UPDATE. Ab hier setzt nur der Exportlauf diesen Status: Die
-- Marke `incoming.exporting` ist transaktionslokal und wird ausschliesslich in
-- `export_incoming_invoices` gesetzt (Muster `incoming.applying_checks`).
-- Ein eigener Trigger statt einer Kopie des grossen Guards: Er ergaenzt eine
-- Bedingung, ohne die bestehenden zu wiederholen.
create or replace function private.guard_incoming_invoice_export()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.datev_document_id is distinct from old.datev_document_id then
    raise exception 'Eingangsrechnung: die Beleg-ID ist unveraenderbar' using errcode = '42501';
  end if;

  if new.status = 'exported' and old.status <> 'exported'
     and current_setting('incoming.exporting', true) is distinct from new.id::text then
    raise exception 'Eingangsrechnung: exported setzt nur der Exportlauf (export_incoming_invoices)'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

create trigger incoming_invoices_export_guard
  before update on public.incoming_invoices
  for each row execute function private.guard_incoming_invoice_export();

-- ============================================================================
-- 4 — Exportlaeufe
-- ============================================================================
-- Ein Lauf ist eine Aufzeichnung: Er entsteht einmal und wird nie geaendert.
-- `gross_total` ist der Summen-Pruefwert (Summe der Bruttobetraege aller
-- Belege), `zip_sha256` der Fingerabdruck des abgelegten Pakets.
create table public.datev_exports (
  id               uuid primary key,
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  created_at       timestamptz not null default now(),
  created_by       uuid default auth.uid(),
  item_count       integer not null check (item_count between 1 and 200),
  format_version   text not null check (format_version ~ '^[A-Za-z0-9._-]{1,32}$'),
  tax_key_version  text not null check (tax_key_version ~ '^[A-Za-z0-9._-]{1,32}$'),
  gross_total      numeric(14,2) not null,
  zip_sha256       text not null check (zip_sha256 ~ '^[0-9a-f]{64}$'),
  storage_path     text not null unique,
  -- Die Einstellungen, mit denen der Lauf entstand (Berater, Mandant,
  -- Kontenrahmen ...). Eine spaetere Aenderung der Einstellungen aendert den
  -- Lauf nicht.
  settings         jsonb not null check (jsonb_typeof(settings) = 'object'),
  unique (id, organization_id)
);

create index datev_exports_org_idx on public.datev_exports (organization_id, created_at desc);

create table public.datev_export_items (
  id                  uuid primary key default gen_random_uuid(),
  export_id           uuid not null,
  organization_id     uuid not null references public.organizations (id) on delete restrict,
  -- Unique: Ein Beleg geht genau einmal in einen Lauf. Eine erneute
  -- Uebertragung laeuft ueber das gespeicherte Paket, nicht ueber einen
  -- zweiten Export (Spec 22).
  incoming_invoice_id uuid not null unique,
  datev_document_id   uuid not null,
  creditor_account    text not null check (creditor_account ~ '^[0-9]{1,9}$'),
  expense_account     text not null check (expense_account ~ '^[0-9]{1,9}$'),
  gross_total         numeric(14,2) not null,
  foreign key (export_id, organization_id)
    references public.datev_exports (id, organization_id) on delete restrict,
  foreign key (incoming_invoice_id, organization_id)
    references public.incoming_invoices (id, organization_id) on delete restrict
);

create index datev_export_items_export_idx on public.datev_export_items (export_id);

create or replace function private.enforce_datev_export_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'GoBD: ein DATEV-Exportlauf ist unveraenderbar' using errcode = '42501';
end;
$$;

create trigger datev_exports_append_only
  before update or delete on public.datev_exports
  for each row execute function private.enforce_datev_export_append_only();
create trigger datev_export_items_append_only
  before update or delete on public.datev_export_items
  for each row execute function private.enforce_datev_export_append_only();

-- Jetzt, da es `datev_exports` gibt: die Insert-Policy fuer das Paket.
revoke execute on function private.is_datev_export_path(text, text, text) from public;
grant  execute on function private.is_datev_export_path(text, text, text) to authenticated, service_role;

drop policy if exists datev_exports_insert on storage.objects;
create policy datev_exports_insert
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'invoices'
    and array_length(storage.foldername(name), 1) = 2
    and private.is_datev_export_path(
          (storage.foldername(name))[1],
          (storage.foldername(name))[2],
          storage.filename(name)
        )
  );

-- ============================================================================
-- 5 — Der Exportlauf
-- ============================================================================
-- Reihenfolge im Serverpfad: Paket bauen → im Storage ablegen → diese RPC.
-- Die RPC prueft, dass das Paket dort liegt; scheitert die Ablage, kommt es
-- gar nicht erst zum Aufruf. Scheitert ein Beleg, wird **nichts** exportiert:
-- Eine Ausnahme rollt die ganze Transaktion zurueck.
--
-- Den Betrag und die Konten eines Belegs rechnet der Code (Decimal,
-- `src/lib/incoming/datev/booking.ts`). Die RPC rechnet nicht nach, sie
-- **vergleicht**: Brutto = ausgewiesener Bruttobetrag des Belegs, Konten =
-- gespeicherte Kontierung, Summe = Pruefwert. So kann der Code der Datenbank
-- nichts anderes melden, als in ihr steht.
create or replace function public.export_incoming_invoices(
  p_export_id       uuid,
  p_organization_id uuid,
  p_items           jsonb,
  p_format_version  text,
  p_tax_key_version text,
  p_gross_total     numeric,
  p_zip_sha256      text,
  p_gate_token      text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings public.datev_settings;
  v_path     text;
  v_count    integer;
  v_sum      numeric;
  v_bad      uuid;
begin
  -- Nur aus dem Serverpfad: Er hat das Paket gebaut, das hier festgeschrieben
  -- wird. Direkt ueber PostgREST liessen sich sonst Belege ohne Paket als
  -- uebergeben markieren.
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  if p_export_id is null or p_organization_id is null then
    raise exception 'export_incoming_invoices: Lauf und Mandant fehlen' using errcode = '22023';
  end if;

  if auth.uid() is not null
     and (not private.is_member(p_organization_id) or private.account_locked()) then
    raise exception 'export_incoming_invoices: kein Zugriff auf diesen Mandanten' using errcode = '42501';
  end if;

  select * into v_settings from public.datev_settings where organization_id = p_organization_id;
  if v_settings.organization_id is null then
    raise exception 'export_incoming_invoices: DATEV-Einstellungen fehlen' using errcode = '42501';
  end if;

  if jsonb_typeof(p_items) is distinct from 'array'
     or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'export_incoming_invoices: 1 bis 200 Belege je Lauf' using errcode = '22023';
  end if;

  if (select count(distinct x."invoiceId") <> count(*)
        from jsonb_to_recordset(p_items) as x("invoiceId" uuid)) then
    raise exception 'export_incoming_invoices: ein Beleg steht doppelt in der Auswahl' using errcode = '22023';
  end if;

  if exists (select 1 from jsonb_to_recordset(p_items) as x("invoiceId" uuid, "grossTotal" numeric)
              where x."invoiceId" is null or x."grossTotal" is null) then
    raise exception 'export_incoming_invoices: unvollstaendiger Eintrag' using errcode = '22023';
  end if;

  -- Sperren in fester Reihenfolge, damit zwei Laeufe ueber ueberlappende
  -- Auswahlen sich nicht gegenseitig blockieren.
  perform 1
     from public.incoming_invoices i
    where i.id in (select x."invoiceId" from jsonb_to_recordset(p_items) as x("invoiceId" uuid))
    order by i.id
      for update;

  -- Jeder Beleg: eigener Mandant, freigegeben, Betrag und Kontierung wie
  -- gespeichert.
  select x."invoiceId" into v_bad
    from jsonb_to_recordset(p_items) as x(
           "invoiceId" uuid, "grossTotal" numeric, "creditorAccount" text, "expenseAccount" text)
    left join public.incoming_invoices i
           on i.id = x."invoiceId" and i.organization_id = p_organization_id
    left join public.incoming_invoice_accounts ia on ia.incoming_invoice_id = i.id
    left join public.supplier_accounts sa on sa.supplier_id = i.supplier_id
   where i.id is null
      or i.status <> 'approved'
      or i.document_grand_total is distinct from x."grossTotal"
      or coalesce(ia.creditor_account, sa.creditor_account) is distinct from x."creditorAccount"
      or coalesce(ia.expense_account,  sa.expense_account)  is distinct from x."expenseAccount"
   limit 1;

  if found then
    raise exception 'export_incoming_invoices: Beleg % ist nicht exportierbar', v_bad using errcode = '42501';
  end if;

  select count(*), sum(x."grossTotal") into v_count, v_sum
    from jsonb_to_recordset(p_items) as x("grossTotal" numeric);
  if v_sum is distinct from p_gross_total then
    raise exception 'export_incoming_invoices: Summen-Pruefwert stimmt nicht' using errcode = '22023';
  end if;

  v_path := p_organization_id::text || '/datev-exports/' || p_export_id::text || '.zip';
  if not exists (select 1 from storage.objects o where o.bucket_id = 'invoices' and o.name = v_path) then
    raise exception 'export_incoming_invoices: das Paket liegt nicht im Archiv' using errcode = '42501';
  end if;

  insert into public.datev_exports
    (id, organization_id, created_by, item_count, format_version, tax_key_version,
     gross_total, zip_sha256, storage_path, settings)
  values
    (p_export_id, p_organization_id, auth.uid(), v_count, p_format_version, p_tax_key_version,
     p_gross_total, p_zip_sha256, v_path,
     jsonb_build_object(
       'consultantNumber', v_settings.consultant_number,
       'clientNumber',     v_settings.client_number,
       'fiscalYearStart',  v_settings.fiscal_year_start,
       'glAccountLength',  v_settings.gl_account_length,
       'chartOfAccounts',  v_settings.chart_of_accounts));

  -- Unique auf `incoming_invoice_id`: Ein zweiter Export desselben Belegs
  -- scheitert hier, auch bei zwei gleichzeitigen Laeufen.
  insert into public.datev_export_items
    (export_id, organization_id, incoming_invoice_id, datev_document_id,
     creditor_account, expense_account, gross_total)
  select p_export_id, p_organization_id, i.id, i.datev_document_id,
         x."creditorAccount", x."expenseAccount", x."grossTotal"
    from jsonb_to_recordset(p_items) as x(
           "invoiceId" uuid, "grossTotal" numeric, "creditorAccount" text, "expenseAccount" text)
    join public.incoming_invoices i on i.id = x."invoiceId";

  -- Die Marke gilt je Beleg (der Trigger vergleicht mit der eigenen ID).
  declare
    v_id uuid;
  begin
    for v_id in select x."invoiceId" from jsonb_to_recordset(p_items) as x("invoiceId" uuid) loop
      perform set_config('incoming.exporting', v_id::text, true);
      update public.incoming_invoices
         set status = 'exported', exported_at = now()
       where id = v_id;
    end loop;
  end;
  perform set_config('incoming.exporting', '', true);

  return jsonb_build_object('exportId', p_export_id, 'itemCount', v_count);
end;
$$;

comment on function public.export_incoming_invoices(uuid, uuid, jsonb, text, text, numeric, text, text) is
  'Spec 22: schreibt einen DATEV-Exportlauf fest und setzt die Belege auf exported — alles oder nichts. Nur mit Gate-Secret (incoming_checks), nur wenn das Paket im Storage liegt.';

revoke execute on function public.export_incoming_invoices(uuid, uuid, jsonb, text, text, numeric, text, text) from public, anon;
grant  execute on function public.export_incoming_invoices(uuid, uuid, jsonb, text, text, numeric, text, text) to authenticated, service_role;

-- ============================================================================
-- 6 — RLS und Grants
-- ============================================================================
alter table public.datev_settings            enable row level security;
alter table public.supplier_accounts         enable row level security;
alter table public.incoming_invoice_accounts enable row level security;
alter table public.datev_exports             enable row level security;
alter table public.datev_export_items        enable row level security;

create policy datev_settings_all on public.datev_settings
  for all using (private.is_member(organization_id))
        with check (private.is_member(organization_id) and not private.account_locked());
create policy supplier_accounts_all on public.supplier_accounts
  for all using (private.is_member(organization_id))
        with check (private.is_member(organization_id) and not private.account_locked());
create policy incoming_invoice_accounts_all on public.incoming_invoice_accounts
  for all using (private.is_member(organization_id))
        with check (private.is_member(organization_id) and not private.account_locked());
create policy datev_exports_select on public.datev_exports
  for select using (private.is_member(organization_id));
create policy datev_export_items_select on public.datev_export_items
  for select using (private.is_member(organization_id));

grant select, insert, update on public.datev_settings            to authenticated;
grant select, insert, update, delete on public.supplier_accounts         to authenticated;
grant select, insert, update, delete on public.incoming_invoice_accounts to authenticated;
-- Laeufe: nur lesen. Geschrieben wird ausschliesslich ueber die RPC.
grant select on public.datev_exports      to authenticated;
grant select on public.datev_export_items to authenticated;

revoke all on public.datev_settings, public.supplier_accounts, public.incoming_invoice_accounts,
              public.datev_exports, public.datev_export_items from anon;
revoke references, trigger, truncate on public.datev_settings, public.supplier_accounts,
              public.incoming_invoice_accounts, public.datev_exports, public.datev_export_items
  from authenticated;
grant select, insert, update, delete, truncate on public.datev_settings, public.supplier_accounts,
              public.incoming_invoice_accounts, public.datev_exports, public.datev_export_items
  to service_role;

-- ============================================================================
-- 7 — PII-Inventar
-- ============================================================================
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','incoming_invoices','datev_document_id','aufbewahren','Beleg-ID der Verknuepfung Buchung/Beleg im DATEV-Export, GoBD-Nachvollziehbarkeit.'),
('public','datev_settings','organization_id','keine pii','Technischer Schluessel.'),
('public','datev_settings','consultant_number','keine pii','Beraternummer der Kanzlei; Konfigurationswert ohne Personenbezug.'),
('public','datev_settings','client_number','keine pii','Mandantennummer bei der Kanzlei; Konfigurationswert.'),
('public','datev_settings','fiscal_year_start','keine pii','Beginn des Wirtschaftsjahres; Konfigurationswert.'),
('public','datev_settings','gl_account_length','keine pii','Sachkontenlaenge; Konfigurationswert.'),
('public','datev_settings','chart_of_accounts','keine pii','Kontenrahmen; Konfigurationswert.'),
('public','datev_settings','updated_at','keine pii','Zeitpunkt der letzten Aenderung.'),
('public','datev_settings','updated_by','aufbewahren','Nutzerkennung der aendernden Person; pseudonym. Nachvollziehbarkeit der Exporteinstellungen.'),
('public','supplier_accounts','supplier_id','keine pii','Technischer Schluessel.'),
('public','supplier_accounts','organization_id','keine pii','Technischer Schluessel.'),
('public','supplier_accounts','creditor_account','aufbewahren','Kreditorenkonto des Lieferanten; Buchungsgrundlage, § 147 Abs. 1 Nr. 1 AO.'),
('public','supplier_accounts','expense_account','aufbewahren','Standard-Aufwandskonto; Buchungsgrundlage, § 147 Abs. 1 Nr. 1 AO.'),
('public','supplier_accounts','updated_at','keine pii','Zeitpunkt der letzten Aenderung.'),
('public','supplier_accounts','updated_by','aufbewahren','Nutzerkennung der aendernden Person; pseudonym. Nachvollziehbarkeit der Kontierung.'),
('public','incoming_invoice_accounts','incoming_invoice_id','keine pii','Technischer Schluessel.'),
('public','incoming_invoice_accounts','organization_id','keine pii','Technischer Schluessel.'),
('public','incoming_invoice_accounts','creditor_account','aufbewahren','Abweichendes Kreditorenkonto des Belegs; Buchungsgrundlage, § 147 Abs. 1 Nr. 1 AO.'),
('public','incoming_invoice_accounts','expense_account','aufbewahren','Abweichendes Aufwandskonto des Belegs; Buchungsgrundlage, § 147 Abs. 1 Nr. 1 AO.'),
('public','incoming_invoice_accounts','updated_at','keine pii','Zeitpunkt der letzten Aenderung.'),
('public','incoming_invoice_accounts','updated_by','aufbewahren','Nutzerkennung der aendernden Person; pseudonym. Nachvollziehbarkeit der Kontierung.'),
('public','datev_exports','id','keine pii','Technischer Schluessel.'),
('public','datev_exports','organization_id','keine pii','Technischer Schluessel.'),
('public','datev_exports','created_at','keine pii','Zeitpunkt des Laufs.'),
('public','datev_exports','created_by','aufbewahren','Nutzerkennung der exportierenden Person; pseudonym. GoBD-Nachvollziehbarkeit der Uebergabe.'),
('public','datev_exports','item_count','keine pii','Zaehler.'),
('public','datev_exports','format_version','keine pii','Formatversion des Buchungsstapels.'),
('public','datev_exports','tax_key_version','keine pii','Version der Steuerschluessel-Tabelle.'),
('public','datev_exports','gross_total','aufbewahren','Summen-Pruefwert des Laufs, GoBD-Nachvollziehbarkeit.'),
('public','datev_exports','zip_sha256','keine pii','Fingerabdruck des abgelegten Pakets.'),
('public','datev_exports','storage_path','keine pii','Ablageort des Pakets; enthaelt nur Kennungen.'),
('public','datev_exports','settings','keine pii','Exporteinstellungen zum Zeitpunkt des Laufs; Konfigurationswerte.'),
('public','datev_export_items','id','keine pii','Technischer Schluessel.'),
('public','datev_export_items','export_id','keine pii','Technischer Schluessel.'),
('public','datev_export_items','organization_id','keine pii','Technischer Schluessel.'),
('public','datev_export_items','incoming_invoice_id','aufbewahren','Zuordnung des Laufs zum aufbewahrten Beleg, GoBD-Nachvollziehbarkeit.'),
('public','datev_export_items','datev_document_id','aufbewahren','Beleg-ID im Paket, GoBD-Nachvollziehbarkeit.'),
('public','datev_export_items','creditor_account','aufbewahren','Kreditorenkonto zum Zeitpunkt des Exports, § 147 Abs. 1 Nr. 1 AO.'),
('public','datev_export_items','expense_account','aufbewahren','Aufwandskonto zum Zeitpunkt des Exports, § 147 Abs. 1 Nr. 1 AO.'),
('public','datev_export_items','gross_total','aufbewahren','Bruttobetrag des Belegs im Lauf, § 147 Abs. 1 Nr. 1 AO.');
