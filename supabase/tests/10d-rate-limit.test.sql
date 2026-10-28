-- 10d — Rate-Limit in Postgres (Review 02.10.2026, Befund B3a)
-- (Migration 20261027130000_review_b3a_rate_limit)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  ohne Sitzung kein Token; unbekannter Zweck wird abgewiesen
--   2  die Grenze kommt aus der Datenbank: 5 Exportlaeufe, der sechste nicht
--   3  je Nutzer und je Zweck ein eigener Topf
--   4  nach Ablauf des Fensters ist der Topf wieder voll
--   5  Tabellen und Grenzen fuer Nutzer weder les- noch schreibbar

begin;

do $$
declare
  ua uuid := 'c10d1111-1111-4111-8111-111111111111';
  ub uuid := 'c10d2222-2222-4222-8222-222222222222';
  res jsonb;
  blockiert boolean;
  cnt int;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c10d-a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c10d-b@test.local','',now(),now(),'{}','{}');

  -- ==========================================================================
  -- 1 — Sitzung und Zweck
  -- ==========================================================================
  set local role authenticated;
  perform set_config('request.jwt.claims', '{}', true);
  blockiert := false;
  begin perform public.consume_rate_limit('upload');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1a: Token ohne Sitzung'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  blockiert := false;
  begin perform public.consume_rate_limit('beliebig');
  exception when invalid_parameter_value then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1b: unbekannter Zweck angenommen'; end if;

  reset role;
  set local role anon;
  blockiert := false;
  begin perform public.consume_rate_limit('upload');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1c: anon darf zaehlen'; end if;
  reset role;

  -- ==========================================================================
  -- 2 — Grenze aus der Datenbank
  -- ==========================================================================
  set local role authenticated;
  for i in 1..5 loop
    res := public.consume_rate_limit('datev-export');
    if (res ->> 'allowed')::boolean is not true then
      raise exception 'FAIL 2a: Lauf % abgewiesen: %', i, res;
    end if;
  end loop;
  res := public.consume_rate_limit('datev-export');
  if (res ->> 'allowed')::boolean or (res ->> 'retryAfterSeconds')::int < 1 then
    raise exception 'FAIL 2b: sechster Lauf: %', res;
  end if;

  -- ==========================================================================
  -- 3 — eigene Toepfe
  -- ==========================================================================
  res := public.consume_rate_limit('export');
  if (res ->> 'allowed')::boolean is not true then raise exception 'FAIL 3a: anderer Zweck mitgezaehlt'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  res := public.consume_rate_limit('datev-export');
  if (res ->> 'allowed')::boolean is not true then raise exception 'FAIL 3b: andere Person mitgezaehlt'; end if;

  -- ==========================================================================
  -- 5 — kein direkter Zugriff
  -- ==========================================================================
  blockiert := false;
  begin select count(*) into cnt from private.rate_limit_buckets;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5a: Toepfe lesbar'; end if;

  blockiert := false;
  begin update private.rate_limit_scopes set max_tokens = 10000;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5b: Grenzen aenderbar'; end if;

  -- ==========================================================================
  -- 4 — Nachfuellen
  -- ==========================================================================
  reset role;
  update private.rate_limit_buckets set updated_at = updated_at - interval '300 seconds'
   where user_id = ua and scope = 'datev-export';
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  res := public.consume_rate_limit('datev-export');
  if (res ->> 'allowed')::boolean is not true then raise exception 'FAIL 4: nach dem Fenster nicht nachgefuellt'; end if;

  reset role;
  raise notice 'OK — 10d: Rate-Limit in Postgres';
end $$;

rollback;
