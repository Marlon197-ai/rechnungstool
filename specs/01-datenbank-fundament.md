# 01 — Datenbank-Fundament & GoBD-Trigger

**Status:** ✅ — angewandt und verifiziert am 23.07.2026 gegen Projekt `gsdbnhwhvrptbwqiqbfb`, **nachgehärtet am 26.07.2026** nach einem Review gegen Anforderungen und Angriffsfläche (4 Migrationen, `get_advisors` 1 bewusster RPC-WARN + 1 INFO, Validierungs-Skript ohne Fehler durchgelaufen, Projekt danach leer).

## Review 26.07.2026 — sechs geschlossene Lücken

Alle Befunde wurden aus **Client-Sicht** verifiziert (`role authenticated` + JWT-Claim, also der Weg über PostgREST mit dem publishable Key), nicht aus dem Code abgeleitet. Behoben in `supabase/migrations/20260726_fundament_hardening.sql`:

| # | Befund | Schwere | Fix |
|---|---|---|---|
| 1 | Positionen ließen sich aus einer **finalisierten** Rechnung auf einen Entwurf umhängen — der Trigger prüfte nur den Ziel-Beleg. Verifiziert: 1 → 0 Positionen | kritisch | Trigger prüft Quelle **und** Ziel |
| 2 | Entwürfe konnten `number`/`finalized_at` tragen; ein gesquattetes `RE-2026-0001` blockierte die Finalisierung dauerhaft (23505) | hoch | CHECK `invoices_draft_unnumbered` + Trigger-Sperre im Pfad `draft → draft` |
| 3 | `organizations.deleted_at` war client-schreibbar (Selbst-Aussperrung; Spec 14 baut ihre Karenzfrist darauf) | mittel | Spaltenrecht, nur noch `update (name)` |
| 4 | `profile_all` war `for all` → Profilzeile löschbar, obwohl Spec 04 ein reiner Bearbeiten-Flow ist | mittel | Aufgeteilt in `profile_select`/`_insert`/`_update` |
| 5 | `invoice_prefix` ohne DB-Constraint → zod-Regel über PostgREST umgehbar | niedrig | CHECK identisch zu `src/lib/profile/schema.ts` |
| 6 | `bootstrap_organization` unbegrenzt aufrufbar **und von der App nie benutzt** (seit Spec 02 macht das der Trigger) | niedrig | Grant entzogen — beseitigt zugleich einen Advisor-WARN |

Zusätzlich: Schreibrechte für `anon` auf allen Fachtabellen entzogen, `invoice_counters` komplett gesperrt, `memberships` für `authenticated` nur noch lesbar — dort hielt bisher allein die RLS.

**Was hielt:** Die Mandantentrennung, also die Kernzusage der Spec. Kein Cross-Tenant-Lesen, -Schreiben, -Anlegen oder -Finalisieren; `private`-Schema ohne `USAGE` für `anon`/`authenticated`; `search_path` überall gesetzt. Nach dem Policy-Umbau erneut geprüft: 8 von 8 korrekt.

**Gegenprobe:** 12 von 12 Angriffen blockiert, 6 Regressionstests grün. Die sechs Angriffe stehen dauerhaft als Teil B in `supabase/tests/01-fundament.test.sql`.

**Nebenläufigkeit nachgeholt (26.07.2026):** Das Kriterium „zwei nebenläufige Aufrufe erzeugen weder Duplikat noch Lücke" war seit dem 23.07. abgehakt, ohne dass ein Test es je geprüft hätte — das Skript finalisiert sequenziell in einer Transaktion. Nachgeholt mit **12 echten parallelen HTTP-Requests** gegen `/rest/v1/rpc/finalize_invoice` (ein `Promise.all`, 364 ms): `RE-2026-0001` bis `RE-2026-0012`, keine Duplikate, keine Lücke, alle Rechnungen finalisiert. Der Upsert auf `invoice_counters` serialisiert wie vorgesehen.

