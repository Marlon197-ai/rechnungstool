# 23 A — Angebote: Datenmodell und Übernahme in die Rechnung

**Status:** ✅ (18.11.2026)

## Ziel
Ein Angebot wird in der App geschrieben, gespeichert und beliebig oft bearbeitet. Per Klick „Rechnung erstellen“ öffnet sich das vorhandene Rechnungsformular vorbefüllt; beim Speichern entsteht ein Rechnungsentwurf, das Angebot bekommt seine Nummer `AN-JJJJ-NNNN` und steht danach auf `invoiced`. Niemand tippt Positionen zweimal.

## Abhängigkeiten
- 05 (Formular, `FormInvoiceInput`, `createDraft`), 06/07 (Generator, Finalisierung — unverändert benutzt), 14 (PII-Inventar, Löschlauf), Review M2 (Grants/Default-Privilegien).
- Teil B (`specs/23b-angebote-pdf-status.md`, später): PDF, Versenden, `sent|accepted|declined`, neue Version.

## Entscheidungen (guidelines 035)
1. **Eigenes Modell** `quotes`/`quote_items`, nie Zeilen in `invoices` — sonst gerieten Angebote in Nummernkreis, Umsatz und GoBD-Trigger (gleiche Logik wie guidelines 027).
2. **Ohne KI:** Positionen liegen strukturiert vor; Übernahme ist ein deterministischer Adapter (Kernprinzip 2).
3. **Nummer bei Übernahme** (Nutzerentscheidung 18.11.2026): Entwürfe sind nummernlos; `AN-JJJJ-NNNN` wird atomar vergeben, wenn die Rechnung angelegt wird. In 23 B rückt die Vergabe auf „Versenden“ vor; ein bereits nummeriertes Angebot behält seine Nummer.
4. **Eine Rechnung je Angebot** (Nutzerentscheidung 15.11.2026), erzwungen per Unique-Index auf `invoices.quote_id`.
5. **Verweis in der Rechnung:** BT-22 (Bemerkung) bekommt die Zeile „Bezug: Angebot AN-… vom …“. EN 16931 hat kein Angebotsfeld; geprüft wurden BT-12 (Contract reference) und BT-14 (Sales order reference, in UBL nur zusammen mit BT-13). Beide kennt unser Generator noch nicht — BT-12 als strukturierter Verweis ist ein möglicher Nachtrag, nicht Teil von 23 A.
6. **Status-Spalte vollständig angelegt** (`draft|sent|accepted|declined|invoiced`), in A benutzt nur `draft` und `invoiced` — B braucht keine Migration bestehender Zeilen.

## Out of Scope
PDF des Angebots, Versenden/Einfrieren, Annahme/Ablehnung, „Neue Version“, Status-Chips/Filter (alles 23 B). Upload fremder Angebote, Teil-/Abschlagsrechnungen, Kundenstamm, Online-Annahme, BT-12.

## Akzeptanzkriterien
- [x] `/angebote` listet die Angebote des eigenen Mandanten (Nummer oder „Entwurf“, Käufer, Datum, Gültig bis, Netto, Status); leerer Zustand mit Aufruf „Angebot anlegen“.
- [x] `/angebote/neu` legt ein Angebot an; Pflichtfelder wie beim Rechnungsentwurf, plus `validUntil` (≥ Angebotsdatum) und optionaler Einleitungstext. Summen rechnet der Server mit `calculateTotals` neu — Client-Werte werden ignoriert.
- [x] `/angebote/[id]` zeigt das Angebot; im Status `draft` bearbeitbar, im Status `invoiced` nur lesbar mit Link zur Rechnung.
- [x] „Rechnung erstellen“ öffnet `/rechnungen/neu?angebot=<id>` mit Käufer, Positionen, Kleinunternehmer-Flag und BT-22-Verweis vorbefüllt; Summen im Formular identisch mit dem Angebot (Decimal-Vergleich).
- [x] Speichern legt genau einen Rechnungsentwurf mit `quote_id` an, vergibt die Angebotsnummer und setzt `invoiced`. Doppelklick bzw. zweiter Request erzeugt keine zweite Rechnung und keine zweite Nummer.
- [x] Nummern sind je Mandant und Jahr lückenlos fortlaufend, auch bei gleichzeitigen Übernahmen (SQL-Test).
- [x] Wird der verknüpfte Rechnungsentwurf gelöscht, steht das Angebot wieder auf `draft` (Nummer bleibt) und kann erneut übernommen werden.
- [x] Ein Angebot im Status `invoiced` ist auf DB-Ebene unveränderbar (Inhalt, Positionen, Nummer); Löschen nur im Status `draft` und ohne Nummer.
- [x] Fremder Mandant sieht und ändert weder Angebote noch Positionen noch Zähler (RLS-Test); `anon` hat keinerlei Rechte.
- [x] Finalisierte Rechnung aus einem Angebot besteht den KoSIT-Lauf (XRechnung + ZUGFeRD).
- [x] PII-Inventar und Löschlauf (Spec 14) decken `quotes`/`quote_items` ab; keine PII/Beträge in Logs.

