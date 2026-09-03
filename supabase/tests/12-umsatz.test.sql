-- 12 — Dashboard & Umsatz-Ansicht: Validierungs-Skript (DB-Anteil)
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber den Supabase
-- MCP `execute_sql`. Jede Pruefung wirft bei Fehlschlag; ein Durchlauf ohne
-- Fehler heisst, alle geprueften Kriterien sind erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK — persistiert NICHTS.
--
-- ABGRENZUNG: Bucket-Ableitung, Vorzeitraum und Delta sind App-Code und stehen
-- in `scripts/check-revenue.ts`; die Oberflaeche prueft `scripts/e2e-umsatz.ts`.
-- Hier geht es um das, was nur die Datenbank zusichern kann: die Grundmenge
-- (018), die lueckenlose Zeitachse, die periodengerechte Storno-Verrechnung und
-- die Mandantentrennung unter `security invoker`.
--
-- ALLE Vergleiche stehen als `is distinct from`, nicht als `<>`. Der Grund ist
-- die dreiwertige Logik: Fehlt die erwartete Periode, ist die Variable NULL,
-- und `NULL <> 200` ergibt NULL — die `if`-Bedingung greift nicht, und die
-- Pruefung waere **gruen, obwohl die Zeile fehlt**. Ein fehlendes Ergebnis darf
-- nie der gute Fall sein (`learning.md`, Spec-11-Debrief).

