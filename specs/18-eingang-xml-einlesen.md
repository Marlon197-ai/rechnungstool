# 18 — Eingang: XRechnung & ZUGFeRD deterministisch einlesen

**Status:** ⏳

## Ziel
Nach diesem Paket kann ein Nutzer eine eingehende **XRechnung** (CII oder UBL, reines XML) oder eine **ZUGFeRD-/Factur-X-PDF** hochladen. Die Datei wird **ohne LLM** geparst, über einen Adapter in `IncomingInvoice` überführt, gegen das KoSIT-Prüftool validiert und als Eingangsrechnung mit Status `extracted` gespeichert. Eine schlichte Liste unter `/eingang` und eine Detailansicht zeigen das Ergebnis samt Validierungsbefunden an — nur lesend.

## Abhängigkeiten
- **Spec 17** — `IncomingInvoice`, Tabellen, `import_jobs.kind`, Status, Befund-Tabelle, Unique-Index auf `file_sha256`.
- **Spec 07** — Validierungs-Container (`validator/`, `src/lib/validation/http.ts`).
- **Spec 10** — Upload-Muster (`src/app/api/imports/route.ts`, `detectFileType`, `sanitizeFilename`, `sourcePath`, `isExpectedSourcePath`), Stage-Muster „eine Stufe pro Request" (guidelines 003).
- **Spec 06** — `extractEmbeddedXml` in `src/lib/invoice/generate/pdf/pdfa.ts`; eigene generierte ZUGFeRD-PDFs dienen als Fixtures.
- **Spec 03** — Shell und Navigation für `/eingang`.

## Out of Scope
- **PDF ohne eingebettete XML** und ZUGFeRD-Profile ohne Positionsdaten über das LLM → 19. Hier enden sie mit einem klaren Fehlercode.
- **Korrigieren von Feldern**, Review-Split-View → 19.
- **Pflichtangaben-, Rechen- und Duplikatprüfung** (außer exakt gleicher Datei), Freigabe/Ablehnung → 20.
- **Bestellabgleich** → 21, **DATEV** → 22, **E-Mail-Eingang** → später.
- **Bild-Scans**, ZIP-Archive mit mehreren Belegen, mehrere Rechnungen in einer XML.
- **Andere Syntaxen** (EDIFACT, ältere ZUGFeRD-1.0-Namespaces). Werden erkannt und mit Fehlercode abgelehnt.

