-- 19b — Eingangsrechnungen ueber den Worker: Route, Claim, Speichern
-- (Migration 20261025090000_spec19_worker_route)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Route: nur ueber die RPC (Gate, Mitglied, PDF, uploaded), einmal,
--      idempotent; direkt und fuer Ausgangs-Jobs gesperrt
--   2  Claim: Eingangs-Job nur mit Route; Ausgangsseite unveraendert
--   3  Speichern ueber den Worker: nur service_role, nur eigene Lease, nur
--      pdf_llm; zweiter Lauf nach Lease-Ablauf ergibt keinen zweiten Beleg
--   4  Der Serverpfad nimmt kein pdf_llm mehr an

begin;

do $$
declare
  ua uuid := 'c19b1111-1111-4111-8111-111111111111';
  ub uuid := 'c19b2222-2222-4222-8222-222222222222';
  org_a uuid;
  tok text;
  j_pdf uuid := gen_random_uuid();
  j_xml uuid := gen_random_uuid();
  j_out uuid := gen_random_uuid();
  j_noroute uuid := gen_random_uuid();
  j_srv uuid := gen_random_uuid();
  hash_pdf text := repeat('1', 64);
  hash_xml text := repeat('2', 64);
  hash_nr  text := repeat('3', 64);
  hash_srv text := repeat('4', 64);
  claimed public.import_jobs;
  res jsonb;
  inv uuid;
  blockiert boolean;
  cnt int;

  sup  jsonb := '{"supplier_key":"DE444555666","name":"Werkzeug Weber OHG","vat_id":"DE444555666","country_code":"DE"}';
  head jsonb := '{"source":"pdf_llm","document_type":380,"external_number":"WW-1","external_number_normalized":"WW1","currency":"EUR","issue_date":"2026-10-02","tax_breakdown":[],"supplier_name":"Werkzeug Weber OHG","field_confidence":{}}';
  lines jsonb := '[{"position":1,"description":"Hammer","quantity":"1","unit_price":"20.00","line_net":"20.00","tax_rate":"19","tax_category":"S"}]';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e19ba@test.local','',now(),now(),'{}','{}'),
         (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e19bb@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;

  insert into private.gate_secrets (name, secret)
  values ('incoming_checks', 'test-' || repeat('s', 40))
  on conflict (name) do nothing;
  select secret into tok from private.gate_secrets where name = 'incoming_checks';

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  insert into public.import_jobs (id, organization_id, kind, file_type, file_sha256)
  values (j_pdf, org_a, 'incoming_invoice', 'pdf', hash_pdf),
         (j_xml, org_a, 'incoming_invoice', 'xml', hash_xml),
         (j_noroute, org_a, 'incoming_invoice', 'pdf', hash_nr),
         (j_srv, org_a, 'incoming_invoice', 'pdf', hash_srv);
  insert into public.import_jobs (id, organization_id, file_type)
  values (j_out, org_a, 'pdf');

  -- ==========================================================================
  -- 1 — Route
  -- ==========================================================================
  blockiert := false;
  begin update public.import_jobs set worker_route = 'full' where id = j_noroute;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1a: Route direkt gesetzt'; end if;

  blockiert := false;
  begin
    insert into public.import_jobs (organization_id, kind, file_type, worker_route)
    values (org_a, 'incoming_invoice', 'pdf', 'full');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1b: Job mit Route angelegt'; end if;

  blockiert := false;
  begin perform public.route_incoming_job_to_worker(j_pdf, 'falsch');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1c: Route ohne Gate'; end if;

  blockiert := false;
  begin perform public.route_incoming_job_to_worker(j_xml, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1d: XML-Job zum Worker geroutet'; end if;

  blockiert := false;
  begin perform public.route_incoming_job_to_worker(j_out, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1e: Ausgangs-Job geroutet'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  blockiert := false;
  begin perform public.route_incoming_job_to_worker(j_pdf, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1f: fremder Mandant hat geroutet'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);

  perform public.route_incoming_job_to_worker(j_pdf, tok);
  perform public.route_incoming_job_to_worker(j_pdf, tok);  -- idempotent
  perform public.route_incoming_job_to_worker(j_srv, tok);
  select count(*) into cnt from public.import_jobs where id in (j_pdf, j_srv) and worker_route = 'full';
  if cnt <> 2 then raise exception 'FAIL 1g: Route nicht gesetzt'; end if;

  -- Die einmal gesetzte Route bleibt — auch mit Tabellenrecht.
  reset role;
  blockiert := false;
  begin update public.import_jobs set worker_route = null where id = j_pdf;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1h: Route entfernt'; end if;

  -- ==========================================================================
  -- 2 — Claim
  -- ==========================================================================
  set local role service_role;
  claimed := public.claim_import_job(j_noroute, 'w-a', 600);
  if claimed.id is not null then raise exception 'FAIL 2a: Eingangs-Job ohne Route geclaimt'; end if;

  claimed := public.claim_import_job(j_out, 'w-a', 600);
  if claimed.id is distinct from j_out then raise exception 'FAIL 2b: Ausgangs-Job nicht mehr claimbar'; end if;

  claimed := public.claim_import_job(j_pdf, 'w-a', 600);
  if claimed.id is distinct from j_pdf or claimed.status <> 'extracting' then
    raise exception 'FAIL 2c: Eingangs-Job mit Route nicht geclaimt';
  end if;

  claimed := public.claim_import_job(j_pdf, 'w-b', 600);
  if claimed.id is not null then raise exception 'FAIL 2d: laufende Lease doppelt vergeben'; end if;

  -- ==========================================================================
  -- 3 — Speichern ueber den Worker
  -- ==========================================================================
  reset role;
  set local role authenticated;
  blockiert := false;
  begin perform public.persist_incoming_extraction(j_pdf, 'w-a', hash_pdf, sup, head, lines);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3a: Nutzer darf ueber den Worker-Weg speichern'; end if;

  reset role;
  set local role service_role;
  blockiert := false;
  begin perform public.persist_incoming_extraction(j_pdf, 'w-b', hash_pdf, sup, head, lines);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3b: fremde Lease hat gespeichert'; end if;

  blockiert := false;
  begin perform public.persist_incoming_extraction(j_pdf, 'w-a', hash_pdf, sup,
    head || '{"source":"zugferd"}', lines);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3c: Worker hat einen XML-Beleg angelegt'; end if;

  blockiert := false;
  begin perform public.persist_incoming_extraction(j_pdf, 'w-a', repeat('9', 64), sup, head, lines);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3d: abweichender Hash angenommen'; end if;

  blockiert := false;
  begin perform public.persist_incoming_extraction(j_noroute, 'w-a', hash_nr, sup, head, lines);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3e: Job ohne Route gespeichert'; end if;

  res := public.persist_incoming_extraction(j_pdf, 'w-a', hash_pdf, sup, head, lines);
  inv := (res ->> 'invoiceId')::uuid;
  if res ->> 'status' <> 'created' or inv is null then
    raise exception 'FAIL 3f: Speichern ueber den Worker gescheitert: %', res;
  end if;

  select count(*) into cnt from public.import_jobs
   where id = j_pdf and status = 'extracted' and incoming_invoice_id = inv;
  if cnt <> 1 then raise exception 'FAIL 3g: Job nicht verknuepft'; end if;
  select count(*) into cnt from public.incoming_invoices
   where id = inv and source = 'pdf_llm' and status = 'extracted' and source_snapshot is not null;
  if cnt <> 1 then raise exception 'FAIL 3h: Beleg nicht wie erwartet angelegt'; end if;

  -- Idempotenz: Ein spaeterer Lauf (Lease abgelaufen, anderer Worker) findet
  -- denselben Beleg. Der Job steht danach auf `extracted` und ist nicht mehr
  -- claimbar — der Aufruf hier entspricht dem Worker, der nach dem
  -- Rueckschreiben des ersten noch einmal anklopft.
  res := public.persist_incoming_extraction(j_pdf, 'w-b', hash_pdf, sup, head, lines);
  if (res ->> 'invoiceId')::uuid is distinct from inv then
    raise exception 'FAIL 3i: zweiter Lauf lieferte einen anderen Beleg: %', res;
  end if;
  select count(*) into cnt from public.incoming_invoices where file_sha256 = hash_pdf;
  if cnt <> 1 then raise exception 'FAIL 3j: zweiter Beleg entstanden'; end if;

  claimed := public.claim_import_job(j_pdf, 'w-b', 0);
  if claimed.id is not null then raise exception 'FAIL 3k: extrahierter Job erneut geclaimt'; end if;

  -- Lease abgelaufen: Ein zweiter Worker uebernimmt, der erste darf danach
  -- nicht mehr schreiben.
  claimed := public.claim_import_job(j_srv, 'w-a', 600);
  update public.import_jobs set claimed_at = now() - interval '1 hour' where id = j_srv;
  claimed := public.claim_import_job(j_srv, 'w-b', 600);
  if claimed.claimed_by is distinct from 'w-b' then raise exception 'FAIL 3l: Reclaim gescheitert'; end if;
  blockiert := false;
  begin perform public.persist_incoming_extraction(j_srv, 'w-a', hash_srv, sup,
    head || '{"external_number":"WW-2","external_number_normalized":"WW2"}', lines);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3m: abgeloester Worker hat geschrieben'; end if;

  -- ==========================================================================
  -- 4 — Der Serverpfad nimmt kein pdf_llm mehr an
  -- ==========================================================================
  reset role;
  set local role authenticated;
  update public.import_jobs set status = 'parsing' where id = j_xml;
  blockiert := false;
  begin perform public.persist_incoming_invoice(j_xml, hash_xml, sup, head, '[]', tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4a: Serverpfad hat pdf_llm angenommen'; end if;

  res := public.persist_incoming_invoice(j_xml, hash_xml, sup,
    head - 'field_confidence' || '{"source":"xrechnung_ubl","external_number":"WW-3","external_number_normalized":"WW3"}',
    '[]', tok);
  if res ->> 'status' <> 'created' then raise exception 'FAIL 4b: XML-Beleg nicht mehr speicherbar: %', res; end if;

  reset role;

  raise notice 'OK — Spec 19 Teil 2: Route, Claim, Speichern ueber den Worker';
end $$;

select '19b-worker-route: alle Pruefungen bestanden' as ergebnis;

rollback;
