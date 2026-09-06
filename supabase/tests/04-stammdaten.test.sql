-- 04 — Verkaeufer-Stammdaten: Validierungs-Skript
--
-- Nachgereicht im Review vom 02.08.2026. Spec 04 war das einzige verifizierte
-- Paket ohne dauerhaftes Pruefskript — die 17 DB-Checks vom 26.07.2026 liefen
-- ad hoc und sind seither nie wieder gelaufen.
--
-- Reines SQL ohne psql-Metakommandos (laeuft ueber den Supabase MCP
-- execute_sql). Jede Pruefung wirft bei Fehlschlag eine Exception: ein
-- Durchlauf ohne Fehler heisst, alle Kriterien sind erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK am Ende — persistiert
-- NICHTS. Pflicht, weil finalisierte Rechnungen per Trigger nicht mehr
-- loeschbar sind (Teil A6 finalisiert zwei Rechnungen).
--
-- Teil A: die Akzeptanzkriterien aus specs/04-verkaeufer-stammdaten.md,
--         soweit sie auf DB-Ebene ueberhaupt entscheidbar sind.
-- Teil B: der Angriffsteil — jeder Fall aus Client-Sicht formuliert.
-- Teil C: die Grenzen der DB-Schicht. Diese Faelle **gelingen** und sind
--         damit der Nachweis, dass fuer diese Regeln allein die App haftet.

begin;
do $$
declare
  v_token text;   -- Gate-Secret (Review 04.08.2026, S1) — wird gelesen, nie hartkodiert
  ua uuid := '44444444-4444-4444-4444-444444444444';
  ub uuid := '55555555-5555-5555-5555-555555555555';
  org_a uuid; org_b uuid;
  cnt int; nrows int; ok boolean; txt text;
  i1 uuid; i2 uuid; i3 uuid; n1 text; n2 text; n3 text;
  brk jsonb := '[{"taxCategory":"S","taxRate":"19.00","taxableAmount":"100.00","taxAmount":"19.00","exemptionReason":null}]'::jsonb;