**Weiterhin offen (bewusst):** `deleted_at` existiert nur auf `organizations`, nicht auf „relevanten Tabellen" wie im Task 9 formuliert — welche Spalte in welchen Topf gehört, entscheidet das PII-Inventar in Spec 14.

## Ziel
Nach diesem Paket erzwingt die Datenbank selbst — nicht die App — alle GoBD- und Mandanten-Garantien: Zeilen sind über `organization_id` mandantengetrennt (RLS), finalisierte Rechnungen sind unveränderbar, Rechnungsnummern werden lückenlos und atomar vergeben, und der einzige erlaubte Weg von `finalized` weg ist der Storno. All das ist per SQL prüfbar, bevor eine einzige Zeile UI existiert.

## Abhängigkeiten
Keine Spec. Voraussetzung ist das **manuell angelegte Supabase-Projekt (EU-Region)** und der eingerichtete Supabase MCP (`--scope project`). Erste Spec des Projekts — hier entsteht das Schema, auf dem alle folgenden aufbauen.

## Out of Scope
- **Auth-UI, Login, Signup-Hook** → 02. Hier entstehen nur `auth.users`-FKs und die erste-Org-Anlage wird als DB-Funktion vorbereitet, aber nicht an Signup gehängt.
- **Stammdaten-Formulare** → 04. Die `profiles`-Tabelle und ihre Spalten gehören hierher, die CRUD-UI nicht.
- **Rechnungs-Formular, `InvoiceDraft`, Betragsberechnung** → 05. Hier keine App-seitige Rechenlogik.
- **Storno-Erzeugung als App-Flow** → 08. Die *DB-Regel* für den Übergang `finalized → cancelled` und die Storno-Spalten gehören hierher; das Anlegen des Gegenbelegs ist App-Logik in 08.
- **Import-Pipeline-Logik** → 10. Die `import_jobs`-Tabelle inkl. Lease-Spalten entsteht hier, die Status-Maschine und der Worker nicht.
- **Soft-Delete-Anonymisierung & Admin-Pfad** → 14. Die Spalten (`deleted_at`) und `on delete restrict`-FKs gehören ins Schema hier, die Lösch-/Anonymisierungslogik nach 14.
- Keine `service_date`/Steuer-Detailfelder über das hinaus, was für die Trigger-Tests nötig ist — vollständiges Feldset kommt mit 05/06.

## Akzeptanzkriterien
- [x] Tabellen existieren: `organizations`, `memberships (user_id, organization_id, role)`, `profiles`, `invoices`, `invoice_items`, `invoice_counters`, `import_jobs`.
- [x] RLS ist auf **jeder** Tabelle aktiv. Ein Mitglied von Org A sieht per `select` keine Zeile von Org B und kann sie nicht ändern (Nachweis mit zwei Test-Usern).
- [x] `invoice_counters` hat **keine** Policy → kein Direktzugriff über den Client, nur über `security definer`-Funktionen.
- [x] `update` auf einer `finalized`-Rechnung, das ein anderes Feld als die Storno-Felder ändert, wirft `42501`.
- [x] `delete` auf einer `finalized`-Rechnung wirft `42501`; `delete` auf einem `draft` funktioniert.
- [x] Übergang `draft → finalized` erlaubt; `finalized → cancelled` **nur**, wenn ausschließlich `status`, `cancelled_at`, `cancelled_by_invoice_id` sich ändern; jeder andere Übergang wirft `42501`.
- [x] `invoice_items` einer `finalized`-Rechnung sind eingefroren: `insert`/`update`/`delete` werfen `42501`.
- [x] `finalize_invoice(p_invoice_id)` vergibt lückenlos `RE-<Jahr>-<0001>` atomar pro `(organization_id, prefix, year)`, setzt `status = finalized` und gibt die Nummer zurück. Zwei nebenläufige Aufrufe erzeugen **weder Duplikat noch Lücke** (Nachweis).
- [x] Ein verworfener Entwurf reißt **keine** Lücke (Nummer wird erst beim Finalisieren gezogen).
- [x] Storno-Modell: `invoices` trägt `document_type` (Default `380`, Storno `384`), `cancels_invoice_id`, `cancelled_at`, `cancelled_by_invoice_id`. Die Trigger-Regel erlaubt den Storno-Übergang wie oben.
- [x] Alle FKs auf `auth.users` sind `on delete restrict`, nicht `cascade`.
- [~] Die Migration liegt unter `supabase/migrations/` und wurde per CLI/MCP angewandt; `get_advisors` meldet **null** Security-Advisories (keine RLS-Lücke, kein fehlender `search_path`). — **Teilweise:** keine RLS-Lücke, kein fehlender `search_path`, aber 1 WARN (`finalize_invoice` als RPC für `authenticated` — von Spec 07 gebraucht) und 1 INFO (`invoice_counters` hat RLS ohne Policy — genau so gewollt). „Null Advisories" war als Kriterium zu absolut; nach der Härtung ist es der minimal mögliche Stand.
- [x] Generierte TS-Typen liegen unter `src/lib/supabase/types.ts` (Pfad laut `rules/tech-stack.md`).

