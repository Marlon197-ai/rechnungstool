-- 22d — DATEV: Aenderungsprotokoll fuer Einstellungen und Kontierung
-- (Review Spec 22, K4)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Einstellungen: Anlegen und Aendern protokolliert (wer, alt, neu);
--      erneutes Speichern ohne Aenderung nicht
--   2  Lieferanten-Kontierung: Anlegen, Aendern, Loeschen — das Protokoll
--      ueberlebt das Loeschen
--   3  Beleg-Kontierung: Anlegen, Aendern, Loeschen
--   4  Nur fortschreibbar: kein direktes Schreiben, kein Aendern, kein Loeschen
--   5  Mandantengrenze

begin;

do $$
declare
  ua uuid := 'c22d1111-1111-4111-8111-111111111111';
  ub uuid := 'c22d2222-2222-4222-8222-222222222222';
  org_a uuid; org_b uuid;
  sup uuid; inv uuid;
  r public.datev_accounting_log;
  blockiert boolean;
  cnt int;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e22da@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e22db@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;

  insert into public.suppliers (organization_id, supplier_key, name) values (org_a, 'DE1', 'L') returning id into sup;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number)
  values (org_a, sup, 'xrechnung_ubl', 'extracted', 'R-1') returning id into inv;

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  -- ==========================================================================
  -- 1 — Einstellungen
  -- ==========================================================================
  insert into public.datev_settings (organization_id, consultant_number, client_number, fiscal_year_start, gl_account_length, chart_of_accounts)
  values (org_a, 1234567, 10001, '2026-01-01', 4, 'SKR03');
  update public.datev_settings set consultant_number = 7654321 where organization_id = org_a;
  -- Erneutes Speichern derselben Werte
  update public.datev_settings set consultant_number = 7654321 where organization_id = org_a;

  select count(*) into cnt from public.datev_accounting_log where subject = 'datev_settings';
  if cnt <> 2 then raise exception 'FAIL 1a: % Eintraege statt 2 (Anlegen, Aendern)', cnt; end if;

  select * into r from public.datev_accounting_log where subject = 'datev_settings' and action = 'insert';
  if r.changed_by is distinct from ua or r.subject_id <> org_a or r.old_values is not null
     or (r.new_values ->> 'consultant_number')::int <> 1234567 then
    raise exception 'FAIL 1b: Anlegen falsch protokolliert: %', row_to_json(r);
  end if;

  select * into r from public.datev_accounting_log where subject = 'datev_settings' and action = 'update';
  if (r.old_values ->> 'consultant_number')::int <> 1234567
     or (r.new_values ->> 'consultant_number')::int <> 7654321
     or r.new_values ->> 'chart_of_accounts' <> 'SKR03' then
    raise exception 'FAIL 1c: Aendern falsch protokolliert: %', row_to_json(r);
  end if;
  if r.new_values ? 'updated_by' then raise exception 'FAIL 1d: Technikspalten im Protokoll'; end if;

  -- ==========================================================================
  -- 2 — Lieferanten-Kontierung
  -- ==========================================================================
  insert into public.supplier_accounts (supplier_id, organization_id, creditor_account, expense_account)
  values (sup, org_a, '70001', '4930');
  update public.supplier_accounts set expense_account = '4940' where supplier_id = sup;
  delete from public.supplier_accounts where supplier_id = sup;

  select count(*) into cnt from public.datev_accounting_log where subject = 'supplier_accounts' and subject_id = sup;
  if cnt <> 3 then raise exception 'FAIL 2a: % Eintraege statt 3', cnt; end if;

  select * into r from public.datev_accounting_log where subject = 'supplier_accounts' and action = 'update';
  if r.old_values ->> 'expense_account' <> '4930' or r.new_values ->> 'expense_account' <> '4940' then
    raise exception 'FAIL 2b: Aendern falsch protokolliert: %', row_to_json(r);
  end if;

  select * into r from public.datev_accounting_log where subject = 'supplier_accounts' and action = 'delete';
  if r.new_values is not null or r.old_values ->> 'creditor_account' <> '70001' then
    raise exception 'FAIL 2c: Loeschen falsch protokolliert: %', row_to_json(r);
  end if;

  -- ==========================================================================
  -- 3 — Beleg-Kontierung
  -- ==========================================================================
  insert into public.incoming_invoice_accounts (incoming_invoice_id, organization_id, expense_account)
  values (inv, org_a, '4950');
  update public.incoming_invoice_accounts set creditor_account = '70002' where incoming_invoice_id = inv;
  delete from public.incoming_invoice_accounts where incoming_invoice_id = inv;

  select count(*) into cnt from public.datev_accounting_log
   where subject = 'incoming_invoice_accounts' and subject_id = inv;
  if cnt <> 3 then raise exception 'FAIL 3a: % Eintraege statt 3', cnt; end if;

  select * into r from public.datev_accounting_log where subject = 'incoming_invoice_accounts' and action = 'update';
  if r.old_values -> 'creditor_account' <> 'null'::jsonb or r.new_values ->> 'creditor_account' <> '70002' then
    raise exception 'FAIL 3b: Aendern falsch protokolliert: %', row_to_json(r);
  end if;

  -- ==========================================================================
  -- 4 — Nur fortschreibbar
  -- ==========================================================================
  blockiert := false;
  begin
    insert into public.datev_accounting_log (organization_id, subject, subject_id, action, new_values)
    values (org_a, 'datev_settings', org_a, 'insert', '{}');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4a: Protokolleintrag direkt geschrieben'; end if;

  blockiert := false;
  begin
    update public.datev_accounting_log set changed_at = now() - interval '1 year' where organization_id = org_a;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4b: Protokoll geaendert'; end if;

  blockiert := false;
  begin
    delete from public.datev_accounting_log where organization_id = org_a;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4c: Protokoll geloescht'; end if;

  -- Auch mit Tabellenrecht (z. B. service_role) haelt der Trigger.
  reset role;
  blockiert := false;
  begin
    update public.datev_accounting_log set changed_at = now() - interval '1 year' where organization_id = org_a;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4d: Protokoll mit Tabellenrecht geaendert'; end if;

  blockiert := false;
  begin
    delete from public.datev_accounting_log where organization_id = org_a;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4e: Protokoll mit Tabellenrecht geloescht'; end if;

  -- ==========================================================================
  -- 5 — Mandantengrenze
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into cnt from public.datev_accounting_log;
  if cnt <> 0 then raise exception 'FAIL 5a: fremder Mandant sieht % Protokolleintraege', cnt; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  select count(*) into cnt from public.datev_accounting_log;
  if cnt <> 8 then raise exception 'FAIL 5b: eigener Mandant sieht % statt 8 Eintraege', cnt; end if;

  reset role;

  raise notice 'OK — Review-Befund K4 aus Spec 22 behoben';
end $$;

select '22d-accounting-log: alle Pruefungen bestanden' as ergebnis;

rollback;
