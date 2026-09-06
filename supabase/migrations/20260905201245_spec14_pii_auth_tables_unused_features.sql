-- ============================================================================
-- 14 — Was die neue Tabellenliste sofort gefunden hat
-- ============================================================================
-- Review 05.09.2026, S6. Die Liste aus der vorigen Migration deckte 19 der 23
-- auth-Tabellen ab. Vier fehlten, und zwei davon sind der Grund, warum es diese
-- Liste ueberhaupt braucht: `webauthn_credentials` und `webauthn_challenges`
-- haengen an `user_id` — ein registrierter Passkey ist ein personenbezogenes
-- Authentifizierungsmerkmal, und der Loeschlauf raeumt sie nicht.
--
-- Heute ist das folgenlos: Die App bietet ausschliesslich E-Mail und Passwort
-- an, beide Tabellen sind leer (gemessen am 05.09.2026). Das ist aber eine
-- Annahme ueber die Zukunft, und Annahmen gehoeren in einen Test, nicht in
-- einen Kommentar. Deshalb die vierte Handhabung `nicht verwendet`: Der
-- Drift-Test verlangt fuer diese Tabellen **null Zeilen**. Am Tag, an dem
-- Supabase Passkeys einschaltet und die erste Zeile entsteht, wird der Test rot
-- — und die Loeschroutine ist zu erweitern, bevor der erste Antrag laeuft.

alter table private.pii_auth_tables
  drop constraint pii_auth_tables_handling_check;

alter table private.pii_auth_tables
  add constraint pii_auth_tables_handling_check
  check (handling in ('anonymisieren', 'zeilen loeschen', 'kein personenbezug', 'nicht verwendet'));

insert into private.pii_auth_tables (table_name, handling, basis) values
('custom_oauth_providers','kein personenbezug','Konfiguration eigener OAuth-Anbieter; kein Bezug zu einem Konto.'),
('oauth_client_states','kein personenbezug','Zwischenstand eines OAuth-Clients ohne user_id; OAuth wird nicht verwendet.'),
('webauthn_credentials','nicht verwendet','Passkey eines Kontos (user_id). Die App bietet nur E-Mail und Passwort an; der Loeschlauf raeumt die Tabelle NICHT. Der Drift-Test verlangt deshalb null Zeilen — entsteht eine, ist die Routine zu erweitern.'),
('webauthn_challenges','nicht verwendet','Laufende Passkey-Anfrage (user_id). Gleiche Lage wie webauthn_credentials: null Zeilen, sonst rot.')
on conflict (table_name) do nothing;
