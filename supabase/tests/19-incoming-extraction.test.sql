-- 19 — Eingangsrechnungen: Schnappschuss, Bewertung und Korrektur im Review
-- (Migration 20261019120000_spec19_review_fundament)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Einlesen schreibt Schnappschuss und Bewertung; beide unveraenderbar
--   2  Speichern: Kopf und Positionen, Abgleich nach Positionsnummer,
--      Protokoll mit alt/neu, Pruefergebnis entwertet
--   3  Speichern ohne Aenderung schreibt kein Protokoll
--   4  Abgewiesen: ohne Gate, fremder Mandant, nicht korrigierbares Feld,
--      Nummer ohne Normalform, doppelte Position, XML-Beleg, nach Freigabe,
--      abgelehnt
--   5  Protokoll nur fortschreibbar und nicht direkt schreibbar; geht nur
--      mit einem verworfenen Beleg

begin;

do $$
declare
  ua uuid := 'c1901111-1111-4111-8111-111111111111';
  ub uuid := 'c1902222-2222-4222-8222-222222222222';
  org_a uuid;
  tok text;
  j1 uuid := gen_random_uuid();
  j2 uuid := gen_random_uuid();
  j3 uuid := gen_random_uuid();
  j4 uuid := gen_random_uuid();
  hash1 text := repeat('e', 64);
  hash2 text := repeat('f', 64);
  hash3 text := repeat('a', 64);
  hash4 text := repeat('b', 64);
  inv1 uuid; inv2 uuid; inv3 uuid; inv4 uuid;
  line1_id uuid; line2_id uuid;
  r public.incoming_invoices;
  e public.incoming_invoice_edits;
  res jsonb;
  blockiert boolean;
  cnt int;

  sup  jsonb := '{"supplier_key":"DE111222333","name":"Papier Schmidt KG","vat_id":"DE111222333","country_code":"DE"}';
  head jsonb := '{"source":"pdf_llm","document_type":380,"external_number":"PS-77","external_number_normalized":"PS77","currency":"EUR","issue_date":"2026-10-01","document_grand_total":"119.00","tax_breakdown":[],"supplier_name":"Papier Schmidt KG","supplier_vat_id":"DE111222333","supplier_iban":"DE89370400440532013000","field_confidence":{"supplier.iban":{"level":"unsure","reasons":["passes_differ"],"alternative":"DE89370400440532013001"}}}';
  lines jsonb := '[{"position":1,"description":"Kopierpapier A4","quantity":"10","unit_price":"5.00","line_net":"50.00","tax_rate":"19","tax_category":"S"},
                   {"position":2,"description":"Toner","quantity":"1","unit_price":"50.00","line_net":"50.00","tax_rate":"19","tax_category":"S"}]';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e19a@test.local','',now(),now(),'{}','{}'),
         (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e19b@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;

  insert into private.gate_secrets (name, secret)
  values ('incoming_checks', 'test-' || repeat('s', 40))
  on conflict (name) do nothing;
  select secret into tok from private.gate_secrets where name = 'incoming_checks';

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  insert into public.import_jobs (id, organization_id, kind, file_type, file_sha256)
  values (j1, org_a, 'incoming_invoice', 'pdf', hash1),
         (j2, org_a, 'incoming_invoice', 'xml', hash2),
         (j3, org_a, 'incoming_invoice', 'pdf', hash3),
         (j4, org_a, 'incoming_invoice', 'pdf', hash4);
  -- Seit Spec 19 Teil 2 entstehen `pdf_llm`-Belege nur ueber den Worker:
  -- Route (Serverpfad), Claim und Speichern (service_role). Der XML-Beleg j2
  -- geht wie bisher ueber `parsing`. Die Regeln des Worker-Wegs selbst prueft
  -- 19b-worker-route.
  update public.import_jobs set status = 'parsing' where id = j2;
  perform public.route_incoming_job_to_worker(j1, tok);
  perform public.route_incoming_job_to_worker(j3, tok);
  perform public.route_incoming_job_to_worker(j4, tok);

  -- ==========================================================================
  -- 1 — Einlesen
  -- ==========================================================================
  set local role service_role;
  perform public.claim_import_job(j1, 'w19', 600);
  inv1 := (public.persist_incoming_extraction(j1, 'w19', hash1, sup, head, lines) ->> 'invoiceId')::uuid;
  set local role authenticated;

  select * into r from public.incoming_invoices where id = inv1;
  if r.source_snapshot is null
     or r.source_snapshot -> 'invoice' ->> 'external_number' is distinct from 'PS-77'
     or r.source_snapshot -> 'supplier' ->> 'name' is distinct from 'Papier Schmidt KG'
     or jsonb_array_length(r.source_snapshot -> 'lines') <> 2 then
    raise exception 'FAIL 1a: Schnappschuss fehlt oder ist unvollstaendig: %', r.source_snapshot;
  end if;
  if r.source_snapshot -> 'invoice' ? 'field_confidence' then
    raise exception 'FAIL 1b: Bewertung steht im Schnappschuss';
  end if;
  if r.field_confidence -> 'supplier.iban' ->> 'level' is distinct from 'unsure' then
    raise exception 'FAIL 1c: Bewertung nicht gespeichert: %', r.field_confidence;
  end if;

  -- Nutzer: kein Spaltenrecht.
  blockiert := false;
  begin
    update public.incoming_invoices set source_snapshot = '{}' where id = inv1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1d: Schnappschuss als Nutzer geaendert'; end if;

  -- Tabellenrecht (am Serverpfad vorbei): der Guard haelt.
  reset role;
  blockiert := false;
  begin
    update public.incoming_invoices
       set source_snapshot = source_snapshot || '{"invoice":{}}' where id = inv1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1e: Schnappschuss mit Tabellenrecht geaendert'; end if;

  blockiert := false;
  begin
    update public.incoming_invoices set field_confidence = '{}' where id = inv1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1f: Bewertung mit Tabellenrecht geaendert'; end if;

  -- Pruefung laufen lassen, damit das Entwerten in 2 sichtbar wird.
  update public.incoming_invoices set validated_at = now() where id = inv1;
  set local role authenticated;
  perform public.apply_incoming_checks(inv1, '[]', null, tok);
  select * into r from public.incoming_invoices where id = inv1;
  if r.checks_stale or r.status <> 'checked' then
    raise exception 'FAIL 1g: Ausgangslage nicht geprueft: % / %', r.status, r.checks_stale;
  end if;

  select id into line1_id from public.incoming_invoice_lines where incoming_invoice_id = inv1 and position = 1;
  select id into line2_id from public.incoming_invoice_lines where incoming_invoice_id = inv1 and position = 2;

  -- ==========================================================================
  -- 2 — Speichern
  -- ==========================================================================
  -- IBAN korrigiert, Position 1 unveraendert, Position 2 geaendert, Position 3 neu.
  res := public.save_incoming_review(inv1,
    '{"supplier_iban":"DE89370400440532013001","issue_date":"2026-10-02"}',
    '[{"position":1,"description":"Kopierpapier A4","quantity":"10","unit_price":"5.00","line_net":"50.00","tax_rate":"19","tax_category":"S"},
      {"position":2,"description":"Toner schwarz","quantity":"1","unit_price":"50.00","line_net":"50.00","tax_rate":"19","tax_category":"S"},
      {"position":3,"description":"Versand","quantity":"1","unit_price":"0.00","line_net":"0.00","tax_rate":"19","tax_category":"S"}]',
    tok);
  if (res ->> 'changed')::boolean is not true then raise exception 'FAIL 2a: Aenderung nicht erkannt: %', res; end if;

  select * into r from public.incoming_invoices where id = inv1;
  if r.supplier_iban <> 'DE89370400440532013001' or r.issue_date <> date '2026-10-02' then
    raise exception 'FAIL 2b: Kopf nicht gespeichert';
  end if;
  if r.external_number <> 'PS-77' or r.supplier_name <> 'Papier Schmidt KG' then
    raise exception 'FAIL 2c: nicht mitgegebene Felder veraendert';
  end if;
  if not r.checks_stale then raise exception 'FAIL 2d: Pruefergebnis nicht entwertet'; end if;
  if r.source_snapshot -> 'invoice' ->> 'supplier_iban' <> 'DE89370400440532013000' then
    raise exception 'FAIL 2e: Schnappschuss mitgeaendert';
  end if;

  if (select id from public.incoming_invoice_lines where incoming_invoice_id = inv1 and position = 1) <> line1_id
     or (select id from public.incoming_invoice_lines where incoming_invoice_id = inv1 and position = 2) <> line2_id then
    raise exception 'FAIL 2f: Positionen ersetzt statt abgeglichen';
  end if;
  select count(*) into cnt from public.incoming_invoice_lines where incoming_invoice_id = inv1;
  if cnt <> 3 then raise exception 'FAIL 2g: % statt 3 Positionen', cnt; end if;

  select * into e from public.incoming_invoice_edits where id = (res ->> 'editId')::uuid;
  if e.edited_by <> ua then raise exception 'FAIL 2h: Protokoll ohne korrigierende Person'; end if;
  if e.changes -> 'fields' -> 'supplier_iban' ->> 'old' <> 'DE89370400440532013000'
     or e.changes -> 'fields' -> 'supplier_iban' ->> 'new' <> 'DE89370400440532013001'
     or not (e.changes -> 'fields' ? 'issue_date')
     or (select count(*) from jsonb_object_keys(e.changes -> 'fields')) <> 2 then
    raise exception 'FAIL 2i: Feldunterschied falsch: %', e.changes -> 'fields';
  end if;
  if e.changes -> 'lines' ? '1'
     or e.changes -> 'lines' -> '2' -> 'new' ->> 'description' <> 'Toner schwarz'
     or e.changes -> 'lines' -> '3' -> 'old' <> 'null'::jsonb then
    raise exception 'FAIL 2j: Positionsunterschied falsch: %', e.changes -> 'lines';
  end if;

  -- Position entfernen
  res := public.save_incoming_review(inv1, '{}',
    '[{"position":1,"description":"Kopierpapier A4","quantity":"10","unit_price":"5.00","line_net":"50.00","tax_rate":"19","tax_category":"S"},
      {"position":2,"description":"Toner schwarz","quantity":"1","unit_price":"50.00","line_net":"50.00","tax_rate":"19","tax_category":"S"}]',
    tok);
  select * into e from public.incoming_invoice_edits where id = (res ->> 'editId')::uuid;
  if e.changes -> 'lines' -> '3' -> 'new' <> 'null'::jsonb
     or (select count(*) from public.incoming_invoice_lines where incoming_invoice_id = inv1) <> 2 then
    raise exception 'FAIL 2k: Entfernen einer Position nicht gespeichert oder protokolliert';
  end if;

  -- ==========================================================================
  -- 3 — Speichern ohne Aenderung
  -- ==========================================================================
  select count(*) into cnt from public.incoming_invoice_edits where incoming_invoice_id = inv1;
  res := public.save_incoming_review(inv1, '{"supplier_iban":"DE89370400440532013001"}',
    '[{"position":1,"description":"Kopierpapier A4","quantity":"10.0000","unit_price":"5","line_net":"50","tax_rate":"19","tax_category":"S"},
      {"position":2,"description":"Toner schwarz","quantity":"1","unit_price":"50.00","line_net":"50.00","tax_rate":"19","tax_category":"S"}]',
    tok);
  if (res ->> 'changed')::boolean then raise exception 'FAIL 3a: unveraenderter Stand als Aenderung gemeldet'; end if;
  if (select count(*) from public.incoming_invoice_edits where incoming_invoice_id = inv1) <> cnt then
    raise exception 'FAIL 3b: Protokoll ohne Aenderung geschrieben';
  end if;

  -- ==========================================================================
  -- 4 — Abgewiesen
  -- ==========================================================================
  blockiert := false;
  begin perform public.save_incoming_review(inv1, '{}', '[]', 'falsch');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4a: Speichern ohne Gate'; end if;

  blockiert := false;
  begin perform public.save_incoming_review(inv1, '{"status":"approved"}', '[]', tok);
  exception when invalid_parameter_value then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4b: Status ueber das Review gesetzt'; end if;

  blockiert := false;
  begin perform public.save_incoming_review(inv1, '{"supplier_key":"X"}', '[]', tok);
  exception when invalid_parameter_value then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4c: Lieferantenschluessel ueber das Review gesetzt'; end if;

  blockiert := false;
  begin perform public.save_incoming_review(inv1, '{"external_number":"PS-78"}', '[]', tok);
  exception when invalid_parameter_value then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4d: Nummer ohne Normalform gespeichert'; end if;

  blockiert := false;
  begin perform public.save_incoming_review(inv1, '{}',
    '[{"position":1,"description":"a"},{"position":1,"description":"b"}]', tok);
  exception when invalid_parameter_value then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4e: doppelte Positionsnummer angenommen'; end if;

  blockiert := false;
  begin perform public.save_incoming_review(inv1, '{}', '[{"position":1,"description":"a","id":"x"}]', tok);
  exception when invalid_parameter_value then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4f: unbekannter Positionsschluessel angenommen'; end if;

  -- XML-Beleg: die XML ist das Original.
  inv2 := (public.persist_incoming_invoice(j2, hash2, sup,
    head - 'field_confidence' || '{"source":"xrechnung_ubl","external_number":"PS-90","external_number_normalized":"PS90"}',
    '[]', tok) ->> 'invoiceId')::uuid;
  blockiert := false;
  begin perform public.save_incoming_review(inv2, '{"supplier_iban":"DE00"}', '[]', tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4g: XML-Beleg ueber das Review geaendert'; end if;

  -- Fremder Mandant
  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  blockiert := false;
  begin perform public.save_incoming_review(inv1, '{"supplier_iban":"DE00"}', '[]', tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4h: fremder Mandant hat gespeichert'; end if;
  select count(*) into cnt from public.incoming_invoice_edits where incoming_invoice_id = inv1;
  if cnt <> 0 then raise exception 'FAIL 4i: fremder Mandant sieht das Protokoll'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);

  -- Nach der Freigabe
  perform public.apply_incoming_checks(inv1, '[]', null, tok);
  update public.incoming_invoices set status = 'approved' where id = inv1;
  blockiert := false;
  begin perform public.save_incoming_review(inv1, '{"supplier_iban":"DE00"}', '[]', tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4j: freigegebenen Beleg korrigiert'; end if;

  -- Abgelehnt: Den Inhalt schuetzt hier nur die RPC, der Guard aus Spec 20
  -- haelt bei `rejected` allein den Grund fest.
  set local role service_role;
  perform public.claim_import_job(j4, 'w19', 600);
  inv4 := (public.persist_incoming_extraction(j4, 'w19', hash4, sup,
    head || '{"external_number":"PS-92","external_number_normalized":"PS92"}', lines) ->> 'invoiceId')::uuid;
  set local role authenticated;
  update public.incoming_invoices set status = 'rejected', rejection_reason = 'incorrect_content' where id = inv4;
  blockiert := false;
  begin perform public.save_incoming_review(inv4, '{"supplier_iban":"DE00"}', '[]', tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4k: abgelehnten Beleg korrigiert'; end if;

  -- ==========================================================================
  -- 5 — Protokoll
  -- ==========================================================================
  blockiert := false;
  begin
    insert into public.incoming_invoice_edits (organization_id, incoming_invoice_id, edited_by, changes)
    values (org_a, inv1, ua, '{"fields":{},"lines":{}}');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5a: Protokoll direkt beschreibbar'; end if;

  reset role;
  blockiert := false;
  begin
    update public.incoming_invoice_edits set changes = '{"fields":{},"lines":{}}' where incoming_invoice_id = inv1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5b: Protokoll umgeschrieben'; end if;

  blockiert := false;
  begin
    delete from public.incoming_invoice_edits where incoming_invoice_id = inv1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5c: Protokoll geloescht'; end if;
  set local role authenticated;

  -- Ein Beleg, der vor der ersten Pruefung verworfen wird, nimmt sein
  -- Protokoll mit.
  set local role service_role;
  perform public.claim_import_job(j3, 'w19', 600);
  inv3 := (public.persist_incoming_extraction(j3, 'w19', hash3, sup,
    head || '{"external_number":"PS-91","external_number_normalized":"PS91"}', lines) ->> 'invoiceId')::uuid;
  set local role authenticated;
  perform public.save_incoming_review(inv3, '{"supplier_iban":"DE89370400440532013001"}', lines, tok);
  delete from public.incoming_invoices where id = inv3;
  get diagnostics cnt = row_count;
  if cnt <> 1 then raise exception 'FAIL 5d: verworfener Beleg nicht geloescht'; end if;
  select count(*) into cnt from public.incoming_invoice_edits where incoming_invoice_id = inv3;
  if cnt <> 0 then raise exception 'FAIL 5e: Protokoll des verworfenen Belegs bleibt stehen'; end if;

  reset role;

  raise notice 'OK — Spec 19 Fundament: Schnappschuss, Bewertung, Korrektur';
end $$;

select '19-incoming-extraction: alle Pruefungen bestanden' as ergebnis;

rollback;
