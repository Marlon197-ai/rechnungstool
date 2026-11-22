# Implementierungsplan

## Projekt
Web-App, die aus mehreren Eingabequellen (Formular, Datei-Import, später CRM) EN-16931-konforme E-Rechnungen erzeugt — ZUGFeRD (PDF/A-3 mit eingebettetem XML) und XRechnung (reines XML), validiert gegen das KOSIT-Prüftool. Dazu ein Dashboard über alle Rechnungen mit Zeitfiltern und eine separate Umsatz-Ansicht.

Architektonischer Kern: Die Eingabequelle ist von der Rechnungserzeugung entkoppelt. Jede Quelle liefert über einen Adapter dasselbe normalisierte `InvoiceDraft`; nur dieses geht in den Generator.

## Arbeitspakete

Schnitt und Reihenfolge beruhen auf den Findings aus `references/discovery.md` und den Entscheidungen 001–017 in `guidelines.md` (Phase 4, 23.07.2026). Jede Spec baut nur auf Specs mit kleinerer Nummer auf.

| # | Feature | Spec | Abhängigkeiten | Status |
|---|---------|------|----------------|--------|
| 01 | Datenbank-Fundament & GoBD-Trigger | `specs/01-datenbank-fundament.md` | — | ✅ |
| 02 | Auth & Mandanten-Bootstrap | `specs/02-auth-mandanten-bootstrap.md` | 01 | ✅ |
| 03 | App-Shell, Theme & Mandanten-Kontext | `specs/03-app-shell-theme.md` | 02 | ✅ |
| 04 | Verkäufer-Stammdaten | `specs/04-verkaeufer-stammdaten.md` | 03 | ✅ |
| 05 | InvoiceDraft & Rechnungs-Formular | `specs/05-invoicedraft-formular.md` | 04 | ✅ |
| 06 | E-Rechnung-Generator (CII + PDF/A-3b) | `specs/06-erechnung-generator.md` | 05 | ✅ |
| 07 | Validierungs-Container & Finalisierung | `specs/07-validierung-finalisierung.md` | 06 | ✅ (Review 04.08.2026: S1–S7 behoben; End-to-End-Lauf und Visual Loop am 05.08.2026 grün — offen bleibt nur der Container-Bau → 16) |
| 08 | Storno | `specs/08-storno.md` | 07 | ✅ (27.08.2026: End-to-End-Lauf gegen die laufende App grün, B2/B3/B4 und R1 gegen die echten Route Handler belegt; 28.08.2026 nachgezogen: `tests/storno.test.ts`, SQL-Test 08 in der CI, 401 statt 403 ohne Sitzung, Rate-Limit vor Grundprüfung) |
| 09 | Rechnungsliste, Detail & Export | `specs/09-rechnungsliste-export.md` | 07 | ✅ |
| 10 | Import-Pipeline (Worker, Extraktion, Parser) | `specs/10-import-pipeline.md` | 05, 03 | ✅ (Worker-E2E am Stück grün, 24./25.10.2026) |
| 11 | Import-Review (Split-View) | `specs/11-import-review.md` | 10, 05 | ✅ |
| 12 | Dashboard & Umsatz-Ansicht | `specs/12-dashboard-umsatz.md` | 09 | ✅ |
| 13 | Kleinunternehmer-Modus & PDF-Rechnung | `specs/13-kleinunternehmer-pdf.md` | 06, 07 | ✅ (Code vollständig, DB- und Erzeugungsseite am 13.08.2026 verifiziert, Befund B1 am 26.08.2026 behoben. 29.10.2026: `scripts/e2e-pdf-only.ts` gegen den lokalen Stack grün, zwei Testfälle geschärft, Detailansicht „ohne XML“ im Browser) |
| 14 | DSGVO Soft-Delete & Admin-Pfad | `specs/14-dsgvo-soft-delete.md` | 01 | ✅ (13.08.2026 gebaut und verifiziert: DB-Tests, E2E, Visual Loop, Prüfungszugriff geübt. 29.10.2026: `--apply`-Lauf lokal; dabei GoBD-Befund behoben — der Löschlauf merkte Originale von Eingangsbelegen vor. Migration für die Entwicklungsinstanz steht aus) |
| 15 | Git, GitHub & CI | `specs/15-git-ci.md` | — | ✅ (26.08.2026: Repo privat auf GitHub, CI in drei Jobs grün, Probe-PR #1 gemerged. Zwei Kriterien bewusst offen → 16: Branch-Protection ist im Free-Plan für private Repos gesperrt, `.env.local.example` fehlt. **Review 04.09.2026:** Secret-Scan nachgeholt und belegt; Härtungsbefunde S1–S5 am selben Tag behoben — Werkzeug-Versionen und Prüfsummen an einer Stelle, Workflow-`permissions`, SHA-gepinnte Actions; Validierungs-Container dabei erstmals gebaut) |
| 16 | Deployment (Vercel, Container, Prod-DB) | `specs/16-deployment.md` | 15, 07 | ⏸️ zurückgestellt |
| 17 | Eingangsrechnungen: Fundament (Modell, Tabellen, Status, RLS) | `specs/17-eingangsrechnungen-fundament.md` | 01, 10, 14, 15 | ✅ |
| 18 | Eingang: XRechnung (CII/UBL) & ZUGFeRD deterministisch einlesen | `specs/18-eingang-xml-einlesen.md` | 17, 07 | ✅ (02.10.2026: Code vollständig — Adapter CII/UBL/ZUGFeRD, Upload, Stufen, KoSIT, UI `/eingang`, SQL-Test 18 in CI; verifiziert per Unit/SQL/Pipeline-Durchlauf/Build. 29.10.2026: Visual Loop + Browser-E2E gegen den lokalen Stack, Einzelpreis mit Bezugsmenge und 415-Text korrigiert) |
| 19 | Eingang: PDF-Extraktion über den Worker + Review | `specs/19-eingang-pdf-extraktion.md` | 17, 10 (Worker-E2E), 11 | ✅ (02.10.2026, Teil 1: Extraktionskern — `extractWithProfile` schema-generisch, Eingangs-Schema, Prompt, Regel-Confidence, Tests. 21.10.2026: Fundament aus Task 5 — `source_snapshot`/`field_confidence`, Protokoll `incoming_invoice_edits`, RPC `save_incoming_review`, SQL-Test 19. 26.10.2026: Teil 2 verifiziert — Route zum Worker, Worker-Dispatch nach `kind`, Speichern mit eigener Lease, Review `/eingang/[id]/pruefen`, `scripts/e2e-incoming-worker.ts` 45/45, SQL-Test 19b. ZUGFeRD MINIMUM/BASIC WL ⏸️ zurückgestellt, bis dahin Variante A — guidelines 033) |
| 20 | Eingang: Pflichtangaben-, Rechen- & Duplikatprüfung | `specs/20-eingang-pruefungen.md` | 18, 13 (19 optional) | ✅ (03.10.2026: Code vollständig — Prüfstufe gespeichert nach KoSIT, Freigabe/Ablehnung/Quittieren, Listenfilter; verifiziert per Unit/SQL/Szenarien-Durchlauf/Build. 29.10.2026: Visual Loop + Browser-E2E mit fünf Prüfszenarien) |
| 21 | Eingang: Bestellungen (`PurchaseOrderSource`, CSV) & Abgleich | `specs/21-eingang-bestellabgleich.md` | 20 | ✅ (03.10.2026: Code vollständig — CSV-Import idempotent, Abgleich mit Toleranzen und Teilrechnungen, Bestellstatus abgeleitet, manuelle Zuordnung; verifiziert per Unit/SQL/Szenarien-Durchlauf gegen PostgREST/Build. 29.10.2026: Visual Loop + Browser-E2E; Auswahl nach manueller Zuordnung zeigte die alte Bestellung — behoben) |
| 22 | Eingang: DATEV-Export (Buchungsstapel + Belege) | `specs/22-eingang-datev-export.md` | 20, 09 (21 optional) | 🚧 (04.10.2026: formatunabhängiger Teil fertig — Einstellungen, Kontierung, Buchungszeilen, Paket, atomarer Exportlauf, UI; verifiziert per Unit/SQL/E2E. 16.10.2026: `extf.ts` und Steuerschlüssel nach offizieller DATEV-Quelle gebaut (PR #20). **Export bleibt gesperrt** (`reconciled`/`importVerified` = `false`), bis der Steuerberater die Steuerschlüssel abgestimmt hat und eine Import-Probe durchgelaufen ist — guidelines 030. 29.10.2026: Visual Loop erledigt, offen nur die befüllte Laufliste bis zum ersten echten Lauf. Probe-Werkzeug `tools/datev-probepaket.ts` und Runbook `references/runbooks/datev-importprobe.md` bereit — es fehlt eine Kanzlei für Abstimmung und Import-Probe) |
| 23 A | Angebote: Datenmodell und Übernahme in die Rechnung | `specs/23a-angebote-modell.md` | 05, 06, 07, 14 | ✅ (18.11.2026: verifiziert nach `rules/verification.md` — SQL-Test 25, E2E `scripts/e2e-quote-a.ts` inkl. KoSIT, Visual Loop Light/Dark) |
| 23 B | Angebote: PDF und Statusablauf | `specs/23b-angebote-pdf-status.md` | 23 A | ✅ (20.11.2026: verifiziert nach `rules/verification.md` — SQL-Test 26, E2E `scripts/e2e-quote-b.ts` inkl. veraPDF/KoSIT, Visual Loop Light/Dark) |
| 24 | Versand als Mail-Entwurf (.eml und mailto, Vorlagen, Versandprotokoll) | `specs/24-versand-mail-entwurf.md` | 07, 09, 13, 23 B | 🚧 (20.11.2026: gebaut, SQL-Test 27, E2E `scripts/e2e-mail-draft.ts`, Visual Loop grün — offen: Outlook-Prüfung) |
| 25 | Eingang: Rechnungen aus überwachtem Ordner (Worker, gemeinsamer Eingang mit dem Upload) | `specs/25-eingang-ordner-import.md` | 10, 18, 19, 20 | ✅ (22.11.2026: E2E 28/28, Visual Loop; guidelines 037) |

**Eingangsrechnungen (17–22, geplant 16.09.2026):** Erweiterung um eine Pipeline für eingehende Rechnungen — eigenes Modell nach guidelines 027. Nutzerentscheidungen: Bestellungen aus einer ERP-API (System offen → abstraktes `PurchaseOrderSource`, erste Implementierung CSV), Übergabe als DATEV-Export, E-Mail-Eingang später (nach 22, ggf. nach 16), Phase 1 nur XRechnung-XML, ZUGFeRD-PDF und normales PDF.

Specs werden **just-in-time** ausgeschrieben, kurz bevor das Paket dran ist — nur Spec 01 ist bereits voll detailliert (Phase-4-Entscheidung: ausführliche Specs veralten, bevor sie gebaut werden). Die Datei-Referenz oben existiert erst, sobald die Spec geschrieben ist.

## Status-Legende

| Symbol | Bedeutung |
|---|---|
| ⏳ | offen |
| 🚧 | in Arbeit |
| ✅ | fertig und nach `rules/verification.md` verifiziert |
| ⏸️ | zurückgestellt |

**Zurückgestellt (Teilpunkt):** In Spec 19 die Positionen für **ZUGFeRD MINIMUM/BASIC WL** — vollständige Entscheidung später, bis dahin gilt Variante A (Beleg aus der XML ohne Positionen, Warnung). Optionen und Anlass zur Wiederaufnahme: guidelines 033.

**Zurückgestellt:** Ausgesetzt ist nur noch **Spec 16 (Deployment)** — das Projekt wird zunächst nicht deployt (evtl. später). Deployment-bezogene Verweise in anderen Specs (z. B. „→ 15" in 06/07 für Container-Deployment, `includeFiles`, Env/Secrets in Produktion) zielen jetzt auf 16; lokale Verifikation ist davon unberührt. **Spec 15 (Git, GitHub & CI) ist ausdrücklich nicht mehr zurückgestellt** (guidelines 021): Versionskontrolle ist keine Deployment-Voraussetzung, und bis dahin liegt der Stand ungesichert lokal.

## Phasen-Fortschritt

| Phase | Inhalt | Status |
|---|---|---|
| 0 | Projekt-Skeleton (Next.js + Doku-Struktur) | ✅ |
| — | Supabase-Setup, UI-Theme, MCPs, Ollama (manuell) | ✅ (Status am 30.10.2026 nachgezogen — erledigt längst mit Spec 01–03 und Worker-E2E aus Spec 10) |
| 1 | Discovery — 4 parallele Recherchen → `references/discovery.md` | ✅ |
| 2 | Sparringssession auf Basis der Findings | ✅ |
| 3 | Live-Design-Exploration → `references/design-analysis.md` | ✅ |
| 4 | Arbeitspaket-Tabelle + nummerierte Specs | ✅ |
| 5 | Umsetzung pro Spec (Plan → Build → Check) | 🚧 |
