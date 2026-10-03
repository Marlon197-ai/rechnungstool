-- 21 — Eingang: Bestellungen & Abgleich (DB-Anteil)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--
--   1  Sync: atomar, idempotent (`unchanged` schreibt nichts), entfallene
--      zugeordnete Position laesst die ganze Bestellung unveraendert
--   2  Mandantengrenze: lesen, schreiben, manuell zuordnen (PostgREST)
--   3  apply_po_match: nur mit Gate, nur eigene Positionen, nur po_mismatch,
--      ohne den Beleg als veraltet zu markieren
--   4  Bestellstatus abgeleitet aus freigegebenen Mengen — auch zurueck
--   5  Nach der Freigabe eingefroren; Status nicht direkt setzbar
--   6  Toleranzen: validiert, jede Aenderung protokolliert, Protokoll append-only
--   7  Ein po_mismatch-Fehler sperrt die Freigabe (Guard aus Spec 20 unveraendert)

begin;

-- Seit Review Spec 20 (G1) verlangt die Freigabe eine gelungene
-- Formatpruefung (`validated_at`). Belege dieses Tests gelten als validiert,
-- sofern ein Abschnitt nichts anderes sagt; die Freigabesperre ohne
-- Validierung prueft `20-incoming-checks.test.sql` (Abschnitt 11). Nur in
-- dieser Transaktion (ROLLBACK).
alter table public.incoming_invoices alter column validated_at set default now();

insert into private.gate_secrets (name, secret)
values ('incoming_checks', 'test-secret-po-match-0123456789abcdef0123')
on conflict (name) do update set secret = excluded.secret;

