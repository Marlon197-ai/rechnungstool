-- 08 — Storno: Fixtures fuer den End-to-End-Lauf (scripts/e2e-storno.ts)
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber den Supabase
-- MCP `execute_sql`.
--
-- ## Vorbedingung: das Passwort kommt von aussen
--
-- Bis zum 25.08.2026 stand es hier im Klartext. Mit Spec 15 liegt das Repo
-- unter Versionskontrolle, und ein funktionierendes Zugangsdatum der
-- Entwicklungsdatenbank haette dauerhaft in der Historie gestanden
-- (`rules/security.md`). Das Skript liest es deshalb aus einer Laufzeit-
-- Einstellung und bricht ab, wenn sie fehlt — es gibt bewusst keinen
-- Vorgabewert, der still das falsche Konto anlegen koennte.
--
-- Vor diesem Skript in derselben Transaktion ausfuehren:
--
--   set local e2e.password = '<derselbe Wert wie E2E_PASSWORD des Laufs>';
--
--
-- ACHTUNG: Dieses Skript **persistiert**. Es ist kein Test, sondern der
-- Aufbau des Zustands, den `scripts/e2e-storno.ts` voraussetzt. Zwei der
-- Fixtures werden dabei per `public.finalize_invoice` festgeschrieben und sind
-- danach **unveraenderbar** (rules/invoicing.md, CLAUDE.md Prinzip 4) — sie
-- lassen sich nicht mehr entfernen. Der Lauf gehoert deshalb in die
-- Entwicklungsdatenbank, nicht in eine Produktivinstanz.
--
-- Bis zum 07.08.2026 wurde dieser Zustand ad hoc per SQL hergestellt und
-- nirgends festgehalten — der Grund, warum der ausstehende E2E-Lauf mehrfach
-- verschoben wurde. Er steht jetzt hier.
--
-- ## Was entsteht
--
--   Nutzer A  storno-a@rechnungstool.test   eigener Mandant, rechnungsbereit
--   Nutzer B  storno-b@rechnungstool.test   eigener Mandant, leer (RLS-Gegenprobe)
--
--   E2E_INVOICE_ID     Entwurf 380, Kaeufer mit E-Mail (BT-58) — Abschnitt 1 der
--                      E2E schreibt ihn ueber die App fest und storniert ihn
--   E2E_DRAFT_ID       beliebiger Entwurf — Guard "Entwurf wird nicht storniert"
--   E2E_BROKEN_ID      festgeschrieben, aber **ohne** Kaeufer-E-Mail: der
--                      Storno-Preflight dieses Belegs scheitert an KoSIT
--                      (BT-58 ist XRechnung-Pflicht). Per SQL festgeschrieben,
--                      weil die App ihn genau deshalb nicht festschreiben wuerde.
--   E2E_B2_INVOICE_ID  festgeschrieben, Flip fehlt (Original steht auf finalized)
--   E2E_B2_STORNO_ID   ihr exakter Spiegel, festgeschrieben, `cancel_invoice`
--                      bewusst **nicht** aufgerufen — der Zustand, den B2 heilt
--
-- ## Warum B2 per SQL
--
-- Seit dem R1-Fix (07.08.2026) laesst sich "Gegenbeleg festgeschrieben, Original
-- noch finalized" nicht mehr durch die App herstellen: Der Weg dorthin war
-- `POST /finalize` auf einen 384-Entwurf, und genau den weist Abschnitt 11 der
-- E2E jetzt als Angriff nach. Der geschlossene Angriffsweg war zugleich der Weg,
-- auf dem ein Test seinen Zustand aufbaute.
--
-- ## Danach
--
-- Die ausgegebenen UUIDs als Umgebungsvariablen setzen, dann
-- `npx tsx scripts/e2e-storno.ts` gegen den laufenden Dev-Server.

-- Keine eigene Transaktionsklammer: Der MCP `execute_sql` fuehrt die Anweisung
-- bereits in einer Transaktion aus. `set local role` weiter unten setzt genau
-- die voraus.

