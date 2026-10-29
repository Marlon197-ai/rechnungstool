# 21 — Eingang: Bestellungen & Abgleich

**Status:** ✅ Code vollständig und verifiziert (Unit, SQL, Durchlauf aller Validation-Szenarien gegen PostgREST, Build). Visual Verification Loop und Browser-E2E am 29.10.2026 gegen den lokalen Stack nachgeholt; dabei ein Formular-Bug behoben, siehe Debrief.

## Ziel
Nach diesem Paket kennt die App **Bestellungen** und gleicht jede Eingangsrechnung dagegen ab (2-Wege-Abgleich: Bestellung ↔ Rechnung). Bestellungen kommen über eine abstrakte Quelle `PurchaseOrderSource`. Die erste Implementierung ist ein **CSV-Import**, das eigentliche ERP wird angeschlossen, sobald feststeht, welches. Abweichungen bei Menge, Preis, Lieferant oder eine Überfakturierung erscheinen als Befunde an der Rechnung und fließen in die Freigabe aus Spec 20 ein.

## Abhängigkeiten
- **Spec 20** — Prüfstufe (`checks/run.ts`), Befund-Mechanik, Freigabe-Guard, Lieferanten-Schlüssel.
- **Spec 17** — Befundtyp `po_mismatch`, Mandantenmodell.
- **Spec 18** — Bestellnummer/Käuferreferenz (BT-13/BT-10) im `IncomingInvoice`.

## Entscheidung (bitte bestätigen, sobald das ERP feststeht)
Das ERP-System ist offen (Nutzerentscheidung 16.09.2026). Deshalb definiert diese Spec nur die **Schnittstelle** und eine CSV-Implementierung. Ein ERP-Adapter ist später eine neue Implementierung von `PurchaseOrderSource` plus Sync-Job im Worker. Zugangsdaten liegen dann ausschließlich in `.env.worker`, nie im App-Bundle. Die Wahl des ERP bekommt eine eigene guidelines-Entscheidung (Auftragsverarbeitung, Auth-Verfahren).

## Out of Scope
- **Konkreter ERP-Adapter**, zeitgesteuerter Sync → sobald das System feststeht (eigene Spec).
- **3-Wege-Abgleich** mit Wareneingang/Lieferschein → später.
- **Bestellungen in der App anlegen oder ändern** (Formular). Bestellungen sind führend im ERP, die App spiegelt sie nur.
- **Automatische Freigabe** bei vollem Match. Die Freigabe bleibt eine Nutzerhandlung (Spec 20).
- **Fremdwährung**, Rahmenverträge/Abrufbestellungen.

