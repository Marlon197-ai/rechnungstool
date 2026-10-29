# 22 — Eingang: DATEV-Export

**Status:** 🚧 Bis vor die Freigabe gebaut (16.10.2026). Schreiber `extf.ts` und Steuerschlüssel-Tabelle folgen der offiziellen DATEV-Quelle. **Der Export bleibt gesperrt** (`importVerified`/`reconciled` = `false`), bis der Steuerberater die Steuerschlüssel abgestimmt hat und eine Import-Probe ohne Nacharbeit durchgelaufen ist (guidelines 030, Nachtrag). Offen außerdem: Belegverknüpfung (Entscheidung des Steuerberaters), Visual Loop.

## Ziel
Nach diesem Paket kann der Nutzer freigegebene Eingangsrechnungen als **DATEV-Paket** exportieren: ein Buchungsstapel im DATEV-Format (CSV) plus die Belegdateien, verknüpft über Beleg-IDs, als ZIP. Ein Export ist ein protokollierter Lauf. Die enthaltenen Belege wechseln atomar auf `exported` und sind danach unveränderbar. Der Steuerberater bzw. DATEV Unternehmen online übernimmt das Paket ohne Nacharbeit.

## Abhängigkeiten
- **Spec 20** — Status `approved`, Freigabe-Guard (nur geprüfte Belege kommen in den Export).
- **Spec 17** — Status `exported` und Unveränderbarkeit ab dort.
- **Spec 09** — Export-Muster (`jszip`, `EXPORT_LIMIT`, signierte Downloads).
- **Spec 21** — optional: Kostenstelle/Konto aus der Bestellung, falls vorhanden.

## Out of Scope
- **Direkte API-Übertragung** an DATEV (DATEVconnect, Belegbilderservice online mit OAuth) → später, eigene Entscheidung (Registrierung, Auftragsverarbeitung).
- **Zahlungen**, Offene-Posten-Abgleich, SEPA-Dateien.
- **Ausgangsrechnungen** nach DATEV — naheliegend, aber eigene Spec.
- **Kontierungsvorschläge per LLM.** Konten kommen ausschließlich aus Stammdaten und Nutzerauswahl.
- **Andere Buchhaltungssysteme** (lexoffice, sevDesk) → über denselben Export-Mechanismus später.

