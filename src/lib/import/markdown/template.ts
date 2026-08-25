/**
 * Das Markdown-Template — die einzige Form, die der Parser akzeptiert.
 *
 * guidelines 016: „Der Markdown-Parser **scheitert hart** bei jeder Abweichung
 * vom Template — Fehlermeldung mit Zeilennummer und Link auf das Template, kein
 * Fuzzy-Fallback und kein automatischer Wechsel in den LLM-Pfad."
 *
 * Deshalb ist das Template hier **Code und nicht Dokumentation**: Der Nutzer
 * laedt genau diesen String herunter, und genau gegen diese Struktur prueft der
 * Parser. Laege die Vorlage in einer Doku-Datei daneben, wuerden beide
 * irgendwann auseinanderlaufen, und die Fehlermeldung „weicht vom Template ab"
 * zeigte auf ein Template, das so nie ausgeliefert wurde.
 *
 * Die Strenge ist der ganze Zweck dieses Pfades: Wer Markdown nimmt, bekommt
 * ein Ergebnis, bei dem jeder Wert nachweislich aus der Datei stammt und
 * nichts geraten wurde. Wer Freiheit will, nimmt den PDF-Pfad — und bekommt
 * dafuer Confidence-Markierungen.
 */

export const TEMPLATE_PATH = "/vorlagen/rechnung.md";

/** Ueberschriften in genau dieser Reihenfolge. */
export const SECTIONS = ["Empfänger", "Rechnungsdaten", "Positionen"] as const;

/** Schluessel je Abschnitt, in genau dieser Reihenfolge. */
export const BUYER_KEYS = [
  "Name",
  "Adresse",
  "Adresszusatz",
  "PLZ",
  "Ort",
  "Land",
  "USt-IdNr.",
  "E-Mail",
] as const;

export const INVOICE_KEYS = [
  "Rechnungsnummer",
  "Rechnungsdatum",
  "Leistungsdatum",
  "Leitweg-ID",
  "Hinweis",
] as const;

/** Spalten der Positionstabelle, in genau dieser Reihenfolge. */
export const LINE_COLUMNS = [
  "Beschreibung",
  "Menge",
  "Einzelpreis",
  "Steuersatz",
  "Einheit",
] as const;

export const MARKDOWN_TEMPLATE = `# Rechnung

Diese Datei wird Zeile für Zeile gelesen. Überschriften, Feldnamen und die
Tabellenspalten müssen unverändert bleiben — nur die Werte hinter dem
Doppelpunkt und die Zeilen der Positionstabelle werden gefüllt. Felder dürfen
leer bleiben; ihre Zeile muss aber stehen bleiben.

Beträge in deutscher Schreibweise ohne Währungszeichen: 1.234,50

## Empfänger

- Name: Kunden AG
- Adresse: Musterstraße 1
- Adresszusatz:
- PLZ: 10115
- Ort: Berlin
- Land: DE
- USt-IdNr.: DE123456789
- E-Mail: rechnung@kunden.example

## Rechnungsdaten

- Rechnungsnummer: 2026-042
- Rechnungsdatum: 30.07.2026
- Leistungsdatum: 31.07.2026
- Leitweg-ID:
- Hinweis:

## Positionen

| Beschreibung | Menge | Einzelpreis | Steuersatz | Einheit |
| --- | --- | --- | --- | --- |
| Beratungsleistung Juli 2026 | 10 | 100,00 | 19 | C62 |
| Projektpauschale | 1 | 249,50 | 19 | C62 |
`;
