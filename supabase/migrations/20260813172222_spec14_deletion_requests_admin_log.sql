-- ============================================================================
-- 14 — DSGVO Soft-Delete: Antrag, Karenz, Storage-Arbeitsliste, Admin-Protokoll
-- ============================================================================
-- guidelines 015/020. Diese Migration legt nur die Traeger an; die Ausfuehrung
-- (private.execute_due_deletions) kommt in der Folgemigration.
--
-- Leitgedanke: Die Karenzfrist gehoert der Datenbank, nicht dem Client. Ein
-- Antrag ist ueber PostgREST einfuegbar (RLS: nur die eigene Zeile), aber jedes
-- Feld, das ueber den Zeitpunkt der Ausfuehrung entscheidet, setzt ein Trigger.
-- Sonst koennte eine uebernommene Sitzung scheduled_for = now() schreiben und
-- die 30 Tage waeren Dekoration.

-- ----------------------------------------------------------------------------
-- 1 — Karenzfrist als eine Zahl an einer Stelle
-- ----------------------------------------------------------------------------
create function private.deletion_grace()
returns interval
language sql
immutable
set search_path = ''
as $$ select interval '30 days' $$;

comment on function private.deletion_grace() is
  'Karenzfrist zwischen Loeschantrag und Vollzug (guidelines 020). Einzige Quelle fuer die 30 Tage.';

revoke execute on function private.deletion_grace() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2 — Der Antrag
-- ----------------------------------------------------------------------------
create type public.deletion_request_status as enum ('pending', 'cancelled', 'executed');

create table public.deletion_requests (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete restrict,
  requested_at  timestamptz not null,
  scheduled_for timestamptz not null,
  status        public.deletion_request_status not null default 'pending',
  executed_at   timestamptz,
  cancelled_at  timestamptz
);

comment on table public.deletion_requests is
  'Spec 14: Loeschantraege nach Art. 17 DSGVO. Der Antrag sperrt das Konto sofort (proxy.ts) und wird nach der Karenzfrist zeitgesteuert ausgefuehrt.';

-- Ein zweiter Antrag erzeugt keine zweite offene Zeile (AK "idempotent").
create unique index deletion_requests_open_uq
  on public.deletion_requests (user_id) where status = 'pending';

-- Der Arbeitsindex des Laufs: faellige Antraege, nichts sonst.
create index deletion_requests_due_idx
  on public.deletion_requests (scheduled_for) where status = 'pending';

-- ----------------------------------------------------------------------------
-- 3 — Integritaet des Antrags (Trigger statt Vertrauen)
-- ----------------------------------------------------------------------------
-- Die Unterscheidung "Nutzersession vs. Backend" laeuft ueber auth.uid() und
-- nicht ueber Rollennamen: In einer SECURITY-DEFINER-Funktion ist current_user
-- immer der Eigentuemer, die Pruefung ginge ins Leere. Ein Aufruf ohne JWT
-- erreicht diese Tabelle ueber PostgREST ohnehin nicht — anon hat keine Grants,
-- und beide Policies verlangen user_id = auth.uid().
create function private.enforce_deletion_request_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- Alles, was den Vollzug terminiert, kommt aus der Datenbank.
    new.requested_at  := now();
    new.scheduled_for := now() + private.deletion_grace();
    new.status        := 'pending';
    new.executed_at   := null;
    new.cancelled_at  := null;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    -- Widerruf — der einzige Uebergang, der einer Nutzersession offensteht.
    if old.status = 'pending' and new.status = 'cancelled' then
      if (to_jsonb(new) - 'status' - 'cancelled_at')
         is distinct from
         (to_jsonb(old) - 'status' - 'cancelled_at') then
        raise exception 'DSGVO: beim Widerruf darf nur der Status wechseln'
          using errcode = '42501';
      end if;
      new.cancelled_at := now();
      return new;
    end if;

    -- Vollzug — nur aus dem Backend (Cron/Runbook), nie aus einer Sitzung.
    if old.status = 'pending' and new.status = 'executed' then
      if (select auth.uid()) is not null then
        raise exception 'DSGVO: der Vollzug wird nicht aus einer Nutzersitzung gesetzt'
          using errcode = '42501';
      end if;
      if (to_jsonb(new) - 'status' - 'executed_at')
         is distinct from
         (to_jsonb(old) - 'status' - 'executed_at') then
        raise exception 'DSGVO: beim Vollzug darf nur der Status wechseln'
          using errcode = '42501';
      end if;
      new.executed_at := now();
      return new;
    end if;

    raise exception 'DSGVO: unzulaessiger Statuswechsel % -> %', old.status, new.status
      using errcode = '42501';
  end if;

  -- DELETE: Der Antrag ist der Nachweis, dass und wann geloescht wurde. Aus
  -- einer Sitzung heraus ist er unloeschbar; dem Backend bleibt der Weg offen,
  -- damit Testbestand entfernbar bleibt.
  if (select auth.uid()) is not null then
    raise exception 'DSGVO: Loeschantraege sind Nachweis und werden nicht geloescht'
      using errcode = '42501';
  end if;
  return old;
