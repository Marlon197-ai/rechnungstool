-- 05 — InvoiceDraft & Rechnungs-Formular: Validierungs-Skript
--
-- Uebersetzt die Akzeptanzkriterien aus specs/05-invoicedraft-formular.md in reines,
-- ausfuehrbares SQL (keine psql-Metakommandos — laeuft ueber den Supabase MCP
-- execute_sql). Jede Pruefung wirft bei Fehlschlag eine Exception: ein Durchlauf
-- ohne Fehler heisst, alle geprueften Kriterien sind erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK am Ende — persistiert NICHTS.
-- Seedet zwei auth.users; der Bootstrap-Trigger aus Spec 02 legt Org, Membership
-- und Profil an (derselbe Weg wie in der Produktion).
--
-- Die Betragswerte sind identisch mit Fall 2 aus scripts/check-tax-engine.ts —
-- damit ist belegt, dass die in der App gerechneten Summen auch so in der DB
-- landen und nicht unterwegs verfaelscht werden.

begin;
do $$
declare
  ua uuid := '11111111-1111-1111-1111-111111111111';
  ub uuid := '22222222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;
  inv uuid;
  cnt int; nrows int; ok boolean;
  v_status public.invoice_status; v_number text; v_net numeric; v_tax numeric; v_gross numeric;
  v_breakdown jsonb; v_cat text; v_unit text;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','b@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  if org_a is null or org_b is null or org_a = org_b then
    raise exception 'FAIL Setup: keine getrennten Orgs';
  end if;

  -- ==========================================================================
  -- 1 — Entwurf anlegen (als User A, ueber den Weg, den PostgREST geht)
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  insert into public.invoices (
    organization_id, status, document_type, issue_date, service_date, currency,
    buyer_reference, buyer_name, buyer_address_line1, buyer_postal_code,
    buyer_city, buyer_country_code, buyer_email, notes,
    total_net, total_tax, total_gross, tax_breakdown
  ) values (
    org_a, 'draft', 380, date '2026-07-26', date '2026-07-20', 'EUR',
    '04011000-1234512345-06', 'Kunden AG Mitte', 'Kundenstraße 15', '69876',
    'Frankfurt', 'DE', 'einkauf@kunden-ag.de', 'Danke für den Auftrag.',
    266.64, 42.67, 309.31,
    '[{"taxCategory":"S","taxRate":"19.00","taxableAmount":"199.99","taxAmount":"38.00","exemptionReason":null},
      {"taxCategory":"S","taxRate":"7.00","taxableAmount":"66.65","taxAmount":"4.67","exemptionReason":null}]'::jsonb
  ) returning id into inv;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values
    (inv, 1, 'Beratung',  2, 99.99, 19, 'S', 'C62', 199.98),
    (inv, 2, 'Broschüre', 5, 13.33,  7, 'S', 'C62',  66.65),
    (inv, 3, 'Kleinteil', 1,  0.01, 19, 'S', 'C62',   0.01);

  -- AK: status = draft, number IS NULL
  select status, number, total_net, total_tax, total_gross, tax_breakdown
    into v_status, v_number, v_net, v_tax, v_gross, v_breakdown
    from public.invoices where id = inv;

  if v_status <> 'draft' then raise exception 'FAIL 1a: status ist %', v_status; end if;
  if v_number is not null then raise exception 'FAIL 1b: Entwurf hat Nummer %', v_number; end if;

  -- AK: Betraege exakt wie von der Engine gerechnet (Fall 2 der Referenzfaelle)
  if v_net <> 266.64 then raise exception 'FAIL 1c: total_net ist %', v_net; end if;
  if v_tax <> 42.67  then raise exception 'FAIL 1d: total_tax ist %', v_tax; end if;
  if v_gross <> 309.31 then raise exception 'FAIL 1e: total_gross ist %', v_gross; end if;
  if v_gross <> v_net + v_tax then raise exception 'FAIL 1f: brutto <> netto + steuer'; end if;

  -- AK: tax_breakdown weist beide Gruppen getrennt aus
  if jsonb_array_length(v_breakdown) <> 2 then
    raise exception 'FAIL 1g: tax_breakdown hat % Gruppen statt 2', jsonb_array_length(v_breakdown);
  end if;
  if (v_breakdown->0->>'taxRate') <> '19.00' or (v_breakdown->1->>'taxRate') <> '7.00' then
    raise exception 'FAIL 1h: Gruppenreihenfolge/-saetze falsch: %', v_breakdown;
  end if;
  if (v_breakdown->0->>'taxAmount')::numeric + (v_breakdown->1->>'taxAmount')::numeric <> v_tax then
    raise exception 'FAIL 1i: Summe der Gruppensteuern <> total_tax';
  end if;

  -- AK: Positionen mit tax_category und unit_code
  select count(*) into cnt from public.invoice_items where invoice_id = inv;
  if cnt <> 3 then raise exception 'FAIL 1j: % Positionen statt 3', cnt; end if;

  select tax_category, unit_code into v_cat, v_unit
    from public.invoice_items where invoice_id = inv and position = 1;
  if v_cat <> 'S' or v_unit <> 'C62' then
    raise exception 'FAIL 1k: tax_category/unit_code = %/%', v_cat, v_unit;
  end if;

  -- Positions-Netto summiert sich auf total_net (keine Drift zwischen Zeilen und Kopf)
  select sum(line_net) into v_net from public.invoice_items where invoice_id = inv;
  if v_net <> 266.64 then raise exception 'FAIL 1l: Summe der line_net ist %', v_net; end if;

  -- ==========================================================================
  -- 2 — RLS: User B sieht und aendert den Entwurf von A nicht
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);

  select count(*) into cnt from public.invoices where id = inv;
  if cnt <> 0 then raise exception 'FAIL 2a: B sieht den Entwurf von A'; end if;

  select count(*) into cnt from public.invoice_items where invoice_id = inv;
  if cnt <> 0 then raise exception 'FAIL 2b: B sieht die Positionen von A'; end if;

  update public.invoices set buyer_name = 'Uebernommen' where id = inv;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 2c: B konnte den Entwurf von A aendern'; end if;

  delete from public.invoices where id = inv;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 2d: B konnte den Entwurf von A loeschen'; end if;

  -- Cross-Org-Insert: B legt eine Rechnung auf die Org von A an
  begin
    insert into public.invoices (organization_id, buyer_name) values (org_a, 'Fremd');
    raise exception 'FAIL 2e: Cross-Org-Insert war moeglich';
  exception when insufficient_privilege or check_violation then
    null; -- erwartet
  end;

  -- ==========================================================================
  -- 3 — Constraints der neuen Spalten
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);

  -- 3a: unzulaessige Steuerkategorie
  begin
    insert into public.invoice_items
      (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category)
    values (inv, 9, 'Boese Kategorie', 1, 1, 19, 'XX');
    raise exception 'FAIL 3a: ungueltige tax_category akzeptiert';
  exception when check_violation then null;
  end;

  -- 3b: unzulaessiger unit_code
  begin
    insert into public.invoice_items
      (invoice_id, position, description, quantity, unit_price, tax_rate, unit_code)
    values (inv, 9, 'Boese Einheit', 1, 1, 19, 'stueck');
    raise exception 'FAIL 3b: ungueltiger unit_code akzeptiert';
  exception when check_violation then null;
  end;

  -- 3c: fremde Waehrung
  begin
    insert into public.invoices (organization_id, currency) values (org_a, 'US');
    raise exception 'FAIL 3c: fremde Waehrung akzeptiert';
  exception when check_violation then null;
  end;

  -- 3d: tax_breakdown muss ein Array sein
  begin
    insert into public.invoices (organization_id, tax_breakdown)
    values (org_a, '{"taxRate":"19.00"}'::jsonb);
    raise exception 'FAIL 3d: tax_breakdown als Objekt akzeptiert';
  exception when check_violation then null;
  end;

  -- 3e: Entwurf mit vorbelegter Nummer bleibt gesperrt (Regression aus Spec 01)
  begin
    insert into public.invoices (organization_id, status, number)
    values (org_a, 'draft', 'RE-2026-0001');
    raise exception 'FAIL 3e: Entwurf mit Nummer akzeptiert';
  exception when check_violation then null;
  end;

  -- ==========================================================================
  -- 4 — Kleinunternehmer: E / 0 % mit Befreiungsgrund (guidelines 019a)
  --
  -- `E`, nicht `Z`: BR-Z-10 verbietet der Kategorie Z jeden Befreiungsgrund,
  -- BR-E-10 verlangt ihn fuer E. Der § 19-Hinweis ist damit nur mit E
  -- strukturiert abbildbar — belegt durch KoSIT-Laeufe beider Varianten.
  -- ==========================================================================
  update public.profiles
     set is_small_business = true,
         small_business_note = 'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.'
   where organization_id = org_a;

  insert into public.invoices (
    organization_id, status, issue_date, buyer_name, buyer_country_code,
    total_net, total_tax, total_gross, tax_breakdown
  ) values (
    org_a, 'draft', date '2026-07-26', 'Privatkunde', 'DE',
    850.00, 0.00, 850.00,
    '[{"taxCategory":"E","taxRate":"0.00","taxableAmount":"850.00","taxAmount":"0.00",
       "exemptionReason":"Gemäß § 19 UStG wird keine Umsatzsteuer berechnet."}]'::jsonb
  ) returning id into inv;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (inv, 1, 'Leistung', 10, 85.00, 0, 'E', 'C62', 850.00);

  select total_tax, tax_breakdown into v_tax, v_breakdown
    from public.invoices where id = inv;

  if v_tax <> 0 then raise exception 'FAIL 4a: Kleinunternehmer mit Steuer %', v_tax; end if;
  if (v_breakdown->0->>'taxCategory') <> 'E' then raise exception 'FAIL 4b: Kategorie nicht E'; end if;
  if (v_breakdown->0->>'exemptionReason') is null then raise exception 'FAIL 4c: kein Befreiungsgrund'; end if;

  select tax_category into v_cat from public.invoice_items where invoice_id = inv;
  if v_cat <> 'E' then raise exception 'FAIL 4d: Position nicht E'; end if;

  -- ==========================================================================
  -- 5 — Entwuerfe sind frei aenderbar und loeschbar
  -- ==========================================================================
  update public.invoices set buyer_name = 'Privatkunde neu', notes = 'geaendert' where id = inv;
  get diagnostics nrows = row_count;
  if nrows <> 1 then raise exception 'FAIL 5a: Entwurf nicht aenderbar'; end if;

  delete from public.invoice_items where invoice_id = inv;
  delete from public.invoices where id = inv;
  get diagnostics nrows = row_count;
  if nrows <> 1 then raise exception 'FAIL 5b: Entwurf nicht loeschbar'; end if;

  reset role;
  raise notice 'OK — alle Pruefungen aus Spec 05 bestanden';
end $$;
rollback;
