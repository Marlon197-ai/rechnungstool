-- Härtung: interne SECURITY-DEFINER-Funktionen aus der REST-Oberfläche nehmen.
--
-- Advisor (get_advisors security) flaggte is_member und die Trigger-Funktionen als
-- via /rest/v1/rpc aufrufbar. revoke ... from public reicht nicht, weil Supabase per
-- Default-Privileg zusaetzlich anon/authenticated grantet. Loesung: interne Funktionen
-- in ein nicht-exponiertes Schema (private) verschieben — PostgREST zeigt nur public.

create schema if not exists private;

-- is_member wird nur aus RLS-Policies aufgerufen (per OID referenziert, bleibt gueltig),
-- die Trigger-Funktionen laufen ausschliesslich im Trigger-Kontext.
alter function public.is_member(uuid)                set schema private;
alter function public.enforce_invoice_immutability() set schema private;
alter function public.enforce_item_immutability()    set schema private;

-- Trigger-Funktionen: kein Aufrufer braucht je EXECUTE (Trigger feuern owner-seitig).
revoke execute on function private.enforce_invoice_immutability() from public, anon, authenticated;
revoke execute on function private.enforce_item_immutability()    from public, anon, authenticated;

-- is_member: nur fuer die Policy-Auswertung durch authenticated noetig, anon raus.
revoke execute on function private.is_member(uuid) from public, anon;
grant  execute on function private.is_member(uuid) to authenticated;

-- Echte RPCs bleiben in public, aber nur fuer eingeloggte Nutzer (anon raus).
revoke execute on function public.finalize_invoice(uuid)       from anon;
revoke execute on function public.bootstrap_organization(text) from anon;
