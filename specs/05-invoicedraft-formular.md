# 05 — InvoiceDraft & Rechnungs-Formular

**Status:** ✅

## Ziel
Nach diesem Paket existiert die zentrale normalisierte Zwischenform `InvoiceDraft` (zod-Schema + TS-Typen) und der erste Adapter, der sie erzeugt: ein Rechnungs-Formular. Der Nutzer legt einen Rechnungsentwurf an — Käufer, Positionen (Beschreibung, Menge, Netto-Einzelpreis, Steuersatz), Leistungs-/Rechnungsdatum, optionaler Leitweg-ID und Freitext — und sieht **live** die deterministisch (Decimal) berechneten Netto-, Steuer- und Bruttosummen, gruppiert je Steuersatz. Entwürfe werden als `draft` in der Datenbank gespeichert, sind frei editier- und löschbar und bekommen **keine** Rechnungsnummer (erst beim Finalisieren, 007). Der Generator und die Finalisierung bauen ab hier ausschließlich auf `InvoiceDraft` bzw. der gespeicherten Entwurfszeile auf.

## Abhängigkeiten
- **Spec 04** (Verkäufer-Stammdaten): Die Verkäuferangaben des Entwurfs werden **live** aus dem Profil des aktiven Mandanten gelesen; `getProfileReadiness()` gated das Formular (Banner bei unvollständigem Profil). Der Kleinunternehmer-Modus des Profils steuert die Steuerlogik.
- **Spec 03** (Shell/Mandanten-Kontext): Das Formular lebt in der Shell unter `/rechnungen/neu` bzw. `/rechnungen/[id]`; `organization_id` kommt aus `getActiveOrg()`.
- **Spec 01**: `invoices`/`invoice_items` existieren mit den Trigger-relevanten Betragsspalten; hier kommt das volle Feldset dazu.

## Out of Scope
- **Finalisieren, Nummernvergabe, Verkäufer-Snapshot füllen, KOSIT-Gate** → 07. Hier legt die Migration nur die (nullable) Snapshot-Spalte an; der Entwurf liest den Verkäufer live aus dem Profil.
- **Generator (CII + PDF/A-3b), Formatwahl (ZUGFeRD/XRechnung) pro Rechnung** → 06. Kein Format wird hier erzeugt oder gewählt.
- **Rechnungsliste, Detailansicht, Export, Statusfilter** → 09. Hier nur der Einstieg „Neue Rechnung" + der Entwurfs-Editor.
- **Reverse Charge (AE), innergemeinschaftliche Lieferung (K)** → später. MVP kennt `S` (19/7) und `E` (Kleinunternehmer, 0 %). *Korrektur während der Umsetzung: hier stand `Z`; guidelines 019a hat das per KoSIT-Lauf widerlegt.*
- **Käufer-Stammdaten/CRM, Wiederverwendung früherer Empfänger** → nicht im MVP (Käufer wird pro Rechnung frei eingegeben).
- **Datei-/LLM-Adapter** → 10/11. `InvoiceDraft` muss ihn aufnehmen können, ohne Umbau.
- **Dokumentweite Nachlässe/Zuschläge (BG-20/21), Zahlungsbedingungen, Bankverbindung** → Backlog (Zahlungen projektweit out of scope). MVP: nur Positionsebene.

## Akzeptanzkriterien
- [x] Migration erweitert das Schema und ist per MCP angewandt, `get_advisors` (security) ohne neue Findings, TS-Typen neu generiert:
  - `invoices`: Käufer als **Spalten** (`buyer_name`, `buyer_address_line1/2`, `buyer_postal_code`, `buyer_city`, `buyer_country_code`, `buyer_vat_id`, `buyer_email`), `notes text`, `seller_snapshot jsonb` (nullable, 07 füllt), `tax_breakdown jsonb` (Steuergruppen).
  - `invoice_items`: `tax_category` (S/E, erweiterbar) und `unit_code` (Default `C62`).
