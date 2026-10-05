-- 22e — DATEV-Export: Paket-Reservierung und verwaiste Pakete
-- (Review Spec 22, K3)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Ablegen nur mit Reservierung; reservieren nur ueber den Serverpfad (Gate)
--   2  Festschreiben nur mit frischer, nicht aufgegebener Reservierung
--   3  Aufgeben: nur ueber den Serverpfad, nie nach dem Festschreiben
--   4  Loeschen: aufgegebene und alte Waisen ja; Paket eines Laufs, frische
--      Ablage, fremder Mandant, Loesch-Karenz nein
--   5  Liste fuer das Aufraeumen
--   6  Obergrenze verwaister Pakete je Mandant
--
-- Alter wird als `postgres` zurueckgedreht; fuer die Reservierung mit
-- `session_replication_role = replica`, weil ihr Guard das Verschieben von
-- `reserved_at` sonst (zu Recht) abweist. Beides nur in dieser Transaktion.

begin;

-- Loeschen laeuft im Produkt ueber die Storage-API; die setzt
-- `storage.allow_delete_query`, damit ihr Statement-Trigger `protect_delete`
-- durchlaesst, und ueberlaesst die Entscheidung den RLS-Policies. Genau die
-- prueft Abschnitt 4 — ohne die Einstellung wirft der Trigger vor jeder Policy.
select set_config('storage.allow_delete_query', 'true', true);

-- Belege gelten als validiert (Review Spec 20, G1); nur in dieser Transaktion.
alter table public.incoming_invoices alter column validated_at set default now();

insert into private.gate_secrets (name, secret)
values ('incoming_checks', 'test-secret-review22e-0123456789abcdef012')
on conflict (name) do update set secret = excluded.secret;

