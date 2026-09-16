# 21 — Eingang: Bestellungen & Abgleich

**Status:** ⏳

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
- [ ] Migration: `purchase_orders` (Org, Lieferant, Bestellnummer, Bestelldatum, Status `open | partially_invoiced | closed`, `source`, `external_id`, `synced_at`) und `purchase_order_lines` (Positionsnummer, Artikelnummer, Beschreibung, Menge, Einheit, Netto-Einzelpreis, Steuersatz). Beträge und Mengen sind `numeric`. Eindeutig: `(organization_id, source, external_id)`. RLS über `private.is_member`, PII-Inventar.
- [ ] Interface `src/lib/incoming/po-source/types.ts`: `PurchaseOrderSource { readonly id: string; fetch(since: Date | null): AsyncIterable<PurchaseOrderRecord> }`. `PurchaseOrderRecord` ist ein zod-Schema, jede Quelle liefert genau dieses Objekt (Adapter-Prinzip aus guidelines 002/027).
- [ ] **Sync** `src/lib/incoming/po-source/sync.ts`: validiert jeden Datensatz, Upsert über `(source, external_id)`. **Idempotent:** zweimaliger Import derselben Datei ändert nichts. Ungültige Zeilen werden gesammelt gemeldet (Zeilennummer + Feld), gültige trotzdem übernommen. Ein Lauf ist mandantengebunden.
- [ ] **CSV-Quelle** `po-source/csv.ts`: festes, dokumentiertes Spaltenformat (Vorlage zum Download), UTF-8 und Semikolon, deutsches Dezimalkomma, Größen- und Zeilenlimit. Upload in der App unter `/eingang/bestellungen`, am Inhalt geprüft. Parser-Bibliothek nur mit freizügiger Lizenz (vorher nachsehen).
- [ ] **Zuordnung** `src/lib/incoming/match.ts`: (1) Bestellnummer aus der Rechnung, normalisiert → exakter Treffer im Mandanten; (2) sonst genau **eine** offene Bestellung desselben Lieferanten mit passender Summe innerhalb der Toleranz → Vorschlag mit `warning`, keine stille Zuordnung; (3) sonst `no_po` (`warning`). Mehrdeutige Kandidaten → keine Zuordnung, Befund mit Kandidatenliste.
- [ ] **Positionsabgleich:** über Artikelnummer, sonst normalisierte Beschreibung. Ungeklärte Positionen werden gemeldet, nicht geraten. Prüft mit `decimal.js`: Lieferant der Bestellung = Rechnungslieferant; Einzelpreis innerhalb Toleranz; Menge ≤ bestellte Menge **abzüglich bereits freigegebener Rechnungen** (Überfakturierung über mehrere Teilrechnungen erkennen).
- [ ] **Toleranzen** je Mandant konfigurierbar (Preis relativ und absolut, Menge relativ), Default 0 % Menge und 0,5 % / 1,00 € Preis. Werte validiert, Änderung protokolliert.
- [ ] Ergebnis `matched | partial | mismatch | no_po` an der Eingangsrechnung. Zuordnungen Position ↔ Bestellposition in `incoming_invoice_po_matches`. Abweichungen als `po_mismatch`-Befunde (`error` bei Lieferant falsch oder Überfakturierung, sonst `warning`). Die Prüfstufe aus 20 ruft den Abgleich auf, der Freigabe-Guard greift unverändert.
- [ ] Nutzer kann eine Zuordnung **manuell** setzen oder lösen (vor `approved`). Danach laufen die Prüfungen neu.
- [ ] Bei Freigabe wird der Status der Bestellung (`partially_invoiced`/`closed`) aus den freigegebenen Mengen **abgeleitet**, nicht von Hand gepflegt.
- [ ] **UI:** Bestellliste mit Importlauf-Ergebnis, Abgleich-Tab in `/eingang/[id]` (Rechnungsposition neben Bestellposition, Abweichung hervorgehoben).
- [ ] **Negativfälle:** Bestellung eines fremden Mandanten ist weder sichtbar noch zuordenbar (auch nicht per manueller ID über PostgREST); CSV mit Formel-Präfixen (`=`, `+`, `-`, `@`) wird als Text gespeichert und nie ausgewertet; kaputte CSV → Fehlerliste, keine Teiltransaktion mit inkonsistenter Bestellung (Kopf ohne Positionen).
- [ ] `npm run typecheck`, `lint`, `build`, `npm test` grün.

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
_Nach Abschluss ausfüllen._
