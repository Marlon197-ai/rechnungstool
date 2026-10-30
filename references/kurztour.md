# Kurztour

Ein Rundgang durch die App in zehn Minuten: was sie tut, wo der Code dafür liegt und wie man sie lokal startet. Verbindlich sind weiter `rules/` und `guidelines.md` — diese Seite verweist nur dorthin.

## Zwei Richtungen

| | Ausgang (eigene Rechnungen) | Eingang (Rechnungen von Lieferanten) |
|---|---|---|
| Ziel | EN-16931-konforme E-Rechnung erzeugen | Beleg einlesen, prüfen, an die Buchhaltung geben |
| Zwischenform | `InvoiceDraft` (`src/lib/invoice/draft/schema.ts`) | `IncomingInvoice` (`src/lib/incoming/schema.ts`) |
| Code | `src/lib/invoice/`, `src/lib/import/` | `src/lib/incoming/` |
| Seiten | `/rechnungen`, `/import`, `/dashboard`, `/umsatz` | `/eingang`, `/eingang/bestellungen`, `/eingang/export` |

Die beiden Modelle bleiben getrennt — eine Eingangsrechnung wird nie zu einem `InvoiceDraft` (guidelines 027).

## Ausgang: vom Entwurf zur E-Rechnung

1. **Stammdaten** (`/stammdaten`): Verkäuferdaten, Steuernummer, Bankverbindung, optional Kleinunternehmer-Modus.
2. **Entwurf anlegen**, auf einem von zwei Wegen:
   - **Formular** (`/rechnungen/neu`) → Formular-Adapter `src/lib/invoice/adapters/form.ts`.
   - **Datei-Import** (`/import`): Markdown nach festem Template wird deterministisch geparst (`src/lib/import/markdown`), PDFs gehen an den lokalen **Worker** (`worker/`), der mit Ollama extrahiert. Beides endet im **Pflicht-Review** `/import/[jobId]` (Quelle links, Felder rechts) und über den Datei-Adapter `src/lib/invoice/adapters/file.ts` im `InvoiceDraft`.
3. **Rechnen**: Summen und Steuer deterministisch mit Decimal in `src/lib/invoice/tax` — nie im Modell.
4. **Finalisieren** (`/rechnungen/[id]/finalisieren`): `src/lib/invoice/generate` erzeugt CII-XML (XRechnung) bzw. PDF/A-3b mit eingebettetem XML (ZUGFeRD). Danach prüfen KoSIT und veraPDF (`src/lib/validation`; lokal aus `tools/bin/`, sonst über den Container in `validator/`). Erst dann vergibt die DB lückenlos die Nummer und friert die Rechnung ein.
5. **Korrigieren** nur per **Storno** (`/rechnungen/[id]/stornieren`, Belegart 384) und Neuausstellung.
6. **Auswerten**: Liste und Export (`/rechnungen`), Dashboard, Umsatz-Chart.

Status einer Rechnung: `draft` → `finalized` → ggf. `cancelled`. Die Unveränderbarkeit erzwingen Trigger in der DB (`supabase/migrations/…_fundament.sql`), nicht die UI.

## Eingang: vom Beleg zum DATEV-Export

1. **Hochladen** (`/eingang`). Der Weg hängt vom Format ab:
   - XRechnung CII/UBL und ZUGFeRD → deterministische Adapter `src/lib/incoming/adapters/{cii,ubl,zugferd}.ts`.
   - Normales PDF → Extraktion über den Worker (`adapters/llm.ts`), danach Review `/eingang/[id]/pruefen`.
2. **Prüfen**: KoSIT (`src/lib/incoming/validation.ts`), dann Pflichtangaben, Rechenprüfung und Duplikate (`src/lib/incoming/checks`).
3. **Bestellabgleich** (`/eingang/bestellungen`): Bestellungen über `PurchaseOrderSource`, bisher per CSV (`src/lib/incoming/po-source`); Abgleich mit Toleranzen in `match.ts`.
4. **Freigeben oder ablehnen**, dann **DATEV-Export** (`/eingang/export`, Code in `src/lib/incoming/datev`): Buchungsstapel im EXTF-Format plus Belege als ZIP.

Status eines Eingangsbelegs: Eingegangen → Eingelesen → Geprüft / Zu prüfen → Freigegeben → Exportiert, oder Abgelehnt (`src/lib/incoming/labels.ts`).

> **Der DATEV-Export ist gesperrt**, bis eine Kanzlei die Steuerschlüssel abgestimmt hat und eine Import-Probe durchgelaufen ist (guidelines 030). Ablauf: `references/runbooks/datev-importprobe.md`, Probe-Paket: `tools/datev-probepaket.ts`.

## Querschnitt

| Thema | Wo |
|---|---|
| Mandanten, RLS, GoBD-Trigger | `supabase/migrations/`, SQL-Tests in `supabase/tests/` |
| Gate-Secrets (`finalize`, `incoming_checks`) | `README.md` → Abschnitt „Loslegen“ |
| DSGVO-Löschung und Prüfungszugriff | `/konto/loeschung`, `tools/purge-storage.ts`, `references/runbooks/` |
| Worker (Pull-Prinzip, kein offener Port) | `worker/index.ts`, guidelines 005 und 008 |
| Regeln für Beträge, Formate, Nummernkreis | `rules/invoicing.md` |
| Regeln für Upload, LLM, Logging, Secrets | `rules/security.md` |

## Lokal starten

```bash
npx supabase start                  # lokaler Stack (Docker)
npx tsx scripts/setup-local-e2e.ts  # Testkonten anlegen
npm run dev                         # App auf http://localhost:3000
npm run worker                      # nur für PDF-Import, braucht Ollama
```

Ohne gesetzte Gate-Secrets in App **und** DB lässt sich nichts finalisieren und kein Eingangsbeleg prüfen — siehe `README.md`.

## Prüfen

| Ebene | Befehl |
|---|---|
| Typen, Lint, Unit-Tests | `npm run typecheck`, `npm run lint`, `npm test` |
| E-Rechnungs-Fixtures gegen KoSIT/veraPDF | `npm run fixtures && npm run validate` |
| Durchläufe gegen die laufende App | `npx tsx scripts/e2e-*.ts` |
| CI auf jedem PR gegen `main` | Jobs `verify`, `db`, `einvoice-fixtures` (`.github/workflows/ci.yml`) |

Was „fertig“ heißt, steht in `rules/verification.md`.

## Wo weiterlesen

`implementierungsplan.md` (Status aller Specs) → `specs/NN-*.md` (Details pro Feature) → `guidelines.md` (warum es so gebaut ist).
