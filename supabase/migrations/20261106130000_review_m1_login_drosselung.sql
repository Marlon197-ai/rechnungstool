-- Security-Review 06.11.2026, Befund M1 — Drosselung von Login und Registrierung
--
-- ## Der Befund
--
-- Supabase Auth drosselt `/auth/v1/token` (Passwort-Login) und `/signup` pro
-- **IP-Adresse**. Diese App ruft beides aus einer Server Action auf — die IP,
-- die Supabase sieht, ist also die des Next-Servers, fuer alle Nutzer dieselbe.
-- Folgen: (a) Durchprobieren von Passwoertern gegen ein Konto bremst nur ein
-- Topf, den sich alle teilen; (b) wer diesen Topf leert, sperrt den Login fuer
-- **alle**.
--
-- Die Supabase-eigene Abhilfe (`Sb-Forwarded-For`) verlangt den Secret-Key im
-- Anwendungspfad — ausgeschlossen durch `rules/security.md`. Entscheidung vom
-- 06.11.2026: eigenes Limit jetzt, CAPTCHA mit dem Deployment (Spec 16).
--
-- ## Was diese Migration tut
--
-- Ein Token-Bucket wie `consume_rate_limit` (Review B3a), aber mit einem
-- anderen Schluessel: Vor dem Login gibt es kein `auth.uid()`. Gezaehlt wird
-- je **Zweck und E-Mail-Adresse**, als SHA-256 der normalisierten Adresse
-- (der Server bildet ihn, `src/lib/auth/login-limit.ts`). Jeder Versuch kostet
-- ein Token — auch ein erfolgreicher; die Grenzen liegen so, dass ein
-- Mensch sie nicht erreicht.
--
--   login   10 Versuche je 15 Minuten, kontinuierlich nachgefuellt
--   signup   5 Versuche je Stunde (jeder Versuch kann eine Mail ausloesen)
--
-- ## Bewusste Ausnahme von M2
--
-- `consume_auth_attempt` ist die **einzige** Definer-Funktion in `public`, die
-- `anon` ausfuehren darf — ohne Sitzung gibt es keinen anderen Weg vor den
-- Login. Sie liest und schreibt ausschliesslich die eigenen Zaehler, nimmt nur
-- einen Hash entgegen und gibt nur „erlaubt / Wartezeit“ zurueck.
-- Test 23 fuehrt sie auf seiner Ausnahmeliste.
--
-- In Kauf genommen (Entscheidung 06.11.2026): Wer eine fremde E-Mail-Adresse
-- kennt, kann deren Login fuer hoechstens 15 Minuten ausschoepfen. Das ist der
-- Preis eines Limits pro Konto; ein CAPTCHA (Spec 16) nimmt ihn spaeter weg.

-- ===========================================================================
-- 1 — Grenzen und Zaehler
-- ===========================================================================
create table private.auth_attempt_scopes (
  scope          text primary key check (scope in ('login', 'signup')),
  max_tokens     integer not null check (max_tokens between 1 and 1000),
  window_seconds integer not null check (window_seconds between 60 and 86400)
);

comment on table private.auth_attempt_scopes is
  'Review M1 (06.11.2026): Grenzen fuer Login/Registrierung je E-Mail. Nur ueber consume_auth_attempt.';

insert into private.auth_attempt_scopes (scope, max_tokens, window_seconds) values
  ('login',  10,  900),
  ('signup',  5, 3600);

create table private.auth_attempt_buckets (
  scope      text not null references private.auth_attempt_scopes (scope) on delete cascade,
  key_hash   text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  tokens     double precision not null,
  updated_at timestamptz not null,
  primary key (scope, key_hash)
);

comment on table private.auth_attempt_buckets is
  'Review M1 (06.11.2026): Fuellstand je Zweck und E-Mail-Hash. Zeilen ohne Buchung seit einem Tag werden beim naechsten Aufruf entfernt.';

