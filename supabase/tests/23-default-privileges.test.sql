-- 23 — Default-Privilegien und interne Aufrufer (Security-Review 06.11.2026, M2)
-- (Migration 20261106120000_review_m2_default_privileges)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Jede
-- Pruefung wirft bei Fehlschlag.
--
-- Geprueft wird das **Verhalten**, nicht der Inhalt von `pg_default_acl`: Die
-- Voreinstellungen unterscheiden sich zwischen gehosteter Instanz und lokalem
-- Stack, und genau diese Abweichung soll der Test nicht nachbilden muessen.
-- Er legt deshalb neue Objekte an — so, wie es eine kuenftige Migration tut —
-- und fragt, wer sie benutzen darf. Die Antwort muss ueberall „niemand“ sein.
--
-- Nicht abgedeckt, weil es aus psql nicht geht: der anonyme Aufruf ueber
-- PostgREST (`session_user = authenticator`). `postgres` ist kein Superuser
-- und kann `session authorization` nicht wechseln. Dieser Weg wurde am
-- 06.11.2026 einmal ueber die lokale REST-API nachgewiesen (siehe PR).

begin;

-- ---------------------------------------------------------------------------
-- 1 — Neue Objekte tragen keine Rechte fuer Client-Rollen
-- ---------------------------------------------------------------------------
create function public.zz_m2_probe_fn() returns int language sql as 'select 1';
create function private.zz_m2_probe_fn() returns int language sql as 'select 1';
create table public.zz_m2_probe_tbl (id bigint generated always as identity primary key);

do $$
declare
  r text;
  p text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if has_function_privilege(r, 'public.zz_m2_probe_fn()', 'execute') then
      raise exception 'FAIL: % darf eine neue Funktion in public ausfuehren', r;
    end if;

    foreach p in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
      if has_table_privilege(r, 'public.zz_m2_probe_tbl', p) then
        raise exception 'FAIL: % hat % auf einer neuen Tabelle in public', r, p;
      end if;
    end loop;

    foreach p in array array['USAGE','SELECT','UPDATE'] loop
      if has_sequence_privilege(r, pg_get_serial_sequence('public.zz_m2_probe_tbl', 'id'), p) then
        raise exception 'FAIL: % hat % auf einer neuen Sequenz in public', r, p;
      end if;
    end loop;
  end loop;

  -- Das eingebaute „EXECUTE fuer PUBLIC“ ist global entzogen — auch in
  -- `private`. Eine Hilfsfunktion fuer Policies braucht ihr eigenes `grant`.
  foreach r in array array['anon', 'authenticated'] loop
    if has_function_privilege(r, 'private.zz_m2_probe_fn()', 'execute') then
      raise exception 'FAIL: % darf eine neue Funktion in private ausfuehren', r;
    end if;
  end loop;

  raise notice '23.1: neue Objekte ohne Client-Rechte — gruen';
end;
$$;

-- ---------------------------------------------------------------------------
-- 2 — Keine Definer-Funktion in public ist fuer anon ausfuehrbar
-- ---------------------------------------------------------------------------
-- Ausnahmeliste, jede Zeile mit Begruendung. Wer hier etwas eintraegt, muss
-- erklaeren, warum es ohne Sitzung gehen muss.
--
--   consume_auth_attempt  Drosselung vor dem Login (Review M1, Migration
--                         20261106130000) — vor dem Login gibt es keine
--                         Sitzung. Liest/schreibt nur die eigenen Zaehler.
do $$
declare
  offen text;
  erlaubt constant text[] := array[
    'consume_auth_attempt(text,text)'
  ];
begin
  select string_agg(p.oid::regprocedure::text, ', ')
    into offen
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosecdef
     and has_function_privilege('anon', p.oid, 'execute')
     and not (p.oid::regprocedure::text = any (erlaubt));

  if offen is not null then
    raise exception 'FAIL: anon darf Definer-Funktionen ausfuehren: %', offen;
  end if;

  raise notice '23.2: keine Definer-Funktion fuer anon — gruen';
end;
$$;

-- ---------------------------------------------------------------------------
-- 3 — Wer gilt als interner Aufrufer?
-- ---------------------------------------------------------------------------
do $$
begin
  -- Direkte Verbindung ohne Token (Tests, Runbooks): intern.
  perform set_config('request.jwt.claims', '', true);
  if not private.is_internal_caller() then
    raise exception 'FAIL: direkte Verbindung ohne Token gilt nicht als intern';
  end if;

  -- Angemeldeter Nutzer: nie intern, auch nicht ueber eine direkte Verbindung.
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text,
    true
  );
  if private.is_internal_caller() then
    raise exception 'FAIL: angemeldeter Nutzer gilt als intern';
  end if;

  -- Service Role: intern.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  if not private.is_internal_caller() then
    raise exception 'FAIL: Service Role gilt nicht als intern';
  end if;

  perform set_config('request.jwt.claims', '', true);
  raise notice '23.3: interne Aufrufer — gruen';
end;
$$;

-- ---------------------------------------------------------------------------
-- 4 — Die beiden Funktionen ohne Gate-Secret nutzen die Pruefung
-- ---------------------------------------------------------------------------
do $$
declare
  f text;
  body text;
begin
  foreach f in array array[
    'public.upsert_purchase_order(uuid,text,text,jsonb,jsonb)',
    'public.list_datev_orphan_uploads(uuid)'
  ] loop
    body := pg_get_functiondef(f::regprocedure);
    if body like '%auth.uid() is not null%' then
      raise exception 'FAIL: % prueft wieder nur auf auth.uid() is not null', f;
    end if;
    if body not like '%private.is_internal_caller()%' then
      raise exception 'FAIL: % nutzt private.is_internal_caller() nicht', f;
    end if;
  end loop;

  raise notice '23.4: Funktionen ohne Gate nutzen die Pruefung — gruen';
end;
$$;

rollback;