do $$
declare
  tok constant text := 'test-secret-review22e-0123456789abcdef012';
  ua uuid := 'c22e1111-1111-4111-8111-111111111111';
  ub uuid := 'c22e2222-2222-4222-8222-222222222222';
  org_a uuid; org_b uuid;
  sup uuid; inv uuid;
  items jsonb;
  ex_ok    uuid := 'e22e0000-0000-4000-8000-000000000001';
  ex_none  uuid := 'e22e0000-0000-4000-8000-000000000002';
  ex_stale uuid := 'e22e0000-0000-4000-8000-000000000003';
  ex_aband uuid := 'e22e0000-0000-4000-8000-000000000004';
  ex_fresh uuid := 'e22e0000-0000-4000-8000-000000000005';
  ex_old   uuid := 'e22e0000-0000-4000-8000-000000000006';
  ex_b     uuid := 'e22e0000-0000-4000-8000-000000000007';
  ex_cap   uuid := 'e22e0000-0000-4000-8000-000000000008';
  ok boolean;
  blockiert boolean;
  cnt int;
  names text[];
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e22ea@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e22eb@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;

  insert into public.suppliers (organization_id, supplier_key, name) values (org_a, 'DE1', 'L') returning id into sup;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, document_grand_total)
  values (org_a, sup, 'xrechnung_ubl', 'extracted', 'R-1', 119.00) returning id into inv;
  insert into public.datev_settings (organization_id, consultant_number, client_number, fiscal_year_start, gl_account_length, chart_of_accounts)
  values (org_a, 1234567, 10001, '2026-01-01', 4, 'SKR03');
  insert into public.supplier_accounts (supplier_id, organization_id, creditor_account, expense_account)
  values (sup, org_a, '70001', '4930');
  items := jsonb_build_array(jsonb_build_object('invoiceId', inv, 'grossTotal', '119.00',
                                                'creditorAccount', '70001', 'expenseAccount', '4930'));

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  perform public.apply_incoming_checks(inv, '[]', null, tok);
  update public.incoming_invoices set status = 'approved' where id = inv;

  -- ==========================================================================
  -- 1 — Ablegen nur mit Reservierung
  -- ==========================================================================
  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name) values ('invoices', org_a || '/datev-exports/' || ex_none || '.zip');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1a: Paket ohne Reservierung abgelegt'; end if;

  blockiert := false;
  begin
    perform public.reserve_datev_export_upload(ex_none, org_a, 'falsch');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1b: Reservierung ohne Gate-Secret'; end if;

  blockiert := false;
  begin
    insert into public.datev_export_uploads (export_id, organization_id, reserved_by)
    values (ex_none, org_a, ua);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1c: Reservierung direkt geschrieben'; end if;

  blockiert := false;
  begin
    perform public.reserve_datev_export_upload(ex_b, org_b, tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1d: Reservierung im fremden Mandanten'; end if;

  -- Abgelaufene Reservierung (> 15 min): kein Ablegen mehr.
  perform public.reserve_datev_export_upload(ex_stale, org_a, tok);
  reset role;
  set local session_replication_role = replica;
  update public.datev_export_uploads set reserved_at = now() - interval '40 minutes' where export_id = ex_stale;
  set local session_replication_role = origin;
  set local role authenticated;

  blockiert := false;
  begin
    insert into storage.objects (bucket_id, name) values ('invoices', org_a || '/datev-exports/' || ex_stale || '.zip');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1e: Paket mit abgelaufener Reservierung abgelegt'; end if;

  -- Mit frischer Reservierung geht es.
  perform public.reserve_datev_export_upload(ex_ok, org_a, tok);
  insert into storage.objects (bucket_id, name) values ('invoices', org_a || '/datev-exports/' || ex_ok || '.zip');

  blockiert := false;
  begin
    perform public.reserve_datev_export_upload(ex_ok, org_a, tok);
  exception when unique_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1f: Lauf-ID zweimal reserviert'; end if;

  -- ==========================================================================
  -- 2 — Festschreiben nur mit gueltiger Reservierung
  -- ==========================================================================
  -- Pakete am Policy-Weg vorbei (als postgres) ablegen: Die Pruefung muss im
  -- Festschreiben selbst sitzen, nicht nur in der Storage-Policy.
  reset role;
  insert into storage.objects (bucket_id, name, created_at) values
    ('invoices', org_a || '/datev-exports/' || ex_none  || '.zip', now()),
    ('invoices', org_a || '/datev-exports/' || ex_stale || '.zip', now());
  set local role authenticated;

  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex_none, org_a, items, 'test', 'test', 119.00, repeat('a', 64), tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2a: Lauf ohne Reservierung festgeschrieben'; end if;

  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex_stale, org_a, items, 'test', 'test', 119.00, repeat('a', 64), tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2b: Lauf mit abgelaufener Reservierung festgeschrieben'; end if;

  perform public.reserve_datev_export_upload(ex_aband, org_a, tok);
  insert into storage.objects (bucket_id, name) values ('invoices', org_a || '/datev-exports/' || ex_aband || '.zip');
  ok := public.abandon_datev_export_upload(ex_aband, org_a, tok);
  if not ok then raise exception 'FAIL 2c: Aufgeben meldet kein Ergebnis'; end if;

  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex_aband, org_a, items, 'test', 'test', 119.00, repeat('a', 64), tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2d: aufgegebener Lauf festgeschrieben'; end if;

  select count(*) into cnt from public.datev_exports;
  if cnt <> 0 then raise exception 'FAIL 2e: % Laeufe trotz Abweisung', cnt; end if;

  -- Regulaerer Lauf
  perform public.export_incoming_invoices(ex_ok, org_a, items, 'test', 'test', 119.00, repeat('a', 64), tok);

  -- ==========================================================================
  -- 3 — Aufgeben
  -- ==========================================================================
  ok := public.abandon_datev_export_upload(ex_ok, org_a, tok);
  if ok then raise exception 'FAIL 3a: festgeschriebener Lauf aufgegeben'; end if;
  if (select abandoned_at from public.datev_export_uploads where export_id = ex_ok) is not null then
    raise exception 'FAIL 3b: Reservierung eines Laufs als aufgegeben markiert';
  end if;

  blockiert := false;
  begin
    perform public.abandon_datev_export_upload(ex_stale, org_a, 'falsch');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3c: Aufgeben ohne Gate-Secret'; end if;

  blockiert := false;
  begin
    update public.datev_export_uploads set abandoned_at = now() where export_id = ex_stale;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3d: Reservierung direkt aufgegeben'; end if;

  -- ==========================================================================
  -- 4 — Loeschen
  -- ==========================================================================
  perform public.reserve_datev_export_upload(ex_fresh, org_a, tok);
  insert into storage.objects (bucket_id, name) values ('invoices', org_a || '/datev-exports/' || ex_fresh || '.zip');

  reset role;
  -- Altbestand ohne Reservierung, zwei Stunden alt; fremder Mandant ebenso.
  insert into storage.objects (bucket_id, name, created_at) values
    ('invoices', org_a || '/datev-exports/' || ex_old || '.zip', now() - interval '2 hours'),
    ('invoices', org_b || '/datev-exports/' || ex_b   || '.zip', now() - interval '2 hours');
  -- Auch das Paket des Laufs ist alt — es bleibt trotzdem.
  update storage.objects set created_at = now() - interval '2 hours'
   where name = org_a || '/datev-exports/' || ex_ok || '.zip';
  set local role authenticated;

  delete from storage.objects where name = org_a || '/datev-exports/' || ex_ok || '.zip';
  get diagnostics cnt = row_count;
  if cnt <> 0 then raise exception 'FAIL 4a: Paket eines Laufs geloescht'; end if;

  delete from storage.objects where name = org_a || '/datev-exports/' || ex_fresh || '.zip';
  get diagnostics cnt = row_count;
  if cnt <> 0 then raise exception 'FAIL 4b: frisch abgelegtes Paket geloescht (laufender Export)'; end if;

  delete from storage.objects where name = org_b || '/datev-exports/' || ex_b || '.zip';
  get diagnostics cnt = row_count;
  if cnt <> 0 then raise exception 'FAIL 4c: Paket eines fremden Mandanten geloescht'; end if;

  -- 5 — Liste (vor dem Loeschen): aufgegeben und alt ja, Lauf und frisch nein.
  select array_agg(n order by n) into names from public.list_datev_orphan_uploads(org_a) n;
  if names is distinct from array[org_a || '/datev-exports/' || ex_aband || '.zip',
                                  org_a || '/datev-exports/' || ex_old   || '.zip'] then
    raise exception 'FAIL 5a: Aufraeumliste falsch: %', names;
  end if;

  blockiert := false;
  begin
    perform public.list_datev_orphan_uploads(org_b);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5b: Aufraeumliste eines fremden Mandanten'; end if;

  -- Waehrend der Loesch-Karenz: nichts loeschen.
  reset role;
  insert into public.deletion_requests (user_id, requested_at, scheduled_for)
  values (ua, now(), now() + interval '30 days');
  set local role authenticated;

  delete from storage.objects where name = org_a || '/datev-exports/' || ex_aband || '.zip';
  get diagnostics cnt = row_count;
  if cnt <> 0 then raise exception 'FAIL 4d: Paket waehrend der Karenz geloescht'; end if;

  reset role;
  update public.deletion_requests set status = 'cancelled', cancelled_at = now() where user_id = ua;
  set local role authenticated;

  delete from storage.objects where name = org_a || '/datev-exports/' || ex_aband || '.zip';
  get diagnostics cnt = row_count;
  if cnt <> 1 then raise exception 'FAIL 4e: aufgegebenes Paket nicht loeschbar'; end if;

  delete from storage.objects where name = org_a || '/datev-exports/' || ex_old || '.zip';
  get diagnostics cnt = row_count;
  if cnt <> 1 then raise exception 'FAIL 4f: altes verwaistes Paket nicht loeschbar'; end if;

  -- ==========================================================================
  -- 6 — Obergrenze
  -- ==========================================================================
  -- Offen sind jetzt ex_none, ex_stale, ex_fresh (3). Auf 20 auffuellen.
  reset role;
  insert into storage.objects (bucket_id, name)
  select 'invoices', org_a || '/datev-exports/' || gen_random_uuid() || '.zip'
    from generate_series(1, 17);
  set local role authenticated;

  blockiert := false;
  begin
    perform public.reserve_datev_export_upload(ex_cap, org_a, tok);
  exception when program_limit_exceeded then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 6a: Reservierung trotz 20 verwaister Pakete'; end if;

  -- Eins der aufgefuellten wieder weg (als postgres).
  reset role;
  delete from storage.objects
   where ctid = (select ctid from storage.objects
                  where name like org_a || '/datev-exports/%'
                    and name not like '%' || ex_ok || '%' and name not like '%' || ex_none || '%'
                    and name not like '%' || ex_stale || '%' and name not like '%' || ex_fresh || '%'
                  limit 1);
  set local role authenticated;
  -- 19 offen: wieder moeglich.
  perform public.reserve_datev_export_upload(ex_cap, org_a, tok);

  reset role;

  raise notice 'OK — Review-Befund K3 aus Spec 22 behoben';
end $$;

select '22e-export-uploads: alle Pruefungen bestanden' as ergebnis;

rollback;