## Akzeptanzkriterien
- [x] **Formatquelle belegt:** *(06./07.10.2026 per Browser gelesen, Kopfkommentar `extf.ts`, guidelines 030 Nachtrag; Belegverknüpfung: das Format kennt keinen Verweis ins ZIP, offen beim Steuerberater)* Header-Aufbau, Feldreihenfolge, Pflichtfelder, Zeichenkodierung, Trenn- und Dezimalzeichen, Datumsformat des Buchungsstapels sowie der Weg zur Belegverknüpfung (Beleglink/Beleg-GUID, ggf. `document.xml`) stammen aus der **offiziellen DATEV-Entwicklerdokumentation**. Quelle und Formatversion stehen im Code-Kommentar und in guidelines. Nichts davon aus dem Gedächtnis.
- [x] **Einstellungen** `/stammdaten/datev`: Beraternummer, Mandantennummer, Wirtschaftsjahresbeginn, Sachkontenlänge, Kontenrahmen (SKR03/SKR04). Validiert, RLS, PII-Inventar. Ohne vollständige Einstellungen ist der Export gesperrt, mit klarem Hinweis.
- [x] **Kontierung** je Lieferant: Kreditorenkonto und Standard-Aufwandskonto. Je Eingangsrechnung überschreibbar, solange vor `exported`. Fehlt eine Kontierung, kommt der Beleg nicht in den Export und wird mit Grund gelistet.
- [ ] **Steuerschlüssel:** *(Tabelle nach Dok.-Nr. 0907048 befüllt: 401/402 für S 19/7 %, SKR03+04; `reconciled: false` — Abstimmung mit dem Steuerberater offen)* Zuordnung Steuerkategorie/-satz → DATEV-BU-/Steuerschlüssel je Kontenrahmen als **versionierte Tabelle im Code** mit Quelle. Unbekannte Kombination (z. B. Reverse Charge ohne Zuordnung) → Beleg ausgeschlossen, nicht geraten. Die Tabelle ist vor dem ersten produktiven Export mit dem Steuerberater abzustimmen (offener Punkt im Debrief).
- [x] **Buchungssätze** `src/lib/incoming/datev/booking.ts`: eine Zeile je Steuersatz einer Rechnung, Beträge mit `decimal.js` aus den **nachgerechneten** Werten (Spec 20), nicht aus den gelieferten Strings. Soll/Haben-Kennzeichen für Gutschrift (381) korrekt. Summe aller Zeilen = Bruttobetrag der Rechnung (Test).
- [x] **CSV-Erzeugung** `datev/extf.ts`: *(16.10.2026; Import-Probe offen, bis dahin `importVerified: false`)* exakt nach Formatquelle. Texte aus Lieferantendaten (Buchungstext, Belegfeld) werden auf die zulässige Länge und den Zeichensatz gebracht. Nicht darstellbare Zeichen führen zu einem klaren Fehler je Beleg (guidelines 024: vollständig oder gar nicht). Zellen mit Formel-Präfix werden entschärft, falls jemand die CSV in einer Tabellenkalkulation öffnet.
- [x] **Paket** als ZIP: Buchungsstapel + Belegdateien (Originaldatei aus Storage, unverändert) + ggf. Belegverzeichnis nach Formatquelle. Beleg-ID je Rechnung stabil und im Datensatz gespeichert.
- [x] **Export-Lauf** über eine RPC `export_incoming_invoices(ids uuid[])`: prüft in **einer Transaktion**, dass alle IDs zum Mandanten gehören und `approved` sind, legt `datev_exports` (Zeitpunkt, Nutzer, Anzahl, Formatversion, Summen-Prüfwert) und `datev_export_items` an und setzt die Belege auf `exported`. Schlägt ein Beleg fehl, wird **nichts** exportiert.
- [x] Die ZIP-Datei eines Laufs wird im Storage abgelegt (GoBD, 10 Jahre) und kann erneut heruntergeladen werden. Ein zweiter Export derselben Belege ist ausgeschlossen (DB), eine erneute Übertragung läuft über den gespeicherten Lauf.
- [x] **UI** `/eingang/export`: Vorschau der exportierbaren Belege (Anzahl, Summe je Steuersatz, ausgeschlossene Belege mit Grund), Bestätigung, Liste vergangener Läufe mit Download. Rate-limited.
- [x] **Negativfälle:** Export eines fremden oder nicht freigegebenen Belegs per API → abgewiesen, nichts geändert; Änderung eines exportierten Belegs → DB weist ab; Export ohne DATEV-Einstellungen → gesperrt; Storage nicht erreichbar → Transaktion nicht festgeschrieben, Belege bleiben `approved`.
- [x] Logs: Lauf-ID, Anzahl, Dauer, Fehlercode. Keine Beträge, Lieferanten oder Kontonummern.
- [x] `npm run typecheck`, `lint`, `build`, `npm test` grün.

## Tasks
1. **Context7/Web (Pflicht):** DATEV-Format Buchungsstapel (aktuelle Formatversion, Header, Felder, Kodierung), Belegverknüpfung im Export, BU-/Steuerschlüssel SKR03/SKR04. Ergebnis als guidelines-Entscheidung (028) mit Quellen festhalten.
2. Migration: DATEV-Einstellungen, Kontierung an Lieferant/Rechnung, `datev_exports`, `datev_export_items`, Beleg-ID, RPC, PII-Inventar.
3. Steuerschlüssel-Tabelle, `booking.ts`, `extf.ts` + Unit-Tests (Gutschrift, gemischte Steuersätze, Rundung, Längen, Sonderzeichen, Formel-Präfix).
4. Paket-Erzeugung + Storage-Ablage + RPC-Anbindung (Reihenfolge so, dass ein Fehler nichts festschreibt).
5. UI Einstellungen, Kontierung, Export-Vorschau und Laufliste.
6. SQL-Test `supabase/tests/22-datev-export.test.sql` (Atomarität, Doppel-Export, Unveränderbarkeit, RLS) in die CI.
7. Verifikation nach `rules/verification.md`.

