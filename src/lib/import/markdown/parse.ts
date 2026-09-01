import {
  emptyExtraction,
  MAX_EXTRACTION_LINES,
  MAX_FIELD_LENGTH,
  type ExtractionLine,
  type ExtractionResult,
} from "@/lib/import/extraction";
import {
  BUYER_KEYS,
  INVOICE_KEYS,
  LINE_COLUMNS,
  SECTIONS,
  TEMPLATE_PATH,
} from "@/lib/import/markdown/template";

/**
 * Der deterministische Markdown-Parser (guidelines 016).
 *
 * Er hat genau zwei Ausgaenge: ein vollstaendiges Ergebnis oder ein Fehler mit
 * **Zeilennummer**. Es gibt keinen dritten, bei dem „das meiste" erkannt wurde
 * — ein halb gelesenes Dokument sieht aus wie ein gelesenes, und der Nutzer
 * haette keine Chance zu merken, dass eine Position fehlt.
 *
 * Reines Modul: kein Supabase, kein `next/*`. Es bekommt Text und gibt ein
 * Ergebnis; damit ist es ohne laufende App pruefbar.
 */

export type ParseFailure = {
  ok: false;
  /** 1-basiert, wie ein Editor sie zeigt. `null`, wenn der Fehler das ganze Dokument betrifft. */
  line: number | null;
  message: string;
  templatePath: string;
};

export type ParseSuccess = {
  ok: true;
  result: ExtractionResult;
};

export type ParseOutcome = ParseSuccess | ParseFailure;

function fail(line: number | null, message: string): ParseFailure {
  return { ok: false, line, message, templatePath: TEMPLATE_PATH };
}