begin
  -- Setup ueber den Signup-Trigger aus Spec 02: Org + Membership + leeres Profil.
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','stammdaten-a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','stammdaten-b@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  if org_a is null or org_b is null or org_a = org_b then
    raise exception 'FAIL Setup: Bootstrap-Trigger hat keine getrennten Orgs angelegt';
  end if;

  -- ==========================================================================
  -- Teil A — Akzeptanzkriterien
  -- ==========================================================================

  -- AK: Migration hat die drei Kontaktspalten, alle nullable text.
  select count(*) into cnt
  from information_schema.columns
  where table_schema = 'public' and table_name = 'profiles'
    and column_name in ('seller_contact_name','seller_contact_phone','seller_contact_email')
    and data_type = 'text' and is_nullable = 'YES';
  if cnt <> 3 then raise exception 'FAIL AK Migration: % von 3 Kontaktspalten (nullable text)', cnt; end if;

  -- AK: Spec 04 ist ein Bearbeiten-Flow — die Zeile existiert bereits, genau eine.
  select count(*) into cnt from public.profiles where organization_id = org_a;
  if cnt <> 1 then raise exception 'FAIL AK Bootstrap: % Profilzeilen fuer A statt 1', cnt; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  select secret into v_token from private.gate_secrets where name = 'finalize';
  if v_token is null then raise exception 'SETUP: Gate-Secret "finalize" ist nicht gesetzt'; end if;

  set local role authenticated;

  -- AK: A sieht genau sein eigenes Profil — nicht das von B.
  select count(*) into cnt from public.profiles;
  if cnt <> 1 then raise exception 'FAIL AK RLS lesend: A sieht % Profile statt 1', cnt; end if;

  -- AK: Teilspeichern — ein einzelnes Feld schreiben laesst den Rest unberuehrt.
  update public.profiles set legal_name = 'Muster GmbH' where organization_id = org_a;
  get diagnostics nrows = row_count;
  if nrows <> 1 then raise exception 'FAIL AK Teilspeichern: % Zeilen getroffen', nrows; end if;

  select count(*) into cnt from public.profiles
  where organization_id = org_a and legal_name = 'Muster GmbH'
    and city is null and vat_id is null and seller_contact_name is null;
  if cnt <> 1 then raise exception 'FAIL AK Teilspeichern: Nachbarfelder nicht mehr leer'; end if;

  -- AK: Voll-Update persistiert.
  update public.profiles set
    address_line1 = 'Musterweg 1', postal_code = '10115', city = 'Berlin',
    country_code = 'DE', vat_id = 'DE123456789', tax_number = '201/113/40209',
    seller_contact_name = 'Heinz Müller', seller_contact_phone = '+49 30 1234',
    seller_contact_email = 'kontakt@example.test'
  where organization_id = org_a;

  select count(*) into cnt from public.profiles
  where organization_id = org_a and city = 'Berlin' and vat_id = 'DE123456789'
    and seller_contact_email = 'kontakt@example.test';
  if cnt <> 1 then raise exception 'FAIL AK Persistenz: Voll-Update nicht zurueckgelesen'; end if;

  -- AK: Steuer-ID — beide Felder leeren ist auf DB-Ebene erlaubt (speicherbar,
  -- nur nicht rechnungsbereit). Die Bewertung macht getProfileReadiness.
  update public.profiles set vat_id = null, tax_number = null where organization_id = org_a;
  get diagnostics nrows = row_count;
  if nrows <> 1 then raise exception 'FAIL AK Teilspeichern: Profil ohne Steuer-ID nicht speicherbar'; end if;
  update public.profiles set vat_id = 'DE123456789' where organization_id = org_a;

  -- AK: Praefix — die CHECK-Constraint traegt dieselbe Regel wie
  -- src/lib/profile/schema.ts. Ohne sie waere die App-Validierung ueber
  -- PostgREST umgehbar (Review Spec 01, Befund 5).
  foreach txt in array array['', ' ../hack -- ', 're', 'ABCDEFGHIJK', 'RE-', '-RE', 'RE 2026']
  loop
    ok := false;
    begin
      update public.profiles set invoice_prefix = txt where organization_id = org_a;
    exception when check_violation then ok := true;
    end;
    if not ok then raise exception 'FAIL AK Praefix: "%" wurde akzeptiert', txt; end if;
  end loop;

  update public.profiles set invoice_prefix = 'KANZLEI-A' where organization_id = org_a;
  select invoice_prefix into txt from public.profiles where organization_id = org_a;
  if txt <> 'KANZLEI-A' then raise exception 'FAIL AK Praefix: gueltiges Praefix nicht persistiert'; end if;
  update public.profiles set invoice_prefix = 'RE' where organization_id = org_a;

  -- AK: Praefixwechsel startet eine eigene Zaehlsequenz und erzeugt weder
  -- Duplikat noch Luecke — Zaehlerschluessel (organization_id, prefix, year).
  -- Die drei Rechnungen tragen je eine Position und dazu passende Summen.
  -- Fachlich braucht dieser Abschnitt sie nicht — er prueft den Nummernkreis,
  -- nicht den Beleg. `private.assert_invoice_totals` (Spec 05, 03.08.2026)
  -- verlangt sie aber seit ihrer Einfuehrung beim Festschreiben, und genau
  -- daran ist dieses Skript seither gescheitert, ohne dass es jemand gemerkt
  -- hat: Es lief in keiner Pipeline (Bestandsaufnahme 06.09.2026).
  insert into public.invoices (organization_id, issue_date, total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, date '2026-05-01', 100, 19, 119, brk) returning id into i1;
  insert into public.invoices (organization_id, issue_date, total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, date '2026-05-02', 100, 19, 119, brk) returning id into i2;
  insert into public.invoices (organization_id, issue_date, total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, date '2026-05-03', 100, 19, 119, brk) returning id into i3;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (i1, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100),
         (i2, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100),
         (i3, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);

  n1 := public.finalize_invoice(i1, v_token, public.invoice_fingerprint(i1));
  update public.profiles set invoice_prefix = 'KANZLEI-A' where organization_id = org_a;
  n2 := public.finalize_invoice(i2, v_token, public.invoice_fingerprint(i2));
  update public.profiles set invoice_prefix = 'RE' where organization_id = org_a;
  n3 := public.finalize_invoice(i3, v_token, public.invoice_fingerprint(i3));

  if n1 <> 'RE-2026-0001' then raise exception 'FAIL AK Praefix/Zaehler: erste Nummer war %', n1; end if;
  if n2 <> 'KANZLEI-A-2026-0001' then raise exception 'FAIL AK Praefix/Zaehler: nach Wechsel war die Nummer %', n2; end if;
  -- Der Kern: zurueck auf RE zaehlt weiter, statt 0001 ein zweites Mal zu vergeben.
  if n3 <> 'RE-2026-0002' then raise exception 'FAIL AK Praefix/Zaehler: Ruecksprung ergab % statt RE-2026-0002', n3; end if;

  -- ==========================================================================
  -- Teil B — Angriffe. Jeder Fall muss dauerhaft fehlschlagen.
  -- ==========================================================================

  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);

  -- B1: B liest A's Stammdaten.
  select count(*) into cnt from public.profiles where organization_id = org_a;
  if cnt <> 0 then raise exception 'FAIL Angriff 1: B sieht A''s Profil'; end if;

  -- B2: B aendert A's Stammdaten.
  update public.profiles set legal_name = 'Uebernommen' where organization_id = org_a;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL Angriff 2: B''s Update traf % Zeilen bei A', nrows; end if;

  -- B3: B haengt sein Profil an A's Organisation um (Umhaenge-Versuch).
  ok := false;
  begin
    update public.profiles set organization_id = org_a where organization_id = org_b;
    get diagnostics nrows = row_count;
    ok := (nrows = 0);
  exception when others then ok := true;
  end;
  if not ok then raise exception 'FAIL Angriff 3: Profil liess sich auf fremde Org umhaengen'; end if;

  -- B4: B legt ein zweites Profil fuer A's Organisation an.
  ok := false;
  begin
    insert into public.profiles (organization_id, legal_name) values (org_a, 'Schatten');
  exception when others then ok := true;
  end;
  if not ok then raise exception 'FAIL Angriff 4: Fremdes Profil anlegbar'; end if;

  -- B5: B legt ein zweites Profil fuer die eigene Organisation an
  --     (ein Profil pro Org, PK auf organization_id).
  ok := false;
  begin
    insert into public.profiles (organization_id, legal_name) values (org_b, 'Zweitprofil');
  exception when others then ok := true;
  end;
  if not ok then raise exception 'FAIL Angriff 5: Zweites Profil je Org anlegbar'; end if;

  -- B6: Profil loeschen — es gibt weder Policy noch Grant (Review Spec 01, Befund 4).
  ok := false;
  begin
    delete from public.profiles where organization_id = org_b;
    get diagnostics nrows = row_count;
    ok := (nrows = 0);
  exception when insufficient_privilege then ok := true;
  end;
  if not ok then raise exception 'FAIL Angriff 6: Eigenes Profil loeschbar'; end if;

  -- B7: anon liest Stammdaten. Das SELECT-Recht steht noch (Review 02.08.2026),
  -- es haelt also allein die RLS. Ein fehlendes Recht waere ebenfalls ein Pass.
  set local role anon;
  perform set_config('request.jwt.claims', '', true);
  ok := false;
  begin
    select count(*) into cnt from public.profiles;
    ok := (cnt = 0);
  exception when insufficient_privilege then ok := true;
  end;
  if not ok then raise exception 'FAIL Angriff 7: anon sieht Profilzeilen'; end if;

  -- B8: anon schreibt Stammdaten.
  ok := false;
  begin
    update public.profiles set legal_name = 'anon war hier';
    get diagnostics nrows = row_count;
    ok := (nrows = 0);
  exception when insufficient_privilege then ok := true;
  end;
  if not ok then raise exception 'FAIL Angriff 8: anon konnte Stammdaten schreiben'; end if;

  -- ==========================================================================
  -- Teil C — was die DB **nicht** abfaengt. Diese Faelle gelingen; sie sind der
  -- Nachweis, dass hier allein die App-Validierung haftet.
  -- ==========================================================================

  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);

  -- C1: Kleinunternehmer-Modus ohne Hinweistext. Die App blockiert das
  -- (schema.ts), die DB nicht — deshalb prueft getProfileReadiness es erneut.
  update public.profiles set is_small_business = true, small_business_note = null
  where organization_id = org_a;
  select count(*) into cnt from public.profiles
  where organization_id = org_a and is_small_business and small_business_note is null;
  if cnt <> 1 then raise exception 'FAIL C1: DB blockiert §19 ohne Hinweis — Annahme der Doku stimmt nicht mehr'; end if;
  update public.profiles set is_small_business = false where organization_id = org_a;

  -- C2: Steuerzeichen in der Firmierung. Postgres speichert sie; im CII-XML
  -- sind sie unzulaessig (Review 02.08.2026: KoSIT bricht mit SXXP0003 ab).
  update public.profiles set legal_name = 'Muster' || chr(11) || ' GmbH' where organization_id = org_a;
  select count(*) into cnt from public.profiles
  where organization_id = org_a and legal_name like '%' || chr(11) || '%';
  if cnt <> 1 then raise exception 'FAIL C2: DB filtert Steuerzeichen — Annahme der Doku stimmt nicht mehr'; end if;

  -- C3: Ueberlaenge. Kein DB-Limit auf den Textfeldern; die 200/150/100 Zeichen
  -- aus schema.ts gelten nur fuer den Weg durch die App.
  update public.profiles set legal_name = repeat('A', 50000) where organization_id = org_a;
  select length(legal_name) into cnt from public.profiles where organization_id = org_a;
  if cnt <> 50000 then raise exception 'FAIL C3: DB begrenzt legal_name auf % Zeichen', cnt; end if;

  -- C4: Unsinnige E-Mail. Kein DB-Format, nur zod.
  update public.profiles set seller_contact_email = 'kein-at-zeichen' where organization_id = org_a;
  select count(*) into cnt from public.profiles
  where organization_id = org_a and seller_contact_email = 'kein-at-zeichen';
  if cnt <> 1 then raise exception 'FAIL C4: DB prueft das E-Mail-Format'; end if;

  raise notice 'OK — Spec 04: Teil A (Akzeptanzkriterien), Teil B (8 Angriffe) und Teil C (4 dokumentierte Grenzen) vollstaendig.';
end $$;
rollback;