## Akzeptanzkriterien
- [x] Migration: `purchase_orders` (Org, Lieferant, Bestellnummer, Bestelldatum, Status `open | partially_invoiced | closed`, `source`, `external_id`, `synced_at`) und `purchase_order_lines` (Positionsnummer, Artikelnummer, Beschreibung, Menge, Einheit, Netto-Einzelpreis, Steuersatz). Beträge und Mengen sind `numeric`. Eindeutig: `(organization_id, source, external_id)`. RLS über `private.is_member`, PII-Inventar.
- [x] Interface `src/lib/incoming/po-source/types.ts`: `PurchaseOrderSource { readonly id: string; fetch(since: Date | null): AsyncIterable<PurchaseOrderRecord> }`. `PurchaseOrderRecord` ist ein zod-Schema, jede Quelle liefert genau dieses Objekt (Adapter-Prinzip aus guidelines 002/027).
- [x] **Sync** `src/lib/incoming/po-source/sync.ts`: validiert jeden Datensatz, Upsert über `(source, external_id)`. **Idempotent:** zweimaliger Import derselben Datei ändert nichts. Ungültige Zeilen werden gesammelt gemeldet (Zeilennummer + Feld), gültige trotzdem übernommen. Ein Lauf ist mandantengebunden.
- [x] **CSV-Quelle** `po-source/csv.ts`: festes, dokumentiertes Spaltenformat (Vorlage zum Download), UTF-8 und Semikolon, deutsches Dezimalkomma, Größen- und Zeilenlimit. Upload in der App unter `/eingang/bestellungen`, am Inhalt geprüft. Parser-Bibliothek nur mit freizügiger Lizenz (vorher nachsehen).
- [x] **Zuordnung** `src/lib/incoming/match.ts`: (1) Bestellnummer aus der Rechnung, normalisiert → exakter Treffer im Mandanten; (2) sonst genau **eine** offene Bestellung desselben Lieferanten mit passender Summe innerhalb der Toleranz → Vorschlag mit `warning`, keine stille Zuordnung; (3) sonst `no_po` (`warning`). Mehrdeutige Kandidaten → keine Zuordnung, Befund mit Kandidatenliste.
- [x] **Positionsabgleich:** über Artikelnummer, sonst normalisierte Beschreibung. Ungeklärte Positionen werden gemeldet, nicht geraten. Prüft mit `decimal.js`: Lieferant der Bestellung = Rechnungslieferant; Einzelpreis innerhalb Toleranz; Menge ≤ bestellte Menge **abzüglich bereits freigegebener Rechnungen** (Überfakturierung über mehrere Teilrechnungen erkennen).
- [x] **Toleranzen** je Mandant konfigurierbar (Preis relativ und absolut, Menge relativ), Default 0 % Menge und 0,5 % / 1,00 € Preis. Werte validiert, Änderung protokolliert.
- [x] Ergebnis `matched | partial | mismatch | no_po` an der Eingangsrechnung. Zuordnungen Position ↔ Bestellposition in `incoming_invoice_po_matches`. Abweichungen als `po_mismatch`-Befunde (`error` bei Lieferant falsch oder Überfakturierung, sonst `warning`). Die Prüfstufe aus 20 ruft den Abgleich auf, der Freigabe-Guard greift unverändert.
- [x] Nutzer kann eine Zuordnung **manuell** setzen oder lösen (vor `approved`). Danach laufen die Prüfungen neu.
- [x] Bei Freigabe wird der Status der Bestellung (`partially_invoiced`/`closed`) aus den freigegebenen Mengen **abgeleitet**, nicht von Hand gepflegt.
- [x] **UI:** Bestellliste mit Importlauf-Ergebnis, Abgleich-Tab in `/eingang/[id]` (Rechnungsposition neben Bestellposition, Abweichung hervorgehoben).
- [x] **Negativfälle:** Bestellung eines fremden Mandanten ist weder sichtbar noch zuordenbar (auch nicht per manueller ID über PostgREST); CSV mit Formel-Präfixen (`=`, `+`, `-`, `@`) wird als Text gespeichert und nie ausgewertet; kaputte CSV → Fehlerliste, keine Teiltransaktion mit inkonsistenter Bestellung (Kopf ohne Positionen).
- [x] `npm run typecheck`, `lint`, `build`, `npm test` grün.

## Tasks
1. **Docs:** Lizenz der CSV-Bibliothek prüfen; BT-13/BT-10 und Positions-Referenz auf Bestellposition (BT-132) in CII/UBL nachschlagen.
2. Migration Bestellungen, Positionen, Matches, Toleranz-Einstellungen, PII-Inventar.
3. `PurchaseOrderRecord`-Schema, Interface, Sync, CSV-Quelle + Unit-Tests (Idempotenz, Fehlerzeilen, Dezimalkomma).
4. `match.ts` + Unit-Tests (eindeutig, mehrdeutig, Teilrechnungen, Überfakturierung, Toleranzgrenzen genau auf der Kante).
5. Einhängen in `checks/run.ts`, manuelle Zuordnung, Bestellstatus-Ableitung.
6. UI Bestellungen + Abgleich-Tab.
7. `docs`-Abschnitt in der Spec bzw. `references/`: „Wie ein ERP-Adapter angeschlossen wird" (Interface, Worker-Job, Secrets).
8. SQL-Test `supabase/tests/21-purchase-orders.test.sql` in die CI.
9. Verifikation nach `rules/verification.md`.

## Validation
- **Unit-Tests** Sync und Matching — Ausgabe zeigen.
- **Echter Durchlauf:** CSV mit drei Bestellungen importieren, zweimal importieren (keine Änderung) → XRechnung mit passender Bestellnummer → `matched`; Rechnung mit +5 % Preis → `po_mismatch` `warning`; zwei Teilrechnungen, die zusammen mehr als bestellt ergeben → zweite `error`; Rechnung ohne Bestellbezug → `no_po`.
- **RLS** mit zwei Test-Usern inkl. manueller Zuordnung einer fremden Bestellung per PostgREST.
- **Visual Verification Loop:** Bestellliste, Importfehler, Abgleich-Tab mit und ohne Abweichung, Light/Dark.
- `npm run typecheck`, `lint`, `build`, `npm test` — Ausgabe zeigen.

## Relevante Rules/Skills
- `rules/invoicing.md` — Decimal, kein Float.
- `rules/security.md` — Upload am Inhalt prüfen, Secrets nur im Worker, RLS, Logs ohne Beträge.
- `rules/design-system.md`, `rules/verification.md` — „Schema + RLS", „UI-Komponente".
- `guidelines.md` 002, 008, 027.

