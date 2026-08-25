-- ============================================================================
-- 14 — Scheduler: der faellige Lauf braucht keinen Menschen
-- ============================================================================
-- Vorgehen nach der Supabase-Cron-Dokumentation (Extension in pg_catalog, die
-- Extension legt ihr eigenes Schema `cron` an).
--
-- ZEITZONE: pg_cron interpretiert Zeitplaene in GMT/UTC, solange
-- `cron.timezone` in der postgresql.conf nicht gesetzt ist — auf einer
-- verwalteten Supabase-Instanz ist sie das nicht. 03:15 hier heisst also 03:15
-- UTC (04:15 bzw. 05:15 deutscher Zeit). Fuer einen taeglichen Aufraeumlauf ist
-- das ohne Belang: Faellig ist ein Antrag ab `scheduled_for`, nicht ab einer
-- Uhrzeit, und der naechste Lauf holt jeden ueberfaelligen Antrag nach
-- (`scheduled_for <= now()`), falls einer ausfaellt.

create extension if not exists pg_cron with schema pg_catalog;

grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

select cron.schedule(
  'dsgvo-loeschlauf',
  '15 3 * * *',
  $job$select private.execute_due_deletions();$job$
);
