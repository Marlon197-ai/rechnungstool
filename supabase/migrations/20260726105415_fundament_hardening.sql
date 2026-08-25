-- ============================================================================
-- Härtung des Fundaments (Review Spec 01, 26.07.2026)
-- ============================================================================
-- Sechs verifizierte Lücken, alle über PostgREST mit einer gültigen Session
-- erreichbar. Die Mandantentrennung war dicht — diese Migration schließt das,
-- was die GoBD-Zusagen und die Kompetenzgrenzen der App betrifft.
--
-- Prinzip bleibt: die Datenbank erzwingt es, nicht die App.

-- ----------------------------------------------------------------------------
-- 1 — Positionen einer festgeschriebenen Rechnung wirklich einfrieren
-- ----------------------------------------------------------------------------
-- Bisher prüfte der Trigger nur coalesce(new.invoice_id, old.invoice_id) — bei
-- einem UPDATE gewann damit der ZIEL-Beleg. Eine Position ließ sich aus einer
-- finalisierten Rechnung auf einen Entwurf umhängen, der Trigger sah nur den
-- Entwurf und ließ durch. Jetzt werden beide Seiten geprüft: Quelle und Ziel.

create or replace function private.enforce_item_immutability()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s_old public.invoice_status;
  s_new public.invoice_status;
begin
  -- Quelle: von welchem Beleg wird weggenommen (UPDATE/DELETE)?
  -- Ist der Parent im Cascade schon weg (Löschen eines Entwurfs), ist s_old
  -- NULL — das bleibt erlaubt.
  if tg_op in ('UPDATE', 'DELETE') then
    select i.status into s_old from public.invoices i where i.id = old.invoice_id;
    if s_old is not null and s_old <> 'draft' then
      raise exception 'GoBD: Positionen der festgeschriebenen Rechnung % sind unveraenderbar', old.invoice_id
        using errcode = '42501';
    end if;
  end if;

  -- Ziel: an welchen Beleg wird angehängt (INSERT/UPDATE)?
  if tg_op in ('INSERT', 'UPDATE') then
    select i.status into s_new from public.invoices i where i.id = new.invoice_id;
    if s_new is not null and s_new <> 'draft' then
      raise exception 'GoBD: an die festgeschriebene Rechnung % kann nichts angehaengt werden', new.invoice_id
        using errcode = '42501';
    end if;
  end if;

  return coalesce(new, old);
end;
$$;

-- ----------------------------------------------------------------------------
-- 2 — Ein Entwurf trägt keine Rechnungsnummer
-- ----------------------------------------------------------------------------
-- rules/invoicing.md: "Eine Nummer wird erst beim Finalisieren vergeben."
-- Bisher stand das nirgends in der DB: ein Client konnte einen Entwurf mit
-- vorbelegter number anlegen und damit den Nummernkreis blockieren
-- (finalize_invoice lief in 23505 auf invoices_org_number_uq).

alter table public.invoices
  add constraint invoices_draft_unnumbered
  check (status <> 'draft' or (number is null and finalized_at is null));

-- Und der Trigger friert die Identitäts-/Vergabefelder auch im Zustand
-- draft -> draft ein. Bisher war dieser Pfad ein bedingungsloses "return new".
create or replace function private.enforce_invoice_immutability()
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

  -- draft -> draft: inhaltlich frei editierbar, aber Identität und
  -- Nummernvergabe gehören dem System, nicht dem Client.
  if old.status = 'draft' and new.status = 'draft' then
    if new.id is distinct from old.id
       or new.organization_id is distinct from old.organization_id
       or new.created_at is distinct from old.created_at
       or new.number is distinct from old.number
       or new.finalized_at is distinct from old.finalized_at then
      raise exception 'GoBD: id, organization_id, created_at, number und finalized_at sind nicht frei aenderbar'
        using errcode = '42501';
    end if;
    return new;
  end if;

  -- draft -> finalized: Festschreibung (finalize_invoice)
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

