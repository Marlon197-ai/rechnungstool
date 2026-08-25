-- 13 — Kleinunternehmer-Modus & PDF-Rechnung: Validierungs-Skript (DB-Anteil)
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber den Supabase
-- MCP `execute_sql`. Jede Pruefung wirft bei Fehlschlag; ein Durchlauf ohne
-- Fehler heisst, alle geprueften Kriterien sind erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK — persistiert NICHTS.
--
-- ABGRENZUNG: Das Gate selbst (veraPDF + Pflichtangaben-Check statt KoSIT)
-- startet JVM-Prozesse und laesst sich aus SQL heraus nicht pruefen. Dafuer
-- gibt es `scripts/check-pdf-only.ts` (Erzeugung) und `scripts/e2e-pdf-only.ts`
-- (Weg durch die laufende App). Dieses Skript deckt die DB-seitigen Garantien
-- ab, auf denen beide aufsetzen: die Spalte selbst, ihre Unveraenderbarkeit,
-- ihre Rolle im Fingerabdruck, die Kleinunternehmer-Aufschluesselung, das
-- einzelne Artefakt und die Mandantentrennung.
--
-- Vergleiche bewusst als `is distinct from`: Fehlt eine erwartete Zeile, ist die
-- Variable NULL, und `NULL <> x` waere NULL — die Pruefung liefe stumm durch.

