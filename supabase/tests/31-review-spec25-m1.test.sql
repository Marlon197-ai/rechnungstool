-- 31 — Review Spec 25, M1: Freigabe eines geschaetzten Belegs nur nach Review
-- (Migration 20261123120000_review_spec25_m1_review_nachweis)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Ordner-Beleg `pdf_llm` nach Pruefstufe: Freigabe ohne Review abgewiesen
--      (vorher: gelang — Bericht 22.11.2026)
--   2  Nachweis setzt niemand ausser save_incoming_review (Nutzer, Service,
--      Anlegen)
--   3  Bestaetigen ohne Aenderung setzt den Nachweis, schreibt kein Protokoll
--      und entwertet die Pruefung nicht
--   4  Danach gelingt die Freigabe
--   5  XML-Beleg braucht keinen Review-Nachweis

begin;

do $$
declare
  ua uuid := 'c3101111-1111-4111-8111-111111111111';
  org_a uuid;
  tok text;
  j1 uuid := gen_random_uuid();
  hash1 text := repeat('d', 64);
  inv1 uuid;
  r public.incoming_invoices;
  res jsonb;
  blockiert boolean;
  meldung text;
  cnt int;

  sup  jsonb := '{"supplier_key":"DE311222333","name":"Ordner Lieferant GmbH","vat_id":"DE311222333","country_code":"DE"}';
  head jsonb := '{"source":"pdf_llm","document_type":380,"external_number":"OL-1","external_number_normalized":"OL1","currency":"EUR","issue_date":"2026-11-01","document_grand_total":"119.00","tax_breakdown":[],"supplier_name":"Ordner Lieferant GmbH","supplier_vat_id":"DE311222333","supplier_iban":"DE89370400440532013000"}';
  lines jsonb := '[{"position":1,"description":"Leistung","quantity":"1","unit_price":"100.00","line_net":"100.00","tax_rate":"19","tax_category":"S"}]';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e31a@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;

  insert into private.gate_secrets (name, secret)
  values ('incoming_checks', 'test-' || repeat('s', 40))
  on conflict (name) do nothing;
  select secret into tok from private.gate_secrets where name = 'incoming_checks';

  -- Ordner-Weg wie im Worker: Service-Rolle legt an, routet ohne Nutzer,
  -- claimt und speichert die Extraktion.
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  set local role service_role;
  insert into public.import_jobs (id, organization_id, kind, file_type, file_sha256, origin)
  values (j1, org_a, 'incoming_invoice', 'pdf', hash1, 'folder');
  perform public.route_incoming_job_to_worker(j1, tok);
  perform public.claim_import_job(j1, 'w31', 600);
  inv1 := (public.persist_incoming_extraction(j1, 'w31', hash1, sup, head, lines) ->> 'invoiceId')::uuid;
  -- Pruefstufe wie `validateIncomingInvoice` im Worker.
  update public.incoming_invoices set validated_at = now() where id = inv1;
  perform public.apply_incoming_checks(inv1, '[]', null, tok);
  reset role;

  select * into r from public.incoming_invoices where id = inv1;
  if r.status <> 'checked' or r.checks_stale or r.reviewed_at is not null then
    raise exception 'FAIL 0: Ausgangslage % / stale % / reviewed %', r.status, r.checks_stale, r.reviewed_at;
  end if;

  -- ==========================================================================
  -- 1 — Freigabe ohne Review
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = inv1;
  exception when insufficient_privilege then
    blockiert := true;
    get stacked diagnostics meldung = message_text;
  end;
  if not blockiert then raise exception 'FAIL 1a: pdf_llm-Ordnerbeleg ohne Review freigegeben'; end if;
  if meldung not like '%im Review noch nicht bestaetigt%' then
    raise exception 'FAIL 1b: falsche Meldung: %', meldung;
  end if;

  -- ==========================================================================
  -- 2 — Nachweis nicht direkt setzbar
  -- ==========================================================================
  blockiert := false;
  begin update public.incoming_invoices set reviewed_at = now() where id = inv1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2a: Nutzer setzt reviewed_at'; end if;

  reset role;
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  set local role service_role;
  blockiert := false;
  begin update public.incoming_invoices set reviewed_at = now(), reviewed_by = ua where id = inv1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2b: Service-Rolle setzt reviewed_at am Review vorbei'; end if;

  -- Marke fuer einen anderen Beleg hilft nicht.
  perform set_config('incoming.recording_review', gen_random_uuid()::text, true);
  blockiert := false;
  begin update public.incoming_invoices set reviewed_at = now() where id = inv1;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2c: fremde Marke oeffnet den Nachweis'; end if;
  perform set_config('incoming.recording_review', '', true);

  blockiert := false;
  begin
    insert into public.incoming_invoices (organization_id, source, status, file_sha256, reviewed_at)
    values (org_a, 'pdf_llm', 'extracted', repeat('9', 64), now());
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2d: Beleg mit Nachweis angelegt'; end if;
  reset role;

  -- ==========================================================================
  -- 3 — Bestaetigen ohne Aenderung
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;
  res := public.save_incoming_review(inv1, '{}', lines, tok);
  if (res ->> 'changed')::boolean then raise exception 'FAIL 3a: unveraendert, aber changed: %', res; end if;

  select * into r from public.incoming_invoices where id = inv1;
  if r.reviewed_at is null or r.reviewed_by is distinct from ua then
    raise exception 'FAIL 3b: Nachweis fehlt: % / %', r.reviewed_at, r.reviewed_by;
  end if;
  if r.checks_stale then raise exception 'FAIL 3c: Bestaetigen hat die Pruefung entwertet'; end if;
  select count(*) into cnt from public.incoming_invoice_edits where incoming_invoice_id = inv1;
  if cnt <> 0 then raise exception 'FAIL 3d: Protokoll ohne Aenderung (%)', cnt; end if;
  if current_setting('incoming.recording_review', true) is distinct from '' then
    raise exception 'FAIL 3e: Marke bleibt nach dem Speichern gesetzt';
  end if;

  -- ==========================================================================
  -- 4 — Freigabe nach Review
  -- ==========================================================================
  update public.incoming_invoices set status = 'approved' where id = inv1;
  select status into r.status from public.incoming_invoices where id = inv1;
  if r.status <> 'approved' then raise exception 'FAIL 4: Freigabe nach Review abgewiesen'; end if;
  reset role;

  -- ==========================================================================
  -- 5 — Die Regel gilt nur fuer pdf_llm
  -- ==========================================================================
  -- Statisch belegt: die Bedingung im Waechter. Ein XML-Beleg laeuft ueber
  -- `guard_incoming_approval_validated` (Test 20) und bleibt ohne Nachweis
  -- freigebbar.
  if not exists (
    select 1 from pg_proc
     where proname = 'guard_incoming_review_proof'
       and prosrc like '%new.source = ''pdf_llm''%'
  ) then
    raise exception 'FAIL 5: Waechter nicht auf pdf_llm begrenzt';
  end if;

  raise notice '31-review-spec25-m1: alle Pruefungen bestanden';
end;
$$;

rollback;
