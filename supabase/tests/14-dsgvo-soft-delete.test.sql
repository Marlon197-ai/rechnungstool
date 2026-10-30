-- 14 — DSGVO Soft-Delete: Antrag, Karenz, Vollzug, Aufbewahrung
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber den Supabase
-- MCP `execute_sql`. Jede Pruefung wirft bei Fehlschlag; ein Durchlauf ohne
-- Fehler heisst, alle geprueften Kriterien sind erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK — persistiert NICHTS.
--
-- ABGRENZUNG: Die App-Seite (Sperre in proxy.ts, Modal, Statusseite) haengt an
-- HTTP und Session und steht in `scripts/e2e-loeschung.ts`. Hier steht, was die
-- Datenbank allein zusichert — und das ist die tragende Haelfte: Karenzfrist,
-- Mandantentrennung, Unberuehrbarkeit der Belege, Idempotenz.
--
-- Vergleiche bewusst als `is distinct from`: Fehlt eine erwartete Zeile, ist die
-- Variable NULL, und `NULL <> x` waere NULL — die Pruefung liefe stumm durch.

begin;
do $$
declare
  ua uuid := 'e1111111-1111-1111-1111-111111111111';
  ub uuid := 'e2222222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;
  inv uuid; storno uuid; entwurf1 uuid; entwurf2 uuid;
  job_lose uuid; job_beleg uuid; job_fremd uuid; job_eingang uuid; eingang uuid;
  antrag uuid; antrag2 uuid;
  v_token text; nummer text;
  cnt int; nrows int; blockiert boolean;
  v_ts timestamptz; v_ts2 timestamptz;
  v_text text;
  -- Vor dem Rollenwechsel gelesen: `authenticated` hat kein USAGE auf das
  -- Schema `private` und kann die Funktion nicht einmal benennen. Aus einem
  -- Spalten-Default oder einer Policy heraus laeuft sie trotzdem — dort ist
  -- der Aufruf bereits aufgeloest und nur noch das EXECUTE-Recht zaehlt.
  v_grace interval;
  vorher jsonb; nachher jsonb;
  b_vorher jsonb; b_nachher jsonb;
  ergebnis jsonb; ergebnis2 jsonb;

  brk  jsonb := '[{"taxCategory":"S","taxRate":"19.00","taxableAmount":"100.00","taxAmount":"19.00","exemptionReason":null}]'::jsonb;
  nbrk jsonb := '[{"taxCategory":"S","taxRate":"19.00","taxableAmount":"-100.00","taxAmount":"-19.00","exemptionReason":null}]'::jsonb;
