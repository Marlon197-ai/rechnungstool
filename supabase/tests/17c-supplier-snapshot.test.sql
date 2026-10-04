-- 17c — Eingangsrechnungen: Aussteller-Snapshot am Beleg (Review Spec 17, S1)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Einlesen schreibt den Snapshot aus dem Beleg; der Stammsatz entsteht
--      beim ersten Beleg und bleibt danach, wie er ist
--   2  Snapshot fuer Nutzer nicht schreibbar; ab der Freigabe auch am
--      Serverpfad vorbei unveraenderbar (Guard)
--   3  Stammsatz pflegbar, ohne dass sich ein Beleg mitaendert;
--      `supplier_key` unveraenderbar
--   4  Abgleich Datei ↔ Datenbank sieht einen veraenderten Snapshot
--   5  Befundart `supplier_mismatch`: von der Pruefstufe angenommen, Warnung
--      muss vor der Freigabe quittiert werden

begin;

do $$
declare
  ua uuid := 'c17c1111-1111-4111-8111-111111111111';
  org_a uuid;
  tok text;
  j1 uuid := gen_random_uuid();
  j2 uuid := gen_random_uuid();
  hash1 text := repeat('c', 64);
  hash2 text := repeat('d', 64);
  inv1 uuid; inv2 uuid; sup_id uuid;
  f_iban uuid;
  r public.incoming_invoices;
  s public.suppliers;
  blockiert boolean;
  cnt int;
  v_status text;

  sup1  jsonb := '{"supplier_key":"DE987654321","name":"Büro Müller GmbH","city":"Köln","vat_id":"DE987654321","iban":"DE89370400440532013000","country_code":"DE"}';
  head1 jsonb := '{"source":"xrechnung_ubl","document_type":380,"external_number":"S1-1","external_number_normalized":"S11","currency":"EUR","issue_date":"2026-09-15","document_grand_total":"119.00","tax_breakdown":[],"profile_id":"urn:cen.eu:en16931:2017","supplier_name":"Büro Müller GmbH","supplier_city":"Köln","supplier_vat_id":"DE987654321","supplier_iban":"DE89370400440532013000","supplier_country_code":"DE"}';
  -- Zweiter Beleg desselben Lieferanten: neuer Name, neue Stadt, neue IBAN.
  sup2  jsonb := '{"supplier_key":"DE987654321","name":"Müller Bürobedarf GmbH","city":"Bonn","vat_id":"DE987654321","iban":"DE02120300000000202051","country_code":"DE"}';
  head2 jsonb := '{"source":"xrechnung_ubl","document_type":380,"external_number":"S1-2","external_number_normalized":"S12","currency":"EUR","issue_date":"2026-09-20","document_grand_total":"59.50","tax_breakdown":[],"profile_id":"urn:cen.eu:en16931:2017","supplier_name":"Müller Bürobedarf GmbH","supplier_city":"Bonn","supplier_vat_id":"DE987654321","supplier_iban":"DE02120300000000202051","supplier_country_code":"DE"}';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e17c@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;

  insert into private.gate_secrets (name, secret)
  values ('incoming_checks', 'test-' || repeat('s', 40))
  on conflict (name) do nothing;
  select secret into tok from private.gate_secrets where name = 'incoming_checks';

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  insert into public.import_jobs (id, organization_id, kind, file_type, file_sha256)
  values (j1, org_a, 'incoming_invoice', 'xml', hash1),
         (j2, org_a, 'incoming_invoice', 'xml', hash2);
  update public.import_jobs set status = 'parsing' where id in (j1, j2);

  -- ==========================================================================
  -- 1 — Einlesen
  -- ==========================================================================
  inv1 := (public.persist_incoming_invoice(j1, hash1, sup1, head1, '[]', tok) ->> 'invoiceId')::uuid;
  inv2 := (public.persist_incoming_invoice(j2, hash2, sup2, head2, '[]', tok) ->> 'invoiceId')::uuid;

  select * into r from public.incoming_invoices where id = inv1;
  if r.supplier_name is distinct from 'Büro Müller GmbH' or r.supplier_city is distinct from 'Köln'
     or r.supplier_iban is distinct from 'DE89370400440532013000' or r.supplier_vat_id is distinct from 'DE987654321' then
    raise exception 'FAIL 1a: Snapshot des ersten Belegs falsch: % / % / %', r.supplier_name, r.supplier_city, r.supplier_iban;
  end if;

  select * into r from public.incoming_invoices where id = inv2;
  if r.supplier_name is distinct from 'Müller Bürobedarf GmbH' or r.supplier_city is distinct from 'Bonn'
     or r.supplier_iban is distinct from 'DE02120300000000202051' then
    raise exception 'FAIL 1b: Snapshot des zweiten Belegs zeigt nicht dessen Angaben: % / %', r.supplier_name, r.supplier_iban;
  end if;

  select * into s from public.suppliers where organization_id = org_a and supplier_key = 'DE987654321';
  sup_id := s.id;
  if s.name is distinct from 'Büro Müller GmbH' or s.iban is distinct from 'DE89370400440532013000' then
    raise exception 'FAIL 1c: Stammsatz vom zweiten Beleg ueberschrieben: % / %', s.name, s.iban;
  end if;
  if r.supplier_id <> sup_id then raise exception 'FAIL 1d: zweiter Beleg nicht am vorhandenen Lieferanten'; end if;

  -- ==========================================================================
  -- 2 — Snapshot unveraenderbar
  -- ==========================================================================
  blockiert := false;
  begin
    update public.incoming_invoices set supplier_iban = 'DE00000000000000000000' where id = inv1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2a: Snapshot-IBAN als Nutzer geaendert'; end if;

  blockiert := false;
  begin
    update public.incoming_invoices set supplier_name = 'Andere GmbH' where id = inv1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2b: Snapshot-Name als Nutzer geaendert'; end if;

  -- Freigeben (Pruefung ohne Befunde, validiert), dann am Serverpfad vorbei
  -- (Tabellenrecht) versuchen: der Guard haelt.
  reset role;
  update public.incoming_invoices set validated_at = now() where id = inv1;
  set local role authenticated;
  perform public.apply_incoming_checks(inv1, '[]', null, tok);
  update public.incoming_invoices set status = 'approved' where id = inv1;

  reset role;
  blockiert := false;
  begin
    update public.incoming_invoices set supplier_iban = 'DE00000000000000000000' where id = inv1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2c: Snapshot eines freigegebenen Belegs mit Tabellenrecht geaendert'; end if;
  set local role authenticated;

  -- ==========================================================================
  -- 3 — Stammsatz pflegbar, Beleg bleibt; Schluessel fest
  -- ==========================================================================
  update public.suppliers set name = 'Umbenannt AG', iban = 'DE11111111111111111111' where id = sup_id;
  get diagnostics cnt = row_count;
  if cnt <> 1 then raise exception 'FAIL 3a: Stammsatz nicht pflegbar'; end if;

  select * into r from public.incoming_invoices where id = inv1;
  if r.supplier_name is distinct from 'Büro Müller GmbH' or r.supplier_iban is distinct from 'DE89370400440532013000' then
    raise exception 'FAIL 3b: Beleg aendert sich mit dem Stammsatz: % / %', r.supplier_name, r.supplier_iban;
  end if;

  blockiert := false;
  begin
    update public.suppliers set supplier_key = 'DE000000000' where id = sup_id;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3c: Lieferantenschluessel geaendert'; end if;

  -- ==========================================================================
  -- 4 — Abgleich Datei ↔ Datenbank
  -- ==========================================================================
  -- Gleiche Quelle: kein Abweichungsbefund.
  perform public.apply_incoming_validation(inv2, '[]', head2, '[]', tok);
  select count(*) into cnt from public.incoming_invoice_findings
   where incoming_invoice_id = inv2 and code = 'stored_differs_from_source';
  if cnt <> 0 then raise exception 'FAIL 4a: Abweichung gemeldet, obwohl Snapshot und Datei gleich sind'; end if;

  -- Die Datei sagt eine andere IBAN als die gespeicherte Zeile.
  perform public.apply_incoming_validation(inv2, '[]',
    head2 || '{"supplier_iban":"DE89370400440532013000"}', '[]', tok);
  select count(*) into cnt from public.incoming_invoice_findings
   where incoming_invoice_id = inv2 and code = 'stored_differs_from_source';
  if cnt <> 1 then raise exception 'FAIL 4b: abweichender Snapshot nicht erkannt'; end if;

  -- Zurueck auf den echten Stand
  perform public.apply_incoming_validation(inv2, '[]', head2, '[]', tok);

  -- ==========================================================================
  -- 5 — Befundart supplier_mismatch
  -- ==========================================================================
  reset role;
  update public.incoming_invoices set validated_at = now() where id = inv2;
  set local role authenticated;

  v_status := public.apply_incoming_checks(inv2,
    '[{"type":"supplier_mismatch","severity":"warning","code":"supplier_iban_changed","fieldPath":"supplier.iban","legalBasis":null,"relatedInvoiceId":null}]',
    null, tok);
  if v_status <> 'checked' then raise exception 'FAIL 5a: Status % statt checked', v_status; end if;

  select id into f_iban from public.incoming_invoice_findings
   where incoming_invoice_id = inv2 and finding_type = 'supplier_mismatch' and code = 'supplier_iban_changed';
  if f_iban is null then raise exception 'FAIL 5b: Befund nicht gespeichert'; end if;

  -- Die Stufe besitzt die Art: Ein Lauf ohne den Befund entfernt ihn ...
  perform public.apply_incoming_checks(inv2, '[]', null, tok);
  select count(*) into cnt from public.incoming_invoice_findings
   where incoming_invoice_id = inv2 and finding_type = 'supplier_mismatch';
  if cnt <> 0 then raise exception 'FAIL 5d: veralteter IBAN-Befund bleibt stehen'; end if;

  -- ... und der naechste mit Befund legt ihn wieder an.
  perform public.apply_incoming_checks(inv2,
    '[{"type":"supplier_mismatch","severity":"warning","code":"supplier_iban_changed","fieldPath":"supplier.iban","legalBasis":null,"relatedInvoiceId":null}]',
    null, tok);
  select id into f_iban from public.incoming_invoice_findings
   where incoming_invoice_id = inv2 and finding_type = 'supplier_mismatch';

  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = inv2;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5c: Freigabe trotz nicht quittiertem IBAN-Wechsel'; end if;

  update public.incoming_invoice_findings set acknowledged_at = now() where id = f_iban;
  update public.incoming_invoices set status = 'approved' where id = inv2;


  reset role;

  raise notice 'OK — Review-Befund S1 aus Spec 17 behoben';
end $$;

select '17c-supplier-snapshot: alle Pruefungen bestanden' as ergebnis;

rollback;
