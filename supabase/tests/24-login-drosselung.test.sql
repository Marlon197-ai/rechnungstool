-- 24 — Drosselung von Login und Registrierung (Security-Review 06.11.2026, M1)
-- (Migration 20261106130000_review_m1_login_drosselung)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--   1  als anon aufrufbar; unbekannter Zweck und kaputter Schluessel abgewiesen
--   2  die Grenze kommt aus der Datenbank: 10 Logins, der elfte nicht
--   3  je E-Mail und je Zweck ein eigener Topf
--   4  nach Ablauf des Fensters ist der Topf wieder voll
--   5  alte Zeilen werden beim naechsten Aufruf entfernt
--   6  Tabellen fuer Clients weder les- noch schreibbar

begin;

do $$
declare
  ka constant text := repeat('a', 64);
  kb constant text := repeat('b', 64);
  res jsonb;
  blockiert boolean;
  i int;
  cnt int;
begin
  -- ==========================================================================
  -- 1 — Aufruf ohne Sitzung, Eingaben
  -- ==========================================================================
  set local role anon;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);

  res := public.consume_auth_attempt('login', ka);
  if (res ->> 'allowed')::boolean is not true then
    raise exception 'FAIL 1a: erster Versuch als anon abgewiesen: %', res;
  end if;

  blockiert := false;
  begin perform public.consume_auth_attempt('beliebig', ka);
  exception when invalid_parameter_value then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1b: unbekannter Zweck angenommen'; end if;

  foreach res in array array['"kurz"'::jsonb, to_jsonb(upper(ka)), to_jsonb('x' || left(ka, 63))] loop
    blockiert := false;
    begin perform public.consume_auth_attempt('login', res #>> '{}');
    exception when invalid_parameter_value then blockiert := true; end;
    if not blockiert then raise exception 'FAIL 1c: Schluessel % angenommen', res; end if;
  end loop;

  -- ==========================================================================
  -- 2 — 10 Logins je 15 Minuten
  -- ==========================================================================
  -- Einer ist in 1a schon gebucht.
  for i in 2..10 loop
    res := public.consume_auth_attempt('login', ka);
    if (res ->> 'allowed')::boolean is not true then
      raise exception 'FAIL 2a: Versuch % abgewiesen', i;
    end if;
  end loop;

  res := public.consume_auth_attempt('login', ka);
  if (res ->> 'allowed')::boolean is not false then
    raise exception 'FAIL 2b: elfter Versuch durchgelassen';
  end if;
  if (res ->> 'retryAfterSeconds')::int not between 1 and 900 then
    raise exception 'FAIL 2c: Wartezeit unplausibel: %', res;
  end if;

  -- ==========================================================================
  -- 3 — Eigene Toepfe
  -- ==========================================================================
  if (public.consume_auth_attempt('login', kb) ->> 'allowed')::boolean is not true then
    raise exception 'FAIL 3a: andere E-Mail mitgesperrt';
  end if;
  if (public.consume_auth_attempt('signup', ka) ->> 'allowed')::boolean is not true then
    raise exception 'FAIL 3b: Registrierung vom Login-Topf mitgesperrt';
  end if;

  reset role;

  -- ==========================================================================
  -- 4 — Nachfuellen
  -- ==========================================================================
  update private.auth_attempt_buckets
     set updated_at = updated_at - interval '15 minutes'
   where scope = 'login' and key_hash = ka;

  set local role anon;
  if (public.consume_auth_attempt('login', ka) ->> 'allowed')::boolean is not true then
    raise exception 'FAIL 4: nach dem Fenster weiter gesperrt';
  end if;
  reset role;

  -- ==========================================================================
  -- 5 — Aufraeumen
  -- ==========================================================================
  update private.auth_attempt_buckets
     set updated_at = clock_timestamp() - interval '2 days'
   where key_hash = kb;

  set local role anon;
  perform public.consume_auth_attempt('signup', ka);
  reset role;

  select count(*) into cnt from private.auth_attempt_buckets where key_hash = kb;
  if cnt <> 0 then raise exception 'FAIL 5: alte Zeile nicht entfernt'; end if;

  -- ==========================================================================
  -- 6 — Kein Direktzugriff
  -- ==========================================================================
  foreach res in array array['"anon"'::jsonb, '"authenticated"'::jsonb] loop
    if has_table_privilege(res #>> '{}', 'private.auth_attempt_buckets', 'SELECT')
       or has_table_privilege(res #>> '{}', 'private.auth_attempt_buckets', 'UPDATE')
       or has_table_privilege(res #>> '{}', 'private.auth_attempt_buckets', 'DELETE')
       or has_table_privilege(res #>> '{}', 'private.auth_attempt_scopes', 'UPDATE') then
      raise exception 'FAIL 6: % hat Direktzugriff auf die Zaehler', res;
    end if;
  end loop;

  raise notice '24: Login-Drosselung gruen';
end;
$$;

rollback;