do $$
declare
  tok constant text := 'test-secret-po-match-0123456789abcdef0123';
  ua uuid := 'c2111111-1111-1111-1111-111111111111';
  ub uuid := 'c2122222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;

  po uuid; po_b uuid;
  pl1 uuid; pl2 uuid;
  inv uuid; inv2 uuid;
  il1 uuid; il2 uuid; il_other uuid;
  v_result text;
  v_synced timestamptz;
  v_status text;
  v_stale boolean;
  blockiert boolean;
  cnt int;

  head jsonb := '{"order_number":"PO-4711","order_number_normalized":"PO4711","order_date":"2026-08-01","supplier_key":"DE987654321","supplier_name":"Büro Müller GmbH","supplier_vat_id":"DE987654321"}';
  lines jsonb := '[{"line_number":1,"article_number":"ART-100","description":"Wartung","quantity":"3","unit_code":"HUR","unit_price":"100.00","tax_rate":"19"},{"line_number":2,"article_number":"ART-200","description":"Kabelbinder","quantity":"200","unit_code":"C62","unit_price":"0.20","tax_rate":"19"}]';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e21a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e21b@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  -- ==========================================================================
  -- 1 — Sync
  -- ==========================================================================
  v_result := public.upsert_purchase_order(org_a, 'csv', 'PO-4711', head, lines);
  if v_result <> 'created' then raise exception 'FAIL 1a: %', v_result; end if;

  select id, synced_at into po, v_synced from public.purchase_orders where organization_id = org_a and external_id = 'PO-4711';
  select id into pl1 from public.purchase_order_lines where purchase_order_id = po and line_number = 1;
  select id into pl2 from public.purchase_order_lines where purchase_order_id = po and line_number = 2;
  select count(*) into cnt from public.purchase_order_lines where purchase_order_id = po;
  if cnt <> 2 then raise exception 'FAIL 1b: % Positionen statt 2', cnt; end if;

  v_result := public.upsert_purchase_order(org_a, 'csv', 'PO-4711', head, lines);
  if v_result <> 'unchanged' then raise exception 'FAIL 1c: zweiter gleicher Import ergab %', v_result; end if;
  if (select synced_at from public.purchase_orders where id = po) <> v_synced then
    raise exception 'FAIL 1d: unchanged hat synced_at veraendert';
  end if;

  v_result := public.upsert_purchase_order(org_a, 'csv', 'PO-4711', head,
    jsonb_set(lines, '{1,quantity}', '"250"'));
  if v_result <> 'updated' then raise exception 'FAIL 1e: geaenderte Menge ergab %', v_result; end if;
  if (select quantity from public.purchase_order_lines where id = pl2) <> 250 then
    raise exception 'FAIL 1f: Position nicht aktualisiert (id muss bleiben)';
  end if;
  perform public.upsert_purchase_order(org_a, 'csv', 'PO-4711', head, lines);

  blockiert := false;
  begin
    perform public.upsert_purchase_order(org_a, 'csv', 'LEER', head, '[]');
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1g: Bestellung ohne Position angelegt'; end if;

  -- ==========================================================================
  -- Beleg anlegen (wie Spec 18) und abgleichen
  -- ==========================================================================
  reset role;
  insert into public.incoming_invoices (organization_id, source, status, external_number, supplier_key, purchase_order_reference, document_grand_total)
  values (org_a, 'xrechnung_ubl', 'extracted', 'R-1', 'DE987654321', 'PO-4711', 380.80)
  returning id into inv;
  insert into public.incoming_invoice_lines (incoming_invoice_id, organization_id, position, description, quantity, unit_price, article_number)
  values (inv, org_a, 1, 'Wartung', 2, 100.00, 'ART-100') returning id into il1;
  insert into public.incoming_invoice_lines (incoming_invoice_id, organization_id, position, description, quantity, unit_price, article_number)
  values (inv, org_a, 2, 'Kabelbinder', 200, 0.20, 'ART-200') returning id into il2;

  insert into public.incoming_invoices (organization_id, source, status, external_number)
  values (org_a, 'xrechnung_ubl', 'extracted', 'R-2') returning id into inv2;
  insert into public.incoming_invoice_lines (incoming_invoice_id, organization_id, position, description, quantity)
  values (inv2, org_a, 1, 'Fremd', 1) returning id into il_other;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  -- Erster Lauf der Pruefstufe, damit checks_stale = false ist
  perform public.apply_incoming_checks(inv, '[]', null, tok);

  -- ==========================================================================
  -- 3 — apply_po_match
  -- ==========================================================================
  blockiert := false;
  begin
    perform public.apply_po_match(inv, po, 'auto', 'matched', '[]', '[]', 'falsch');
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3a: Abgleich ohne Gate gespeichert'; end if;

  blockiert := false;
  begin
    perform public.apply_po_match(inv, po, 'auto', 'matched',
      jsonb_build_array(jsonb_build_object('invoiceLineId', il_other, 'purchaseOrderLineId', pl1, 'matchedBy', 'article_number')),
      '[]', tok);
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3b: Position eines anderen Belegs zugeordnet'; end if;

  blockiert := false;
  begin
    perform public.apply_po_match(inv, po, 'auto', 'matched', '[]',
      '[{"type":"duplicate","severity":"error","code":"x","fieldPath":null,"relatedPurchaseOrderId":null}]', tok);
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3c: fremde Befundart ueber den Abgleich geschrieben'; end if;

  perform public.apply_po_match(inv, po, 'auto', 'matched',
    jsonb_build_array(
      jsonb_build_object('invoiceLineId', il1, 'purchaseOrderLineId', pl1, 'matchedBy', 'article_number'),
      jsonb_build_object('invoiceLineId', il2, 'purchaseOrderLineId', pl2, 'matchedBy', 'article_number')),
    '[{"type":"po_mismatch","severity":"warning","code":"po_price_deviation","fieldPath":"lines.0.unitPrice","relatedPurchaseOrderId":null}]',
    tok);

  select checks_stale into v_stale from public.incoming_invoices where id = inv;
  if v_stale then raise exception 'FAIL 3d: der Abgleich hat den Beleg als veraltet markiert'; end if;
  select count(*) into cnt from public.incoming_invoice_po_matches where incoming_invoice_id = inv;
  if cnt <> 2 then raise exception 'FAIL 3e: % Matches statt 2', cnt; end if;
  if (select po_match_status::text from public.incoming_invoices where id = inv) <> 'matched' then
    raise exception 'FAIL 3f: Abgleichsstatus nicht gesetzt';
  end if;

  -- Ersetzen statt Anhaengen: zweiter Lauf ohne den Befund
  perform public.apply_po_match(inv, po, 'auto', 'matched',
    jsonb_build_array(
      jsonb_build_object('invoiceLineId', il1, 'purchaseOrderLineId', pl1, 'matchedBy', 'article_number'),
      jsonb_build_object('invoiceLineId', il2, 'purchaseOrderLineId', pl2, 'matchedBy', 'article_number')),
    '[]', tok);
  select count(*) into cnt from public.incoming_invoice_findings where incoming_invoice_id = inv and finding_type = 'po_mismatch';
  if cnt <> 0 then raise exception 'FAIL 3g: po_mismatch-Befund nicht ersetzt'; end if;

  -- Matches lassen sich nicht direkt schreiben
  blockiert := false;
  begin
    delete from public.incoming_invoice_po_matches where incoming_invoice_id = inv;
    get diagnostics cnt = row_count;
    if cnt = 0 then blockiert := true; end if;
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3h: Match direkt geloescht'; end if;

  -- ==========================================================================
  -- 1 (Fortsetzung) — entfallene zugeordnete Position: ganze Bestellung bleibt
  -- ==========================================================================
  blockiert := false;
  begin
    perform public.upsert_purchase_order(org_a, 'csv', 'PO-4711',
      head || '{"supplier_name":"Neu"}', jsonb_build_array(lines -> 0));
  exception when foreign_key_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1h: zugeordnete Position ist mit dem Sync entfallen'; end if;
  if (select supplier_name from public.purchase_orders where id = po) <> 'Büro Müller GmbH' then
    raise exception 'FAIL 1i: Kopf geaendert, obwohl die Bestellung abgewiesen wurde (keine Teiltransaktion)';
  end if;

  -- ==========================================================================
  -- 4 — Bestellstatus abgeleitet
  -- ==========================================================================
  if (select status::text from public.purchase_orders where id = po) <> 'open' then
    raise exception 'FAIL 4a: Bestellung vor der Freigabe nicht offen';
  end if;

  perform public.apply_incoming_checks(inv, '[]', null, tok);
  update public.incoming_invoices set status = 'approved' where id = inv;

  -- 2 von 3 bzw. 200 von 200 → teilweise berechnet
  select status::text into v_status from public.purchase_orders where id = po;
  if v_status <> 'partially_invoiced' then raise exception 'FAIL 4b: Status nach Freigabe ist %', v_status; end if;

  -- ==========================================================================
  -- 5 — Eingefroren; Status nicht direkt setzbar
  -- ==========================================================================
  blockiert := false;
  begin
    perform public.apply_po_match(inv, null, 'manual', 'no_po', '[]', '[]', tok);
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5a: Abgleich eines freigegebenen Belegs geaendert'; end if;

  blockiert := false;
  begin
    update public.purchase_orders set status = 'closed' where id = po;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5b: Bestellstatus von Hand gesetzt'; end if;

  -- Ablehnung nach Freigabe → Mengen zaehlen nicht mehr, zurueck auf offen
  update public.incoming_invoices set status = 'rejected', rejection_reason = 'incorrect_content' where id = inv;
  select status::text into v_status from public.purchase_orders where id = po;
  if v_status <> 'open' then raise exception 'FAIL 5c: nach Ablehnung steht die Bestellung auf %', v_status; end if;

  -- ==========================================================================
  -- 7 — po_mismatch-Fehler sperrt die Freigabe
  -- ==========================================================================
  perform public.apply_incoming_checks(inv2, '[]', null, tok);
  perform public.apply_po_match(inv2, po, 'auto', 'mismatch', '[]',
    '[{"type":"po_mismatch","severity":"error","code":"po_over_invoiced","fieldPath":"lines.0.quantity","relatedPurchaseOrderId":null}]', tok);
  perform public.apply_incoming_checks(inv2, '[]', null, tok);
  if (select status::text from public.incoming_invoices where id = inv2) <> 'needs_review' then
    raise exception 'FAIL 7a: Beleg mit po_mismatch-Fehler steht nicht auf needs_review';
  end if;
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = inv2;
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 7b: Freigabe trotz po_mismatch-Fehler'; end if;

  -- ==========================================================================
  -- 6 — Toleranzen
  -- ==========================================================================
  insert into public.purchase_order_tolerances (organization_id) values (org_a);
  update public.purchase_order_tolerances set price_relative = 2.5 where organization_id = org_a;
  select count(*) into cnt from public.purchase_order_tolerance_log where organization_id = org_a;
  if cnt <> 2 then raise exception 'FAIL 6a: % Protokolleintraege statt 2', cnt; end if;
  if (select changed_by from public.purchase_order_tolerance_log where organization_id = org_a order by changed_at desc limit 1) <> ua then
    raise exception 'FAIL 6b: aendernde Person nicht protokolliert';
  end if;

  blockiert := false;
  begin
    update public.purchase_order_tolerances set price_relative = 101 where organization_id = org_a;
  exception when check_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 6c: Toleranz ueber 100 %% angenommen'; end if;

  reset role;
  blockiert := false;
  begin
    update public.purchase_order_tolerance_log set new_values = '{}' where organization_id = org_a;
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 6d: Protokoll nachtraeglich geaendert'; end if;

  -- ==========================================================================
  -- 2 — Mandantengrenze
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into cnt from public.purchase_orders where id = po;
  if cnt <> 0 then raise exception 'FAIL 2a: fremde Bestellung sichtbar'; end if;
  select count(*) into cnt from public.purchase_order_lines where purchase_order_id = po;
  if cnt <> 0 then raise exception 'FAIL 2b: fremde Bestellpositionen sichtbar'; end if;

  blockiert := false;
  begin
    perform public.upsert_purchase_order(org_a, 'csv', 'EINDRINGLING', head, lines);
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2c: Bestellung in fremden Mandanten geschrieben'; end if;

  -- Eigene Bestellung von B, dann versucht A, sie zuzuordnen
  perform public.upsert_purchase_order(org_b, 'csv', 'PO-B', head, lines);
  select id into po_b from public.purchase_orders where organization_id = org_b;

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  blockiert := false;
  begin
    update public.incoming_invoices set purchase_order_id = po_b, po_assignment = 'manual' where id = inv2;
  exception when foreign_key_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2d: fremde Bestellung per PostgREST zugeordnet'; end if;

  blockiert := false;
  begin
    perform public.apply_po_match(inv2, po_b, 'manual', 'matched', '[]', '[]', tok);
  exception when others then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2e: fremde Bestellung ueber den Abgleich zugeordnet'; end if;

  reset role;
end $$;

select '21-purchase-orders: alle Pruefungen bestanden' as ergebnis;

rollback;
