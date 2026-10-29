# 20 — Eingang: Pflichtangaben-, Rechen- & Duplikatprüfung

**Status:** ✅ Code vollständig und verifiziert (Unit, SQL, Prüfszenarien-Durchlauf mit KoSIT, Build). Visual Verification Loop und Browser-E2E am 29.10.2026 gegen den lokalen Stack nachgeholt, siehe Debrief.

## Ziel
Nach diesem Paket durchläuft jede eingelesene Eingangsrechnung eine **deterministische Prüfstufe**: Pflichtangaben nach § 14 Abs. 4 UStG (bzw. § 33 UStDV bei Kleinbetragsrechnungen), Nachrechnen der Summen mit Decimal und Duplikaterkennung auf drei Ebenen. Die Befunde erscheinen an der Rechnung. Der Nutzer kann den Beleg **freigeben** oder **ablehnen**, eine Freigabe mit offenem Fehlerbefund oder ungeklärtem Duplikat verhindert die Datenbank.

## Abhängigkeiten
- **Spec 17** — Status `checked`/`needs_review`/`approved`/`rejected`, Befund-Tabelle, Spalten `supplier_key`, `external_number_normalized`.
  - **Achtung, aus dem Debrief von 17:** Die Kette ist streng linear — `checked → approved` gibt es **nicht**, auch ein befundfreier Beleg läuft über `needs_review`. Entweder wird `needs_review` hier als „wartet auf Freigabe" verstanden, oder 20 zieht den direkten Übergang mit einer eigenen Migration nach. Das ist eine Entscheidung dieses Pakets, keine stillschweigende Lockerung des Guards.
- **Spec 18** — `keys.ts`, Persistenz, Detailansicht, sha256-Duplikat beim Upload (Ebene 1).
- **Spec 19** — optional: Sobald 19 steht, laufen die Prüfungen auch für LLM-Belege und werden nach jeder Korrektur im Review erneut ausgeführt. 20 ist ohne 19 baubar und verifizierbar (XML-Belege).
- **Spec 13** — `checkMandatoryFields` in `src/lib/invoice/mandatory-fields.ts`.

