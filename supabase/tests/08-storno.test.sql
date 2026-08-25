-- 08 — Storno: Validierungs-Skript (DB-Anteil)
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber den Supabase
-- MCP `execute_sql`. Jede Pruefung wirft bei Fehlschlag; ein Durchlauf ohne
-- Fehler heisst, alle geprueften Kriterien sind erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK — persistiert NICHTS.
--
-- ABGRENZUNG: Der Storno-Ablauf selbst (Guards -> Preflight -> Nummer ->
-- Artefakte -> Archiv -> Flip) startet KoSIT und veraPDF und laesst sich aus SQL
-- heraus nicht pruefen. Er wurde ueber die laufende App gegen die echte Route
-- verifiziert (siehe changelog.md). Dieses Skript deckt die DB-seitigen
-- Garantien ab, auf denen der Ablauf aufsetzt: der eng geschnittene Uebergang
-- finalized -> cancelled, die Guards in cancel_invoice, die Unveraenderbarkeit
-- beider Belege, die Eindeutigkeit der Storno-Beziehung und die Mandantentrennung.
--
-- STAND 06.08.2026 (Review Spec 08): Das Skript war seit `spec05_integrity_hardening`
-- (03.08.2026) rot und scheiterte schon im Setup — seine Fixtures trugen kein
-- `tax_breakdown` und teils keine Positionen, beides verlangt
-- `private.assert_invoice_totals` seither. Damit waren saemtliche Zusicherungen
-- unten drei Tage lang unbelegt. Fixtures nachgezogen, Abschnitt 8 (B1) neu.

