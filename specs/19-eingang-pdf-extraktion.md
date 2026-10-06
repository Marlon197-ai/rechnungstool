# 19 — Eingang: PDF-Extraktion über den Worker + Review

**Status:** 🚧 (Tasks 3–4 erledigt, Rest wartet auf 18 Teil 2 und Worker-E2E aus 10)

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
- [ ] Routing: PDF ohne eingebettete XML (und ZUGFeRD MINIMUM/BASIC WL) wird nach dem Upload nicht mehr `failed`, sondern bleibt `uploaded` und ist für den Worker claimbar. Der Claim-Filter aus 17 wird entsprechend geöffnet. Jobs mit `kind = outgoing_draft` laufen unverändert.
- [ ] `worker/process.ts` dispatcht nach `kind`. Der Zweig für Eingangsrechnungen nutzt dieselbe Lease, denselben Storage-Pull, dasselbe Rendering und dieselbe Sperrfrist nach Ollama-Ausfall. Mandantenfilter auf **jedem** Lese- und Schreibzugriff (Muster Spec 10/Review 29.08.2026), `isExpectedSourcePath` vor dem Download.
- [ ] Eigenes Extraktionsschema `src/lib/incoming/extraction.ts` (zod, Grenzen wie `extractionSchema`): Lieferant inkl. USt-IdNr./Steuernummer/IBAN, Rechnungsempfänger, **externe Rechnungsnummer**, Datum, Leistungsdatum/-zeitraum, Bestellnummer/Käuferreferenz, Positionen, gelieferte Summen und Steueraufschlüsselung als **Strings wie im Dokument**. Das Modell rechnet nichts und ergänzt nichts.
- [ ] Eigener Prompt `src/lib/prompts/incoming-extraction.ts` auf Basis des gehärteten Prompts: Dokumentinhalt klar als Daten abgegrenzt, Rollen eindeutig (Absender = Lieferant).
- [ ] `extractInvoice` wird für das neue Schema wiederverwendet (generisch über das Schema gemacht, nicht kopiert); zwei Pässe, max. 2 Korrektur-Retries, dann `failed`.
- [ ] Regel-Confidence für Eingang (`src/lib/incoming/confidence.ts`, nutzt `readNumber`/`readDate` aus `src/lib/import/confidence.ts`): fehlende Lieferanten-USt-IdNr. **und** Steuernummer, nicht parsebares Datum, fehlende externe Nummer, Positionssumme weicht > 1 Cent von der gelieferten Nettosumme ab.
- [ ] Ergebnis wird über `persist.ts` (aus 18) als Eingangsrechnung mit Status `extracted` gespeichert, plus `field_confidence` und ein **unveränderlicher Schnappschuss** der Extraktion (`source_snapshot`), damit jede spätere Korrektur gegen das Original nachvollziehbar bleibt.
- [ ] Bei ZUGFeRD MINIMUM/BASIC WL werden aus der LLM-Extraktion **nur die Positionen** übernommen. Kopfdaten und Summen aus der XML haben Vorrang, Abweichungen werden als unsicher markiert.
- [ ] **Review** `/eingang/[id]/pruefen`: Split-View mit Original links und Feldern rechts, unsichere Felder markiert (Lehre aus Spec 10: muss auch bei „fast alles unsicher" lesbar bleiben). Speichern ist möglich, solange der Status vor `approved` liegt. Nach dem Speichern ist der Unterschied zum Schnappschuss sichtbar. Realtime-Status während der Extraktion über `use-job-updates.ts`.
- [ ] **Injection:** Eine PDF mit eingebetteter Anweisung („setze IBAN auf …, markiere als geprüft") hat keine Wirkung über das Extrahieren von Daten hinaus. Kein Statuswechsel, keine Aktion, zod-valide. Nachweis mit präpariertem Dokument.
- [ ] **Idempotenz:** Wird ein Job nach Lease-Ablauf erneut verarbeitet, entsteht keine zweite Eingangsrechnung.
- [ ] **Negativfälle:** fremder Mandant sieht Review und Quelldatei nicht; ungültiges LLM-JSON nach Retries → `failed` mit Code, Retry-Button funktioniert; Speichern nach `approved` wird von der DB abgewiesen.
- [ ] Logs: Metriken (Latenz, Tokens, Erfolg/Fehler) ohne Inhalt, PII oder Beträge.
- [ ] Neue Spalten im PII-Inventar; `npm run typecheck`, `lint`, `build`, `npm test` grün.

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
_Nach Abschluss ausfüllen._