## Validation
- **Unit-Tests** Buchungssätze und CSV — Ausgabe zeigen; Beträge gegen von Hand gerechnete Referenz.
- **Formatprüfung:** erzeugte CSV Feld für Feld gegen die Formatbeschreibung (Feldanzahl je Zeile, Header, Kodierung per Byte-Prüfung).
- **Import-Probe:** Paket in eine DATEV-Testumgebung bzw. beim Steuerberater einspielen — falls nicht verfügbar, als offener Punkt im Debrief und Status höchstens 🚧.
- **Atomarität:** Export mit einem nicht freigegebenen Beleg in der Auswahl → kein Beleg `exported`, kein Lauf.
- **Unveränderbarkeit:** UPDATE auf exportierten Beleg als `authenticated` → abgewiesen; ohne Trigger wird der SQL-Test rot.
- **RLS** mit zwei Test-Usern.
- **Visual Verification Loop:** Einstellungen, Export-Vorschau (leer, mit Ausschlüssen), Laufliste, Light/Dark.
- `npm run typecheck`, `lint`, `build`, `npm test` — Ausgabe zeigen.

## Relevante Rules/Skills
- `rules/invoicing.md` — Decimal, Unveränderbarkeit, GoBD.
- `rules/security.md` — RLS, Rate-Limit, Logs ohne Beträge/PII, Storage.
- `rules/design-system.md`, `rules/verification.md` — „Schema + RLS", „UI-Komponente".
- `guidelines.md` 015 (Aufbewahrung), 023, 024, 027.
- Context7 MCP / offizielle DATEV-Doku — Pflicht für jedes Formatdetail.

## Debrief

**Stand 04.10.2026: formatunabhängiger Teil fertig, Export bewusst gesperrt.**

### Die Blockade und die Entscheidung
Spec 22 verlangt Header, Felder, Kodierung, Belegverknüpfung und Steuerschlüssel aus der **offiziellen** DATEV-Dokumentation. `developer.datev.de`, `datev.de` und `apps.datev.de` waren in der Arbeitsumgebung von der Egress-Policy gesperrt (curl und WebFetch: 403/`EGRESS_BLOCKED`); erreichbar waren nur Blogs. Auf Nutzerentscheidung wurde der formatunabhängige Teil gebaut, das Format steckt hinter einer Schnittstelle, und der Export bleibt gesperrt, bis es nach der Quelle gebaut ist (guidelines 030).

### Gebaut
- **Migration `20261004090000_spec22_datev_export.sql`:**
  - `datev_settings` mit Plausibilitätsgrenzen; die genauen Formatgrenzen folgen mit der Quelle.
  - Kontierung: `supplier_accounts` als Standard je Lieferant, `incoming_invoice_accounts` als Abweichung je Rechnung. Ab `exported` per Guard eingefroren.
  - `incoming_invoices.datev_document_id`: stabile Beleg-ID, unveränderbar.
  - `datev_exports` und `datev_export_items`, append-only. Unique auf `incoming_invoice_id`, damit kein Beleg zweimal exportiert wird.
  - Storage-Policy für `{org}/datev-exports/{lauf}.zip`, nur solange der Lauf noch nicht existiert. ZIP im Bucket zugelassen.
  - **Neuer Riegel:** `exported` setzt nur noch der Exportlauf (Trigger `incoming_invoices_export_guard`, Marke `incoming.exporting`). Bis hierhin konnte jedes Mitglied `approved → exported` per UPDATE setzen.
  - RPC `export_incoming_invoices`: Gate `incoming_checks`; prüft, dass das Paket im Storage liegt; **vergleicht** Brutto, Konten und Summen-Prüfwert mit der Datenbank; alles oder nichts.
  - Die Signatur ist gegenüber der Spec erweitert (`p_export_id`, Mandant, Positionen mit Betrag/Konten, Format- und Schlüsselversion, Prüfwert, SHA-256). Grund: Die DB soll vergleichen, nicht glauben.
- **`src/lib/incoming/datev/`:**
  - `types.ts`: Vokabular, `BookingBatchWriter`.
  - `booking.ts`: eine Zeile je Steuergruppe. Steuer nachgerechnet (half-up wie `checks/calc.ts`), Gruppenbasis gegen die Positionen gegengeprüft. Summe = BT-112 exakt, sonst ausgeschlossen. Gutschrift und negativer Betrag entlasten das Aufwandskonto.
  - `preview.ts`: Vorschau und Lauf nutzen dieselbe Funktion.
  - `package.ts`: ZIP mit festem Datum, Originale byte-gleich, SHA-256. Fehlt eine Belegdatei, entsteht kein Paket; ebenso bei einem doppelten Pfad.
  - `run.ts`: Reihenfolge Einstellungen → Vorschau → Belege laden → Paket → Storage → RPC.
  - `queries.ts`, `actions.ts`, `log.ts` (geschlossenes Feld-Set ohne Beträge, Lieferanten oder Konten).
  - `tax-keys.ts`: leere Tabelle. `extf.ts`: `null`.
