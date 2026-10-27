-- 10 — Import-Pipeline: Validierungs-Skript (DB-Anteil)
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber den Supabase
-- MCP `execute_sql` und ueber `psql -f` in der CI. Jede Pruefung wirft bei
-- Fehlschlag; ein Durchlauf ohne Fehler heisst, alle geprueften Kriterien sind
-- erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK — persistiert NICHTS.
--
-- ABGRENZUNG: Die Pipeline selbst (Upload -> Markdown-Stage bzw. Worker ->
-- Ollama -> zod -> Rueckschreiben) laesst sich aus SQL heraus nicht pruefen;
-- dafuer gibt es `scripts/check-import.ts` (145 Zusicherungen ueber die Module)
-- und `tests/import.test.ts` (die Grenzen, an denen fremde Eingabe zu Pfad,
-- Datei oder Datenstruktur wird). Dieses Skript deckt die DB-seitigen
-- Garantien ab, auf denen beides aufsetzt:
--
--   1/2  `source_path` ist eine Ableitung, keine Eingabe (Review 29.08.2026, S1)
--   3    `organization_id` ist unveraenderbar — auch ohne Statuswechsel (S5)
--   4    die Status-Maschine laesst nur die dokumentierten Uebergaenge zu
--   5    `claim_import_job` ist atomar, typgebunden und nur fuer den Worker
--   6    die Mandantengrenze haelt fuer Lesen und Schreiben
--
-- HINTERGRUND zu 1/2 und 3: Bis zum 29.08.2026 war `source_path` ueber
-- PostgREST frei setzbar (`grant ... update` gilt fuer alle Spalten,
-- `import_jobs_all` erlaubt jedes Update im eigenen Mandanten, der
-- Uebergangs-Trigger prueft nur den Status). Der Worker faehrt mit dem
-- Service-Role-Key und kennt keine Storage-Policy — er haette jeden Pfad
-- geladen, der in der Zeile steht. Die Gegenproben unten liefen fuer den
-- Review von Hand; genau das war schon in Spec 08 der Befund (B6).

