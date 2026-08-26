-- Spec 15 — Tabellen-Grants explizit machen (Drift-Korrektur)
--
-- ## Wie das aufgefallen ist
--
-- Der `db`-Job aus Spec 15 wendet alle Migrationen von Null auf eine leere
-- Datenbank an und laesst `supabase/tests/01-fundament.test.sql` darauf laufen.
-- Beim allerersten Lauf (25.08.2026) brach er ab:
--
--   ERROR: permission denied for table invoices
--   HINT:  GRANT INSERT ON public.invoices TO authenticated;
--
-- Auf der Entwicklungsinstanz laeuft derselbe Test seit Wochen gruen. Genau
-- diese Differenz war der Zweck des Jobs — der offene Punkt aus dem
-- Spec-01-Debrief („ist der ueber den MCP gewachsene Stand aus den Dateien
-- reproduzierbar?"). Antwort: bis hierher nicht.
--
-- ## Die Ursache
--
-- `20260726105415_fundament_hardening.sql` beschreibt das Rechtemodell
-- ausschliesslich als **Entzug**:
--
--   revoke insert, update, delete, truncate on public.organizations from authenticated;
--   revoke all on public.invoice_counters from anon, authenticated;
--   revoke insert, update, delete, truncate on public.memberships from authenticated;
--
-- Das ergibt nur dann das gemeinte Ergebnis, wenn vorher jemand etwas erteilt
-- hat. Auf einem gehosteten Supabase-Projekt tut das die Plattform selbst
-- (`alter default privileges ... grant all on tables to anon, authenticated,
-- service_role`), weshalb die Migration dort seit dem 26.07.2026 wie
-- beabsichtigt wirkt. Auf einer leeren Datenbank gibt es nichts zu entziehen —
-- und danach eben auch kein `insert`.
--
-- Ein Rechtemodell, das von einer Voreinstellung der Umgebung abhaengt, ist
-- keines. Diese Migration schreibt es aus.
--
-- ## Was hier NICHT passiert
--
-- Das Modell wird nicht veraendert, sondern nur aufgeschrieben: Jede Zeile
-- unten entspricht dem Ist-Zustand der Entwicklungsinstanz, abgefragt am
-- 25.08.2026 ueber `information_schema.role_table_grants`. Wer schreiben darf
-- und wer nicht, bleibt die Entscheidung aus 20260726105415.
--
-- Tabellen mit bereits ausgeschriebenen Grants sind hier bewusst nicht
-- aufgefuehrt: `public.deletion_requests` (Spec 14, inklusive der Spalten-
-- rechte `insert (user_id)` / `update (status)`) und `update (name)` auf
-- `public.organizations` aus 20260726105415. Sie waren nie von der
-- Voreinstellung abhaengig.

-- ===========================================================================
-- 0 — Schema-Zugang
-- ===========================================================================
-- Ohne `usage` nuetzt jedes Tabellenrecht nichts. Auf der gehosteten Instanz
-- steht es ohnehin; hier steht es, damit das von Null aus auch gilt.
grant usage on schema public to anon, authenticated, service_role;

-- ===========================================================================
-- 1 — Lesen fuer alle Rollen, Schreiben nur ueber Funktionen
-- ===========================================================================
-- `organizations` und `memberships` werden ausschliesslich durch
-- `bootstrap_organization` bzw. den Bootstrap-Trigger veraendert (Spec 02).
-- Der Client darf sie sehen, sonst nichts — die einzige Ausnahme ist
-- `update (name)`, erteilt in 20260726105415.
grant select on public.organizations to anon, authenticated;
grant select on public.memberships   to anon, authenticated;

-- ===========================================================================
-- 2 — Stammdaten: anlegen und pflegen, aber nicht loeschen
-- ===========================================================================
-- Kein `delete`: Ein Profil verschwindet nur ueber den DSGVO-Pfad (Spec 14),
-- nie durch einen Klick im Formular.
grant select, insert, update on public.profiles to authenticated;
grant select                 on public.profiles to anon;

-- ===========================================================================
-- 3 — Belege: volles DML, begrenzt durch RLS und die Unveraenderbarkeits-Trigger
-- ===========================================================================
-- `delete` ist hier kein Widerspruch zu CLAUDE.md Prinzip 4: Entwuerfe duerfen
-- geloescht werden, festgeschriebene Belege nicht — das erzwingt
-- `private.enforce_invoice_immutability()` auf Zeilenebene, nicht das
-- Tabellenrecht.
grant select, insert, update, delete on public.invoices      to authenticated;
grant select, insert, update, delete on public.invoice_items to authenticated;
grant select                         on public.invoices      to anon;
grant select                         on public.invoice_items to anon;

-- Import-Jobs gehoeren dem Mandanten und werden aus der App heraus angelegt,
-- verworfen und uebernommen (Spec 10/11).
grant select, insert, update, delete on public.import_jobs to authenticated;
grant select                         on public.import_jobs to anon;

-- ===========================================================================
-- 4 — Tabellen, die der Client nie zu Gesicht bekommt
-- ===========================================================================
-- `invoice_counters` traegt den Nummernkreis: Er wird ausschliesslich in
-- `finalize_invoice` gezogen (guidelines 013). Ein Client, der ihn lesen
-- koennte, koennte die naechste Nummer vorhersagen; einer, der ihn schreiben
-- koennte, koennte sie doppelt vergeben.
--
-- `admin_access_log` und `pending_storage_deletions` sind Betriebsdaten des
-- Loeschlaufs (Spec 14). Der Entzug wirkt hier auch dann, wenn eine Umgebung
-- doch etwas voreingestellt hat — deshalb `revoke` statt blossem Weglassen.
revoke all on public.invoice_counters          from anon, authenticated;
revoke all on public.admin_access_log          from anon, authenticated;
revoke all on public.pending_storage_deletions from anon, authenticated;
revoke all on public.deletion_requests         from anon;

-- ===========================================================================
-- 5 — service_role
-- ===========================================================================
-- Der Worker und der Loeschlauf laufen darunter (guidelines 008). Sie haben
-- keine Nutzersession, an der eine RLS greifen koennte, und muessen ueber
-- Mandantengrenzen hinweg arbeiten.
-- `truncate` steht mit dabei, weil die gehostete Instanz es fuer service_role
-- ohnehin traegt — ohne diese Zeile waere der aus den Dateien erzeugte Stand
-- in genau diesem Bit anders, und der db-Job wuerde eine Deckungsgleichheit
-- behaupten, die nicht besteht.
grant select, insert, update, delete, truncate on all tables in schema public to service_role;

-- ===========================================================================
-- 6 — Aufraeumen: Rechte, die niemand entschieden hat
-- ===========================================================================
-- `references` und `trigger` traegt die gehostete Instanz nur, weil Supabases
-- Voreinstellung `grant all` vergibt — es war nie eine Entscheidung. Sie
-- erlauben, Fremdschluessel auf die Tabelle und eigene Trigger darauf
-- anzulegen; beides braucht die App nicht. Der Entzug haelt ausserdem den
-- gehosteten Stand und den aus diesen Dateien erzeugten deckungsgleich —
-- sonst prueft der `db`-Job etwas anderes, als produktiv laeuft.
--
-- Bestehende Trigger sind davon unberuehrt: Das Recht regelt das ANLEGEN von
-- Triggern, nicht ihr Feuern.
revoke references, trigger, truncate on all tables in schema public from anon, authenticated;
