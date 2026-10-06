-- 17 — Eingangsrechnungen: Fundament (DB-Anteil)
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber den Supabase
-- MCP `execute_sql` und ueber `psql -f` in der CI. Jede Pruefung wirft bei
-- Fehlschlag; ein Durchlauf ohne Fehler heisst, alle geprueften Kriterien sind
-- erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK — persistiert NICHTS.
--
-- ABGRENZUNG: Das Schema `IncomingInvoice` und seine Grenzen pruefen
-- `tests/incoming-schema.test.ts`. Hier stehen die Zusicherungen, die **nur**
-- die Datenbank geben kann, weil PostgREST mit gueltigem JWT direkt erreichbar
-- ist und der Worker mit service_role an jeder RLS vorbeifaehrt:
--
--   1  Die Mandantengrenze — auch fuer Positionen und Befunde
--   2  Der stillgelegte Mandant (guidelines 025) sieht nichts
--   3  Die Statusmaschine laesst nur die dokumentierten Uebergaenge zu
--   4  `organization_id` ist in jedem Zustand unveraenderbar (Lehre aus 10/S5)
--   5  Ab `exported` ist alles unveraenderbar — Kopf, Positionen, Befunde
--   6  Der Duplikatriegel auf (organization_id, file_sha256)
--   7  Der Befund-Code traegt keinen Dokumentinhalt
--   8  `claim_import_job` ignoriert `kind = 'incoming_invoice'`

begin;

-- Seit Review Spec 20 (G1) verlangt die Freigabe eine gelungene
-- Formatpruefung (`validated_at`). Belege dieses Tests gelten als validiert,
-- sofern ein Abschnitt nichts anderes sagt; die Freigabesperre ohne
-- Validierung prueft `20-incoming-checks.test.sql` (Abschnitt 11). Nur in
-- dieser Transaktion (ROLLBACK).
alter table public.incoming_invoices alter column validated_at set default now();

