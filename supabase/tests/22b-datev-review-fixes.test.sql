-- 22b — DATEV-Export: Review 04.10.2026 (references/review-spec22-2026-10-04.md)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   L1  Die Verknuepfung Upload-Job ↔ Beleg setzt nur das Einlesen und ist
--       danach unveraenderbar — kein fremder Job an einen freigegebenen Beleg,
--       kein Loesen des Originals. Verwerfen vor der Pruefung bleibt moeglich.
--   K2  Kontierungen sind waehrend der Loesch-Karenz nicht loeschbar.
-- L2 (Zeilensperre im Kontierungs-Guard) braucht zwei Verbindungen und ist
-- im Review-Bericht mit einem Zwei-Sitzungen-Lauf belegt.

begin;

-- Belege gelten als validiert (Review Spec 20, G1); nur in dieser Transaktion.
alter table public.incoming_invoices alter column validated_at set default now();

insert into private.gate_secrets (name, secret)
values ('incoming_checks', 'test-secret-review22-0123456789abcdef0123')
on conflict (name) do update set secret = excluded.secret;

do $$
declare
  tok constant text := 'test-secret-review22-0123456789abcdef0123';
  ua uuid := 'c22b1111-1111-4111-8111-111111111111';
  org_a uuid;
  sup uuid;
  inv uuid; inv_new uuid;
  job_orig uuid := gen_random_uuid();
  job_new uuid := gen_random_uuid();
  job_fake uuid;
  blockiert boolean;
  cnt int;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e22b@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;

  insert into public.suppliers (organization_id, supplier_key, name) values (org_a, 'DE1', 'L') returning id into sup;

  -- Ein freigegebener Beleg mit seinem Original-Job — und ein noch
  -- ungepruefter mit Job (fuer das Verwerfen). Verknuepft wie vom Einlesen.
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, file_sha256)
  values (org_a, sup, 'xrechnung_ubl', 'extracted', 'R-1', repeat('a', 64)) returning id into inv;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, file_sha256)
  values (org_a, sup, 'xrechnung_ubl', 'extracted', 'R-2', repeat('b', 64)) returning id into inv_new;

  perform set_config('incoming.linking_job', job_orig::text, true);
  insert into public.import_jobs (id, organization_id, kind, file_type, file_sha256, incoming_invoice_id)
  values (job_orig, org_a, 'incoming_invoice', 'xml', repeat('a', 64), inv);
  perform set_config('incoming.linking_job', job_new::text, true);
  insert into public.import_jobs (id, organization_id, kind, file_type, file_sha256, incoming_invoice_id)
  values (job_new, org_a, 'incoming_invoice', 'xml', repeat('b', 64), inv_new);
  perform set_config('incoming.linking_job', '', true);

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  perform public.apply_incoming_checks(inv, '[]', null, tok);
  update public.incoming_invoices set status = 'approved' where id = inv;

  -- ==========================================================================
  -- L1 — Verknuepfung unveraenderbar
  -- ==========================================================================
  -- (a) fremden Job direkt mit Verknuepfung anlegen
  blockiert := false;
  begin
    insert into public.import_jobs (organization_id, kind, file_type, file_sha256, incoming_invoice_id)
    values (org_a, 'incoming_invoice', 'pdf', repeat('f', 64), inv);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL L1a: Job mit Verknuepfung direkt angelegt'; end if;

  -- (b) eigenen Job nachtraeglich an den freigegebenen Beleg haengen
  insert into public.import_jobs (organization_id, kind, file_type, file_sha256)
  values (org_a, 'incoming_invoice', 'pdf', repeat('f', 64)) returning id into job_fake;
  blockiert := false;
  begin
    update public.import_jobs set incoming_invoice_id = inv where id = job_fake;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL L1b: fremder Job an freigegebenen Beleg gehaengt'; end if;

  -- (c) Original-Job vom Beleg loesen
  blockiert := false;
  begin
    update public.import_jobs set incoming_invoice_id = null where id = job_orig;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL L1c: Original-Job vom Beleg geloest'; end if;

  -- (d) Original-Job auf einen anderen Beleg umhaengen
  blockiert := false;
  begin
    update public.import_jobs set incoming_invoice_id = inv_new where id = job_orig;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL L1d: Original-Job umgehaengt'; end if;

  select count(*) into cnt from public.import_jobs where incoming_invoice_id = inv;
  if cnt <> 1 then raise exception 'FAIL L1e: % Jobs am Beleg statt 1', cnt; end if;

  -- (e) Verwerfen vor der Pruefung bleibt moeglich: der Job bleibt, der
  -- Verweis wird geleert (on delete set null).
  delete from public.incoming_invoices where id = inv_new;
  get diagnostics cnt = row_count;
  if cnt <> 1 then raise exception 'FAIL L1f: ungepruefter Beleg nicht verwerfbar'; end if;
  select count(*) into cnt from public.import_jobs where id = job_new and incoming_invoice_id is null;
  if cnt <> 1 then raise exception 'FAIL L1g: Job nach Verwerfen nicht erhalten'; end if;

  -- ==========================================================================
  -- K2 — Kontierung waehrend der Loesch-Karenz
  -- ==========================================================================
  insert into public.supplier_accounts (supplier_id, organization_id, creditor_account, expense_account)
  values (sup, org_a, '70001', '4930');
  insert into public.incoming_invoice_accounts (incoming_invoice_id, organization_id, expense_account)
  values (inv, org_a, '4940');

  reset role;
  insert into public.deletion_requests (user_id, requested_at, scheduled_for)
  values (ua, now(), now() + interval '30 days');
  set local role authenticated;

  delete from public.incoming_invoice_accounts where incoming_invoice_id = inv;
  get diagnostics cnt = row_count;
  if cnt <> 0 then raise exception 'FAIL K2a: Beleg-Kontierung waehrend der Karenz geloescht'; end if;

  delete from public.supplier_accounts where supplier_id = sup;
  get diagnostics cnt = row_count;
  if cnt <> 0 then raise exception 'FAIL K2b: Lieferanten-Kontierung waehrend der Karenz geloescht'; end if;

  reset role;
  update public.deletion_requests set status = 'cancelled', cancelled_at = now() where user_id = ua;
  set local role authenticated;

  delete from public.incoming_invoice_accounts where incoming_invoice_id = inv;
  get diagnostics cnt = row_count;
  if cnt <> 1 then raise exception 'FAIL K2c: nach Widerruf weiter gesperrt'; end if;

  reset role;

  raise notice 'OK — Review-Befunde L1/K2 aus Spec 22 behoben';
end $$;

select '22b-datev-review-fixes: alle Pruefungen bestanden' as ergebnis;

rollback;
