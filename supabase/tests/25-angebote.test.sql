-- 25 — Angebote: Datenmodell und Uebernahme (Spec 23 A, guidelines 035)
-- (Migration 20261118120000_spec23a_quotes)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Anlegen und Speichern: Entwurf ohne Nummer, update_quote_draft atomar
--   2  Status und Nummer sind fuer den Client nicht setzbar
--   3  Uebernahme: Rechnung mit quote_id vergibt Nummer, setzt invoiced
--   4  Zweite Rechnung zum selben Angebot scheitert, keine zweite Nummer
--   5  invoiced ist unveraenderbar (Kopf, Positionen, Loeschen)
--   6  Nummern lueckenlos je Mandant und Jahr
--   7  Rueckfall: Entwurf geloescht → draft, Nummer bleibt, erneut uebernehmbar
--   8  Rueckfall nach Storno; Bezug an der Rechnung ist unveraenderbar
--   9  Fremder Mandant sieht und aendert nichts; anon hat keine Rechte
--  10  Nummeriertes Angebot ist fuer den Nutzer nicht loeschbar
--  11  PII-Inventar deckt die neuen Spalten ab
--  12  Loeschlauf laesst Angebote stehen (seit Spec 23 B, Entscheidung B)

begin;

do $$
declare
  ua uuid := 'c2501111-1111-4111-8111-111111111111';
  ub uuid := 'c2502222-2222-4222-8222-222222222222';
  org_a uuid; org_b uuid;
  q1 uuid; q2 uuid; q3 uuid; q4 uuid; qb uuid;
  inv1 uuid; inv2 uuid; inv3 uuid;
  ok boolean; blockiert boolean;
  cnt int; v_status text; v_number text; v_number2 text; v_net numeric; v_name text;

  head jsonb := '{
    "issue_date": "2026-11-18", "valid_until": "2026-12-18", "currency": "EUR",
    "buyer_reference": null, "buyer_name": "Kunde GmbH", "buyer_address_line1": "Weg 1",
    "buyer_address_line2": null, "buyer_postal_code": "10115", "buyer_city": "Berlin",
    "buyer_country_code": "DE", "buyer_vat_id": null, "buyer_email": null,
    "intro": "Gerne bieten wir an:", "notes": null,
    "is_small_business": false, "small_business_note": null,
    "total_net": "100.00", "total_tax": "19.00", "total_gross": "119.00",
    "tax_breakdown": [{"taxCategory":"S","taxRate":"19.00","taxableAmount":"100.00","taxAmount":"19.00","exemptionReason":null}]
  }';
  items jsonb := '[
    {"position":1,"description":"A","quantity":"1","unit_price":"60.00","tax_rate":"19","tax_category":"S","unit_code":"C62","line_net":"60.00"},
    {"position":2,"description":"B","quantity":"2","unit_price":"20.00","tax_rate":"19","tax_category":"S","unit_code":"C62","line_net":"40.00"}
  ]';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c25-a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c25-b@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  if org_a is null or org_b is null then raise exception 'SETUP: keine Organisationen'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  -- ==========================================================================
  -- 1 — Anlegen und Speichern
  -- ==========================================================================
  insert into public.quotes (organization_id, issue_date, valid_until, buyer_name)
  values (org_a, '2026-11-18', '2026-12-18', 'Alt AG') returning id into q1;

  ok := public.update_quote_draft(q1, org_a, head, items);
  if not ok then raise exception 'FAIL 1a: Angebot nicht gespeichert'; end if;
  select total_net, number, status into v_net, v_number, v_status from public.quotes where id = q1;
  select count(*) into cnt from public.quote_items where quote_id = q1;
  if v_net <> 100 or v_number is not null or v_status <> 'draft' or cnt <> 2 then
    raise exception 'FAIL 1b: % / % / % / %', v_net, v_number, v_status, cnt;
  end if;

  blockiert := false;
  begin
    perform public.update_quote_draft(q1, org_a, head || '{"valid_until":"2026-11-01"}', items);
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 1c: Gueltig-bis vor Angebotsdatum angenommen'; end if;

  -- ==========================================================================
  -- 2 — Status und Nummer nicht durch den Client
  -- ==========================================================================
  blockiert := false;
  begin
    update public.quotes set number = 'AN-2026-0001', numbered_at = now() where id = q1;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 2a: Nummer vom Client gesetzt'; end if;

  -- invoiced verletzt bereits die Policy (with check status = draft).
  blockiert := false;
  begin
    update public.quotes set status = 'invoiced' where id = q1;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 2b: Status vom Client gesetzt'; end if;

  blockiert := false;
  begin
    insert into public.quotes (organization_id, valid_until, number, numbered_at)
    values (org_a, '2026-12-31', 'AN-2026-0099', now());
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 2c: Angebot mit Nummer angelegt'; end if;

  -- ==========================================================================
  -- 3 — Uebernahme
  -- ==========================================================================
  insert into public.invoices (organization_id, buyer_name, total_net, total_tax, total_gross, quote_id)
  values (org_a, 'Kunde GmbH', 100, 19, 119, q1) returning id into inv1;

  select status, number into v_status, v_number from public.quotes where id = q1;
  if v_status <> 'invoiced' or v_number <> 'AN-2026-0001' then
    raise exception 'FAIL 3a: % / %', v_status, v_number;
  end if;

  -- Verweis in BT-22, gesetzt vom Trigger (guidelines 035 P. 6)
  select notes into v_name from public.invoices where id = inv1;
  if v_name is distinct from 'Bezug: Angebot AN-2026-0001 vom 18.11.2026' then
    raise exception 'FAIL 3b: Verweis in BT-22 = %', v_name;
  end if;

  -- ==========================================================================
  -- 4 — Keine zweite Rechnung
  -- ==========================================================================
  blockiert := false;
  begin
    insert into public.invoices (organization_id, buyer_name, quote_id)
    values (org_a, 'Kunde GmbH', q1);
  exception when unique_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4a: zweite Rechnung zum Angebot'; end if;
  select count(*) into cnt from public.invoices where quote_id = q1;
  select number into v_number2 from public.quotes where id = q1;
  if cnt <> 1 or v_number2 <> v_number then
    raise exception 'FAIL 4b: % Rechnungen, Nummer %', cnt, v_number2;
  end if;

  -- ==========================================================================
  -- 5 — invoiced ist unveraenderbar
  -- ==========================================================================
  ok := public.update_quote_draft(q1, org_a, head || '{"buyer_name":"X"}', items);
  if ok then raise exception 'FAIL 5a: invoiced ueber RPC geaendert'; end if;

  update public.quotes set buyer_name = 'X' where id = q1;   -- Policy: 0 Zeilen
  select count(*) into cnt from public.quotes where id = q1 and buyer_name = 'X';
  if cnt <> 0 then raise exception 'FAIL 5b: invoiced direkt geaendert'; end if;

  blockiert := false;
  begin
    insert into public.quote_items (quote_id, position, description, quantity, unit_price, tax_rate, line_net)
    values (q1, 3, 'C', 1, 1, 19, 1);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5c: Position an invoiced angehaengt'; end if;

  delete from public.quotes where id = q1;                    -- Policy: 0 Zeilen
  if not exists (select 1 from public.quotes where id = q1) then
    raise exception 'FAIL 5d: invoiced geloescht';
  end if;

  -- ==========================================================================
  -- 6 — Nummern lueckenlos
  -- ==========================================================================
  insert into public.quotes (organization_id, issue_date, valid_until) values (org_a, '2026-11-18', '2026-12-18') returning id into q2;
  insert into public.quotes (organization_id, issue_date, valid_until) values (org_a, '2025-12-30', '2026-01-30') returning id into q3;
  -- q4 bleibt ohne Rechnung (Pruefung 9e)
  insert into public.quotes (organization_id, issue_date, valid_until) values (org_a, '2026-11-18', '2026-12-18') returning id into q4;

  insert into public.invoices (organization_id, quote_id) values (org_a, q2) returning id into inv2;
  insert into public.invoices (organization_id, quote_id) values (org_a, q3) returning id into inv3;

  select number into v_number from public.quotes where id = q2;
  select number into v_number2 from public.quotes where id = q3;
  if v_number <> 'AN-2026-0002' or v_number2 <> 'AN-2025-0001' then
    raise exception 'FAIL 6a: % / %', v_number, v_number2;
  end if;

  -- ==========================================================================
  -- 7 — Rueckfall beim Loeschen des Entwurfs
  -- ==========================================================================
  delete from public.invoices where id = inv2;
  select status, number into v_status, v_number from public.quotes where id = q2;
  if v_status <> 'draft' or v_number <> 'AN-2026-0002' then
    raise exception 'FAIL 7a: % / %', v_status, v_number;
  end if;

  ok := public.update_quote_draft(q2, org_a, head, items);
  if not ok then raise exception 'FAIL 7b: zurueckgefallenes Angebot nicht bearbeitbar'; end if;

  insert into public.invoices (organization_id, quote_id, notes)
  values (org_a, q2, '  Zahlbar in 14 Tagen ') returning id into inv2;
  select status, number into v_status, v_number from public.quotes where id = q2;
  if v_status <> 'invoiced' or v_number <> 'AN-2026-0002' then
    raise exception 'FAIL 7c: erneute Uebernahme % / %', v_status, v_number;
  end if;
  -- Vorhandene Nummer, vorhandene Bemerkung bleibt hinter dem Verweis.
  select notes into v_name from public.invoices where id = inv2;
  if v_name is distinct from
     'Bezug: Angebot AN-2026-0002 vom 18.11.2026' || chr(10) || chr(10) || 'Zahlbar in 14 Tagen' then
    raise exception 'FAIL 7e: Bemerkung = %', v_name;
  end if;
  -- quote_counters ist fuer authenticated nicht lesbar.
  blockiert := false;
  begin
    perform 1 from public.quote_counters;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7d: Zaehler fuer den Client lesbar'; end if;

  -- ==========================================================================
  -- 8 — Rueckfall nach Storno; Bezug unveraenderbar
  -- ==========================================================================
  blockiert := false;
  begin
    update public.invoices set quote_id = null where id = inv3;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 8a: Angebotsbezug geloest'; end if;

  reset role;
  update public.invoices set status = 'finalized', number = 'T25-0001', finalized_at = now()
   where id = inv3;
  update public.invoices set status = 'cancelled', cancelled_at = now() where id = inv3;
  select status, number into v_status, v_number from public.quotes where id = q3;
  if v_status <> 'draft' or v_number <> 'AN-2025-0001' then
    raise exception 'FAIL 8b: nach Storno % / %', v_status, v_number;
  end if;
  select last_value into cnt from public.quote_counters where organization_id = org_a and year = 2026;
  if cnt <> 2 then raise exception 'FAIL 8c: Zaehler 2026 = % statt 2', cnt; end if;
  set local role authenticated;

  -- nach Storno erneut uebernehmbar, Nummer bleibt
  insert into public.invoices (organization_id, quote_id) values (org_a, q3);
  select number into v_number from public.quotes where id = q3;
  if v_number <> 'AN-2025-0001' then raise exception 'FAIL 8d: %', v_number; end if;

  -- ==========================================================================
  -- 9 — Fremder Mandant, anon
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);

  select count(*) into cnt from public.quotes where organization_id = org_a;
  if cnt <> 0 then raise exception 'FAIL 9a: fremde Angebote sichtbar'; end if;
  select count(*) into cnt from public.quote_items qi where qi.quote_id in (q1, q2, q3);
  if cnt <> 0 then raise exception 'FAIL 9b: fremde Positionen sichtbar'; end if;

  insert into public.quotes (organization_id, valid_until) values (org_b, '2026-12-31') returning id into qb;
  ok := public.update_quote_draft(qb, org_a, head, items);
  if ok then raise exception 'FAIL 9c: falscher Mandant angenommen'; end if;

  blockiert := false;
  begin
    insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-31');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 9d: Angebot im fremden Mandanten angelegt'; end if;

  -- Rechnung im eigenen Mandanten mit fremdem Angebot: Fremdschluessel
  blockiert := false;
  begin
    insert into public.invoices (organization_id, quote_id) values (org_b, q4);
  exception when foreign_key_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 9e: fremdes Angebot uebernommen'; end if;

  reset role;
  if has_table_privilege('anon', 'public.quotes', 'select')
     or has_table_privilege('anon', 'public.quote_items', 'select')
     or has_table_privilege('anon', 'public.quote_counters', 'select')
     or has_table_privilege('authenticated', 'public.quote_counters', 'select')
     or has_function_privilege('anon', 'public.update_quote_draft(uuid, uuid, jsonb, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.replace_quote_items(uuid, jsonb)', 'execute') then
    raise exception 'FAIL 9f: Rechte fuer anon bzw. Zaehler offen';
  end if;

  -- ==========================================================================
  -- 10 — Nummeriertes Angebot nicht loeschbar
  -- ==========================================================================
  -- q2 auf draft zuruecksetzen (Entwurf loeschen), dann als Nutzer loeschen.
  delete from public.invoices where id = inv2;
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;
  delete from public.quotes where id = q2;                     -- Policy: number is null
  if not exists (select 1 from public.quotes where id = q2) then
    raise exception 'FAIL 10a: nummeriertes Angebot geloescht';
  end if;
  -- ein nummernloser Entwurf ist loeschbar, Positionen gehen mit
  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-31') returning id into qb;
  perform public.replace_quote_items(qb, items);
  delete from public.quotes where id = qb;
  select count(*) into cnt from public.quote_items where quote_id = qb;
  if exists (select 1 from public.quotes where id = qb) or cnt <> 0 then
    raise exception 'FAIL 10b: Entwurf nicht geloescht';
  end if;
  reset role;

  -- ==========================================================================
  -- 11 — PII-Inventar
  -- ==========================================================================
  select count(*) into cnt
    from information_schema.columns c
    left join private.pii_inventory p
      on p.table_schema = c.table_schema and p.table_name = c.table_name and p.column_name = c.column_name
   where c.table_schema = 'public'
     and (c.table_name in ('quotes', 'quote_items', 'quote_counters')
          or (c.table_name = 'invoices' and c.column_name = 'quote_id'))
     and p.column_name is null;
  if cnt <> 0 then raise exception 'FAIL 11a: % Spalte(n) ohne Inventar', cnt; end if;

  -- ==========================================================================
  -- 12 — Loeschlauf (Schritt B3a)
  -- ==========================================================================
  -- Stand Mandant A: q1 invoiced (Rechnungsentwurf inv1), q2 nummeriert ohne
  -- Rechnung, q3 mit stornierter Rechnung + neuem Entwurf, q4 ohne Rechnung.
  -- Seit Review Spec 23 I1 (22.11.2026): Nie versendete Entwuerfe ohne Nummer
  -- (q4) loescht der Lauf samt Positionen; nummerierte (q1, q2, q3) bleiben
  -- als Handelsbrief. Die Rechnungsentwuerfe gehen; q1 und q3 fallen auf
  -- draft zurueck und behalten ihre Nummer.
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;
  insert into public.deletion_requests (user_id) values (ua);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  update public.deletion_requests set scheduled_for = now() - interval '1 day' where user_id = ua;
  perform private.execute_due_deletions();

  select count(*) into cnt from public.quotes where organization_id = org_a;
  select status, number into v_status, v_number from public.quotes where id = q3;
  if cnt <> 3 or v_status <> 'draft' or v_number <> 'AN-2025-0001' then
    raise exception 'FAIL 12a: % Angebote, q3 % / %', cnt, v_status, v_number;
  end if;
  select count(*) into cnt from public.quote_items qi where qi.quote_id in (q1, q2);
  if cnt <> 4 then raise exception 'FAIL 12b: % statt 4 Positionen', cnt; end if;
  select status into v_status from public.quotes where id = q1;
  if v_status <> 'draft' then raise exception 'FAIL 12d: q1 %', v_status; end if;
  if exists (select 1 from public.quotes where id = q4)
     or exists (select 1 from public.quote_items where quote_id = q4) then
    raise exception 'FAIL 12e: nummernloser Entwurf q4 nicht geloescht (Review I1)';
  end if;
  if not exists (select 1 from public.quote_counters where organization_id = org_a and year = 2026 and last_value = 2) then
    raise exception 'FAIL 12c: Zaehler nicht aufbewahrt';
  end if;

  raise notice '25-angebote: alle Pruefungen gruen';
end;
$$;

rollback;