-- Dieser Test prueft die Trigger- und RLS-Schicht als `authenticated`. Seit
-- Review Spec 18 (D1) darf `authenticated` Inhalt von Belegen und Positionen
-- nicht mehr direkt schreiben — das prueft `18-incoming-xml.test.sql` (5h–5j).
-- Damit die Pruefungen hier weiter die Trigger treffen und nicht schon das
-- fehlende Recht, gilt das alte Recht nur in dieser Transaktion (ROLLBACK).
grant insert, update on public.incoming_invoices to authenticated;
grant insert, update, delete on public.incoming_invoice_lines to authenticated;
do $$
declare
  ua uuid := 'ca111111-1111-1111-1111-111111111111';
  ub uuid := 'ca222222-2222-2222-2222-222222222222';
  uc uuid := 'ca333333-3333-3333-3333-333333333333';
  org_a uuid; org_b uuid; org_c uuid;

  sup_a uuid;
  inv   uuid;  -- der Beleg, der die Maschine durchlaeuft
  inv2  uuid;  -- Gegenbeleg fuer Duplikat und Verweis
  inv_b uuid;  -- Beleg des fremden Mandanten
  line  uuid;
  find  uuid;

  j_out uuid := gen_random_uuid();
  j_in  uuid := gen_random_uuid();

  blockiert boolean;
  v_msg text;
  cnt int; nrows int;
  v_status text;
  v_job public.import_jobs;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','ea@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','eb@test.local','',now(),now(),'{}','{}'),
    (uc, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','ec@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  select organization_id into org_c from public.memberships where user_id = uc;
  if org_a is null or org_b is null or org_c is null then
    raise exception 'SETUP: der Bootstrap-Trigger hat keine Organisation angelegt';
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  -- ==========================================================================
  -- 0 — Der Regelfall: anlegen, Positionen, Befund
  -- ==========================================================================
  -- Ohne diesen Teil bewiese jede Abweisung weiter unten nur, dass ueberhaupt
  -- nichts geht.
  insert into public.suppliers (organization_id, supplier_key, name, vat_id, country_code)
  values (org_a, 'DE123456789', 'Zulieferer GmbH', 'DE123456789', 'DE')
  returning id into sup_a;

  insert into public.incoming_invoices
    (organization_id, supplier_id, source, external_number, external_number_normalized,
     supplier_key, issue_date, currency, document_grand_total, file_sha256)
  values
    (org_a, sup_a, 'xrechnung_cii', 'RE-2026-0815', 'RE20260815',
     'DE123456789', date '2026-09-01', 'EUR', 279.65, repeat('a', 64))
  returning id into inv;

  insert into public.incoming_invoice_lines
    (incoming_invoice_id, organization_id, position, description, quantity, unit_code,
     unit_price, tax_rate, tax_category, line_net)
  values (inv, org_a, 1, 'Wartung Serverschrank', 2, 'HUR', 95.0000, 19.00, 'S', 190.00)
  returning id into line;

  insert into public.incoming_invoice_findings
    (incoming_invoice_id, organization_id, finding_type, severity, code)
  values (inv, org_a, 'missing_field', 'warning', 'missing_buyer_reference')
  returning id into find;

  select count(*) into cnt from public.incoming_invoices where id = inv;
  if cnt <> 1 then raise exception 'FAIL 0a: der angelegte Beleg ist nicht sichtbar'; end if;

  select status::text into v_status from public.incoming_invoices where id = inv;
  if v_status <> 'received' then raise exception 'FAIL 0b: neuer Beleg steht auf %', v_status; end if;

  -- ==========================================================================
  -- 1 — Die Mandantengrenze, auch fuer Kind-Zeilen
  -- ==========================================================================
  -- Der interessante Fall ist nicht „fremder Mandant sieht nichts" (das macht
  -- die Policy), sondern: Kann eine Position im EIGENEN Mandanten an eine
  -- Rechnung eines fremden gehaengt werden? Ueber den zusammengesetzten
  -- Fremdschluessel (id, organization_id) geht das strukturell nicht — eine
  -- Policy allein wuerde es durchlassen, weil `organization_id` der Zeile ja
  -- die eigene ist.
  reset role;
  insert into public.incoming_invoices (organization_id, source, currency)
  values (org_b, 'zugferd', 'EUR')
  returning id into inv_b;
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  blockiert := false;
  begin
    insert into public.incoming_invoice_lines
      (incoming_invoice_id, organization_id, position, description)
    values (inv_b, org_a, 1, 'Position an fremdem Beleg');
  exception when others then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 1a: Position haengt an einem fremden Beleg'; end if;

  -- Und mit der ehrlichen `organization_id` des fremden Belegs scheitert es an
  -- der Policy — zwei unabhaengige Schichten, wie es sein soll.
  blockiert := false;
  begin
    insert into public.incoming_invoice_lines
      (incoming_invoice_id, organization_id, position, description)
    values (inv_b, org_b, 1, 'Position an fremdem Beleg');
  exception when others then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 1b: Position im fremden Mandanten angelegt'; end if;

  -- Dasselbe fuer den Verweis eines Befunds auf einen fremden Beleg (Muster
  -- aus Spec 08, B1: Selbstreferenzen bleiben im Mandanten).
  blockiert := false;
  begin
    insert into public.incoming_invoice_findings
      (incoming_invoice_id, organization_id, finding_type, severity, code,
       related_incoming_invoice_id)
    values (inv, org_a, 'duplicate', 'error', 'duplicate_file_hash', inv_b);
  exception when others then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 1c: Befund verweist auf einen fremden Beleg'; end if;

  -- Der fremde Mandant sieht und aendert nichts.
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  set local role authenticated;

  select count(*) into cnt from public.incoming_invoices where id = inv;
  if cnt <> 0 then raise exception 'FAIL 1d: fremder Mandant sieht den Beleg'; end if;

  select count(*) into cnt from public.incoming_invoice_lines where id = line;
  if cnt <> 0 then raise exception 'FAIL 1e: fremder Mandant sieht die Position'; end if;

  select count(*) into cnt from public.incoming_invoice_findings where id = find;
  if cnt <> 0 then raise exception 'FAIL 1f: fremder Mandant sieht den Befund'; end if;

  select count(*) into cnt from public.suppliers where id = sup_a;
  if cnt <> 0 then raise exception 'FAIL 1g: fremder Mandant sieht den Lieferanten'; end if;

  update public.incoming_invoices set status = 'rejected' where id = inv;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 1h: fremder Mandant hat % Zeilen geaendert', nrows; end if;

  delete from public.incoming_invoice_lines where id = line;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 1i: fremder Mandant hat % Positionen geloescht', nrows; end if;

  -- ==========================================================================
  -- 2 — Der stillgelegte Mandant sieht nichts (guidelines 025)
  -- ==========================================================================
  -- `private.is_member` schliesst Organisationen mit `deleted_at` aus (Review
  -- 06.09.2026, S1). Die neuen Policies haengen daran und erben die Zusage —
  -- geprueft statt unterstellt.
  reset role;
  insert into public.incoming_invoices (organization_id, source, currency)
  values (org_c, 'pdf_llm', 'EUR');
  update public.organizations set deleted_at = now() where id = org_c;

  perform set_config('request.jwt.claims', json_build_object('sub', uc)::text, true);
  set local role authenticated;

  select count(*) into cnt from public.incoming_invoices where organization_id = org_c;
  if cnt <> 0 then raise exception 'FAIL 2a: stillgelegter Mandant sieht % Belege', cnt; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoices (organization_id, source, currency)
    values (org_c, 'pdf_llm', 'EUR');
  exception when others then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 2b: stillgelegter Mandant konnte schreiben'; end if;

  reset role;
  update public.organizations set deleted_at = null where id = org_c;

  -- ==========================================================================
  -- 3 — Die Statusmaschine
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  -- Die Abkuerzung gibt es nicht: `approved` setzt die Pruefkette voraus.
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = inv;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3a: received -> approved war erlaubt'; end if;

  -- Seit Spec 22 setzt `exported` nur der Exportlauf (Marke `incoming.exporting`,
  -- SQL-Test 22). Hier wird er simuliert, damit die folgenden Pruefungen den
  -- Guard aus Spec 17 treffen und nicht schon den Export-Riegel.
  perform set_config('incoming.exporting', inv::text, true);

  -- Und der Sprung an der Freigabe vorbei erst recht nicht.
  blockiert := false;
  begin
    update public.incoming_invoices
       set status = 'exported', exported_at = now()
     where id = inv;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3b: received -> exported war erlaubt'; end if;

  -- Der dokumentierte Weg dagegen ist offen.
  --
  -- Seit Spec 20 setzt `checked`/`needs_review` nur noch der Prueflauf
  -- (`apply_incoming_checks`, Gate-Secret), und die Freigabe verlangt eine
  -- quittierte Warnung. Hier geht es um die Statusmaschine, nicht um den Lauf:
  -- Die Marke, die der Lauf intern setzt, wird deshalb direkt gesetzt. Den Lauf
  -- selbst prueft `20-incoming-checks.test.sql`.
  update public.incoming_invoices set status = 'extracted'    where id = inv;
  perform set_config('incoming.applying_checks', inv::text, true);
  update public.incoming_invoices set status = 'checked', checks_stale = false where id = inv;
  update public.incoming_invoices set status = 'needs_review' where id = inv;
  perform set_config('incoming.applying_checks', '', true);
  update public.incoming_invoice_findings set acknowledged_at = now() where id = find;
  update public.incoming_invoices set status = 'approved'     where id = inv;

  select status::text into v_status from public.incoming_invoices where id = inv;
  if v_status <> 'approved' then raise exception 'FAIL 3c: die Kette endet auf %', v_status; end if;

  -- Rueckwaerts gibt es nicht — ein zurueckgesetzter Beleg waere eine
  -- Pruefkette, die niemand mehr nachvollziehen kann.
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'checked' where id = inv;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3d: approved -> checked war erlaubt'; end if;

  -- `exported` ohne Zeitstempel ist keine Uebergabe (CHECK, nicht Trigger).
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'exported' where id = inv;
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3e: exported ohne exported_at war erlaubt'; end if;

  -- Ablehnen geht aus jedem Zustand davor. Gezeigt am zweiten Beleg, damit der
  -- erste seinen Weg nach `exported` behaelt.
  insert into public.incoming_invoices
    (organization_id, supplier_id, source, external_number, external_number_normalized,
     supplier_key, issue_date, currency, file_sha256)
  values
    (org_a, sup_a, 'pdf_llm', 'RE-2026-0816', 'RE20260816',
     'DE123456789', date '2026-09-02', 'EUR', repeat('b', 64))
  returning id into inv2;

  update public.incoming_invoices set status = 'extracted' where id = inv2;
  -- Seit Spec 20 mit Grund aus der festen Liste.
  update public.incoming_invoices
     set status = 'rejected', rejection_reason = 'incorrect_content'
   where id = inv2;

  select status::text into v_status from public.incoming_invoices where id = inv2;
  if v_status <> 'rejected' then raise exception 'FAIL 3f: der Beleg steht auf %', v_status; end if;

  -- `rejected` ist ein Endzustand: kein stiller Wiedereintritt.
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'checked' where id = inv2;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3g: rejected -> checked war erlaubt'; end if;

  -- ==========================================================================
  -- 4 — `organization_id` ist unveraenderbar, auch ohne Statuswechsel
  -- ==========================================================================
  -- Dieselbe Klasse wie Spec 10, Befund S5: Die RLS verhindert den Sprung in
  -- einen fremden Mandanten, aber ein Nutzer mit zwei Mitgliedschaften kann
  -- den Beleg zwischen ihnen umhaengen — beide `with check` gehen durch. Die
  -- Pruefung steht deshalb VOR dem Kurzschluss auf gleichen Status.
  reset role;
  insert into public.memberships (user_id, organization_id, role)
  values (ua, org_b, 'member');
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  select count(*) into cnt from public.memberships where user_id = ua;
  if cnt <> 2 then raise exception 'SETUP 4: ua sieht % Mitgliedschaften statt 2', cnt; end if;

  blockiert := false;
  begin
    update public.incoming_invoices set organization_id = org_b where id = inv;
  exception when insufficient_privilege then
    blockiert := true;
    get stacked diagnostics v_msg = message_text;
  end;
  if not blockiert then raise exception 'FAIL 4a: der Beleg liess sich ohne Statuswechsel umhaengen'; end if;
  if v_msg not like '%organization_id%' then
    raise exception 'FAIL 4b: abgewiesen, aber mit der falschen Begruendung: %', v_msg;
  end if;

  -- Und die Position ebenso.
  blockiert := false;
  begin
    update public.incoming_invoice_lines set organization_id = org_b where id = line;
  exception when others then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4c: die Position liess sich umhaengen'; end if;

  -- ==========================================================================
  -- 5 — Ab `exported` ist alles unveraenderbar
  -- ==========================================================================
  update public.incoming_invoices
     set status = 'exported', exported_at = now()
   where id = inv;

  select status::text into v_status from public.incoming_invoices where id = inv;
  if v_status <> 'exported' then raise exception 'FAIL 5a: der Beleg steht auf %', v_status; end if;

  -- Ein Feld, das mit dem Status nichts zu tun hat — genau der Fall, den ein
  -- Trigger hinter dem Kurzschluss durchliesse.
  blockiert := false;
  begin
    update public.incoming_invoices set buyer_reference = 'nachtraeglich' where id = inv;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5b: exportierter Beleg war noch editierbar'; end if;

  blockiert := false;
  begin
    update public.incoming_invoices set status = 'rejected' where id = inv;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5c: exportierter Beleg liess sich ablehnen'; end if;

  blockiert := false;
  begin
    delete from public.incoming_invoices where id = inv;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5d: exportierter Beleg liess sich loeschen'; end if;

  blockiert := false;
  begin
    update public.incoming_invoice_lines set description = 'umgeschrieben' where id = line;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5e: Position eines exportierten Belegs war editierbar'; end if;

  blockiert := false;
  begin
    delete from public.incoming_invoice_lines where id = line;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5f: Position eines exportierten Belegs liess sich loeschen'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoice_lines
      (incoming_invoice_id, organization_id, position, description)
    values (inv, org_a, 2, 'nachgeschoben');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5g: an einen exportierten Beleg liess sich eine Position haengen'; end if;

  blockiert := false;
  begin
    update public.incoming_invoice_findings set severity = 'info' where id = find;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5h: Befund eines exportierten Belegs war editierbar'; end if;

  blockiert := false;
  begin
    delete from public.incoming_invoice_findings where id = find;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5i: Befund eines exportierten Belegs liess sich loeschen'; end if;

  -- Die Gegenprobe: Am nicht exportierten Beleg ist all das offen. Ohne sie
  -- waere „alles scheitert" auch dann gruen, wenn schlicht nichts ginge.
  insert into public.incoming_invoice_lines
    (incoming_invoice_id, organization_id, position, description)
  values (inv2, org_a, 1, 'Position am abgelehnten Beleg');

  update public.incoming_invoice_lines set description = 'umgeschrieben'
   where incoming_invoice_id = inv2;
  get diagnostics nrows = row_count;
  if nrows <> 1 then raise exception 'FAIL 5j: die Gegenprobe aenderte % Zeilen', nrows; end if;

  delete from public.incoming_invoice_lines where incoming_invoice_id = inv2;
  get diagnostics nrows = row_count;
  if nrows <> 1 then raise exception 'FAIL 5k: die Gegenprobe loeschte % Zeilen', nrows; end if;

  -- ==========================================================================
  -- 6 — Der Duplikatriegel auf der Quelldatei
  -- ==========================================================================
  blockiert := false;
  begin
    insert into public.incoming_invoices (organization_id, source, currency, file_sha256)
    values (org_a, 'zugferd', 'EUR', repeat('a', 64));
  exception when unique_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 6a: dieselbe Datei kam zweimal an'; end if;

  -- Die Grenze ist der Mandant: Dieselbe Rechnung an zwei Mandanten ist zwei
  -- Mal dieselbe Datei und zwei Mal ein eigener Beleg.
  reset role;
  insert into public.incoming_invoices (organization_id, source, currency, file_sha256)
  values (org_b, 'zugferd', 'EUR', repeat('a', 64));

  -- Ein Fingerabdruck, der keiner ist, faellt am CHECK.
  blockiert := false;
  begin
    insert into public.incoming_invoices (organization_id, source, currency, file_sha256)
    values (org_b, 'zugferd', 'EUR', 'kein sha256');
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 6b: ein beliebiger Text ging als file_sha256 durch'; end if;

  -- ==========================================================================
  -- 7 — Der Befund traegt keinen Dokumentinhalt
  -- ==========================================================================
  -- `rules/security.md`: keine PII und keine Betraege dort, wo protokolliert
  -- und exportiert wird. Der CHECK laesst nur einen Bezeichner zu.
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  foreach v_msg in array array[
    'Abweichung 1234,56 EUR',
    'Rechnung von Zulieferer GmbH',
    'MISSING_FIELD',
    ''
  ]
  loop
    blockiert := false;
    begin
      insert into public.incoming_invoice_findings
        (incoming_invoice_id, organization_id, finding_type, severity, code)
      values (inv2, org_a, 'calc_mismatch', 'error', v_msg);
    exception when check_violation then blockiert := true;
    end;
    if not blockiert then
      raise exception 'FAIL 7a: "%" ging als Befund-Code durch', v_msg;
    end if;
  end loop;

  insert into public.incoming_invoice_findings
    (incoming_invoice_id, organization_id, finding_type, severity, code)
  values (inv2, org_a, 'calc_mismatch', 'error', 'line_total_mismatch');

  -- Ein Befund verweist nicht auf sich selbst.
  blockiert := false;
  begin
    insert into public.incoming_invoice_findings
      (incoming_invoice_id, organization_id, finding_type, severity, code,
       related_incoming_invoice_id)
    values (inv2, org_a, 'duplicate', 'error', 'duplicate_number', inv2);
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7b: ein Befund verweist auf seinen eigenen Beleg'; end if;

  -- Der Verweis auf einen anderen Beleg desselben Mandanten dagegen ist genau
  -- der Zweck der Spalte.
  insert into public.incoming_invoice_findings
    (incoming_invoice_id, organization_id, finding_type, severity, code,
     related_incoming_invoice_id)
  values (inv2, org_a, 'duplicate', 'error', 'duplicate_number', inv);

  -- ==========================================================================
  -- 8 — `claim_import_job` ignoriert die Eingangsseite
  -- ==========================================================================
  -- Bis Spec 19 den Dispatch baut, darf der bestehende Worker einen
  -- Eingangs-Job nicht anfassen: Er wuerde ihn mit dem Prompt der
  -- Ausgangsseite an das Modell geben.
  insert into public.import_jobs (id, organization_id, file_type, kind)
  values (j_out, org_a, 'pdf', 'outgoing_draft');

  insert into public.import_jobs (id, organization_id, file_type, kind)
  values (j_in, org_a, 'pdf', 'incoming_invoice');

  -- Der Default haelt die bestehenden Aufrufer auf dem Ausgangspfad — Spec 10
  -- und 11 schreiben `kind` nirgends.
  insert into public.import_jobs (organization_id, file_type)
  values (org_a, 'markdown');
  select count(*) into cnt from public.import_jobs
   where organization_id = org_a and kind = 'outgoing_draft';
  if cnt <> 2 then raise exception 'FAIL 8a: % Jobs stehen auf outgoing_draft statt 2', cnt; end if;

  -- `kind` ist die Identitaet des Jobs, nicht ein Attribut.
  blockiert := false;
  begin
    update public.import_jobs set kind = 'outgoing_draft' where id = j_in;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 8b: kind liess sich umschreiben'; end if;

  reset role;
  set local role service_role;

  select * into v_job from public.claim_import_job(j_in, 'worker-1') as t;
  if v_job.id is not null then raise exception 'FAIL 8c: ein Eingangs-Job wurde geclaimt'; end if;

  select status::text into v_status from public.import_jobs where id = j_in;
  if v_status <> 'uploaded' then raise exception 'FAIL 8d: der Eingangs-Job steht auf %', v_status; end if;

  -- Die Gegenprobe: Der Ausgangspfad aus Spec 10 laeuft unveraendert.
  select * into v_job from public.claim_import_job(j_out, 'worker-1') as t;
  if v_job.id is distinct from j_out then raise exception 'FAIL 8e: der Ausgangs-Job wurde nicht geclaimt'; end if;
  if v_job.status <> 'extracting' then raise exception 'FAIL 8f: Status nach dem Claim ist %', v_job.status; end if;

  reset role;

  raise notice 'OK — alle DB-seitigen Pruefungen aus Spec 17 bestanden';
end $$;

-- `execute_sql` gibt `raise notice` nicht zurueck — ohne diese Zeile waere
-- "keine Fehlermeldung" der einzige Beleg fuer einen bestandenen Lauf.
select '17-incoming-invoices: alle Pruefungen bestanden' as ergebnis;

rollback;