## Tasks
1. guidelines 035, Zeile 23 A in `implementierungsplan.md`.
2. Migration `2026111812xxxx_spec23a_quotes.sql`: `quotes` (organization_id, status, number, issue_date, valid_until, Käuferfelder wie `invoices`, intro, notes, small_business, Summen `numeric(14,2)`, `supersedes_quote_id`), `quote_items` (wie `invoice_items`), `quote_counters`; `invoices.quote_id` (nullable FK, nur im Entwurf setzbar, partieller Unique-Index); RLS über `is_member`; Grants nach M2-Muster; Trigger „unveränderbar außer `draft`“; RPCs `update_quote_draft`, `replace_quote_items` (Vorbild B5), Trigger auf `invoices`-Insert mit `quote_id` = Nummer vergeben falls leer + Status `invoiced` in derselben Transaktion (guidelines 035 P. 3); Rückfall auf `draft` beim Löschen des Entwurfs oder Storno.
3. SQL-Tests `supabase/tests/`: RLS fremder Mandant, Unveränderbarkeit, Nummern unter Gleichzeitigkeit, Doppelte Übernahme, Rückfall.
4. Types neu erzeugen.
5. `src/lib/quote/schema.ts` (`QuoteDraft` aus `draftBuyerSchema`, `draftLineSchema`, `draftSellerSchema` + `validUntil`, `intro`); `calculateTotals` auf die gemeinsame Zeilenform typisieren, nicht kopieren — testgetrieben.
6. `src/lib/quote/actions.ts`: `createQuote`, `updateQuote`, `deleteQuote` (Aufbau wie `src/lib/invoice/actions.ts`: `resolveContext`, Mandant explizit gefiltert).
7. Adapter `src/lib/invoice/adapters/quote.ts` → `quoteToFormInput()`; `createDraft` nimmt optional `quoteId`, legt die Rechnung an mit `quote_id`; ein Unique-Konflikt führt zur vorhandenen Rechnung.
8. UI: Navigationseintrag, `/angebote`, `/angebote/neu`, `/angebote/[id]`; Positionseditor und `totals-panel.tsx` aus `invoice-form.tsx` herauslösen und wiederverwenden.
9. E2E-Skript `scripts/e2e-quote-a.ts`: anlegen → bearbeiten → Rechnung erstellen → Doppelklick → finalisieren → KoSIT; fremder Mandant.

## Validation
- `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` grün; SQL-Tests lokal und im CI-Job `db`.
- E2E-Skript gegen lokalen Stack; KoSIT-Ausgabe im Debrief.
- Visual Loop (Claude in Chrome, nicht Playwright-MCP): Liste leer/befüllt, Formular inkl. Fehlerzustand, Detail `draft`/`invoiced`, jeweils Light + Dark, Hover/Focus.

## Relevante Rules/Skills
`rules/invoicing.md`, `rules/code-conventions.md`, `rules/design-system.md`, `rules/security.md`, `rules/verification.md`.

## Debrief
- **Länger als gedacht:** Der BT-22-Verweis. Die Nummer steht erst beim Insert fest, das Formular kennt sie beim Befüllen nicht. Lösung: Der Trigger läuft BEFORE INSERT und schreibt die Bezugszeile selbst (guidelines 035 P. 3/6). Der ursprünglich geplante RPC `link_quote_invoice` entfiel.
- **Falsche Annahme:** `calculateTotals` müsse „auf die gemeinsame Zeilenform typisiert“ werden — sie nahm schon `Pick<InvoiceDraft, "lines" | "smallBusiness">`. Es genügte, Positionsliste und § 19-Schema zu exportieren.
- **Nebenbefunde:** SQL-Test 24 (M1) lief nie in der CI; das PII-Dokument wich um die M1-Tabellen vom Inventar ab — beides behoben. Der PII-Parser liest nur Inserts mit fünf Werten je Tupel (`select … from (values …)` lehnt er ab).
- **Visual Loop:** Claude in Chrome sprang bei localhost auf „Neuer Tab“ zurück; Playwright gegen `next start` lief stabil (learning.md 18.11.).
- **Bekannte Grenze:** Der Rechnungsentwurfs-Editor zeigt gespeicherte Dezimalwerte weiter mit Punkt (`draftToFormInput`); beim Angebot jetzt mit Komma.
- **Für 23 B:** Nummernvergabe rückt auf „Versenden“; Rückfall dann auf `accepted`; `link_quote_on_invoice_insert` muss `sent`/`accepted` zulassen.