do $$
declare
  ua uuid := '08e2e0a0-0000-4000-8000-000000000001';
  ub uuid := '08e2e0b0-0000-4000-8000-000000000002';
  -- Kein Vorgabewert: siehe Kopf. `true` als zweites Argument liefert NULL
  -- statt eines Fehlers, damit die Meldung unten die verstaendliche ist.
  pw text := nullif(current_setting('e2e.password', true), '');
  org_a uuid;
  v_token text;
  v_invoice uuid; v_draft uuid; v_broken uuid; v_b2 uuid; v_b2s uuid;
  nummer text;
  -- Der Verkaeufer-Snapshot muss `draftSellerSchema` erfuellen: Der
  -- Storno-Builder liest ihn aus der Originalzeile (storno.ts:166) und bricht
  -- ab, wenn ein Feld fehlt. Deshalb alle Schluessel, auch die leeren.
  seller jsonb := jsonb_build_object(
    'legalName',    'Storno Lieferant GmbH',
    'addressLine1', 'Musterweg 3',
    'addressLine2', null,
    'postalCode',   '10115',
    'city',         'Berlin',
    'countryCode',  'DE',
    'vatId',        'DE123456789',
    'taxNumber',    '12/345/67890',
    'contactName',  'Anna Beispiel',
    'contactPhone', '+49 30 1234567',
    'contactEmail', 'kontakt@storno-lieferant.test'
  );
  brk   jsonb := '[{"taxCategory":"S","taxRate":"19","taxableAmount":"200.00","taxAmount":"38.00","exemptionReason":null}]'::jsonb;
  b2brk jsonb := '[{"taxCategory":"S","taxRate":"19","taxableAmount":"50.00","taxAmount":"9.50","exemptionReason":null}]'::jsonb;
  b2neg jsonb := '[{"taxCategory":"S","taxRate":"19","taxableAmount":"-50.00","taxAmount":"-9.50","exemptionReason":null}]'::jsonb;