- **UI:**
  - `/stammdaten/datev`: Einstellungen.
  - `/eingang/export`: Sperrhinweise, Summen je Steuersatz, Auswahl mit Bestätigung, Ausgeschlossene mit Grund und Link, Laufliste mit Download.
  - Kontierungsbereich auf `/eingang/[id]`.
- **Routen:**
  - `POST /api/incoming/datev-export` (rate-limited, `DATEV_EXPORT_LIMIT`).
  - `GET /api/incoming/datev-export/[id]`: Signed URL; der Pfad wird nachgerechnet.
- **Tests:**
  - Die SQL-Tests 17 und 20 setzen `exported` jetzt über die Marke, weil der direkte Weg absichtlich geschlossen ist.
  - SQL-Test 22 ist in der CI.

### Entscheidungen
- **Beträge aus nachgerechneten Werten, Prüfwert BT-112.** Weicht die Summe der nachgerechneten Gruppen vom ausgewiesenen Brutto ab, ist der Beleg ausgeschlossen (`amount_mismatch`, „bitte manuell buchen“). Typischer Fall: Gruppensteuer je Position gerundet, von Spec 20 als BR-CO-17-Warnung zugelassen. Mit dem Steuerberater klären, ob solche Belege künftig mit der ausgewiesenen Steuer gebucht werden sollen.
- **Gate `incoming_checks` mitbenutzt** statt eines neuen Secrets. Es ist derselbe Serverpfad der Eingangsseite; keine neue Variable.
- **Verwaistes Paket:** Scheitert die RPC nach der Ablage, bleibt eine ZIP ohne Lauf liegen. Die Nutzersession kann sie nicht löschen (GoBD, keine DELETE-Policy), und ohne Lauf ist sie kein Export.

### Verifikation (04.10.2026)
- `npm run typecheck`, `npm run lint`, `npm run build`: grün.
- `npm test`: 23 Dateien, **423 grün**, davon neu 37 in `datev-booking.test.ts` und `datev-package.test.ts`. Beträge sind von Hand gerechnet, Randfälle: x,xx5, Gutschrift, negativer Betrag, gemischte und 0-%-Sätze, Basismenge mit Belegnachlass, Ausschlussgründe, leere Schlüsseltabelle.
- **SQL-Tests:** 18 von 18 grün auf lokalem PostgreSQL 16 mit Supabase-Attrappe. Neu ist Test 22:
  - Einstellungen nötig, `exported` nur über den Lauf, Storage-Pfad.
  - Atomarität in sieben Varianten: nicht freigegeben, Betrag, Konto, Prüfwert, fehlendes Paket, fehlendes Gate, doppelter Beleg.
  - Kein zweiter Export, Unveränderbarkeit, Mandantengrenze.
- **Gegenproben:**
  - Ohne Export-Trigger wird Test 22 rot (2a), ohne Storage-Prüfung ebenfalls (4g), ohne Append-only-Trigger auch (7e).
  - Ohne Statusprüfung in der RPC bleibt er grün, weil der Status-Guard aus Spec 17 `checked → exported` zusätzlich abweist. Die Prüfung in der RPC ist also doppelt abgesichert, nicht ungetestet wirksam.
- **End-to-End mit dem App-Code** (supabase-js mit signiertem JWT gegen PostgREST 12.2.3; Storage-Attrappe, die Zeilen als der Nutzer in `storage.objects` schreibt, also mit RLS):
  - Drei UBL-Belege eingelesen und freigegeben: 380,80 €, 380,80 € und eine Gutschrift über 35,70 €.
  1. Ohne Einstellungen: 409 `settings_missing`, nichts geändert.
  2. Ausgelieferter Stand: 503 `format_unavailable`, nichts geändert.
  3. Vorschau ohne Konten: alle drei `accounts_missing`.
  4. Mit Konten (ein Beleg mit abweichendem Aufwandskonto 4940): drei exportierbar. Je Satz: 19 %, netto 610,00, Steuer 115,90, brutto 725,90. Prüfwert 797,30. Von Hand: 2 × 380,80 + 35,70 = 797,30; 761,60 − 35,70 = 725,90.
  5. Auswahl mit nicht freigegebenem Beleg: 409, alle vier unverändert, kein Lauf.
  6. Lauf mit Test-Schreiber und Test-Schlüsseln: drei Belege `exported`, ein Lauf. Das Paket hat 4 Dateien, der SHA-256 stimmt, alle 3 Originale sind byte-gleich, die Gutschrift steht als `expense_credit` im Stapel.
  7. Zweiter Export derselben Belege: 409, weiterhin ein Lauf.
  8. Exportierten Beleg ändern: vom Guard abgewiesen. Seine Kontierung ändern: ebenfalls abgewiesen.
  9. Ablage scheitert (Lauf-ID schon vergeben): 502 `storage_unavailable`, der Beleg bleibt `approved`, kein neuer Lauf.
  10. RPC ohne Gate: abgewiesen.
  11. `exported` per UPDATE: abgewiesen.
