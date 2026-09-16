# 22 — Eingang: DATEV-Export

**Status:** ⏳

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
- [ ] **Formatquelle belegt:** Header-Aufbau, Feldreihenfolge, Pflichtfelder, Zeichenkodierung, Trenn- und Dezimalzeichen, Datumsformat des Buchungsstapels sowie der Weg zur Belegverknüpfung (Beleglink/Beleg-GUID, ggf. `document.xml`) stammen aus der **offiziellen DATEV-Entwicklerdokumentation**. Quelle und Formatversion stehen im Code-Kommentar und in guidelines. Nichts davon aus dem Gedächtnis.
- [ ] **Einstellungen** `/stammdaten/datev`: Beraternummer, Mandantennummer, Wirtschaftsjahresbeginn, Sachkontenlänge, Kontenrahmen (SKR03/SKR04). Validiert, RLS, PII-Inventar. Ohne vollständige Einstellungen ist der Export gesperrt, mit klarem Hinweis.
- [ ] **Kontierung** je Lieferant: Kreditorenkonto und Standard-Aufwandskonto. Je Eingangsrechnung überschreibbar, solange vor `exported`. Fehlt eine Kontierung, kommt der Beleg nicht in den Export und wird mit Grund gelistet.
- [ ] **Steuerschlüssel:** Zuordnung Steuerkategorie/-satz → DATEV-BU-/Steuerschlüssel je Kontenrahmen als **versionierte Tabelle im Code** mit Quelle. Unbekannte Kombination (z. B. Reverse Charge ohne Zuordnung) → Beleg ausgeschlossen, nicht geraten. Die Tabelle ist vor dem ersten produktiven Export mit dem Steuerberater abzustimmen (offener Punkt im Debrief).
- [ ] **Buchungssätze** `src/lib/incoming/datev/booking.ts`: eine Zeile je Steuersatz einer Rechnung, Beträge mit `decimal.js` aus den **nachgerechneten** Werten (Spec 20), nicht aus den gelieferten Strings. Soll/Haben-Kennzeichen für Gutschrift (381) korrekt. Summe aller Zeilen = Bruttobetrag der Rechnung (Test).
- [ ] **CSV-Erzeugung** `datev/extf.ts`: exakt nach Formatquelle. Texte aus Lieferantendaten (Buchungstext, Belegfeld) werden auf die zulässige Länge und den Zeichensatz gebracht. Nicht darstellbare Zeichen führen zu einem klaren Fehler je Beleg (guidelines 024: vollständig oder gar nicht). Zellen mit Formel-Präfix werden entschärft, falls jemand die CSV in einer Tabellenkalkulation öffnet.
- [ ] **Paket** als ZIP: Buchungsstapel + Belegdateien (Originaldatei aus Storage, unverändert) + ggf. Belegverzeichnis nach Formatquelle. Beleg-ID je Rechnung stabil und im Datensatz gespeichert.
- [ ] **Export-Lauf** über eine RPC `export_incoming_invoices(ids uuid[])`: prüft in **einer Transaktion**, dass alle IDs zum Mandanten gehören und `approved` sind, legt `datev_exports` (Zeitpunkt, Nutzer, Anzahl, Formatversion, Summen-Prüfwert) und `datev_export_items` an und setzt die Belege auf `exported`. Schlägt ein Beleg fehl, wird **nichts** exportiert.
- [ ] Die ZIP-Datei eines Laufs wird im Storage abgelegt (GoBD, 10 Jahre) und kann erneut heruntergeladen werden. Ein zweiter Export derselben Belege ist ausgeschlossen (DB), eine erneute Übertragung läuft über den gespeicherten Lauf.
- [ ] **UI** `/eingang/export`: Vorschau der exportierbaren Belege (Anzahl, Summe je Steuersatz, ausgeschlossene Belege mit Grund), Bestätigung, Liste vergangener Läufe mit Download. Rate-limited.
- [ ] **Negativfälle:** Export eines fremden oder nicht freigegebenen Belegs per API → abgewiesen, nichts geändert; Änderung eines exportierten Belegs → DB weist ab; Export ohne DATEV-Einstellungen → gesperrt; Storage nicht erreichbar → Transaktion nicht festgeschrieben, Belege bleiben `approved`.
- [ ] Logs: Lauf-ID, Anzahl, Dauer, Fehlercode. Keine Beträge, Lieferanten oder Kontonummern.
- [ ] `npm run typecheck`, `lint`, `build`, `npm test` grün.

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
_Nach Abschluss ausfüllen._ Offener Punkt schon jetzt: Steuerschlüssel-Tabelle mit dem Steuerberater abstimmen.