begin
  -- ==========================================================================
  -- Vorbedingung
  -- ==========================================================================
  -- Fail-closed, bevor irgendetwas entsteht: Zwei der Fixtures werden weiter
  -- unten festgeschrieben und sind danach unloeschbar. Ein Abbruch nach dem
  -- ersten Insert waere teurer als einer davor.
  if pw is null then
    raise exception
      'e2e.password ist nicht gesetzt. Vor diesem Skript in derselben Transaktion ausfuehren: set local e2e.password = ''<wert>''; (derselbe Wert wie E2E_PASSWORD des Laufs). Ein Vorgabewert steht hier seit dem 25.08.2026 bewusst nicht mehr.';
  end if;

  -- ==========================================================================
  -- 0 — Nutzer
  -- ==========================================================================
  -- Der Bootstrap-Trigger (Spec 02) legt zu jedem neuen `auth.users`-Eintrag
  -- Organisation, Profil und Mitgliedschaft an — hier wird nichts davon von
  -- Hand gesetzt.
  --
  -- Das Passwort wird als bcrypt-Hash geschrieben, weil das Skript sich ueber
  -- `signInWithPassword` anmeldet: ein leerer `encrypted_password` wie in den
  -- pgTAP-Fixtures reicht dafuer nicht.
  if not exists (select 1 from auth.users where id = ua) then
    insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            raw_app_meta_data, raw_user_meta_data,
                            -- Leerstring, nicht NULL: GoTrue scheitert an per SQL
                            -- angelegten Nutzern mit NULL in den Token-Spalten mit
                            -- HTTP 500 (learning.md, Spec-09-Debrief).
                            confirmation_token, recovery_token,
                            email_change_token_new, email_change)
    values (ua, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            'storno-a@rechnungstool.test',
            extensions.crypt(pw, extensions.gen_salt('bf')),
            now(), now(), now(),
            '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
            '', '', '', '');

    insert into auth.identities (id, user_id, identity_data, provider, provider_id,
                                 last_sign_in_at, created_at, updated_at)
    values (extensions.gen_random_uuid(), ua,
            jsonb_build_object('sub', ua::text, 'email', 'storno-a@rechnungstool.test',
                               'email_verified', true),
            'email', ua::text, now(), now(), now());
  end if;

  if not exists (select 1 from auth.users where id = ub) then
    insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            raw_app_meta_data, raw_user_meta_data,
                            -- Leerstring, nicht NULL: GoTrue scheitert an per SQL
                            -- angelegten Nutzern mit NULL in den Token-Spalten mit
                            -- HTTP 500 (learning.md, Spec-09-Debrief).
                            confirmation_token, recovery_token,
                            email_change_token_new, email_change)
    values (ub, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            'storno-b@rechnungstool.test',
            extensions.crypt(pw, extensions.gen_salt('bf')),
            now(), now(), now(),
            '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
            '', '', '', '');

    insert into auth.identities (id, user_id, identity_data, provider, provider_id,
                                 last_sign_in_at, created_at, updated_at)
    values (extensions.gen_random_uuid(), ub,
            jsonb_build_object('sub', ub::text, 'email', 'storno-b@rechnungstool.test',
                               'email_verified', true),
            'email', ub::text, now(), now(), now());
  end if;

  select organization_id into org_a from public.memberships where user_id = ua;
  if org_a is null then raise exception 'SETUP: Nutzer A hat keine Mitgliedschaft'; end if;

  -- ==========================================================================
  -- 1 — Stammdaten von A: rechnungsbereit im Sinne von getProfileReadiness
  -- ==========================================================================
  -- BR-DE-2..7 und BR-DE-16 (USt-IdNr. ODER Steuernummer) — sonst weist der
  -- Finalisierungs-Pfad den Beleg ab, bevor KoSIT ueberhaupt laeuft.
  update public.profiles
     set legal_name           = seller->>'legalName',
         address_line1        = seller->>'addressLine1',
         postal_code          = seller->>'postalCode',
         city                 = seller->>'city',
         country_code         = seller->>'countryCode',
         vat_id               = seller->>'vatId',
         tax_number           = seller->>'taxNumber',
         seller_contact_name  = seller->>'contactName',
         seller_contact_phone = seller->>'contactPhone',
         seller_contact_email = seller->>'contactEmail',
         is_small_business    = false
   where organization_id = org_a;

  -- ==========================================================================
  -- 2 — Fixtures unter der Session von A, also unter scharfer RLS
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  select secret into v_token from private.gate_secrets where name = 'finalize';
  if v_token is null then raise exception 'SETUP: Gate-Secret "finalize" ist nicht gesetzt'; end if;

  set local role authenticated;

  -- 2a — E2E_INVOICE_ID: bleibt Entwurf. Abschnitt 1 der E2E schreibt ihn ueber
  --      die App fest, Abschnitt 5 storniert ihn.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_address_line1, buyer_postal_code,
                               buyer_city, buyer_country_code, buyer_email,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, current_date, 'Kunden AG', 'Hauptstrasse 1', '69876',
          'Frankfurt', 'DE', 'rechnung@kunden-ag.test', 200, 38, 238, brk)
  returning id into v_invoice;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (v_invoice, 1, 'Beratungsleistung', 2, 100, 19, 'S', 'C62', 200);

  -- 2b — E2E_DRAFT_ID: nur Guard-Ziel, muss nichts koennen.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_country_code)
  values (org_a, 'draft', 380, current_date, 'Entwurf AG', 'DE')
  returning id into v_draft;

  -- 2c — E2E_BROKEN_ID: festgeschrieben, aber ohne Kaeufer-E-Mail. Sein Storno
  --      scheitert im Preflight an KoSIT — der Nachweis der Gap-Sicherheit.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_address_line1, buyer_postal_code,
                               buyer_city, buyer_country_code,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, current_date, 'Ohne Mail GmbH', 'Nebenweg 7', '20095',
          'Hamburg', 'DE', 200, 38, 238, brk)
  returning id into v_broken;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (v_broken, 1, 'Beratungsleistung', 2, 100, 19, 'S', 'C62', 200);

  select public.finalize_invoice(
    v_broken, v_token, public.invoice_fingerprint(v_broken), seller,
    'zugferd-2.3:en16931+xrechnung-3.0.2:cii',
    org_a::text || '/' || v_broken::text || '/zugferd.pdf',
    org_a::text || '/' || v_broken::text || '/xrechnung.xml'
  ) into nummer;

  -- 2d — B2-Paar: Original festgeschrieben, exakter Spiegel festgeschrieben,
  --      `public.cancel_invoice` bewusst NICHT aufgerufen.
  insert into public.invoices (organization_id, status, document_type, issue_date,
                               buyer_name, buyer_address_line1, buyer_postal_code,
                               buyer_city, buyer_country_code, buyer_email,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 380, current_date, 'Haengender Flip AG', 'Ringweg 2', '50667',
          'Koeln', 'DE', 'rechnung@haengender-flip.test', 50, 9.50, 59.50, b2brk)
  returning id into v_b2;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (v_b2, 1, 'Wartung', 1, 50, 19, 'S', 'C62', 50);

  select public.finalize_invoice(
    v_b2, v_token, public.invoice_fingerprint(v_b2), seller,
    'zugferd-2.3:en16931+xrechnung-3.0.2:cii',
    org_a::text || '/' || v_b2::text || '/zugferd.pdf',
    org_a::text || '/' || v_b2::text || '/xrechnung.xml'
  ) into nummer;

  insert into public.invoices (organization_id, status, document_type, issue_date,
                               cancels_invoice_id,
                               buyer_name, buyer_address_line1, buyer_postal_code,
                               buyer_city, buyer_country_code, buyer_email,
                               total_net, total_tax, total_gross, tax_breakdown)
  values (org_a, 'draft', 384, current_date, v_b2,
          'Haengender Flip AG', 'Ringweg 2', '50667',
          'Koeln', 'DE', 'rechnung@haengender-flip.test', -50, -9.50, -59.50, b2neg)
  returning id into v_b2s;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (v_b2s, 1, 'Wartung', -1, 50, 19, 'S', 'C62', -50);

  select public.finalize_invoice(
    v_b2s, v_token, public.invoice_fingerprint(v_b2s), seller,
    'zugferd-2.3:en16931+xrechnung-3.0.2:cii',
    org_a::text || '/' || v_b2s::text || '/zugferd.pdf',
    org_a::text || '/' || v_b2s::text || '/xrechnung.xml'
  ) into nummer;

  reset role;

  -- ==========================================================================
  -- 3 — Vorbedingungen pruefen statt annehmen
  -- ==========================================================================
  if (select status from public.invoices where id = v_b2) <> 'finalized' then
    raise exception 'SETUP: B2-Original steht nicht auf finalized';
  end if;
  if (select status from public.invoices where id = v_b2s) <> 'finalized' then
    raise exception 'SETUP: B2-Spiegel steht nicht auf finalized';
  end if;
  if (select cancelled_by_invoice_id from public.invoices where id = v_b2) is not null then
    raise exception 'SETUP: B2-Original ist bereits geflippt — B2 waere ohne Aussage';
  end if;

  raise notice 'E2E_INVOICE_ID=%', v_invoice;
  raise notice 'E2E_DRAFT_ID=%', v_draft;
  raise notice 'E2E_BROKEN_ID=%', v_broken;
  raise notice 'E2E_B2_INVOICE_ID=%', v_b2;
  raise notice 'E2E_B2_STORNO_ID=%', v_b2s;
end $$;

-- Die UUIDs kommen ueber `raise notice` nicht zurueck. Sie werden deshalb
-- anschliessend ueber die Kaeufernamen abgefragt, die genau dafuer eindeutig
-- gewaehlt sind:
--
--   select case buyer_name
--            when 'Kunden AG'          then 'E2E_INVOICE_ID'
--            when 'Entwurf AG'         then 'E2E_DRAFT_ID'
--            when 'Ohne Mail GmbH'     then 'E2E_BROKEN_ID'
--            when 'Haengender Flip AG' then
--              case when document_type = 380 then 'E2E_B2_INVOICE_ID'
--                   else 'E2E_B2_STORNO_ID' end
--          end as variable,
--          id, status, document_type, number
--     from public.invoices
--    where buyer_name in ('Kunden AG','Entwurf AG','Ohne Mail GmbH','Haengender Flip AG')
--    order by variable;
