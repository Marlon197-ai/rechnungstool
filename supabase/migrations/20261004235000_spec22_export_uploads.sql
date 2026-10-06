-- Spec 22 — Review 04.10.2026, Befund K3 (references/review-spec22-2026-10-04.md)
--
-- Verwaiste ZIPs im Export-Ordner. Die Insert-Policy erlaubte jedem Mitglied,
-- beliebig viele Dateien unter {org}/datev-exports/{uuid}.zip abzulegen,
-- solange zu der UUID kein Lauf existierte; ein gescheiterter Lauf liess sein
-- Paket liegen, und niemand konnte es loeschen.
--
-- Umsetzung an der Ursache, nicht nur beim Aufraeumen:
--   1  Ablegen nur mit **Reservierung**. Die setzt allein der Serverpfad
--      (Gate-Secret `incoming_checks`) fuer genau eine Lauf-ID; die
--      Storage-Policy verlangt sie (dieselbe Person, hoechstens 15 Minuten
--      alt). Direkt ueber die Storage-API legt ein Mitglied nichts mehr ab.
--   2  Scheitert der Lauf, gibt der Server die Reservierung auf. Ein
--      aufgegebenes Paket ist sofort loeschbar, ein festgeschriebenes nie.
--   3  Was dennoch liegen bleibt (Absturz zwischen Ablage und Lauf, Altbestand
--      vor dieser Migration), ist nach einer Stunde loeschbar. Der Serverpfad
--      raeumt es beim naechsten Lauf weg; der Admin-Pfad kann dieselbe
--      Liste mit `service_role` abarbeiten.
--   4  Hoechstens 20 verwaiste Pakete je Mandant; darueber verweigert die
--      Reservierung (zweite Sicherung, falls das Aufraeumen ausfaellt).
--
-- Wettlauf Loeschen ↔ Festschreiben: Ein Lauf braucht eine frische (< 30 min),
-- nicht aufgegebene Reservierung — geprueft von einem Trigger auf
-- `datev_exports`, der die Reservierung sperrt. Das Aufgeben sperrt dieselbe
-- Zeile. Loeschbar ist ein Paket nur, wenn es aufgegeben (dann kann kein Lauf
-- mehr kommen) oder aelter als eine Stunde ist (dann ist seine Reservierung
-- laengst zu alt fuer einen Lauf).

create table public.datev_export_uploads (
  export_id       uuid primary key,
  organization_id uuid not null references public.organizations (id) on delete restrict,
  reserved_by     uuid not null,
  reserved_at     timestamptz not null default now(),
  abandoned_at    timestamptz
);

create index datev_export_uploads_org_idx on public.datev_export_uploads (organization_id, reserved_at);

comment on table public.datev_export_uploads is
  'Spec 22 (Review K3): Reservierung einer Lauf-ID fuer das Ablegen des DATEV-Pakets. Gesetzt und aufgegeben nur ueber Gate-RPCs.';

-- Nur das Aufgeben ist eine Aenderung, und nur einmal.
create or replace function private.guard_datev_export_upload()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE'
     or new.export_id <> old.export_id
     or new.organization_id <> old.organization_id
     or new.reserved_by <> old.reserved_by
     or new.reserved_at <> old.reserved_at
     or old.abandoned_at is not null
     or new.abandoned_at is null then
    raise exception 'Eine DATEV-Paket-Reservierung laesst sich nur einmal aufgeben' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger datev_export_uploads_guard
  before update or delete on public.datev_export_uploads
  for each row execute function private.guard_datev_export_upload();

