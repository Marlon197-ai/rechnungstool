-- 27 — Versand als Mail-Entwurf (Spec 24, guidelines 036)
-- (Migration 20261121090000_spec24_mail_draft)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Vorlagen: anlegen, aendern, Vorgabe mailto, Betreff einzeilig
--   2  Protokoll: festgeschriebene Rechnung und Stornobeleg ja
--   3  Protokoll: Entwurf, storniertes Original, Angebot ohne PDF nein
--   4  Protokoll ist unveraenderbar; created_by nicht faelschbar
--   5  Fremder Mandant sieht und schreibt nichts; anon ohne Rechte
--   6  PII-Inventar deckt beide Tabellen ab
--   7  Loeschlauf: Vorlagen weg, Protokoll bleibt

begin;

do $$
declare
  ua uuid := 'c2701111-1111-4111-8111-111111111111';
  ub uuid := 'c2702222-2222-4222-8222-222222222222';
  org_a uuid; org_b uuid;
  inv_final uuid; inv_draft uuid; inv_orig uuid; inv_storno uuid;
  q_pdf uuid; q_nopdf uuid;
  blockiert boolean; cnt int; v_way text;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c27-a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c27-b@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  if org_a is null or org_b is null then raise exception 'SETUP: keine Organisationen'; end if;

  -- Belege als Superuser in ihren Zustand bringen (die Wege dorthin pruefen
  -- die Tests 07/08/26).
  insert into public.invoices (id, organization_id, buyer_name) values
    (gen_random_uuid(), org_a, 'Final') returning id into inv_final;
  insert into public.invoices (organization_id, buyer_name) values (org_a, 'Entwurf') returning id into inv_draft;
  insert into public.invoices (organization_id, buyer_name) values (org_a, 'Original') returning id into inv_orig;
  insert into public.invoices (organization_id, buyer_name, document_type, cancels_invoice_id) values (org_a, 'Storno', 384, inv_orig) returning id into inv_storno;
  update public.invoices set status = 'finalized', number = 'T27-' || left(id::text, 8), finalized_at = now()
   where id in (inv_final, inv_orig, inv_storno);
  update public.invoices set status = 'cancelled', cancelled_at = now() where id = inv_orig;

  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-31') returning id into q_pdf;
  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-31') returning id into q_nopdf;
  perform set_config('quote.transition', q_pdf::text, true);
  update public.quotes
     set status = 'sent', number = 'AN-2026-0901', numbered_at = now(), sent_at = now(),
         pdf_path = org_a::text || '/quotes/' || q_pdf::text || '/angebot.pdf',
         pdf_sha256 = repeat('c', 64)
   where id = q_pdf;
  perform set_config('quote.transition', q_nopdf::text, true);
  update public.quotes
     set status = 'sent', number = 'AN-2026-0902', numbered_at = now(), sent_at = now(),
         pdf_path = org_a::text || '/quotes/' || q_nopdf::text || '/angebot.pdf'
   where id = q_nopdf;
  perform set_config('quote.transition', '', true);

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  -- ==========================================================================
  -- 1 — Vorlagen
  -- ==========================================================================
  insert into public.mail_settings (organization_id, invoice_subject) values (org_a, 'Rechnung {nummer}');
  select default_way into v_way from public.mail_settings where organization_id = org_a;
  if v_way <> 'mailto' then raise exception 'FAIL 1a: Vorgabe %', v_way; end if;

  update public.mail_settings set default_way = 'eml', quote_body = 'Hallo {empfaenger}' where organization_id = org_a;
  select default_way into v_way from public.mail_settings where organization_id = org_a;
  if v_way <> 'eml' then raise exception 'FAIL 1b: Vorgabe nicht geaendert'; end if;

  blockiert := false;
  begin
    update public.mail_settings set invoice_subject = 'Rechnung' || chr(13) || chr(10) || 'Bcc: x@y' where organization_id = org_a;
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 1c: mehrzeiliger Betreff gespeichert'; end if;

  -- ==========================================================================
  -- 2 — Protokoll: erlaubt
  -- ==========================================================================
  insert into public.document_dispatch_log (organization_id, invoice_id, event, way, format)
  values (org_a, inv_final, 'draft_created', 'eml', 'zugferd');
  insert into public.document_dispatch_log (organization_id, invoice_id, event)
  values (org_a, inv_final, 'sent_confirmed');
  insert into public.document_dispatch_log (organization_id, invoice_id, event, way, format)
  values (org_a, inv_storno, 'draft_created', 'mailto', 'xrechnung');
  insert into public.document_dispatch_log (organization_id, quote_id, event, way, format)
  values (org_a, q_pdf, 'draft_created', 'mailto', 'pdf');

  select count(*) into cnt from public.document_dispatch_log where organization_id = org_a;
  if cnt <> 4 then raise exception 'FAIL 2a: % Protokollzeilen', cnt; end if;
  if exists (select 1 from public.document_dispatch_log where created_by is distinct from ua) then
    raise exception 'FAIL 2b: created_by nicht die aufrufende Person';
  end if;

  -- ==========================================================================
  -- 3 — Protokoll: verboten
  -- ==========================================================================
  blockiert := false;
  begin
    insert into public.document_dispatch_log (organization_id, invoice_id, event, way) values (org_a, inv_draft, 'draft_created', 'eml');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3a: Entwurf protokolliert'; end if;

  blockiert := false;
  begin
    insert into public.document_dispatch_log (organization_id, invoice_id, event, way) values (org_a, inv_orig, 'draft_created', 'eml');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3b: storniertes Original protokolliert'; end if;

  blockiert := false;
  begin
    insert into public.document_dispatch_log (organization_id, quote_id, event, way) values (org_a, q_nopdf, 'draft_created', 'eml');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3c: Angebot ohne PDF protokolliert'; end if;

  blockiert := false;
  begin
    insert into public.document_dispatch_log (organization_id, invoice_id, event) values (org_a, inv_final, 'draft_created');
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3d: Entwurf ohne Weg protokolliert'; end if;

  blockiert := false;
  begin
    insert into public.document_dispatch_log (organization_id, invoice_id, quote_id, event) values (org_a, inv_final, q_pdf, 'sent_confirmed');
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3e: Zeile fuer zwei Belege'; end if;

  -- ==========================================================================
  -- 4 — Unveraenderbar, created_by nicht faelschbar
  -- ==========================================================================
  blockiert := false;
  begin
    update public.document_dispatch_log set event = 'sent_confirmed' where organization_id = org_a;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4a: Protokoll geaendert'; end if;

  blockiert := false;
  begin
    delete from public.document_dispatch_log where organization_id = org_a;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4b: Protokoll geloescht'; end if;

  blockiert := false;
  begin
    insert into public.document_dispatch_log (organization_id, invoice_id, event, created_by)
    values (org_a, inv_final, 'sent_confirmed', ub);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4c: created_by gefaelscht'; end if;

  -- ==========================================================================
  -- 5 — Fremder Mandant, anon
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);

  select count(*) into cnt from public.mail_settings where organization_id = org_a;
  if cnt <> 0 then raise exception 'FAIL 5a: fremde Vorlagen sichtbar'; end if;
  select count(*) into cnt from public.document_dispatch_log where organization_id = org_a;
  if cnt <> 0 then raise exception 'FAIL 5b: fremdes Protokoll sichtbar'; end if;

  update public.mail_settings set default_way = 'mailto' where organization_id = org_a;  -- 0 Zeilen
  blockiert := false;
  begin
    insert into public.document_dispatch_log (organization_id, invoice_id, event) values (org_a, inv_final, 'sent_confirmed');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5c: Protokoll im fremden Mandanten'; end if;

  reset role;
  select default_way into v_way from public.mail_settings where organization_id = org_a;
  if v_way <> 'eml' then raise exception 'FAIL 5d: fremder Mandant hat Vorlage geaendert'; end if;

  if has_table_privilege('anon', 'public.mail_settings', 'select')
     or has_table_privilege('anon', 'public.document_dispatch_log', 'select')
     or has_table_privilege('authenticated', 'public.document_dispatch_log', 'update')
     or has_table_privilege('authenticated', 'public.document_dispatch_log', 'delete') then
    raise exception 'FAIL 5e: Rechte offen';
  end if;

  -- ==========================================================================
  -- 6 — PII-Inventar
  -- ==========================================================================
  select count(*) into cnt
    from information_schema.columns c
    left join private.pii_inventory p
      on p.table_schema = c.table_schema and p.table_name = c.table_name and p.column_name = c.column_name
   where c.table_schema = 'public'
     and c.table_name in ('mail_settings', 'document_dispatch_log')
     and p.column_name is null;
  if cnt <> 0 then raise exception 'FAIL 6a: % Spalte(n) ohne Inventar', cnt; end if;

  -- ==========================================================================
  -- 7 — Loeschlauf
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;
  insert into public.deletion_requests (user_id) values (ua);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  update public.deletion_requests set scheduled_for = now() - interval '1 day' where user_id = ua;
  perform private.execute_due_deletions();

  if exists (select 1 from public.mail_settings where organization_id = org_a) then
    raise exception 'FAIL 7a: Vorlagen nach dem Loeschlauf vorhanden';
  end if;
  select count(*) into cnt from public.document_dispatch_log where organization_id = org_a;
  if cnt <> 4 then raise exception 'FAIL 7b: Protokoll % statt 4 Zeilen', cnt; end if;

  raise notice '27-versand: alle Pruefungen gruen';
end;
$$;

rollback;