begin;
do $$
declare
  v_token text;   -- Gate-Secret (Review 04.08.2026, S1) — wird gelesen, nie hartkodiert
  ua uuid := '93333333-3333-3333-3333-333333333333';
  ub uuid := '94444444-4444-4444-4444-444444444444';
  org_a uuid; org_b uuid;
  entwurf uuid; r_maerz uuid; r_juni_frueh uuid; r_juni uuid; st_juni uuid;
  r_dez uuid; st_jan uuid;
  nummer text; cnt bigint; v_net numeric; v_tax numeric; v_gross numeric;
  s_net numeric; s_tax numeric; s_gross numeric; s_cnt bigint;
  -- Positionen und Steueraufschluesselung gehoeren seit
  -- `spec05_integrity_hardening` (03.08.2026) zwingend zur Zeile:
  -- `private.assert_invoice_totals` rechnet beide beim Festschreiben
  -- unabhaengig nach und weist ab, wenn sie nicht zu den Spalten passen.
  --
  -- Dieses Skript wurde am 01.08.2026 geschrieben und danach nur noch von Hand
  -- gestartet — es scheiterte deshalb ab dem 03.08. im **Setup**, ohne dass es
  -- jemandem auffiel ("Rechnung % hat keine Position"). Spec 08 hatte dasselbe
  -- Problem und hat es am 06.08. bemerkt, weil das Skript in der CI liegt.
  -- Genau darum steht 12 ab jetzt ebenfalls dort (Review 03.09.2026, S4).
  brk50   jsonb := '[{"taxCategory":"S","taxRate":"19","taxableAmount":"50.00","taxAmount":"9.50","exemptionReason":null}]'::jsonb;
  brk100  jsonb := '[{"taxCategory":"S","taxRate":"19","taxableAmount":"100.00","taxAmount":"19.00","exemptionReason":null}]'::jsonb;
  brk200  jsonb := '[{"taxCategory":"S","taxRate":"19","taxableAmount":"200.00","taxAmount":"38.00","exemptionReason":null}]'::jsonb;
  nbrk200 jsonb := '[{"taxCategory":"S","taxRate":"19","taxableAmount":"-200.00","taxAmount":"-38.00","exemptionReason":null}]'::jsonb;
  brk400  jsonb := '[{"taxCategory":"S","taxRate":"19","taxableAmount":"400.00","taxAmount":"76.00","exemptionReason":null}]'::jsonb;
  nbrk400 jsonb := '[{"taxCategory":"S","taxRate":"19","taxableAmount":"-400.00","taxAmount":"-76.00","exemptionReason":null}]'::jsonb;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','ua@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','ub@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  select secret into v_token from private.gate_secrets where name = 'finalize';
  if v_token is null then raise exception 'SETUP: Gate-Secret "finalize" ist nicht gesetzt'; end if;

  set local role authenticated;

  -- ==========================================================================
  -- Datenbestand: ueber mehrere Monate, mit zwei Storno-Paaren
  --
  --   01.03.  Entwurf         9.999,00  -> zaehlt nie
  --   10.03.  final             100,00
  --   02.06.  final              50,00  -> liegt VOR dem Zeitraum in Pruefung 4
  --   15.06.  final             200,00  -+ Paar im selben Bucket
  --   20.06.  Storno           -200,00  -+
  --   05.12.  final             400,00  -+ Paar ueber die Jahresgrenze
  --   08.01.  Storno (2027)    -400,00  -+
  -- ==========================================================================

  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross)
  values (org_a, 'draft', 380, date '2026-03-01', 'Entwurf AG', 'DE', 9999, 1899.81, 11898.81)
  returning id into entwurf;

  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, date '2026-03-10', 'Kunden AG', 'DE', 100, 19, 119, brk100)
  returning id into r_maerz;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (r_maerz, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);

  select public.finalize_invoice(r_maerz, v_token, public.invoice_fingerprint(r_maerz), '{"legalName":"Lieferant GmbH"}'::jsonb, 'test', 'a/b.pdf', 'a/b.xml') into nummer;

  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, date '2026-06-02', 'Frueh GmbH', 'DE', 50, 9.50, 59.50, brk50)
  returning id into r_juni_frueh;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (r_juni_frueh, 1, 'Leistung', 1, 50, 19, 'S', 'C62', 50);

  select public.finalize_invoice(r_juni_frueh, v_token, public.invoice_fingerprint(r_juni_frueh), '{"legalName":"Lieferant GmbH"}'::jsonb, 'test', 'a/b.pdf', 'a/b.xml') into nummer;

  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, date '2026-06-15', 'Muster GmbH', 'DE', 200, 38, 238, brk200)
  returning id into r_juni;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (r_juni, 1, 'Leistung', 1, 200, 19, 'S', 'C62', 200);

  select public.finalize_invoice(r_juni, v_token, public.invoice_fingerprint(r_juni), '{"legalName":"Lieferant GmbH"}'::jsonb, 'test', 'a/b.pdf', 'a/b.xml') into nummer;

  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross, tax_breakdown,
                               cancels_invoice_id)
  values (org_a, 'draft', 384, date '2026-06-20', 'Muster GmbH', 'DE', -200, -38, -238, nbrk200, r_juni)
  returning id into st_juni;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (st_juni, 1, 'Leistung', -1, 200, 19, 'S', 'C62', -200);

  select public.finalize_invoice(st_juni, v_token, public.invoice_fingerprint(st_juni), '{"legalName":"Lieferant GmbH"}'::jsonb, 'test', 'a/b.pdf', 'a/b.xml') into nummer;
  perform public.cancel_invoice(r_juni, st_juni, v_token);

  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, date '2026-12-05', 'Jahresende AG', 'DE', 400, 76, 476, brk400)
  returning id into r_dez;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (r_dez, 1, 'Leistung', 1, 400, 19, 'S', 'C62', 400);

  select public.finalize_invoice(r_dez, v_token, public.invoice_fingerprint(r_dez), '{"legalName":"Lieferant GmbH"}'::jsonb, 'test', 'a/b.pdf', 'a/b.xml') into nummer;

  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross, tax_breakdown,
                               cancels_invoice_id)
  values (org_a, 'draft', 384, date '2027-01-08', 'Jahresende AG', 'DE', -400, -76, -476, nbrk400, r_dez)
  returning id into st_jan;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (st_jan, 1, 'Leistung', -1, 400, 19, 'S', 'C62', -400);

  select public.finalize_invoice(st_jan, v_token, public.invoice_fingerprint(st_jan), '{"legalName":"Lieferant GmbH"}'::jsonb, 'test', 'a/b.pdf', 'a/b.xml') into nummer;
  perform public.cancel_invoice(r_dez, st_jan, v_token);

  -- ==========================================================================
  -- 1 — Lueckenlose Zeitachse
  -- ==========================================================================

  -- 1a: Ein Jahr in Monaten sind zwoelf Perioden, auch wenn in acht davon
  -- nichts passiert ist. Eine fehlende Periode waere im Chart eine Luecke, die
  -- der Betrachter als "keine Daten" statt als "kein Umsatz" liest.
  select count(*) into cnt
  from public.revenue_series(org_a, date '2026-01-01', date '2026-12-31', 'month');
  if cnt <> 12 then raise exception 'FAIL 1a: % Monatsperioden statt 12', cnt; end if;

  -- 1b: Ein Monat in Tagen.
  select count(*) into cnt
  from public.revenue_series(org_a, date '2026-06-01', date '2026-06-30', 'day');
  if cnt <> 30 then raise exception 'FAIL 1b: % Tagesperioden statt 30', cnt; end if;

  -- 1c: Perioden ohne Rechnung tragen 0, nicht NULL — sonst rechnete jede
  -- Weiterverarbeitung mit einem Loch.
  select net, invoice_count into v_net, cnt
  from public.revenue_series(org_a, date '2026-01-01', date '2026-12-31', 'month')
  where period_start = date '2026-01-01';
  if v_net is distinct from 0 or cnt <> 0 then
    raise exception 'FAIL 1c: leerer Januar liefert %/% statt 0/0', v_net, cnt;
  end if;

  -- 1d: Ein unbekannter Bucket wird abgewiesen und nicht still auf Monate
  -- gebogen. Geraten wird nichts.
  begin
    perform public.revenue_series(org_a, date '2026-01-01', date '2026-12-31', 'quarter');
    raise exception 'FAIL 1d: unbekannter Bucket wurde angenommen';
  exception when invalid_parameter_value then null;
  end;

  -- 1e: Die Spanne ist nach oben begrenzt (Review 03.09.2026, Befund S1).
  -- Ohne diesen Riegel erzeugte `?from=0001-01-01&to=9999-12-31` 119.988
  -- Perioden, die die Ansicht serverseitig zu Tabellenzeilen rendert — ein
  -- Link genuegte, um das bei jedem angemeldeten Nutzer auszuloesen. Die
  -- eigentliche Grenze zieht die Anwendung (`MAX_RANGE_DAYS`); dies hier ist
  -- der Backstop darunter, und geprueft wird, dass es ihn gibt.
  begin
    perform public.revenue_series(org_a, date '0001-01-01', date '9999-12-31', 'month');
    raise exception 'FAIL 1e: unbegrenzter Zeitraum wurde angenommen';
  exception when invalid_parameter_value then null;
  end;

  -- 1f: ... und die Gegenprobe, dass der Riegel nicht zu eng sitzt: Zehn Jahre
  -- (die GoBD-Aufbewahrungsfrist und damit das Maximum, das die Anwendung
  -- ueberhaupt anfragt) muessen durchgehen. Ein Guard, der den legitimen Fall
  -- mitnimmt, waere schlimmer als keiner.
  select count(*) into cnt
  from public.revenue_series(org_a, date '2017-01-01', date '2026-12-31', 'month');
  if cnt is distinct from 120 then
    raise exception 'FAIL 1f: zehn Jahre liefern % statt 120 Monatsperioden', cnt;
  end if;

  -- ==========================================================================
  -- 2 — Grundmenge (018): Entwuerfe zaehlen nie
  -- ==========================================================================

  -- 2a: Der Entwurf traegt 9.999,00 € und liegt im Maerz. Taeuchte er auf,
  -- waere es hier nicht zu uebersehen.
  select net, invoice_count into v_net, cnt
  from public.revenue_series(org_a, date '2026-01-01', date '2026-12-31', 'month')
  where period_start = date '2026-03-01';
  if v_net is distinct from 100 or cnt is distinct from 1 then
    raise exception 'FAIL 2a: Maerz liefert %/% statt 100/1 (Entwurf gezaehlt?)', v_net, cnt;
  end if;

  -- ==========================================================================
  -- 3 — Storno verrechnet sich periodengerecht (018)
  -- ==========================================================================

  -- 3a: Original und Gegenbeleg im **selben** Monat -> Periode auf 0, aber mit
  -- zwei Belegen. Die 50,00 € vom 02.06. bleiben stehen.
  select net, invoice_count into v_net, cnt
  from public.revenue_series(org_a, date '2026-01-01', date '2026-12-31', 'month')
  where period_start = date '2026-06-01';
  if v_net is distinct from 50 or cnt is distinct from 3 then
    raise exception 'FAIL 3a: Juni liefert %/% statt 50/3', v_net, cnt;
  end if;

  -- 3b: Im Tages-Bucket sind es zwei getrennte Ausschlaege.
  select net into v_net from public.revenue_series(org_a, date '2026-06-01', date '2026-06-30', 'day')
  where period_start = date '2026-06-15';
  if v_net is distinct from 200 then raise exception 'FAIL 3b: 15.06. liefert % statt 200', v_net; end if;

  select net into v_net from public.revenue_series(org_a, date '2026-06-01', date '2026-06-30', 'day')
  where period_start = date '2026-06-20';
  if v_net is distinct from -200 then raise exception 'FAIL 3b: 20.06. liefert % statt -200', v_net; end if;

  -- 3c: Original Dezember, Storno Januar -> der Dezember bleibt unveraendert.
  -- Das ist die GoBD-Aussage aus 018: vergangene Perioden aendern sich nicht
  -- rueckwirkend.
  select net into v_net
  from public.revenue_series(org_a, date '2026-01-01', date '2026-12-31', 'month')
  where period_start = date '2026-12-01';
  if v_net is distinct from 400 then raise exception 'FAIL 3c: Dezember liefert % statt 400', v_net; end if;

  -- 3d: ... und der Abzug erscheint im Januar 2027, unter der Nulllinie.
  select net, invoice_count into v_net, cnt
  from public.revenue_series(org_a, date '2027-01-01', date '2027-01-31', 'day')
  where period_start = date '2027-01-08';
  if v_net is distinct from -400 or cnt is distinct from 1 then
    raise exception 'FAIL 3d: 08.01.2027 liefert %/% statt -400/1', v_net, cnt;
  end if;

  -- 3e: Damit ist die Januar-Summe negativ — der Fall, den das Chart unter der
  -- Nulllinie zeichnen muss.
  select net into v_net from public.revenue_totals(org_a, date '2027-01-01', date '2027-01-31');
  if v_net is distinct from -400 then raise exception 'FAIL 3e: Januar 2027 liefert % statt -400', v_net; end if;

  -- ==========================================================================
  -- 4 — Bucket-Ausrichtung: Label vor dem Zeitraum, Menge trotzdem scharf
  -- ==========================================================================

  -- Der 03.06.2026 ist ein Mittwoch. Die erste Wochenperiode beginnt am Montag
  -- davor (01.06.) — sonst haette die Achse eine angebrochene Woche als eigene
  -- Kategorie.
  select count(*) into cnt
  from public.revenue_series(org_a, date '2026-06-03', date '2026-07-31', 'week')
  where period_start = date '2026-06-01';
  if cnt <> 1 then raise exception 'FAIL 4a: Woche beginnt nicht am Montag 01.06.'; end if;

  -- 4b: Die Rechnung vom 02.06. faellt trotzdem heraus — sie liegt vor dem
  -- Zeitraum, auch wenn ihr Bucket in der Liste steht. Genau hier waere ein
  -- Betrag zu viel gezaehlt worden, haette die Funktion nach Bucket statt nach
  -- Datum gefiltert.
  select net into v_net
  from public.revenue_series(org_a, date '2026-06-03', date '2026-07-31', 'week')
  where period_start = date '2026-06-01';
  if v_net is distinct from 0 then raise exception 'FAIL 4b: Woche vom 01.06. liefert % statt 0', v_net; end if;

  -- ==========================================================================
  -- 5 — Serie und Kennzahl sind dieselbe Wahrheit
  -- ==========================================================================

  -- 5a: Die Summe aller Perioden muss exakt die Kennzahl darueber ergeben —
  -- auf den Cent und in jeder der vier Groessen. Zwei Formulierungen derselben
  -- Menge waeren zwei Zahlen fuer dieselbe Frage.
  select sum(net), sum(tax), sum(gross), sum(invoice_count)
    into s_net, s_tax, s_gross, s_cnt
  from public.revenue_series(org_a, date '2026-01-01', date '2026-12-31', 'month');

  select net, tax, gross, invoice_count into v_net, v_tax, v_gross, cnt
  from public.revenue_totals(org_a, date '2026-01-01', date '2026-12-31');

  if s_net is distinct from v_net or s_tax is distinct from v_tax or s_gross is distinct from v_gross or s_cnt is distinct from cnt then
    raise exception 'FAIL 5a: Serie %/%/%/% weicht von Kennzahl %/%/%/% ab',
      s_net, s_tax, s_gross, s_cnt, v_net, v_tax, v_gross, cnt;
  end if;

  -- 5b: Und die Handrechnung: 100 (Maerz) + 50 + 200 - 200 (Juni) + 400 (Dez).
  if v_net is distinct from 550 or cnt is distinct from 5 then
    raise exception 'FAIL 5b: Jahr 2026 liefert %/% statt 550/5', v_net, cnt;
  end if;
  if v_tax is distinct from 104.50 then raise exception 'FAIL 5b: USt ist % statt 104,50', v_tax; end if;
  if v_gross is distinct from 654.50 then raise exception 'FAIL 5b: Brutto ist % statt 654,50', v_gross; end if;

  -- 5c: Dieselbe Probe im Tages-Bucket, damit die Gleichheit nicht an der
  -- Koernung haengt.
  select sum(net), sum(invoice_count) into s_net, s_cnt
  from public.revenue_series(org_a, date '2026-06-01', date '2026-06-30', 'day');
  select net, invoice_count into v_net, cnt
  from public.revenue_totals(org_a, date '2026-06-01', date '2026-06-30');
  if s_net is distinct from v_net or s_cnt is distinct from cnt then
    raise exception 'FAIL 5c: Tagesserie %/% weicht von Kennzahl %/% ab', s_net, s_cnt, v_net, cnt;
  end if;

  -- ==========================================================================
  -- 6 — Mandantentrennung
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);

  -- 6a: B ruft die Funktion mit A's Organisation auf und bekommt eine Achse
  -- ohne Inhalt — keine fremden Summen. `security invoker` heisst, dass die
  -- RLS auch in der Funktion greift; ein `security definer` waere hier genau
  -- der Fehler gewesen.
  select sum(net), sum(invoice_count) into s_net, s_cnt
  from public.revenue_series(org_a, date '2026-01-01', date '2026-12-31', 'month');
  if s_net is distinct from 0 or s_cnt is distinct from 0 then
    raise exception 'FAIL 6a: revenue_series gibt fremde Zahlen preis (%/%)', s_net, s_cnt;
  end if;

  -- 6b: Die Perioden selbst kommen trotzdem — die Achse ist kein Geheimnis,
  -- die Betraege sind es.
  select count(*) into cnt
  from public.revenue_series(org_a, date '2026-01-01', date '2026-12-31', 'month');
  if cnt <> 12 then raise exception 'FAIL 6b: % Perioden statt 12', cnt; end if;

  -- 6c: Auch die eigene Organisation zeigt B nichts von A.
  select count(*) into cnt from public.invoices where organization_id = org_a;
  if cnt <> 0 then raise exception 'FAIL 6c: fremder Mandant sieht % Rechnungen', cnt; end if;

  -- 6d: Und die Kennzahl-Funktion ebenso wenig (Gegenprobe zu 09).
  select invoice_count, net into cnt, v_net
  from public.revenue_totals(org_a, date '2026-01-01', date '2026-12-31');
  if cnt is distinct from 0 or v_net is distinct from 0 then
    raise exception 'FAIL 6d: revenue_totals gibt fremde Zahlen preis (%/%)', cnt, v_net;
  end if;

  raise notice 'OK — alle Pruefungen bestanden';
end $$;

-- Sichtbares Ergebnis statt Stille: Ueber `execute_sql` kommen `raise notice`
-- nicht zurueck, und "keine Fehlermeldung" ist kein Beleg. Diese Zeile
-- erscheint nur, wenn der Block oben durchgelaufen ist.
select '12-umsatz: alle Pruefungen bestanden' as ergebnis;
rollback;