-- ============================================================================
-- Verwaiste Pakete
-- ============================================================================
-- Ein Paket ist verwaist und loeschbar, wenn es zu keinem Lauf gehoert und
-- entweder aufgegeben oder aelter als eine Stunde ist. Vergleiche ueber Text,
-- damit ein unerwarteter Name nie an einem Cast scheitert.
create or replace function private.is_orphan_datev_export(p_name text, p_created_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select split_part(p_name, '/', 2) = 'datev-exports'
     and split_part(p_name, '/', 4) = ''
     and split_part(p_name, '/', 3) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.zip$'
     and not exists (
           select 1 from public.datev_exports e
            where e.id::text || '.zip' = split_part(p_name, '/', 3))
     and (
           p_created_at < now() - interval '1 hour'
           or exists (
                select 1 from public.datev_export_uploads u
                 where u.export_id::text || '.zip' = split_part(p_name, '/', 3)
                   and u.organization_id::text = split_part(p_name, '/', 1)
                   and u.abandoned_at is not null));
$$;

create or replace function private.is_deletable_datev_export(p_name text, p_created_at timestamptz)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  begin
    v_org := split_part(p_name, '/', 1)::uuid;
  exception when invalid_text_representation then
    return false;
  end;
  return private.is_member(v_org)
     and not private.account_locked()
     and private.is_orphan_datev_export(p_name, p_created_at);
end;
$$;

revoke execute on function private.is_orphan_datev_export(text, timestamptz) from public;
revoke execute on function private.is_deletable_datev_export(text, timestamptz) from public;
grant  execute on function private.is_deletable_datev_export(text, timestamptz) to authenticated, service_role;
grant  execute on function private.is_orphan_datev_export(text, timestamptz) to service_role;

drop policy if exists datev_exports_orphan_delete on storage.objects;
create policy datev_exports_orphan_delete
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'invoices'
    and private.is_deletable_datev_export(name, created_at)
  );

-- Liste fuer das Aufraeumen: Serverpfad (eigener Mandant) und Admin-Pfad
-- (`service_role`, ohne Nutzer). Nur Pfade, keine Inhalte.
create or replace function public.list_datev_orphan_uploads(p_organization_id uuid)
returns setof text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null
     and (not private.is_member(p_organization_id) or private.account_locked()) then
    raise exception 'list_datev_orphan_uploads: kein Zugriff auf diesen Mandanten' using errcode = '42501';
  end if;

  return query
    select o.name
      from storage.objects o
     where o.bucket_id = 'invoices'
       and o.name like p_organization_id::text || '/datev-exports/%'
       and private.is_orphan_datev_export(o.name, o.created_at)
     order by o.created_at
     limit 50;
end;
$$;

revoke execute on function public.list_datev_orphan_uploads(uuid) from public, anon;
grant  execute on function public.list_datev_orphan_uploads(uuid) to authenticated, service_role;

