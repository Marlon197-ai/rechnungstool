-- 17b — Eingangsrechnungen: Review 04.10.2026 (references/review-spec17-2026-10-04.md)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   S2  Beleg kann nicht auf den Lieferanten eines fremden Mandanten zeigen
--   S5  Import-Job kann nicht auf den Beleg eines fremden Mandanten zeigen
--   S4  Schreibsperre waehrend der Loesch-Karenz (Insert, Update, Delete)
--   S3  Loeschen nur vor der ersten Pruefung; danach ueber `rejected`

begin;

-- Seit Review Spec 20 (G1) verlangt die Freigabe eine gelungene
-- Formatpruefung (`validated_at`). Belege dieses Tests gelten als validiert,
-- sofern ein Abschnitt nichts anderes sagt; die Freigabesperre ohne
-- Validierung prueft `20-incoming-checks.test.sql` (Abschnitt 11). Nur in
-- dieser Transaktion (ROLLBACK).
alter table public.incoming_invoices alter column validated_at set default now();

-- Dieser Test prueft die Trigger- und RLS-Schicht als `authenticated`. Seit
-- Review Spec 18 (D1) darf `authenticated` Inhalt von Belegen und Positionen
-- nicht mehr direkt schreiben — das prueft `18-incoming-xml.test.sql` (5h–5j).
-- Damit die Pruefungen hier weiter die Trigger treffen und nicht schon das
-- fehlende Recht, gilt das alte Recht nur in dieser Transaktion (ROLLBACK).
grant insert, update on public.incoming_invoices to authenticated;
grant insert, update, delete on public.incoming_invoice_lines to authenticated;

insert into private.gate_secrets (name, secret)
values ('incoming_checks', 'test-secret-review17-0123456789abcdef0123')
on conflict (name) do update set secret = excluded.secret;