begin
  -- ==========================================================================
  -- 0 — Testbestand: zwei Mandanten, einer davon mit vollem Programm
  -- ==========================================================================
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','loeschen-a@test.local','$2a$10$abcdefghijklmnopqrstuv',now(),now(),'{"provider":"email"}','{"firma":"Muster GmbH"}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','loeschen-b@test.local','$2a$10$abcdefghijklmnopqrstuv',now(),now(),'{"provider":"email"}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;

  update public.profiles
     set legal_name = 'Muster GmbH', address_line1 = 'Musterweg 1',
         postal_code = '10115', city = 'Berlin', vat_id = 'DE123456789',
         tax_number = '12/345/67890', seller_contact_name = 'Anna Muster',
         seller_contact_phone = '+49 30 1234567', seller_contact_email = 'anna@muster.test',
         is_small_business = true, small_business_note = 'Hinweis nach § 19 UStG'
   where organization_id = org_a;

  update public.organizations set name = 'Muster GmbH' where id = org_a;

  select secret into v_token from private.gate_secrets where name = 'finalize';
  if v_token is null then
    raise exception 'SETUP: Gate-Secret "finalize" ist nicht gesetzt';
  end if;

  select private.deletion_grace() into v_grace;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  -- Eine finalisierte Rechnung mit Artefakten.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_city, buyer_postal_code, buyer_country_code,
                               buyer_email, total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, date '2026-08-01', 'Kunden AG', 'Frankfurt', '60311', 'DE',
          'rechnung@kunden.test', 100, 19, 119, brk)
  returning id into inv;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (inv, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);

  select public.finalize_invoice(
    inv, v_token, public.invoice_fingerprint(inv),
    '{"legalName":"Muster GmbH","vatId":"DE123456789"}'::jsonb,
    'urn:cen.eu:en16931:2017',
    org_a::text || '/' || inv::text || '/zugferd.pdf',
    org_a::text || '/' || inv::text || '/xrechnung.xml',
    100, 19, 119, brk
  ) into nummer;

  -- Ein Storno-Beleg dazu.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_city, buyer_postal_code, buyer_country_code,
                               cancels_invoice_id, total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 384, date '2026-08-02', 'Kunden AG', 'Frankfurt', '60311', 'DE',
          inv, -100, -19, -119, nbrk)
  returning id into storno;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (storno, 1, 'Leistung', -1, 100, 19, 'S', 'C62', -100);

  perform public.finalize_invoice(
    storno, v_token, public.invoice_fingerprint(storno),
    '{"legalName":"Muster GmbH","vatId":"DE123456789"}'::jsonb,
    'urn:cen.eu:en16931:2017',
    org_a::text || '/' || storno::text || '/zugferd.pdf',
    org_a::text || '/' || storno::text || '/xrechnung.xml',
    -100, -19, -119, nbrk
  );
  perform public.cancel_invoice(inv, storno, v_token);

  -- Zwei Entwuerfe.
  insert into public.invoices (organization_id, status, issue_date, buyer_name, buyer_country_code)
  values (org_a, 'draft', date '2026-08-10', 'Entwurf Eins', 'DE') returning id into entwurf1;
  insert into public.invoices (organization_id, status, issue_date, buyer_name, buyer_country_code)
  values (org_a, 'draft', date '2026-08-11', 'Entwurf Zwei', 'DE') returning id into entwurf2;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (entwurf1, 1, 'Skizze', 1, 50, 19, 'S', 'C62', 50);

  -- Ein Import-Job ohne Beleg (loeschbar) und einer, der zur finalisierten
  -- Rechnung gehoert (aufbewahrungspflichtig, guidelines 014).
  -- Die id wird vorab gezogen: `private.guard_import_job_source_path` (Spec 10,
  -- Review 29.08.2026) verlangt das Praefix {organization_id}/imports/{job_id}/.
  job_lose := gen_random_uuid();
  job_beleg := gen_random_uuid();

  -- Ohne Rolle angelegt: Ein Job, der schon `extracted`/`confirmed` ist,
  -- entsteht fuer Nutzer seit Review B3 nur ueber Worker und Stufen, nicht per
  -- Insert. Hier ist er Ausgangsbestand, nicht Pruefgegenstand.
  reset role;
  insert into public.import_jobs (id, organization_id, status, file_type, source_path, original_filename)
  values (job_lose, org_a, 'extracted', 'pdf',
          org_a::text || '/imports/' || job_lose::text || '/quelle.pdf', 'kundenrechnung.pdf');

  insert into public.import_jobs (id, organization_id, status, file_type, source_path, original_filename, invoice_id)
  values (job_beleg, org_a, 'confirmed', 'pdf',
          org_a::text || '/imports/' || job_beleg::text || '/quelle.pdf', 'beleg.pdf', inv);

  -- Ein Eingangsbeleg (Spec 17/18): `invoice_id` ist null, die Verbindung
  -- laeuft ueber `incoming_invoice_id`, und die Quelldatei ist das Original.
  insert into public.incoming_invoices (organization_id, source, currency)
  values (org_a, 'xrechnung_ubl', 'EUR')
  returning id into eingang;
  job_eingang := gen_random_uuid();
  -- Die Verknuepfung setzt sonst nur das Einlesen (guard_import_job_invoice_link).
  perform set_config('incoming.linking_job', job_eingang::text, true);
  insert into public.import_jobs
    (id, organization_id, kind, status, file_type, source_path, original_filename, incoming_invoice_id)
  values (job_eingang, org_a, 'incoming_invoice', 'extracted', 'xml',
          org_a::text || '/imports/' || job_eingang::text || '/quelle.xml', 'lieferant.xml', eingang);
  perform set_config('incoming.linking_job', '', true);
  set local role authenticated;

  -- Kontrollgruppe: derselbe Bestand in Kleinformat bei Mandant B.
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  set local role authenticated;

  insert into public.invoices (organization_id, status, issue_date, buyer_name, buyer_country_code)
  values (org_b, 'draft', date '2026-08-10', 'Fremd-Entwurf', 'DE');
  job_fremd := gen_random_uuid();
  insert into public.import_jobs (id, organization_id, status, file_type, source_path)
  values (job_fremd, org_b, 'uploaded', 'pdf',
          org_b::text || '/imports/' || job_fremd::text || '/quelle.pdf');

  select jsonb_agg(to_jsonb(i) order by i.id) into b_vorher
    from public.invoices i where i.organization_id = org_b;

  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  -- ==========================================================================
  -- 1 — Die Karenzfrist gehoert der Datenbank
  -- ==========================================================================
  -- Der Client schickt nur seine user_id. Alles, was ueber den Zeitpunkt der
  -- Ausfuehrung entscheidet, setzt der Trigger.
  insert into public.deletion_requests (user_id) values (ua) returning id into antrag;

  select requested_at, scheduled_for into v_ts, v_ts2
    from public.deletion_requests where id = antrag;

  if v_ts2 is distinct from v_ts + v_grace then
    raise exception 'FAIL 1a: Faelligkeit ist % statt Antrag + Karenzfrist', v_ts2;
  end if;

  -- Der Anzeigewert GRACE_DAYS in src/lib/account/grace.ts ist 30. Laeuft die
  -- Funktion davon weg, verspricht die Oberflaeche eine Frist, die es nicht
  -- gibt — deshalb steht die Zahl hier als Pruefung.
  if v_grace is distinct from interval '30 days' then
    raise exception 'FAIL 1b: Karenzfrist ist % statt 30 Tage', v_grace;
  end if;

  select status::text into v_text from public.deletion_requests where id = antrag;
  if v_text is distinct from 'pending' then
    raise exception 'FAIL 1c: Antrag steht auf % statt pending', coalesce(v_text, '<NULL>');
  end if;

  -- ==========================================================================
  -- 2 — Der Client kann die Frist nicht verkuerzen
  -- ==========================================================================
  -- Zwei Wege, beide muessen zu sein: das Spaltenrecht (nur user_id einfuegbar)
  -- und der Trigger (setzt die Termine selbst).
  blockiert := false;
  begin
    insert into public.deletion_requests (user_id, scheduled_for)
    values (ua, now());
  exception when insufficient_privilege then blockiert := true;
             when unique_violation then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 2a: der Client durfte scheduled_for mitschicken';
  end if;

  blockiert := false;
  begin
    update public.deletion_requests set scheduled_for = now() where id = antrag;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 2b: der Client durfte scheduled_for nachtraeglich setzen';
  end if;

  -- Der Vollzug ist aus einer Sitzung heraus nicht erreichbar.
  blockiert := false;
  begin
    update public.deletion_requests set status = 'executed' where id = antrag;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 2c: eine Nutzersitzung durfte den Vollzug setzen';
  end if;

  -- Und der Antrag ist als Nachweis nicht loeschbar.
  blockiert := false;
  begin
    delete from public.deletion_requests where id = antrag;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 2d: eine Nutzersitzung durfte den Antrag loeschen';
  end if;

  -- ==========================================================================
  -- 3 — Ein zweiter Antrag erzeugt keine zweite offene Zeile
  -- ==========================================================================
  blockiert := false;
  begin
    insert into public.deletion_requests (user_id) values (ua);
  exception when unique_violation then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 3a: ein zweiter Antrag erzeugte eine zweite offene Zeile';
  end if;

  select count(*) into cnt from public.deletion_requests where user_id = ua;
  if cnt is distinct from 1 then
    raise exception 'FAIL 3b: % Antragszeilen statt einer', cnt;
  end if;

  -- ==========================================================================
  -- 4 — Mandantentrennung, mit zweitem Kontext geprueft
  -- ==========================================================================
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  set local role authenticated;

  select count(*) into cnt from public.deletion_requests;
  if cnt is distinct from 0 then
    raise exception 'FAIL 4a: der zweite Nutzer sieht % fremde Antragszeile(n)', cnt;
  end if;

  update public.deletion_requests set status = 'cancelled' where id = antrag;
  get diagnostics nrows = row_count;
  if nrows is distinct from 0 then
    raise exception 'FAIL 4b: der zweite Nutzer hat % fremde Zeile(n) widerrufen', nrows;
  end if;

  blockiert := false;
  begin
    insert into public.deletion_requests (user_id) values (ua);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 4c: der zweite Nutzer durfte einen Antrag fuer ein fremdes Konto stellen';
  end if;

  -- Und die Betriebstabellen sind fuer keinen Client erreichbar (kein Grant,
  -- keine Policy — Muster invoice_counters aus 01). Beide Ausgaenge sind
  -- richtig: 42501 (Recht entzogen) oder null Zeilen (RLS ohne Policy).
  begin
    select count(*) into cnt from public.pending_storage_deletions;
    if cnt is distinct from 0 then
      raise exception 'FAIL 4d: pending_storage_deletions ist fuer Clients lesbar (% Zeilen)', cnt;
    end if;
  exception when insufficient_privilege then null;
  end;

  begin
    select count(*) into cnt from public.admin_access_log;
    if cnt is distinct from 0 then
      raise exception 'FAIL 4e: admin_access_log ist fuer Clients lesbar (% Zeilen)', cnt;
    end if;
  exception when insufficient_privilege then null;
  end;

  -- ==========================================================================
  -- 5 — Widerruf und Neuantrag
  -- ==========================================================================
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  update public.deletion_requests set status = 'cancelled' where id = antrag;
  get diagnostics nrows = row_count;
  if nrows is distinct from 1 then
    raise exception 'FAIL 5a: Widerruf aenderte % Zeilen', nrows;
  end if;

  select status::text, cancelled_at into v_text, v_ts
    from public.deletion_requests where id = antrag;
  if v_text is distinct from 'cancelled' then
    raise exception 'FAIL 5b: Status nach Widerruf ist %', coalesce(v_text, '<NULL>');
  end if;
  if v_ts is null then
    raise exception 'FAIL 5c: der Widerruf hielt seinen Zeitpunkt nicht fest';
  end if;

  -- Nach dem Widerruf ist ein neuer Antrag moeglich — der Teilindex greift nur
  -- auf offene Zeilen.
  insert into public.deletion_requests (user_id) values (ua) returning id into antrag2;

  -- ==========================================================================
  -- 5b — Die Karenz sperrt das Schreiben, nicht das Lesen (Review 05.09.2026, S3)
  -- ==========================================================================
  -- Vorher stand die Sperre allein in `proxy.ts`. Wer mit gueltigem JWT und dem
  -- oeffentlichen Publishable Key direkt an PostgREST ging, legte waehrend der
  -- Karenz weiter Rechnungen an — die Zusage der Spec hing an der Oberflaeche.
  -- Seit `private.account_locked()` haengt sie an der Policy.
  --
  -- INSERT und UPDATE werfen (42501 aus dem WITH CHECK), DELETE trifft 0
  -- Zeilen — eine USING-Bedingung hat keinen Gegenpart, der werfen koennte.
  blockiert := false;
  begin
    insert into public.invoices (organization_id, status, document_type, issue_date,
                                 buyer_name, buyer_city, buyer_postal_code, buyer_country_code,
                                 total_net, total_tax, total_gross, tax_breakdown)
    values (org_a, 'draft', 380, date '2026-08-20', 'Waehrend Karenz AG', 'Berlin', '10115', 'DE',
            50, 9.50, 59.50, brk);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 5d: waehrend der Karenz liess sich eine Rechnung anlegen';
  end if;

  blockiert := false;
  begin
    update public.invoices set buyer_name = 'Waehrend Karenz geaendert' where id = entwurf1;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 5e: waehrend der Karenz liess sich ein Entwurf aendern';
  end if;

  delete from public.invoices where id = entwurf2;
  get diagnostics nrows = row_count;
  if nrows is distinct from 0 then
    raise exception 'FAIL 5f: waehrend der Karenz liess sich ein Entwurf loeschen (% Zeilen)', nrows;
  end if;

  blockiert := false;
  begin
    update public.profiles set city = 'Karenzstadt' where organization_id = org_a;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 5g: waehrend der Karenz liessen sich Stammdaten aendern';
  end if;

  blockiert := false;
  begin
    insert into public.import_jobs (organization_id, file_type, original_filename, status)
    values (org_a, 'markdown', 'waehrend-karenz.md', 'uploaded');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 5h: waehrend der Karenz liess sich ein Import-Job anlegen';
  end if;

  -- Lesen bleibt: Die Statusseite laeuft im (app)-Layout, das den aktiven
  -- Mandanten aufloest. Eine Sperre auf SELECT wuerde genau die eine Seite
  -- unbrauchbar machen, die waehrend der Karenz erreichbar sein soll.
  select count(*) into cnt from public.invoices where organization_id = org_a;
  if cnt < 1 then
    raise exception 'FAIL 5i: waehrend der Karenz ist das Lesen der eigenen Rechnungen gesperrt';
  end if;
  select count(*) into cnt from public.organizations where id = org_a;
  if cnt is distinct from 1 then
    raise exception 'FAIL 5j: waehrend der Karenz ist das Lesen der Organisation gesperrt';
  end if;

  -- ==========================================================================
  -- 6 — Vollzug: Zustand vorher festhalten
  -- ==========================================================================
  reset role;
  perform set_config('request.jwt.claims', '', true);

  select jsonb_agg(to_jsonb(i) order by i.id) into vorher
    from public.invoices i
   where i.organization_id = org_a and i.status <> 'draft';

  update public.deletion_requests
     set scheduled_for = now() - interval '1 day'
   where id = antrag2;

  select private.execute_due_deletions() into ergebnis;

  if (ergebnis ->> 'requests')::int is distinct from 1 then
    raise exception 'FAIL 6a: der Lauf verarbeitete % Antraege statt einem', ergebnis ->> 'requests';
  end if;
  if (ergebnis ->> 'drafts_deleted')::int is distinct from 2 then
    raise exception 'FAIL 6b: der Lauf loeschte % Entwuerfe statt zwei', ergebnis ->> 'drafts_deleted';
  end if;
  if (ergebnis ->> 'import_jobs_deleted')::int is distinct from 1 then
    raise exception 'FAIL 6c: der Lauf loeschte % Import-Jobs statt einem', ergebnis ->> 'import_jobs_deleted';
  end if;

  -- ==========================================================================
  -- 7 — Aufbewahren: die Belege sind unveraendert
  -- ==========================================================================
  select jsonb_agg(to_jsonb(i) order by i.id) into nachher
    from public.invoices i
   where i.organization_id = org_a and i.status <> 'draft';

  if nachher is distinct from vorher then
    raise exception 'FAIL 7a: die aufbewahrten Belege haben sich veraendert';
  end if;

  select count(*) into cnt from public.invoice_items where invoice_id in (inv, storno);
  if cnt is distinct from 2 then
    raise exception 'FAIL 7b: % Positionen der aufbewahrten Belege statt zwei', cnt;
  end if;

  select coalesce(max(last_value), 0) into cnt
    from public.invoice_counters where organization_id = org_a;
  if cnt is distinct from 2 then
    raise exception 'FAIL 7c: der Nummernkreis steht auf % statt 2', cnt;
  end if;

  -- Der Import-Job der finalisierten Rechnung bleibt (guidelines 014).
  if not exists (select 1 from public.import_jobs where id = job_beleg) then
    raise exception 'FAIL 7d: die Quelldatei einer aufbewahrten Rechnung wurde mitgeloescht';
  end if;

  -- Der Eingangsbeleg bleibt samt Job und Original (§ 147 Abs. 1 Nr. 4 AO).
  -- Bis zum 29.10.2026 loeschte der Lauf diesen Job und merkte die Datei vor.
  if not exists (select 1 from public.import_jobs where id = job_eingang and incoming_invoice_id = eingang) then
    raise exception 'FAIL 7e: der Import-Job eines Eingangsbelegs wurde geloescht';
  end if;
  if exists (select 1 from public.pending_storage_deletions
              where object_path = org_a::text || '/imports/' || job_eingang::text || '/quelle.xml') then
    raise exception 'FAIL 7f: das Original eines Eingangsbelegs steht auf der Loeschliste';
  end if;

  -- ==========================================================================
  -- 8 — Hart geloescht
  -- ==========================================================================
  select count(*) into cnt from public.invoices
   where id in (entwurf1, entwurf2);
  if cnt is distinct from 0 then
    raise exception 'FAIL 8a: % Entwurf/Entwuerfe ueberlebten den Lauf', cnt;
  end if;

  select count(*) into cnt from public.invoice_items where invoice_id = entwurf1;
  if cnt is distinct from 0 then
    raise exception 'FAIL 8b: % Position(en) eines geloeschten Entwurfs blieben stehen', cnt;
  end if;

  if exists (select 1 from public.import_jobs where id = job_lose) then
    raise exception 'FAIL 8c: der Import-Job ohne Beleg ueberlebte den Lauf';
  end if;

  -- ==========================================================================
  -- 9 — Storage-Naht: genau die richtigen Pfade, kein Beleg-Pfad
  -- ==========================================================================
  select count(*) into cnt from public.pending_storage_deletions where organization_id = org_a;
  if cnt is distinct from 1 then
    raise exception 'FAIL 9a: % vorgemerkte Pfade statt einem', cnt;
  end if;

  select object_path into v_text from public.pending_storage_deletions where organization_id = org_a;
  if v_text is distinct from org_a::text || '/imports/' || job_lose::text || '/quelle.pdf' then
    raise exception 'FAIL 9b: vorgemerkt ist %', coalesce(v_text, '<NULL>');
  end if;

  if exists (
    select 1 from public.pending_storage_deletions p
     join public.invoices i on i.artifact_pdf_path = p.object_path
                            or i.artifact_xml_path = p.object_path
     where i.status <> 'draft'
  ) then
    raise exception 'FAIL 9c: ein Artefaktpfad einer aufbewahrten Rechnung steht auf der Loeschliste';
  end if;

  -- ==========================================================================
  -- 10 — Anonymisiert: Stammdaten, Mandant, Konto
  -- ==========================================================================
  if exists (select 1 from public.profiles
              where organization_id = org_a
                and (legal_name is not null or address_line1 is not null
                     or postal_code is not null or city is not null
                     or vat_id is not null or tax_number is not null
                     or small_business_note is not null
                     or seller_contact_name is not null
                     or seller_contact_phone is not null
                     or seller_contact_email is not null
                     or is_small_business)) then
    raise exception 'FAIL 10a: in profiles steht noch ein personenbezogener Wert';
  end if;

  select name, deleted_at into v_text, v_ts from public.organizations where id = org_a;
  if v_text is distinct from 'Geloeschte Organisation' then
    raise exception 'FAIL 10b: der Mandantenname ist %', coalesce(v_text, '<NULL>');
  end if;
  if v_ts is null then
    raise exception 'FAIL 10c: organizations.deleted_at ist nicht gesetzt';
  end if;

  select email into v_text from auth.users where id = ua;
  if v_text is distinct from 'geloescht+' || ua::text || '@konto.invalid' then
    raise exception 'FAIL 10d: die E-Mail ist % statt des Platzhalters', coalesce(v_text, '<NULL>');
  end if;

  select banned_until into v_ts from auth.users where id = ua;
  if v_ts is null or v_ts <= now() then
    raise exception 'FAIL 10e: das Konto ist nicht gesperrt (banned_until %)', coalesce(v_ts::text, '<NULL>');
  end if;

  select encrypted_password into v_text from auth.users where id = ua;
  if v_text like '$2%' then
    raise exception 'FAIL 10f: das Passwort ist noch ein gueltiger Hash';
  end if;

  select raw_user_meta_data::text into v_text from auth.users where id = ua;
  if v_text is distinct from '{}' then
    raise exception 'FAIL 10g: die Nutzer-Metadaten sind noch gefuellt (%)', v_text;
  end if;

  -- Die Zeile selbst bleibt — sonst greift keine RLS mehr (guidelines 015).
  if not exists (select 1 from auth.users where id = ua) then
    raise exception 'FAIL 10h: die auth.users-Zeile wurde geloescht';
  end if;
  if not exists (select 1 from public.memberships where user_id = ua and organization_id = org_a) then
    raise exception 'FAIL 10i: die Mitgliedschaft wurde geloescht';
  end if;

  -- ==========================================================================
  -- 11 — Der Antrag ist als vollzogen festgehalten
  -- ==========================================================================
  select status::text, executed_at into v_text, v_ts
    from public.deletion_requests where id = antrag2;
  if v_text is distinct from 'executed' then
    raise exception 'FAIL 11a: der Antrag steht auf % statt executed', coalesce(v_text, '<NULL>');
  end if;
  if v_ts is null then
    raise exception 'FAIL 11b: der Vollzug hielt seinen Zeitpunkt nicht fest';
  end if;

  -- ==========================================================================
  -- 12 — Idempotenz: der zweite Lauf aendert nichts
  -- ==========================================================================
  select private.execute_due_deletions() into ergebnis2;

  if (ergebnis2 ->> 'requests')::int is distinct from 0 then
    raise exception 'FAIL 12a: der zweite Lauf fand % Antraege', ergebnis2 ->> 'requests';
  end if;

  select jsonb_agg(to_jsonb(i) order by i.id) into nachher
    from public.invoices i
   where i.organization_id = org_a and i.status <> 'draft';
  if nachher is distinct from vorher then
    raise exception 'FAIL 12b: der zweite Lauf veraenderte die aufbewahrten Belege';
  end if;

  select count(*) into cnt from public.pending_storage_deletions where organization_id = org_a;
  if cnt is distinct from 1 then
    raise exception 'FAIL 12c: der zweite Lauf merkte Pfade erneut vor (% statt 1)', cnt;
  end if;

  -- ==========================================================================
  -- 13 — Isolation: der Kontrollmandant ist unberuehrt
  -- ==========================================================================
  select jsonb_agg(to_jsonb(i) order by i.id) into b_nachher
    from public.invoices i where i.organization_id = org_b;

  if b_nachher is distinct from b_vorher then
    raise exception 'FAIL 13a: der Kontrollmandant hat sich veraendert';
  end if;

  select count(*) into cnt from public.import_jobs where organization_id = org_b;
  if cnt is distinct from 1 then
    raise exception 'FAIL 13b: der Kontrollmandant hat % Import-Jobs statt einem', cnt;
  end if;

  select count(*) into cnt from public.pending_storage_deletions where organization_id = org_b;
  if cnt is distinct from 0 then
    raise exception 'FAIL 13c: fuer den Kontrollmandanten wurden % Pfade vorgemerkt', cnt;
  end if;

  select name, deleted_at into v_text, v_ts from public.organizations where id = org_b;
  if v_ts is not null then
    raise exception 'FAIL 13d: der Kontrollmandant wurde soft-deleted';
  end if;

  select email into v_text from auth.users where id = ub;
  if v_text is distinct from 'loeschen-b@test.local' then
    raise exception 'FAIL 13e: das Konto des Kontrollmandanten wurde angefasst (%)', coalesce(v_text, '<NULL>');
  end if;

  -- ==========================================================================
  -- 14 — Admin-Protokoll: append-only
  -- ==========================================================================
  insert into public.admin_access_log (actor, organization_id, purpose, script)
  values ('Testlauf', org_a, 'Nachweis Append-only', 'supabase/tests/14-dsgvo-soft-delete.test.sql');

  blockiert := false;
  begin
    update public.admin_access_log set purpose = 'geaendert' where actor = 'Testlauf';
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 14a: das Zugriffsprotokoll liess sich aendern';
  end if;

  blockiert := false;
  begin
    delete from public.admin_access_log where actor = 'Testlauf';
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 14b: das Zugriffsprotokoll liess sich loeschen';
  end if;

  blockiert := false;
  begin
    truncate public.admin_access_log;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 14c: das Zugriffsprotokoll liess sich per truncate leeren';
  end if;
end $$;

-- `execute_sql` gibt `raise notice` nicht zurueck — ohne diese Zeile waere
-- "keine Fehlermeldung" der einzige Beleg fuer einen bestandenen Lauf.
select '14-dsgvo-soft-delete: alle Pruefungen bestanden' as ergebnis;

rollback;
