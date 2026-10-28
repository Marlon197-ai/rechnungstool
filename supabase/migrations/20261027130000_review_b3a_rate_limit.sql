-- Review 02.10.2026, Befund B3 (a): Rate-Limits im Prozessspeicher
--
-- `src/lib/rate-limit.ts` hielt die Zaehler in einer `Map` je Prozess. Auf
-- mehreren Serverless-Instanzen galt jedes Limit pro Instanz, nach einem
-- Neustart war es zurueckgesetzt. Entscheidung des Nutzers (27.10.2026): der
-- Zaehler wandert nach Postgres — kein weiterer Auftragsverarbeiter
-- (guidelines 003), dieselbe Datenbank, die jede dieser Anfragen ohnehin
-- trifft.
--
-- Token-Bucket wie bisher: kontinuierliches Nachfuellen, Fenster in Sekunden.
--
-- **Die Grenzen stehen hier, nicht beim Aufrufer.** `consume_rate_limit`
-- ist fuer `authenticated` ueber PostgREST erreichbar. Kaeme die Grenze als
-- Parameter, koennte ein Nutzer seinen Topf mit `p_limit = 1000` jederzeit
-- wieder auffuellen. So nennt der Aufrufer nur den Zweck; der Schluessel ist
-- `auth.uid()`, nicht ein frei gewaehlter String. Ein direkter Aufruf kann
-- damit hoechstens den eigenen Topf leeren.

create table private.rate_limit_scopes (
  scope          text primary key check (scope ~ '^[a-z][a-z0-9-]{0,40}$'),
  max_tokens     integer not null check (max_tokens between 1 and 10000),
  window_seconds integer not null check (window_seconds between 1 and 86400)
);
comment on table private.rate_limit_scopes is
  'Review B3a: Grenzen je Zweck (Token-Bucket). Begruendung der Zahlen: src/lib/rate-limit.ts.';

insert into private.rate_limit_scopes (scope, max_tokens, window_seconds) values
  ('upload',            20, 300),
  ('incoming-upload',   20, 300),
  ('advance',           60, 300),
  ('incoming-advance',  60, 300),
  ('incoming-validate', 30, 300),
  ('preflight',         30, 300),
  ('finalize',          10, 300),
  ('preview',           60, 300),
  ('export',            20, 300),
  ('po-import',         10, 300),
  ('datev-export',       5, 300);

create table private.rate_limit_buckets (
  user_id    uuid not null references auth.users (id) on delete cascade,
  scope      text not null references private.rate_limit_scopes (scope) on delete cascade,
  tokens     double precision not null,
  updated_at timestamptz not null,
  primary key (user_id, scope)
);
comment on table private.rate_limit_buckets is
  'Review B3a: Fuellstand je Nutzer und Zweck. Nur ueber consume_rate_limit.';

revoke all on private.rate_limit_scopes, private.rate_limit_buckets from public, anon, authenticated;

insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis)
values
  ('private','rate_limit_scopes','scope','keine pii','Name des Zwecks.'),
  ('private','rate_limit_scopes','max_tokens','keine pii','Grenze je Zweck.'),
  ('private','rate_limit_scopes','window_seconds','keine pii','Fenster je Zweck.'),
  ('private','rate_limit_buckets','user_id','hart loeschen','Nutzerkennung des Zaehlers; ohne Aufbewahrungsgrund, faellt per Kaskade mit dem Konto weg.'),
  ('private','rate_limit_buckets','scope','keine pii','Name des Zwecks.'),
  ('private','rate_limit_buckets','tokens','keine pii','Fuellstand des Zaehlers.'),
  ('private','rate_limit_buckets','updated_at','keine pii','Zeitpunkt der letzten Buchung.');

create function public.consume_rate_limit(p_scope text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_cfg    private.rate_limit_scopes;
  v_bucket private.rate_limit_buckets;
  v_rate   double precision;
  v_tokens double precision;
begin
  if v_uid is null then
    raise exception 'consume_rate_limit: keine Sitzung' using errcode = '42501';
  end if;

  select * into v_cfg from private.rate_limit_scopes where scope = p_scope;
  if v_cfg.scope is null then
    raise exception 'consume_rate_limit: unbekannter Zweck' using errcode = '22023';
  end if;

  insert into private.rate_limit_buckets (user_id, scope, tokens, updated_at)
  values (v_uid, p_scope, v_cfg.max_tokens, clock_timestamp())
  on conflict (user_id, scope) do nothing;

  -- Die Zeilensperre macht gleichzeitige Anfragen derselben Person seriell —
  -- sonst zoegen zwei Instanzen dasselbe Token.
  select * into v_bucket
    from private.rate_limit_buckets
   where user_id = v_uid and scope = p_scope
   for update;

  v_rate   := v_cfg.max_tokens::double precision / v_cfg.window_seconds;
  v_tokens := least(
    v_cfg.max_tokens,
    v_bucket.tokens + greatest(0, extract(epoch from clock_timestamp() - v_bucket.updated_at)) * v_rate);

  if v_tokens < 1 then
    -- Zeitstempel trotzdem fortschreiben, damit das Nachfuellen nicht bei
    -- jedem abgelehnten Versuch von vorn beginnt.
    update private.rate_limit_buckets
       set tokens = v_tokens, updated_at = clock_timestamp()
     where user_id = v_uid and scope = p_scope;
    return jsonb_build_object(
      'allowed', false,
      'retryAfterSeconds', greatest(1, ceil((1 - v_tokens) / v_rate))::integer);
  end if;

  update private.rate_limit_buckets
     set tokens = v_tokens - 1, updated_at = clock_timestamp()
   where user_id = v_uid and scope = p_scope;
  return jsonb_build_object('allowed', true, 'retryAfterSeconds', 0);
end;
$$;
comment on function public.consume_rate_limit(text) is
  'Review B3a: ein Token fuer den Zweck p_scope abbuchen (Schluessel auth.uid()). Ergebnis {allowed, retryAfterSeconds}. Grenzen in private.rate_limit_scopes.';

revoke execute on function public.consume_rate_limit(text) from public, anon;
grant  execute on function public.consume_rate_limit(text) to authenticated;