do $$
declare
  tok constant text := 'test-secret-review17-0123456789abcdef0123';
  ua uuid := 'c17b1111-1111-4111-8111-111111111111';
  ub uuid := 'c17b2222-2222-4222-8222-222222222222';
  org_a uuid; org_b uuid;
  sup_a uuid; sup_b uuid;
  inv_new uuid; inv_checked uuid; inv_approved uuid; inv_rejected uuid; inv_b uuid; inv_lock uuid;
  job uuid;
  blockiert boolean;
  cnt int;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e17ba@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e17bb@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;

  insert into public.suppliers (organization_id, supplier_key, name) values (org_a, 'DE111', 'Lieferant A') returning id into sup_a;
  insert into public.suppliers (organization_id, supplier_key, name) values (org_b, 'DE222', 'Lieferant B') returning id into sup_b;

  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number)
  values (org_a, sup_a, 'xrechnung_ubl', 'extracted', 'A-NEU') returning id into inv_new;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number)
  values (org_a, sup_a, 'xrechnung_ubl', 'extracted', 'A-GEPRUEFT') returning id into inv_checked;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number)
  values (org_a, sup_a, 'xrechnung_ubl', 'extracted', 'A-FREI') returning id into inv_approved;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number)
  values (org_a, sup_a, 'xrechnung_ubl', 'extracted', 'A-ABGELEHNT') returning id into inv_rejected;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number)
  values (org_b, sup_b, 'xrechnung_ubl', 'extracted', 'B-1') returning id into inv_b;

  -- ==========================================================================
  -- S2 — Lieferant eines fremden Mandanten
  -- ==========================================================================
  blockiert := false;
  begin
    insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number)
    values (org_a, sup_b, 'xrechnung_ubl', 'extracted', 'A-FREMD');
  exception when foreign_key_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL S2a: Beleg mit Lieferant eines fremden Mandanten angelegt'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  blockiert := false;
  begin
    update public.incoming_invoices set supplier_id = sup_b where id = inv_new;
  exception when foreign_key_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL S2b: Lieferant eines fremden Mandanten per PostgREST zugeordnet'; end if;

  -- Eigener Lieferant und Beleg ohne Lieferant bleiben moeglich.
  update public.incoming_invoices set supplier_id = null where id = inv_new;
  update public.incoming_invoices set supplier_id = sup_a where id = inv_new;

  -- ==========================================================================
  -- S5 — Import-Job auf fremden Beleg
  -- ==========================================================================
  -- Seit Review Spec 22 (L1) setzt die Verknuepfung nur das Einlesen (Marke
  -- `incoming.linking_job`). Hier wird sie simuliert, damit die Pruefung den
  -- Fremdschluessel trifft und nicht schon den Riegel aus L1.
  job := gen_random_uuid();
  perform set_config('incoming.linking_job', job::text, true);
  blockiert := false;
  begin
    insert into public.import_jobs (id, organization_id, kind, file_type, incoming_invoice_id)
    values (job, org_a, 'incoming_invoice', 'xml', inv_b);
  exception when foreign_key_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL S5a: Import-Job verweist auf fremden Beleg'; end if;

  insert into public.import_jobs (id, organization_id, kind, file_type, incoming_invoice_id)
  values (job, org_a, 'incoming_invoice', 'xml', inv_new);
  perform set_config('incoming.linking_job', '', true);

  -- ==========================================================================
  -- S3 — Loeschen nur vor der ersten Pruefung
  -- ==========================================================================
  perform public.apply_incoming_checks(inv_checked,  '[]', null, tok);
  perform public.apply_incoming_checks(inv_approved, '[]', null, tok);
  perform public.apply_incoming_checks(inv_rejected, '[]', null, tok);
  update public.incoming_invoices set status = 'approved' where id = inv_approved;
  update public.incoming_invoices set status = 'rejected', rejection_reason = 'other', rejection_note = 'Test'
   where id = inv_rejected;

  blockiert := false;
  begin
    delete from public.incoming_invoices where id = inv_checked;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL S3a: gepruefter Beleg geloescht'; end if;

  blockiert := false;
  begin
    delete from public.incoming_invoices where id = inv_approved;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL S3b: freigegebener Beleg geloescht'; end if;

  blockiert := false;
  begin
    delete from public.incoming_invoices where id = inv_rejected;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL S3c: abgelehnter Beleg geloescht'; end if;

  -- Ein Fehlimport vor der Pruefung darf weg; der Job bleibt als Nachweis,
  -- nur sein Verweis wird geleert (S5: set null nur fuer die Verweisspalte).
  delete from public.incoming_invoices where id = inv_new;
  get diagnostics cnt = row_count;
  if cnt <> 1 then raise exception 'FAIL S3d: ungepruefter Beleg liess sich nicht verwerfen'; end if;
  select count(*) into cnt from public.import_jobs
   where id = job and incoming_invoice_id is null and organization_id = org_a;
  if cnt <> 1 then raise exception 'FAIL S3e: Job nach Verwerfen des Belegs nicht erhalten'; end if;

  -- ==========================================================================
  -- S4 — Schreibsperre waehrend der Loesch-Karenz
  -- ==========================================================================
  insert into public.incoming_invoices (organization_id, source, status, external_number)
  values (org_a, 'pdf_llm', 'received', 'A-LOCK') returning id into inv_lock;

  reset role;
  insert into public.deletion_requests (user_id, requested_at, scheduled_for)
  values (ua, now(), now() + interval '30 days');
  set local role authenticated;

  -- Lesen bleibt moeglich.
  select count(*) into cnt from public.incoming_invoices where organization_id = org_a;
  if cnt = 0 then raise exception 'FAIL S4a: Lesen waehrend der Karenz gesperrt'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoices (organization_id, source, status, external_number)
    values (org_a, 'pdf_llm', 'received', 'A-LOCK-2');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL S4b: Beleg waehrend der Karenz angelegt'; end if;

  blockiert := false;
  begin
    insert into public.suppliers (organization_id, supplier_key, name) values (org_a, 'LOCK', 'Lock GmbH');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL S4c: Lieferant waehrend der Karenz angelegt'; end if;

  blockiert := false;
  begin
    update public.suppliers set name = 'Neu' where id = sup_a;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL S4d: Lieferant waehrend der Karenz geaendert'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoice_lines (incoming_invoice_id, organization_id, position, description)
    values (inv_lock, org_a, 1, 'x');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL S4e: Position waehrend der Karenz angelegt'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoice_findings (incoming_invoice_id, organization_id, finding_type, severity, code)
    values (inv_lock, org_a, 'validation', 'info', 'probe');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL S4f: Befund waehrend der Karenz angelegt'; end if;

  -- DELETE: die RESTRICTIVE-Policy filtert die Zeile weg — nichts geloescht.
  delete from public.incoming_invoices where id = inv_lock;
  get diagnostics cnt = row_count;
  if cnt <> 0 then raise exception 'FAIL S4g: Beleg waehrend der Karenz geloescht'; end if;

  reset role;
  update public.deletion_requests set status = 'cancelled', cancelled_at = now() where user_id = ua;
  set local role authenticated;

  -- Nach dem Widerruf geht es wieder.
  delete from public.incoming_invoices where id = inv_lock;
  get diagnostics cnt = row_count;
  if cnt <> 1 then raise exception 'FAIL S4h: nach Widerruf des Loeschantrags weiter gesperrt'; end if;

  reset role;

  raise notice 'OK — Review-Befunde S2–S5 aus Spec 17 behoben';
end $$;

select '17b-incoming-review-fixes: alle Pruefungen bestanden' as ergebnis;

rollback;
