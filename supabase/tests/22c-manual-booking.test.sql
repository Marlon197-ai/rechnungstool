-- 22c — DATEV-Export: „ausserhalb des Exports gebucht" (Review Spec 22, L4)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  Nur ein freigegebener Beleg laesst sich so vermerken (nicht ungeprueft,
--      nicht abgelehnt, nicht exportiert); Grund und Notiz validiert
--   2  Wer und wann setzt die DB, nicht der Client
--   3  Append-only: kein Update, kein Delete, kein zweiter Vermerk
--   4  Danach ist der Status endgueltig: kein Export, keine Ablehnung
--   5  Mandantengrenze und Schreibsperre in der Loesch-Karenz

begin;

-- Belege gelten als validiert (Review Spec 20, G1); nur in dieser Transaktion.
alter table public.incoming_invoices alter column validated_at set default now();

insert into private.gate_secrets (name, secret)
values ('incoming_checks', 'test-secret-review22c-0123456789abcdef012')
on conflict (name) do update set secret = excluded.secret;

do $$
declare
  tok constant text := 'test-secret-review22c-0123456789abcdef012';
  ua uuid := 'c22c1111-1111-4111-8111-111111111111';
  ub uuid := 'c22c2222-2222-4222-8222-222222222222';
  fremd uuid := 'c22c3333-3333-4333-8333-333333333333';
  org_a uuid; org_b uuid;
  sup uuid; sup_b uuid;
  i_ok uuid; i_neu uuid; i_abgelehnt uuid; i_export uuid; i_b uuid; i_lock uuid;
  ex1 uuid := 'e22c0000-0000-4000-8000-000000000001';
  ex2 uuid := 'e22c0000-0000-4000-8000-000000000002';
  v_by uuid; v_at timestamptz; v_status text;
  blockiert boolean;
  cnt int;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e22ca@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','e22cb@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;

  insert into public.suppliers (organization_id, supplier_key, name) values (org_a, 'DE1', 'L') returning id into sup;
  insert into public.suppliers (organization_id, supplier_key, name) values (org_b, 'DE2', 'M') returning id into sup_b;

  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, document_grand_total)
  values (org_a, sup, 'xrechnung_ubl', 'extracted', 'R-OK', 119.00) returning id into i_ok;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, document_grand_total)
  values (org_a, sup, 'xrechnung_ubl', 'extracted', 'R-NEU', 10.00) returning id into i_neu;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, document_grand_total)
  values (org_a, sup, 'xrechnung_ubl', 'extracted', 'R-ABG', 20.00) returning id into i_abgelehnt;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, document_grand_total)
  values (org_a, sup, 'xrechnung_ubl', 'extracted', 'R-EXP', 30.00) returning id into i_export;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, document_grand_total)
  values (org_a, sup, 'xrechnung_ubl', 'extracted', 'R-LOCK', 40.00) returning id into i_lock;
  insert into public.incoming_invoices (organization_id, supplier_id, source, status, external_number, document_grand_total)
  values (org_b, sup_b, 'xrechnung_ubl', 'extracted', 'B-1', 50.00) returning id into i_b;

  insert into public.datev_settings (organization_id, consultant_number, client_number, fiscal_year_start, gl_account_length, chart_of_accounts)
  values (org_a, 1234567, 10001, '2026-01-01', 4, 'SKR03');
  insert into public.supplier_accounts (supplier_id, organization_id, creditor_account, expense_account)
  values (sup, org_a, '70001', '4930');

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  -- Pakete mit Reservierung ablegen (Review Spec 22, K3).
  perform public.reserve_datev_export_upload(ex1, org_a, tok);
  perform public.reserve_datev_export_upload(ex2, org_a, tok);
  insert into storage.objects (bucket_id, name)
  values ('invoices', org_a || '/datev-exports/' || ex1 || '.zip'),
         ('invoices', org_a || '/datev-exports/' || ex2 || '.zip');

  perform public.apply_incoming_checks(i_ok, '[]', null, tok);
  perform public.apply_incoming_checks(i_abgelehnt, '[]', null, tok);
  perform public.apply_incoming_checks(i_export, '[]', null, tok);
  perform public.apply_incoming_checks(i_lock, '[]', null, tok);
  update public.incoming_invoices set status = 'approved' where id in (i_ok, i_export, i_lock);
  update public.incoming_invoices set status = 'rejected', rejection_reason = 'other', rejection_note = 'Test'
   where id = i_abgelehnt;

  perform public.export_incoming_invoices(ex1, org_a,
    jsonb_build_array(jsonb_build_object('invoiceId', i_export, 'grossTotal', '30.00',
                                         'creditorAccount', '70001', 'expenseAccount', '4930')),
    'test', 'test', 30.00, repeat('a', 64), tok);

  -- ==========================================================================
  -- 1 — Nur freigegebene Belege; Eingaben validiert
  -- ==========================================================================
  blockiert := false;
  begin
    insert into public.incoming_invoice_manual_bookings (incoming_invoice_id, organization_id, reason, note)
    values (i_neu, org_a, 'booked_manually', 'Von Hand gebucht');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1a: ungepruefter Beleg als gebucht vermerkt'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoice_manual_bookings (incoming_invoice_id, organization_id, reason, note)
    values (i_abgelehnt, org_a, 'booked_manually', 'Von Hand gebucht');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1b: abgelehnter Beleg als gebucht vermerkt'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoice_manual_bookings (incoming_invoice_id, organization_id, reason, note)
    values (i_export, org_a, 'booked_manually', 'Von Hand gebucht');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1c: exportierter Beleg zusaetzlich als gebucht vermerkt'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoice_manual_bookings (incoming_invoice_id, organization_id, reason, note)
    values (i_ok, org_a, 'irgendwas', 'Von Hand gebucht');
  exception when check_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1d: unbekannter Grund angenommen'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoice_manual_bookings (incoming_invoice_id, organization_id, reason, note)
    values (i_ok, org_a, 'booked_manually', '   ');
  exception when check_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1e: leere Notiz angenommen'; end if;

  -- ==========================================================================
  -- 2 — Wer und wann setzt die DB
  -- ==========================================================================
  insert into public.incoming_invoice_manual_bookings (incoming_invoice_id, organization_id, reason, note, booked_by, booked_at)
  values (i_ok, org_a, 'booked_in_other_system', 'In Altsystem gebucht', fremd, '2000-01-01');

  select booked_by, booked_at into v_by, v_at
    from public.incoming_invoice_manual_bookings where incoming_invoice_id = i_ok;
  if v_by is distinct from ua then raise exception 'FAIL 2a: booked_by vom Client uebernommen (%)', v_by; end if;
  if v_at < now() - interval '1 minute' then raise exception 'FAIL 2b: booked_at vom Client uebernommen'; end if;

  -- ==========================================================================
  -- 3 — Append-only
  -- ==========================================================================
  blockiert := false;
  begin
    insert into public.incoming_invoice_manual_bookings (incoming_invoice_id, organization_id, reason, note)
    values (i_ok, org_a, 'booked_manually', 'Zweiter Vermerk');
  exception when unique_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3a: zweiter Vermerk zum selben Beleg'; end if;

  blockiert := false;
  begin
    update public.incoming_invoice_manual_bookings set note = 'geaendert' where incoming_invoice_id = i_ok;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3b: Vermerk geaendert'; end if;

  blockiert := false;
  begin
    delete from public.incoming_invoice_manual_bookings where incoming_invoice_id = i_ok;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3c: Vermerk geloescht'; end if;

  -- Auch mit Tabellenrecht (z. B. service_role) haelt der Trigger.
  reset role;
  blockiert := false;
  begin
    update public.incoming_invoice_manual_bookings set note = 'geaendert' where incoming_invoice_id = i_ok;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3d: Vermerk mit Tabellenrecht geaendert'; end if;

  blockiert := false;
  begin
    delete from public.incoming_invoice_manual_bookings where incoming_invoice_id = i_ok;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3e: Vermerk mit Tabellenrecht geloescht'; end if;
  set local role authenticated;

  -- ==========================================================================
  -- 4 — Status endgueltig
  -- ==========================================================================
  blockiert := false;
  begin
    perform public.export_incoming_invoices(ex2, org_a,
      jsonb_build_array(jsonb_build_object('invoiceId', i_ok, 'grossTotal', '119.00',
                                           'creditorAccount', '70001', 'expenseAccount', '4930')),
      'test', 'test', 119.00, repeat('a', 64), tok);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4a: von Hand gebuchter Beleg exportiert'; end if;

  select count(*) into cnt from public.datev_export_items where incoming_invoice_id = i_ok;
  if cnt <> 0 then raise exception 'FAIL 4b: Exportposition zum gebuchten Beleg angelegt'; end if;

  blockiert := false;
  begin
    update public.incoming_invoices
       set status = 'rejected', rejection_reason = 'other', rejection_note = 'nachtraeglich'
     where id = i_ok;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4c: gebuchter Beleg nachtraeglich abgelehnt'; end if;

  select status into v_status from public.incoming_invoices where id = i_ok;
  if v_status <> 'approved' then raise exception 'FAIL 4d: Status % statt approved', v_status; end if;

  -- ==========================================================================
  -- 5 — Mandantengrenze, Loesch-Karenz
  -- ==========================================================================
  -- Fremder Beleg mit eigenem Mandanten: der zusammengesetzte Fremdschluessel
  -- greift (der Guard sieht den fremden Beleg nicht und meldet „nicht
  -- freigegeben" — beides blockiert).
  blockiert := false;
  begin
    insert into public.incoming_invoice_manual_bookings (incoming_invoice_id, organization_id, reason, note)
    values (i_b, org_a, 'booked_manually', 'fremd');
  exception when insufficient_privilege or foreign_key_violation then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5a: Vermerk zu fremdem Beleg'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoice_manual_bookings (incoming_invoice_id, organization_id, reason, note)
    values (i_b, org_b, 'booked_manually', 'fremd');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5b: Vermerk im fremden Mandanten'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  select count(*) into cnt from public.incoming_invoice_manual_bookings;
  if cnt <> 0 then raise exception 'FAIL 5c: fremder Mandant sieht % Vermerke', cnt; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);

  reset role;
  insert into public.deletion_requests (user_id, requested_at, scheduled_for)
  values (ua, now(), now() + interval '30 days');
  set local role authenticated;

  blockiert := false;
  begin
    insert into public.incoming_invoice_manual_bookings (incoming_invoice_id, organization_id, reason, note)
    values (i_lock, org_a, 'booked_manually', 'waehrend der Karenz');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5d: Vermerk waehrend der Karenz angelegt'; end if;

  select count(*) into cnt from public.incoming_invoice_manual_bookings where organization_id = org_a;
  if cnt <> 1 then raise exception 'FAIL 5e: Lesen waehrend der Karenz gesperrt'; end if;

  reset role;

  raise notice 'OK — Review-Befund L4 aus Spec 22 behoben';
end $$;

select '22c-manual-booking: alle Pruefungen bestanden' as ergebnis;

rollback;
