-- 21b — Bestellabgleich: Review 04.10.2026 (references/review-spec21-2026-10-04.md)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   H1a  Freigabe einer Teilrechnung entwertet die Pruefung der Geschwister
--   H1b  Der Freigabe-Guard rechnet die Mengen nach (Kante inklusiv,
--        Mengentoleranz, Gutschrift zaehlt nicht)
--   H2   Bestellungen schreibt nur der Sync
--   H3   Toleranzaenderung entwertet offene Pruefungen

begin;

-- Belege gelten als validiert (Review Spec 20, G1); nur in dieser Transaktion.
alter table public.incoming_invoices alter column validated_at set default now();

insert into private.gate_secrets (name, secret)
values ('incoming_checks', 'test-secret-review21-0123456789abcdef0123')
on conflict (name) do update set secret = excluded.secret;

do $$
declare
  tok constant text := 'test-secret-review21-0123456789abcdef0123';
  ua uuid := 'c21b1111-1111-4111-8111-111111111111';
  org_a uuid;
  po uuid; pl uuid;
  inv_a uuid; inv_b uuid; inv_c uuid; inv_gs uuid;
  la uuid; lb uuid; lc uuid; lgs uuid;
  v_stale boolean;
  v_msg text;
  blockiert boolean;
  cnt int;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e21b@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  -- Bestellung: 4 Stueck
  perform public.upsert_purchase_order(org_a, 'csv', 'PO-1',
    '{"order_number":"PO-1","order_number_normalized":"PO1","order_date":"2026-08-01","supplier_key":"DE1","supplier_name":"L","supplier_vat_id":"DE1"}',
    '[{"line_number":1,"article_number":"A","description":"Wartung","quantity":"4","unit_code":"HUR","unit_price":"100.00","tax_rate":"19"}]');
  select id into po from public.purchase_orders where organization_id = org_a;
  select id into pl from public.purchase_order_lines where purchase_order_id = po;

  -- Drei Teilrechnungen (3, 3, 1) und eine Gutschrift (3) — angelegt wie
  -- vom Serverpfad (als Eigentuemer, Inhalt schreibt nur der Server).
  reset role;
  insert into public.incoming_invoices (organization_id, source, status, external_number, supplier_key)
  values (org_a, 'xrechnung_ubl', 'extracted', 'A', 'DE1') returning id into inv_a;
  insert into public.incoming_invoice_lines (incoming_invoice_id, organization_id, position, description, quantity, unit_price)
  values (inv_a, org_a, 1, 'Wartung', 3, 100) returning id into la;
  insert into public.incoming_invoices (organization_id, source, status, external_number, supplier_key)
  values (org_a, 'xrechnung_ubl', 'extracted', 'B', 'DE1') returning id into inv_b;
  insert into public.incoming_invoice_lines (incoming_invoice_id, organization_id, position, description, quantity, unit_price)
  values (inv_b, org_a, 1, 'Wartung', 3, 100) returning id into lb;
  insert into public.incoming_invoices (organization_id, source, status, external_number, supplier_key)
  values (org_a, 'xrechnung_ubl', 'extracted', 'C', 'DE1') returning id into inv_c;
  insert into public.incoming_invoice_lines (incoming_invoice_id, organization_id, position, description, quantity, unit_price)
  values (inv_c, org_a, 1, 'Wartung', 1, 100) returning id into lc;
  insert into public.incoming_invoices (organization_id, source, status, external_number, supplier_key, document_type)
  values (org_a, 'xrechnung_ubl', 'extracted', 'GS', 'DE1', 381) returning id into inv_gs;
  insert into public.incoming_invoice_lines (incoming_invoice_id, organization_id, position, description, quantity, unit_price)
  values (inv_gs, org_a, 1, 'Wartung', 3, 100) returning id into lgs;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  -- Alle vier werden geprueft, solange noch keine freigegeben ist: Der Server
  -- sieht je Beleg nur seine eigene Menge und schreibt keinen Befund.
  perform public.apply_po_match(inv_a, po, 'auto', 'matched',
    jsonb_build_array(jsonb_build_object('invoiceLineId', la, 'purchaseOrderLineId', pl, 'matchedBy', 'article_number')), '[]', tok);
  perform public.apply_incoming_checks(inv_a, '[]', null, tok);
  perform public.apply_po_match(inv_b, po, 'auto', 'matched',
    jsonb_build_array(jsonb_build_object('invoiceLineId', lb, 'purchaseOrderLineId', pl, 'matchedBy', 'article_number')), '[]', tok);
  perform public.apply_incoming_checks(inv_b, '[]', null, tok);
  perform public.apply_po_match(inv_c, po, 'auto', 'matched',
    jsonb_build_array(jsonb_build_object('invoiceLineId', lc, 'purchaseOrderLineId', pl, 'matchedBy', 'article_number')), '[]', tok);
  perform public.apply_incoming_checks(inv_c, '[]', null, tok);
  perform public.apply_po_match(inv_gs, po, 'auto', 'matched',
    jsonb_build_array(jsonb_build_object('invoiceLineId', lgs, 'purchaseOrderLineId', pl, 'matchedBy', 'article_number')), '[]', tok);
  perform public.apply_incoming_checks(inv_gs, '[]', null, tok);

  -- ==========================================================================
  -- H1a — Freigabe entwertet die Geschwister
  -- ==========================================================================
  update public.incoming_invoices set status = 'approved' where id = inv_a;

  select checks_stale into v_stale from public.incoming_invoices where id = inv_b;
  if not v_stale then raise exception 'FAIL H1a: Pruefung von B nach Freigabe von A noch gueltig'; end if;

  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = inv_b;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL H1b: B mit veralteter Pruefung freigegeben'; end if;

  -- ==========================================================================
  -- H1b — Der Guard rechnet nach, auch wenn ein Pruefergebnis frisch aussieht
  -- ==========================================================================
  -- Simuliert einen Prueflauf, der die Freigabe von A nicht gesehen hat
  -- (Gleichzeitigkeit): B ist wieder `checked`, ohne Befund.
  perform public.apply_incoming_checks(inv_b, '[]', null, tok);
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = inv_b;
  exception when insufficient_privilege then
    get stacked diagnostics v_msg = message_text;
    blockiert := v_msg like '%ueberfakturiert%';
  end;
  if not blockiert then raise exception 'FAIL H1c: 3 + 3 von 4 Stueck freigegeben'; end if;

  -- Kante inklusiv: 3 + 1 = 4 von 4 geht.
  perform public.apply_incoming_checks(inv_c, '[]', null, tok);
  update public.incoming_invoices set status = 'approved' where id = inv_c;
  select count(*) into cnt from public.incoming_invoices where id = inv_c and status = 'approved';
  if cnt <> 1 then raise exception 'FAIL H1d: 4 von 4 Stueck (Kante) abgewiesen'; end if;

  -- Gutschrift zaehlt nicht und wird nicht gesperrt.
  perform public.apply_incoming_checks(inv_gs, '[]', null, tok);
  update public.incoming_invoices set status = 'approved' where id = inv_gs;
  select count(*) into cnt from public.incoming_invoices where id = inv_gs and status = 'approved';
  if cnt <> 1 then raise exception 'FAIL H1e: Gutschrift von der Mengenpruefung gesperrt'; end if;

  -- ==========================================================================
  -- H3 — Toleranzaenderung entwertet offene Pruefungen
  -- ==========================================================================
  perform public.apply_incoming_checks(inv_b, '[]', null, tok);
  insert into public.purchase_order_tolerances (organization_id, quantity_relative) values (org_a, 50);
  select checks_stale into v_stale from public.incoming_invoices where id = inv_b;
  if not v_stale then raise exception 'FAIL H3a: Pruefung nach Toleranzaenderung noch gueltig'; end if;

  -- Mit 50 % Mengentoleranz: 3 + 1 + 3 = 7 ≤ 4 × 1,5 = 6? Nein → weiter gesperrt.
  perform public.apply_incoming_checks(inv_b, '[]', null, tok);
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = inv_b;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL H3b: 7 von 4 Stueck trotz 50 %% Toleranz freigegeben'; end if;

  -- Mit 75 %: 7 ≤ 4 × 1,75 = 7 (Kante) → freigebbar.
  update public.purchase_order_tolerances set quantity_relative = 75 where organization_id = org_a;
  perform public.apply_incoming_checks(inv_b, '[]', null, tok);
  update public.incoming_invoices set status = 'approved' where id = inv_b;
  select count(*) into cnt from public.incoming_invoices where id = inv_b and status = 'approved';
  if cnt <> 1 then raise exception 'FAIL H3c: Kante mit Toleranz abgewiesen'; end if;

  -- ==========================================================================
  -- H2 — Bestellungen schreibt nur der Sync
  -- ==========================================================================
  blockiert := false;
  begin
    update public.purchase_order_lines set quantity = 100 where id = pl;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL H2a: Bestellmenge direkt geaendert'; end if;

  blockiert := false;
  begin
    insert into public.purchase_order_lines (purchase_order_id, organization_id, line_number, description, quantity, unit_price)
    values (po, org_a, 2, 'nachgeschoben', 1, 1);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL H2b: Bestellposition direkt angelegt'; end if;

  blockiert := false;
  begin
    update public.purchase_orders set supplier_key = 'ANDERER' where id = po;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL H2c: Bestellkopf direkt geaendert'; end if;

  blockiert := false;
  begin
    delete from public.purchase_orders where id = po;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL H2d: Bestellung direkt geloescht'; end if;

  -- Der Sync bleibt der Weg — und er ist protokollierbar.
  if public.upsert_purchase_order(org_a, 'csv', 'PO-2',
       '{"order_number":"PO-2","order_number_normalized":"PO2","order_date":"2026-08-02","supplier_key":"DE1","supplier_name":"L","supplier_vat_id":"DE1"}',
       '[{"line_number":1,"article_number":"B","description":"Kabel","quantity":"1","unit_code":"C62","unit_price":"1.00","tax_rate":"19"}]')
     <> 'created' then
    raise exception 'FAIL H2e: Sync kann keine Bestellung mehr anlegen';
  end if;

  reset role;

  raise notice 'OK — Review-Befunde H1–H3/H5 aus Spec 21 behoben';
end $$;

select '21b-purchase-orders-review-fixes: alle Pruefungen bestanden' as ergebnis;

rollback;
