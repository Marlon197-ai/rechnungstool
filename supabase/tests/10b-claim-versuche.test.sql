-- 10b — Claim zaehlt abgebrochene Laeufe (Review 02.10.2026, Befund B2b)
-- (Migration 20261027090000_review_b2_claim_versuche)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Erst-Claim aus `uploaded` zaehlt nicht
--   2  jede Uebernahme einer abgelaufenen Lease zaehlt einen Versuch
--   3  an der Grenze endet der Job als `failed` statt neu vergeben zu werden
--   4  `release` (zurueck auf `uploaded`) verbraucht keinen Versuch
--   5  laufende Lease: weder Zaehler noch Abbruch

begin;

do $$
declare
  ua uuid := 'c10b1111-1111-4111-8111-111111111111';
  org_a uuid;
  j_crash uuid := gen_random_uuid();
  j_rel   uuid := gen_random_uuid();
  v_job public.import_jobs;
  v_status text; v_code text; v_retry int;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c10b@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  if org_a is null then raise exception 'SETUP: keine Organisation angelegt'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;
  insert into public.import_jobs (id, organization_id, file_type, source_path, original_filename)
  values
    (j_crash, org_a, 'pdf', org_a::text || '/imports/' || j_crash::text || '/rechnung.pdf', 'rechnung.pdf'),
    (j_rel,   org_a, 'pdf', org_a::text || '/imports/' || j_rel::text   || '/rechnung.pdf', 'rechnung.pdf');
  reset role;

  -- ==========================================================================
  -- 1 — Erst-Claim
  -- ==========================================================================
  set local role service_role;
  v_job := public.claim_import_job(j_crash, 'w-a', 600);
  if v_job.id is distinct from j_crash or v_job.retry_count <> 0 then
    raise exception 'FAIL 1: Erst-Claim falsch (id %, retry_count %)', v_job.id, v_job.retry_count;
  end if;

  -- ==========================================================================
  -- 5 — laufende Lease
  -- ==========================================================================
  v_job := public.claim_import_job(j_crash, 'w-b', 600);
  if v_job.id is not null then raise exception 'FAIL 5a: laufende Lease neu vergeben'; end if;
  reset role;
  select status::text, retry_count into v_status, v_retry from public.import_jobs where id = j_crash;
  if v_status <> 'extracting' or v_retry <> 0 then
    raise exception 'FAIL 5b: laufende Lease veraendert (%, %)', v_status, v_retry;
  end if;

  -- ==========================================================================
  -- 2 — zwei abgebrochene Laeufe werden uebernommen und gezaehlt
  -- ==========================================================================
  for i in 1..2 loop
    update public.import_jobs set claimed_at = now() - interval '1 hour' where id = j_crash;
    set local role service_role;
    v_job := public.claim_import_job(j_crash, 'w-b', 600);
    reset role;
    if v_job.id is distinct from j_crash or v_job.retry_count <> i then
      raise exception 'FAIL 2: Uebernahme % falsch (id %, retry_count %)', i, v_job.id, v_job.retry_count;
    end if;
  end loop;

  -- ==========================================================================
  -- 3 — dritter Abbruch: Ende als failed
  -- ==========================================================================
  update public.import_jobs set claimed_at = now() - interval '1 hour' where id = j_crash;
  set local role service_role;
  v_job := public.claim_import_job(j_crash, 'w-c', 600);
  reset role;
  if v_job.id is not null then raise exception 'FAIL 3a: Job trotz verbrauchter Versuche vergeben'; end if;

  select status::text, error_code into v_status, v_code from public.import_jobs where id = j_crash;
  if v_status <> 'failed' or v_code is distinct from 'worker_attempts_exhausted' then
    raise exception 'FAIL 3b: Job steht auf % / %', v_status, v_code;
  end if;

  set local role service_role;
  v_job := public.claim_import_job(j_crash, 'w-c', 600);
  reset role;
  if v_job.id is not null then raise exception 'FAIL 3c: failed-Job erneut vergeben'; end if;

  -- ==========================================================================
  -- 4 — release zaehlt nicht
  -- ==========================================================================
  for i in 1..4 loop
    set local role service_role;
    v_job := public.claim_import_job(j_rel, 'w-a', 600);
    if v_job.id is distinct from j_rel then raise exception 'FAIL 4a: Claim % nach release gescheitert', i; end if;
    update public.import_jobs set status = 'uploaded', claimed_by = null, claimed_at = null where id = j_rel;
    reset role;
  end loop;

  select status::text, retry_count into v_status, v_retry from public.import_jobs where id = j_rel;
  if v_status <> 'uploaded' or v_retry <> 0 then
    raise exception 'FAIL 4b: release hat Versuche verbraucht (%, %)', v_status, v_retry;
  end if;

  raise notice 'OK — 10b: Claim zaehlt abgebrochene Laeufe';
end $$;

rollback;
