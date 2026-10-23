-- 17e — Eingangsseite: Tabellenrechte von anon und authenticated
-- (Migration 20261006120000_eingang_rechte_angleich)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--
-- Die Standardrechte fuer neue Tabellen unterscheiden sich zwischen gehosteter
-- Instanz und lokalem Stack. Dieser Test haelt den **genauen** Soll-Stand fest:
-- Jedes Recht, das nicht in der Liste steht, ist ein Fehler — auch TRUNCATE,
-- REFERENCES, TRIGGER und MAINTAIN, die keine Policy und kein Zeilen-Trigger
-- abfaengt. Er laeuft deshalb gegen beide Umgebungen gleich.

begin;

do $$
declare
  privs constant text[] := array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'];
  soll jsonb := jsonb_build_object(
    'suppliers',                        '["SELECT","INSERT","UPDATE","DELETE"]'::jsonb,
    'supplier_accounts',                '["SELECT","INSERT","UPDATE","DELETE"]'::jsonb,
    'incoming_invoice_accounts',        '["SELECT","INSERT","UPDATE","DELETE"]'::jsonb,
    'incoming_invoices',                '["SELECT","DELETE"]'::jsonb,
    'incoming_invoice_lines',           '["SELECT"]'::jsonb,
    'incoming_invoice_findings',        '["SELECT","INSERT","UPDATE"]'::jsonb,
    'purchase_orders',                  '["SELECT"]'::jsonb,
    'purchase_order_lines',             '["SELECT"]'::jsonb,
    'incoming_invoice_po_matches',      '["SELECT"]'::jsonb,
    'purchase_order_tolerances',        '["SELECT","INSERT","UPDATE"]'::jsonb,
    'purchase_order_tolerance_log',     '["SELECT"]'::jsonb,
    'purchase_order_sync_runs',         '["SELECT","INSERT"]'::jsonb,
    'datev_settings',                   '["SELECT","INSERT","UPDATE"]'::jsonb,
    'datev_exports',                    '["SELECT"]'::jsonb,
    'datev_export_items',               '["SELECT"]'::jsonb,
    'datev_accounting_log',             '["SELECT"]'::jsonb,
    'incoming_invoice_manual_bookings', '["SELECT","INSERT"]'::jsonb,
    'datev_export_uploads',             '["SELECT"]'::jsonb,
    'incoming_invoice_edits',           '["SELECT"]'::jsonb
  );
  t text;
  p text;
  erwartet boolean;
  ist boolean;
  spalten text;
begin
  for t in select jsonb_object_keys(soll) loop
    foreach p in array privs loop
      erwartet := (soll -> t) ? p;

      ist := has_table_privilege('authenticated', 'public.' || t, p);
      if ist <> erwartet then
        raise exception 'FAIL: authenticated % auf % ist %, erwartet %', p, t, ist, erwartet;
      end if;

      if has_table_privilege('anon', 'public.' || t, p) then
        raise exception 'FAIL: anon hat % auf %', p, t;
      end if;
    end loop;

    -- Keine Spaltenrechte an der Tabelle vorbei (ausser dem einen unten).
    if exists (
      select 1 from information_schema.column_privileges c
       where c.table_schema = 'public' and c.table_name = t
         and c.grantee = 'anon'
    ) then
      raise exception 'FAIL: anon hat Spaltenrechte auf %', t;
    end if;

    if t <> 'incoming_invoices' and exists (
      select 1 from information_schema.column_privileges c
       where c.table_schema = 'public' and c.table_name = t
         and c.grantee = 'authenticated'
         and not ((soll -> t) ? c.privilege_type)
    ) then
      raise exception 'FAIL: Spaltenrecht ausserhalb der Tabellenrechte auf %', t;
    end if;
  end loop;

  -- Beleg: UPDATE nur auf Zustand und Entscheidung (Review Spec 18, D1a).
  select string_agg(c.column_name, ',' order by c.column_name) into spalten
    from information_schema.column_privileges c
   where c.table_schema = 'public' and c.table_name = 'incoming_invoices'
     and c.grantee = 'authenticated' and c.privilege_type = 'UPDATE';
  if spalten is distinct from 'po_assignment,purchase_order_id,rejection_note,rejection_reason,status' then
    raise exception 'FAIL: UPDATE-Spalten auf incoming_invoices sind %', spalten;
  end if;

  if exists (
    select 1 from information_schema.column_privileges c
     where c.table_schema = 'public' and c.table_name = 'incoming_invoices'
       and c.grantee = 'authenticated'
       and c.privilege_type not in ('SELECT', 'DELETE', 'UPDATE')
  ) then
    raise exception 'FAIL: weitere Spaltenrechte auf incoming_invoices';
  end if;

  raise notice '17e: Rechte der Eingangsseite gruen';
end;
$$;

rollback;
