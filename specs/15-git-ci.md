# 15 — Git, GitHub & CI

**Status:** ⏳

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
- [ ] Git-Repo initialisiert, Default-Branch `main`, Initial-Commit enthält den vollständigen aktuellen Stand; `git status` ist danach sauber.
- [ ] **Vor dem ersten Push** läuft ein Secret-Scan über den Arbeitsbaum **und** den Commit-Inhalt. Nachweis mit Ausgabe: `git ls-files` enthält weder `.env*` noch `.mcp.json` noch `.claude/settings.local.json`; kein Supabase-Key (`sb_`/JWT-artig), kein Service-Role-Key, kein Context7-Key in einer getrackten Datei — auch nicht in `.claude/`, `references/` oder `supabase/`.
- [ ] `.gitignore` deckt `.env*`, `.mcp.json`, `.claude/settings.local.json`, `node_modules`, `.next`, `*.tsbuildinfo`, `.vercel` ab (Bestand ist bereits korrekt — hier wird er **verifiziert**, nicht neu erfunden).
- [ ] `.env.local.example` existiert mit allen benötigten Variablennamen **ohne Werte** (aktuell: Supabase-URL + Publishable Key; Container-/Prod-Variablen kommen mit 16).
- [ ] GitHub-Repo ist **privat** angelegt und der Remote gesetzt; der Push ist erfolgt.

### Branch- & Merge-Regime
- [ ] Konvention dokumentiert (`rules/tech-stack.md` oder `CONTRIBUTING`-Abschnitt im README): Branch `spec/NN-<slug>` pro Arbeitspaket, Commit-Betreff `spec-NN: <was>`, ein PR pro Spec, Merge erst nach grüner CI.
- [ ] **Branch-Protection auf `main`**: direkte Pushes blockiert, PR erforderlich, die CI-Checks sind als **required** markiert. Nachweis: ein direkter Push auf `main` wird abgelehnt (Ausgabe zeigen).
- [ ] Ein realer Probe-PR (kleine Änderung) durchläuft den Weg: Branch → PR → CI grün → Merge → Branch gelöscht.

### CI-Pipeline
- [ ] Workflow `.github/workflows/ci.yml` läuft bei `pull_request` auf `main` und bei `push` auf `main`, mit npm-Cache und der Node-Version aus dem Projekt.
- [ ] Job **verify**: `npm ci` → `npm run typecheck` → `npm run lint` → `npm run build` → `npm test`. Jeder Schritt bricht die Pipeline.
- [ ] **Test-Runner:** Falls noch keiner existiert, richtet 15 **Vitest** samt `npm test` ein — begründet: 05, 12, 13 und 14 verlangen jeweils unit-getestete reine Funktionen (Steuer-Engine, Bucket-Ableitung, Pflichtangaben-Check, Inventar-Drift), und ohne gemeinsamen Runner bringt jede dieser Specs ihren eigenen mit. `rules/verification.md` wird um den Schritt `npm test` ergänzt.
- [ ] Job **db**: startet die Supabase-CLI lokal im Runner, wendet **alle** Migrationen aus `supabase/migrations/` auf eine leere Datenbank an und führt die SQL-Tests aus `supabase/tests/` aus (heute `01-fundament.test.sql`). Bricht bei jedem Fehler.
- [ ] **Reproduzierbarkeit nachgewiesen:** Der db-Job belegt, dass der über den MCP inkrementell gewachsene Stand aus den Repo-Dateien von Null erzeugbar ist (offener Punkt aus dem 01-Debrief). Weicht er ab, wird die Abweichung benannt und per Migration korrigiert — nicht weggerundet.
- [ ] Job-Rahmen **einvoice-fixtures** ist mit einem Kommentar angelegt, der auf 07 verweist, und läuft solange nicht (kein grüner Schein für ein Gate, das noch nichts prüft).
- [ ] Ein absichtlich gebrochener Commit (z. B. Typfehler) lässt die Pipeline **rot** werden und blockiert den Merge — mit Ausgabe belegt, nicht behauptet.
- [ ] Keine Secrets im Workflow: die CI braucht **keine** Supabase-Keys (lokale CLI-Instanz), also existiert auch kein Repository-Secret dafür.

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
_Nach Abschluss ausfüllen._ Was hat länger gedauert als gedacht, welche Annahme war falsch, was gehört daraus in `learning.md` oder `guidelines.md`?