- PII-Inventar deckungsgleich (379 Zeilen).

### Offen
1. ~~Formatquelle~~ — erledigt 16.10.2026 (siehe Nachtrag A1).
2. **Steuerschlüssel-Tabelle** ist befüllt, die **Abstimmung mit dem Steuerberater** steht aus. Danach `reconciled: true`. Stand 29.10.2026: Es gibt noch keine Kanzlei. Die Fragen an sie stehen fertig in `references/runbooks/datev-importprobe.md`.
3. ~~Wertebereiche~~ — erledigt 16.10.2026 (Migration `20261016090000`).
4. **Import-Probe** in einer DATEV-Testumgebung oder beim Steuerberater. Danach `importVerified: true`. Zu klären: BU-Schlüssel dreistellig oder vierstellig, CP1252 oder UTF-8. Seit 29.10.2026 gibt es dafür eine Datei: `tools/datev-probepaket.ts` baut das Paket über `assembleDatevPackage`, also mit demselben Code wie der Export, ohne Lauf und ohne Statusänderung. Mit `--berater`/`--mandant` geht die Probe in einen Test-Mandanten. Ablauf und Freigabe stehen im Runbook.
5. ~~Visual Verification Loop~~ — erledigt 29.10.2026, siehe Nachtrag unten. Offen bleibt nur die **befüllte Laufliste**: Solange der Export gesperrt ist, entsteht kein Lauf, und einen per SQL vorzutäuschen hieße, Append-only- und Reservierungs-Trigger auszuhebeln. Nachholen mit der ersten Import-Probe.
6. Nebenbefund: `checks/calc.ts` und `checks/mandatory.ts` verweisen auf „guidelines 029“, den Eintrag gibt es nicht. DATEV steht deshalb als 030.

### Nachtrag 29.10.2026 — Visual Verification Loop
Lokaler Stack, im Browser, Light und Dark:
- **Konto ohne Belege und ohne Einstellungen** (`import-b@`): beide Sperrhinweise („Einstellungen fehlen", „Format noch nicht freigegeben"), Leerzustand der Vorschau, „Noch kein Exportlauf".
- **Einstellungen:** Beraternummer 999 → „Beraternummer liegt zwischen 1001 und 9999999"; korrigiert → gespeichert. Mandanten getrennt (A und B je eigene Werte).
- **Vorschau mit Ausschlüssen** (`import-a@`): freigegebener Beleg ohne Konten → „Kontierung fehlt"; nach Standard-Kontierung des Lieferanten bzw. Abweichung der Rechnung exportierbar. Summen je Satz: S 19 % 320,00 / 60,80 / 380,80 €, S 7 % 320,00 / 22,40 / 342,40 €. Steuerfreier Beleg (E, 0 %, § 4 Nr. 14) → „Kein abgestimmter Steuerschlüssel" — nicht geraten.
- **Sperre:** Button und Auswahl gesperrt mit Grund. `POST /api/incoming/datev-export` direkt mit der Sitzung → 503 `format_unavailable`, kein Lauf, alle Belege bleiben `approved`.
- **Außerhalb des Exports gebucht:** Grund und Notiz Pflicht; danach verschwindet der Beleg aus der Vorschau, die Detailseite zeigt Grund, Notiz und Zeit, die Kontierung ist nicht mehr bearbeitbar.
- **Behoben:** Nach einem Validierungsfehler leerte React das Formular — in den DATEV-Einstellungen alle Felder, in der Kontierung beide Konten (und in den Toleranzen von Spec 21 die Eingabe). Die Actions geben die Rohwerte im Fehlerfall zurück (`values`, wie `ProfileFormState.values`), die Formulare belegen daraus vor. Im Browser gegengeprüft: Eingaben bleiben stehen, nach dem Speichern gilt der gespeicherte Stand.