## Out of Scope
- **Bestellabgleich** → 21 (hier nur der Mechanismus, in den 21 seine Befunde einhängt).
- **Rechtliche Beratung** im Einzelfall (Vorsteuerabzug ja/nein). Die App meldet fehlende Angaben und entscheidet nicht.
- **Prüfung der USt-IdNr. gegen das BZSt/VIES** → später (externer Dienst, eigene Entscheidung).
- **IBAN-Wechsel-Warnung** (Betrugsmuster „neue Bankverbindung") → Backlog, naheliegend, aber eigener Umfang.
- **Mehrstufige Freigabe**, Vier-Augen-Prinzip → später.

## Akzeptanzkriterien
- [x] **Prüfstufe** `src/lib/incoming/checks/run.ts`: reine Funktion `IncomingInvoice` (+ Kontext: eigenes Profil, Kandidaten für Duplikate) → Befundliste. Deterministisch: gleiche Eingabe, gleiche Befunde. Die Persistenz **ersetzt** die Befunde der eigenen Typen idempotent, statt sie anzuhängen. Befunde anderer Typen (z. B. `validation` aus 18) bleiben unberührt.
- [x] Nach dem Einlesen (18/19) und nach jeder Korrektur im Review läuft die Prüfung: ohne Fehlerbefund → `checked`, mit Fehlerbefund oder Duplikatverdacht → `needs_review`. **Stand 03.10.2026:** nach dem Einlesen aus 18 ja (Stufe 2, nach KoSIT). Das Review mit Korrekturen gibt es erst mit Spec 19; `applyIncomingChecks` nimmt dafür das korrigierte `IncomingInvoice` entgegen.
- [x] **Pflichtangaben** `checks/mandatory.ts`: nutzt `checkMandatoryFields` über einen Mapper (Lieferant → `seller`, Empfänger → `buyer`) und ergänzt, was jene Funktion bewusst nicht prüft: **Leistungszeitpunkt/-zeitraum**, Steuersatz bzw. Befreiungshinweis je Position, Hinweis „Steuerschuldnerschaft des Leistungsempfängers" bei Kategorie AE. Jeder Befund nennt Feld und Rechtsgrundlage.
- [x] **Kleinbetragsrechnung:** Bruttobetrag ≤ 250 € (Grenze als Konstante mit Quellenangabe, per Doku belegt) → reduzierte Anforderungen nach § 33 UStDV; Unit-Tests auf 250,00 / 250,01.
- [x] **Empfänger:** Weicht der Rechnungsempfänger erkennbar vom eigenen Stammdaten-Namen ab → Befund `missing_field`/`warning` (`buyer_not_own_company`). Keine unscharfe Logik außer normalisiertem Vergleich (Groß/Klein, Leerraum, Rechtsformzusatz).
- [x] **Rechnen** `checks/calc.ts` mit `decimal.js`: Positionsnetto (Menge × Preis, Rabatte nach EN-16931-Regeln BR-CO), Nettosumme, Steuer je Satz, Brutto, Zahlbetrag. Abweichung > 0,01 € je Summe → `calc_mismatch` (`error`) mit Nennung der Summe, nicht des Betrags im Code-Feld. Keine Rundung mit Float. Die Rundungsregel ist identisch mit der Tax-Engine — prüfen, ob `src/lib/invoice/tax/engine.ts` über einen Mapper direkt nutzbar ist, sonst die Abweichung in guidelines begründen.
- [x] **Duplikat Ebene 2 (fachlich):** gleicher `supplier_key` + gleiche `external_number_normalized` im Mandanten. Befund `duplicate` (`error`) mit Verweis auf den Erstbeleg, Spalte `duplicate_of_id` gesetzt. **DB erzwingt:** Unique-Partial-Index auf `(organization_id, supplier_key, external_number_normalized)` für Zeilen mit `status <> 'rejected'` und `duplicate_of_id is null`. Zwei gleichzeitige Prüfläufe erzeugen keine zwei „Originale", der Verlierer wird als Duplikat markiert (Konflikt abgefangen, nicht als 500 durchgereicht).
- [x] **Duplikat Ebene 3 (Verdacht):** gleicher Lieferant, gleicher Bruttobetrag, Rechnungsdatum ± 30 Tage, aber andere Nummer → `duplicate` (`warning`), keine Sperre.
- [x] Belege ohne `supplier_key` oder ohne externe Nummer bekommen einen Pflichtangaben-Befund, die fachliche Duplikatprüfung wird für sie **als nicht durchführbar** gemeldet (`info`), statt still übersprungen.
- [x] **Freigabe/Ablehnung** in `/eingang/[id]`: Befundliste nach Schwere, „Freigeben" und „Ablehnen" (mit Pflicht-Begründung aus fester Liste plus Freitext). Übergänge über eine RPC/Server Action. Der **DB-Trigger** weist `→ approved` ab, solange ein `error`-Befund offen ist oder `duplicate_of_id` gesetzt ist. `warning` darf der Nutzer ausdrücklich quittieren (`acknowledged_by`, `acknowledged_at` am Befund).
- [x] Ablehnen eines Duplikats macht den Weg frei: Der Erstbeleg bleibt unverändert. Wird dagegen der Erstbeleg abgelehnt, bleibt das Duplikat `needs_review` mit Hinweis, statt automatisch nachzurücken.
- [x] Liste `/eingang`: Filter nach Status und „hat Fehlerbefunde".
- [x] **Negativfälle:** fremder Mandant kann weder freigeben noch Befunde quittieren; Freigabe über PostgREST unter Umgehung der UI mit offenem Fehler → abgewiesen; Duplikatvergleich sieht nie Belege anderer Mandanten.
- [x] Neue Spalten im PII-Inventar; `npm run typecheck`, `lint`, `build`, `npm test` grün.

## Tasks
1. **Context7/Docs (Pflicht):** § 14 Abs. 4 UStG, § 33 UStDV (aktuelle Betragsgrenze), EN 16931 BR-CO-Rechenregeln. Nicht aus dem Gedächtnis.
2. Mapper `IncomingInvoice` → `MandatoryFieldsDraft`, `checks/mandatory.ts`, `checks/calc.ts`, `checks/duplicates.ts`, `checks/run.ts` mit Unit-Tests (Randfälle: 250-€-Grenze, Rundung x,xx5, Gutschrift 381, gemischte Steuersätze, fehlende Nummer).
3. Migration: `duplicate_of_id`, Unique-Partial-Index, Quittierungs-Spalten, Freigabe-Guard im Transition-Trigger, Ablehnungsgrund, PII-Inventar.
4. Einhängen der Prüfstufe nach 18 (Advance-Stage) und 19 (Worker-Persistenz, Review-Speichern).
5. UI: Befundliste, Quittieren, Freigeben/Ablehnen, Listenfilter.
6. SQL-Test `supabase/tests/20-incoming-checks.test.sql` (Freigabe-Guard, Unique-Index, Nebenläufigkeit, RLS) in die CI.
7. Verifikation nach `rules/verification.md`.

## Validation
- **Unit-Tests** für alle Prüfungen inkl. Randfälle — Ausgabe zeigen.
- **Beträge** gegen eine unabhängig gerechnete Referenz (Tabelle im Test, von Hand gerechnet).
- **Echter Durchlauf:** korrekte XRechnung → `checked`; manipulierte Summe → `calc_mismatch`; fehlende Steuernummer/USt-IdNr. → Pflichtangabe; dieselbe Rechnung als ZUGFeRD-PDF (anderer Hash, gleiche Nummer) → Duplikat Ebene 2; gleiche Summe, andere Nummer → Verdacht.
- **Gegenprobe DB:** Freigabe mit offenem Fehler direkt per SQL als `authenticated` → abgewiesen; ohne Guard-Trigger wird der SQL-Test rot.
- **Nebenläufigkeit:** zwei Transaktionen legen gleichzeitig dasselbe fachliche Original an → genau ein Original.
- **RLS** mit zwei Test-Usern.
- **Visual Verification Loop:** Befundliste (keine, viele, gemischt), Freigabe-Dialog, Light/Dark, Fehler.
- `npm run typecheck`, `lint`, `build`, `npm test` — Ausgabe zeigen.

## Relevante Rules/Skills
- `rules/invoicing.md` — Decimal, EN-16931-Rundung, kein LLM rechnet.
- `rules/security.md` — RLS, Logs ohne Beträge/PII.
- `rules/design-system.md` — Befundliste, Dialoge.
- `rules/verification.md` — „Schema + RLS", „UI-Komponente".
- `guidelines.md` 019 (Pflichtangaben-Gate), 023 (Integrität in der DB), 027.

## Debrief

**Abgeschlossen am 03.10.2026, bis auf den Visual Verification Loop.**

### Was in diesem Teil dazukam
Die Prüflogik (`checks/*.ts`), die Migration `20261002120000_spec20_incoming_checks.sql` und der SQL-Test 20 lagen schon vor. Neu sind:
- **`checks/apply.ts`:** lädt den Kontext (Firmierung aus `profiles.legal_name`, Duplikat-Kandidaten gleichen `supplier_key`, Bruttobeträge als Text) und schreibt über `apply_incoming_checks`.
- **Einhängen in Stufe 2 von Spec 18:** Die Prüfstufe läuft nach KoSIT, weil der Status aus **allen** Befunden abgeleitet wird. Die Server Action „Prüfung erneut ausführen" deckt beides ab.
- **Server Actions** `approveIncomingInvoice`, `rejectIncomingInvoice` (feste Gründe plus Freitext, „Sonstiges" nur mit Erläuterung) und `acknowledgeIncomingFinding`. Sie prüfen vorab nichts, was der DB-Guard entscheidet; sie übersetzen nur seine Abweisung. Eine zweite Prüfung im Code könnte dem Nutzer etwas anderes sagen als die Datenbank.
- **UI:**
  - Befunde nach Schwere, Warnungen quittierbar, Verweis auf den anderen Beleg bei Duplikaten.
  - Entscheidungs-Panel mit den Gründen, die eine Freigabe heute verhindern (dieselben Bedingungen wie der Guard, nur als Anzeige).
  - Anzeige einer erfolgten Ablehnung.
  - Listenfilter nach Status und „nur mit Fehlerbefunden" als GET-Formular, damit der Filter in der URL steht.
- **Klartexte** aller Prüf-Codes in `labels.ts`.

### Entscheidungen
- **Geprüft wird der gelesene Beleg, nicht die DB-Zeile.** Lieferanten-Stammsätze werden beim ersten Beleg angelegt und nicht überschrieben (Spec 18). Eine Prüfung gegen die Zeilen sähe deshalb die Anschrift des Stammsatzes. Für XRechnung und ZUGFeRD ist die Quelldatei die Wahrheit, und Stufe 2 liest sie ohnehin. Spec 19 übergibt für korrigierte LLM-Belege das korrigierte Objekt; dafür ist `applyIncomingChecks` ausgelegt.
- **„Hat Fehlerbefunde"** wird über ein zweites, gefiltertes Embed derselben Beziehung (`errors:…!inner`) gefiltert, nicht über `in(id, …)`: Bei vielen Belegen würde die ID-Liste die URL sprengen.
- **`p_duplicate_of_id` wird als `null` übergeben**, mit Cast: Der Typgenerator führt Funktionsargumente nie als nullable, und `undefined` ließe den Parameter weg.

### Wie verifiziert
- `npm test`: **333 Tests in 19 Dateien** grün, davon 11 neu (`tests/incoming-filter.test.ts`: Filter aus der URL, Klartexte, Ablehnungsgründe und Status gegen die generierten Enum-Konstanten).
- **Alle 16 SQL-Tests** grün, darunter Test 20, der jetzt auch in der CI läuft (Review-Befund N5).
- **Prüfszenarien-Durchlauf** (Leser → Persistenz → KoSIT → `runIncomingChecks` → `apply_incoming_checks`, als `authenticated` gegen die lokale DB):
  ```
  1 korrekte XRechnung               → checked      keine Befunde
  2 manipulierte Summe               → needs_review error:calc_due_payable, error:calc_grand_total, error:kosit_br_co_15, error:kosit_br_co_16
  3 ohne USt-IdNr./Steuernummer      → needs_review error:kosit_br_co_26, error:kosit_br_de_16, error:kosit_br_s_02, warning:missing_seller_tax_id
  4 gleiche Rechnung als ZUGFeRD-PDF → needs_review error:duplicate_external_number
  5 gleiche Summe, andere Nummer     → needs_review warning:duplicate_suspected, warning:duplicate_suspected
  Freigabe Beleg 1: approved
  Freigabe Beleg 2 (mit Fehler) abgewiesen: Freigabe abgewiesen: es gibt offene Fehlerbefunde
  Ablehnung Beleg 2: {"status":"rejected","rejection_reason":"incorrect_content","a":true,"b":true}
  ```
- `npm run typecheck`, `npm run lint` und `npm run build` (nach `rm -rf .next`) grün.

### Nachtrag 29.10.2026 — Visual Loop und Browser-E2E
Lokaler Stack, fünf XRechnungen (UBL) aus `tests/fixtures/incoming/ubl-invoice.xml` abgeleitet, im Browser hochgeladen:
```
a1 korrekt                → Geprüft, keine Befunde → Freigegeben
a2 Zahlbetrag manipuliert → calc_due_payable, kosit_br_co_16 (+ po_over_invoiced, duplicate_suspected)
a3 ohne Steuernummer      → kosit_br_co_26/_de_16/_s_02/_s_04, warning:missing_seller_tax_id
a4 gleiche Nummer wie a1  → duplicate_external_number mit Link zum anderen Beleg
a5 andere Bestellung      → po_price_deviation, po_over_invoiced, duplicate_suspected
```
- Freigeben ist bei offenen Fehlern gesperrt und nennt die Gründe. Ablehnen: „Sonstiges" macht die Erläuterung zur Pflicht (Browser blockt leer), Ablehnung mit „Inhalt fehlerhaft" wird mit Grund, Text und Zeit angezeigt. Quittieren setzt Zeitstempel und senkt den Zähler.
- Listenfilter: „nur mit Fehlerbefunden" (`?fehler=1`) blendet den freigegebenen Beleg aus; `?status=rejected` zeigt nur a2. Die Embed-Syntax des Fehlerfilters läuft damit gegen echtes PostgREST.
- Light/Dark, Hover, Fokusring gesehen.
- Auffällig, nicht geändert: `po_over_invoiced` erscheint je betroffener Position einmal mit identischem Text, ohne Positionsangabe — im Abgleich darüber ist es der Zeile zugeordnet.