create index auth_attempt_buckets_updated_at_idx
  on private.auth_attempt_buckets (updated_at);

revoke all on private.auth_attempt_scopes, private.auth_attempt_buckets
  from public, anon, authenticated;

insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis)
values
  ('private','auth_attempt_scopes','scope','keine pii','Name des Zwecks.'),
  ('private','auth_attempt_scopes','max_tokens','keine pii','Grenze je Zweck.'),
  ('private','auth_attempt_scopes','window_seconds','keine pii','Fenster je Zweck.'),
  ('private','auth_attempt_buckets','scope','keine pii','Name des Zwecks.'),
  ('private','auth_attempt_buckets','key_hash','hart loeschen',
   'SHA-256 der E-Mail-Adresse (pseudonym). Nur zur Drosselung; die Zeile verfaellt einen Tag nach dem letzten Versuch.'),
  ('private','auth_attempt_buckets','tokens','keine pii','Fuellstand des Zaehlers.'),
  ('private','auth_attempt_buckets','updated_at','keine pii','Zeitpunkt des letzten Versuchs.');

-- ===========================================================================
-- 2 — Ein Versuch
-- ===========================================================================
create function public.consume_auth_attempt(p_scope text, p_key_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cfg    private.auth_attempt_scopes;
  v_bucket private.auth_attempt_buckets;
  v_rate   double precision;
  v_tokens double precision;
begin
  select * into v_cfg from private.auth_attempt_scopes where scope = p_scope;
  if v_cfg.scope is null then
    raise exception 'consume_auth_attempt: unbekannter Zweck' using errcode = '22023';
  end if;

  if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'consume_auth_attempt: ungueltiger Schluessel' using errcode = '22023';
  end if;

  -- Aufraeumen nebenbei, in kleinen Schritten: Die Funktion ist ohne Sitzung
  -- erreichbar, die Tabelle darf also nicht beliebig wachsen. Ein Tag ist
  -- weit laenger als jedes Fenster — ein geloeschter Topf waere ohnehin voll.
  delete from private.auth_attempt_buckets
   where (scope, key_hash) in (
     select b.scope, b.key_hash
       from private.auth_attempt_buckets b
      where b.updated_at < clock_timestamp() - interval '1 day'
      limit 100);

  insert into private.auth_attempt_buckets (scope, key_hash, tokens, updated_at)
  values (p_scope, p_key_hash, v_cfg.max_tokens, clock_timestamp())
  on conflict (scope, key_hash) do nothing;

  select * into v_bucket
    from private.auth_attempt_buckets
   where scope = p_scope and key_hash = p_key_hash
   for update;

  v_rate   := v_cfg.max_tokens::double precision / v_cfg.window_seconds;
  v_tokens := least(
    v_cfg.max_tokens,
    v_bucket.tokens + greatest(0, extract(epoch from clock_timestamp() - v_bucket.updated_at)) * v_rate);

  if v_tokens < 1 then
    update private.auth_attempt_buckets
       set tokens = v_tokens, updated_at = clock_timestamp()
     where scope = p_scope and key_hash = p_key_hash;
    return jsonb_build_object(
      'allowed', false,
      'retryAfterSeconds', greatest(1, ceil((1 - v_tokens) / v_rate))::integer);
  end if;

  update private.auth_attempt_buckets
     set tokens = v_tokens - 1, updated_at = clock_timestamp()
   where scope = p_scope and key_hash = p_key_hash;

  return jsonb_build_object('allowed', true, 'retryAfterSeconds', 0);
end;
$$;

comment on function public.consume_auth_attempt(text, text) is
  'Review M1: einen Login-/Registrierungsversuch fuer den E-Mail-Hash abbuchen. Ergebnis {allowed, retryAfterSeconds}. Einzige Definer-Funktion fuer anon (Test 23).';

revoke all on function public.consume_auth_attempt(text, text) from public;
grant execute on function public.consume_auth_attempt(text, text) to anon, authenticated;
