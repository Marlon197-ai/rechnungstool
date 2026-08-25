-- ============================================================================
-- Spec 08 — cancel_invoice: Ausführungsrecht für anon entziehen
-- ============================================================================
-- ANGEWANDT am 28.07.2026 über den Supabase MCP (Name `cancel_invoice_revoke_anon`).
--
-- `revoke ... from public` nimmt eine Funktion NICHT aus der REST-Oberfläche:
-- Supabase grantet per Default-Privileg zusätzlich `anon` und `authenticated`
-- auf Funktionen im Schema `public` (learning.md, 23.07.2026). Die Migration
-- `storno_transition` hat deshalb `anon` stehen lassen — `get_advisors` hat
-- `cancel_invoice` als über /rest/v1/rpc anonym aufrufbar gemeldet.
--
-- Ausnutzbar war das nicht: Die Funktion wirft bei fehlendem `auth.uid()` mit
-- 42501. Eine SECURITY-DEFINER-Funktion, die ohne Anmeldung erreichbar ist,
-- steht aber allein auf dieser Innenprüfung — und das widerspricht der Regel,
-- dass echte RPCs in `public` ausschließlich für `authenticated` offen sind.
-- `finalize_invoice` ist bereits so geschnitten; hier wird nachgezogen.

revoke execute on function public.cancel_invoice(uuid, uuid) from anon;
