# Rechnungslogik

## `InvoiceDraft` — die einzige Zwischenform
Jede Eingabequelle liefert über einen **Adapter** genau ein `InvoiceDraft`. Der Generator kennt ausschließlich `InvoiceDraft` — er weiß nicht, ob die Daten aus einem Formular, einem PDF oder später aus einem CRM stammen.

```
Formular  ─┐
Markdown  ─┼→ Adapter → InvoiceDraft → Review → Finalisieren → ZUGFeRD / XRechnung
PDF (LLM) ─┤
CRM       ─┘  (Schnittstelle vorgesehen, im MVP nicht implementiert)
```

Regeln:
- Ein Adapter macht **nur** Normalisierung — keine Berechnung, keine Persistenz, keine Formaterzeugung.
- Ein neues `InvoiceDraft`-Feld wird zuerst im Schema definiert, dann in allen Adaptern bedient.
- Der CRM-Adapter wird nicht gebaut, aber die Schnittstelle muss ihn ohne Umbau aufnehmen können.

## Berechnung
- Netto, Steuer und Brutto werden **immer deterministisch im Code** berechnet — mit Decimal, nie mit Float, nie durch ein LLM.
- Gerundet wird nach den EN-16931-Rundungsregeln, an genau definierten Stellen (Position → Summe → Steuergruppe). Nicht doppelt runden.
- Steuergruppen werden pro Steuersatz aggregiert, nicht pro Position aufsummiert.
- Währung im MVP ausschließlich EUR.

## Ausgabeformate
Beide werden erzeugt, **pro Rechnung wählbar**:
- **ZUGFeRD** — PDF/A-3 mit eingebettetem XML
- **XRechnung** — reines XML

Der fachliche Kern wird einmal aus `InvoiceDraft` gebaut und für beide Formate wiederverwendet; die konkrete Syntax-Entscheidung (CII für beide vs. UBL für XRechnung) ist Ergebnis der Discovery und wird in `guidelines.md` festgehalten.

**KOSIT-Validierung ist ein Pflicht-Gate**: Eine Rechnung wird nicht `finalized`, wenn die Validierung nicht sauber durchläuft. Kein Bypass, auch nicht im Dev-Modus.

**Einzige Ausnahme (ab Spec 13, guidelines 019):** Rechnungen mit `output_mode = 'pdf_only'` („sonstige Rechnung" — reines PDF ohne XML) durchlaufen kein KoSIT-Gate, weil es kein XML gibt. An seine Stelle tritt ein gleichwertig hartes Gate aus **veraPDF (PDF/A-3b)** und **Pflichtangaben-Check (§ 14 UStG)**. Es gibt keinen Pfad ohne Gate, und die Ausnahme gilt ausschließlich für diesen Modus — nicht als Dev-Schalter, nicht als Fallback bei Validierungsfehlern.

## Rechnungsnummern
- Format: konfigurierbares Präfix + Jahr + fortlaufender Zähler, z. B. `RE-2026-0001`.
- Präfix pro Mandant in den Stammdaten einstellbar; der Zähler wird jährlich zurückgesetzt. Zählerschlüssel: `(organization_id, prefix, year)` (guidelines 012).
- **Gapless und sequenziell** (GoBD). Die Vergabe passiert atomar in der Datenbank — nicht in der App-Logik, sonst entstehen unter Nebenläufigkeit Lücken oder Duplikate.
- Eine Nummer wird erst beim **Finalisieren** vergeben, nicht beim Anlegen des Entwurfs. Verworfene Entwürfe dürfen keine Lücke reißen.

## Status und Unveränderbarkeit
`draft → finalized → cancelled`

- Entwürfe sind frei editierbar und löschbar.
- **Finalisierte Rechnungen sind unveränderbar — erzwungen auf DB-Ebene** (kein UPDATE erlaubt), nicht nur in der App-Logik.
- Korrektur ausschließlich via **Storno + Neuausstellung** (guidelines 010): Der Storno ist ein **eigener Beleg** mit eigener Nummer aus demselben Kreis, negativen Beträgen und `document_type = 384`. Er trägt `cancels_invoice_id`; die Originalrechnung bekommt `cancelled_at` + `cancelled_by_invoice_id` und geht auf `cancelled`. Eine optionale Neuausstellung referenziert das Original über `replaces_invoice_id`. Kein Überschreiben, kein Löschen — der DB-Trigger erlaubt beim Übergang `finalized → cancelled` ausschließlich die Storno-Felder.
- Audit-Spuren auf jeder Rechnung: `created_at`, `finalized_at`.
- **Aufbewahrung**: Finalisierte Rechnungen unterliegen der 10-jährigen GoBD-Aufbewahrungspflicht und werden auch bei Account-Löschung behalten. Das ist im Datenmodell von Anfang an vorgesehen (siehe `rules/security.md`).
