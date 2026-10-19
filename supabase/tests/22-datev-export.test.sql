-- 22 — Eingang: DATEV-Export (DB-Anteil)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Einstellungen: ohne sie ist der Export gesperrt; Werte validiert
--   2  `exported` setzt nur der Exportlauf, nicht ein direktes UPDATE
--   3  Storage: Paket nur unter {org}/datev-exports/{uuid}.zip, nur einmal
--   4  Atomaritaet: ein nicht exportierbarer Beleg in der Auswahl → nichts
--      exportiert, kein Lauf (auch bei falschem Betrag, Konto, Pruefwert,
--      fehlendem Paket, fehlendem Gate)
--   5  Erfolgreicher Lauf: Belege exported, Lauf und Positionen angelegt
--   6  Doppel-Export ausgeschlossen
--   7  Unveraenderbarkeit: Beleg, Kontierung, Lauf, Beleg-ID
--   8  Mandantengrenze

begin;

-- Seit Review Spec 20 (G1) verlangt die Freigabe eine gelungene
-- Formatpruefung (`validated_at`). Belege dieses Tests gelten als validiert,
-- sofern ein Abschnitt nichts anderes sagt; die Freigabesperre ohne
-- Validierung prueft `20-incoming-checks.test.sql` (Abschnitt 11). Nur in
-- dieser Transaktion (ROLLBACK).
alter table public.incoming_invoices alter column validated_at set default now();

insert into private.gate_secrets (name, secret)
values ('incoming_checks', 'test-secret-datev-0123456789abcdef012345')
on conflict (name) do update set secret = excluded.secret;