end;
$$;

revoke execute on function private.enforce_deletion_request_integrity()
  from public, anon, authenticated;

create trigger trg_deletion_requests_integrity
  before insert or update or delete on public.deletion_requests
  for each row execute function private.enforce_deletion_request_integrity();

-- ----------------------------------------------------------------------------
-- 4 — RLS und Grants: eigene Zeile, und davon genau eine Spalte
-- ----------------------------------------------------------------------------
alter table public.deletion_requests enable row level security;

create policy deletion_request_select on public.deletion_requests
  for select using (user_id = (select auth.uid()));

create policy deletion_request_insert on public.deletion_requests
  for insert with check (user_id = (select auth.uid()));

create policy deletion_request_update on public.deletion_requests
  for update using (user_id = (select auth.uid()) and status = 'pending')
             with check (user_id = (select auth.uid()));

-- Kein delete-Policy: siehe Trigger.
revoke all on public.deletion_requests from anon, authenticated;
-- Spaltenrechte greifen nur, wenn das Tabellenrecht weg ist (Muster aus 01er
-- Haertung). Der Client darf genau zwei Dinge: seinen Antrag stellen und ihn
-- widerrufen.
grant select                 on public.deletion_requests to authenticated;
grant insert (user_id)       on public.deletion_requests to authenticated;
grant update (status)        on public.deletion_requests to authenticated;

-- ----------------------------------------------------------------------------
-- 5 — Storage-Naht: die Arbeitsliste fuer den Runbook-Schritt
-- ----------------------------------------------------------------------------
-- Der App-Code traegt keinen Service-Role-Key (rules/security.md), und der
-- Bucket kennt seit Spec 07 bewusst kein delete. Die physische Loeschung ist
-- deshalb ein protokollierter Runbook-Schritt — diese Tabelle ist seine
-- verbindliche Arbeitsliste, kein vergessener Rest.
create table public.pending_storage_deletions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete restrict,
  bucket_id       text not null,
  object_path     text not null,
  reason          text not null check (reason in ('draft_artifact', 'import_source')),
  queued_at       timestamptz not null default now(),
  deleted_at      timestamptz,
  deleted_by      text
);

comment on table public.pending_storage_deletions is
  'Spec 14: Objektpfade, die der Loeschlauf zum Entfernen vorgemerkt hat. Abgearbeitet wird ueber references/runbooks/dsgvo-loeschung.md.';

-- Zweimal derselbe Pfad waere kein Fehler, aber Rauschen in der Arbeitsliste;
-- die Eindeutigkeit macht den Lauf zugleich wiederholbar.
create unique index pending_storage_deletions_path_uq
  on public.pending_storage_deletions (bucket_id, object_path);

create index pending_storage_deletions_open_idx
  on public.pending_storage_deletions (queued_at) where deleted_at is null;

-- RLS an, keine Policy — Muster invoice_counters aus 01: kein Direktzugriff.
alter table public.pending_storage_deletions enable row level security;
revoke all on public.pending_storage_deletions from anon, authenticated;

-- ----------------------------------------------------------------------------
-- 6 — Admin-Protokoll: append-only, ohne Ausnahme
-- ----------------------------------------------------------------------------
create table public.admin_access_log (
  id              uuid primary key default gen_random_uuid(),
  occurred_at     timestamptz not null default now(),
  actor           text not null check (char_length(actor) between 1 and 200),
  organization_id uuid references public.organizations (id) on delete restrict,
  purpose         text not null check (char_length(purpose) between 1 and 1000),
  script          text not null check (char_length(script) between 1 and 500)
);

comment on table public.admin_access_log is
  'Spec 14: append-only Protokoll jedes Admin-/Pruefungszugriffs. Erster Schritt jedes Runbooks, nicht der letzte.';

create index admin_access_log_org_idx on public.admin_access_log (organization_id, occurred_at desc);

create function private.enforce_admin_log_append_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Das Zugriffsprotokoll ist append-only: % ist nicht zulaessig', tg_op
    using errcode = '42501';
end;
$$;

revoke execute on function private.enforce_admin_log_append_only()
  from public, anon, authenticated;

create trigger trg_admin_access_log_append_only
  before update or delete on public.admin_access_log
  for each row execute function private.enforce_admin_log_append_only();

-- truncate kennt nur Statement-Trigger — ohne diesen zweiten waere die Tabelle
-- mit einem einzigen Befehl leer.
create trigger trg_admin_access_log_no_truncate
  before truncate on public.admin_access_log
  for each statement execute function private.enforce_admin_log_append_only();

alter table public.admin_access_log enable row level security;
revoke all on public.admin_access_log from anon, authenticated;
