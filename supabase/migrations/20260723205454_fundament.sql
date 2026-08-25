-- 01 — Datenbank-Fundament & GoBD-Trigger
--
-- Multi-Tenant-Schema (organization_id), RLS, Immutability-Trigger,
-- lueckenloser Nummernkreis und Storno-Uebergangsregel — alles auf DB-Ebene.
-- Entscheidungsgrundlage: guidelines.md 004/007/010/012, references/discovery.md §4.
--
-- ANGEWANDT am 23.07.2026 gegen Projekt gsdbnhwhvrptbwqiqbfb (Version 20260723205454).
-- Nachfolgende Migrationen aendern Teile hiervon: _harden (Schema private),
-- _fix_finalize_ref (Funktionsreferenz) und 20260726_fundament_hardening
-- (Trigger, Constraints, Policies, Grants — Review-Befunde). Diese Datei ist der
-- Ausgangsstand, nicht der aktuelle: fuer den aktuellen Stand alle vier lesen.

-- ============================================================================
-- 1 — Enums
-- ============================================================================

create type public.invoice_status as enum ('draft', 'finalized', 'cancelled');

-- role wird mitgefuehrt (012), im MVP nicht ausgewertet — jedes Mitglied hat volle Rechte.
create type public.membership_role as enum ('owner', 'member');

-- ============================================================================
-- 2 — Mandanten-Kern (012)
-- ============================================================================

create table public.organizations (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz               -- Soft-Delete-Schema; Logik in Spec 14
);

create table public.memberships (
  user_id         uuid not null references auth.users (id) on delete restrict,
  organization_id uuid not null references public.organizations (id) on delete restrict,
  role            public.membership_role not null default 'owner',
  created_at      timestamptz not null default now(),
  primary key (user_id, organization_id)
);
create index memberships_org_idx on public.memberships (organization_id);

-- Stammdaten pro Organisation, nicht pro User (012). CRUD-UI: Spec 04.
create table public.profiles (
  organization_id   uuid primary key references public.organizations (id) on delete restrict,
  legal_name        text,
  address_line1     text,
  address_line2     text,
  postal_code       text,
  city              text,
  country_code      char(2) not null default 'DE',
  vat_id            text,                    -- USt-IdNr
  tax_number        text,                    -- Steuernummer
  invoice_prefix    text not null default 'RE',
  is_small_business boolean not null default false,  -- §19 UStG (011); Ausgabepfad in 13
  small_business_note text,
  created_at        timestamptz not null default now()
);

-- ============================================================================
-- 3 — Rechnungen (004/006a/007/010/013)
-- ============================================================================
-- Betragsspalten hier nur so weit, wie die Trigger-Tests sie brauchen.
-- Volles EN-16931-Feldset kommt mit Spec 05/06.

create table public.invoices (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete restrict,
  status          public.invoice_status not null default 'draft',
  document_type   smallint not null default 380 check (document_type in (380, 384)), -- 380 Rechnung, 384 Storno
  number          text,                    -- null bis Finalisierung; danach unveraenderbar
  issue_date      date not null default current_date,   -- Umsatz zaehlt hierauf (013)
  service_date    date,                    -- BT-72, fuer spaeteren Umschalter erfasst
  currency        char(3) not null default 'EUR',
  buyer_reference text,                    -- Leitweg-ID BT-10 (006a)
  total_net       numeric(14,2) not null default 0,
  total_tax       numeric(14,2) not null default 0,
  total_gross     numeric(14,2) not null default 0,
  spec_version    text,                    -- verwendete Format-Spec-Version (Discovery Risiko 3)
  -- Storno (010) + Neuausstellung (004)
  cancels_invoice_id      uuid references public.invoices (id),  -- gesetzt auf dem Storno-Beleg
  cancelled_at            timestamptz,                            -- gesetzt auf dem Original
  cancelled_by_invoice_id uuid references public.invoices (id),  -- Original -> Storno
  replaces_invoice_id     uuid references public.invoices (id),  -- Neuausstellung -> Original
  created_at      timestamptz not null default now(),
  finalized_at    timestamptz
);
create index invoices_org_status_idx on public.invoices (organization_id, status);
create index invoices_org_issue_idx  on public.invoices (organization_id, issue_date);
-- Nummer eindeutig pro Org, sobald vergeben (gapless-Anspruch, 007)
create unique index invoices_org_number_uq on public.invoices (organization_id, number)
  where number is not null;