- [x] `InvoiceDraft` liegt als **zod-Schema + abgeleiteter TS-Typ** unter `src/lib/invoice/draft/` und ist die einzige normalisierte Zwischenform: Verkäufer (aus Profil), Käufer, Positionen (`description`, `quantity`, `unitPrice` netto, `taxRate`, `taxCategory`, `unitCode`), `issueDate`, `serviceDate`, `buyerReference?`, `currency` (`EUR`), `documentType` (380), `notes?`, Kleinunternehmer-Flag + Hinweistext. Der CRM-Adapter passt ohne Schema-Umbau hinein.
- [x] **Formular-Adapter** (`src/lib/invoice/adapters/form.ts`) macht ausschließlich Normalisierung (Formularwerte → `InvoiceDraft`) — keine Berechnung, keine Persistenz, keine Formaterzeugung.
- [x] **Steuer-Engine** (`src/lib/invoice/tax/`, Decimal, nie Float): Positions-Netto = `menge × einzelpreis` (auf 2 NK gerundet, EN-16931-Regel); Aggregation **pro Steuergruppe** (`tax_category` + `tax_rate`): Basis = Σ Positions-Netto, Steuer = `Basis × Satz`; Summen = Σ Gruppen. Rundung an definierten Stellen (Position → Gruppe → Summe), nicht doppelt. Rundungsmodus aus dem KoSIT-Schematron bestätigt (half-up, `references/format-research.md` §1).
- [x] Die berechneten Summen einer gemischten Rechnung (z. B. Positionen 19% **und** 7%) stimmen mit einer unabhängig gerechneten Referenz **auf den Cent** überein; die `tax_breakdown` weist beide Gruppen getrennt aus.
- [x] **Live-Summen** im Formular (Client) nutzen dieselbe Engine wie der Server; beim Speichern rechnet der **Server** die maßgeblichen Summen neu (Client-Werte werden nie vertraut).
- [x] Entwurf anlegen/bearbeiten/löschen persistiert (Server Actions, RLS-gescopt auf den aktiven Mandanten). Ein gespeicherter Entwurf hat `status = 'draft'` und `number IS NULL`.
- [x] **Kleinunternehmer-Profil:** Positionen werden auf `tax_category = 'E'` (guidelines 019a, korrigiert von `Z`), `tax_rate = 0` gezwungen, kein USt-Ausweis, der §19-Hinweis ist im Draft als Befreiungsgrund BT-120 gesetzt. Ein Nicht-Kleinunternehmer-Profil nutzt `S` mit 19/7.
- [x] **Readiness-Gate:** Ist das Profil nicht `rechnungsbereit` (`getProfileReadiness`), zeigt das Formular ein prominentes Banner mit Link auf `/stammdaten`; Entwurf-Speichern bleibt möglich, die harte Sperre kommt beim Finalisieren (07).
- [x] **RLS-Isolation:** Ein Nutzer sieht/ändert nur Entwürfe seines Mandanten; Cross-Org-Zugriff greift nicht (Nachweis mit zweitem Kontext). Der `invoice_insert`-Policy-Check (`status = 'draft'`) greift.
- [x] Zustände gestaltet: leeres Formular (eine leere Position), Validierungsfehler am Feld (server-seitig), Speichern-Pending, Erfolg, mindestens eine Position erforderlich. Beträge mit `tabular-nums`, deutsche Notation (`1.234,56 €`).
- [x] Visual Verification (Light **und** Dark): leeres Formular, mehrere Positionen mit gemischten Sätzen, Live-Summen, Kleinunternehmer-Fall, Readiness-Banner, Fehlerzustand.
- [x] `npm run typecheck`, `npm run build`, `npm run lint` grün.

