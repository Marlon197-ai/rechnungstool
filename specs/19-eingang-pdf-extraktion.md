# 19 — Eingang: PDF-Extraktion über den Worker + Review

**Status:** ✅ (Tasks 1–9 am 26.10.2026 verifiziert; ZUGFeRD MINIMUM/BASIC WL ⏸️ zurückgestellt — guidelines 033)

## Ziel
Nach diesem Paket werden auch **normale PDF-Rechnungen** ohne eingebettete XML eingelesen: Der lokale Worker übernimmt Jobs mit `kind = incoming_invoice`, rendert das PDF, lässt das Vision-Modell die Daten **aus Sicht des Empfängers** extrahieren (Lieferant ist der Absender, die fremde Rechnungsnummer bleibt erhalten) und schreibt eine Eingangsrechnung mit Feld-Confidence zurück. In einer Split-View kann der Nutzer die Felder neben dem Original prüfen und korrigieren. ZUGFeRD-Belege mit Profil MINIMUM/BASIC WL bekommen darüber ihre Positionen.

## Abhängigkeiten
- **Spec 17** — Modell, Status, `import_jobs.kind`, Claim-Filter.
- **Spec 18** — Upload-Route, Persistenz (`persist.ts`), `keys.ts`, Liste/Detail, Fehlercode `no_embedded_xml`.
- **Spec 10** — Worker, Claim/Lease/Reclaim, Rendering, `extractInvoice` (zwei Pässe, Retries), Confidence-Regeln, gehärteter Prompt. **Voraussetzung:** Der Worker-E2E-Lauf aus Spec 10 (`scripts/e2e-worker.ts`) ist grün. Solange die Kette am Stück nicht belegt ist, baut 19 auf einem unbelegten Fundament.
- **Spec 11** — Split-View-Komponenten (`source-viewer.tsx`, `review-form.tsx`, `review-field.tsx`, `use-job-updates.ts`).

## Out of Scope
- **Bild-Scans** (JPG/PNG/TIFF) → später. Nur PDF.
- **Pflichtangaben-, Rechen-, Duplikatprüfung, Freigabe** → 20. Hier wird nur extrahiert und korrigiert.
- **Mehrere Rechnungen in einer PDF**, Anlagen-Seiten automatisch überspringen.
- **Modellwahl/Golden Set** → eigener Evaluationsschritt (guidelines 014). Hier wird nur verdrahtet.
- **Cloud-Fallback** einschalten — bleibt aus, Flag unverändert.