begin;
do $$
declare
  v_token text;   -- Gate-Secret (Review 04.08.2026, S1) — wird gelesen, nie hartkodiert
  ua uuid := '81111111-1111-1111-1111-111111111111';
  ub uuid := '82222222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;
  orig uuid; storno uuid; zweit uuid; fremd uuid; entwurf uuid; fremd_storno uuid;
  doppel uuid; zweit2 uuid;                                -- Abschnitt 4b
  neu uuid; falsch uuid; umgeschichtet uuid; echt9 uuid;   -- Abschnitt 9 (R1)
  nummer text; cnt int; nrows int; blockiert boolean;
  v_vorher jsonb; v_nachher jsonb; v_cancelled_at timestamptz; v_by uuid;
  -- Die Steueraufschluesselung gehoert seit `spec05_integrity_hardening`
  -- (03.08.2026) zur Zeile: `private.assert_invoice_totals` rechnet sie beim
  -- Festschreiben unabhaengig nach und weist ab, wenn sie nicht zu den
  -- Positionen passt. Fixtures ohne sie kommen nicht mehr bis zur eigentlichen
  -- Pruefung — genau daran ist dieses Skript vom 03.08. bis zum 06.08.2026
  -- schon im Setup gescheitert.
  brk  jsonb := '[{"taxCategory":"S","taxRate":"19","taxableAmount":"100.00","taxAmount":"19.00","exemptionReason":null}]'::jsonb;
  nbrk jsonb := '[{"taxCategory":"S","taxRate":"19","taxableAmount":"-100.00","taxAmount":"-19.00","exemptionReason":null}]'::jsonb;
  -- Abschnitt 9: dieselben Summen wie `nbrk`, aber auf eine andere Steuergruppe
  -- umgeschichtet. `assert_invoice_totals` prueft nur die Summe der
  -- Aufschluesselung und laesst das durch — der Spiegel gilt je Gruppe.
  xbrk jsonb := '[{"taxCategory":"Z","taxRate":"0","taxableAmount":"-100.00","taxAmount":"-19.00","exemptionReason":null}]'::jsonb;
  -- Frei erfundene, positive Betraege: der untergeschobene "Gegenbeleg".
  fbrk jsonb := '[{"taxCategory":"S","taxRate":"19","taxableAmount":"5000.00","taxAmount":"950.00","exemptionReason":null}]'::jsonb;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','sa@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','sb@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  select secret into v_token from private.gate_secrets where name = 'finalize';
  if v_token is null then raise exception 'SETUP: Gate-Secret "finalize" ist nicht gesetzt'; end if;

  set local role authenticated;

  -- Originalrechnung: 380, eine Position, festgeschrieben.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_city, buyer_postal_code, buyer_country_code,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, date '2026-07-28', 'Kunden AG', 'Frankfurt', '69876', 'DE', 100, 19, 119, brk)
  returning id into orig;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (orig, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);

  select public.finalize_invoice(
    orig, v_token, public.invoice_fingerprint(orig),
    '{"legalName":"Lieferant GmbH","vatId":"DE123456789"}'::jsonb,
    'zugferd-2.3:en16931+xrechnung-3.0.2:cii',
    org_a::text || '/' || orig::text || '/zugferd.pdf',
    org_a::text || '/' || orig::text || '/xrechnung.xml'
  ) into nummer;
  if nummer <> 'RE-2026-0001' then raise exception 'FAIL 0a: Originalnummer ist %', nummer; end if;

  -- ==========================================================================
  -- 1 — Guards greifen VOR jeder Zeilenaenderung
  -- ==========================================================================
  -- Ein Entwurf wird nicht storniert.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code)
  values (org_a, 'draft', 380, date '2026-07-28', 'Entwurf AG', 'DE')
  returning id into entwurf;

  begin
    perform public.cancel_invoice(entwurf, orig, v_token);
    raise exception 'FAIL 1a: Entwurf liess sich stornieren';
  exception when insufficient_privilege then null;
  end;

  -- Der Gegenbeleg muss existieren, festgeschrieben sein, 384 tragen und auf
  -- genau diese Rechnung zeigen. Hier zeigt er auf nichts.
  begin
    perform public.cancel_invoice(orig, entwurf, v_token);
    raise exception 'FAIL 1b: beliebiger Beleg wurde als Storno akzeptiert';
  exception when insufficient_privilege then null;
  end;

  -- Fremder Mandant: weder lesen noch stornieren.
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);

  select count(*) into cnt from public.invoices where id = orig;
  if cnt <> 0 then raise exception 'FAIL 1c: fremder Mandant sieht die Rechnung'; end if;

  begin
    perform public.cancel_invoice(orig, orig, v_token);
    raise exception 'FAIL 1d: fremder Mandant konnte stornieren';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);

  -- ==========================================================================
  -- 2 — Die Storno-Beziehung ist im Schema festgehalten
  -- ==========================================================================
  -- cancels_invoice_id gibt es nur an einem 384er Beleg.
  blockiert := false;
  begin
    insert into public.invoices (organization_id, status, document_type, issue_date,
                                 buyer_name, buyer_country_code, cancels_invoice_id)
    values (org_a, 'draft', 380, date '2026-07-28', 'Falsche Belegart', 'DE', orig);
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 2a: 380 durfte cancels_invoice_id tragen'; end if;

  -- ==========================================================================
  -- 3 — Happy Path: der Flip aendert genau drei Felder
  -- ==========================================================================
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_city, buyer_postal_code, buyer_country_code,
                               cancels_invoice_id, total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 384, date '2026-07-28', 'Kunden AG', 'Frankfurt', '69876', 'DE',
          orig, -100, -19, -119, nbrk)
  returning id into storno;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (storno, 1, 'Leistung', -1, 100, 19, 'S', 'C62', -100);

  select public.finalize_invoice(
    storno, v_token, public.invoice_fingerprint(storno),
    '{"legalName":"Lieferant GmbH","vatId":"DE123456789"}'::jsonb,
    'zugferd-2.3:en16931+xrechnung-3.0.2:cii',
    org_a::text || '/' || storno::text || '/zugferd.pdf',
    org_a::text || '/' || storno::text || '/xrechnung.xml'
  ) into nummer;
  -- Eigene Nummer aus demselben Kreis, gapless (guidelines 007/010).
  if nummer <> 'RE-2026-0002' then raise exception 'FAIL 3a: Stornonummer ist %', nummer; end if;

  select to_jsonb(i) into v_vorher from public.invoices i where i.id = orig;

  perform public.cancel_invoice(orig, storno, v_token);

  select to_jsonb(i), i.cancelled_at, i.cancelled_by_invoice_id
    into v_nachher, v_cancelled_at, v_by
    from public.invoices i where i.id = orig;

  if v_nachher->>'status' <> 'cancelled' then raise exception 'FAIL 3b: Status ist %', v_nachher->>'status'; end if;
  if v_cancelled_at is null then raise exception 'FAIL 3c: cancelled_at nicht gesetzt'; end if;
  if v_by is distinct from storno then raise exception 'FAIL 3d: cancelled_by_invoice_id zeigt falsch'; end if;

  -- Der eigentliche Nachweis: ausser den drei Storno-Feldern hat sich nichts
  -- bewegt. Kein Betrag, kein Snapshot, kein Artefaktpfad, keine Nummer.
  if (v_nachher - 'status' - 'cancelled_at' - 'cancelled_by_invoice_id')
     is distinct from
     (v_vorher  - 'status' - 'cancelled_at' - 'cancelled_by_invoice_id') then
    raise exception 'FAIL 3e: beim Storno hat sich ein weiteres Feld geaendert';
  end if;

  -- ==========================================================================
  -- 4 — Idempotenz
  -- ==========================================================================
  -- Derselbe Storno ein zweites Mal ist ein No-op, kein Fehler.
  perform public.cancel_invoice(orig, storno, v_token);

  select count(*) into cnt from public.invoices where cancels_invoice_id = orig;
  if cnt <> 1 then raise exception 'FAIL 4a: % Storno-Zeilen zum Original', cnt; end if;

  -- Ein *anderer* Beleg auf derselben Rechnung dagegen nicht — und zwar am
  -- Unique-Index, nicht an irgendeiner anderen Regel.
  --
  -- Deshalb laeuft dieser Nachweis an einer **eigenen, noch nicht stornierten**
  -- Rechnung: Seit `spec08_storno_mirror_guard` (07.08.2026, R1) verlangt
  -- `assert_storno_mirror`, dass das Original auf `finalized` steht. An `orig`
  -- — inzwischen `cancelled` — haette der zweite Storno also schon dort
  -- abgebrochen, und `invoices_cancels_invoice_uq` waere unbelegt geblieben,
  -- ohne dass der Test etwas gemerkt haette.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, date '2026-07-28', 'Doppel AG', 'DE', 100, 19, 119, brk)
  returning id into doppel;
  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (doppel, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);
  perform public.finalize_invoice(doppel, v_token, public.invoice_fingerprint(doppel));

  -- Erster Gegenbeleg: regulaer, wird festgeschrieben. Der Flip bleibt bewusst
  -- aus — `doppel` soll `finalized` bleiben, damit der zweite Versuch wirklich
  -- nur noch am Index scheitern kann.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, cancels_invoice_id,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 384, date '2026-07-28', 'Erster Storno', 'DE', doppel,
          -100, -19, -119, nbrk)
  returning id into zweit;
  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (zweit, 1, 'Leistung', -1, 100, 19, 'S', 'C62', -100);
  perform public.finalize_invoice(zweit, v_token, public.invoice_fingerprint(zweit));

  -- Zweiter Gegenbeleg auf dieselbe Rechnung: fachlich einwandfrei, in sich
  -- stimmig und ein exakter Spiegel — er kommt an `assert_invoice_totals` und
  -- `assert_storno_mirror` vorbei. Genau deshalb belegt sein Scheitern den
  -- Index und nichts anderes.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, cancels_invoice_id,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 384, date '2026-07-28', 'Zweiter Storno', 'DE', doppel,
          -100, -19, -119, nbrk)
  returning id into zweit2;
  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (zweit2, 1, 'Leistung', -1, 100, 19, 'S', 'C62', -100);

  blockiert := false;
  begin
    perform public.finalize_invoice(zweit2, v_token, public.invoice_fingerprint(zweit2));
  exception when unique_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4b: zweiter Storno liess sich festschreiben'; end if;

  -- ==========================================================================
  -- 5 — Ein Storno-Beleg wird nicht seinerseits storniert
  -- ==========================================================================
  begin
    perform public.cancel_invoice(storno, storno, v_token);
    raise exception 'FAIL 5a: Storno auf einen Storno war moeglich';
  exception when insufficient_privilege then null;
  end;

  -- ==========================================================================
  -- 6 — Beide Belege sind unveraenderbar
  -- ==========================================================================
  blockiert := false;
  begin
    update public.invoices set buyer_name = 'Manipuliert' where id in (orig, storno);
    get diagnostics nrows = row_count;
    blockiert := (nrows = 0);   -- RLS filtert die Zeilen heraus: 0 Zeilen, kein Fehler
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 6a: ein festgeschriebener Beleg war aenderbar'; end if;

  blockiert := false;
  begin
    delete from public.invoices where id in (orig, storno);
    get diagnostics nrows = row_count;
    blockiert := (nrows = 0);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 6b: ein festgeschriebener Beleg war loeschbar'; end if;

  -- ==========================================================================
  -- 7 — Trigger-Gegenprobe ohne RLS
  -- ==========================================================================
  -- Die RLS filtert oben still heraus (0 Zeilen, keine Exception). Der Trigger
  -- ist die zweite, unabhaengige Linie: Ohne Policy dazwischen muss ein Update,
  -- das mehr als die drei Storno-Felder anfasst, mit 42501 abbrechen.
  -- Eine zweite finalisierte Rechnung, damit die Gegenprobe an einer Zeile
  -- laeuft, die noch nicht storniert ist.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, date '2026-07-28', 'Gegenprobe AG', 'DE', 100, 19, 119, brk)
  returning id into fremd;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (fremd, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);

  perform public.finalize_invoice(fremd, v_token, public.invoice_fingerprint(fremd));
  reset role;

  blockiert := false;
  begin
    update public.invoices
       set status = 'cancelled', cancelled_at = now(), buyer_name = 'Manipuliert'
     where id = fremd;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7a: Trigger liess ein Fremdfeld beim Storno durch'; end if;

  -- Und der erlaubte Uebergang geht auch ohne Policy nur mit den drei Feldern.
  update public.invoices
     set status = 'cancelled', cancelled_at = now(), cancelled_by_invoice_id = storno
   where id = fremd;
  get diagnostics nrows = row_count;
  if nrows <> 1 then raise exception 'FAIL 7b: erlaubter Uebergang wurde blockiert'; end if;

  -- Rueckweg gibt es nicht: cancelled ist ein Endzustand.
  blockiert := false;
  begin
    update public.invoices set status = 'finalized' where id = fremd;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7c: cancelled liess sich zuruecknehmen'; end if;

  -- ==========================================================================
  -- 8 — Die Storno-Beziehung endet am Mandanten (Review 06.08.2026, B1)
  -- ==========================================================================
  -- `invoices_cancels_invoice_uq` ist global. Solange `cancels_invoice_id` auf
  -- eine beliebige Rechnung zeigen durfte, konnte ein fremder Mandant den
  -- Indexplatz einer Rechnung belegen, die er nicht einmal lesen kann — und sie
  -- damit dauerhaft unstornierbar machen, weil beide Zeilen danach
  -- unveraenderbar sind. Seit `spec08_cancels_ref_same_tenant` tragen alle drei
  -- Selbstreferenzen den Mandanten im Fremdschluessel.
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  set local role authenticated;

  -- Ausgangslage: B kann die Rechnung von A nicht einmal sehen.
  select count(*) into cnt from public.invoices where id = orig;
  if cnt <> 0 then raise exception 'FAIL 8a: fremder Mandant sieht die Rechnung'; end if;

  blockiert := false;
  begin
    insert into public.invoices (organization_id, status, document_type, issue_date,
                                 buyer_name, buyer_country_code, cancels_invoice_id,
                                 total_net, total_tax, total_gross, tax_breakdown)
    values (org_b, 'draft', 384, date '2026-07-28', 'Fremdbeleg', 'DE', orig,
            -100, -19, -119, nbrk)
    returning id into fremd_storno;
  exception when foreign_key_violation then blockiert := true;
  end;
  if not blockiert then
    raise exception 'FAIL 8b: fremder Mandant durfte auf die Storno-Beziehung einer fremden Rechnung zeigen';
  end if;

  -- Dieselbe Grenze fuer die beiden anderen Selbstreferenzen. `replaces_invoice_id`
  -- ist noch ungenutzt (Out of Scope) — die Regel gilt trotzdem ab jetzt, statt
  -- erst mit ihrer ersten Verwendung.
  blockiert := false;
  begin
    insert into public.invoices (organization_id, status, document_type, issue_date,
                                 buyer_name, buyer_country_code, cancelled_by_invoice_id)
    values (org_b, 'draft', 380, date '2026-07-28', 'Fremdbeleg', 'DE', orig);
  exception when foreign_key_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 8c: cancelled_by_invoice_id zeigte ueber den Mandanten hinaus'; end if;

  blockiert := false;
  begin
    insert into public.invoices (organization_id, status, document_type, issue_date,
                                 buyer_name, buyer_country_code, replaces_invoice_id)
    values (org_b, 'draft', 380, date '2026-07-28', 'Fremdbeleg', 'DE', orig);
  exception when foreign_key_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 8d: replaces_invoice_id zeigte ueber den Mandanten hinaus'; end if;

  -- Gegenprobe: Innerhalb des eigenen Mandanten bleibt die Referenz erlaubt.
  -- Ohne sie wuerde 8b auch dann bestehen, wenn der Fremdschluessel *jede*
  -- Referenz verboten haette.
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, cancels_invoice_id,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 384, date '2026-07-28', 'Eigener Bezug', 'DE', fremd,
          -100, -19, -119, nbrk);

  -- ==========================================================================
  -- 9 — Ein Gegenbeleg ist nur einer, wenn er spiegelt (Review 07.08.2026, R1)
  -- ==========================================================================
  -- `cancel_invoice` pruefte Zugehoerigkeit (gleicher Mandant, finalized, 384,
  -- zeigt auf diese Rechnung) und verwechselte sie mit Spiegelbild. Alle vier
  -- Eigenschaften kann ein angemeldeter Nutzer selbst herstellen: `invoice_insert`
  -- laesst jede Entwurfszeile zu, und festgeschrieben wird sie ueber die
  -- regulaere Route, die das Gate-Token liefert. Ergebnis war ein "Storno" mit
  -- beliebigen Betraegen — und ein Original, das unveraenderbar auf `cancelled`
  -- ging, ohne dass je ein Spiegelbeleg entstand.

  -- Eine frische, festgeschriebene Rechnung als Ziel.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_city, buyer_postal_code, buyer_country_code,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, date '2026-07-28', 'Ziel AG', 'Frankfurt', '69876', 'DE', 100, 19, 119, brk)
  returning id into neu;
  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (neu, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);
  perform public.finalize_invoice(neu, v_token, public.invoice_fingerprint(neu));

  -- 9a — Ein 384er ohne die Rechnung, die er aufhebt, ist schon als Entwurf
  -- unzulaessig. Genau als solcher entstand der untergeschobene Beleg.
  blockiert := false;
  begin
    insert into public.invoices (organization_id, status, document_type, issue_date,
                                 buyer_name, buyer_country_code,
                                 total_net, total_tax, total_gross, tax_breakdown)
    values (org_a, 'draft', 384, date '2026-07-28', 'Ohne Bezug', 'DE', 5000, 950, 5950, fbrk);
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 9a: 384 ohne cancels_invoice_id war zulaessig'; end if;

  -- 9b — Der untergeschobene Gegenbeleg: richtiger Bezug, richtige Belegart,
  -- eigener Mandant — aber positive Betraege. Er bekommt keine Nummer.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, cancels_invoice_id,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 384, date '2026-07-28', 'Kein Spiegel', 'DE', neu, 5000, 950, 5950, fbrk)
  returning id into falsch;
  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (falsch, 1, 'Kein Spiegel', 1, 5000, 19, 'S', 'C62', 5000);

  blockiert := false;
  begin
    perform public.finalize_invoice(falsch, v_token, public.invoice_fingerprint(falsch));
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 9b: ein Beleg mit fremden Betraegen wurde als Storno festgeschrieben'; end if;

  -- 9c — Summen stimmen, die Aufschluesselung ist umgeschichtet.
  -- `assert_invoice_totals` laesst das durch (es prueft nur die Summe der
  -- Gruppen); der Spiegel gilt je Gruppe und weist es ab.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, cancels_invoice_id,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 384, date '2026-07-28', 'Umgeschichtet', 'DE', neu, -100, -19, -119, xbrk)
  returning id into umgeschichtet;
  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (umgeschichtet, 1, 'Leistung', -1, 100, 19, 'S', 'C62', -100);

  blockiert := false;
  begin
    perform public.finalize_invoice(umgeschichtet, v_token, public.invoice_fingerprint(umgeschichtet));
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 9c: eine umgeschichtete Steueraufschluesselung galt als Spiegel'; end if;

  -- 9d — Der Massstab selbst, auf den sich `cancel_invoice` stuetzt. Er wird
  -- direkt geprueft, weil der Zustand, gegen den er dort schuetzt, seit 9b/9c
  -- gar nicht mehr entstehen kann — nur Bestand koennte ihn noch tragen.
  reset role;
  blockiert := false;
  begin
    perform private.assert_storno_mirror(neu, 5000, 950, 5950, fbrk);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 9d: assert_storno_mirror nahm fremde Betraege an'; end if;

  -- Gegenprobe: Der echte Spiegel besteht denselben Massstab. Ohne sie wuerde
  -- 9d auch dann bestehen, wenn die Funktion *jeden* Beleg abwiese.
  perform private.assert_storno_mirror(neu, -100, -19, -119, nbrk);
  set local role authenticated;

  -- 9e — Und der regulaere Storno laeuft unveraendert durch. Die Nummer zeigt
  -- zugleich, dass 9b und 9c keine verbrannt haben.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_city, buyer_postal_code, buyer_country_code,
                               cancels_invoice_id, total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 384, date '2026-07-28', 'Ziel AG', 'Frankfurt', '69876', 'DE',
          neu, -100, -19, -119, nbrk)
  returning id into echt9;
  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (echt9, 1, 'Leistung', -1, 100, 19, 'S', 'C62', -100);

  -- Vergeben wurden bis hierher 0001 orig, 0002 storno, 0003 doppel,
  -- 0004 erster Storno, 0005 Gegenprobe, 0006 Ziel. Steht hier 0007, hat kein
  -- abgewiesener Versuch eine Nummer verbrannt — weder 4b noch 9b noch 9c.
  select public.finalize_invoice(echt9, v_token, public.invoice_fingerprint(echt9)) into nummer;
  if nummer <> 'RE-2026-0007' then
    raise exception 'FAIL 9e: Stornonummer ist % — ein abgewiesener Versuch hat eine Nummer verbrannt', nummer;
  end if;

  perform public.cancel_invoice(neu, echt9, v_token);
  select status::text into nummer from public.invoices where id = neu;
  if nummer <> 'cancelled' then raise exception 'FAIL 9f: Original steht auf %', nummer; end if;

  reset role;

  raise notice 'OK — alle DB-seitigen Pruefungen aus Spec 08 bestanden';
end $$;
rollback;