## Tasks
1. **Bestand prüfen:** `list_tables` und `list_migrations` über den Supabase MCP, damit die Migration auf einen bekannten Stand aufsetzt.
2. **Format-Details via Context7** absichern: EN-16931-`document_type`-Codes (380/384), `tax_category`-Codes (S/Z/AE) — nicht aus dem Gedächtnis.
3. **Enums & Kern-Tabellen:** `invoice_status` (`draft`,`finalized`,`cancelled`), `organizations`, `memberships` (mit `role`, im MVP nicht ausgewertet), `profiles` (pro Org: `legal_name`, Adresse, `vat_id`, `tax_number`, `invoice_prefix` Default `RE`, `is_small_business`, `small_business_note`).
4. **Rechnungs-Tabellen:** `invoices` (u. a. `organization_id`, `status`, `document_type`, `issue_date`, `service_date`, `number`, Storno-Felder, `spec_version`) und `invoice_items`. Nur die für Trigger-Tests nötigen Betragsspalten; volles Feldset folgt in 05/06.
5. **RLS-Policies** über `organization_id` via `memberships`, `auth.uid()` immer als `(select auth.uid())` gewrappt. Für `update` zusätzlich `with check (status = 'draft')` als zweite Schicht neben dem Trigger; eigene SELECT-Policy, da UPDATE sie braucht.
6. **Immutability-Trigger** für `invoices` (`before update or delete`) und `invoice_items` — Muster aus `references/discovery.md` §4(b), `security definer`, `set search_path = ''`.
7. **`invoice_counters` + `finalize_invoice`** — Muster aus §4(c), Zählerschlüssel auf `(organization_id, prefix, year)` erweitert, `for update`-Sperre, atomare Vergabe erst beim Finalisieren.
8. **`import_jobs`** mit Status-Spalte, `organization_id`, `claimed_by`, `claimed_at` (Lease-Timeout) — nur Tabelle + RLS, keine Maschine.
9. **Soft-Delete-Schema:** `deleted_at` auf `organizations`/relevanten Tabellen, FKs `on delete restrict`. Logik → 14.
10. **`bootstrap_organization`-Funktion** vorbereiten (legt Org + Membership + leeres Profil an), aber noch **nicht** an einen Auth-Hook hängen — das macht 02.
11. **TS-Typen generieren** (`generate_typescript_types` → `src/lib/supabase/types.ts`).

