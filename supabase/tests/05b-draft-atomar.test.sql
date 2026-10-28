-- 05b — Entwurf atomar speichern und loeschen (Review 02.10.2026, Befund B5)
-- (Migration 20261027100000_review_b5_draft_atomar)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Kopf und Positionen kommen gemeinsam an
--   2  scheitern die Positionen, bleibt auch der Kopf unveraendert
--   3  fremder Mandant / falscher Mandant: false, nichts geaendert
--   4  nur fuer `authenticated` ausfuehrbar
--   5  Loeschen des Kopfes nimmt die Positionen in derselben Anweisung mit

begin;

do $$
declare
  ua uuid := 'c05b1111-1111-4111-8111-111111111111';
  ub uuid := 'c05b2222-2222-4222-8222-222222222222';
  org_a uuid; org_b uuid;
  inv uuid;
  ok boolean; blockiert boolean;
  cnt int; v_net numeric; v_name text;

  head jsonb := '{
    "document_type": 380, "currency": "EUR", "issue_date": "2026-10-01",
    "service_date": null, "buyer_reference": null, "notes": null,
    "buyer_name": "Neu GmbH", "buyer_address_line1": "Weg 1", "buyer_address_line2": null,
    "buyer_postal_code": "10115", "buyer_city": "Berlin", "buyer_country_code": "DE",
    "buyer_vat_id": null, "buyer_email": null,
    "total_net": "100.00", "total_tax": "19.00", "total_gross": "119.00",
    "tax_breakdown": [{"taxCategory":"S","taxRate":"19.00","taxableAmount":"100.00","taxAmount":"19.00","exemptionReason":null}],
    "is_small_business": false, "small_business_note": null, "output_mode": "erechnung"
  }';
  items jsonb := '[
    {"position":1,"description":"A","quantity":"1","unit_price":"60.00","tax_rate":"19","tax_category":"S","unit_code":"C62","line_net":"60.00"},
    {"position":2,"description":"B","quantity":"1","unit_price":"40.00","tax_rate":"19","tax_category":"S","unit_code":"C62","line_net":"40.00"}
  ]';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c05b-a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c05b-b@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  if org_a is null or org_b is null then raise exception 'SETUP: keine Organisationen'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  insert into public.invoices (organization_id, buyer_name, total_net, total_tax, total_gross)
  values (org_a, 'Alt AG', 10, 1.9, 11.9) returning id into inv;
  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (inv, 1, 'Alt', 1, 10, 19, 'S', 'C62', 10);

  -- ==========================================================================
  -- 1 — gemeinsam
  -- ==========================================================================
  ok := public.update_invoice_draft(inv, org_a, head, items);
  if not ok then raise exception 'FAIL 1a: Entwurf nicht gespeichert'; end if;
  select total_net, buyer_name into v_net, v_name from public.invoices where id = inv;
  select count(*) into cnt from public.invoice_items where invoice_id = inv;
  if v_net <> 100 or v_name <> 'Neu GmbH' or cnt <> 2 then
    raise exception 'FAIL 1b: Kopf % / % , Positionen %', v_net, v_name, cnt;
  end if;

  -- ==========================================================================
  -- 2 — scheitern die Positionen, bleibt der Kopf
  -- ==========================================================================
  blockiert := false;
  begin
    perform public.update_invoice_draft(inv, org_a,
      head || '{"total_net":"500.00","buyer_name":"Halb GmbH"}', '{"kein":"array"}');
  exception when invalid_parameter_value then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 2a: ungueltige Positionen angenommen'; end if;
  select total_net, buyer_name into v_net, v_name from public.invoices where id = inv;
  select count(*) into cnt from public.invoice_items where invoice_id = inv;
  if v_net <> 100 or v_name <> 'Neu GmbH' or cnt <> 2 then
    raise exception 'FAIL 2b: Kopf halb gespeichert (% / %, Positionen %)', v_net, v_name, cnt;
  end if;

  -- ==========================================================================
  -- 3 — Mandant
  -- ==========================================================================
  ok := public.update_invoice_draft(inv, org_b, head || '{"buyer_name":"X"}', items);
  if ok then raise exception 'FAIL 3a: falscher Mandant angenommen'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  ok := public.update_invoice_draft(inv, org_a, head || '{"buyer_name":"X"}', '[]');
  if ok then raise exception 'FAIL 3b: fremder Mandant hat gespeichert'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  select buyer_name into v_name from public.invoices where id = inv;
  select count(*) into cnt from public.invoice_items where invoice_id = inv;
  if v_name <> 'Neu GmbH' or cnt <> 2 then raise exception 'FAIL 3c: Entwurf veraendert'; end if;

  -- ==========================================================================
  -- 4 — Rechte
  -- ==========================================================================
  reset role;
  set local role anon;
  blockiert := false;
  begin perform public.update_invoice_draft(inv, org_a, head, items);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4: anon darf speichern'; end if;
  reset role;

  -- ==========================================================================
  -- 5 — Loeschen nimmt die Positionen mit
  -- ==========================================================================
  set local role authenticated;
  delete from public.invoices where id = inv and status = 'draft';
  reset role;
  select count(*) into cnt from public.invoice_items where invoice_id = inv;
  if cnt <> 0 then raise exception 'FAIL 5: % Positionen ohne Kopf', cnt; end if;

  raise notice 'OK — 05b: Entwurf atomar speichern und loeschen';
end $$;

rollback;