## Debrief

**Abgeschlossen am 03.10.2026, bis auf den Visual Verification Loop.**

### Gebaut
- **Docs (Task 1):** `csv-parse` 7.0.3, MIT-Lizenz, exakt gepinnt. BT-155 (Artikelnummer des Verkäufers) und BT-132 (Referenz auf die Bestellposition) in beiden Syntaxen:
  - CII: `SpecifiedTradeProduct/SellerAssignedID`, `SpecifiedLineTradeAgreement/BuyerOrderReferencedDocument/LineID`.
  - UBL: `Item/SellersItemIdentification/ID`, `OrderLineReference/LineID`.
  - Beide Felder stehen jetzt in `IncomingInvoice` (`articleNumber`, `orderLineReference`) und in `incoming_invoice_lines`.
- **Migration `20261003120000_spec21_purchase_orders.sql`:**
  - Tabellen `purchase_orders`, `purchase_order_lines`, `incoming_invoice_po_matches`, `purchase_order_tolerances` (Änderungen protokolliert in `purchase_order_tolerance_log`, append-only) und `purchase_order_sync_runs`.
  - Mandantengrenze über zusammengesetzte Fremdschlüssel `(id, organization_id)`. Eine fremde Bestellung lässt sich deshalb auch per PostgREST nicht zuordnen; der FK schlägt fehl.
  - `upsert_purchase_order`: atomar je Bestellung, liefert `created`/`updated`/`unchanged`. Bei `unchanged` wird nichts geschrieben, auch `synced_at` nicht.
  - `apply_po_match`: Gate `incoming_checks`, schreibt nur `po_mismatch`-Befunde und markiert den Beleg nicht als veraltet.
  - Bestellstatus über den Trigger `private.refresh_purchase_order_status`, abgeleitet aus den freigegebenen Mengen, auch rückwärts. Die Spalte `status` ist für `authenticated` nicht beschreibbar.
- **Quelle und Sync:**
  - `po-source/types.ts`: `PurchaseOrderRecord` (zod) und `PurchaseOrderSource`.
  - `po-source/csv.ts`: Semikolon, UTF-8 mit oder ohne BOM, Dezimalkomma und deutsches Datum. Limits für Größe und Zeilen. Formel-Präfixe bleiben Text.
  - `po-source/sync.ts`: Problem-Meldungen nur mit Zeile, Feld und Code.
  - Vorlage unter `/vorlagen/bestellungen.csv`.
  - Import `POST /api/purchase-orders/import`: am Inhalt geprüft, mit Rate-Limit.
- **Abgleich `match.ts`:** reine Funktion mit Decimal.
  - Zuordnung in dieser Reihenfolge: Bestellnummer, dann eine eindeutige offene Bestellung desselben Lieferanten mit passender Summe (`warning`), sonst `no_po`.
  - Position ↔ Bestellposition über BT-132, dann Artikelnummer, dann normalisierte Beschreibung.
  - Toleranzkanten inklusiv. Überfakturierung über alle bereits freigegebenen Teilrechnungen. Gutschriften (381) werden nicht abgeglichen.
  - `checks/po.ts` lädt alle Mengen und Preise als Text (`::text`) und läuft in `applyIncomingChecks` **vor** `apply_incoming_checks`, damit der Status aus allen Befunden entsteht.
- **UI:**
  - `/eingang/bestellungen`: Import mit Fehlerliste, letzte Läufe, Bestellliste, Toleranz-Formular.
  - Abgleich-Abschnitt auf `/eingang/[id]`: Rechnungsposition neben Bestellposition, Abweichung hervorgehoben, manuell zuordnen oder lösen bis zur Freigabe.
- **Doku:** `references/erp-adapter.md` erklärt, wie ein ERP-Adapter angeschlossen wird (Task 7).

### Entscheidungen
- **Eine fehlerhafte CSV-Zeile verwirft die ganze Bestellung,** nicht nur die Zeile. Sonst entstünde eine Bestellung mit fehlenden Positionen, und der Abgleich meldete falsche Überfakturierungen. Andere Bestellungen derselben Datei werden trotzdem übernommen.
- **`upsert_purchase_order` ist SECURITY DEFINER mit expliziter Prüfung** von `is_member` und `account_locked`, sobald eine Nutzersitzung besteht. Als INVOKER scheiterte die Funktion am Schema `private`, und das Grant auf die Hilfsfunktion sollte nicht an `authenticated` gehen. Der Worker (`service_role`) übergibt den Mandanten ausdrücklich.
- **Eine entfallene Bestellposition, auf die schon eine Rechnung verweist,** lässt die ganze Bestellung unverändert (`order_line_in_use`). Die App löscht keine Zuordnungen still.
- **Nach der Freigabe sind die Zuordnungen eingefroren** (Guard-Trigger). Der abgeleitete Bestellstatus beruht damit auf festen Mengen.

