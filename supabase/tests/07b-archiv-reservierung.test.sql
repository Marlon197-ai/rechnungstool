-- 07b — Archivpfade nur mit Reservierung, Karenzsperre im Gate
-- (Review 02.10.2026, Befunde B4 und N2; Migration 20261027120000_review_b4_n2_artefakte_karenz)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Braucht
-- das Gate-Secret `finalize` wie Test 07. Jede Pruefung wirft bei Fehlschlag.
--   1  B4a: `pdf_only` — kein xrechnung.xml, weder reserviert noch abgelegt
--   2  B4b: festgeschriebene Rechnung ohne Archiv — Mitglied ohne Reservierung
--      legt nichts ab; mit Reservierung nur die reservierende Person, nur
--      das reservierte Artefakt, nur im Zeitfenster
--   3  Reservierung: nur mit Gate, nur Mitglieder, unveraenderbar, fuer
--      Nutzer nicht lesbar
--   4  N2: waehrend der Karenz weder Gate-Vorgang noch Archiv-Upload

begin;

do $$
declare
  ua uuid := 'c07b1111-1111-4111-8111-111111111111';
  uc uuid := 'c07b3333-3333-4333-8333-333333333333';
  ub uuid := 'c07b2222-2222-4222-8222-222222222222';
  org_a uuid;
  inv uuid;
  v_token text; v_print text;
  blockiert boolean; cnt int;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c07b-a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c07b-b@test.local','',now(),now(),'{}','{}'),
    (uc, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c07b-c@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  -- uc wird zweites Mitglied in org_a (Innentaeter-Szenario).
  insert into public.memberships (user_id, organization_id) values (uc, org_a);

  select secret into v_token from private.gate_secrets where name = 'finalize';
  if v_token is null then raise exception 'SETUP: Gate-Secret "finalize" ist nicht gesetzt'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  insert into public.invoices (organization_id, status, issue_date, buyer_name,
                               buyer_city, buyer_postal_code, buyer_country_code,
                               total_net, total_tax, total_gross, tax_breakdown, output_mode)
  values (org_a, 'draft', date '2026-10-01', 'Kunden AG', 'Frankfurt', '60311', 'DE',
          100, 19, 119,
          '[{"taxCategory":"S","taxRate":"19.00","taxableAmount":"100.00","taxAmount":"19.00","exemptionReason":null}]'::jsonb,
          'pdf_only')
  returning id into inv;
  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (inv, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);

  select public.invoice_fingerprint(inv) into v_print;
  perform public.finalize_invoice(inv, v_token, v_print,
    '{"legalName":"Lieferant GmbH","vatId":"DE123456789"}'::jsonb, 'pdf-only',
    org_a::text || '/' || inv::text || '/zugferd.pdf', null);

  -- ==========================================================================
  -- 1 — B4a: pdf_only hat kein XML
  -- ==========================================================================
  blockiert := false;
  begin perform public.reserve_invoice_artifact_upload(inv, 'xrechnung_xml', repeat('b', 64), v_token);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1a: XML zu pdf_only reserviert'; end if;

  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoices', org_a::text || '/' || inv::text || '/xrechnung.xml', ua, '{}'::jsonb);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1b: xrechnung.xml zu pdf_only abgelegt'; end if;

  -- ==========================================================================
  -- 2 — B4b: Archiv fehlt, ein anderes Mitglied schiebt unter
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', uc)::text, true);
  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoices', org_a::text || '/' || inv::text || '/zugferd.pdf', uc, '{}'::jsonb);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2a: Mitglied legt ohne Reservierung ab'; end if;

  -- Die Reservierung von ua oeffnet den Pfad nicht fuer uc.
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  perform public.reserve_invoice_artifact_upload(inv, 'zugferd_pdf', repeat('c', 64), v_token);
  perform set_config('request.jwt.claims', json_build_object('sub', uc)::text, true);
  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoices', org_a::text || '/' || inv::text || '/zugferd.pdf', uc, '{}'::jsonb);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2b: fremde Reservierung genutzt'; end if;

  -- Abgelaufene Reservierung zaehlt nicht.
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  reset role;
  alter table public.invoice_artifact_uploads disable trigger invoice_artifact_uploads_immutable;
  update public.invoice_artifact_uploads set reserved_at = now() - interval '11 minutes' where invoice_id = inv;
  alter table public.invoice_artifact_uploads enable trigger invoice_artifact_uploads_immutable;
  set local role authenticated;
  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoices', org_a::text || '/' || inv::text || '/zugferd.pdf', ua, '{}'::jsonb);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2c: abgelaufene Reservierung genutzt'; end if;

  -- Frisch reserviert: genau dieses Artefakt, sonst nichts.
  perform public.reserve_invoice_artifact_upload(inv, 'zugferd_pdf', repeat('d', 64), v_token);
  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoices', org_a::text || '/' || inv::text || '/beliebig.pdf', ua, '{}'::jsonb);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2d: freier Dateiname mit Reservierung'; end if;

  insert into storage.objects (bucket_id, name, owner, metadata)
  values ('invoices', org_a::text || '/' || inv::text || '/zugferd.pdf', ua, '{}'::jsonb);

  -- ==========================================================================
  -- 3 — Reservierung selbst
  -- ==========================================================================
  blockiert := false;
  begin perform public.reserve_invoice_artifact_upload(inv, 'zugferd_pdf', repeat('e', 64), 'falsch');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3a: Reservierung ohne Gate'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  blockiert := false;
  begin perform public.reserve_invoice_artifact_upload(inv, 'zugferd_pdf', repeat('e', 64), v_token);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3b: fremder Mandant reserviert'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);

  blockiert := false;
  begin select count(*) into cnt from public.invoice_artifact_uploads;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3c: Reservierungen fuer Nutzer lesbar'; end if;

  reset role;
  blockiert := false;
  begin update public.invoice_artifact_uploads set sha256 = repeat('f', 64) where invoice_id = inv;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3d: Reservierung aenderbar'; end if;
  set local role authenticated;

  -- ==========================================================================
  -- 4 — N2: Karenz
  -- ==========================================================================
  reset role;
  insert into public.deletion_requests (user_id) values (ua);
  set local role authenticated;

  blockiert := false;
  begin perform public.reserve_invoice_artifact_upload(inv, 'zugferd_pdf', repeat('9', 64), v_token);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4a: Gate-Vorgang trotz Karenz'; end if;

  -- Eine vor dem Antrag genommene Reservierung oeffnet den Pfad nicht mehr.
  reset role;
  -- Wie die Storage-API (siehe 22e): ohne den Schalter blockt `protect_delete`.
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'invoices' and name = org_a::text || '/' || inv::text || '/zugferd.pdf';
  set local role authenticated;
  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoices', org_a::text || '/' || inv::text || '/zugferd.pdf', ua, '{}'::jsonb);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4b: Archiv-Upload trotz Karenz'; end if;

  reset role;
  raise notice 'OK — 07b: Archivpfade nur mit Reservierung, Karenzsperre im Gate';
end $$;

rollback;
