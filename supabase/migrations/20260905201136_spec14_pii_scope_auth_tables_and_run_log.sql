-- ============================================================================
-- 14 — Der Geltungsbereich reicht jetzt bis zu den Auth-Nebentabellen
-- ============================================================================
-- Review 05.09.2026, S6. Das Inventar deckte `auth.users` und `auth.identities`
-- ab — die Loeschroutine raeumt aber zusaetzlich `sessions`, `refresh_tokens`,
-- `mfa_factors`, `one_time_tokens`, `flow_state` und `audit_log_entries`. Genau
-- dort waechst das Schema **fremd** (GoTrue-Upgrades), und genau dort sagte der
-- Drift-Schutz nichts.
--
-- Die Antwort ist bewusst eine TABELLEN-Liste und keine Spaltenliste. Das
-- Risiko in `auth` ist nicht die neue Spalte in einer Tabelle, deren Zeilen der
-- Lauf ohnehin komplett loescht — es ist die **neue Tabelle**, die niemand
-- bemerkt. Fuer die Spaltenebene bleibt es bei `users` und `identities`, wo der
-- Lauf Feld fuer Feld anonymisiert.
--
-- Ausserdem: die Spalten von `public.deletion_run_log` aus derselben Runde
-- (S4). Eine neue Tabelle in `public` faellt automatisch in den
-- Spalten-Geltungsbereich — ohne diese Zeilen waere der Drift-Test ab sofort
-- rot, und zwar zu Recht.

-- ----------------------------------------------------------------------------
-- 1 — Die neue Tabelle aus S4 klassifizieren
-- ----------------------------------------------------------------------------
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','deletion_run_log','id','keine pii','Technischer Schluessel.'),
('public','deletion_run_log','ran_at','aufbewahren','Nachweis, dass und wann der Loeschlauf gelaufen ist; Rechenschaftspflicht Art. 5 Abs. 2 DSGVO.'),
('public','deletion_run_log','requests_executed','aufbewahren','Zaehlwert ohne Personenbezug; Nachweis des Vollzugs.'),
('public','deletion_run_log','organizations','aufbewahren','Zaehlwert ohne Personenbezug.'),
('public','deletion_run_log','blocked_shared','aufbewahren','Zaehlwert ohne Personenbezug; zeigt Antraege, die von Hand aufzuloesen sind.'),
('public','deletion_run_log','drafts_deleted','aufbewahren','Zaehlwert ohne Personenbezug.'),
('public','deletion_run_log','import_jobs_deleted','aufbewahren','Zaehlwert ohne Personenbezug.'),
('public','deletion_run_log','storage_paths_queued','aufbewahren','Zaehlwert ohne Personenbezug.'),
('public','deletion_run_log','storage_open','aufbewahren','Zaehlwert ohne Personenbezug; offene Storage-Arbeitsliste zum Zeitpunkt des Laufs.'),
('public','deletion_run_log','requests_overdue','aufbewahren','Zaehlwert ohne Personenbezug; ueberfaellige Antraege zum Zeitpunkt des Laufs.')
on conflict (table_schema, table_name, column_name) do nothing;

-- ----------------------------------------------------------------------------
-- 2 — Tabellen-Geltungsbereich fuer das Schema `auth`
-- ----------------------------------------------------------------------------
create table private.pii_auth_tables (
  table_name text primary key,
  handling   text not null check (handling in
                ('anonymisieren', 'zeilen loeschen', 'kein personenbezug')),
  basis      text not null check (char_length(basis) between 1 and 500)
);

comment on table private.pii_auth_tables is
  'Spec 14: Wie der Loeschlauf mit jeder Tabelle im Schema auth umgeht. Der Drift-Test verlangt, dass jede vorhandene auth-Tabelle hier steht — eine neue GoTrue-Tabelle mit Personenbezug faellt sonst durch (Review 05.09.2026, S6).';

alter table private.pii_auth_tables enable row level security;

insert into private.pii_auth_tables (table_name, handling, basis) values
('users','anonymisieren','Kontozeile; wird Feld fuer Feld neutralisiert und gesperrt, bleibt aber bestehen (guidelines 015). Spaltenebene im PII-Inventar.'),
('identities','anonymisieren','Traegt die E-Mail in identity_data; wird ueberschrieben. Spaltenebene im PII-Inventar.'),
('sessions','zeilen loeschen','Laufende Sitzungen des Kontos; werden vollstaendig entfernt.'),
('refresh_tokens','zeilen loeschen','Erneuerungstoken; wuerden sonst eine neue Sitzung erzeugen koennen.'),
('mfa_factors','zeilen loeschen','Zweiter Faktor des Kontos.'),
('mfa_challenges','zeilen loeschen','Haengt per Fremdschluessel an mfa_factors und faellt mit ihnen.'),
('mfa_amr_claims','zeilen loeschen','Haengt per Fremdschluessel an sessions und faellt mit ihnen.'),
('one_time_tokens','zeilen loeschen','Einmaltoken fuer Bestaetigung und Passwort-Zuruecksetzung.'),
('flow_state','zeilen loeschen','Zwischenstand eines Anmeldevorgangs.'),
('audit_log_entries','zeilen loeschen','GoTrue-Protokoll; traegt E-Mail und IP des Anmeldevorgangs.'),
('instances','kein personenbezug','Instanzverwaltung von GoTrue, von dieser App nicht benutzt.'),
('schema_migrations','kein personenbezug','Migrationsstand von GoTrue.'),
('sso_providers','kein personenbezug','SSO wird nicht verwendet; keine Zeilen.'),
('sso_domains','kein personenbezug','SSO wird nicht verwendet; keine Zeilen.'),
('saml_providers','kein personenbezug','SAML wird nicht verwendet; keine Zeilen.'),
('saml_relay_states','kein personenbezug','SAML wird nicht verwendet; keine Zeilen.'),
('oauth_clients','kein personenbezug','OAuth-Clients werden nicht verwendet; keine Zeilen.'),
('oauth_consents','kein personenbezug','OAuth wird nicht verwendet; keine Zeilen.'),
('oauth_authorizations','kein personenbezug','OAuth wird nicht verwendet; keine Zeilen.'),
('oauth_access_grants','kein personenbezug','OAuth wird nicht verwendet; keine Zeilen.')
on conflict (table_name) do nothing;