## Tasks
1. **Context7 (Pflicht):** EN-16931-Rundungsregeln und Rundungsmodus (kaufmännisch/half-up), Positions-/Summen-Betragsfelder (BT-131 Positions-Netto, BG-22/23 Summen, BG-23 Steueraufschlüsselung), `unit_code` (UN/ECE Rec 20, Default `C62`), `tax_category`-Codes (S/E, siehe 019a) — nicht aus dem Gedächtnis.
2. **Decimal-Dependency** ergänzen (`decimal.js` o. Ä.); als einzige Quelle für Geldarithmetik festlegen.
3. **Migration `invoice_full_fields`:** Käufer-Spalten, `notes`, `seller_snapshot jsonb`, `tax_breakdown jsonb` auf `invoices`; `tax_category` + `unit_code` auf `invoice_items`. Per MCP anwenden, `get_advisors`, TS-Typen neu generieren.
4. **`InvoiceDraft`-Schema** (`src/lib/invoice/draft/`): zod + TS. Getrennt: `InvoiceDraft` (normalisierte Eingaben) und die von der Engine berechneten Summen — die Engine erfindet keine Eingaben, das Modell rechnet nicht.
5. **Steuer-Engine** (`src/lib/invoice/tax/`): reine Funktionen, Decimal, gruppenweise Aggregation, definierte Rundungsstellen. Isoliert testbar (Referenzfälle: einfach 19%, gemischt 19/7, Kleinunternehmer 0%).
6. **Formular-Adapter** (`src/lib/invoice/adapters/form.ts`): Formularwerte → `InvoiceDraft`, nur Normalisierung.
7. **Persistenz** (`src/lib/invoice/actions.ts`, `"use server"`): `createDraft` / `updateDraft` / `deleteDraft` — zod-validiert, Server-seitige Neuberechnung der Summen + `tax_breakdown`, Insert/Update von `invoices` (status `draft`, keine Nummer) + `invoice_items`, RLS-gescopt.
8. **UI:** `(app)/rechnungen/neu/page.tsx` (neuer Entwurf) und `(app)/rechnungen/[id]/page.tsx` (Entwurf bearbeiten). Positions-Editor (Zeilen hinzufügen/entfernen), Käufer-Abschnitt, Datums-/Leitweg-Felder, Live-Summen-Panel, Readiness-Banner. Einstieg „Neue Rechnung" vom `/rechnungen`-Stub (03). shadcn-Formfelder auf Theme-Tokens.
9. **Verifikation** nach `rules/verification.md`: Typ „UI-Komponente" + „Schema/RLS"; Betragskorrektheit gegen unabhängige Referenz.

