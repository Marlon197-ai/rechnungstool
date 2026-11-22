-- 29 — Security-Review Spec 23 (22.11.2026): Befunde M1, N1, N2, N3
-- (Migrationen 20261122120000_review_spec23_m1_n1_n3, 20261122130000_review_spec23_n2)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   M1  Verwaltete Spalten sind auch beim INSERT gesperrt (Client und intern);
--       issue_quote lehnt "versendet ohne Nummer" ab statt still NULL zu liefern
--   N1  issue_quote schreibt nur fest, wenn die Summen zu den Positionen passen
--   N3  Fremder Mandant bekommt bei der Uebernahme dieselbe Antwort wie RLS —
--       kein Hinweis auf Existenz oder Status fremder Angebote

begin;

do $$
declare
  ua uuid := 'c2901111-1111-4111-8111-111111111111';
  ub uuid := 'c2902222-2222-4222-8222-222222222222';
  org_a uuid; org_b uuid;
  qa uuid; qn uuid; qg uuid; qs uuid; qb_draft uuid; qb_declined uuid;
  blockiert boolean; v_number text; v_counter bigint; v_counter2 bigint;
  msg_draft text; msg_declined text; msg_unknown text; state_declined text; state_unknown text;

  head jsonb := '{
    "issue_date": "2026-11-22", "valid_until": "2026-12-22", "currency": "EUR",
    "buyer_reference": null, "buyer_name": "Kunde GmbH", "buyer_address_line1": "Weg 1",
    "buyer_address_line2": null, "buyer_postal_code": "10115", "buyer_city": "Berlin",
    "buyer_country_code": "DE", "buyer_vat_id": null, "buyer_email": null,
    "intro": null, "notes": null, "is_small_business": false, "small_business_note": null,
    "total_net": "100.00", "total_tax": "19.00", "total_gross": "119.00",
    "tax_breakdown": [{"taxCategory":"S","taxRate":"19.00","taxableAmount":"100.00","taxAmount":"19.00","exemptionReason":null}]
  }';
  items jsonb := '[
    {"position":1,"description":"A","quantity":"1","unit_price":"60.00","tax_rate":"19","tax_category":"S","unit_code":"C62","line_net":"60.00"},
    {"position":2,"description":"B","quantity":"2","unit_price":"20.00","tax_rate":"19","tax_category":"S","unit_code":"C62","line_net":"40.00"}
  ]';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c29-a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c29-b@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  if org_a is null or org_b is null then raise exception 'SETUP: keine Organisationen'; end if;

  -- ==========================================================================
  -- M1 — verwaltete Spalten beim INSERT (als Mitglied)
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  blockiert := false;
  begin
    insert into public.quotes (id, organization_id, valid_until, pdf_path, pdf_sha256)
    values ('c2900000-0000-4000-8000-00000000000a', org_a, '2026-12-22',
            org_a::text || '/quotes/c2900000-0000-4000-8000-00000000000a/angebot.pdf', repeat('a', 64));
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL M1a: pdf_path/pdf_sha256 beim Anlegen gesetzt'; end if;

  blockiert := false;
  begin
    insert into public.quotes (organization_id, valid_until, sent_at)
    values (org_a, '2026-12-22', now() - interval '1 year');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL M1b: sent_at beim Anlegen gesetzt'; end if;

  blockiert := false;
  begin
    insert into public.quotes (organization_id, valid_until, decided_at)
    values (org_a, '2026-12-22', now());
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL M1c: decided_at beim Anlegen gesetzt'; end if;

  -- Der normale Weg bleibt offen.
  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-22') returning id into qa;
  if qa is null then raise exception 'FAIL M1d: normaler Entwurf nicht anlegbar'; end if;

  -- Auch intern (Service-Rolle/Direktverbindung) nicht: niemand legt Angebote
  -- mit Versandstand an, die Felder setzen nur die Uebergaenge.
  reset role;
  perform set_config('request.jwt.claims', '', true);
  blockiert := false;
  begin
    insert into public.quotes (organization_id, valid_until, sent_at)
    values (org_a, '2026-12-22', now());
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL M1e: intern sent_at beim Anlegen gesetzt'; end if;

  -- issue_quote: "versendet ohne Nummer" ist ein Fehler, kein stilles NULL.
  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-22') returning id into qs;
  perform set_config('quote.transition', qs::text, true);
  update public.quotes set sent_at = now() where id = qs;
  perform set_config('quote.transition', '', true);

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;
  blockiert := false;
  begin
    v_number := public.issue_quote(qs);
  exception when others then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL M1f: issue_quote lieferte still %', coalesce(v_number, 'NULL'); end if;

  -- ==========================================================================
  -- N1 — Summen muessen zu den Positionen passen
  -- ==========================================================================
  reset role;   -- quote_counters liest nur der Owner
  select last_value into v_counter from public.quote_counters
   where organization_id = org_a and year = 2026;
  set local role authenticated;

  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-22') returning id into qn;
  perform public.update_quote_draft(qn, org_a,
    head || '{"total_net":"1.00","total_tax":"0.00","total_gross":"1.00"}', items);
  blockiert := false;
  begin
    perform public.issue_quote(qn);
  exception when invalid_parameter_value then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL N1a: Netto passt nicht zu den Positionen, trotzdem versendet'; end if;

  insert into public.quotes (organization_id, valid_until) values (org_a, '2026-12-22') returning id into qg;
  perform public.update_quote_draft(qg, org_a, head || '{"total_gross":"999.00"}', items);
  blockiert := false;
  begin
    perform public.issue_quote(qg);
  exception when invalid_parameter_value then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL N1b: Brutto <> Netto + Steuer, trotzdem versendet'; end if;

  reset role;
  select last_value into v_counter2 from public.quote_counters
   where organization_id = org_a and year = 2026;
  set local role authenticated;
  if v_counter2 is distinct from v_counter then
    raise exception 'FAIL N1c: abgelehnter Versand hat Nummer verbraucht (% -> %)', v_counter, v_counter2;
  end if;

  -- Stimmige Summen: Versand geht.
  perform public.update_quote_draft(qa, org_a, head, items);
  v_number := public.issue_quote(qa);
  if v_number is null then raise exception 'FAIL N1d: stimmiges Angebot nicht versendet'; end if;

  -- ==========================================================================
  -- N3 — fremder Mandant: eine Antwort fuer alles
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  insert into public.quotes (organization_id, valid_until) values (org_b, '2026-12-22') returning id into qb_draft;
  insert into public.quotes (organization_id, valid_until) values (org_b, '2026-12-22') returning id into qb_declined;
  perform public.update_quote_draft(qb_declined, org_b, head, items);
  perform public.issue_quote(qb_declined);
  perform public.set_quote_decision(qb_declined, 'declined');

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);

  begin
    insert into public.invoices (organization_id, quote_id) values (org_b, qb_draft);
    raise exception 'FAIL N3a: Rechnung im fremden Mandanten angelegt';
  exception when insufficient_privilege then msg_draft := sqlerrm;
  end;

  begin
    insert into public.invoices (organization_id, quote_id) values (org_b, qb_declined);
    raise exception 'FAIL N3b: Rechnung im fremden Mandanten angelegt';
  exception when others then msg_declined := sqlerrm; state_declined := sqlstate;
  end;

  begin
    insert into public.invoices (organization_id, quote_id) values (org_b, gen_random_uuid());
    raise exception 'FAIL N3c: Rechnung im fremden Mandanten angelegt';
  exception when others then msg_unknown := sqlerrm; state_unknown := sqlstate;
  end;

  if state_declined <> '42501' or state_unknown <> '42501'
     or msg_declined <> msg_draft or msg_unknown <> msg_draft then
    raise exception 'FAIL N3d: unterscheidbare Antworten: [%] [% %] [% %]',
      msg_draft, state_declined, msg_declined, state_unknown, msg_unknown;
  end if;

  -- Fremdes Angebot unberuehrt.
  reset role;
  if (select status from public.quotes where id = qb_draft) <> 'draft'
     or (select number from public.quotes where id = qb_draft) is not null then
    raise exception 'FAIL N3e: fremdes Angebot veraendert';
  end if;

  -- Eigene Uebernahme geht weiter.
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;
  insert into public.invoices (organization_id, quote_id) values (org_a, qa);
  if (select status from public.quotes where id = qa) <> 'invoiced' then
    raise exception 'FAIL N3f: eigene Uebernahme gescheitert';
  end if;

  reset role;

  -- ==========================================================================
  -- N2 — Rueckweg im Reservierungsfenster (Migration 20261122130000)
  -- ==========================================================================
  -- Verhalten (Loeschen ueber die Storage-API, bestaetigtes PDF bleibt) prueft
  -- scripts/e2e-quote-b.ts Abschnitt 7; direktes SQL-DELETE auf
  -- storage.objects sperrt Supabase selbst. Hier: Die einzige DELETE-Policy
  -- fuer Angebots-PDFs haengt an derselben Bedingung wie das Ablegen.
  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'quote_pdf_unconfirmed_delete' and cmd = 'DELETE'
       and roles = '{authenticated}' and qual like '%is_quote_pdf_path%')
  then
    raise exception 'FAIL N2a: DELETE-Policy fuer unbestaetigte Angebots-PDFs fehlt';
  end if;
  if (select count(*) from pg_policies
       where schemaname = 'storage' and tablename = 'objects' and cmd = 'DELETE'
         and qual like '%quote%') <> 1 then
    raise exception 'FAIL N2b: mehr als eine DELETE-Policy auf Angebots-PDFs';
  end if;

  raise notice 'OK — Review Spec 23: M1, N1, N2, N3';
end;
$$;

select '29-review-spec23: alle Pruefungen bestanden' as ergebnis;
rollback;
