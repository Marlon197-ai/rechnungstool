-- 07 — Validierungs-Container & Finalisierung: Validierungs-Skript (DB-Anteil)
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber den Supabase
-- MCP `execute_sql`. Jede Pruefung wirft bei Fehlschlag; ein Durchlauf ohne
-- Fehler heisst, alle geprueften Kriterien sind erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK — persistiert NICHTS.
--
-- ABGRENZUNG: Der Flow selbst (Gate -> Preflight -> Commit -> Archivierung)
-- laesst sich nicht aus SQL heraus pruefen, weil er KoSIT und veraPDF startet.
-- Er wurde ueber die laufende App gegen die echte Route verifiziert (siehe
-- changelog.md 27.07.2026). Dieses Skript deckt die DB-seitigen Garantien ab,
-- auf denen der Flow aufsetzt: atomare Nummernvergabe mit Snapshot,
-- Unveraenderbarkeit, Gap-Sicherheit und die Storage-Isolation.
--
-- Ergaenzt am 04.08.2026 um die Gegenproben zum Review: Gate-Token (S1),
-- Artefaktpfad-Policy (S2) und Fingerabdruck (S5).

begin;
do $$
declare
  ua uuid := '41111111-1111-1111-1111-111111111111';
  ub uuid := '42222222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;
  inv uuid; inv2 uuid; inv3 uuid;
  nummer text; cnt int; nrows int; blockiert boolean;
  v_snapshot jsonb; v_spec text; v_pdf text; v_xml text;
  v_token text; v_print text;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','fa@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','fb@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;

  -- Das Gate-Secret wird gelesen, nicht hartkodiert: Es steht bewusst nicht im
  -- Repository, und ein Test, der es dupliziert, waere beim naechsten Wechsel
  -- rot ohne Befund.
  select secret into v_token from private.gate_secrets where name = 'finalize';
  if v_token is null then
    raise exception 'SETUP: Gate-Secret "finalize" ist nicht gesetzt — ohne es kann nichts festgeschrieben werden';
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  -- `tax_breakdown` gehoert dazu: Seit `spec05_integrity_hardening` rechnet
  -- `private.assert_invoice_totals` beim Festschreiben nicht nur die Summen,
  -- sondern auch die Aufschluesselung gegen die Positionen nach. Ein Entwurf
  -- ohne sie ist kein gueltiger Ausgangszustand mehr — dieses Skript hat das
  -- bis zum 04.08.2026 nicht mitgezogen und waere schon vorher rot gewesen.
  insert into public.invoices (organization_id, status, issue_date, buyer_name,
                               buyer_city, buyer_postal_code, buyer_country_code,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', date '2026-07-27', 'Kunden AG', 'Frankfurt', '69876', 'DE',
          100, 19, 119,
          '[{"taxCategory":"S","taxRate":"19.00","taxableAmount":"100.00","taxAmount":"19.00","exemptionReason":null}]'::jsonb)
  returning id into inv;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (inv, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);

  -- ==========================================================================
  -- 0 — S1: Ohne Gate-Token gibt es keine Nummer
  --
  -- Der Kern des Befunds: `finalize_invoice` ist ueber /rest/v1/rpc fuer jedes
  -- Mitglied erreichbar. Ohne das geteilte Geheimnis muss der Aufruf scheitern,
  -- sonst waere das KoSIT-Gate eine App-Konvention statt einer Garantie.
  -- ==========================================================================
  select public.invoice_fingerprint(inv) into v_print;

  begin
    perform public.finalize_invoice(inv, null, v_print);
    raise exception 'FAIL 0a: Festschreiben ohne Gate-Token war moeglich';
  exception when insufficient_privilege then null;
  end;

  begin
    perform public.finalize_invoice(inv, 'geraten-aber-lang-genug-fuer-den-check-x', v_print);
    raise exception 'FAIL 0b: Festschreiben mit falschem Gate-Token war moeglich';
  exception when insufficient_privilege then null;
  end;

  -- Und der Zaehler wurde dabei nie angefasst.
  reset role;
  select coalesce(max(last_value), 0) into cnt from public.invoice_counters where organization_id = org_a;
  set local role authenticated;
  if cnt <> 0 then raise exception 'FAIL 0c: Zaehler steht nach Bypass-Versuchen bei %', cnt; end if;

  -- ==========================================================================
  -- 0b — S5: Ein veralteter Fingerabdruck verhindert das Festschreiben
  -- ==========================================================================
  begin
    perform public.finalize_invoice(inv, v_token, 'passt-nicht');
    raise exception 'FAIL 0d: Festschreiben mit falschem Fingerabdruck war moeglich';
  exception when serialization_failure then null;
  end;

  -- Eine Aenderung an der Zeile entwertet den vorher genommenen Abdruck.
  update public.invoices set buyer_name = 'Kunden AG & Co.' where id = inv;
  begin
    perform public.finalize_invoice(inv, v_token, v_print);
    raise exception 'FAIL 0e: geaenderte Zeile mit altem Fingerabdruck festgeschrieben';
  exception when serialization_failure then null;
  end;

  -- Auch eine geaenderte Position schlaegt durch — die Summenpruefung allein
  -- wuerde einen Tausch bei gleicher Summe nicht sehen.
  select public.invoice_fingerprint(inv) into v_print;
  update public.invoice_items set description = 'Andere Leistung' where invoice_id = inv;
  begin
    perform public.finalize_invoice(inv, v_token, v_print);
    raise exception 'FAIL 0f: geaenderte Position mit altem Fingerabdruck festgeschrieben';
  exception when serialization_failure then null;
  end;

  reset role;
  select coalesce(max(last_value), 0) into cnt from public.invoice_counters where organization_id = org_a;
  set local role authenticated;
  if cnt <> 0 then raise exception 'FAIL 0g: Zaehler steht nach Fingerabdruck-Fehlversuchen bei %', cnt; end if;

  -- ==========================================================================
  -- 1 — finalize_invoice schreibt Nummer UND Snapshot atomar
  --
  -- Der Grund fuer die Zusammenlegung: enforce_invoice_immutability laesst nur
  -- den Uebergang draft -> finalized zu. Ein nachgelagertes UPDATE auf die
  -- finalisierte Zeile waere dauerhaft unmoeglich (Teil 3 belegt das).
  -- ==========================================================================
  select public.invoice_fingerprint(inv) into v_print;

  select public.finalize_invoice(
    inv,
    v_token,
    v_print,
    '{"legalName":"Lieferant GmbH","vatId":"DE123456789"}'::jsonb,
    'zugferd-2.3:en16931+xrechnung-3.0.2:cii',
    org_a::text || '/' || inv::text || '/zugferd.pdf',
    org_a::text || '/' || inv::text || '/xrechnung.xml'
  ) into nummer;

  if nummer <> 'RE-2026-0001' then raise exception 'FAIL 1a: Nummer ist %', nummer; end if;

  select seller_snapshot, spec_version, artifact_pdf_path, artifact_xml_path
    into v_snapshot, v_spec, v_pdf, v_xml
    from public.invoices where id = inv;

  if v_snapshot->>'legalName' <> 'Lieferant GmbH' then raise exception 'FAIL 1b: Snapshot leer'; end if;
  if v_spec is null then raise exception 'FAIL 1c: spec_version nicht gesetzt'; end if;
  if v_pdf is null or v_xml is null then raise exception 'FAIL 1d: Artefaktpfade fehlen'; end if;

  select count(*) into cnt from public.invoices
   where id = inv and status = 'finalized' and finalized_at is not null;
  if cnt <> 1 then raise exception 'FAIL 1e: Status/Zeitstempel nicht gesetzt'; end if;

  -- ==========================================================================
  -- 2 — Gap-Sicherheit: der Zaehler steht bei genau 1, nicht hoeher
  -- ==========================================================================
  -- Der Zaehler ist fuer `authenticated` komplett gesperrt (Haertung aus
  -- Spec 01) — er laesst sich nur mit erhoehten Rechten lesen. Genau das ist
  -- gewollt: Die App sieht ihn nie, sie ruft nur finalize_invoice.
  reset role;
  select last_value into cnt from public.invoice_counters where organization_id = org_a;
  set local role authenticated;
  if cnt <> 1 then raise exception 'FAIL 2a: Zaehler steht bei % statt 1', cnt; end if;

  -- Ein Aufruf auf eine bereits finalisierte Rechnung darf keine zweite Nummer
  -- ziehen (Idempotenz-Grundlage; die App faengt den Fall vorher ab).
  begin
    perform public.finalize_invoice(inv, v_token, v_print);
    raise exception 'FAIL 2b: zweite Finalisierung war moeglich';
  exception when insufficient_privilege then null;
  end;

  reset role;
  select last_value into cnt from public.invoice_counters where organization_id = org_a;
  set local role authenticated;
  if cnt <> 1 then raise exception 'FAIL 2c: Zaehler nach Fehlversuch bei %', cnt; end if;

  -- Die naechste echte Rechnung bekommt -0002, keine Luecke
  insert into public.invoices (organization_id, status, issue_date, buyer_name, buyer_country_code)
  values (org_a, 'draft', date '2026-07-27', 'Zweiter Kunde', 'DE') returning id into inv2;
  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (inv2, 1, 'Leistung', 1, 0, 0, 'S', 'C62', 0);

  select public.invoice_fingerprint(inv2) into v_print;
  select public.finalize_invoice(inv2, v_token, v_print) into nummer;
  if nummer <> 'RE-2026-0002' then raise exception 'FAIL 2d: Folgenummer ist %', nummer; end if;

  -- ==========================================================================
  -- 3 — Unveraenderbarkeit der finalisierten Zeile
  -- ==========================================================================
  blockiert := false;
  begin
    update public.invoices set buyer_name = 'Manipuliert' where id = inv;
    get diagnostics nrows = row_count;
    blockiert := (nrows = 0);   -- RLS filtert die Zeile heraus: 0 Zeilen, kein Fehler
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3a: finalisierte Rechnung war aenderbar'; end if;

  blockiert := false;
  begin
    delete from public.invoices where id = inv;
    get diagnostics nrows = row_count;
    blockiert := (nrows = 0);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3b: finalisierte Rechnung war loeschbar'; end if;

  blockiert := false;
  begin
    insert into public.invoice_items (invoice_id, position, description, quantity, unit_price, tax_rate, line_net)
    values (inv, 99, 'Nachtrag', 1, 1, 19, 1);
    raise exception 'FAIL 3c: Position liess sich anhaengen';
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 3d: Anhaengen nicht blockiert'; end if;

  -- ==========================================================================
  -- 4 — Storage: mandantengetrennt, Artefakte unveraenderbar, Pfad verengt
  -- ==========================================================================
  -- Seit Review B4 nur mit Reservierung durch den Serverpfad (Gate). Ohne sie
  -- belegt auch der Eigentuemer den Archivpfad nicht.
  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoices', org_a::text || '/' || inv::text || '/zugferd.pdf', ua, '{}'::jsonb);
    raise exception 'FAIL 4k: Archivpfad ohne Reservierung belegt';
  exception when insufficient_privilege then null;
  end;

  perform public.reserve_invoice_artifact_upload(inv, 'zugferd_pdf', repeat('a', 64), v_token);
  insert into storage.objects (bucket_id, name, owner, metadata)
  values ('invoices', org_a::text || '/' || inv::text || '/zugferd.pdf', ua, '{}'::jsonb);

  select count(*) into cnt from storage.objects where bucket_id = 'invoices';
  if cnt <> 1 then raise exception 'FAIL 4a: Eigentuemer sieht % Artefakte', cnt; end if;

  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoices', org_b::text || '/fremd/x.pdf', ua, '{}'::jsonb);
    raise exception 'FAIL 4b: Cross-Org-Upload war moeglich';
  exception when insufficient_privilege then null;
  end;

  -- Ein Pfadsegment, das keine uuid ist, muss still abgelehnt werden statt die
  -- Abfrage mit 22P02 abzubrechen (deshalb private.is_member_path).
  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoices', 'keine-uuid/x.pdf', ua, '{}'::jsonb);
    raise exception 'FAIL 4c: unsinniger Pfad akzeptiert';
  exception
    when insufficient_privilege then null;
    when invalid_text_representation then raise exception 'FAIL 4d: Cast-Fehler statt stiller Ablehnung';
  end;

  -- --- S2: das Vorbelegen eines Archivpfads ---------------------------------
  -- Der eigentliche Angriff war: vor dem Finalisieren ein eigenes PDF an die
  -- spaetere Stelle legen. Solange die Rechnung `draft` ist, darf das nicht
  -- gehen.
  insert into public.invoices (organization_id, status, issue_date, buyer_name, buyer_country_code)
  values (org_a, 'draft', date '2026-07-27', 'Noch ein Entwurf', 'DE') returning id into inv3;

  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoices', org_a::text || '/' || inv3::text || '/zugferd.pdf', ua, '{}'::jsonb);
    raise exception 'FAIL 4h: Archivpfad eines Entwurfs liess sich vorbelegen';
  exception when insufficient_privilege then null;
  end;

  -- Freie Dateinamen und freie Tiefe sind ebenfalls zu: Der Bucket ist ein
  -- Archiv, kein Ablageplatz.
  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoices', org_a::text || '/' || inv::text || '/beliebig.pdf', ua, '{}'::jsonb);
    raise exception 'FAIL 4i: freier Dateiname akzeptiert';
  exception when insufficient_privilege then null;
  end;

  begin
    insert into storage.objects (bucket_id, name, owner, metadata)
    values ('invoices', org_a::text || '/' || inv::text || '/tief/zugferd.pdf', ua, '{}'::jsonb);
    raise exception 'FAIL 4j: zusaetzliche Pfadebene akzeptiert';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  select count(*) into cnt from storage.objects where bucket_id = 'invoices';
  if cnt <> 0 then raise exception 'FAIL 4e: fremder Mandant sieht % Artefakte', cnt; end if;

  -- Keine UPDATE-/DELETE-Policy auf den Artefakten; zusaetzlich blockt Supabase
  -- direkte SQL-Loeschungen per Trigger. Beides zaehlt als blockiert.
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  blockiert := false;
  begin
    delete from storage.objects where bucket_id = 'invoices';
    get diagnostics nrows = row_count;
    blockiert := (nrows = 0);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4f: Artefakt war loeschbar'; end if;

  select count(*) into cnt from storage.objects where bucket_id = 'invoices';
  if cnt <> 1 then raise exception 'FAIL 4g: Artefakt ist weg'; end if;

  -- ==========================================================================
  -- 5 — Das Geheimnis selbst ist fuer die App-Rolle unsichtbar
  -- ==========================================================================
  -- Sonst waere das Gate eine Attrappe: Wer den Wert lesen kann, kann ihn auch
  -- mitschicken.
  begin
    perform 1 from private.gate_secrets;
    raise exception 'FAIL 5a: authenticated kann das Gate-Secret lesen';
  exception when insufficient_privilege then null;
  end;

  reset role;
  raise notice 'OK — alle DB-seitigen Pruefungen aus Spec 07 bestanden';
end $$;
rollback;