begin;
do $$
declare
  ua uuid := 'aa111111-1111-1111-1111-111111111111';
  ub uuid := 'aa222222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;

  -- Die Job-IDs werden vorab gezogen, weil der erwartete Pfad sie enthaelt:
  -- {organization_id}/imports/{job_id}/{sanitisierter_dateiname}
  j_pdf   uuid := gen_random_uuid();  -- 1/2, spaeter 5 (Claim)
  j_md    uuid := gen_random_uuid();  -- 2c, spaeter 5 (falscher Typ)
  j_trans uuid := gen_random_uuid();  -- 3 und 4
  j_free  uuid := gen_random_uuid();  -- 4 (verbotene Uebergaenge)

  blockiert boolean;
  v_msg text;
  cnt int; nrows int;
  v_job public.import_jobs;
  v_status text; v_path text; v_worker text;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','ia@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','ib@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  if org_a is null or org_b is null then
    raise exception 'SETUP: der Bootstrap-Trigger hat keine Organisation angelegt';
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  -- ==========================================================================
  -- 1 — `source_path` beim INSERT: das Praefix wird nachgerechnet, nicht geglaubt
  -- ==========================================================================
  -- Der Angriff aus S1 in seiner direkten Form: ein Job im eigenen Mandanten,
  -- der auf die Quelldatei eines fremden zeigt. Die RLS laesst die Zeile durch
  -- (`organization_id` ist die eigene), der Worker haette den Pfad geladen.
  blockiert := false;
  begin
    insert into public.import_jobs (id, organization_id, file_type, source_path)
    values (j_pdf, org_a, 'pdf', org_b::text || '/imports/' || j_pdf::text || '/rechnung.pdf');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 1a: fremder Mandantenpfad wurde beim Insert akzeptiert'; end if;

  -- Zweite Form: eigener Mandant, aber ein fremder Job-Ordner. Ohne die
  -- Job-ID im Praefix waere jeder Import des eigenen Mandanten erreichbar —
  -- und Spec 14 loescht ueber `pending_storage_deletions` genau diesen Pfad.
  blockiert := false;
  begin
    insert into public.import_jobs (id, organization_id, file_type, source_path)
    values (j_pdf, org_a, 'pdf', org_a::text || '/imports/' || j_md::text || '/rechnung.pdf');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 1b: fremder Job-Ordner wurde beim Insert akzeptiert'; end if;

  -- Der eine richtige Wert geht durch.
  insert into public.import_jobs (id, organization_id, file_type, source_path, original_filename)
  values (j_pdf, org_a, 'pdf', org_a::text || '/imports/' || j_pdf::text || '/rechnung.pdf', 'rechnung.pdf');

  select status::text into v_status from public.import_jobs where id = j_pdf;
  if v_status <> 'uploaded' then raise exception 'FAIL 1c: neuer Job steht auf %', v_status; end if;

  -- ==========================================================================
  -- 2 — `source_path` beim UPDATE: umbiegen geht nicht, einmal setzen schon
  -- ==========================================================================
  -- Die eigentliche Luecke: die Zeile existiert bereits, PostgREST erlaubt ein
  -- Update auf jede Spalte, der Uebergangs-Trigger sah nur den Status an.
  blockiert := false;
  begin
    update public.import_jobs
       set source_path = org_b::text || '/imports/' || j_pdf::text || '/rechnung.pdf'
     where id = j_pdf;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 2a: source_path liess sich auf einen fremden Mandanten umbiegen'; end if;

  -- Auch innerhalb des richtigen Praefixes bleibt der Pfad stehen: Der Upload
  -- schreibt ihn genau einmal, jede weitere Aenderung waere ein Umbiegen.
  blockiert := false;
  begin
    update public.import_jobs
       set source_path = org_a::text || '/imports/' || j_pdf::text || '/anderes.pdf'
     where id = j_pdf;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 2b: source_path war nach dem Setzen noch aenderbar'; end if;

  select source_path into v_path from public.import_jobs where id = j_pdf;
  if v_path <> org_a::text || '/imports/' || j_pdf::text || '/rechnung.pdf' then
    raise exception 'FAIL 2c: source_path steht nach den Versuchen auf %', v_path;
  end if;

  -- null -> Pfad ist der normale Weg des Uploads und muss offen bleiben.
  insert into public.import_jobs (id, organization_id, file_type, original_filename)
  values (j_md, org_a, 'markdown', 'rechnung.md');

  update public.import_jobs
     set source_path = org_a::text || '/imports/' || j_md::text || '/rechnung.md'
   where id = j_md;

  select source_path into v_path from public.import_jobs where id = j_md;
  if v_path is null then raise exception 'FAIL 2d: der Upload konnte source_path nicht setzen'; end if;

  -- ==========================================================================
  -- 3 — `organization_id` ist unveraenderbar, auch ohne Statuswechsel (S5)
  -- ==========================================================================
  -- Die Pruefung stand bis zum 29.08.2026 hinter dem Kurzschluss
  -- `if old.status = new.status then return new` und lief damit in genau dem
  -- Fall nie, in dem sie gebraucht wird. Die RLS verhindert den Sprung in
  -- einen fremden Mandanten — ein Nutzer mit zwei Mitgliedschaften kann den
  -- Job aber zwischen ihnen umhaengen, und beide `with check` gehen durch.
  --
  -- Der Job traegt hier bewusst KEINEN source_path: sonst schluege schon der
  -- Praefix-Guard aus Abschnitt 1 zu und die Zusicherung aus S5 bliebe
  -- ungeprueft.
  insert into public.import_jobs (id, organization_id, file_type)
  values (j_trans, org_a, 'markdown');

  reset role;
  insert into public.memberships (user_id, organization_id, role)
  values (ua, org_b, 'member');
  set local role authenticated;

  -- Gegenprobe zur Gegenprobe: Die zweite Mitgliedschaft ist aus dieser Sitzung
  -- heraus wirksam — gezaehlt wird durch die RLS hindurch (`membership_read`
  -- filtert selbst ueber `private.is_member`). Das Update unten scheitert also
  -- am Trigger und nicht daran, dass org_b fuer ua unerreichbar waere.
  select count(*) into cnt from public.memberships where user_id = ua;
  if cnt <> 2 then raise exception 'SETUP 3: ua sieht % Mitgliedschaften statt 2', cnt; end if;

  blockiert := false;
  begin
    update public.import_jobs set organization_id = org_b where id = j_trans;
  exception when insufficient_privilege then
    blockiert := true;
    get stacked diagnostics v_msg = message_text;
  end;
  if not blockiert then raise exception 'FAIL 3a: der Job liess sich ohne Statuswechsel umhaengen'; end if;
  if v_msg not like '%organization_id%' then
    raise exception 'FAIL 3b: abgewiesen, aber mit der falschen Begruendung: %', v_msg;
  end if;

  -- Und mit Statuswechsel ebenso — das war der Fall, den der Trigger schon
  -- vorher abdeckte. Er muss weiter greifen.
  blockiert := false;
  begin
    update public.import_jobs
       set organization_id = org_b, status = 'parsing'
     where id = j_trans;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3c: der Job liess sich beim Statuswechsel umhaengen'; end if;

  -- ==========================================================================
  -- 4 — Die Status-Maschine laesst nur die dokumentierten Uebergaenge zu
  -- ==========================================================================
  -- Markdown-Pfad (Vercel-Stage): uploaded -> parsing -> extracted.
  update public.import_jobs set status = 'parsing'   where id = j_trans;
  update public.import_jobs set status = 'extracted' where id = j_trans;

  select status::text into v_status from public.import_jobs where id = j_trans;
  if v_status <> 'extracted' then raise exception 'FAIL 4a: Markdown-Pfad endet auf %', v_status; end if;

  -- Rueckwaerts gibt es nicht: `extracted` wartet auf das Review (11), ein
  -- Ruecksprung wuerde ein bestaetigtes Ergebnis unbemerkt entwerten.
  blockiert := false;
  begin
    update public.import_jobs set status = 'uploaded' where id = j_trans;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4b: extracted -> uploaded war erlaubt'; end if;

  -- Und keine Abkuerzung an der Extraktion vorbei: `confirmed` gehoert 11 und
  -- setzt ein Ergebnis voraus.
  insert into public.import_jobs (id, organization_id, file_type)
  values (j_free, org_a, 'pdf');

  blockiert := false;
  begin
    update public.import_jobs set status = 'confirmed' where id = j_free;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4c: uploaded -> confirmed war erlaubt'; end if;

  -- Der Retry-Weg dagegen ist offen (die Pipeline ist idempotent):
  -- extracting -> failed -> uploaded. Die ersten beiden Schritte gehoeren dem
  -- Worker, der Rueckweg nach `uploaded` fuehrt fuer Nutzer seit Review B3 nur
  -- ueber `restart_import_job` (Test 10c prueft die Sperren im Einzelnen).
  reset role;
  set local role service_role;
  update public.import_jobs set status = 'extracting' where id = j_free;
  update public.import_jobs set status = 'failed', error_text = 'Template-Abweichung in Zeile 7' where id = j_free;
  reset role;
  set local role authenticated;

  if public.restart_import_job(j_free) <> 'restarted' then
    raise exception 'FAIL 4d: der Retry-Weg wurde abgewiesen';
  end if;

  select status::text into v_status from public.import_jobs where id = j_free;
  if v_status <> 'uploaded' then raise exception 'FAIL 4d: der Retry-Weg endet auf %', v_status; end if;

  -- ==========================================================================
  -- 5 — `claim_import_job`: nur der Worker, nur PDF, genau einmal
  -- ==========================================================================
  -- Die App-Session hat hier nichts zu suchen (008): Der Claim laeuft mit dem
  -- Service-Role-Key im Worker-Prozess. `revoke from public, anon,
  -- authenticated` steht in der Migration, weil die Supabase-Default-Grants an
  -- den Rollen haengen (learning.md, 23.07.2026).
  blockiert := false;
  begin
    perform public.claim_import_job(j_pdf, 'worker-test');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5a: eine App-Session konnte einen Job claimen'; end if;

  reset role;
  set local role service_role;

  -- Falscher Typ: der Markdown-Job gehoert der Vercel-Stage, nicht dem Worker.
  select * into v_job from public.claim_import_job(j_md, 'worker-1') as t;
  if v_job.id is not null then raise exception 'FAIL 5b: ein Markdown-Job wurde geclaimt'; end if;

  select status::text into v_status from public.import_jobs where id = j_md;
  if v_status <> 'uploaded' then raise exception 'FAIL 5c: der Markdown-Job steht auf %', v_status; end if;

  -- Der PDF-Job dagegen faellt dem ersten Worker zu, samt Lease.
  select * into v_job from public.claim_import_job(j_pdf, 'worker-1') as t;
  if v_job.id is distinct from j_pdf then raise exception 'FAIL 5d: der PDF-Job wurde nicht geclaimt'; end if;
  if v_job.status <> 'extracting' then raise exception 'FAIL 5e: Status nach dem Claim ist %', v_job.status; end if;
  if v_job.claimed_by <> 'worker-1' or v_job.claimed_at is null then
    raise exception 'FAIL 5f: die Lease ist unvollstaendig';
  end if;

  -- Der zweite Worker geht leer aus — das ist der Wettlauf, um den es geht.
  select * into v_job from public.claim_import_job(j_pdf, 'worker-2') as t;
  if v_job.id is not null then raise exception 'FAIL 5g: zwei Worker haben denselben Job bekommen'; end if;

  select claimed_by into v_worker from public.import_jobs where id = j_pdf;
  if v_worker <> 'worker-1' then raise exception 'FAIL 5h: die Lease wechselte auf %', v_worker; end if;

  -- Reclaim: ein abgestuerzter Worker gibt den Job ueber die alternde Lease
  -- wieder frei (008). Ohne das bliebe jeder Job eines gestorbenen Prozesses
  -- fuer immer liegen.
  update public.import_jobs
     set claimed_at = now() - make_interval(secs => 900)
   where id = j_pdf;

  select * into v_job from public.claim_import_job(j_pdf, 'worker-2', 600) as t;
  if v_job.id is distinct from j_pdf then raise exception 'FAIL 5i: die abgelaufene Lease wurde nicht neu vergeben'; end if;
  if v_job.claimed_by <> 'worker-2' then raise exception 'FAIL 5j: die Lease steht auf %', v_job.claimed_by; end if;

  -- Ein leerer Worker-Name ist kein Claim: eine Lease ohne Inhaber waere von
  -- keiner freien Zeile zu unterscheiden.
  blockiert := false;
  begin
    perform public.claim_import_job(j_free, '   ');
  exception when others then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5k: ein leerer Worker-Name wurde akzeptiert'; end if;

  -- ==========================================================================
  -- 6 — Die Mandantengrenze haelt fuer Lesen und Schreiben
  -- ==========================================================================
  -- ub ist ausschliesslich Mitglied von org_b; alle Jobs oben liegen in org_a.
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  set local role authenticated;

  select count(*) into cnt from public.import_jobs where id in (j_pdf, j_md, j_trans, j_free);
  if cnt <> 0 then raise exception 'FAIL 6a: fremder Mandant sieht % Jobs', cnt; end if;

  -- Kein Fehler, sondern schlicht keine Zeile: die Policy filtert, bevor ein
  -- Trigger ueberhaupt feuert.
  update public.import_jobs set status = 'failed' where id = j_pdf;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 6b: fremder Mandant hat % Zeilen geaendert', nrows; end if;

  select status::text into v_status from public.import_jobs where id = j_pdf;  -- unsichtbar -> null
  if v_status is not null then raise exception 'FAIL 6c: fremder Mandant liest den Status'; end if;

  reset role;

  select status::text into v_status from public.import_jobs where id = j_pdf;
  if v_status <> 'extracting' then raise exception 'FAIL 6d: der Job steht auf % statt extracting', v_status; end if;

  raise notice 'OK — alle DB-seitigen Pruefungen aus Spec 10 bestanden';
end $$;
rollback;
