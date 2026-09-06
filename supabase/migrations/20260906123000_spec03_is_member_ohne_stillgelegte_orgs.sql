-- Spec 03, Review 06.09.2026 — Befund S1: „Stillgelegter Mandant" war eine
-- Zusage der Anwendung, nicht der Datenbank.
--
-- Ausgangslage: `organizations.deleted_at` wurde an genau EINER Stelle im
-- ganzen System ausgewertet — dem `.filter()` in `src/lib/tenant/active-org.ts`.
-- Keine Policy kannte das Feld. Gemessen mit einem echten Nutzer, dessen
-- eigener Mandant `deleted_at` trug (Rolle `authenticated`, Transaktion mit
-- ROLLBACK):
--
--   select auf die stillgelegte Organisation   1 Zeile sichtbar
--   insert einer Rechnung darin                erlaubt
--   update der Stammdaten darin                1 Zeile geaendert
--
-- Dieselbe Klasse wie Spec 14, S3: Mit gueltigem JWT und dem oeffentlichen
-- Publishable Key geht es ueber PostgREST am Anwendungscode vorbei.
--
-- Erreichbar ist der Zustand nach dem Loeschlauf. `execute_due_deletions`
-- raeumt `auth.sessions` und `auth.refresh_tokens`, aber ein bereits
-- ausgestelltes Access-Token bleibt bis `exp` gueltig — PostgREST prueft die
-- Signatur, nicht die Sitzungstabelle. Gleichzeitig faellt die Karenzsperre
-- weg, weil `private.account_locked()` an `status = 'pending'` haengt und der
-- Antrag dann `executed` ist. In diesem Fenster liess sich in einen geloeschten
-- Mandanten schreiben; die Zeilen gehoerten danach zu niemandem mehr und kein
-- Lauf haette sie je wieder eingesammelt.
--
-- `references/runbooks/pruefungszugriff.md` sagt zu, nach dem Vollzug sehe
-- „niemand" die Belege mehr ueber die App. Ab hier stimmt das auch
-- datenbankseitig.
--
-- Warum in `is_member()` und nicht als eigene Bedingung in jeder Policy:
-- „Ist der Aufrufer Mitglied dieses Mandanten?" und „gibt es diesen Mandanten
-- ueberhaupt noch?" sind dieselbe Frage, sobald ein Mandant stillgelegt werden
-- kann. Eine zweite Bedingung neben `is_member` muesste an 20 Stellen
-- mitgepflegt werden, und die eine vergessene waere die Luecke.
--
-- Unberuehrt bleiben:
--   * der Loeschlauf selbst und die Aufbewahrung — `security definer`, dem
--     Tabelleneigentuemer gehoerend, keine Tabelle traegt `force row level
--     security`;
--   * der Pruefungszugriff (`references/runbooks/pruefungszugriff.md`) — er
--     faehrt mit dem Service-Role-Key und damit an der RLS vorbei;
--   * `deletion_requests` — die Policies dort haengen an `user_id`, nicht am
--     Mandanten. Die Statusseite bleibt waehrend und nach der Karenz lesbar.

create or replace function private.is_member(p_org uuid)
returns boolean
language sql
security definer
stable
set search_path = ''
as $$
  select exists (
    select 1
      from public.memberships m
      join public.organizations o on o.id = m.organization_id
     where m.organization_id = p_org
       and m.user_id = (select auth.uid())
       and o.deleted_at is null
  );
$$;

comment on function private.is_member(uuid) is
  'Ist der Aufrufer Mitglied dieses Mandanten UND ist der Mandant nicht stillgelegt? Traegt jede RLS-Policy des Projekts (Spec 01) sowie die Storage-Policies ueber private.is_member_path (Spec 06). Der deleted_at-Teil stammt aus dem Review 06.09.2026, Befund S1.';