### Verifikation (03.10.2026)
- `npm run typecheck`: 0 Fehler. `npm run lint`: sauber. `npm run build`: grün.
- `npm test`: 21 Dateien, **386 Tests grün**, davon neu 27 in `incoming-match.test.ts` (Kanten genau auf der Toleranz, mehrdeutig, Teilrechnungen, Überfakturierung) und 25 in `incoming-po-csv.test.ts` (Idempotenz, Fehlerzeilen, Dezimalkomma, Formel-Präfixe, BOM).
- **SQL-Tests:** 17 von 17 grün auf lokalem PostgreSQL 16 mit Supabase-Attrappe, darunter `21-purchase-orders.test.sql` (Sync, Mandantengrenze inkl. manueller Zuordnung einer fremden Bestellung, Gate, Statusableitung, Einfrieren, Toleranz-Protokoll, Freigabe-Guard). Test 21 ist in der CI eingetragen.
- **Echter Durchlauf** mit dem App-Code (supabase-js, signierter JWT) gegen PostgREST 12.2.3:
  - CSV mit drei Bestellungen: erster Import 3 neu, zweiter Import 3 unverändert.
  - UBL mit Bestellnummer PO-4711 → `matched`.
  - Preis +5 % → `po_price_deviation` (`warning`).
  - Teilrechnung 3 von 4 freigegeben → Bestellung `partially_invoiced`. Weitere Rechnung über 2 → `po_over_invoiced` (`error`; dass ein solcher Befund die Freigabe sperrt, prüft SQL-Test 21, Abschnitt 7). Rechnung über 1 → freigegeben, Bestellung `closed`.
  - Rechnung ohne Bestellbezug → `po_missing` (`warning`, Status `no_po`).
  - Der Listenfilter „nur mit Fehlerbefunden" aus Spec 20 zeigt den überfakturierten Beleg.
- **PII-Inventar** deckungsgleich (`scripts/check-pii-inventar.ts`).

### Nachtrag 29.10.2026 — Visual Loop und Browser-E2E
Lokaler Stack, im Browser:
- **CSV-Import:** fehlerhafte Datei → „2 abgewiesen" mit sechs Meldungen nur aus Zeile, Feld und Code; gültige Datei → 2 neu (PO-4711 340,00 €, PO-4712 260,00 €); dieselbe Datei erneut → „0 neu · 2 unverändert". Läufe erscheinen unter „Letzte Importläufe".
- **Abgleich ohne Abweichung:** a1 → PO-4711 über Bestellnummer, Positionen über Artikelnummer und BT-132, „Passt zur Bestellung". Nach der Freigabe springt PO-4711 auf „Vollständig berechnet".
- **Abgleich mit Abweichung:** a5 → PO-4712, Preis 100,00 € gegen 80,00 € (`po_price_deviation`), 200 gegen 100 Stück (`po_over_invoiced`), je Zeile markiert.
- **Manuell zuordnen und lösen:** a5 → PO-4711 („manuell zugeordnet", Prüfung neu, Preiswarnung entfällt), zurück auf PO-4712, dann „Keine Bestellung".
- **Toleranzen:** 2,5 % gespeichert; ungültiger Wert → Fehlermeldung. Die Eingabe ging dabei zunächst verloren — im Visual Loop von Spec 22 behoben (Rohwerte im Fehlerfall zurück).
- Light/Dark gesehen.
- **Bug gefunden und behoben:** Nach „Zuordnung übernehmen" zeigte die Auswahl wieder die *alte* Bestellung — React setzt das Formular nach der Action zurück, und bei `<select>` übernimmt es einen geänderten `defaultValue` nicht. Ein zweiter Klick hätte still die alte Bestellung zugeordnet. `po-assign-form.tsx`: `key={currentId}` baut das Feld neu auf. Derselbe Fehler steckte in `datev-settings-form.tsx` (Spec 22, Kontenrahmen): gespeichert SKR04, angezeigt SKR03, das nächste Speichern hätte SKR03 zurückgeschrieben — in der DB belegt, gleich behoben, beide Richtungen im Browser gegengeprüft. `<input>` ist nicht betroffen (Toleranzen geprüft).

### Offen
- **Konkreter ERP-Adapter:** eigene Spec, sobald das System feststeht (`references/erp-adapter.md`).
