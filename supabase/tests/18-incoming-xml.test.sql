-- 18 — Eingang: Upload, Persistenz, KoSIT-Befunde (DB-Anteil)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag; ein Durchlauf ohne Fehler heisst, alle
-- Kriterien sind erfuellt.
--
-- Voraussetzung: alle Migrationen, Gate-Secret `incoming_checks` (wird hier
-- selbst gesetzt, falls es fehlt — innerhalb der Transaktion).
--
--   1  Storage: Quelldatei nur an den Pfad des eigenen, dateilosen Jobs
--      (Review 02.10.2026, Befund B1 — vorher scheiterte jeder Upload)
--   2  Der Pfad-Guard aus Spec 10 kennt `quelle.xml`
--   3  Fingerabdruck: zwei laufende Uploads derselben Datei gibt es nicht
--   4  persist_incoming_invoice: atomar, idempotent, Lieferant wiederverwendet,
--      gleiche Datei → Verweis, fremder/ausgehender Job → abgewiesen
--   5  apply_incoming_validation: nur mit Gate, ersetzt nur `validation`,
--      setzt validated_at, ohne den Beleg als veraltet zu markieren
--   6  RLS: ein zweiter Nutzer sieht nichts davon

begin;
do $$
declare
  ua uuid := 'c1811111-1111-1111-1111-111111111111';
  ub uuid := 'c1822222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;

  j1 uuid := gen_random_uuid();   -- XML-Upload, wird zum Beleg
  j2 uuid := gen_random_uuid();   -- zweiter Beleg desselben Lieferanten
  j3 uuid := gen_random_uuid();   -- dieselbe Datei wie j1
  j_out uuid := gen_random_uuid(); -- Ausgangs-Job
  j_b uuid := gen_random_uuid();  -- Job des fremden Mandanten

  hash1 text := repeat('a', 64);
  hash2 text := repeat('b', 64);
  v_secret text;
  v_result jsonb;
  inv1 uuid; inv2 uuid;
  blockiert boolean;
  cnt int;
  v_stale boolean;
  v_validated timestamptz;

  sup  jsonb := '{"supplier_key":"DE987654321","name":"Büro Müller GmbH","vat_id":"DE987654321","country_code":"DE"}';
  head jsonb := '{"source":"xrechnung_ubl","document_type":380,"external_number":"UBL-1","external_number_normalized":"UBL1","currency":"EUR","issue_date":"2026-09-15","document_grand_total":"380.80","tax_breakdown":[],"profile_id":"urn:cen.eu:en16931:2017"}';
  lines jsonb := '[{"position":1,"description":"Wartung","quantity":"3","unit_price":"100.00","line_net":"270.00","allowance_total":"30.00","tax_rate":"19","tax_category":"S"},{"position":2,"description":"Kabelbinder","quantity":"200","unit_price":"20.00","price_base_quantity":"100","line_net":"40.00","tax_rate":"19","tax_category":"S"}]';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e18a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e18b@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  if org_a is null or org_b is null then
    raise exception 'SETUP: der Bootstrap-Trigger hat keine Organisation angelegt';
  end if;

  insert into private.gate_secrets (name, secret)
  values ('incoming_checks', 'test-' || repeat('x', 40))
  on conflict (name) do nothing;
  select secret into v_secret from private.gate_secrets where name = 'incoming_checks';

  -- Job des fremden Mandanten (als Superuser angelegt)
  insert into public.import_jobs (id, organization_id, kind, file_type, file_sha256)
  values (j_b, org_b, 'incoming_invoice', 'xml', hash2);

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  insert into public.import_jobs (id, organization_id, kind, file_type, file_sha256)
  values (j1, org_a, 'incoming_invoice', 'xml', hash1);
  insert into public.import_jobs (id, organization_id, kind, file_type)
  values (j_out, org_a, 'outgoing_draft', 'markdown');

  -- ==========================================================================
  -- 1 — Storage
  -- ==========================================================================
  insert into storage.objects (bucket_id, name)
  values ('invoices', org_a || '/imports/' || j1 || '/quelle.xml');

  select count(*) into cnt from storage.objects where name = org_a || '/imports/' || j1 || '/quelle.xml';
  if cnt <> 1 then raise exception 'FAIL 1a: Quelldatei des eigenen Jobs liess sich nicht ablegen'; end if;

  -- Der Ausgangs-Import aus Spec 10 geht denselben Weg
  insert into storage.objects (bucket_id, name)
  values ('invoices', org_a || '/imports/' || j_out || '/quelle.md');

  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name)
    values ('invoices', org_a || '/imports/' || j1 || '/quelle.pdf');
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1b: Dateiname passt nicht zum Dateityp und wurde trotzdem angenommen'; end if;

  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name)
    values ('invoices', org_b || '/imports/' || j_b || '/quelle.xml');
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1c: Quelldatei in einen fremden Mandanten abgelegt'; end if;

  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name)
    values ('invoices', org_a || '/imports/' || gen_random_uuid() || '/quelle.xml');
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1d: Quelldatei ohne zugehoerigen Job abgelegt'; end if;

  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name)
    values ('invoices', org_a || '/imports/x/' || j1 || '/quelle.xml');
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1e: falsche Pfadtiefe angenommen'; end if;

  -- ==========================================================================
  -- 2 — Pfad-Guard kennt quelle.xml; danach ist der Job „belegt"
  -- ==========================================================================
  update public.import_jobs set source_path = org_a || '/imports/' || j1 || '/quelle.xml' where id = j1;

  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name)
    values ('invoices', org_a || '/imports/' || j1 || '/quelle.xml');
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2: an einen Job mit source_path liess sich erneut ablegen'; end if;

  -- ==========================================================================
  -- 3 — Fingerabdruck am Job
  -- ==========================================================================
  blockiert := false;
  begin
    insert into public.import_jobs (organization_id, kind, file_type, file_sha256)
    values (org_a, 'incoming_invoice', 'xml', hash1);
  exception when unique_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3a: zweiter laufender Upload derselben Datei angelegt'; end if;

  -- Gegenprobe: im fremden Mandanten ist derselbe Hash kein Konflikt (j_b traegt hash2,
  -- aber auch hash1 waere dort frei) — und ein ausgehender Job ist nicht betroffen.
  insert into public.import_jobs (organization_id, kind, file_type, file_sha256)
  values (org_a, 'outgoing_draft', 'pdf', hash1);

  -- ==========================================================================
  -- 4 — persist_incoming_invoice
  -- ==========================================================================
  blockiert := false;
  begin
    perform public.persist_incoming_invoice(j1, hash1, sup, head, lines, v_secret);
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4a: Persistenz aus Status uploaded angenommen'; end if;

  update public.import_jobs set status = 'parsing' where id = j1;

  v_result := public.persist_incoming_invoice(j1, hash1, sup, head, lines, v_secret);
  if v_result ->> 'status' <> 'created' then raise exception 'FAIL 4b: %', v_result; end if;
  inv1 := (v_result ->> 'invoiceId')::uuid;

  select count(*) into cnt from public.incoming_invoice_lines where incoming_invoice_id = inv1;
  if cnt <> 2 then raise exception 'FAIL 4c: % Positionen statt 2', cnt; end if;

  select count(*) into cnt from public.incoming_invoices
   where id = inv1 and status = 'extracted' and file_sha256 = hash1
     and document_grand_total = 380.80 and profile_id = 'urn:cen.eu:en16931:2017'
     and supplier_key = 'DE987654321';
  if cnt <> 1 then raise exception 'FAIL 4d: Beleg nicht wie geliefert gespeichert'; end if;

  select count(*) into cnt from public.incoming_invoice_lines
   where incoming_invoice_id = inv1 and position = 2 and price_base_quantity = 100 and unit_price = 20.00;
  if cnt <> 1 then raise exception 'FAIL 4e: Basismenge/Einzelpreis der Position nicht gespeichert'; end if;

  select count(*) into cnt from public.import_jobs
   where id = j1 and status = 'extracted' and incoming_invoice_id = inv1;
  if cnt <> 1 then raise exception 'FAIL 4f: Job nicht verknuepft'; end if;

  -- Idempotenz: zweiter Aufruf, gleicher Beleg, keine weiteren Zeilen
  v_result := public.persist_incoming_invoice(j1, hash1, sup, head, lines, v_secret);
  if (v_result ->> 'invoiceId')::uuid <> inv1 then raise exception 'FAIL 4g: zweiter Aufruf lieferte anderen Beleg'; end if;
  select count(*) into cnt from public.incoming_invoices where organization_id = org_a;
  if cnt <> 1 then raise exception 'FAIL 4h: zweiter Aufruf hat einen weiteren Beleg angelegt'; end if;
  select count(*) into cnt from public.incoming_invoice_lines where incoming_invoice_id = inv1;
  if cnt <> 2 then raise exception 'FAIL 4i: zweiter Aufruf hat Positionen verdoppelt'; end if;

  -- Zweiter Beleg desselben Lieferanten: Stammsatz wird wiederverwendet
  insert into public.import_jobs (id, organization_id, kind, file_type, file_sha256, status)
  values (j2, org_a, 'incoming_invoice', 'xml', hash2, 'uploaded');
  update public.import_jobs set status = 'parsing' where id = j2;
  v_result := public.persist_incoming_invoice(j2, hash2, sup,
                head || '{"external_number":"UBL-2","external_number_normalized":"UBL2"}', '[]', v_secret);
  inv2 := (v_result ->> 'invoiceId')::uuid;
  select count(*) into cnt from public.suppliers where organization_id = org_a;
  if cnt <> 1 then raise exception 'FAIL 4j: Lieferant doppelt angelegt (% Stammsaetze)', cnt; end if;

  -- Review Spec 18, D2: Der Hash muss dem des Uploads entsprechen. Ein Job
  -- ohne (oder mit anderem) Fingerabdruck nimmt keinen fremden Hash an — so
  -- liess sich frueher die Duplikatpruefung umgehen. Zwei laufende Jobs mit
  -- demselben Hash verhindert schon der Unique-Index am Job.
  insert into public.import_jobs (id, organization_id, kind, file_type, status)
  values (j3, org_a, 'incoming_invoice', 'xml', 'uploaded');
  update public.import_jobs set status = 'parsing' where id = j3;
  blockiert := false;
  begin
    perform public.persist_incoming_invoice(j3, hash1, sup, head, lines, v_secret);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4k: Hash weicht vom Upload ab und wurde angenommen'; end if;

  -- Review Spec 18, D2: ohne Gate kein Speichern (direkter PostgREST-Aufruf).
  -- Eigener Job mit passendem Hash, damit nur das Gate fehlt.
  update public.import_jobs set status = 'failed', error_code = 'probe' where id = j3;
  insert into public.import_jobs (organization_id, kind, file_type, file_sha256, status)
  values (org_a, 'incoming_invoice', 'xml', repeat('c', 64), 'uploaded')
  returning id into j3;
  update public.import_jobs set status = 'parsing' where id = j3;
  blockiert := false;
  begin
    perform public.persist_incoming_invoice(j3, repeat('c', 64), sup, head, lines, 'geraten');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4n: Persistenz ohne Gate angenommen'; end if;

  -- Der Fingerabdruck des Uploads ist unveraenderbar.
  blockiert := false;
  begin
    update public.import_jobs set file_sha256 = repeat('d', 64) where id = j1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4o: file_sha256 des Jobs geaendert'; end if;

  -- Ausgehender und fremder Job
  update public.import_jobs set status = 'parsing' where id = j_out;
  blockiert := false;
  begin
    perform public.persist_incoming_invoice(j_out, hash2, sup, head, lines, v_secret);
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4l: Ausgangs-Job wurde zum Eingangsbeleg'; end if;

  blockiert := false;
  begin
    perform public.persist_incoming_invoice(j_b, hash2, sup, head, lines, v_secret);
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4m: Job eines fremden Mandanten persistiert'; end if;

  -- ==========================================================================
  -- 5 — apply_incoming_validation
  -- ==========================================================================
  blockiert := false;
  begin
    perform public.apply_incoming_validation(inv1, '[]', head, lines, 'falsch');
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5a: Validierungsbefunde ohne Gate ersetzt'; end if;

  perform public.apply_incoming_validation(inv1,
    '[{"type":"validation","severity":"error","code":"kosit_br_de_15","fieldPath":null,"legalBasis":null},
      {"type":"validation","severity":"error","code":"kosit_br_co_15","fieldPath":null,"legalBasis":"EN 16931 BR-CO-15"}]',
    head, lines, v_secret);

  select count(*) into cnt from public.incoming_invoice_findings where incoming_invoice_id = inv1 and finding_type = 'validation';
  if cnt <> 2 then raise exception 'FAIL 5b: % Validierungsbefunde statt 2', cnt; end if;

  select checks_stale, validated_at into v_stale, v_validated from public.incoming_invoices where id = inv1;
  if v_validated is null then raise exception 'FAIL 5c: validated_at nicht gesetzt'; end if;

  -- Ein fremder Befundtyp bleibt stehen, wenn die Validierung ersetzt
  insert into public.incoming_invoice_findings (incoming_invoice_id, organization_id, finding_type, severity, code)
  values (inv1, org_a, 'missing_field', 'warning', 'missing_buyer_reference');

  perform public.apply_incoming_validation(inv1,
    '[{"type":"validation","severity":"error","code":"kosit_br_de_15","fieldPath":null,"legalBasis":null}]',
    head, lines, v_secret);

  select count(*) into cnt from public.incoming_invoice_findings where incoming_invoice_id = inv1 and finding_type = 'validation';
  if cnt <> 1 then raise exception 'FAIL 5d: Ersetzen hat % Validierungsbefunde hinterlassen', cnt; end if;
  select count(*) into cnt from public.incoming_invoice_findings where incoming_invoice_id = inv1 and finding_type = 'missing_field';
  if cnt <> 1 then raise exception 'FAIL 5e: Ersetzen hat einen fremden Befundtyp entfernt'; end if;

  blockiert := false;
  begin
    perform public.apply_incoming_validation(inv1,
      '[{"type":"missing_field","severity":"error","code":"x","fieldPath":null,"legalBasis":null}]', head, lines, v_secret);
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5f: fremde Befundart ueber die Validierung geschrieben'; end if;

  blockiert := false;
  begin
    delete from public.incoming_invoice_findings where incoming_invoice_id = inv1 and finding_type = 'validation';
    get diagnostics cnt = row_count;
    if cnt = 0 then blockiert := true; end if;
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5g: Validierungsbefund direkt geloescht'; end if;

  -- Review Spec 18, D1: Inhalt schreibt nur der Serverpfad ...
  blockiert := false;
  begin
    update public.incoming_invoices set document_grand_total = 99999.00 where id = inv1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5h: Betrag direkt geaendert'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoice_lines (incoming_invoice_id, organization_id, position, description)
    values (inv1, org_a, 3, 'nachgeschoben');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5i: Position direkt angelegt'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoices (organization_id, source, status, external_number)
    values (org_a, 'xrechnung_cii', 'extracted', 'OHNE-DATEI');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5j: Beleg ohne Serverpfad angelegt'; end if;

  -- ... und weicht die Zeile trotzdem ab (service_role, Altbestand), meldet
  -- die Validierung das als Fehler, der die Freigabe sperrt.
  reset role;
  update public.incoming_invoices set document_grand_total = 99999.00 where id = inv1;
  update public.incoming_invoice_lines set line_net = 1.00 where incoming_invoice_id = inv1 and position = 1;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  perform public.apply_incoming_validation(inv1, '[]', head, lines, v_secret);
  select count(*) into cnt from public.incoming_invoice_findings
   where incoming_invoice_id = inv1 and code = 'stored_differs_from_source' and severity = 'error';
  if cnt <> 1 then raise exception 'FAIL 5k: Abweichung DB ↔ Datei nicht gemeldet'; end if;

  -- Nur die Position abweichend: ebenfalls gemeldet.
  reset role;
  update public.incoming_invoices set document_grand_total = 380.80 where id = inv1;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.apply_incoming_validation(inv1, '[]', head, lines, v_secret);
  select count(*) into cnt from public.incoming_invoice_findings
   where incoming_invoice_id = inv1 and code = 'stored_differs_from_source';
  if cnt <> 1 then raise exception 'FAIL 5l: abweichende Position nicht gemeldet'; end if;

  -- Wieder deckungsgleich: der Befund verschwindet mit dem naechsten Lauf.
  reset role;
  update public.incoming_invoice_lines set line_net = 270.00 where incoming_invoice_id = inv1 and position = 1;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.apply_incoming_validation(inv1, '[]', head, lines, v_secret);
  select count(*) into cnt from public.incoming_invoice_findings
   where incoming_invoice_id = inv1 and code = 'stored_differs_from_source';
  if cnt <> 0 then raise exception 'FAIL 5m: Befund bleibt trotz Deckungsgleichheit'; end if;

  -- ==========================================================================
  -- 6 — RLS: Nutzer B sieht nichts von A
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);

  select count(*) into cnt from public.incoming_invoices where id in (inv1, inv2);
  if cnt <> 0 then raise exception 'FAIL 6a: fremde Eingangsbelege sichtbar'; end if;
  select count(*) into cnt from public.suppliers where organization_id = org_a;
  if cnt <> 0 then raise exception 'FAIL 6b: fremde Lieferanten sichtbar'; end if;
  select count(*) into cnt from public.import_jobs where id in (j1, j2, j3);
  if cnt <> 0 then raise exception 'FAIL 6c: fremde Upload-Jobs sichtbar'; end if;
  select count(*) into cnt from storage.objects where name like org_a || '/imports/%';
  if cnt <> 0 then raise exception 'FAIL 6d: fremde Quelldateien sichtbar'; end if;

  blockiert := false;
  begin
    perform public.apply_incoming_validation(inv1, '[]', head, lines, v_secret);
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 6e: fremder Beleg ueber die Validierung veraendert'; end if;

  reset role;
end $$;

select '18-incoming-xml: alle Pruefungen bestanden' as ergebnis;

rollback;