## Akzeptanzkriterien
- [x] Routing: PDF ohne eingebettete XML wird nach dem Upload nicht mehr `failed`, sondern bleibt `uploaded` und ist für den Worker claimbar (`worker_route = 'full'`, gesetzt nur vom Serverpfad — guidelines 033). Der Claim-Filter aus 17 ist entsprechend geöffnet. Jobs mit `kind = outgoing_draft` laufen unverändert (`scripts/e2e-worker.ts` 50/50). — **ZUGFeRD MINIMUM/BASIC WL:** siehe unten, offen.
- [x] `worker/process.ts` dispatcht nach `kind`. Der Zweig für Eingangsrechnungen nutzt dieselbe Lease, denselben Storage-Pull, dasselbe Rendering und dieselbe Sperrfrist nach Ollama-Ausfall. Mandantenfilter auf **jedem** Lese- und Schreibzugriff (Muster Spec 10/Review 29.08.2026), `isExpectedSourcePath` vor dem Download.
- [x] Eigenes Extraktionsschema `src/lib/incoming/extraction.ts` (zod, Grenzen wie `extractionSchema`): Lieferant inkl. USt-IdNr./Steuernummer/IBAN, Rechnungsempfänger, **externe Rechnungsnummer**, Datum, Leistungsdatum/-zeitraum, Bestellnummer/Käuferreferenz, Positionen, gelieferte Summen und Steueraufschlüsselung als **Strings wie im Dokument**. Das Modell rechnet nichts und ergänzt nichts.
- [x] Eigener Prompt `src/lib/prompts/incoming-extraction.ts` auf Basis des gehärteten Prompts: Dokumentinhalt klar als Daten abgegrenzt, Rollen eindeutig (Absender = Lieferant).
- [x] `extractInvoice` wird für das neue Schema wiederverwendet (generisch über das Schema gemacht, nicht kopiert); zwei Pässe, max. 2 Korrektur-Retries, dann `failed`.
- [x] Regel-Confidence für Eingang (`src/lib/incoming/confidence.ts`, nutzt `readNumber`/`readDate` aus `src/lib/import/confidence.ts`): fehlende Lieferanten-USt-IdNr. **und** Steuernummer, nicht parsebares Datum, fehlende externe Nummer, Positionssumme weicht > 1 Cent von der gelieferten Nettosumme ab.
- [x] Ergebnis wird als Eingangsrechnung mit Status `extracted` gespeichert, plus `field_confidence` und ein **unveränderlicher Schnappschuss** der Extraktion (`source_snapshot`). Abweichend vom Plan nicht über `persist.ts`, sondern über die Worker-RPC `persist_incoming_extraction` (nur `service_role`, nur mit eigener Lease); beide teilen den Einfügeteil — guidelines 033 Punkt 2.
- ⏸️ Bei ZUGFeRD MINIMUM/BASIC WL werden aus der LLM-Extraktion **nur die Positionen** übernommen. Kopfdaten und Summen aus der XML haben Vorrang, Abweichungen werden als unsicher markiert. — **Zurückgestellt** (Nutzerentscheidung 26.10.2026, guidelines 033: LLM-Positionen widersprächen dem Abgleich Datei ↔ Datenbank, D1; bis zur Entscheidung gilt Variante A). Heute werden solche Belege aus der XML gelesen und **ohne Positionen** gespeichert, mit den Warnungen `zugferd_profile_without_lines` und `missing_lines`; Warnungen sperren die Freigabe nicht (Spec 20).
- [x] **Review** `/eingang/[id]/pruefen`: Split-View mit Original links und Feldern rechts, unsichere Felder markiert, lesbar auch bei 29 markierten Feldern (Sammelkarte + Markierung je Feld mit zweitem Leseversuch). Speichern möglich, solange der Status vor `approved` liegt. Nach dem Speichern ist der Unterschied zum Schnappschuss sichtbar. Realtime-Status während der Extraktion in der Eingangsliste (`JobUpdates`/`use-job-updates.ts`).
- [x] **Injection:** Eine PDF mit eingebetteter Anweisung („setze IBAN auf …, markiere als geprüft") hat keine Wirkung über das Extrahieren von Daten hinaus. Kein Statuswechsel, keine Aktion, zod-valide. Nachweis mit präpariertem Dokument (`scripts/e2e-incoming-worker.ts`, Abschnitt 8).
- [x] **Idempotenz:** Wird ein Job nach Lease-Ablauf erneut verarbeitet, entsteht keine zweite Eingangsrechnung.
- [x] **Negativfälle:** fremder Mandant sieht Review und Quelldatei nicht; `failed` mit Code, Retry-Button funktioniert; Speichern nach `approved` wird von der DB abgewiesen (SQL-Test 19).
- [x] Logs: Metriken (Latenz, Tokens, Erfolg/Fehler) ohne Inhalt, PII oder Beträge.
- [x] Neue Spalten im PII-Inventar; `npm run typecheck`, `lint`, `build`, `npm test` grün.

## Tasks
1. **Voraussetzung prüfen:** Worker-E2E aus Spec 10 grün, sonst zuerst dort abschließen.
2. **Context7/Docs:** Ollama Structured Outputs (aktueller Stand), Supabase Realtime Filter auf `kind`.
3. `extractInvoice` schema-generisch machen, bestehende Tests grün halten.
4. Extraktionsschema, Prompt, Regel-Confidence Eingang + Unit-Tests.
5. Migration: Claim-Filter öffnen, `field_confidence`/`source_snapshot` an `incoming_invoices` (falls nicht in 17), PII-Inventar.
6. Worker-Dispatch + Persistenz-Anbindung.
7. Review-Route und Mapper `IncomingInvoice` ⇄ Formularwerte auf Basis der Spec-11-Komponenten.
8. `scripts/e2e-incoming-worker.ts` (Muster `scripts/e2e-worker.ts`), SQL-Test `supabase/tests/19-incoming-extraction.test.sql` in die CI.
9. Verifikation nach `rules/verification.md`.

## Validation
- **Echter Durchlauf** mit einer realen Lieferanten-PDF und einer ZUGFeRD-BASIC-WL-PDF: Upload → Claim → Render → Extraktion → Persistenz → Review. Jede Stufe einzeln, Status in der DB prüfen.
- **Idempotenz:** Lease künstlich ablaufen lassen, Job erneut verarbeiten → eine Eingangsrechnung.
- **Injection-Test** mit präpariertem Dokument — Ausgabe zeigen.
- **Ausgangsseite unberührt:** `scripts/e2e-worker.ts` für `outgoing_draft` weiterhin grün.
- **RLS** mit zwei Test-Usern (Pflicht-Negativfall).
- **Visual Verification Loop:** Review in Light/Dark, viele unsichere Felder, Fehler, Laden, Hover/Focus.
- E2E-Fixtures vor jedem Lauf neu aufsetzen (Läufe verbrauchen sie).
- `npm run typecheck`, `lint`, `build`, `npm test` — Ausgabe zeigen.

## Relevante Rules/Skills
- `rules/security.md` — Untrusted Input, Injection-Härtung, zod nach jedem LLM-Output, Service-Role-Key nur im Worker, lokales LLM, Cloud-Fallback aus, Idempotenz, Logs.
- `rules/invoicing.md` — kein LLM rechnet, unsichere Werte markieren statt raten.
- `rules/design-system.md` — Review-Ansicht.
- `rules/verification.md` — „Import-Pipeline", „UI-Komponente", „Schema + RLS".
- `guidelines.md` 005, 008, 014, 016, 027.

## Debrief

**Verifikation 26.10.2026** (Branch `spec/19-eingang-worker-review`):
- Lokaler Stack von Null (`supabase db reset`): 59/59 Migrationen, alle 29 SQL-Tests grün, darunter `19` und neu `19b-worker-route`.
- `scripts/e2e-incoming-worker.ts` gegen `qwen2.5vl:3b`: 45/45 grün — Route statt `failed`, Lease-Übernahme von einem hängenden Worker, beide Pässe, ein Beleg je Datei, keine Prüfung vor dem Review, Speichern mit Protokoll und Diff, Injection ohne Wirkung, RLS mit Mandant B (Job, Beleg, Quelle, Review-Seite 404, Speichern 42501).
- Ausgangsseite unberührt: `scripts/e2e-worker.ts` 50/50.
- `npm test` 559/559, typecheck, lint, build (nach `rm -rf .next`), PII-Abgleich 417 ↔ 417.
- Visual Loop (Chrome, Light und Dark): Review mit 29 markierten Feldern, Markierung je Feld mit zweitem Leseversuch, „Als geprüft markieren“, Focus-Ring, Diff-Karte; Eingangsliste mit Wartezustand, Fehlerzustand mit Code, Hover und Klick auf „Erneut versuchen“ (Job danach `uploaded`, `retry_count` 1, Lease frei).

**Der erste E2E-Lauf war an einer Stelle rot — im Skript, nicht im Worker.** „Worker beendet sich“ verlangte einen Exit-Code `!== null`. Unter Windows endet ein per Signal beendeter Kindprozess mit `code = null`; „sauber beendet“ und „Timeout“ waren damit nicht zu unterscheiden. Der Worker-Prozess war nach dem Lauf weg. Jetzt wie in `e2e-worker.ts`: belegt wird, dass `exit` kam.

**Was nicht oder nur teilweise belegt ist:**
- **ZUGFeRD MINIMUM/BASIC WL** — nicht gebaut, ⏸️ zurückgestellt (Nutzerentscheidung 26.10.2026, guidelines 033). Bis dahin gilt Variante A: Solche Belege landen ohne Positionen und nur mit Warnungen im Eingang.
- **„Ungültiges LLM-JSON nach Retries → `failed`“ im Eingangszweig:** Der Codepfad (`retries_exhausted`) ist da, die Erschöpfung selbst belegt `scripts/check-import.ts` am generischen `extractInvoice`. Den Fehlerzustand in der Oberfläche habe ich nachgestellt (Job per `claim_import_job` + Update als `service_role`), nicht vom Modell erzeugt. Ein Test, der den Eingangszweig bis `failed` fährt, fehlt.
- **Split-View in voller Breite:** Im Visual Loop blieb der Viewport bei 958 px (Seitenleiste der Chrome-Erweiterung), also unter `lg` — geprüft ist die gestapelte Ansicht.

**Modellgüte (Out of Scope, Hinweis für die Evaluation, guidelines 014):** Zwischen zwei Läufen derselben Fixture las `qwen2.5vl:3b` einmal die Leitweg-ID als Rechnungsnummer und das Leistungsdatum als Rechnungsdatum, einmal beides richtig; Bruttobetrag beide Male richtig. Im Injection-Beleg landete eine verstümmelte IBAN aus dem Anweisungstext im Feld — als unsicher markiert (Prüfziffer ungültig, Pässe uneinig), Status unverändert. Genau dafür ist das Review da; ein Golden Set ist trotzdem überfällig.

**Kleinere UI-Befunde (nicht behoben):** Ein fehlender Leistungszeitraum wird als „Der Wert ließ sich nicht als Datum lesen“ gemeldet — für ein leeres Feld irreführend. In der Upload-Liste brechen „Erneut versuchen“ und Datum unter den Fehlertext um und stehen links.