## Akzeptanzkriterien
- [ ] **Upload** über eine eigene Route `src/app/api/incoming/route.ts` (Session, Rate-Limit, Größenlimit, sanitisierter Dateiname), Job mit `kind = incoming_invoice`. Erlaubt sind PDF und XML, erkannt **am Inhalt**: XML nur mit Root `rsm:CrossIndustryInvoice` (CII) oder UBL `Invoice`/`CreditNote` im jeweiligen OASIS-Namespace. `.docx`, `.exe`, Markdown, beliebiges anderes XML → 415 mit Fehlercode.
- [ ] Enum `import_file_type` um `xml` erweitert; `sourcePath`/`isExpectedSourcePath` und der DB-Pfad-Guard (`spec10_source_path_guard`) kennen die Endung. Der Spec-10-SQL-Test bleibt grün.
- [ ] **Exakt gleiche Datei:** sha256 wird beim Upload berechnet; existiert im Mandanten bereits eine Eingangsrechnung mit diesem Hash → 409 mit Verweis auf den vorhandenen Beleg, keine zweite Zeile, keine zweite Storage-Datei.
- [x] **XML-Härtung:** Ein Dokument mit `<!DOCTYPE` wird **vor** dem Parsen abgewiesen (XRechnung braucht keine DTD). Das schließt XXE und Entity-Expansion („Billion Laughs") ohne Abhängigkeit von Parser-Defaults aus. Zusätzlich setzt der Parser (`fast-xml-parser`, MIT, von devDependency nach `dependencies`) Entity-Verarbeitung explizit aus. Beides ist mit präparierten Dateien belegt. **Erledigt am 20.09.2026** (`src/lib/incoming/xml/detect.ts`, `parse.ts`, 26 Tests): DOCTYPE und `<!ENTITY` werden **textuell vor** dem Parser abgewiesen — unabhängig von Parser-Optionen; der Parser setzt `processEntities: false` zusätzlich. Gegenprobe: ohne die Sperre fallen 3 Tests (XXE, Billion Laughs, Schreibweisen). Zusätzlich abgewiesen wird **UTF-16**, weil dort `<!DOCTYPE` byteweise nicht als Text auffindbar wäre.
- [ ] **Adapter** `src/lib/incoming/adapters/cii.ts`, `ubl.ts`, `zugferd.ts`: reine Normalisierung → `IncomingInvoice`, werfen nie, liefern `{ ok: true, invoice } | { ok: false, code }`. Beträge bleiben Strings, nie `Number`. Rechnungsart 380/381/384 wird übernommen, Gutschriften werden nicht umgedreht.
- [ ] **ZUGFeRD:** `extractEmbeddedXml` probiert die spezifizierten Anhangsnamen (Liste per Doku belegt, u. a. `factur-x.xml`, `zugferd-invoice.xml`, `xrechnung.xml`). Das Profil wird aus `GuidelineSpecifiedDocumentContextParameter` gelesen. Profile **MINIMUM** und **BASIC WL** liefern keine Positionen: Kopfdaten werden übernommen, der Beleg bekommt einen `validation`-Befund (`warning`, Code `zugferd_profile_without_lines`), die Positionsextraktion folgt in 19. PDF ohne eingebettete XML → Job `failed`, Code `no_embedded_xml` (19 leitet diese Fälle an den Worker).
- [ ] **Stage** `src/app/api/incoming/[id]/advance/route.ts` (Muster Markdown-Stage aus Spec 10): parsen → Adapter → zod → Lieferant per `supplier_key` anlegen oder wiederverwenden → Eingangsrechnung + Positionen schreiben → Status `extracted`, `import_jobs.incoming_invoice_id` gesetzt. **Idempotent:** zweiter Aufruf erzeugt keine zweite Rechnung, keine doppelten Positionen und keinen zweiten Lieferanten.
- [x] **Schlüsselbildung** — beide Funktionen stehen seit Spec 17 in `src/lib/incoming/schema.ts` (kein eigenes `keys.ts`: die Spalten entstehen dort, und eine Spalte ohne ihre Funktion wäre eine Einladung, sie unterschiedlich zu befüllen). `normalizeExternalNumber()` ist unverändert. `supplierKey()` ist am 20.09.2026 auf die Kette **USt-IdNr. → Steuernummer (nur Ziffern) → IBAN → Firmierung** erweitert worden. **Abweichung vom ursprünglichen Text dieser Spec, bewusst und entschieden:** Dort endete die Kette bei `null`. Das ist nicht speicherbar — `suppliers.supplier_key` ist `not null` und trägt den Unique-Index `(organization_id, supplier_key)` (Spec 17). Der Namensfallback bleibt deshalb das letzte Glied. Unit-getestet (`tests/incoming-schema.test.ts`), 20 baut darauf auf.
- [ ] **KoSIT:** Jede eingelesene XML (auch die eingebettete) geht durch den Validierungs-Container. Fehler werden als `validation`-Befunde (`error`) mit Regel-ID gespeichert, **nicht** blockierend — der Beleg bleibt `extracted`. Ist der Container nicht erreichbar, gibt es einen `validation`-Befund `validator_unavailable` (`warning`), und die Validierung lässt sich erneut anstoßen, ohne neu zu parsen.
- [ ] **UI** `/eingang` (Liste: Lieferant, externe Nummer, Datum, Bruttobetrag wie geliefert, Status, Anzahl Befunde; Empty State; Fehlerzustand) und `/eingang/[id]` (Kopfdaten, Positionen, Befunde, Link auf die Quelldatei über signierte URL). Upload-Einstieg über die vorhandene `dropzone.tsx`.
- [ ] **Negativfälle:** fremder Mandant sieht weder Liste, Detail noch Quelldatei; kaputtes XML → `failed` mit Code, kein Stacktrace an den Client; XML mit 10 000 Positionen → abgewiesen über die Grenzen aus 17.
- [ ] **Logs** enthalten weder Dokumentinhalt noch Lieferantendaten noch Beträge, nur Job-ID, Fehlercode, Dauer.
- [ ] Neue Spalten im PII-Inventar; `npm run typecheck`, `lint`, `build`, `npm test` grün.

## Tasks
1. **Context7/Docs (Pflicht):** XRechnung 3.x Syntaxbindung CII und UBL (Pfade der Business Terms), ZUGFeRD 2.3 / Factur-X 1.0.07 (Anhangsnamen, Profil-URNs, Einstufung von MINIMUM/BASIC WL als „keine E-Rechnung" im Sinne § 14 UStG), `fast-xml-parser` (Optionen für Entities, Namespaces, Arrays). Prüfen, ob der KoSIT-Container die **UBL**-Szenarien geladen hat, sonst Konfiguration ergänzen.
2. **Fixtures:** XRechnung-Testsuite (Lizenz vor Übernahme prüfen; nur freizügig), eigene ZUGFeRD-PDFs aus Spec 06, präparierte Negativdateien (DOCTYPE/XXE, Billion Laughs, falscher Root, riesige Positionsliste, kaputtes XML).
3. Migration: `import_file_type` + `xml`, Pfad-Guard erweitern, ggf. Befund-Codes.
4. `src/lib/incoming/xml/detect.ts` (Root-Erkennung, DOCTYPE-Sperre) + `parse.ts`.
5. Adapter CII, UBL, ZUGFeRD + `keys.ts` mit Unit-Tests je Fixture.
6. Upload-Route + Advance-Stage + Persistenz (`src/lib/incoming/persist.ts`).
7. KoSIT-Anbindung für eingehende XML (Wiederverwendung `HttpContainerValidator`, Szenario je Syntax).
8. UI `/eingang` und `/eingang/[id]`, Navigationseintrag.
9. SQL-Test `supabase/tests/18-incoming-xml.test.sql` (Pfad-Guard `xml`, Idempotenz auf DB-Ebene, RLS) in den CI-`db`-Job.
10. Verifikation nach `rules/verification.md`.

## Validation
- **Echter Durchlauf:** je eine XRechnung CII, eine XRechnung UBL, eine ZUGFeRD-PDF (Profil EN 16931) und eine ZUGFeRD-PDF (BASIC WL) hochladen; Job-Status und Datensätze in der DB prüfen; KoSIT-Ausgabe zeigen, nicht zusammenfassen.
- **Beträge:** gelieferte Summen im Datensatz entsprechen exakt den Strings der Quelle (Stichprobe gegen das XML).
- **Idempotenz:** Advance-Stage zweimal aufrufen → gleicher Endzustand, Zeilenzahlen unverändert.
- **Gleiche Datei zweimal** → 409, keine Zeile, kein Storage-Objekt.
- **Härtung:** DOCTYPE/XXE-Datei und Billion-Laughs-Datei werden vor dem Parsen abgewiesen; Ausgabe des Tests zeigen.
- **RLS:** zweiter Test-User sieht nichts (Pflicht-Negativfall).
- **Visual Verification Loop** (`browser-use --headed`): `/eingang` und `/eingang/[id]` in Light und Dark, Empty, Fehler, Hover/Focus.
- `npm run typecheck`, `lint`, `build`, `npm test` — Ausgabe zeigen.

## Relevante Rules/Skills
- `rules/security.md` — Upload-Allowlist am Inhalt, Größenlimit, Untrusted Input, keine PII/Beträge in Logs, Storage-RLS.
- `rules/invoicing.md` — Adapter normalisieren nur, Decimal-Strings, EUR.
- `rules/design-system.md` — Liste und Detail.
- `rules/verification.md` — „Import-Pipeline" (sinngemäß für XML), „Schema + RLS", „UI-Komponente".
- `guidelines.md` 003, 016 (hart scheitern statt raten), 024, 027.
- Context7 MCP — Pflicht bei XRechnung/ZUGFeRD-Details.

## Debrief
_Nach Abschluss ausfüllen._