## Validation
- **RLS-Trennung:** Zwei Test-User in zwei Orgs anlegen, je eine Rechnung; per `execute_sql` unter beiden Kontexten `select` — jeder sieht nur seine Zeile. Cross-Org-`update` schlägt fehl.
- **Immutability:** Rechnung `draft → finalized` per `finalize_invoice`, dann `update … set issue_date = …` → erwartet `42501`; `delete` → `42501`; `update` nur der Storno-Felder mit `status = cancelled` → erlaubt; jeder andere Zielstatus → `42501`. `invoice_items`-Änderung nach Finalisierung → `42501`. Ausgaben ins Debrief kopieren.
- **Nummernkreis:** In einer Transaktion mehrere Entwürfe finalisieren → `RE-2026-0001`, `RE-2026-0002`, … lückenlos. Nebenläufigkeit: zwei parallele `finalize_invoice`-Aufrufe (z. B. zwei Sessions) → zwei verschiedene, aufeinanderfolgende Nummern, kein Duplikat. Verworfenen Entwurf löschen, nächste Finalisierung → keine Lücke.
- **Advisors:** `get_advisors` (security) → leer. Andernfalls Findings adressieren, bevor das Paket als ✅ gilt.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/security.md` — RLS über `organization_id`, `security definer` + `set search_path`, keine Secrets/PII in Migrationen oder Logs.
- `rules/invoicing.md` — Nummernkreis (007), Storno als eigener Beleg (010), `document_type`/`tax_category`.
- `rules/tech-stack.md` — Supabase MCP, Migrationen unter `supabase/migrations/`, „never change the remote database directly".
- `rules/verification.md` — Abschlusskriterien.
- Context7 MCP — Pflicht bei EN-16931-Codes und Supabase-RLS-/Trigger-Details.

## Debrief

**Angewandt/verifiziert:** 3 Migrationen gegen `gsdbnhwhvrptbwqiqbfb`: `20260723205454_fundament`, `20260723205637_fundament_harden`, `20260723205830_fundament_fix_finalize_ref`. Validierungs-Skript (`supabase/tests/01-fundament.test.sql`) lief in einer Rollback-Transaktion fehlerfrei durch; Projekt danach nachweislich leer.

**Was nicht auf Anhieb stimmte:**
- **`get_advisors` fand echte Exposure**, die das erste Migrations-Design übersehen hatte: `revoke ... from public` reicht bei Supabase nicht, weil Default-Privilegien zusätzlich `anon`/`authenticated` auf `public`-Funktionen granten. Fix: interne DEFINER-Funktionen (`is_member`, `enforce_*`) in ein **nicht-exponiertes Schema `private`** verschoben. Lehre für alle folgenden Specs mit DEFINER-Funktionen → gehört in `learning.md`.
- **Schema-Umzug bricht plpgsql-Body-Referenzen:** RLS-Policies referenzieren Funktionen per OID (überleben `set schema`), aber plpgsql-Bodies lösen zur Laufzeit über `search_path` auf. `finalize_invoice` zeigte nach dem Umzug noch auf `public.is_member` → separate Fix-Migration nötig. Auch das gehört in `learning.md`.
- **Zwei residuale `get_advisors`-WARNs sind gewollt:** `finalize_invoice` und `bootstrap_organization` sind bewusst für `authenticated` als RPC aufrufbar (Standard-Supabase-Muster, beide mit `auth.uid()`-Guard). „Null Advisories" war als AK zu absolut formuliert.

**Rule-Drift (offen, eigener Mini-Schritt):** `rules/invoicing.md:44` und `rules/security.md:22` stehen noch auf dem Vor-Sparring-Stand (`replaces_invoice_id`-Formulierung, „RLS pro User"). Gebaut wurde nach `guidelines.md` 010/012. Rules nachziehen.

**Reconciliation-Hinweis für Spec 15 (Deployment/CI):** Die Remote-DB wurde inkrementell über den MCP (`apply_migration`) aufgebaut; die Repo-Dateien wurden auf die drei Remote-Versionen ausgerichtet. Vor dem ersten CLI-`supabase db push` einmal `list_migrations` gegen die Dateinamen prüfen. EU-Region des Projekts ist noch dashboard-seitig zu bestätigen (`rules/security.md`).
