-- 17d — Eingangsrechnungen: Review 04.10.2026, Befunde N1–N3
-- (references/review-spec17-2026-10-04.md)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   N1  Eingangs-/Anlagezeitpunkt beim Anlegen erzwungen, danach mit dem
--       Datei-Hash unveraenderbar — fuer jede Rolle, auch `postgres`
--   N2  `tax_breakdown` / `document_allowance_charges`: Liste, <= 32, <= 64 KiB
--   N3  TRUNCATE auf GoBD-Tabellen abgewiesen, auch fuer `service_role`
--
-- Alles laeuft als `postgres` bzw. `service_role`: Die Zusicherungen sollen
-- gerade dort gelten, wo keine RLS und keine Spaltenrechte greifen.

begin;

do $$
declare
  ua uuid := 'c17d1111-1111-4111-8111-111111111111';
  org_a uuid;
  sup_a uuid;
  inv uuid;
  r record;
  blockiert boolean;
  msg text;
  t text;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e17da@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;

  insert into public.suppliers (organization_id, supplier_key, name) values (org_a, 'DE17D', 'Lieferant D') returning id into sup_a;

  -- ==========================================================================
  -- N1 — Zeitstempel beim Anlegen
  -- ==========================================================================
  insert into public.incoming_invoices
    (organization_id, supplier_id, source, status, external_number, received_at, created_at, file_sha256)
  values
    (org_a, sup_a, 'xrechnung_ubl', 'extracted', 'D-1',
     '2020-01-01 00:00:00+00', '2020-01-01 00:00:00+00', repeat('a', 64))
  returning id into inv;

  select received_at, created_at, file_sha256 into r from public.incoming_invoices where id = inv;
  if r.received_at <> now() then raise exception 'FAIL N1a: received_at vom Aufrufer uebernommen (%)', r.received_at; end if;
  if r.created_at <> now() then raise exception 'FAIL N1b: created_at vom Aufrufer uebernommen (%)', r.created_at; end if;
  if r.file_sha256 <> repeat('a', 64) then raise exception 'FAIL N1c: file_sha256 beim Anlegen veraendert'; end if;

  -- N1 — danach unveraenderbar
  blockiert := false;
  begin
    update public.incoming_invoices set received_at = now() - interval '1 day' where id = inv;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL N1d: received_at nachtraeglich geaendert'; end if;

  blockiert := false;
  begin
    update public.incoming_invoices set created_at = now() - interval '1 day' where id = inv;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL N1e: created_at nachtraeglich geaendert'; end if;

  blockiert := false;
  begin
    update public.incoming_invoices set file_sha256 = repeat('b', 64) where id = inv;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL N1f: file_sha256 nachtraeglich geaendert'; end if;

  -- Gegenprobe: andere Spalten bleiben fuer erlaubte Pfade schreibbar.
  update public.incoming_invoices set external_number = 'D-1b' where id = inv;

  -- ==========================================================================
  -- N2 — jsonb-Grenzen
  -- ==========================================================================
  -- Gegenprobe: 32 Eintraege und NULL sind zulaessig.
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number,
                                        tax_breakdown, document_allowance_charges)
  select org_a, sup_a, 'xrechnung_ubl', 'extracted', 'D-32',
         (select jsonb_agg(jsonb_build_object('rate', '19')) from generate_series(1, 32)),
         (select jsonb_agg(jsonb_build_object('amount', '1.00')) from generate_series(1, 32));
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number,
                                        tax_breakdown, document_allowance_charges)
  values (org_a, sup_a, 'xrechnung_ubl', 'extracted', 'D-NULL', null, null);

  foreach t in array array['tax_breakdown', 'document_allowance_charges'] loop
    -- kein Array
    blockiert := false;
    begin
      execute format(
        'insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, %I)
         values ($1, $2, ''xrechnung_ubl'', ''extracted'', ''D-OBJ'', ''{}''::jsonb)', t)
        using org_a, sup_a;
    exception when check_violation then blockiert := true; end;
    if not blockiert then raise exception 'FAIL N2a: % als Objekt angenommen', t; end if;

    -- 33 Eintraege
    blockiert := false;
    begin
      execute format(
        'insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, %I)
         select $1, $2, ''xrechnung_ubl'', ''extracted'', ''D-33'',
                (select jsonb_agg(jsonb_build_object(''x'', ''1'')) from generate_series(1, 33))', t)
        using org_a, sup_a;
    exception when check_violation then blockiert := true; end;
    if not blockiert then raise exception 'FAIL N2b: % mit 33 Eintraegen angenommen', t; end if;

    -- ueber 64 KiB in wenigen Eintraegen
    blockiert := false;
    begin
      execute format(
        'insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, %I)
         values ($1, $2, ''xrechnung_ubl'', ''extracted'', ''D-BIG'',
                 jsonb_build_array(jsonb_build_object(''x'', repeat(''y'', 70000))))', t)
        using org_a, sup_a;
    exception when check_violation then blockiert := true; end;
    if not blockiert then raise exception 'FAIL N2c: % mit ueber 64 KiB angenommen', t; end if;
  end loop;

  -- ==========================================================================
  -- N3 — TRUNCATE
  -- ==========================================================================
  -- `cascade`, damit die Fremdschluessel nicht schon vorher abweisen: Gemessen
  -- werden soll der Trigger, nicht die Referenzpruefung.
  foreach t in array array[
    'suppliers', 'incoming_invoices', 'incoming_invoice_lines', 'incoming_invoice_findings',
    'incoming_invoice_manual_bookings', 'datev_exports', 'datev_export_items',
    'datev_accounting_log', 'invoices', 'invoice_items'
  ] loop
    -- als Eigentuemer
    -- Die Meldung muss **diese** Tabelle nennen: Mit `cascade` wuerde sonst
    -- der Trigger einer abhaengigen Tabelle den fehlenden eigenen verdecken.
    msg := null;
    begin
      execute format('truncate public.%I cascade', t);
    exception when insufficient_privilege then get stacked diagnostics msg = message_text; end;
    if msg is null or position(format('public.%s ', t) in msg) = 0 then
      raise exception 'FAIL N3a: TRUNCATE auf % als postgres nicht vom eigenen Trigger abgewiesen (%)', t, msg;
    end if;

    -- als service_role (hat das Recht, Spec 15)
    msg := null;
    begin
      set local role service_role;
      execute format('truncate public.%I cascade', t);
    exception when insufficient_privilege then get stacked diagnostics msg = message_text; end;
    reset role;
    if msg is null or position(format('public.%s ', t) in msg) = 0 then
      raise exception 'FAIL N3b: TRUNCATE auf % als service_role nicht vom eigenen Trigger abgewiesen (%)', t, msg;
    end if;
  end loop;

  -- Der Beleg ist nach allen Versuchen noch da.
  if not exists (select 1 from public.incoming_invoices where id = inv) then
    raise exception 'FAIL N3c: Beleg nach TRUNCATE-Versuchen verschwunden';
  end if;

  raise notice '17d: N1–N3 gruen';
end;
$$;

rollback;
