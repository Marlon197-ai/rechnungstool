-- 26 — Angebote: PDF und Statusablauf (Spec 23 B, guidelines 035 P. 7–12)
-- (Migration 20261120120000_spec23b_quote_status)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Versenden: Nummer, sent, sent_at, PDF-Pfad; idempotent
--   2  Versenden ohne Positionen scheitert, vergibt keine Nummer
--   3  Ab sent eingefroren; verwaltete Felder nicht vom Client setzbar
--   4  Entscheidungen: erlaubte und verbotene Uebergaenge, umkehrbar (C)
--   5  Uebernahme aus accepted und draft, nie aus declined; Rueckfall
--   6  Nummern lueckenlos ueber Versenden und Uebernahme hinweg
--   7  PDF: Ablage nur mit Reservierung (Gate), Pruefsumme genau einmal
--   8  Fremder Mandant, anon
--   9  PII-Inventar deckt die neuen Spalten ab
--  10  Loeschlauf loescht kein Angebot (Entscheidung B)

begin;

insert into private.gate_secrets (name, secret)
values ('finalize', 'test-secret-spec23b-0123456789abcdef0123')
on conflict (name) do update set secret = excluded.secret;

do $$
declare
  tok constant text := 'test-secret-spec23b-0123456789abcdef0123';
  sha_a constant text := repeat('a', 64);
  sha_b constant text := repeat('b', 64);
  ua uuid := 'c2601111-1111-4111-8111-111111111111';
  ub uuid := 'c2602222-2222-4222-8222-222222222222';
  org_a uuid; org_b uuid;
  q1 uuid; q2 uuid; q3 uuid; q4 uuid; qe uuid; qb uuid; qx uuid; qy uuid;
  inv1 uuid; inv2 uuid;
  blockiert boolean; ok boolean;
  cnt int; v_status text; v_number text; v_number2 text; v_path text;
  v_sent timestamptz; v_decided timestamptz;

  head jsonb := '{
    "issue_date": "2026-11-20", "valid_until": "2026-12-20", "currency": "EUR",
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
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c26-a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c26-b@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  if org_a is null or org_b is null then raise exception 'SETUP: keine Organisationen'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-20') returning id into q1;
  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-20') returning id into q2;
  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-20') returning id into q3;
  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-20') returning id into q4;
  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-20') returning id into qe;
  perform public.update_quote_draft(q1, org_a, head, items);
  perform public.update_quote_draft(q2, org_a, head, items);
  perform public.update_quote_draft(q3, org_a, head, items);
  perform public.update_quote_draft(q4, org_a, head, items);

  -- ==========================================================================
  -- 1 — Versenden
  -- ==========================================================================
  v_number := public.issue_quote(q1);
  select status, sent_at, pdf_path into v_status, v_sent, v_path from public.quotes where id = q1;
  if v_number <> 'AN-2026-0001' or v_status <> 'sent' or v_sent is null
     or v_path <> org_a::text || '/quotes/' || q1::text || '/angebot.pdf' then
    raise exception 'FAIL 1a: % / % / % / %', v_number, v_status, v_sent, v_path;
  end if;

  -- Doppelklick: gleiche Nummer, kein neuer Zaehlerstand
  v_number2 := public.issue_quote(q1);
  if v_number2 <> v_number then raise exception 'FAIL 1b: zweite Nummer %', v_number2; end if;

  -- ==========================================================================
  -- 2 — Ohne Positionen nicht versendbar
  -- ==========================================================================
  blockiert := false;
  begin
    perform public.issue_quote(qe);
  exception when invalid_parameter_value then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 2a: leeres Angebot versendet'; end if;
  select number into v_number from public.quotes where id = qe;
  if v_number is not null then raise exception 'FAIL 2b: Nummer vergeben %', v_number; end if;

  -- ==========================================================================
  -- 3 — Eingefroren ab sent
  -- ==========================================================================
  ok := public.update_quote_draft(q1, org_a, head || '{"buyer_name":"X"}', items);
  if ok then raise exception 'FAIL 3a: sent ueber RPC geaendert'; end if;

  update public.quotes set buyer_name = 'X' where id = q1;   -- Policy: 0 Zeilen
  if exists (select 1 from public.quotes where id = q1 and buyer_name = 'X') then
    raise exception 'FAIL 3b: sent direkt geaendert';
  end if;

  blockiert := false;
  begin
    insert into public.quote_items (quote_id, position, description, quantity, unit_price, tax_rate, line_net)
    values (q1, 3, 'C', 1, 1, 19, 1);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3c: Position an sent angehaengt'; end if;

  delete from public.quotes where id = q1;                    -- Policy: 0 Zeilen
  if not exists (select 1 from public.quotes where id = q1) then
    raise exception 'FAIL 3d: sent geloescht';
  end if;

  -- Verwaltete Felder am Entwurf: Trigger weist ab.
  blockiert := false;
  begin
    update public.quotes set sent_at = now() where id = q2;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3e: sent_at vom Client gesetzt'; end if;

  blockiert := false;
  begin
    update public.quotes set pdf_path = org_a::text || '/quotes/' || q2::text || '/angebot.pdf' where id = q2;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3f: pdf_path vom Client gesetzt'; end if;

  -- ==========================================================================
  -- 4 — Entscheidungen
  -- ==========================================================================
  blockiert := false;
  begin
    perform public.set_quote_decision(q2, 'accepted');       -- q2 ist Entwurf
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4a: Entwurf angenommen'; end if;

  blockiert := false;
  begin
    perform public.set_quote_decision(q1, 'invoiced');
  exception when invalid_parameter_value then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4b: unbekannte Entscheidung angenommen'; end if;

  perform public.set_quote_decision(q1, 'declined');
  select status, decided_at into v_status, v_decided from public.quotes where id = q1;
  if v_status <> 'declined' or v_decided is null then
    raise exception 'FAIL 4c: % / %', v_status, v_decided;
  end if;

  -- Aus declined keine Rechnung (Trigger, 42501)
  blockiert := false;
  begin
    insert into public.invoices (organization_id, quote_id) values (org_a, q1);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4d: Rechnung aus abgelehntem Angebot'; end if;

  -- Entscheidung C: umkehrbar; gleiche Entscheidung zweimal ist kein Fehler
  perform public.set_quote_decision(q1, 'accepted');
  perform public.set_quote_decision(q1, 'accepted');
  select status into v_status from public.quotes where id = q1;
  if v_status <> 'accepted' then raise exception 'FAIL 4e: %', v_status; end if;

  -- ==========================================================================
  -- 5 — Uebernahme und Rueckfall
  -- ==========================================================================
  insert into public.invoices (organization_id, quote_id) values (org_a, q1) returning id into inv1;
  select status, number into v_status, v_number from public.quotes where id = q1;
  if v_status <> 'invoiced' or v_number <> 'AN-2026-0001' then
    raise exception 'FAIL 5a: % / %', v_status, v_number;
  end if;

  blockiert := false;
  begin
    perform public.set_quote_decision(q1, 'declined');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5b: abgerechnetes Angebot abgelehnt'; end if;

  -- Rueckfall eines versendeten Angebots: accepted
  delete from public.invoices where id = inv1;
  select status, number into v_status, v_number from public.quotes where id = q1;
  if v_status <> 'accepted' or v_number <> 'AN-2026-0001' then
    raise exception 'FAIL 5c: % / %', v_status, v_number;
  end if;
  ok := public.update_quote_draft(q1, org_a, head, items);
  if ok then raise exception 'FAIL 5d: zurueckgefallenes Angebot wieder bearbeitbar'; end if;

  -- Entscheidung A: direkt aus dem Entwurf; Rueckfall dann auf draft
  insert into public.invoices (organization_id, quote_id) values (org_a, q2) returning id into inv2;
  select status, number into v_status, v_number from public.quotes where id = q2;
  if v_status <> 'invoiced' or v_number <> 'AN-2026-0002' then
    raise exception 'FAIL 5e: % / %', v_status, v_number;
  end if;
  delete from public.invoices where id = inv2;
  select status, sent_at into v_status, v_sent from public.quotes where id = q2;
  if v_status <> 'draft' or v_sent is not null then
    raise exception 'FAIL 5f: % / %', v_status, v_sent;
  end if;

  -- Ein zurueckgefallener, nummerierter Entwurf behaelt beim Versenden die Nummer
  v_number := public.issue_quote(q2);
  if v_number <> 'AN-2026-0002' then raise exception 'FAIL 5g: %', v_number; end if;

  -- ==========================================================================
  -- 6 — Nummern lueckenlos ueber beide Wege
  -- ==========================================================================
  v_number := public.issue_quote(q3);
  insert into public.invoices (organization_id, quote_id) values (org_a, q4);
  select number into v_number2 from public.quotes where id = q4;
  if v_number <> 'AN-2026-0003' or v_number2 <> 'AN-2026-0004' then
    raise exception 'FAIL 6a: % / %', v_number, v_number2;
  end if;
  reset role;
  select last_value into cnt from public.quote_counters where organization_id = org_a and year = 2026;
  if cnt <> 4 then raise exception 'FAIL 6b: Zaehler % statt 4', cnt; end if;
  set local role authenticated;

  -- ==========================================================================
  -- 7 — PDF-Ablage
  -- ==========================================================================
  v_path := org_a::text || '/quotes/' || q3::text || '/angebot.pdf';

  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name) values ('invoices', v_path);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7a: PDF ohne Reservierung abgelegt'; end if;

  blockiert := false;
  begin
    perform public.reserve_quote_pdf_upload(q3, sha_a, 'falsch');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7b: Reservierung ohne Gate-Secret'; end if;

  blockiert := false;
  begin
    perform public.reserve_quote_pdf_upload(qe, sha_a, tok);   -- Entwurf ohne Pfad
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7c: Reservierung fuer Entwurf'; end if;

  blockiert := false;
  begin
    insert into public.quote_pdf_uploads (quote_id, organization_id, sha256, reserved_by)
    values (q3, org_a, sha_a, ua);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7d: Reservierung direkt geschrieben'; end if;

  perform public.reserve_quote_pdf_upload(q3, sha_a, tok);

  -- Falscher Dateiname bzw. fremder Angebotspfad bleiben zu
  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name)
    values ('invoices', org_a::text || '/quotes/' || q3::text || '/anderes.pdf');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7e: falscher Dateiname abgelegt'; end if;

  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name)
    values ('invoices', org_a::text || '/quotes/' || q4::text || '/angebot.pdf');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7f: Pfad ohne eigene Reservierung abgelegt'; end if;

  insert into storage.objects (bucket_id, name) values ('invoices', v_path);

  blockiert := false;
  begin
    perform public.confirm_quote_pdf(q3, sha_b, tok);        -- nicht reserviert
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7g: unreservierte Pruefsumme bestaetigt'; end if;

  perform public.confirm_quote_pdf(q3, sha_a, tok);
  perform public.confirm_quote_pdf(q3, sha_a, tok);          -- idempotent
  select pdf_sha256 into v_number from public.quotes where id = q3;
  if v_number <> sha_a then raise exception 'FAIL 7h: %', v_number; end if;

  blockiert := false;
  begin
    perform public.reserve_quote_pdf_upload(q3, sha_b, tok);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7i: Reservierung nach Bestaetigung'; end if;

  -- Abgelaufene Reservierung (> 10 min): kein Ablegen mehr
  perform public.reserve_quote_pdf_upload(q2, sha_a, tok);
  reset role;
  set local session_replication_role = replica;
  update public.quote_pdf_uploads set reserved_at = now() - interval '20 minutes' where quote_id = q2;
  set local session_replication_role = origin;
  set local role authenticated;
  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name)
    values ('invoices', org_a::text || '/quotes/' || q2::text || '/angebot.pdf');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7j: abgelaufene Reservierung angenommen'; end if;

  -- ==========================================================================
  -- 8 — Fremder Mandant, anon
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);

  blockiert := false;
  begin
    perform public.issue_quote(qe);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 8a: fremdes Angebot versendet'; end if;

  blockiert := false;
  begin
    perform public.set_quote_decision(q3, 'declined');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 8b: fremdes Angebot entschieden'; end if;

  blockiert := false;
  begin
    perform public.reserve_quote_pdf_upload(q2, sha_b, tok);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 8c: fremde Reservierung'; end if;

  select count(*) into cnt from storage.objects where name = v_path;
  if cnt <> 0 then raise exception 'FAIL 8d: fremdes PDF sichtbar'; end if;

  insert into public.quotes (organization_id, valid_until) values (org_b, '2026-12-31') returning id into qb;

  reset role;
  if has_function_privilege('anon', 'public.issue_quote(uuid)', 'execute')
     or has_function_privilege('anon', 'public.set_quote_decision(uuid, text)', 'execute')
     or has_function_privilege('anon', 'public.reserve_quote_pdf_upload(uuid, text, text)', 'execute')
     or has_function_privilege('anon', 'public.confirm_quote_pdf(uuid, text, text)', 'execute')
     or has_table_privilege('anon', 'public.quote_pdf_uploads', 'select')
     or has_table_privilege('authenticated', 'public.quote_pdf_uploads', 'select') then
    raise exception 'FAIL 8e: Rechte offen';
  end if;

  -- ==========================================================================
  -- 9 — PII-Inventar
  -- ==========================================================================
  select count(*) into cnt
    from information_schema.columns c
    left join private.pii_inventory p
      on p.table_schema = c.table_schema and p.table_name = c.table_name and p.column_name = c.column_name
   where c.table_schema = 'public'
     and c.table_name in ('quotes', 'quote_pdf_uploads')
     and p.column_name is null;
  if cnt <> 0 then raise exception 'FAIL 9a: % Spalte(n) ohne Inventar', cnt; end if;

  -- ==========================================================================
  -- 10 — Loeschlauf: nur nie versendete Entwuerfe ohne Nummer (Review I1)
  -- ==========================================================================
  -- Stand Mandant A: q1 accepted, q2 sent, q3 sent mit PDF, q4 invoiced
  -- (Rechnungsentwurf), qe nummernloser Entwurf. Seit Review Spec 23 I1
  -- (22.11.2026) geht qe; die vier nummerierten bleiben. Dazu qx: nummernloser
  -- Entwurf, auf den die versendete Version qy zeigt — er bleibt, und der Lauf
  -- darf am Fremdschluessel nicht scheitern.
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;
  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-20') returning id into qx;
  insert into public.quotes (organization_id, valid_until, supersedes_quote_id) values (org_a, '2026-12-20', qx) returning id into qy;
  perform public.update_quote_draft(qy, org_a, head, items);
  perform public.issue_quote(qy);
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;
  insert into public.deletion_requests (user_id) values (ua);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  update public.deletion_requests set scheduled_for = now() - interval '1 day' where user_id = ua;
  perform private.execute_due_deletions();

  select count(*) into cnt from public.quotes where organization_id = org_a;
  -- q1..q4, qx, qy bleiben; qe geht.
  if cnt <> 6 then raise exception 'FAIL 10a: % statt 6 Angebote', cnt; end if;
  if exists (select 1 from public.quotes where id = qe) then
    raise exception 'FAIL 10e: nummernloser Entwurf qe nicht geloescht (Review I1)';
  end if;
  if not exists (select 1 from public.quotes where id = qx) then
    raise exception 'FAIL 10f: Vorversion qx einer versendeten Version geloescht';
  end if;
  select count(*) into cnt from public.quote_items where quote_id in (q1, q2, q3, q4);
  if cnt <> 8 then raise exception 'FAIL 10b: % statt 8 Positionen', cnt; end if;
  -- q4 fiel mit dem geloeschten Rechnungsentwurf zurueck: nie versendet -> draft
  select status, number into v_status, v_number from public.quotes where id = q4;
  if v_status <> 'draft' or v_number <> 'AN-2026-0004' then
    raise exception 'FAIL 10c: q4 % / %', v_status, v_number;
  end if;
  select pdf_sha256 into v_number from public.quotes where id = q3;
  if v_number is distinct from sha_a then raise exception 'FAIL 10d: PDF-Pruefsumme weg'; end if;

  raise notice '26-angebote-status: alle Pruefungen gruen';
end;
$$;

rollback;