begin;
do $$
declare
  ua uuid := 'd1111111-1111-1111-1111-111111111111';
  ub uuid := 'd2222222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;
  inv uuid; klein uuid; storno uuid; fremd uuid;
  nummer text; cnt int; nrows int; blockiert boolean;
  v_token text; v_print text; v_mode text; v_xml text; v_pdf text; v_spec text;
  v_net numeric; v_tax numeric; v_gross numeric; v_break jsonb;

  -- 19 % — der Bezugsfall, an dem die Kleinunternehmer-Zahlen sich messen.
  brk  jsonb := '[{"taxCategory":"S","taxRate":"19.00","taxableAmount":"100.00","taxAmount":"19.00","exemptionReason":null}]'::jsonb;
  nbrk jsonb := '[{"taxCategory":"S","taxRate":"19.00","taxableAmount":"-100.00","taxAmount":"-19.00","exemptionReason":null}]'::jsonb;

  -- § 19 UStG: Kategorie `E` mit Befreiungsgrund BT-120 (guidelines 019a,
  -- empirisch ueber KoSIT belegt — `scripts/check-kleinunternehmer-kategorie.ts`).
  -- Der Grund ist der Hinweistext aus dem Profil (Spec 04), kein zweiter,
  -- hartkodierter §19-Satz.
  kbrk jsonb := '[{"taxCategory":"E","taxRate":"0.00","taxableAmount":"200.00","taxAmount":"0.00","exemptionReason":"Gemäß § 19 UStG wird keine Umsatzsteuer berechnet."}]'::jsonb;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','pdfa@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','pdfb@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;

  -- Das Gate-Secret wird gelesen, nicht hartkodiert (siehe 07).
  select secret into v_token from private.gate_secrets where name = 'finalize';
  if v_token is null then
    raise exception 'SETUP: Gate-Secret "finalize" ist nicht gesetzt';
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  -- ==========================================================================
  -- 1 — Die Spalte: Default, Wertebereich, Pflicht
  -- ==========================================================================
  -- Der Default traegt den Bestand: Alles, was vor dem 06.08.2026 entstanden
  -- ist, war eine E-Rechnung. Eine Zeile ohne Angabe darf deshalb nie im
  -- PDF-Pfad landen — das waere ein stiller Wegfall des KoSIT-Gates.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_city, buyer_postal_code, buyer_country_code,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, date '2026-08-08', 'Kunden AG', 'Frankfurt', '69876', 'DE',
          100, 19, 119, brk)
  returning id into inv;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (inv, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);

  select output_mode into v_mode from public.invoices where id = inv;
  if v_mode is distinct from 'erechnung' then
    raise exception 'FAIL 1a: Default des Ausgabepfads ist % statt erechnung', coalesce(v_mode, '<NULL>');
  end if;

  blockiert := false;
  begin
    insert into public.invoices (organization_id, status, issue_date, buyer_name,
                                 buyer_country_code, output_mode)
    values (org_a, 'draft', date '2026-08-08', 'Papier AG', 'DE', 'papier');
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 1b: unbekannter Ausgabepfad wurde angenommen'; end if;

  blockiert := false;
  begin
    insert into public.invoices (organization_id, status, issue_date, buyer_name,
                                 buyer_country_code, output_mode)
    values (org_a, 'draft', date '2026-08-08', 'Leer AG', 'DE', null);
  exception when not_null_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 1c: Ausgabepfad durfte NULL sein'; end if;

  -- Im Entwurf ist die Wahl aenderbar — das ist der ganze Sinn der
  -- Formularoption (Spec 13, AK „nur im Entwurf aenderbar").
  update public.invoices set output_mode = 'pdf_only' where id = inv;
  get diagnostics nrows = row_count;
  if nrows is distinct from 1 then
    raise exception 'FAIL 1d: Ausgabepfad liess sich im Entwurf nicht aendern (% Zeilen)', nrows;
  end if;

  -- ==========================================================================
  -- 2 — Der Ausgabepfad steckt im Fingerabdruck (Spec 07, S5)
  -- ==========================================================================
  -- Die entscheidende Zusicherung fuer 13: Das Gate laeuft **vor** dem Commit
  -- und richtet sich nach dem Ausgabepfad — veraPDF+§14 fuer `pdf_only`, KoSIT
  -- fuer `erechnung`. Liesse sich die Spalte zwischen Gate und Commit
  -- umschalten, waere jedes Gate umgehbar: geprueft wuerde der eine Pfad,
  -- festgeschrieben der andere. `private.invoice_fingerprint` arbeitet
  -- subtraktiv und erfasst die Spalte deshalb automatisch — hier wird das
  -- nachgemessen statt geglaubt.
  select public.invoice_fingerprint(inv) into v_print;
  update public.invoices set output_mode = 'erechnung' where id = inv;

  begin
    perform public.finalize_invoice(inv, v_token, v_print);
    raise exception 'FAIL 2a: umgeschalteter Ausgabepfad mit altem Fingerabdruck festgeschrieben';
  exception when serialization_failure then null;
  end;

  reset role;
  select coalesce(max(last_value), 0) into cnt from public.invoice_counters where organization_id = org_a;
  set local role authenticated;
  if cnt is distinct from 0 then
    raise exception 'FAIL 2b: Der abgewiesene Versuch hat eine Nummer verbrannt (Zaehler %)', cnt;
  end if;

  -- ==========================================================================
  -- 3 — PDF-only festschreiben: genau ein Artefakt, eigene Spec-Version
  -- ==========================================================================
  update public.invoices set output_mode = 'pdf_only' where id = inv;

  select public.finalize_invoice(
    inv, v_token, public.invoice_fingerprint(inv),
    '{"legalName":"Lieferant GmbH","vatId":"DE123456789"}'::jsonb,
    'pdf/a-3b:ohne-xml',
    org_a::text || '/' || inv::text || '/zugferd.pdf',
    null,                                   -- kein XML — das ist der Punkt
    100, 19, 119, brk
  ) into nummer;

  if nummer is distinct from 'RE-2026-0001' then
    raise exception 'FAIL 3a: Nummer ist % statt RE-2026-0001', coalesce(nummer, '<NULL>');
  end if;

  select output_mode, artifact_pdf_path, artifact_xml_path, spec_version
    into v_mode, v_pdf, v_xml, v_spec
    from public.invoices where id = inv;

  if v_mode is distinct from 'pdf_only' then
    raise exception 'FAIL 3b: Ausgabepfad nach dem Festschreiben ist %', coalesce(v_mode, '<NULL>');
  end if;
  if v_pdf is null then raise exception 'FAIL 3c: kein PDF-Pfad festgehalten'; end if;
  if v_xml is not null then
    raise exception 'FAIL 3d: PDF-only-Rechnung traegt einen XML-Pfad (%)', v_xml;
  end if;
  if v_spec is distinct from 'pdf/a-3b:ohne-xml' then
    raise exception 'FAIL 3e: spec_version ist % statt der PDF/A-Stufe', coalesce(v_spec, '<NULL>');
  end if;

  -- ==========================================================================
  -- 4 — Unveraenderbarkeit der Spalte, dreiwertig geprueft
  -- ==========================================================================
  -- Zwei Wege, zwei verschiedene Antworten — beide gehoeren zum Nachweis:
  --
  --   ueber RLS (`authenticated`): `invoice_update` traegt `status = 'draft'`
  --     in USING; die Zeile passt auf keine Policy, PostgREST meldet **0
  --     Zeilen und keinen Fehler**. Geprueft wird deshalb die Wirkung.
  --   ueber den Trigger (jede Rolle, auch der Eigentuemer): 42501.
  update public.invoices set output_mode = 'erechnung' where id = inv;
  get diagnostics nrows = row_count;
  if nrows is distinct from 0 then
    raise exception 'FAIL 4a: RLS liess % Zeile(n) am festgeschriebenen Ausgabepfad zu', nrows;
  end if;

  reset role;
  blockiert := false;
  begin
    update public.invoices set output_mode = 'erechnung' where id = inv;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 4b: Der Immutability-Trigger liess den Ausgabepfad aendern';
  end if;

  select output_mode into v_mode from public.invoices where id = inv;
  if v_mode is distinct from 'pdf_only' then
    raise exception 'FAIL 4c: Ausgabepfad steht nach den Versuchen auf %', coalesce(v_mode, '<NULL>');
  end if;
  set local role authenticated;

  -- ==========================================================================
  -- 5 — Kleinunternehmer: eine Gruppe `E`, Steuer 0, brutto = netto
  -- ==========================================================================
  -- Der Beleg traegt **keinen** USt-Betrag, aber einen Befreiungsgrund. Dass
  -- `E` mit BT-120 die Variante ist, die KoSIT passiert (und `Z` mit Grund
  -- nicht), ist in guidelines 019a entschieden und in
  -- `scripts/check-kleinunternehmer-kategorie.ts` reproduzierbar belegt. Hier
  -- steht nur die DB-Seite: Die Aufschluesselung muss zu den Positionen passen.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_city, buyer_postal_code, buyer_country_code,
                               output_mode, total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, date '2026-08-08', 'Privatkunde', 'Kassel', '34117', 'DE',
          'pdf_only', 200, 0, 200, kbrk)
  returning id into klein;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (klein, 1, 'Beratung', 2, 100, 0, 'E', 'C62', 200);

  -- Gegenprobe zuerst: Eine Aufschluesselung mit ausgewiesener Steuer passt
  -- nicht zu 0-%-Positionen und muss abgewiesen werden. Ohne diesen Zweig
  -- bewiese der Happy Path unten nur, dass irgendetwas durchlaeuft.
  blockiert := false;
  begin
    perform public.finalize_invoice(
      klein, v_token, public.invoice_fingerprint(klein),
      '{"legalName":"Kleinunternehmer","taxNumber":"12/345/67890"}'::jsonb,
      'pdf/a-3b:ohne-xml',
      org_a::text || '/' || klein::text || '/zugferd.pdf',
      null,
      200, 19, 219,
      '[{"taxCategory":"E","taxRate":"0.00","taxableAmount":"200.00","taxAmount":"19.00","exemptionReason":"x"}]'::jsonb
    );
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 5a: Kleinunternehmer-Beleg mit ausgewiesener Steuer festgeschrieben';
  end if;

  reset role;
  select coalesce(max(last_value), 0) into cnt from public.invoice_counters where organization_id = org_a;
  set local role authenticated;
  if cnt is distinct from 1 then
    raise exception 'FAIL 5b: Der abgewiesene Kleinunternehmer-Versuch hat den Zaehler auf % gesetzt', cnt;
  end if;

  select public.finalize_invoice(
    klein, v_token, public.invoice_fingerprint(klein),
    '{"legalName":"Kleinunternehmer","taxNumber":"12/345/67890"}'::jsonb,
    'pdf/a-3b:ohne-xml',
    org_a::text || '/' || klein::text || '/zugferd.pdf',
    null,
    200, 0, 200, kbrk
  ) into nummer;

  if nummer is distinct from 'RE-2026-0002' then
    raise exception 'FAIL 5c: Kleinunternehmer-Nummer ist % statt RE-2026-0002', coalesce(nummer, '<NULL>');
  end if;

  select total_net, total_tax, total_gross, tax_breakdown
    into v_net, v_tax, v_gross, v_break
    from public.invoices where id = klein;

  if v_tax is distinct from 0 then raise exception 'FAIL 5d: total_tax ist %', v_tax; end if;
  if v_gross is distinct from v_net then
    raise exception 'FAIL 5e: brutto % ist nicht netto %', v_gross, v_net;
  end if;
  if jsonb_array_length(v_break) is distinct from 1 then
    raise exception 'FAIL 5f: % Steuergruppen statt einer', jsonb_array_length(v_break);
  end if;
  if v_break->0->>'taxCategory' is distinct from 'E' then
    raise exception 'FAIL 5g: Kategoriecode ist % statt E', coalesce(v_break->0->>'taxCategory', '<NULL>');
  end if;
  if (v_break->0->>'taxRate')::numeric is distinct from 0 then
    raise exception 'FAIL 5h: Steuersatz ist %', v_break->0->>'taxRate';
  end if;
  if coalesce(v_break->0->>'exemptionReason', '') = '' then
    raise exception 'FAIL 5i: Die Steuergruppe traegt keinen Befreiungsgrund (BT-120)';
  end if;

  -- ==========================================================================
  -- 6 — Storno erbt den Ausgabepfad und bleibt ohne XML
  -- ==========================================================================
  -- Die Vererbung selbst entsteht in `buildStornoDraft`; die DB haelt fest, was
  -- daraus wurde. Geprueft wird hier, dass der Spiegel-Guard aus 08 den
  -- PDF-Pfad nicht behindert und der Gegenbeleg eine eigene Nummer aus
  -- demselben Kreis bekommt — kein eigener Nummernkreis fuer PDF-Rechnungen.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_city, buyer_postal_code, buyer_country_code,
                               cancels_invoice_id, output_mode,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 384, date '2026-08-08', 'Kunden AG', 'Frankfurt', '69876', 'DE',
          inv, 'pdf_only', -100, -19, -119, nbrk)
  returning id into storno;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (storno, 1, 'Leistung', -1, 100, 19, 'S', 'C62', -100);

  select public.finalize_invoice(
    storno, v_token, public.invoice_fingerprint(storno),
    '{"legalName":"Lieferant GmbH","vatId":"DE123456789"}'::jsonb,
    'pdf/a-3b:ohne-xml',
    org_a::text || '/' || storno::text || '/zugferd.pdf',
    null,
    -100, -19, -119, nbrk
  ) into nummer;

  if nummer is distinct from 'RE-2026-0003' then
    raise exception 'FAIL 6a: Storno-Nummer ist % statt RE-2026-0003', coalesce(nummer, '<NULL>');
  end if;

  perform public.cancel_invoice(inv, storno, v_token);

  select status::text, output_mode into v_spec, v_mode from public.invoices where id = inv;
  if v_spec is distinct from 'cancelled' then
    raise exception 'FAIL 6b: Original steht auf % statt cancelled', coalesce(v_spec, '<NULL>');
  end if;
  if v_mode is distinct from 'pdf_only' then
    raise exception 'FAIL 6c: Der Flip auf cancelled hat den Ausgabepfad auf % gesetzt', coalesce(v_mode, '<NULL>');
  end if;

  select output_mode, artifact_xml_path into v_mode, v_xml from public.invoices where id = storno;
  if v_mode is distinct from 'pdf_only' then
    raise exception 'FAIL 6d: Der Gegenbeleg traegt den Ausgabepfad % statt pdf_only', coalesce(v_mode, '<NULL>');
  end if;
  if v_xml is not null then
    raise exception 'FAIL 6e: Der PDF-only-Storno traegt einen XML-Pfad (%)', v_xml;
  end if;

  -- ==========================================================================
  -- 7 — Umsatz: PDF-only zaehlt wie jede andere Rechnung (guidelines 018)
  -- ==========================================================================
  -- Keine Sonderbehandlung, kein Filter: Gezaehlt wird alles, was nicht
  -- `draft` ist — drei Belege, davon zwei PDF-only. Nach dem Storno oben hebt
  -- sich das 19-%-Paar auf; als Umsatz bleibt der Kleinunternehmer-Beleg.
  select invoice_count, net, tax
    into cnt, v_net, v_tax
    from public.revenue_totals(org_a, date '2026-01-01', date '2026-12-31');

  if cnt is distinct from 3 then
    raise exception 'FAIL 7a: revenue_totals zaehlt % Belege statt 3', cnt;
  end if;
  if v_net is distinct from 200 then
    raise exception 'FAIL 7b: revenue_totals meldet netto % statt 200', v_net;
  end if;
  if v_tax is distinct from 0 then
    raise exception 'FAIL 7c: revenue_totals meldet Steuer % statt 0', v_tax;
  end if;

  -- ==========================================================================
  -- 8 — Mandantentrennung
  -- ==========================================================================
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  set local role authenticated;

  select count(*) into cnt from public.invoices where id in (inv, klein, storno);
  if cnt is distinct from 0 then
    raise exception 'FAIL 8a: Der zweite Mandant sieht % Zeile(n)', cnt;
  end if;

  update public.invoices set output_mode = 'erechnung' where id = klein;
  get diagnostics nrows = row_count;
  if nrows is distinct from 0 then
    raise exception 'FAIL 8b: Der zweite Mandant hat % Zeile(n) geaendert', nrows;
  end if;

  -- Und er kann sich mit einem eigenen Entwurf nicht auf den fremden Beleg
  -- berufen (Befund B1 aus dem 08er Review, hier fuer den PDF-Pfad gegengeprueft).
  blockiert := false;
  begin
    insert into public.invoices (organization_id, status, document_type, issue_date,
                                 buyer_name, buyer_country_code, cancels_invoice_id, output_mode)
    values (org_b, 'draft', 384, date '2026-08-08', 'Fremd AG', 'DE', klein, 'pdf_only')
    returning id into fremd;
  exception when foreign_key_violation then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 8c: Der zweite Mandant durfte auf die fremde PDF-Rechnung zeigen';
  end if;

  reset role;
end $$;

-- `execute_sql` gibt `raise notice` nicht zurueck — ohne diese Zeile waere
-- „keine Fehlermeldung" der einzige Beleg fuer einen bestandenen Lauf.
--
-- GEGENPROBE (08.08.2026, ausserhalb dieses Skripts gefahren): derselbe Ablauf,
-- aber der `pdf_only`-Beleg bekommt in Abschnitt 3 einen XML-Pfad mitgegeben.
-- Pruefung 3d schlaegt dann an — das Skript ist kein Selbstlaeufer.
select '13-pdf-only: alle Pruefungen bestanden' as ergebnis;

rollback;
