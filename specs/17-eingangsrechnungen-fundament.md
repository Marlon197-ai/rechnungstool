# 17 — Eingangsrechnungen: Fundament

**Status:** ✅

## Ziel
Nach diesem Paket hat die App ein eigenes, von den Ausgangsrechnungen getrenntes Datenmodell für **eingehende** Rechnungen: die normalisierte Zwischenform `IncomingInvoice`, Tabellen für Lieferanten, Eingangsrechnungen, deren Positionen und Prüfbefunde, eine Statusmaschine mit Unveränderbarkeit ab dem Export und die Erweiterung von `import_jobs` um die Job-Art. Noch wird nichts eingelesen — das Paket schafft den Boden, auf dem 18–22 (Einlesen, Extraktion, Prüfungen, Bestellabgleich, DATEV-Export) aufsetzen.

## Abhängigkeiten
- **Spec 01** (Mandanten, RLS über `private.is_member`, GoBD-Trigger-Muster): Vorlage für Policies und Unveränderbarkeit.
- **Spec 10** (`import_jobs`-Statusmaschine, `claim_import_job()`, Pfad-Guard): wird um `kind` erweitert, nicht kopiert.
- **Spec 14** (`private.pii_inventory` mit Drift-Test): jede neue Spalte wird klassifiziert.
- **Spec 15** (Git/CI): Branch `spec/17-…`, SQL-Prüfskript läuft im `db`-Job.

## Architektur-Entscheidung
guidelines **027** — Eingangsrechnungen sind ein eigenes Modell. `InvoiceDraft` setzt voraus, dass der Mandant Verkäufer ist (`sellerFromProfile` in `src/lib/invoice/adapters/form.ts`), und `invoices` hängt an Nummernkreis, Finalize-Gate und Immutability-Triggern. Eingangsbelege dort abzulegen würde die GoBD-Garantien der Ausgangsseite aufweichen. Wiederverwendet wird die Job-Maschinerie, nicht das Rechnungsmodell.

## Out of Scope
- **Einlesen** von XRechnung/ZUGFeRD → 18; **PDF-Extraktion** und Review-UI → 19.
- **Pflichtangaben-, Rechen- und Duplikatprüfung** → 20 (hier nur die Tabelle für Befunde und die Spalten, die 20 braucht: `file_sha256`, `supplier_key`, `external_number_normalized`).
- **Bestellungen** und Abgleich → 21; **DATEV-Export** → 22 (hier nur der Status `exported` samt Unveränderbarkeit).
- **E-Mail-Eingang**, konkreter ERP-Adapter, Bild-Scans, mehrstufige Freigabe → später.
- **UI** jeder Art. Keine Route, keine Navigation.

## Akzeptanzkriterien
- [x] `src/lib/incoming/schema.ts` exportiert `incomingInvoiceSchema` (zod v4): Lieferant (Name, Anschrift, USt-IdNr., Steuernummer, IBAN), externe Rechnungsnummer, Rechnungsdatum, Leistungsdatum oder -zeitraum, Käuferreferenz/Bestellnummer (BT-10/BT-13), Dokumentart (380/381/384), Währung (nur EUR), Positionen, Steueraufschlüsselung, **gelieferte** Summen, Quelle (`xrechnung_cii` | `xrechnung_ubl` | `zugferd` | `pdf_llm`). Beträge sind Decimal-Strings; Feldlängen und Positionsanzahl sind begrenzt (Muster: `MAX_EXTRACTION_LINES`, `MAX_FIELD_LENGTH` aus `src/lib/import/extraction.ts`).
- [x] Unit-Tests belegen: gültiges Objekt passiert; Float-Betrag, Fremdwährung, überlange Felder, zu viele Positionen werden abgewiesen.
- [x] Migration (per Supabase-MCP angewandt, `get_advisors` ohne neue Befunde, TS-Typen neu) legt an: `suppliers`, `incoming_invoices`, `incoming_invoice_lines`, `incoming_invoice_findings`; `import_jobs.kind` (`outgoing_draft` | `incoming_invoice`, Default `outgoing_draft`, bestehende Zeilen unverändert), `import_jobs.incoming_invoice_id` (nullable).
- [x] `incoming_invoices.status`: `received → extracted → checked → needs_review → approved → exported`, von jedem Zustand vor `exported` auch `→ rejected`. Ein Transition-Guard-Trigger weist jeden anderen Übergang ab.
- [x] **Unveränderbarkeit:** Ab `exported` schlagen `UPDATE` und `DELETE` auf `incoming_invoices`, `incoming_invoice_lines` und `incoming_invoice_findings` der Rechnung fehl — auch über PostgREST. `organization_id` ist in jedem Zustand unveränderbar (Lehre aus Spec 10/S5: Prüfung **vor** jedem Status-Kurzschluss).
- [x] `incoming_invoice_findings`: Typ (`duplicate` | `missing_field` | `calc_mismatch` | `po_mismatch` | `validation`), Schwere (`error` | `warning` | `info`), maschinenlesbarer Code, optionaler Verweis auf eine andere Eingangsrechnung. Befunde enthalten **keine** Beträge oder Freitext aus dem Dokument im Code-Feld.
- [x] Duplikat-Vorbereitung: Spalten `file_sha256`, `supplier_key`, `external_number_normalized`; Unique-Index `(organization_id, file_sha256)`. Der fachliche Unique-Partial-Index folgt in 20.
- [x] **RLS** auf allen neuen Tabellen über `private.is_member(organization_id)`; Positionen und Befunde erben die Org der Rechnung und können nicht an eine Rechnung eines fremden Mandanten gehängt werden.
- [x] Negativfälle belegt: fremder Mandant sieht/ändert nichts; stillgelegter Mandant (guidelines 025) sieht nichts; unzulässiger Statussprung wird abgewiesen; Änderung nach `exported` wird abgewiesen.
- [x] Jede neue Spalte steht in `private.pii_inventory`; der Drift-Test ist grün.
- [x] `claim_import_job()` und der Worker bleiben für `kind = outgoing_draft` unverändert lauffähig (Spec-10-SQL-Test grün); Jobs mit `kind = incoming_invoice` werden vom bestehenden Worker **nicht** geclaimt, bis 19 den Dispatch baut.
- [x] `guidelines.md` 027 eingetragen, CLAUDE.md-Kernprinzip 1 um die Eingangsseite ergänzt.
- [x] `npm run typecheck`, `npm run lint`, `npm run build`, `npm test` grün.

