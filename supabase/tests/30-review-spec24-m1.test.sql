-- 30 — Security-Review Spec 24 (22.11.2026): Befund M1
-- (Migration 20261122140000_review_spec24_m1)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   M1a  Massen-Insert ins Versandprotokoll (eine Anweisung, viele Zeilen)
--        wird abgewiesen
--   M1b  Je Person hoechstens 30 Eintraege in 5 Minuten; der 31. scheitert
--   M1c  Der Zaehler gilt je Person, nicht je Mandant
--   M1d  Zweck `mail-draft` fuer die Routen-Drosselung ist angelegt

begin;

do $$
declare
  ua uuid := 'c3001111-1111-4111-8111-111111111111';
  ua2 uuid := 'c3003333-3333-4333-8333-333333333333';
  org_a uuid;
  inv uuid;
  blockiert boolean;
  i int;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua,  '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c30-a@test.local','',now(),now(),'{}','{}'),
    (ua2, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c30-a2@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  if org_a is null then raise exception 'SETUP: keine Organisation'; end if;
  -- Zweite Person im selben Mandanten (M1c)
  insert into public.memberships (organization_id, user_id) values (org_a, ua2);

  insert into public.invoices (organization_id, buyer_name) values (org_a, 'Final') returning id into inv;
  update public.invoices set status = 'finalized', number = 'T30-' || left(id::text, 8), finalized_at = now()
   where id = inv;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  -- ==========================================================================
  -- M1a — Massen-Insert
  -- ==========================================================================
  blockiert := false;
  begin
    insert into public.document_dispatch_log (organization_id, invoice_id, event, way, format)
    select org_a, inv, 'draft_created', 'eml', 'zugferd' from generate_series(1, 500);
  exception when program_limit_exceeded then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL M1a: 500 Protokollzeilen in einer Anweisung angenommen'; end if;

  -- ==========================================================================
  -- M1b — 30 gehen, der 31. nicht
  -- ==========================================================================
  for i in 1..30 loop
    insert into public.document_dispatch_log (organization_id, invoice_id, event, way, format)
    values (org_a, inv, 'draft_created', 'eml', 'zugferd');
  end loop;

  blockiert := false;
  begin
    insert into public.document_dispatch_log (organization_id, invoice_id, event, way, format)
    values (org_a, inv, 'sent_confirmed', null, null);
  exception when program_limit_exceeded then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL M1b: 31. Eintrag in 5 Minuten angenommen'; end if;

  -- ==========================================================================
  -- M1c — andere Person im selben Mandanten ist nicht ausgesperrt
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ua2)::text, true);
  insert into public.document_dispatch_log (organization_id, invoice_id, event, way, format)
  values (org_a, inv, 'sent_confirmed', null, null);

  reset role;

  -- ==========================================================================
  -- M1d — Zweck fuer die Routen-Drosselung
  -- ==========================================================================
  if not exists (select 1 from private.rate_limit_scopes where scope = 'mail-draft') then
    raise exception 'FAIL M1d: Zweck mail-draft fehlt';
  end if;

  raise notice 'OK — Review Spec 24: M1';
end;
$$;

select '30-review-spec24-m1: alle Pruefungen bestanden' as ergebnis;
rollback;
