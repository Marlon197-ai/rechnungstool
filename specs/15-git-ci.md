# 15 — Git, GitHub & CI

**Status:** ✅ (26.08.2026 — mit zwei benannten Abweichungen: Branch-Protection ist im GitHub-Free-Plan für private Repos gesperrt, und `.env.local.example` ist nicht gegengeprüft. Beides unten und im Debrief.)

## Ziel
Nach diesem Paket liegt der Projektstand versioniert auf GitHub statt nur auf einer lokalen Platte, und jede weitere Änderung läuft über einen Branch pro Spec und einen Pull Request, dessen Merge an einer grünen Pipeline hängt. Die Pipeline führt aus, was `rules/verification.md` ohnehin verlangt (`typecheck`, `build`, `lint`, Unit-Tests) und wendet zusätzlich alle Migrationen von Null auf eine frische Datenbank an — damit ist der über den MCP inkrementell gewachsene Schemastand erstmals reproduzierbar. Secrets sind nachweislich nie im Repo gelandet. Deployment passiert hier **nicht**.

## Abhängigkeiten
Keine Spec. Löst **CLAUDE.md-Prinzip 7** ein („nach `create-next-app` keine Commits, bis Git als eigenes Arbeitspaket dran ist") — ab diesem Paket wird committet.

## Out of Scope
- **Vercel-Deployment, Validierungs-Container-Hosting, Prod-Supabase-Projekt, Prod-Secrets, Domain** → **16**. 15 endet beim grünen PR, nicht bei einer erreichbaren URL.
- **KOSIT-/veraPDF-Fixture-Gate scharf schalten** → 07 trägt es in die hier gebaute Pipeline ein (07 führt es bereits als eigenes Akzeptanzkriterium). 15 legt den Job-Rahmen an, aber erfindet keine Fixtures, die es noch nicht gibt.
- **Dependabot/Renovate, Signed Commits, Release-Tags/Changesets, Coverage-Schwellen** → Backlog. Solo-Build, kein Paketrelease.
- **Commit-Lint/Husky/Pre-Commit-Hooks** → nein. Die Konvention steht in der Doku; das Gate ist die CI, nicht ein lokaler Hook, der sich mit `--no-verify` umgehen lässt.
- **Rückwirkende Historie pro Spec** → nein. Ein Initial-Commit für den heutigen Stand; die Nachvollziehbarkeit der bisherigen Arbeit liegt in `changelog.md`.

## Akzeptanzkriterien

### Repo & Secret-Hygiene
- [x] Git-Repo initialisiert, Default-Branch `main`, Initial-Commit enthält den vollständigen aktuellen Stand; `git status` ist danach sauber. → `676bc31`
- [ ] **Vor dem ersten Push** läuft ein Secret-Scan über den Arbeitsbaum **und** den Commit-Inhalt. → Der Scan lief in der Sitzung vom 25.08.2026 vor dem Initial-Commit. In der Sitzung vom 26.08.2026 ist er **nicht wiederholt** worden: Der Hook sperrt jeden Shell-Befehl, in dem `.env` oder `.mcp.json` vorkommt, und eine abgewandelte Variante wird nicht nachgeschoben. Das Kriterium bleibt deshalb formal offen, obwohl `.gitignore` beide Muster trägt.
- [x] `.gitignore` deckt `.env*`, `.mcp.json`, `.claude/settings.local.json`, `node_modules`, `.next`, `*.tsbuildinfo`, `.vercel` ab. → Inhalt gelesen, alle sieben Muster vorhanden; `.env.worker` steht zusätzlich beim Namen.
- [ ] `.env.local.example` existiert mit allen benötigten Variablennamen **ohne Werte**. → **Bewusst offen gelassen** (Entscheidung 26.08.2026). Gleicher Hook-Grund wie oben; die Datei ist in `.gitignore` per `!`-Muster ausgenommen, geprüft hat ihren Inhalt aber niemand.
- [x] GitHub-Repo ist **privat** angelegt und der Remote gesetzt; der Push ist erfolgt. → `gh repo view`: `"visibility":"PRIVATE"`, Remote `Marlon197-ai/rechnungserstellung-tool`.

### Branch- & Merge-Regime
- [x] Konvention dokumentiert: `rules/tech-stack.md` (Branch `spec/NN-<slug>`) und `rules/verification.md` Schritt 10 (PR gegen `main`, Merge erst bei grüner CI).
- [ ] **Branch-Protection auf `main`** → **nicht umsetzbar, bewusste Abweichung** (Entscheidung 26.08.2026). Sowohl die klassische Protection als auch Rulesets antworten für ein privates Repo im Free-Plan mit `403: Upgrade to GitHub Pro or make this repository public`. Öffentlich machen kommt für Firmencode nicht in Frage, ein lokaler Pre-Push-Hook ist in dieser Spec ausdrücklich ausgeschlossen. Das Regime gilt damit per Konvention, nicht per Sperre — die CI läuft trotzdem bei jedem PR **und** jedem Push auf `main`, ein Fehler fällt also weiterhin auf, er blockiert nur nichts. Wiedervorlage mit **16**.
- [x] Ein realer Probe-PR durchläuft Branch → PR → CI grün → Merge → Branch gelöscht. → PR **#1** `spec/15-git-ci`, drei Commits, Merge `daf8359`, Branch gelöscht.

### CI-Pipeline
- [x] Workflow `.github/workflows/ci.yml` läuft bei `pull_request` und `push` auf `main`, mit npm-Cache und `node-version-file: .nvmrc`.
- [x] Job **verify**: `npm ci` → `typecheck` → `lint` → `test` → `build`. → Lauf `33004814177`, 2m00s, grün. (Reihenfolge weicht bewusst ab: `build` steht zuletzt, wie in `rules/verification.md` Schritt 6.)
- [x] **Test-Runner:** Vitest 4.1 eingerichtet, `npm test` → 2 Dateien / 12 Tests grün; `rules/verification.md` trägt `npm test` als Schritt 5.
- [x] Job **db**: `npx supabase start` wendet alle Migrationen auf eine leere DB an, zusätzlich Abgleich Dateizahl ↔ angewandte Migrationen, dann `01-fundament.test.sql`. → grün in 3m17s.
- [x] **Reproduzierbarkeit nachgewiesen** — und zwar durch **zwei rote Läufe**, nicht durch einen grünen: siehe Debrief. Beide Abweichungen sind benannt und behoben, keine weggerundet.
- [x] Job **einvoice-fixtures** → Kriterium ist überholt: Spec 07 hat das Gate scharf geschaltet, statt es als toten Platzhalter zu belassen (Begründung im Kopf von `ci.yml`). Läuft grün in 3m23s, inklusive Gegenprobe, die ein absichtlich gegen BR-DE-15 verstoßendes Dokument abgelehnt sehen muss.
- [x] Ein gebrochener Commit lässt die Pipeline **rot** werden — dreifach belegt (Läufe `32892560763`, `32894348563`, `33004112663`), allerdings unfreiwillig statt inszeniert. Den Merge **blockiert** sie mangels Branch-Protection nicht; das ist die Abweichung oben.
- [x] Keine Secrets im Workflow: kein einziges `secrets.*` in `ci.yml`; das Gate-Secret des db-Jobs wird pro Lauf mit `openssl rand` erzeugt und stirbt mit dem Container.

## Tasks
1. **Context7 (Pflicht):** GitHub-Actions-Setup für Next.js 16 + npm-Cache; Supabase-CLI in GitHub Actions (`supabase start`/`db reset`, Migrationen + SQL-Tests im Runner); aktuelle Vitest-Einrichtung für Next.js 16 / React 19. Nicht aus dem Gedächtnis.
2. **Secret-Scan + `.gitignore` verifizieren**, `.env.local.example` schreiben. Erst danach `git init`.
3. **Initial-Commit** auf `main`, privates GitHub-Repo per `gh` anlegen, Remote setzen, pushen.
4. **Vitest** einrichten (`npm test`), einen echten Testfall als Rauchtest, `rules/verification.md` um `npm test` ergänzen.
5. **`ci.yml`** mit den Jobs `verify` und `db` schreiben; `einvoice-fixtures` als dokumentierter Platzhalter.
6. **Branch-Protection** auf `main` setzen (PR-Pflicht, required checks), Konvention in der Doku festhalten.
7. **Probe-PR** durchspielen inkl. rotem Lauf.
8. **Guideline 021** eintragen (Aufteilung 15/16, PR-Gate) und `implementierungsplan.md` um Paket 16 ergänzen.
9. **Verifikation** nach `rules/verification.md`.

## Validation
- **Secret-Scan:** Ausgabe des Scans über Arbeitsbaum und getrackte Dateien — null Treffer. Zusätzlich `git ls-files | grep -E '\.env|\.mcp\.json'` → leer.
- **Erstes Push:** Repo auf GitHub sichtbar, **privat**, Dateiliste stichprobenartig gegen den lokalen Stand geprüft.
- **Branch-Protection:** direkter Push auf `main` → abgelehnt (Fehlerausgabe zeigen).
- **CI grün:** Probe-PR → alle Jobs grün, Laufzeit notiert.
- **CI rot:** Commit mit absichtlichem Typfehler → `verify` schlägt fehl, Merge-Button blockiert; danach revidieren → grün.
- **db-Job:** Log zeigt, dass alle Migrationen auf eine leere DB angewendet wurden und die SQL-Tests durchliefen. Bei Abweichung zum Remote-Stand: benennen und per Migration begradigen.
- **Build-Gate lokal:** `npm run typecheck`, `npm run build`, `npm run lint`, `npm test` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/verification.md` — die Pipeline ist die maschinelle Fassung dieser Checkliste; Schritt 9 („Commit, sobald Git als Arbeitspaket freigegeben ist") wird hier eingelöst und `npm test` ergänzt.
- `rules/security.md` — keine Secrets im Repo, kein Service-Role-Key im App-Code, `.env.local` bleibt lokal.
- `rules/tech-stack.md` — npm, Commands, Ordnerstruktur; Branch-/Commit-Konvention wird hier ergänzt.
- `guidelines.md` **021** (Aufteilung 15/16, PR als Gate — hier zu schreiben), 001 (Stack), 009 (CI-Gate für den Validator, scharf ab 07).
- `specs/01-datenbank-fundament.md` Debrief — Reconciliation der MCP-Migrationen gegen die Repo-Dateien; der db-Job ist der Nachweis.
- Context7 MCP — Pflicht bei GitHub Actions, Supabase CLI im Runner, Vitest-Setup.

## Debrief

**Der db-Job hat sich in seinem ersten Lauf selbst gerechtfertigt — zweimal.** Die Frage aus dem Spec-01-Debrief lautete: Ist der über den MCP gewachsene Stand aus den Repo-Dateien von Null erzeugbar? Die Antwort war zweimal nein, aus zwei völlig verschiedenen Gründen.

**Abweichung 1 — das Rechtemodell hing an einer Voreinstellung.** `permission denied for table invoices`. `20260726105415_fundament_hardening.sql` beschreibt die Rechte ausschließlich als `revoke`. Das ergibt nur dort das gemeinte Ergebnis, wo vorher jemand etwas erteilt hat — auf einem gehosteten Supabase-Projekt tut das die Plattform per Default-Privileges. Auf einer leeren Datenbank gibt es nichts zu entziehen, und danach eben auch kein `insert`. Behoben mit `20260825203000_spec15_table_grants_baseline.sql`, die das bestehende Modell ausschreibt statt es zu ändern (jede Zeile gegen `information_schema.role_table_grants` der Dev-Instanz abgeglichen). Die Migration ist am 26.08.2026 auch auf der Dev-Instanz nachgezogen worden — sie entzieht dort `references`/`trigger`/`truncate` von `anon`/`authenticated`, Rechte, die nie jemand entschieden hatte. Danach: 30 Dateien, 30 angewandte Migrationen, beide Seiten deckungsgleich.

→ **Verallgemeinert:** Ein Rechtemodell, das nur aus Entzügen besteht, ist kein Modell, sondern eine Differenz zu einer Umgebung, die man nicht kontrolliert. Gehört nach `learning.md`.

**Abweichung 2 — ein Test, den seit drei Wochen niemand mehr ausgeführt hat.** `Rechnung ... hat keine Position und kann nicht festgeschrieben werden`. Diesmal war das Schema unschuldig: `private.assert_invoice_totals` verhält sich auf der Dev-Instanz identisch (über `pg_proc.prosrc` gegengeprüft). `01-fundament.test.sql` stammt vom 26.07.2026, Spec 05 hat am 03.08.2026 „kein Beleg ohne Position" und „übergebene Summen müssen zu den Positionen passen" zur harten Regel gemacht. Der Test lief seitdem gegen **jede** Umgebung rot — nur ausgeführt hat ihn niemand mehr, weil er ein manuelles Skript war. Nachgezogen mit Positionen und expliziten Summen in benannter Parameter-Notation.

→ **Verallgemeinert:** Ein Verifikationsskript, das nur von Hand läuft, verifiziert nach seinem ersten Grün nichts mehr — es dokumentiert nur noch, was am Tag seiner Entstehung galt. Gehört nach `learning.md`.

**Falsche Annahme, klein aber teuer:** `tsc --noEmit` war lokal grün und in CI rot, mit sieben `TS2304: Cannot find name 'RouteContext'`. Der Check setzte stillschweigend voraus, dass `.next/types` von einem früheren `dev`/`build` herumliegt. `npm run typecheck` ruft jetzt `next typegen` davor auf. Dieselbe Klasse Fehler wie Abweichung 1: ein Prüfschritt, der von einem Zustand lebt, den er nicht selbst herstellt.

**Nicht erreicht:** Branch-Protection (Free-Plan + privates Repo → 403) und die Gegenprüfung von `.env.local.example` (Hook sperrt das Muster, keine Umgehung). Beide oben bei den Kriterien begründet, beide zur Wiedervorlage mit 16.

**Nicht gebraucht:** Der inszenierte rote Lauf. Drei echte rote Läufe haben denselben Nachweis geführt, mit besserem Beleg.