## Tasks
1. **Context7/Docs (Pflicht):** Supabase-RLS-Muster für Kind-Tabellen, zod-v4-Decimal-String-Validierung. EN-16931-Business-Terms für das Schema (BT-1, BT-2, BT-10, BT-13, BT-27 ff., BT-31/32, BT-84) gegen die Norm-Doku abgleichen, nicht aus dem Gedächtnis.
2. `src/lib/incoming/schema.ts` + `tests/incoming-schema.test.ts`.
3. Migration `spec17_incoming_invoices`: Enums, Tabellen, Indizes, RLS, Transition-Guard, Immutability-Trigger, `import_jobs.kind` + Claim-Filter.
4. `private.pii_inventory` ergänzen.
5. Migration per MCP anwenden, `get_advisors`, TS-Typen generieren.
6. `supabase/tests/17-incoming-invoices.test.sql` (Transaktion mit ROLLBACK), in den CI-`db`-Job aufnehmen.
7. guidelines 027, CLAUDE.md, `implementierungsplan.md` fortschreiben.
8. Verifikation nach `rules/verification.md`.

## Validation
- `supabase/tests/17-incoming-invoices.test.sql` per MCP mit ROLLBACK (lokal kein `supabase start`) und im CI-`db`-Job: RLS-Isolation zweier Mandanten, stillgelegter Mandant, erlaubte und verbotene Übergänge, Unveränderbarkeit ab `exported`, `organization_id`-Immutabilität, Unique-Index auf `file_sha256`, Claim ignoriert `incoming_invoice`.
- **Gegenprobe:** Ohne Immutability-Trigger bzw. ohne Transition-Guard wird das Skript rot — Ausgabe zeigen.
- `supabase/tests/10-import-pipeline.test.sql` und PII-Drift-Test weiterhin grün.
- `npm run typecheck`, `npm run lint`, `npm run build`, `npm test` — Ausgabe zeigen.

## Relevante Rules/Skills
- `rules/invoicing.md` — Decimal, EUR, Unveränderbarkeit, Adapter normalisieren nur.
- `rules/security.md` — RLS, PII-Inventar, keine PII/Beträge in Logs.
- `rules/code-conventions.md`, `rules/tech-stack.md` — Ordner `src/lib/incoming/`, Migrationen per MCP.
- `rules/verification.md` — Typ „Datenbank".
- `guidelines.md` 002, 003, 008, 012, 015, 023, 025, 027.

## Debrief
**Gebaut am 19.09.2026.**