## Validation
- **Steuer-Engine (isoliert):** Referenzfälle rechnen und gegen von Hand ermittelte Sollwerte prüfen — einfache 19%-Rechnung, gemischt 19/7 (getrennte Gruppen), Kleinunternehmer 0%. Ausgabe zeigen. Nachweis, dass nicht doppelt gerundet wird (Position → Gruppe → Summe).
- **Persistenz/RLS:** Entwurf anlegen → `execute_sql` zeigt `status=draft`, `number IS NULL`, `total_*` und `tax_breakdown` korrekt, Positionen mit `tax_category`/`unit_code`. Zweiter Kontext sieht den Entwurf nicht. Cross-Org-Insert scheitert.
- **Kleinunternehmer:** Profil auf `is_small_business` → Formular erzwingt `E`/0% (019a, korrigiert von `Z`), kein USt-Ausweis, §19-Hinweis im Draft/Datensatz.
- **Live vs. Server:** Client-Summen und nach dem Speichern zurückgelesene Server-Summen sind identisch.
- **Readiness-Gate:** unvollständiges Profil → Banner + Link, Entwurf trotzdem speicherbar.
- **Visual Verification Loop** (`browser-use --headed`, Light + Dark) über alle Zustände.
- **Build-Gate:** `npm run typecheck`, `npm run build`, `npm run lint` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/invoicing.md` — `InvoiceDraft` als einzige Zwischenform, Adapter macht nur Normalisierung, Berechnung deterministisch mit Decimal, Steuergruppen pro Satz, EUR-only, Nummer erst beim Finalisieren.
- `rules/code-conventions.md` — Geld ausschließlich Decimal (nie `number`/`parseFloat`), `numeric` in der DB, Server Components Default, Mutation über Server Action, externe Eingaben zod-validiert, kein `any`.
- `rules/security.md` — RLS pro Mandant, server-seitige Validierung, keine PII/Beträge in Logs.
- `rules/design-system.md` — Formfelder, Positions-Editor, `tabular-nums` für alle Beträge, Zustände, deutsche Notation.
- `rules/verification.md` — Typ „UI-Komponente" + „Schema/RLS"; Beträge gegen unabhängige Referenz.
- `guidelines.md` 002 (Adapter), 006a (CII-Kern, `buyerReference`), 007 (Nummernkreis), 011 (Kleinunternehmer), 013 (`issue_date`/`service_date`).
- Context7 MCP — Pflicht bei EN-16931-Rundung, Betragsfeldern, `unit_code`, `tax_category`.

## Debrief

**Die falsche Annahme steckte in der Spec selbst.** Sie schrieb `tax_category = 'Z'` für den Kleinunternehmer fest — übernommen aus guidelines 011, wo es eine unbelegte Annahme war. 019 hatte die Frage ausdrücklich offen gelassen und eine empirische Klärung für Spec 13 vorgesehen. Das war zu spät: Die Steuer-Engine muss die Kategorie kennen, bevor sie den ersten Betrag rechnet. Die Klärung wurde nach 05 vorgezogen und als **019a** festgeschrieben — `E` mit Befreiungsgrund BT-120. Belegt mit KoSIT-Läufen aller drei Varianten in beiden Formaten, nicht per Zitat: `Z` + § 19-Hinweis scheitert reproduzierbar an **BR-Z-10**, `Z` ohne Hinweis validiert, kann den gesetzlich verlangten Hinweis aber strukturell nicht führen. Lehre für die folgenden Specs: Eine Spec darf eine offene Guideline-Frage nicht stillschweigend als entschieden übernehmen.

**Länger gedauert als gedacht: der Visual Verification Loop, nicht der Code.** Die Fachlogik (Engine, Adapter, Persistenz) war geradlinig und ließ sich isoliert prüfen — 43 + 29 Checks. Die Browser-Automatisierung kostete ein Vielfaches, und zwar an drei bekannten Stellen, die trotzdem wieder zugeschlagen haben: das Chrome-Fenster minimierte sich zwischendurch selbst (jeder `click_at_xy` lief danach lautlos ins Leere), Umlaute in Selektoren kamen über stdin cp1252-verstümmelt (`'Entwurf löschen'` fand den Button nicht — der Klick tat still nichts, und die Löschung schien fehlzuschlagen), und `Ctrl+A` selektiert über CDP nicht. Der stabile Weg steht jetzt in `learning.md`.

**Ein Defekt, den nur der Loop gefunden hat:** Die Validierungsmeldung lautete „Name des Rechnungsempf**ae**ngers fehlt" — die ASCII-Transliteration aus den Quelltext-Kommentaren war in zwei *nutzersichtbare* zod-Meldungen gerutscht. `typecheck`, `lint`, `build` und alle Logik-Checks waren grün; sichtbar wurde es erst im Screenshot. Behoben in `src/lib/invoice/draft/schema.ts`.

**Was gut lief:** Der Werte-Rückweg aus dem Spec-04-Debrief (`InvoiceFormState.values`) wurde von Anfang an mitgebaut — nach einem Validierungsfehler standen die Eingaben noch im Formular, der Bug aus 04 ist nicht wiedergekehrt. Und die Trennung „Draft enthält keine Summen" hat sich sofort ausgezahlt: Client-Vorschau und Server-Berechnung sind derselbe Code, die zurückgelesenen Werte stimmten ohne Nacharbeit auf den Cent.

## Nachtrag — 04.09.2026: eine dritte Stufe zwischen Hinweis und Fehler

Beim Arbeiten mit der laufenden App kam die Frage auf, warum sich ein **Leistungsdatum in der Zukunft** eingeben lässt. Antwort: weil es zulässig ist — EN 16931 führt BT-72 als optional, das KoSIT-Schematron prüft den Zeitbezug nicht, und Voraus- oder Anzahlungsrechnungen sind genau dieser Fall. Ein Riegel wäre also falsch; ein stilles Durchwinken aber auch, denn der Vertipper im Jahr fällt sonst erst auf, wenn der Beleg unveränderbar ist und nur noch Storno und Neuausstellung bleiben.

Deshalb `src/lib/invoice/hints.ts` als **dritte Verbindlichkeitsstufe** neben den beiden vorhandenen: `draft/schema.ts` weist ab (der Wert kommt nicht in die Zeile), `mandatory-fields.ts` blockiert das Festschreiben (die Angabe fehlt), `hints.ts` fragt nach (der Wert ist zulässig, aber ungewöhnlich). Reine Funktionen, dieselbe Auskunft überall. Im Formular ist das eine bernsteinfarbene Rückfrage am Feld mit `role="status"` statt `alert` — vorlesen ja, unterbrechen nein, denn hier ist nichts falsch; ein blockierender Fehler am selben Feld verdrängt sie, damit der Nutzer nicht zwischen zwei Meldungen wählen muss. Teilwerte aus dem `type="date"`-Feld (`2026-09`, `0002-…` beim Tippen) erzeugen keinen aufblitzenden Hinweis: gehintet wird nur ein vollständiges, existierendes Datum. `tests/invoice-hints.test.ts` hält das fest.

## Nachtrag — Review vom 03.08.2026

Ein gezielter Review dieses Pakets hat sieben Befunde ergeben; alle sind behoben (Migration `spec05_integrity_hardening`, `scripts/check-spec05-fixes.ts` mit 27 Checks, Details im Changelog). Drei davon sind über dieses Paket hinaus lehrreich:

**Die zentrale Zusicherung stand an der falschen Stelle.** Das AK „beim Speichern rechnet der Server die maßgeblichen Summen neu" war für den Weg durch die Server Action richtig und für die Datenbank irrelevant: `authenticated` durfte die Betragsspalten über PostgREST frei setzen, und `finalize_invoice` schrieb die im Preflight neu gerechneten Summen nie in die Zeile zurück. Beleg und Zeile durften auseinanderlaufen — dauerhaft, weil die Zeile danach unveränderbar ist. Wer eine Aussage über Daten trifft, muss sie dort verankern, wo die Daten festgeschrieben werden.

**Der Kleinunternehmer-Status gehörte von Anfang an auf den Beleg.** Diese Spec hat ihn nur im Profil geführt; `storedToDraft` las ihn beim Finalisieren aus den *heutigen* Stammdaten, während Kategorie und Satz aus der gespeicherten Position kamen. Zwei Quellen für einen Sachverhalt, der zum Zeitpunkt der Rechnung feststeht. Bemerkenswert: `storno.ts` hatte das für den Gegenbeleg bereits richtig gelöst (Ableitung aus der eingefrorenen `tax_breakdown`) — die Einsicht war im Projekt vorhanden, nur nicht an dieser Stelle.

**Die Z→E-Korrektur (019a) war nur halb durchgezogen.** `totals-panel.tsx` und `pdf/build.ts` verglichen weiter gegen `Z`; jeder §-19-Beleg trug deshalb „Umsatzsteuer 0 % auf 850,00 €" statt „Umsatzsteuer (steuerfrei)". Byte-Stabilitätsprüfungen zeigen so etwas nie — die Ausgabe war stabil, nur stabil falsch. Der Generator-Check liest jetzt den PDF-Text.