-- ============================================================================
-- Reservieren und Aufgeben (Serverpfad, Gate)
-- ============================================================================
create or replace function public.reserve_datev_export_upload(
  p_export_id       uuid,
  p_organization_id uuid,
  p_gate_token      text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_open integer;
begin
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  -- Abgelegt wird mit der Nutzersession; ohne Nutzer gaebe es niemanden, fuer
  -- den die Storage-Policy die Reservierung pruefen koennte.
  if auth.uid() is null or p_export_id is null or p_organization_id is null
     or not private.is_member(p_organization_id) or private.account_locked() then
    raise exception 'reserve_datev_export_upload: kein Zugriff auf diesen Mandanten' using errcode = '42501';
  end if;

  if exists (select 1 from public.datev_exports e where e.id = p_export_id) then
    raise exception 'reserve_datev_export_upload: Lauf-ID bereits vergeben' using errcode = '23505';
  end if;

  select count(*) into v_open
    from storage.objects o
   where o.bucket_id = 'invoices'
     and o.name like p_organization_id::text || '/datev-exports/%'
     and not exists (select 1 from public.datev_exports e
                      where e.id::text || '.zip' = split_part(o.name, '/', 3));
  if v_open >= 20 then
    raise exception 'reserve_datev_export_upload: zu viele verwaiste DATEV-Pakete' using errcode = '54000';
  end if;

  insert into public.datev_export_uploads (export_id, organization_id, reserved_by)
  values (p_export_id, p_organization_id, auth.uid());
end;
$$;

create or replace function public.abandon_datev_export_upload(
  p_export_id       uuid,
  p_organization_id uuid,
  p_gate_token      text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_upload public.datev_export_uploads;
begin
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  if auth.uid() is not null
     and (not private.is_member(p_organization_id) or private.account_locked()) then
    raise exception 'abandon_datev_export_upload: kein Zugriff auf diesen Mandanten' using errcode = '42501';
  end if;

  -- Dieselbe Zeile sperrt der Lauf beim Festschreiben (Trigger unten): Entweder
  -- ist der Lauf schon da — dann gibt es nichts aufzugeben —, oder er kommt
  -- nach dem Aufgeben nicht mehr durch.
  select * into v_upload
    from public.datev_export_uploads u
   where u.export_id = p_export_id and u.organization_id = p_organization_id
     for update;
  if v_upload.export_id is null
     or v_upload.abandoned_at is not null
     or exists (select 1 from public.datev_exports e where e.id = p_export_id) then
    return false;
  end if;

  update public.datev_export_uploads set abandoned_at = now() where export_id = p_export_id;
  return true;
end;
$$;

revoke execute on function public.reserve_datev_export_upload(uuid, uuid, text) from public, anon;
revoke execute on function public.abandon_datev_export_upload(uuid, uuid, text) from public, anon;
grant  execute on function public.reserve_datev_export_upload(uuid, uuid, text) to authenticated, service_role;
grant  execute on function public.abandon_datev_export_upload(uuid, uuid, text) to authenticated, service_role;

-- ============================================================================
-- Ablegen nur mit Reservierung
-- ============================================================================
create or replace function private.is_datev_export_path(
  p_org     text,
  p_segment text,
  p_file    text
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org    uuid;
  v_export uuid;
begin
  if p_org is null or p_segment is distinct from 'datev-exports'
     or p_file !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.zip$' then
    return false;
  end if;

  begin
    v_org := p_org::uuid;
    v_export := left(p_file, 36)::uuid;
  exception when invalid_text_representation then
    return false;
  end;

  if not private.is_member(v_org) or private.account_locked() then
    return false;
  end if;

  return not exists (select 1 from public.datev_exports e where e.id = v_export)
     and exists (
           select 1 from public.datev_export_uploads u
            where u.export_id = v_export
              and u.organization_id = v_org
              and u.reserved_by = auth.uid()
              and u.abandoned_at is null
              and u.reserved_at > now() - interval '15 minutes');
end;
$$;

-- ============================================================================
-- Festschreiben nur mit frischer, nicht aufgegebener Reservierung
-- ============================================================================
create or replace function private.guard_datev_export_reservation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_upload public.datev_export_uploads;
begin
  select * into v_upload
    from public.datev_export_uploads u
   where u.export_id = new.id
     for update;

  if v_upload.export_id is null
     or v_upload.organization_id <> new.organization_id
     or v_upload.abandoned_at is not null
     or v_upload.reserved_at <= now() - interval '30 minutes' then
    raise exception 'DATEV-Lauf % ohne gueltige Paket-Reservierung', new.id using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger datev_exports_reservation_guard
  before insert on public.datev_exports
  for each row execute function private.guard_datev_export_reservation();

-- ============================================================================
-- RLS und Grants
-- ============================================================================
alter table public.datev_export_uploads enable row level security;

create policy datev_export_uploads_select on public.datev_export_uploads
  for select using (private.is_member(organization_id));

grant select on public.datev_export_uploads to authenticated;
revoke all on public.datev_export_uploads from anon;
revoke insert, update, delete, references, trigger, truncate on public.datev_export_uploads from authenticated;
grant select, insert, update, delete, truncate on public.datev_export_uploads to service_role;

-- PII-Inventar
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','datev_export_uploads','export_id','keine pii','Technischer Schluessel (Lauf-ID).'),
('public','datev_export_uploads','organization_id','keine pii','Technischer Schluessel.'),
('public','datev_export_uploads','reserved_by','aufbewahren','Nutzerkennung der ausloesenden Person; pseudonym. Nachvollziehbarkeit von Exportversuchen.'),
('public','datev_export_uploads','reserved_at','keine pii','Zeitpunkt der Reservierung.'),
('public','datev_export_uploads','abandoned_at','keine pii','Zeitpunkt, zu dem der Lauf aufgegeben wurde.');
