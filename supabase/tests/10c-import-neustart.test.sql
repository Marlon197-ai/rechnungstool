-- 10c — Import-Neustart nur ueber die RPC (Review 02.10.2026, Befund B3b)
-- (Migration 20261027110000_review_b3_import_neustart)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  die Schleife aus dem Befund ist direkt nicht mehr moeglich
--   2  Lease und Zaehler sind fuer Nutzer nicht schreibbar, auch nicht beim Insert
--   3  `restart_import_job`: failed → uploaded, setzt retry_count zurueck,
--      zaehlt restart_count, idempotent, Obergrenze 3
--   4  nur Mitglieder; nur Worker-Jobs
--   5  Markdown-Stufe und Worker bleiben unberuehrt

begin;

do $$
declare
  ua uuid := 'c10c1111-1111-4111-8111-111111111111';
  ub uuid := 'c10c2222-2222-4222-8222-222222222222';
  org_a uuid;
  j_pdf uuid := gen_random_uuid();
  j_md  uuid := gen_random_uuid();
  j_x   uuid := gen_random_uuid();
  blockiert boolean;
  res text;
  v_job public.import_jobs;
  v_status text; v_retry int; v_restart int;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c10c-a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c10c-b@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  if org_a is null then raise exception 'SETUP: keine Organisation'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;
  insert into public.import_jobs (id, organization_id, file_type, source_path, original_filename)
  values
    (j_pdf, org_a, 'pdf',      org_a::text || '/imports/' || j_pdf::text || '/rechnung.pdf', 'rechnung.pdf'),
    (j_md,  org_a, 'markdown', org_a::text || '/imports/' || j_md::text  || '/rechnung.md',  'rechnung.md');

  -- ==========================================================================
  -- 1 — die Schleife aus dem Befund
  -- ==========================================================================
  blockiert := false;
  begin update public.import_jobs set status = 'extracting' where id = j_pdf;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1a: Nutzer setzt uploaded -> extracting'; end if;

  -- Der Worker uebernimmt und scheitert.
  reset role;
  set local role service_role;
  v_job := public.claim_import_job(j_pdf, 'w-a', 600);
  if v_job.id is distinct from j_pdf then raise exception 'SETUP: Claim gescheitert'; end if;
  reset role;
  set local role authenticated;

  blockiert := false;
  begin update public.import_jobs set status = 'uploaded' where id = j_pdf;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1b: Nutzer setzt extracting -> uploaded'; end if;

  blockiert := false;
  begin update public.import_jobs set status = 'failed' where id = j_pdf;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1c: Nutzer beendet einen laufenden Worker-Job'; end if;

  reset role;
  set local role service_role;
  update public.import_jobs set status = 'failed', error_code = 'worker_failed' where id = j_pdf;
  reset role;
  set local role authenticated;

  blockiert := false;
  begin update public.import_jobs set status = 'uploaded' where id = j_pdf;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1d: Nutzer setzt failed -> uploaded direkt'; end if;

  -- ==========================================================================
  -- 2 — Lease und Zaehler
  -- ==========================================================================
  blockiert := false;
  begin update public.import_jobs set retry_count = 5 where id = j_pdf;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2a: Nutzer schreibt retry_count'; end if;

  blockiert := false;
  begin update public.import_jobs set claimed_by = 'ich', claimed_at = now() where id = j_pdf;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2b: Nutzer schreibt die Lease'; end if;

  blockiert := false;
  begin
    insert into public.import_jobs (id, organization_id, file_type, restart_count)
    values (j_x, org_a, 'pdf', -100);
  exception when insufficient_privilege or check_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2c: Insert mit negativem restart_count'; end if;

  blockiert := false;
  begin
    insert into public.import_jobs (id, organization_id, file_type, status)
    values (j_x, org_a, 'pdf', 'failed');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2d: Insert direkt auf failed'; end if;

  -- ==========================================================================
  -- 4 — fremder Nutzer, falscher Job-Typ
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  blockiert := false;
  begin perform public.restart_import_job(j_pdf);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4a: fremder Nutzer startet neu'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);

  reset role;
  update public.import_jobs set status = 'parsing' where id = j_md;
  update public.import_jobs set status = 'failed'  where id = j_md;
  set local role authenticated;
  res := public.restart_import_job(j_md);
  if res <> 'not_restartable' then raise exception 'FAIL 4b: Markdown-Job: %', res; end if;

  -- ==========================================================================
  -- 3 — Neustart
  -- ==========================================================================
  res := public.restart_import_job(j_pdf);
  select status::text, retry_count, restart_count into v_status, v_retry, v_restart
    from public.import_jobs where id = j_pdf;
  if res <> 'restarted' or v_status <> 'uploaded' or v_retry <> 0 or v_restart <> 1 then
    raise exception 'FAIL 3a: Neustart % -> % / retry % / restart %', res, v_status, v_retry, v_restart;
  end if;

  res := public.restart_import_job(j_pdf);
  select restart_count into v_restart from public.import_jobs where id = j_pdf;
  if res <> 'not_failed' or v_restart <> 1 then raise exception 'FAIL 3b: nicht idempotent (%, %)', res, v_restart; end if;

  for i in 2..3 loop
    reset role;
    set local role service_role;
    v_job := public.claim_import_job(j_pdf, 'w-a', 600);
    update public.import_jobs set status = 'failed' where id = j_pdf;
    reset role;
    set local role authenticated;
    res := public.restart_import_job(j_pdf);
    if res <> 'restarted' then raise exception 'FAIL 3c: Neustart % abgewiesen: %', i, res; end if;
  end loop;

  reset role;
  set local role service_role;
  v_job := public.claim_import_job(j_pdf, 'w-a', 600);
  update public.import_jobs set status = 'failed' where id = j_pdf;
  reset role;
  set local role authenticated;
  res := public.restart_import_job(j_pdf);
  select status::text into v_status from public.import_jobs where id = j_pdf;
  if res <> 'limit' or v_status <> 'failed' then raise exception 'FAIL 3d: vierter Neustart: % / %', res, v_status; end if;

  -- ==========================================================================
  -- 5 — Markdown-Stufe und Worker
  -- ==========================================================================
  insert into public.import_jobs (id, organization_id, file_type, source_path, original_filename)
  values (j_x, org_a, 'markdown', org_a::text || '/imports/' || j_x::text || '/rechnung.md', 'rechnung.md');
  update public.import_jobs set status = 'parsing'   where id = j_x;
  update public.import_jobs set status = 'extracted' where id = j_x;
  update public.import_jobs set status = 'confirmed' where id = j_x;
  select status::text into v_status from public.import_jobs where id = j_x;
  if v_status <> 'confirmed' then raise exception 'FAIL 5a: Markdown-Stufe endet auf %', v_status; end if;

  reset role;
  set local role service_role;
  update public.import_jobs set status = 'uploaded', restart_count = 0 where id = j_pdf;
  v_job := public.claim_import_job(j_pdf, 'w-b', 600);
  update public.import_jobs set status = 'uploaded', claimed_by = null, claimed_at = null where id = j_pdf;
  reset role;
  select status::text into v_status from public.import_jobs where id = j_pdf;
  if v_status <> 'uploaded' then raise exception 'FAIL 5b: Worker-release endet auf %', v_status; end if;

  raise notice 'OK — 10c: Import-Neustart nur ueber die RPC';
end $$;

rollback;