do $$
declare
  tok constant text := 'test-secret-datev-0123456789abcdef012345';
  ua uuid := 'c2211111-1111-1111-1111-111111111111';
  ub uuid := 'c2222222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;
  sup uuid;
  i1 uuid; i2 uuid; i3 uuid;
  ex1 uuid := 'e2200000-0000-4000-8000-000000000001';
  ex2 uuid := 'e2200000-0000-4000-8000-000000000002';
  ex3 uuid := 'e2200000-0000-4000-8000-000000000003';
  items jsonb;
  bad   jsonb;
  doc_id uuid;
  v_status text;
  blockiert boolean;
  cnt int;
  sha constant text := repeat('a', 64);
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e22a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e22b@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;

  -- Lieferant und drei Belege; i1 und i2 werden freigegeben, i3 nicht.
  insert into public.suppliers (organization_id, supplier_key, name)
  values (org_a, 'DE987654321', 'Büro Müller GmbH') returning id into sup;

  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, supplier_key, document_grand_total)
  values (org_a, sup, 'xrechnung_ubl', 'extracted', 'R-1', 'DE987654321', 119.00) returning id into i1;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, supplier_key, document_grand_total)
  values (org_a, sup, 'xrechnung_ubl', 'extracted', 'R-2', 'DE987654321', 53.50) returning id into i2;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, supplier_key, document_grand_total)
  values (org_a, sup, 'xrechnung_ubl', 'extracted', 'R-3', 'DE987654321', 10.00) returning id into i3;

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  perform public.apply_incoming_checks(i1, '[]', null, tok);
  perform public.apply_incoming_checks(i2, '[]', null, tok);
  perform public.apply_incoming_checks(i3, '[]', null, tok);
  update public.incoming_invoices set status = 'approved' where id in (i1, i2);

  insert into public.supplier_accounts (supplier_id, organization_id, creditor_account, expense_account)
  values (sup, org_a, '70001', '4930');
  -- i2 weicht beim Aufwandskonto ab.
  insert into public.incoming_invoice_accounts (incoming_invoice_id, organization_id, expense_account)
  values (i2, org_a, '4940');

  items := jsonb_build_array(
    jsonb_build_object('invoiceId', i1, 'grossTotal', '119.00', 'creditorAccount', '70001', 'expenseAccount', '4930'),
    jsonb_build_object('invoiceId', i2, 'grossTotal', '53.50',  'creditorAccount', '70001', 'expenseAccount', '4940'));

  -- Seit Review Spec 22 (K3) braucht das Ablegen eine Reservierung aus dem
  -- Serverpfad; die eigenen Pruefungen dazu stehen in 22e.
  perform public.reserve_datev_export_upload(ex1, org_a, tok);
  insert into storage.objects (bucket_id, name)
  values ('invoices', org_a || '/datev-exports/' || ex1 || '.zip');

  -- ==========================================================================
  -- 1 — Ohne Einstellungen gesperrt
  -- ==========================================================================
  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex1, org_a, items, 'test', 'test', 172.50, sha, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1a: Export ohne DATEV-Einstellungen ging durch'; end if;

  blockiert := false;
  begin
    insert into public.datev_settings (organization_id, consultant_number, client_number, fiscal_year_start, gl_account_length, chart_of_accounts)
    values (org_a, 1234567, 10001, '2026-01-02', 4, 'SKR03');
  exception when check_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1b: Wirtschaftsjahr ohne Monatsersten angenommen'; end if;

  blockiert := false;
  begin
    insert into public.datev_settings (organization_id, consultant_number, client_number, fiscal_year_start, gl_account_length, chart_of_accounts)
    values (org_a, 1234567, 10001, '2026-01-01', 4, 'SKR99');
  exception when check_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1c: unbekannter Kontenrahmen angenommen'; end if;

  blockiert := false;
  begin
    insert into public.supplier_accounts (supplier_id, organization_id, creditor_account, expense_account)
    values (sup, org_a, '70A01', '4930');
  exception when check_violation or unique_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1d: Kontonummer mit Buchstaben angenommen'; end if;

  -- Grenzen des DATEV-Headers (Felder 11, 12, 14), Migration 20261016090000.
  blockiert := false;
  begin
    insert into public.datev_settings (organization_id, consultant_number, client_number, fiscal_year_start, gl_account_length, chart_of_accounts)
    values (org_a, 1000, 10001, '2026-01-01', 4, 'SKR03');
  exception when check_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1e: Beraternummer unter 1001 angenommen'; end if;

  blockiert := false;
  begin
    insert into public.datev_settings (organization_id, consultant_number, client_number, fiscal_year_start, gl_account_length, chart_of_accounts)
    values (org_a, 1234567, 100000, '2026-01-01', 4, 'SKR03');
  exception when check_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1f: Mandantennummer ueber 99999 angenommen'; end if;

  blockiert := false;
  begin
    insert into public.datev_settings (organization_id, consultant_number, client_number, fiscal_year_start, gl_account_length, chart_of_accounts)
    values (org_a, 1234567, 10001, '2026-01-01', 9, 'SKR03');
  exception when check_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1g: Sachkontenlaenge 9 angenommen'; end if;

  insert into public.datev_settings (organization_id, consultant_number, client_number, fiscal_year_start, gl_account_length, chart_of_accounts)
  values (org_a, 1234567, 10001, '2026-01-01', 4, 'SKR03');

  -- ==========================================================================
  -- 2 — `exported` nur ueber den Lauf
  -- ==========================================================================
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'exported', exported_at = now() where id = i1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2a: approved -> exported per UPDATE ging durch'; end if;

  -- ==========================================================================
  -- 3 — Storage
  -- ==========================================================================
  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name)
    values ('invoices', org_b || '/datev-exports/' || ex2 || '.zip');
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3a: Paket in fremdem Mandantenordner abgelegt'; end if;

  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name)
    values ('invoices', org_a || '/datev-exports/paket.zip');
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3b: Paket ohne Lauf-ID als Namen abgelegt'; end if;

  -- ==========================================================================
  -- 4 — Atomaritaet: nichts oder alles
  -- ==========================================================================
  -- (a) ein nicht freigegebener Beleg in der Auswahl
  bad := items || jsonb_build_array(
    jsonb_build_object('invoiceId', i3, 'grossTotal', '10.00', 'creditorAccount', '70001', 'expenseAccount', '4930'));
  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex1, org_a, bad, 'test', 'test', 182.50, sha, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4a: Auswahl mit nicht freigegebenem Beleg exportiert'; end if;

  select count(*) into cnt from public.incoming_invoices where id in (i1, i2) and status = 'approved';
  if cnt <> 2 then raise exception 'FAIL 4b: nach gescheitertem Lauf sind nur % Belege approved', cnt; end if;
  select count(*) into cnt from public.datev_exports;
  if cnt <> 0 then raise exception 'FAIL 4c: gescheiterter Lauf hat % Laeufe hinterlassen', cnt; end if;

  -- (b) Betrag weicht vom Beleg ab
  bad := jsonb_set(items, '{0,grossTotal}', '"118.99"');
  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex1, org_a, bad, 'test', 'test', 172.49, sha, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4d: abweichender Bruttobetrag angenommen'; end if;

  -- (c) Konto weicht von der gespeicherten Kontierung ab
  bad := jsonb_set(items, '{1,expenseAccount}', '"4930"');
  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex1, org_a, bad, 'test', 'test', 172.50, sha, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4e: abweichende Kontierung angenommen'; end if;

  -- (d) Summen-Pruefwert falsch
  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex1, org_a, items, 'test', 'test', 172.51, sha, tok);
  exception when invalid_parameter_value then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4f: falscher Summen-Pruefwert angenommen'; end if;

  -- (e) Paket liegt nicht im Storage (ex2 hat keine Datei)
  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex2, org_a, items, 'test', 'test', 172.50, sha, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4g: Lauf ohne abgelegtes Paket festgeschrieben'; end if;

  -- (f) ohne Gate (direkter PostgREST-Aufruf)
  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex1, org_a, items, 'test', 'test', 172.50, sha, 'falsch');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4h: Export ohne Gate-Secret'; end if;

  -- (g) derselbe Beleg zweimal in der Auswahl
  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex1, org_a, items || items->0, 'test', 'test', 291.50, sha, tok);
  exception when invalid_parameter_value then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4i: doppelter Beleg in der Auswahl angenommen'; end if;

  select count(*) into cnt from public.incoming_invoices where id in (i1, i2) and status = 'approved';
  if cnt <> 2 then raise exception 'FAIL 4j: gescheiterte Laeufe haben Belege veraendert'; end if;

  -- ==========================================================================
  -- 5 — Erfolgreicher Lauf
  -- ==========================================================================
  perform public.export_incoming_invoices(ex1, org_a, items, 'test', 'test', 172.50, sha, tok);

  select count(*) into cnt from public.incoming_invoices
   where id in (i1, i2) and status = 'exported' and exported_at is not null;
  if cnt <> 2 then raise exception 'FAIL 5a: nur % Belege exported', cnt; end if;
  select count(*) into cnt from public.datev_export_items where export_id = ex1;
  if cnt <> 2 then raise exception 'FAIL 5b: % Positionen im Lauf', cnt; end if;
  if (select gross_total from public.datev_exports where id = ex1) <> 172.50 then
    raise exception 'FAIL 5c: Summen-Pruefwert nicht gespeichert';
  end if;
  if (select settings->>'chartOfAccounts' from public.datev_exports where id = ex1) <> 'SKR03' then
    raise exception 'FAIL 5d: Einstellungen nicht im Lauf festgehalten';
  end if;
  if (select i.datev_document_id from public.incoming_invoices i where i.id = i1)
     <> (select x.datev_document_id from public.datev_export_items x where x.incoming_invoice_id = i1) then
    raise exception 'FAIL 5e: Beleg-ID im Lauf weicht vom Beleg ab';
  end if;

  -- ==========================================================================
  -- 6 — Kein zweiter Export
  -- ==========================================================================
  -- Ein weiteres Paket fuer den alten Lauf laesst sich nicht unterschieben ...
  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name)
    values ('invoices', org_a || '/datev-exports/' || ex1 || '.zip');
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 6a: Paket eines festgeschriebenen Laufs ersetzt'; end if;

  -- ... und ein neuer Lauf mit denselben Belegen scheitert.
  perform public.reserve_datev_export_upload(ex3, org_a, tok);
  insert into storage.objects (bucket_id, name)
  values ('invoices', org_a || '/datev-exports/' || ex3 || '.zip');
  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex3, org_a, items, 'test', 'test', 172.50, sha, tok);
  exception when insufficient_privilege or unique_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 6b: derselbe Beleg zweimal exportiert'; end if;

  -- ==========================================================================
  -- 7 — Unveraenderbarkeit
  -- ==========================================================================
  blockiert := false;
  begin
    update public.incoming_invoices set external_number = 'R-1X' where id = i1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 7a: exportierter Beleg geaendert'; end if;

  blockiert := false;
  begin
    update public.incoming_invoice_accounts set expense_account = '4950' where incoming_invoice_id = i2;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 7b: Kontierung eines exportierten Belegs geaendert'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoice_accounts (incoming_invoice_id, organization_id, expense_account)
    values (i1, org_a, '4950');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 7c: Kontierung an exportierten Beleg gehaengt'; end if;

  -- Laeufe: kein Schreibrecht fuer authenticated, und selbst der Eigentuemer
  -- der Tabelle scheitert am Append-only-Trigger.
  blockiert := false;
  begin
    update public.datev_exports set item_count = 1 where id = ex1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 7d: Lauf als authenticated geaendert'; end if;

  reset role;
  blockiert := false;
  begin
    update public.datev_exports set item_count = 1 where id = ex1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 7e: Lauf am Trigger vorbei geaendert'; end if;

  blockiert := false;
  begin
    delete from public.datev_export_items where export_id = ex1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 7f: Position eines Laufs geloescht'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  blockiert := false;
  begin
    update public.incoming_invoices set datev_document_id = gen_random_uuid() where id = i3;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 7g: Beleg-ID geaendert'; end if;

  -- Die Kontierung eines noch nicht exportierten Belegs bleibt aenderbar.
  insert into public.incoming_invoice_accounts (incoming_invoice_id, organization_id, creditor_account)
  values (i3, org_a, '70002');
  update public.incoming_invoice_accounts set creditor_account = '70003' where incoming_invoice_id = i3;
  delete from public.incoming_invoice_accounts where incoming_invoice_id = i3;
  get diagnostics cnt = row_count;
  if cnt <> 1 then raise exception 'FAIL 7h: Kontierung eines offenen Belegs liess sich nicht loesen'; end if;

  -- ==========================================================================
  -- 8 — Mandantengrenze
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);

  select count(*) into cnt from public.datev_exports;
  if cnt <> 0 then raise exception 'FAIL 8a: fremder Lauf sichtbar'; end if;
  select count(*) into cnt from public.datev_export_items;
  if cnt <> 0 then raise exception 'FAIL 8b: fremde Laufpositionen sichtbar'; end if;
  select count(*) into cnt from public.datev_settings;
  if cnt <> 0 then raise exception 'FAIL 8c: fremde Einstellungen sichtbar'; end if;
  select count(*) into cnt from public.supplier_accounts;
  if cnt <> 0 then raise exception 'FAIL 8d: fremde Kontierung sichtbar'; end if;

  -- B exportiert im Namen von A
  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex3, org_a, items, 'test', 'test', 172.50, sha, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 8e: Export fuer fremden Mandanten'; end if;

  -- B exportiert Belege von A unter eigenem Mandanten
  insert into public.datev_settings (organization_id, consultant_number, client_number, fiscal_year_start, gl_account_length, chart_of_accounts)
  values (org_b, 7654321, 20002, '2026-01-01', 4, 'SKR04');
  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex3, org_b, items, 'test', 'test', 172.50, sha, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 8f: fremde Belege unter eigenem Mandanten exportiert'; end if;

  -- B legt eine Kontierung an einen Beleg von A
  blockiert := false;
  begin
    insert into public.incoming_invoice_accounts (incoming_invoice_id, organization_id, creditor_account)
    values (i3, org_b, '70009');
  exception when foreign_key_violation or insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 8g: Kontierung an fremden Beleg gehaengt'; end if;

  reset role;

  select status::text into v_status from public.incoming_invoices where id = i3;
  if v_status <> 'checked' then raise exception 'FAIL 8h: Beleg von A steht auf %', v_status; end if;

  raise notice 'OK — alle DB-seitigen Pruefungen aus Spec 22 bestanden';
end $$;

select '22-datev-export: alle Pruefungen bestanden' as ergebnis;

rollback;
