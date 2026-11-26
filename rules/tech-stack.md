# Tech-Stack

## Stack
Next.js 16 (App Router, Turbopack) · React 19 · TypeScript strict · Tailwind CSS v4 · shadcn/ui + Lucide Icons · Supabase (EU-Region: PostgreSQL, RLS, Auth, Storage, Realtime) · lokales LLM via Ollama (nur Datei-Import) · Vercel · npm

Standalone Next.js-App, **kein Turborepo im MVP** — Umzug ins Monorepo erst, wenn die Mobile-Phase startet.

## Commands

```bash
npm run dev                        # Dev-Server, http://localhost:3000
npm run build                      # Produktions-Build
npm run typecheck                  # tsc --noEmit
npm run lint
npm test                           # Vitest, reine Funktionen (tests/, src/**/*.test.ts)

npx shadcn@latest add <component>  # UI-Komponente hinzufügen

supabase gen types typescript --project-id <id> > src/lib/supabase/types.ts

ollama pull <model>                # Extraktions-Modell laden
ollama serve                       # Endpoint starten (nur intern erreichbar)

BU_CDP_URL=http://127.0.0.1:9222 BH_OWNER=main browser-harness   # Visual Verification (Automations-Chrome, nur lokal)
```

Browser Harness läuft nur gegen ein eigenes Chrome-Profil (`--remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --user-data-dir=<eigener Ordner>`), nie gegen das persönliche Profil. `BROWSER_USE_OFFLINE=1` bleibt gesetzt (stoppt Feedback-Versand, der sonst trotz abgeschalteter Telemetrie läuft); kein `BROWSER_USE_API_KEY`, keine Cloud-Browser — die Seiten enthalten PII und Beträge.

## MCPs
- **Supabase MCP** (`--scope project`, full-access) — Schema, Migrationen, RLS-Policies, Typgenerierung.
- **Context7 MCP** — aktuelle Docs. Bei API-, Format- oder Versionsdetails **immer erst Docs holen**, nie aus dem Gedächtnis ableiten. Gilt besonders für Supabase, Next.js 16 und XRechnung/ZUGFeRD.

## Ordnerstruktur

```
src/
  app/                    Routes, Layouts, Server Actions
    globals.css           Theme-Tokens — Single Source of Truth für Farben
  components/             UI-Komponenten (ui/ = shadcn, Rest fachlich)
  lib/
    supabase/             Client, Server-Client, Middleware, generierte Types
    llm/
      ollama-client.ts    Lokaler Endpoint, server-side only
      cloud-fallback.ts   Optional, standardmäßig deaktiviert
    invoice/
      adapters/           Formular-, Datei-, (später) CRM-Adapter → InvoiceDraft
      draft/              InvoiceDraft-Schema und -Typen
      generate/           ZUGFeRD- und XRechnung-Erzeugung, KOSIT-Validierung
      tax/                Steuer- und Summenberechnung (Decimal)
    prompts/              Extraktions-Prompts
rules/                    Verbindliche Regeln
specs/                    Eine nummerierte Spec pro Feature
references/               Discovery, Design-Analyse, Kickoff
  pii-inventar.md         Klassifikation jeder Spalte (Spec 14)
  runbooks/               Manuelle Betriebsabläufe, versioniert
tools/                    Werkzeuge außerhalb des App-Pfads — hier darf der
                          Service-Role-Key vorkommen, in src/ nie
supabase/
  migrations/             Angewandte Migrationen, eine Datei je Version
  tests/                  Ausführbare Validierungs-Skripte (execute_sql)
scripts/                  Prüf- und E2E-Skripte (npx tsx)
tests/                    Vitest-Tests für reine Funktionen
.github/workflows/ci.yml  Pipeline: verify · db · einvoice-fixtures
```

## Git, Branches und Pull Requests
Seit Spec 15 steht das Projekt unter Versionskontrolle; `main` ist der Default-Branch und **geschützt** — direkte Pushes sind blockiert.

```
Branch    spec/NN-<slug>        z. B. spec/16-deployment
Commit    spec-NN: <was>        z. B. spec-15: db-Job auf .nvmrc umgestellt
PR        einer pro Spec, Titel wie der Commit-Betreff
Merge     erst bei grüner CI, danach Branch löschen
```

Ein Arbeitspaket = ein Branch = ein PR. Der Merge hängt an der Pipeline, nicht an Disziplin: `verify`, `db` und `einvoice-fixtures` sind als **required checks** auf `main` gesetzt. Es gibt bewusst **keine** lokalen Pre-Commit-Hooks — die ließen sich mit `--no-verify` umgehen, die CI nicht.

Was die drei Jobs prüfen, steht in `.github/workflows/ci.yml`; sie sind die maschinelle Fassung von `rules/verification.md`. Lokal wird trotzdem geprüft, weil ein roter PR die langsamere Rückmeldung ist.

## Environment
Alles in `.env` (gitignored, Vorlage: `.env.local.example`). Secrets sind **ausschließlich server-side** — kein Key mit `NEXT_PUBLIC_`-Präfix, der keiner sein darf. Der Service-Role-Key gehört nie in den App-Code, sondern nur in `.env.worker` (`rules/security.md`).

## Next.js 16
Vor dem Schreiben von Code den passenden Guide in `node_modules/next/dist/docs/` lesen — APIs und Konventionen weichen von älterem Wissen ab. Deprecation-Hinweise beachten.
