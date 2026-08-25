-- ============================================================================
-- 02 — Auth & Mandanten-Bootstrap: Erste Organisation je Signup automatisch
-- ============================================================================
-- Spec 01 hat bootstrap_organization definiert, aber bewusst NICHT an den Signup
-- gehaengt (fundament.sql:329). Das passiert hier: ein Trigger auf auth.users
-- legt fuer jeden neuen User atomar Org + owner-Membership + leeres Profil an
-- (guidelines 012). Kein App-Code im kritischen Pfad.
--
-- auth.uid() ist im GoTrue-Insert-Kontext NICHT gesetzt, daher kann der Trigger
-- bootstrap_organization (auth.uid()-basiert) nicht direkt nutzen. Die Kernlogik
-- liegt darum in einem Helper mit explizitem p_uid; sowohl das RPC als auch der
-- Trigger rufen ihn auf — keine duplizierte Insert-Logik.

-- ----------------------------------------------------------------------------
-- 1 — Kern-Helper (explizites p_uid, keine auth.uid()-Abhaengigkeit)
-- ----------------------------------------------------------------------------
create function private.bootstrap_org_for_user(p_uid uuid, p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  if p_uid is null then
    raise exception 'user id required' using errcode = '42501';
  end if;

  insert into public.organizations (name)
  values (coalesce(nullif(p_name, ''), 'Meine Organisation'))
  returning id into v_org;

  insert into public.memberships (user_id, organization_id, role)
  values (p_uid, v_org, 'owner');

  insert into public.profiles (organization_id) values (v_org);

  return v_org;
end;
$$;

-- Nur intern aufrufbar — nie fuer Clients.
revoke execute on function private.bootstrap_org_for_user(uuid, text)
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2 — Oeffentliches RPC delegiert an den Helper (behaelt auth.uid()-Guard)
-- ----------------------------------------------------------------------------
-- Bleibt fuer die spaetere "zweite Organisation anlegen"-Funktion erhalten.
create or replace function public.bootstrap_organization(p_name text default 'Meine Organisation')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  return private.bootstrap_org_for_user(v_uid, p_name);
end;
$$;

-- Grants aus 01/harden bleiben bei create-or-replace erhalten; zur Sicherheit
-- explizit erneut setzen.
revoke execute on function public.bootstrap_organization(text) from public, anon;
grant  execute on function public.bootstrap_organization(text) to authenticated;

-- ----------------------------------------------------------------------------
-- 3 — Trigger-Funktion: laeuft im GoTrue-Insert-Kontext, nutzt new.id
-- ----------------------------------------------------------------------------
create function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Harter Fehler statt stiller Teilanlage: der Insert laeuft in derselben
  -- Transaktion wie der auth.users-Insert. Schlaegt der Bootstrap fehl, wird
  -- der gesamte Signup zurueckgerollt — nie ein User ohne Organisation.
  perform private.bootstrap_org_for_user(new.id, 'Meine Organisation');
  return new;
end;
$$;

revoke execute on function private.handle_new_user() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 4 — Trigger auf auth.users
-- ----------------------------------------------------------------------------
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();
