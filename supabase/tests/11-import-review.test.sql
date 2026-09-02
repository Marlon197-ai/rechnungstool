-- 11 — Import-Review: Validierungs-Skript (DB-Anteil)
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber den Supabase
-- MCP `execute_sql` und ueber `psql -f` in der CI. Jede Pruefung wirft bei
-- Fehlschlag; ein Durchlauf ohne Fehler heisst, alle geprueften Kriterien sind
-- erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK — persistiert NICHTS.
--
-- ABGRENZUNG: Die Logik des Reviews (welche Felder bestaetigt werden muessen,
-- was beim Loeschen einer markierten Position passiert) ist reines TypeScript
-- und steht in `tests/review.test.ts` und `scripts/check-review.ts`. Dieses
-- Skript deckt die eine DB-Zusicherung ab, auf der `confirmImport` aufsitzt
-- (Review 01.09.2026, Befund S2):
--
--   1  `extracted -> confirmed` ist genau einmal moeglich; der zweite,
--      gleichzeitige Versuch trifft keine Zeile
--   2  ohne den Statusfilter waere er moeglich — der Uebergangs-Trigger
--      allein schuetzt nicht davor
--   3  die Mandantengrenze trifft ebenfalls keine Zeile, statt zu werfen
--
-- HINTERGRUND: `confirmImport` legt zuerst den Entwurf an und markiert den Job
-- danach als `confirmed`. Zwei gleichzeitige Bestaetigungen desselben Jobs
-- ergaeben damit zwei Entwuerfe, von denen der zweite den ersten am Job
-- ueberschreibt. Der Statusfilter `eq('status','extracted')` verhindert das —
-- aber nur, wenn die Anwendung die getroffenen Zeilen auch **zaehlt**: Ein
-- UPDATE ohne Treffer ist fuer PostgREST kein Fehler (`error` bleibt `null`).
-- Genau diese Zaehlung war der Befund. Was hier gezeigt wird, ist die Tatsache,
-- auf die sich der Code seitdem stuetzt.

begin;
do $$
declare
  ua uuid := 'ba111111-1111-1111-1111-111111111111';
  ub uuid := 'ba222222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;

  job uuid := gen_random_uuid();
  erster uuid;
  zweiter uuid;

  nrows int;
  v_invoice uuid;
  v_status public.import_job_status;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','ra@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','rb@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  if org_a is null or org_b is null then
    raise exception 'SETUP: der Bootstrap-Trigger hat keine Organisation angelegt';
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  -- Ein ausgewerteter Job, wie ihn das Review vorfindet.
  insert into public.import_jobs (id, organization_id, file_type, source_path, status)
  values (job, org_a, 'markdown',
          org_a::text || '/imports/' || job::text || '/rechnung.md', 'uploaded');
  update public.import_jobs set status = 'parsing' where id = job;
  update public.import_jobs set status = 'extracted' where id = job;

  -- Die beiden Entwuerfe, die zwei gleichzeitige Bestaetigungen anlegen wuerden.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross)
  values (org_a, 'draft', 380, date '2026-09-01', 'Kunde AG', 'DE', 100, 19, 119)
  returning id into erster;

  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross)
  values (org_a, 'draft', 380, date '2026-09-01', 'Kunde AG', 'DE', 100, 19, 119)
  returning id into zweiter;

  -- ==========================================================================
  -- 1 — Genau eine Bestaetigung kommt durch
  -- ==========================================================================
  update public.import_jobs
     set status = 'confirmed', invoice_id = erster
   where id = job and organization_id = org_a and status = 'extracted';
  get diagnostics nrows = row_count;
  if nrows <> 1 then
    raise exception 'FAIL 1a: die erste Bestaetigung traf % Zeilen statt 1', nrows;
  end if;

  -- Der Verlierer des Rennens: dieselbe Anweisung, Sekundenbruchteile spaeter.
  -- Sie darf nichts treffen — und sie wirft dabei **nicht**. Deshalb muss die
  -- Anwendung die Zeilen zaehlen, statt auf einen Fehler zu warten.
  update public.import_jobs
     set status = 'confirmed', invoice_id = zweiter
   where id = job and organization_id = org_a and status = 'extracted';
  get diagnostics nrows = row_count;
  if nrows <> 0 then
    raise exception 'FAIL 1b: die zweite Bestaetigung traf % Zeilen statt 0', nrows;
  end if;

  select invoice_id, status into v_invoice, v_status from public.import_jobs where id = job;
  if v_invoice <> erster then
    raise exception 'FAIL 1c: am Job haengt der Entwurf des Verlierers';
  end if;
  if v_status <> 'confirmed' then
    raise exception 'FAIL 1d: der Job steht auf % statt confirmed', v_status;
  end if;

  -- ==========================================================================
  -- 2 — Ohne den Statusfilter waere es kein Rennen, sondern ein Ueberschreiben
  -- ==========================================================================
  -- Der Uebergangs-Trigger laesst `confirmed -> confirmed` durch (gleicher
  -- Status, kein Uebergang). Er ist deshalb kein Ersatz fuer den Filter: Ohne
  -- ihn haenge am Job der zweite Entwurf, der erste bliebe verwaist in der
  -- Rechnungsliste stehen. Diese Gegenprobe belegt, dass Abschnitt 1 die
  -- Wirkung des Filters zeigt und nicht die eines Triggers.
  update public.import_jobs
     set invoice_id = zweiter
   where id = job and organization_id = org_a;
  get diagnostics nrows = row_count;
  if nrows <> 1 then
    raise exception 'FAIL 2a: ohne Statusfilter traf das Update % Zeilen statt 1', nrows;
  end if;

  update public.import_jobs set invoice_id = erster where id = job;

  -- ==========================================================================
  -- 3 — Die Mandantengrenze trifft ebenfalls nichts
  -- ==========================================================================
  -- Ein Job des fremden Mandanten ist fuer dieses Update unsichtbar. Auch das
  -- ist ein leerer Treffer und kein Fehler — dieselbe Zaehlung faengt ihn.
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);

  update public.import_jobs
     set status = 'confirmed', invoice_id = null
   where id = job and organization_id = org_b and status = 'extracted';
  get diagnostics nrows = row_count;
  if nrows <> 0 then
    raise exception 'FAIL 3a: ein fremder Mandant traf % Zeilen statt 0', nrows;
  end if;

  raise notice 'OK 11 — Import-Review: Bestaetigung ist genau einmal moeglich (1-3)';
end $$;
rollback;
