-- 09 — Rechnungsliste, Detail & Export: Validierungs-Skript (DB-Anteil)
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber den Supabase
-- MCP `execute_sql`. Jede Pruefung wirft bei Fehlschlag; ein Durchlauf ohne
-- Fehler heisst, alle geprueften Kriterien sind erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK — persistiert NICHTS.
--
-- ABGRENZUNG: Filter-Parsing, ZIP-Bau und Signed URLs sind App-Code und werden
-- gegen die laufende App geprueft (`scripts/e2e-liste-export.ts`). Dieses
-- Skript deckt die DB-seitigen Zusicherungen ab, auf denen die Liste aufsetzt:
-- die Kennzahl-Definition aus guidelines 018, die Loeschbarkeit ausschliesslich
-- von Entwuerfen und die Mandantentrennung.

begin;
do $$
declare
  v_token text;   -- Gate-Secret (Review 04.08.2026, S1) — wird gelesen, nie hartkodiert
  ua uuid := '91111111-1111-1111-1111-111111111111';
  ub uuid := '92222222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;
  entwurf uuid; r1 uuid; r2 uuid; st uuid; fremd uuid;
  nummer text; nrows int; cnt bigint; v_net numeric; v_gross numeric;

  -- Steueraufschluesselungen zu den Fixtures. `private.assert_invoice_totals`
  -- (Spec 05, 03.08.2026) verlangt beim Festschreiben mindestens eine Position
  -- und eine Aufschluesselung, die zu ihr passt — dieses Skript stammt von
  -- davor und ist seither an genau dieser Stelle gescheitert, ohne dass es
  -- jemand gemerkt hat: Es lief in keiner Pipeline (Bestandsaufnahme
  -- 06.09.2026).
  brk_100 jsonb := '[{"taxCategory":"S","taxRate":"19.00","taxableAmount":"100.00","taxAmount":"19.00","exemptionReason":null}]'::jsonb;
  brk_200 jsonb := '[{"taxCategory":"S","taxRate":"19.00","taxableAmount":"200.00","taxAmount":"38.00","exemptionReason":null}]'::jsonb;
  brk_neg200 jsonb := '[{"taxCategory":"S","taxRate":"19.00","taxableAmount":"-200.00","taxAmount":"-38.00","exemptionReason":null}]'::jsonb;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','la@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','lb@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  select secret into v_token from private.gate_secrets where name = 'finalize';
  if v_token is null then raise exception 'SETUP: Gate-Secret "finalize" ist nicht gesetzt'; end if;

  set local role authenticated;

  -- ==========================================================================
  -- Datenbestand: alle vier Anzeigezustaende im selben Mandanten
  -- ==========================================================================

  -- (1) Entwurf, Maerz. Kein Umsatz (017/018), aber in der Tabelle sichtbar.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross)
  values (org_a, 'draft', 380, date '2026-03-01', 'Entwurf AG', 'DE', 50, 9.50, 59.50)
  returning id into entwurf;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (entwurf, 1, 'Entwurfsposition', 1, 50, 19, 'S', 'C62', 50);

  -- (2) Finalisierte Rechnung, Maerz.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross,
                               tax_breakdown)
  values (org_a, 'draft', 380, date '2026-03-10', 'Kunden AG', 'DE', 100, 19, 119,
          brk_100)
  returning id into r1;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (r1, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);

  select public.finalize_invoice(
    r1, v_token, public.invoice_fingerprint(r1), '{"legalName":"Lieferant GmbH"}'::jsonb, 'zugferd-2.3:en16931+xrechnung-3.0.2:cii',
    org_a::text || '/' || r1::text || '/zugferd.pdf',
    org_a::text || '/' || r1::text || '/xrechnung.xml'
  ) into nummer;
  if nummer <> 'RE-2026-0001' then raise exception 'FAIL 0a: Nummer ist %', nummer; end if;

  -- (3) Finalisierte Rechnung, Juni — wird gleich storniert.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross,
                               tax_breakdown)
  values (org_a, 'draft', 380, date '2026-06-15', 'Muster & Co, GmbH', 'DE', 200, 38, 238,
          brk_200)
  returning id into r2;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (r2, 1, 'Leistung', 1, 200, 19, 'S', 'C62', 200);

  select public.finalize_invoice(
    r2, v_token, public.invoice_fingerprint(r2), '{"legalName":"Lieferant GmbH"}'::jsonb, 'zugferd-2.3:en16931+xrechnung-3.0.2:cii',
    org_a::text || '/' || r2::text || '/zugferd.pdf',
    org_a::text || '/' || r2::text || '/xrechnung.xml'
  ) into nummer;
  if nummer <> 'RE-2026-0002' then raise exception 'FAIL 0b: Nummer ist %', nummer; end if;

  -- (4) Der Gegenbeleg: eigene Rechnung, 384, negative Betraege, eigenes Datum.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross,
                               tax_breakdown, cancels_invoice_id)
  values (org_a, 'draft', 384, date '2026-06-20', 'Muster & Co, GmbH', 'DE', -200, -38, -238,
          brk_neg200, r2)
  returning id into st;

  -- Menge negativ, Einzelpreis positiv: BR-27 laesst keinen negativen
  -- Einzelpreis zu (CHECK aus Spec 05), das Muster stammt aus Test 08/14.
  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (st, 1, 'Leistung', -1, 200, 19, 'S', 'C62', -200);

  select public.finalize_invoice(
    st, v_token, public.invoice_fingerprint(st), '{"legalName":"Lieferant GmbH"}'::jsonb, 'zugferd-2.3:en16931+xrechnung-3.0.2:cii',
    org_a::text || '/' || st::text || '/zugferd.pdf',
    org_a::text || '/' || st::text || '/xrechnung.xml'
  ) into nummer;
  if nummer <> 'RE-2026-0003' then raise exception 'FAIL 0c: Nummer ist %', nummer; end if;

  perform public.cancel_invoice(r2, st, v_token);

  -- ==========================================================================
  -- 1 — Kennzahlen (guidelines 018)
  -- ==========================================================================

  -- 1a: Ganzjahr. Grundmenge ist `status <> draft`: die finalisierte, das
  -- stornierte Original und der Gegenbeleg — der Entwurf nicht.
  select invoice_count, net, gross into cnt, v_net, v_gross
  from public.revenue_totals(org_a, date '2026-01-01', date '2026-12-31');

  if cnt <> 3 then raise exception 'FAIL 1a: Anzahl ist % statt 3', cnt; end if;
  if v_net <> 100 then raise exception 'FAIL 1a: Netto ist % statt 100', v_net; end if;
  if v_gross <> 119 then raise exception 'FAIL 1a: Brutto ist % statt 119', v_gross; end if;

  -- 1b: Juni allein — das Storno-Paar hebt sich auf, ohne zu verschwinden.
  select invoice_count, net, gross into cnt, v_net, v_gross
  from public.revenue_totals(org_a, date '2026-06-01', date '2026-06-30');

  if cnt <> 2 then raise exception 'FAIL 1b: Anzahl ist % statt 2', cnt; end if;
  if v_net <> 0 then raise exception 'FAIL 1b: Netto ist % statt 0', v_net; end if;
  if v_gross <> 0 then raise exception 'FAIL 1b: Brutto ist % statt 0', v_gross; end if;

  -- 1c: Maerz — der Entwurf liegt im Zeitraum und zaehlt trotzdem nicht.
  select invoice_count, net into cnt, v_net
  from public.revenue_totals(org_a, date '2026-03-01', date '2026-03-31');

  if cnt <> 1 then raise exception 'FAIL 1c: Anzahl ist % statt 1 (Entwurf gezaehlt?)', cnt; end if;
  if v_net <> 100 then raise exception 'FAIL 1c: Netto ist % statt 100', v_net; end if;

  -- 1d: Aggregiert wird ueber `issue_date` (013). Der Storno traegt sein
  -- eigenes Datum; ein Zeitraum vor ihm bleibt unberuehrt.
  select net into v_net
  from public.revenue_totals(org_a, date '2026-01-01', date '2026-06-16');
  if v_net <> 300 then raise exception 'FAIL 1d: Netto bis 16.06. ist % statt 300', v_net; end if;

  -- 1e: Status-Chips. 'storno' meint document_type 384, nicht status.
  select invoice_count, net into cnt, v_net
  from public.revenue_totals(org_a, date '2026-01-01', date '2026-12-31', array['storno']);
  if cnt <> 1 or v_net <> -200 then
    raise exception 'FAIL 1e: storno-Chip liefert %/% statt 1/-200', cnt, v_net;
  end if;

  -- 1f: 'finalized' schliesst den Gegenbeleg aus, obwohl der finalized ist.
  select invoice_count, net into cnt, v_net
  from public.revenue_totals(org_a, date '2026-01-01', date '2026-12-31', array['finalized']);
  if cnt <> 1 or v_net <> 100 then
    raise exception 'FAIL 1f: finalized-Chip liefert %/% statt 1/100', cnt, v_net;
  end if;

  -- 1g: 'cancelled' meint das stornierte Original.
  select invoice_count, net into cnt, v_net
  from public.revenue_totals(org_a, date '2026-01-01', date '2026-12-31', array['cancelled']);
  if cnt <> 1 or v_net <> 200 then
    raise exception 'FAIL 1g: cancelled-Chip liefert %/% statt 1/200', cnt, v_net;
  end if;

  -- 1h: Der Entwurfs-Chip ist zugelassen, trifft hier aber nie — Entwuerfe
  -- sind kein Umsatz.
  select invoice_count into cnt
  from public.revenue_totals(org_a, date '2026-01-01', date '2026-12-31', array['draft']);
  if cnt <> 0 then raise exception 'FAIL 1h: draft-Chip zaehlt % statt 0', cnt; end if;

  -- 1i: Suche trifft Nummer UND Empfaenger.
  select invoice_count into cnt
  from public.revenue_totals(org_a, date '2026-01-01', date '2026-12-31', null, 'RE-2026-0001');
  if cnt <> 1 then raise exception 'FAIL 1i: Nummernsuche trifft % statt 1', cnt; end if;

  select invoice_count into cnt
  from public.revenue_totals(org_a, date '2026-01-01', date '2026-12-31', null, 'Muster');
  if cnt <> 2 then raise exception 'FAIL 1i: Namenssuche trifft % statt 2', cnt; end if;

  -- 1j: `%` ist ein Zeichen, kein Platzhalter. Ohne Maskierung traefe die
  -- Suche jede Zeile.
  select invoice_count into cnt
  from public.revenue_totals(org_a, date '2026-01-01', date '2026-12-31', null, '%');
  if cnt <> 0 then raise exception 'FAIL 1j: Suche nach %% trifft % Zeilen statt 0', cnt; end if;

  -- ==========================================================================
  -- 2 — Loeschen: nur Entwuerfe
  -- ==========================================================================

  -- 2a: Ein Entwurf laesst sich loeschen.
  delete from public.invoice_items where invoice_id = entwurf;
  delete from public.invoices where id = entwurf;
  get diagnostics nrows = row_count;
  if nrows <> 1 then raise exception 'FAIL 2a: Entwurf-Loeschung traf % Zeilen', nrows; end if;

  -- 2b: Eine finalisierte Rechnung nicht. Die Policy `invoice_delete` verlangt
  -- `status = draft` — die Zeile ist fuer DELETE schlicht nicht sichtbar, es
  -- gibt also keinen Fehler, sondern kein Ergebnis. Genau das muss geprueft
  -- werden: ein "erfolgreiches" DELETE ohne Wirkung ist die Falle.
  delete from public.invoices where id = r1;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 2b: finalisierte Rechnung liess sich loeschen'; end if;

  if not exists (select 1 from public.invoices where id = r1) then
    raise exception 'FAIL 2b: finalisierte Rechnung ist verschwunden';
  end if;

  -- 2c: Das stornierte Original ebenso wenig.
  delete from public.invoices where id = r2;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 2c: stornierte Rechnung liess sich loeschen'; end if;

  -- 2d: Und der Gegenbeleg auch nicht.
  delete from public.invoices where id = st;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 2d: Storno-Beleg liess sich loeschen'; end if;

  -- 2e: Auch die Positionen einer finalisierten Rechnung sind unantastbar —
  -- sonst waere die Rechnung zwar da, aber leer.
  begin
    delete from public.invoice_items where invoice_id = r1;
    raise exception 'FAIL 2e: Positionen einer finalisierten Rechnung liessen sich loeschen';
  exception when insufficient_privilege then null;
  end;

  -- ==========================================================================
  -- 3 — Mandantentrennung
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);

  -- 3a: User B sieht keine Zeile von A.
  select count(*) into cnt from public.invoices where organization_id = org_a;
  if cnt <> 0 then raise exception 'FAIL 3a: fremder Mandant sieht % Rechnungen', cnt; end if;

  -- 3b: ... auch nicht ueber die Kennzahl-Funktion. `security invoker` heisst,
  -- dass die RLS auch hier greift — ein `security definer` waere genau der
  -- Fehler gewesen.
  select invoice_count, net into cnt, v_net
  from public.revenue_totals(org_a, date '2026-01-01', date '2026-12-31');
  if cnt <> 0 or v_net <> 0 then
    raise exception 'FAIL 3b: revenue_totals gibt fremde Zahlen preis (%/%)', cnt, v_net;
  end if;

  -- 3c: B kann keine Zeile von A loeschen — auch keinen Entwurf.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code, total_net, total_tax, total_gross)
  values (org_b, 'draft', 380, date '2026-05-01', 'B-Entwurf', 'DE', 10, 1.90, 11.90)
  returning id into fremd;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);

  delete from public.invoices where id = fremd;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 3c: fremder Entwurf liess sich loeschen'; end if;

  -- 3d: A sieht den fremden Entwurf nicht einmal.
  select count(*) into cnt from public.invoices where id = fremd;
  if cnt <> 0 then raise exception 'FAIL 3d: fremder Entwurf ist sichtbar'; end if;

  raise notice 'OK — alle Pruefungen bestanden';
end $$;
rollback;