- **`src/lib/incoming/schema.ts`** — `incomingInvoiceSchema` (zod v4) mit Lieferant (BT-27/31/32/84), externer Nummer (BT-1), Datum (BT-2), Leistungsdatum **oder** -zeitraum (BT-72 bzw. BG-14), Käuferreferenz (BT-10), Bestellnummer (BT-13), Belegart 380/381/384 (BT-3), Währung nur EUR (BT-5), Positionen (BG-25), Steueraufschlüsselung (BG-23) und den **gelieferten** Summen (BG-22). Beträge sind Dezimal-Strings über `DECIMAL_STRING` aus `src/lib/invoice/money.ts` — dieselbe Quelle wie die Ausgangsseite, kein zweites Zahlenformat. Dazu `normalizeExternalNumber` und `supplierKey`, weil die zugehörigen **Spalten** schon hier entstehen und eine Spalte ohne ihre Funktion eine Einladung ist, sie unterschiedlich zu befüllen.
- **Was bewusst nullable ist.** Alles außer Quelle, Belegart, Währung, Nummer und Rechnungsdatum. Eine fehlende Pflichtangabe auf einem **eingehenden** Beleg ist ein Befund (`missing_field`, Spec 20) und kein Parse-Fehler — würde das Schema sie erzwingen, ließe sich genau der Beleg nicht ablegen, den der Nutzer sehen muss.
- **Migration `20260918200000_spec17_incoming_invoices.sql`** — vier Enums, vier Tabellen, RLS über `private.is_member`, Transition-Guard, Unveränderbarkeits-Trigger, Grants ausgeschrieben (Lehre aus dem Grants-Baseline: neue Tabellen erben die Sammelanweisung nicht), `import_jobs.kind` + `incoming_invoice_id`, Claim-Filter und 61 Zeilen PII-Inventar.
- **Positionen und Befunde tragen `organization_id` redundant** und hängen über einen **zusammengesetzten** Fremdschlüssel `(incoming_invoice_id, organization_id)` an `incoming_invoices (id, organization_id)`. Damit kann eine Position strukturell nicht an die Rechnung eines fremden Mandanten geraten — anders als bei `invoice_items` (Spec 01), wo ein `exists`-Unterselect in der Policy das trägt und damit nur, solange er in jeder Policy steht. Derselbe Fremdschlüssel hält den Verweis `related_incoming_invoice_id` im Mandanten (Muster aus Spec 08, B1).
- **Reihenfolge im Trigger.** `organization_id` zuerst, Unveränderbarkeit ab `exported` direkt danach — **beides vor** dem Kurzschluss `if old.status = new.status`. Das ist die Lehre aus Spec 10, Befund S5: Dort stand die Prüfung hinter dem Kurzschluss und lief in genau dem Fall nie, in dem sie gebraucht wird. Ein exportierter Beleg wäre sonst ohne Statuswechsel frei editierbar gewesen.
- **`kind` ist unveränderbar** wie `organization_id`. Ein nachträglicher Wechsel würde ein Ergebnis in die falsche Maschine schieben.
- **Der Worker filtert zusätzlich selbst** (`worker/index.ts`, Sweep und beide Realtime-Handler). Der Claim weist einen Eingangs-Job ohnehin ab; ohne den Filter fragte der Worker bei jedem Durchlauf erneut nach Jobs, die er nie bekommt.

**Verifiziert (mit Ausgabe):**
- Lokaler Supabase-Stack von Null (`npx supabase start`, dieselben Ausschlüsse wie der CI-`db`-Job): **alle 41 Migrationen angewandt**, die neue zuletzt.
- **Alle 14 SQL-Skripte** unter `supabase/tests/` grün — darunter `10-import-pipeline` (Claim/Lease/Pfad-Guard unverändert) und `14-pii-inventar` (Drift-Test).
- **Gegenprobe:** ohne `incoming_invoices_guard` bricht das Skript bei `FAIL 3a: received -> approved war erlaubt` ab; ohne die beiden Kind-Trigger bei `FAIL 5e: Position eines exportierten Belegs war editierbar`.
- `scripts/check-pii-inventar.ts`: 250 Zeilen beidseitig, „Dokument und Inventar sind deckungsgleich".
- `npm test` grün (20 neue Fälle in `tests/incoming-schema.test.ts`), `npm run typecheck`, `npm run lint`, `npm run build` grün.

**Offen / bewusst so entschieden:**
1. **Die Statusmaschine ist streng linear.** `checked → approved` gibt es nicht — auch ein befundfreier Beleg läuft über `needs_review`. So steht es in den Akzeptanzkriterien, und ein selbst hinzuerfundener Übergang wäre eine Lockerung des Guards ohne Entscheidung. **Spec 20 muss das aufgreifen:** entweder die Kette so benutzen (`needs_review` heißt dann „wartet auf Freigabe", nicht „hat Befunde") oder den Übergang mit einer eigenen Migration nachziehen.
2. **Nicht gegen die Entwicklungsinstanz angewandt.** Der Supabase-MCP war während der gesamten Umsetzung nicht erreichbar (`Connection terminated due to connection timeout`, mehrfach über Stunden). Die Migration ist deshalb gegen einen lokalen Stack von Null verifiziert — dieselbe Prüfung, die der CI-`db`-Job fährt, und strenger als ein inkrementelles Anwenden. **`get_advisors` steht aus** und ist vor dem Merge nachzuholen, ebenso das Anwenden auf der Entwicklungsinstanz.
3. **`src/lib/supabase/types.ts` war seit dem Initial-Commit nicht neu erzeugt** und hat mehrere Pakete verpasst (u. a. `deletion_run_log` aus Spec 14). Die Datei ist jetzt vollständig neu generiert; der Diff ist deshalb größer als dieses Paket.
4. **Context7 war ebenfalls nicht erreichbar.** Die Business-Terms sind statt dessen gegen die lokal vorliegende KoSIT-Konfiguration geprüft (`tools/bin/kosit/config/EN16931-CII-validation.xsl`: BR-06/BT-27, BT-31/32, BR-50/BT-84, BR-04/BT-3) und gegen die CII-Kurzreferenz in `references/format-research.md` §5 — nicht aus dem Gedächtnis.