create table public.invoice_items (
  id          uuid primary key default gen_random_uuid(),
  invoice_id  uuid not null references public.invoices (id) on delete cascade,
  position    int not null,
  description text not null,
  quantity    numeric(14,4) not null,   -- kein float
  unit_price  numeric(14,4) not null,   -- BT-146 darf mehr Nachkommastellen haben
  tax_rate    numeric(5,2) not null,    -- 0 / 7 / 19; Detail-Checks in 05
  line_net    numeric(14,2) not null default 0,
  created_at  timestamptz not null default now()
);
create index invoice_items_invoice_idx on public.invoice_items (invoice_id, position);

-- ============================================================================
-- 4 — Nummernkreis (007) — kein Direktzugriff, nur via finalize_invoice
-- ============================================================================

create table public.invoice_counters (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  prefix          text not null,
  year            int  not null,
  last_value      bigint not null default 0,
  primary key (organization_id, prefix, year)
);

-- ============================================================================
-- 5 — Import-Jobs (003/008) — nur Tabelle; Status-Maschine + Worker in Spec 10
-- ============================================================================

create table public.import_jobs (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete restrict,
  status          text not null default 'uploaded',  -- Maschine + Enum-Verfeinerung in 10
  source_path     text,                               -- Storage-Pfad der Quelldatei
  claimed_by      text,                               -- Worker-Lease (008)
  claimed_at      timestamptz,
  created_at      timestamptz not null default now()
);
create index import_jobs_org_status_idx on public.import_jobs (organization_id, status);

-- ============================================================================
-- 6 — Mandanten-Helfer (RLS ohne Rekursion)
-- ============================================================================
-- security definer: liest memberships an der RLS vorbei, sonst Rekursion auf memberships.

create function public.is_member(p_org uuid)
returns boolean
language sql
security definer
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.organization_id = p_org
      and m.user_id = (select auth.uid())
  );
$$;

-- ============================================================================
-- 7 — RLS
-- ============================================================================

alter table public.organizations   enable row level security;
alter table public.memberships      enable row level security;
alter table public.profiles         enable row level security;
alter table public.invoices         enable row level security;
alter table public.invoice_items    enable row level security;
alter table public.import_jobs      enable row level security;
alter table public.invoice_counters enable row level security;  -- KEINE Policy = kein Direktzugriff

create policy org_member_all on public.organizations
  for all using (public.is_member(id)) with check (public.is_member(id));

create policy membership_read on public.memberships
  for select using (public.is_member(organization_id));

create policy profile_all on public.profiles
  for all using (public.is_member(organization_id)) with check (public.is_member(organization_id));

-- SELECT-Policy ist Pflicht, damit UPDATE greift.
create policy invoice_select on public.invoices
  for select using (public.is_member(organization_id));
create policy invoice_insert on public.invoices
  for insert with check (public.is_member(organization_id) and status = 'draft');
-- Zweite Schicht neben dem Trigger: Client darf ueberhaupt nur Entwuerfe aendern.
create policy invoice_update on public.invoices
  for update using (public.is_member(organization_id) and status = 'draft')
             with check (public.is_member(organization_id) and status = 'draft');
create policy invoice_delete on public.invoices
  for delete using (public.is_member(organization_id) and status = 'draft');

create policy invoice_items_all on public.invoice_items
  for all using (
    exists (select 1 from public.invoices i
            where i.id = invoice_id and public.is_member(i.organization_id))
  ) with check (
    exists (select 1 from public.invoices i
            where i.id = invoice_id and public.is_member(i.organization_id))
  );

create policy import_jobs_all on public.import_jobs
  for all using (public.is_member(organization_id)) with check (public.is_member(organization_id));

-- ============================================================================
-- 8 — Immutability-Trigger (004, discovery §4b)
-- ============================================================================
-- Trigger statt RLS: RLS wird von service_role (BYPASSRLS) und Tabellen-Owner
-- umgangen, Trigger feuern immer. Das ist die Stelle, an der die GoBD-Garantie haelt.

