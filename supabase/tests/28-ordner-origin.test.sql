-- 28 — Ordner-Import: Herkunft der Eingangs-Jobs (Spec 25)
-- (Migration 20261121120000_spec25_folder_origin)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Nutzer: Standard 'upload'; 'folder' weder anlegen noch setzen
--   2  Service-Rolle: 'folder' nur fuer Eingangs-Jobs; danach unveraenderbar
--   3  Route ohne Nutzer nur fuer Ordner-Jobs (Gate bleibt Pflicht)
--   4  Mandantentrennung: ein fremder Nutzer sieht den Ordner-Job nicht

begin;

do $$
declare
  ua uuid := 'c2801111-1111-4111-8111-111111111111';
  ub uuid := 'c2802222-2222-4222-8222-222222222222';
  org_a uuid;
  tok text;
  j_up uuid := gen_random_uuid();
  j_folder uuid := gen_random_uuid();
  j_folder_xml uuid := gen_random_uuid();
  v_origin text;
  blockiert boolean;
  cnt int;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e28a@test.local','',now(),now(),'{}','{}'),
         (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e28b@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;

  insert into private.gate_secrets (name, secret)
  values ('incoming_checks', 'test-' || repeat('s', 40))
  on conflict (name) do nothing;
  select secret into tok from private.gate_secrets where name = 'incoming_checks';

  -- ==========================================================================
  -- 1 — Nutzer
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  insert into public.import_jobs (id, organization_id, kind, file_type, file_sha256)
  values (j_up, org_a, 'incoming_invoice', 'pdf', repeat('a', 64));
  select origin into v_origin from public.import_jobs where id = j_up;
  if v_origin <> 'upload' then raise exception 'FAIL 1a: Standard ist nicht upload (%)', v_origin; end if;

  blockiert := false;
  begin
    insert into public.import_jobs (organization_id, kind, file_type, file_sha256, origin)
    values (org_a, 'incoming_invoice', 'pdf', repeat('b', 64), 'folder');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1b: Nutzer hat einen Ordner-Job angelegt'; end if;

  blockiert := false;
  begin update public.import_jobs set origin = 'folder' where id = j_up;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1c: Nutzer hat origin auf folder gesetzt'; end if;

  blockiert := false;
  begin
    insert into public.import_jobs (organization_id, kind, file_type, file_sha256, origin)
    values (org_a, 'incoming_invoice', 'pdf', repeat('c', 64), 'ftp');
  exception when check_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1d: unbekannte Herkunft angelegt'; end if;

  reset role;

  -- ==========================================================================
  -- 2 — Service-Rolle
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  set local role service_role;

  insert into public.import_jobs (id, organization_id, kind, file_type, file_sha256, origin)
  values (j_folder, org_a, 'incoming_invoice', 'pdf', repeat('d', 64), 'folder'),
         (j_folder_xml, org_a, 'incoming_invoice', 'xml', repeat('e', 64), 'folder');

  blockiert := false;
  begin
    insert into public.import_jobs (organization_id, file_type, origin)
    values (org_a, 'pdf', 'folder');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2a: Ordner-Job fuer den Ausgang angelegt'; end if;

  blockiert := false;
  begin update public.import_jobs set origin = 'upload' where id = j_folder;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2b: origin nachtraeglich geaendert (folder → upload)'; end if;

  blockiert := false;
  begin update public.import_jobs set origin = 'folder' where id = j_up;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2c: origin nachtraeglich geaendert (upload → folder)'; end if;

  -- ==========================================================================
  -- 3 — Route ohne Nutzer
  -- ==========================================================================
  blockiert := false;
  begin perform public.route_incoming_job_to_worker(j_folder, 'falsch');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3a: Route ohne Gate'; end if;

  blockiert := false;
  begin perform public.route_incoming_job_to_worker(j_up, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3b: Upload-Job ohne Nutzer geroutet'; end if;

  blockiert := false;
  begin perform public.route_incoming_job_to_worker(j_folder_xml, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3c: XML-Ordner-Job zum Worker geroutet'; end if;

  perform public.route_incoming_job_to_worker(j_folder, tok);
  perform public.route_incoming_job_to_worker(j_folder, tok);  -- idempotent
  if (select worker_route from public.import_jobs where id = j_folder) is distinct from 'full' then
    raise exception 'FAIL 3d: Ordner-Job nicht geroutet';
  end if;

  reset role;

  -- ==========================================================================
  -- 4 — Mandantentrennung
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into cnt from public.import_jobs where id in (j_folder, j_folder_xml);
  if cnt <> 0 then raise exception 'FAIL 4a: fremder Mandant sieht Ordner-Jobs (%)', cnt; end if;

  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into cnt from public.import_jobs where id in (j_folder, j_folder_xml) and origin = 'folder';
  if cnt <> 2 then raise exception 'FAIL 4b: eigener Mandant sieht die Ordner-Jobs nicht (%)', cnt; end if;

  reset role;

  raise notice 'OK — Spec 25: Herkunft der Eingangs-Jobs';
end $$;

select '28-ordner-origin: alle Pruefungen bestanden' as ergebnis;

rollback;