-- ----------------------------------------------------------------------------
-- 3 — Der Soft-Delete-Marker gehört nicht dem Client
-- ----------------------------------------------------------------------------
-- Ein Mitglied konnte organizations.deleted_at selbst setzen und sich damit
-- aussperren (getActiveOrg filtert gelöschte Orgs). Spec 14 baut ihren
-- Löschablauf mit Karenzfrist auf genau diesem Marker auf.
--
-- Spaltenrechte greifen nur, wenn das Tabellenrecht weg ist — deshalb erst
-- revoke, dann gezielt grant. Anlegen und Löschen von Organisationen ist
-- ohnehin nicht Sache des Clients (Bootstrap läuft als SECURITY DEFINER,
-- Löschung kommt mit Spec 14).

revoke insert, update, delete, truncate on public.organizations from authenticated;
grant  update (name) on public.organizations to authenticated;

-- ----------------------------------------------------------------------------
-- 4 — Die Profilzeile ist bearbeitbar, nicht löschbar
-- ----------------------------------------------------------------------------
-- profile_all war "for all", also inklusive delete. Spec 04 ist ausdrücklich
-- ein Bearbeiten-Flow ohne Anlegen und Löschen; die Zeile entsteht beim Signup.

drop policy profile_all on public.profiles;

create policy profile_select on public.profiles
  for select using (private.is_member(organization_id));

-- insert bleibt erlaubt: der Bootstrap-Trigger legt die Zeile an, und ein
-- Wiederanlage-Pfad soll nicht an fehlenden Rechten scheitern.
create policy profile_insert on public.profiles
  for insert with check (private.is_member(organization_id));

create policy profile_update on public.profiles
  for update using (private.is_member(organization_id))
             with check (private.is_member(organization_id));

revoke delete, truncate on public.profiles from authenticated;

-- ----------------------------------------------------------------------------
-- 5 — Rechnungspräfix: dieselbe Regel wie im Formular, aber verbindlich
-- ----------------------------------------------------------------------------
-- Der Präfix landet unverändert in der Rechnungsnummer und im Zählerschlüssel.
-- src/lib/profile/schema.ts prüft ihn, aber die Policy erlaubt jedes update auf
-- die eigene Zeile — über PostgREST war die App-Validierung umgehbar
-- (gespeichert wurde z. B. '  ../hack -- ').

alter table public.profiles
  add constraint profiles_invoice_prefix_format
  check (
    invoice_prefix ~ '^[A-Z0-9]([A-Z0-9-]*[A-Z0-9])?$'
    and char_length(invoice_prefix) between 1 and 10
  );

-- ----------------------------------------------------------------------------
-- 6 — bootstrap_organization ist totes Recht
-- ----------------------------------------------------------------------------
-- Seit Spec 02 legt der Trigger on_auth_user_created die erste Organisation an;
-- die App ruft das RPC nirgends auf. Der Grant war reine Angriffsfläche:
-- unbegrenzt aufrufbar, drei Aufrufe = drei zusätzliche Organisationen.
-- Die Funktion bleibt bestehen (Trigger und Spec 14 könnten sie brauchen),
-- nur nicht mehr über die REST-Oberfläche.

revoke execute on function public.bootstrap_organization(text) from authenticated;

-- ----------------------------------------------------------------------------
-- 7 — Schreibrechte für anon entziehen (Defense in Depth)
-- ----------------------------------------------------------------------------
-- Supabase grantet per Default ALL auf public-Tabellen an anon und
-- authenticated; bisher hielt allein die RLS. Ein nicht angemeldeter Aufrufer
-- hat in dieser App nichts zu schreiben — das muss nicht von einer Policy
-- abhängen.

revoke insert, update, delete, truncate on
  public.organizations, public.memberships, public.profiles,
  public.invoices, public.invoice_items, public.import_jobs
from anon;

-- invoice_counters: laut Spec "KEINE Policy = kein Direktzugriff". Die Grants
-- widersprachen dem — kein Client hat hier etwas zu suchen, die Vergabe läuft
-- ausschließlich über finalize_invoice.
revoke all on public.invoice_counters from anon, authenticated;

-- memberships bleibt für authenticated lesbar (Policy membership_read),
-- schreibend ist es Sache des Bootstraps bzw. späterer Einladungen.
revoke insert, update, delete, truncate on public.memberships from authenticated;