create function public.enforce_invoice_immutability()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'GoBD: finalisierte Rechnung % darf nicht geloescht werden', old.id
        using errcode = '42501';
    end if;
    return old;
  end if;

  -- draft -> draft: frei editierbar
  if old.status = 'draft' and new.status = 'draft' then
    return new;
  end if;

  -- draft -> finalized: Festschreibung
  if old.status = 'draft' and new.status = 'finalized' then
    return new;
  end if;

  -- finalized -> cancelled: NUR die Storno-Felder duerfen sich aendern (010)
  if old.status = 'finalized' and new.status = 'cancelled' then
    if (to_jsonb(new) - 'status' - 'cancelled_at' - 'cancelled_by_invoice_id')
       is distinct from
       (to_jsonb(old) - 'status' - 'cancelled_at' - 'cancelled_by_invoice_id') then
      raise exception 'GoBD: beim Storno duerfen nur Storno-Felder geaendert werden'
        using errcode = '42501';
    end if;
    return new;
  end if;

  raise exception 'GoBD: unzulaessiger Statusuebergang % -> %', old.status, new.status
    using errcode = '42501';
end;
$$;

create trigger trg_invoices_immutable
  before update or delete on public.invoices
  for each row execute function public.enforce_invoice_immutability();

-- Positionen sind nach Finalisierung komplett eingefroren.
-- Faellt der Parent im Cascade weg (Loeschen eines Entwurfs), ist s NULL -> erlaubt.
create function public.enforce_item_immutability()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare s public.invoice_status;
begin
  select i.status into s from public.invoices i
   where i.id = coalesce(new.invoice_id, old.invoice_id);
  if s is not null and s <> 'draft' then
    raise exception 'GoBD: Positionen einer festgeschriebenen Rechnung sind unveraenderbar'
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

create trigger trg_items_immutable
  before insert or update or delete on public.invoice_items
  for each row execute function public.enforce_item_immutability();

-- ============================================================================
-- 9 — Finalisierung: atomare, lueckenlose Nummernvergabe (007, discovery §4c)
-- ============================================================================

create function public.finalize_invoice(p_invoice_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_org    uuid;
  v_year   int;
  v_prefix text;
  v_n      bigint;
  v_number text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- Entwurf sperren, damit zwei Finalisierungen sich nicht ueberholen.
  select organization_id, extract(year from issue_date)::int
    into v_org, v_year
  from public.invoices
  where id = p_invoice_id and status = 'draft'
  for update;
  if not found then
    raise exception 'invoice not found or not draft' using errcode = '42501';
  end if;

  if not public.is_member(v_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select coalesce(invoice_prefix, 'RE') into v_prefix
  from public.profiles where organization_id = v_org;
  v_prefix := coalesce(v_prefix, 'RE');

  -- Atomarer Zaehler pro (org, prefix, year): der Upsert serialisiert auf der Zaehlerzeile.
  insert into public.invoice_counters (organization_id, prefix, year, last_value)
  values (v_org, v_prefix, v_year, 1)
  on conflict (organization_id, prefix, year)
  do update set last_value = public.invoice_counters.last_value + 1
  returning last_value into v_n;

  v_number := v_prefix || '-' || v_year::text || '-' || lpad(v_n::text, 4, '0');

  update public.invoices
     set status = 'finalized', number = v_number, finalized_at = now()
   where id = p_invoice_id;

  return v_number;
end;
$$;

-- ============================================================================
-- 10 — Erste Organisation je Signup vorbereiten (012)
-- ============================================================================
-- Wird in Spec 02 an den Signup gehaengt (Auth-Hook / Server Action) — hier nur definiert.

create function public.bootstrap_organization(p_name text default 'Meine Organisation')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_org uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  insert into public.organizations (name)
  values (coalesce(nullif(p_name, ''), 'Meine Organisation'))
  returning id into v_org;

  insert into public.memberships (user_id, organization_id, role)
  values (v_uid, v_org, 'owner');

  insert into public.profiles (organization_id) values (v_org);

  return v_org;
end;
$$;

-- ============================================================================
-- 11 — Grants: definer-Funktionen fuer eingeloggte Nutzer ausfuehrbar machen
-- ============================================================================

revoke execute on function public.finalize_invoice(uuid)      from public;
revoke execute on function public.bootstrap_organization(text) from public;
grant  execute on function public.finalize_invoice(uuid)      to authenticated;
grant  execute on function public.bootstrap_organization(text) to authenticated;
-- is_member wird nur intern aus Policies aufgerufen — kein Grant an Clients noetig.
revoke execute on function public.is_member(uuid) from public;
