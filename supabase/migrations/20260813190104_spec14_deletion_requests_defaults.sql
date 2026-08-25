-- Defaults fuer die vom Trigger gesetzten Terminspalten.
--
-- Fachlich aendert das nichts: Der Trigger ueberschreibt beide Werte ohnehin
-- bei jedem Insert, und er bleibt die verbindliche Stelle. Ohne Default sind
-- die Spalten aber `not null` ohne Vorgabe, und der generierte Supabase-Typ
-- verlangt sie im Insert — waehrend das Spaltenrecht nur `user_id` zulaesst.
-- Der Client muesste also etwas mitschicken, das er nicht schreiben darf.
--
-- Die 30 Tage stehen weiterhin nur an einer Stelle (private.deletion_grace()).
-- Ein Default wird mit den Rechten des Einfuegenden ausgewertet, deshalb der
-- Grant — er oeffnet nichts nach aussen: `private` liegt nicht in den ueber
-- PostgREST exponierten Schemas.
grant execute on function private.deletion_grace() to authenticated;

alter table public.deletion_requests
  alter column requested_at  set default now(),
  alter column scheduled_for set default (now() + private.deletion_grace());