/** Leer heisst `null`, nicht `""` — dieselbe Regel wie im Formular-Adapter. */
function nullIfBlank(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

type Cursor = {
  lines: string[];
  /** 0-basierter Index in `lines`. Fuer Meldungen immer +1 rechnen. */
  at: number;
};

/** Naechste nicht-leere Zeile, ohne den Cursor zu bewegen. */
function peekMeaningful(cursor: Cursor): { text: string; index: number } | null {
  for (let i = cursor.at; i < cursor.lines.length; i += 1) {
    const text = cursor.lines[i].trim();
    if (text !== "") return { text, index: i };
  }
  return null;
}

/**
 * Liest die naechste bedeutsame Zeile und setzt den Cursor dahinter.
 *
 * „Bedeutsam" heisst: nicht leer. Erlaeuterungstext im Kopf des Templates ist
 * damit **nicht** ueberlesbar — er wird als Zeile gesehen und muesste eine
 * erwartete Struktur treffen. Deshalb ueberspringt `skipToHeading` ihn
 * ausdruecklich, bevor der strenge Teil beginnt.
 */
function takeMeaningful(cursor: Cursor): { text: string; index: number } | null {
  const next = peekMeaningful(cursor);
  if (!next) return null;
  cursor.at = next.index + 1;
  return next;
}

/** Sucht die naechste `## `-Ueberschrift und stellt den Cursor darauf. */
function skipToHeading(cursor: Cursor): { text: string; index: number } | null {
  for (let i = cursor.at; i < cursor.lines.length; i += 1) {
    if (cursor.lines[i].trimStart().startsWith("## ")) {
      cursor.at = i;
      return { text: cursor.lines[i].trim(), index: i };
    }
  }
  return null;
}

/**
 * `- Schlüssel: Wert` -> Wert.
 *
 * Der Schluessel muss **exakt** stimmen. Ein „Empfaenger" statt „Empfänger"
 * ist hier ein Fehler und keine Variante — sonst waere die naechste Frage, ob
 * auch „empfaenger" oder „Empfänger " gilt, und der Parser waere fuzzy.
 */
function readKeyValue(
  cursor: Cursor,
  expectedKey: string,
): { value: string } | ParseFailure {
  const next = takeMeaningful(cursor);

  if (!next) {
    return fail(null, `Die Datei endet vor dem erwarteten Feld „${expectedKey}".`);
  }

  const match = /^-\s*([^:]+):(.*)$/.exec(next.text);

  if (!match) {
    return fail(
      next.index + 1,
      `Hier wird die Zeile „- ${expectedKey}:" erwartet. Gefunden wurde „${truncate(next.text)}".`,
    );
  }

  const key = match[1].trim();

  // Befund S2: dieselbe Laengengrenze wie in den Positionen. Ein Kopffeld ist
  // eine Adresszeile oder ein Datum — nicht der halbe Dateiinhalt.
  if (match[2].length > MAX_FIELD_LENGTH) {
    return fail(
      next.index + 1,
      `Das Feld „${expectedKey}" ist laenger als ${MAX_FIELD_LENGTH} Zeichen.`,
    );
  }

  if (key !== expectedKey) {
    return fail(
      next.index + 1,
      `Hier wird das Feld „${expectedKey}" erwartet, gefunden wurde „${key}". ` +
        `Die Felder muessen in der Reihenfolge der Vorlage stehen.`,
    );
  }

  return { value: match[2] };
}

function isFailure(value: unknown): value is ParseFailure {
  return typeof value === "object" && value !== null && "ok" in value && !(value as ParseFailure).ok;
}

/** Kuerzt eine Fundstelle fuer die Fehlermeldung — sie ist Hinweis, nicht Inhalt. */
function truncate(text: string): string {
  return text.length <= 60 ? text : `${text.slice(0, 57)}…`;
}

/** Zerlegt eine Tabellenzeile in ihre Zellen. */
function tableCells(text: string): string[] {
  const trimmed = text.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

export function parseMarkdownInvoice(source: string): ParseOutcome {
  // `\r\n` und `\r` vereinheitlichen: Eine unter Windows gespeicherte Datei ist
  // kein Template-Verstoss.
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const cursor: Cursor = { lines, at: 0 };
  const result = emptyExtraction();

  // ------------------------------------------------------------------
  // Abschnitt 1 — Empfänger
  // ------------------------------------------------------------------
  const buyerHeading = skipToHeading(cursor);

  if (!buyerHeading) {
    return fail(
      null,
      `In der Datei steht keine Abschnitts-Ueberschrift. Erwartet wird „## ${SECTIONS[0]}".`,
    );
  }

  if (buyerHeading.text !== `## ${SECTIONS[0]}`) {
    return fail(
      buyerHeading.index + 1,
      `Der erste Abschnitt muss „## ${SECTIONS[0]}" heissen, gefunden wurde „${truncate(buyerHeading.text)}".`,
    );
  }

  cursor.at = buyerHeading.index + 1;

  const buyerValues: Record<string, string> = {};

  for (const key of BUYER_KEYS) {
    const read = readKeyValue(cursor, key);
    if (isFailure(read)) return read;
    buyerValues[key] = read.value;
  }

  result.buyer = {
    name: nullIfBlank(buyerValues["Name"]),
    addressLine1: nullIfBlank(buyerValues["Adresse"]),
    addressLine2: nullIfBlank(buyerValues["Adresszusatz"]),
    postalCode: nullIfBlank(buyerValues["PLZ"]),
    city: nullIfBlank(buyerValues["Ort"]),
    countryCode: nullIfBlank(buyerValues["Land"]),
    vatId: nullIfBlank(buyerValues["USt-IdNr."]),
    email: nullIfBlank(buyerValues["E-Mail"]),
  };

  // ------------------------------------------------------------------
  // Abschnitt 2 — Rechnungsdaten
  // ------------------------------------------------------------------
  const invoiceHeading = takeMeaningful(cursor);

  if (!invoiceHeading) {
    return fail(null, `Die Datei endet vor dem Abschnitt „## ${SECTIONS[1]}".`);
  }

  if (invoiceHeading.text !== `## ${SECTIONS[1]}`) {
    return fail(
      invoiceHeading.index + 1,
      `Hier wird „## ${SECTIONS[1]}" erwartet, gefunden wurde „${truncate(invoiceHeading.text)}".`,
    );
  }

  const invoiceValues: Record<string, string> = {};

  for (const key of INVOICE_KEYS) {
    const read = readKeyValue(cursor, key);
    if (isFailure(read)) return read;
    invoiceValues[key] = read.value;
  }

  result.invoiceNumber = nullIfBlank(invoiceValues["Rechnungsnummer"]);
  result.issueDate = nullIfBlank(invoiceValues["Rechnungsdatum"]);
  result.serviceDate = nullIfBlank(invoiceValues["Leistungsdatum"]);
  result.buyerReference = nullIfBlank(invoiceValues["Leitweg-ID"]);
  result.notes = nullIfBlank(invoiceValues["Hinweis"]);

  // ------------------------------------------------------------------
  // Abschnitt 3 — Positionen
  // ------------------------------------------------------------------
  const linesHeading = takeMeaningful(cursor);

  if (!linesHeading) {
    return fail(null, `Die Datei endet vor dem Abschnitt „## ${SECTIONS[2]}".`);
  }

  if (linesHeading.text !== `## ${SECTIONS[2]}`) {
    return fail(
      linesHeading.index + 1,
      `Hier wird „## ${SECTIONS[2]}" erwartet, gefunden wurde „${truncate(linesHeading.text)}".`,
    );
  }

  const header = takeMeaningful(cursor);

  if (!header) {
    return fail(null, "Die Datei endet vor der Kopfzeile der Positionstabelle.");
  }

  const headerCells = tableCells(header.text);

  if (
    headerCells.length !== LINE_COLUMNS.length ||
    headerCells.some((cell, index) => cell !== LINE_COLUMNS[index])
  ) {
    return fail(
      header.index + 1,
      `Die Kopfzeile der Positionstabelle muss „| ${LINE_COLUMNS.join(" | ")} |" lauten.`,
    );
  }

  const separator = takeMeaningful(cursor);

  if (!separator) {
    return fail(null, "Die Trennzeile unter der Tabellenkopfzeile fehlt.");
  }

  const separatorCells = tableCells(separator.text);

  if (
    separatorCells.length !== LINE_COLUMNS.length ||
    separatorCells.some((cell) => !/^:?-{1,}:?$/.test(cell))
  ) {
    return fail(
      separator.index + 1,
      `Unter der Kopfzeile wird die Trennzeile „| ${LINE_COLUMNS.map(() => "---").join(" | ")} |" erwartet.`,
    );
  }

  const parsedLines: ExtractionLine[] = [];

  for (;;) {
    const row = peekMeaningful(cursor);
    if (!row) break;

    // Was nicht mehr wie eine Tabellenzeile aussieht, beendet die Tabelle —
    // aber nur, wenn es auch sonst nichts Erwartbares ist. Hinter den
    // Positionen darf im Template nichts mehr stehen, deshalb ist alles
    // Weitere ein Fehler und kein stilles Ende.
    if (!row.text.startsWith("|")) {
      return fail(
        row.index + 1,
        `Nach der Positionstabelle darf nichts mehr folgen. Gefunden wurde „${truncate(row.text)}".`,
      );
    }

    cursor.at = row.index + 1;
    const cells = tableCells(row.text);

    if (cells.length !== LINE_COLUMNS.length) {
      return fail(
        row.index + 1,
        `Diese Positionszeile hat ${cells.length} Spalten, erwartet werden ${LINE_COLUMNS.length} ` +
          `(${LINE_COLUMNS.join(", ")}).`,
      );
    }

    const description = cells[0].trim();

    if (description === "") {
      return fail(row.index + 1, "Diese Positionszeile hat keine Beschreibung.");
    }

    // Befund S2 (Review 29.08.2026): Die beiden Grenzen aus `extraction.ts`
    // gelten auch hier — und zwar *hier*, weil der Markdown-Pfad sein Ergebnis
    // nicht durch `extractionSchema` schickt. Sie scheitern wie jede andere
    // Template-Abweichung: hart, mit Zeilennummer und Verweis auf die Vorlage
    // (016), statt als Formfehler tief in der Pipeline.
    if (parsedLines.length >= MAX_EXTRACTION_LINES) {
      return fail(
        row.index + 1,
        `Die Positionstabelle hat mehr als ${MAX_EXTRACTION_LINES} Zeilen. Ein Dokument ist eine Rechnung — ` +
          `ein Sammelbeleg wird nicht importiert.`,
      );
    }

    const tooLong = cells.findIndex((cell) => cell.length > MAX_FIELD_LENGTH);

    if (tooLong !== -1) {
      return fail(
        row.index + 1,
        `Die Spalte „${LINE_COLUMNS[tooLong]}" ist laenger als ${MAX_FIELD_LENGTH} Zeichen.`,
      );
    }

    parsedLines.push({
      description,
      quantity: nullIfBlank(cells[1]),
      unitPrice: nullIfBlank(cells[2]),
      taxRate: nullIfBlank(cells[3]),
      unitCode: nullIfBlank(cells[4]),
    });
  }

  if (parsedLines.length === 0) {
    return fail(
      separator.index + 2,
      "Die Positionstabelle enthaelt keine Zeile. Eine Rechnung braucht mindestens eine Position.",
    );
  }

  result.lines = parsedLines;

  // `documentTotals` bleibt `null`: Das Template fuehrt keine Summen. Es waere
  // die eine Stelle, an der eine im Dokument stehende Zahl mit der gerechneten
  // konkurrieren koennte — im deterministischen Pfad gibt es dafuer keinen
  // Anlass, weil nichts geraten wurde.
  return { ok: true, result };
}
