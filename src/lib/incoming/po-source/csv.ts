import { parse } from "csv-parse/sync";

import {
  purchaseOrderRecordSchema,
  type PurchaseOrderRecord,
  type PurchaseOrderSource,
  type SourceProblem,
} from "@/lib/incoming/po-source/types";

/**
 * CSV-Quelle fuer Bestellungen (Spec 21).
 *
 * **Format** (Vorlage unter `/vorlagen/bestellungen.csv`): UTF-8, Semikolon,
 * eine Zeile je Bestellposition, die Kopfangaben wiederholen sich je Zeile.
 * Zahlen mit deutschem Dezimalkomma (`1.234,56` oder `1234,56`), Datum als
 * `TT.MM.JJJJ` oder `JJJJ-MM-TT`.
 *
 * **Parser:** `csv-parse` (adaltas/node-csv, MIT — Lizenz am 03.10.2026 per
 * `npm view` geprueft). Alle Werte bleiben Strings (`cast: false`); gelesen,
 * normalisiert und geprueft wird hier, entschieden per zod.
 *
 * **Formel-Praefixe** (`=`, `+`, `-`, `@`) in Textfeldern werden als Text
 * gespeichert und nie ausgewertet — diese App wertet keine Zelle aus, und ein
 * Zahlenfeld mit `=…` ist schlicht keine Zahl.
 *
 * **Eine Bestellung ist ganz oder gar nicht:** Hat auch nur eine ihrer Zeilen
 * einen Fehler, wird die ganze Bestellung zurueckgewiesen — ein Kopf mit einem
 * Teil seiner Positionen waere eine Bestellung, die es so nie gab.
 */

export const CSV_SOURCE_ID = "csv";

/** Groessen- und Zeilenlimit. */
export const MAX_CSV_BYTES = 2 * 1024 * 1024;
export const MAX_CSV_ROWS = 5000;

export const CSV_COLUMNS = [
  "bestellnummer",
  "bestelldatum",
  "lieferant",
  "lieferant_ustid",
  "lieferant_steuernummer",
  "position",
  "artikelnummer",
  "beschreibung",
  "menge",
  "einheit",
  "einzelpreis_netto",
  "steuersatz",
] as const;

type Column = (typeof CSV_COLUMNS)[number];

/** Spaltenname → Feld im Datensatz, fuer Fehlermeldungen. */
const FIELD_OF: Record<Column, string> = {
  bestellnummer: "orderNumber",
  bestelldatum: "orderDate",
  lieferant: "supplier.name",
  lieferant_ustid: "supplier.vatId",
  lieferant_steuernummer: "supplier.taxNumber",
  position: "lineNumber",
  artikelnummer: "articleNumber",
  beschreibung: "description",
  menge: "quantity",
  einheit: "unitCode",
  einzelpreis_netto: "unitPrice",
  steuersatz: "taxRate",
};

export const CSV_TEMPLATE = `${CSV_COLUMNS.join(";")}
PO-4711;01.08.2026;Büro Müller GmbH;DE987654321;;1;ART-100;Wartung Serverschrank;3;HUR;100,00;19
PO-4711;01.08.2026;Büro Müller GmbH;DE987654321;;2;ART-200;Kabelbinder;200;C62;0,20;19
`;

export type CsvReadResult =
  | { ok: true; records: PurchaseOrderRecord[]; problems: SourceProblem[]; rowsTotal: number; rejectedOrders: number }
  | { ok: false; code: "file_too_large" | "not_utf8" | "malformed_csv" | "wrong_columns" | "too_many_rows" | "empty"; reason: string };

/** Deutsche Zahl → Dezimal-String. `null`, wenn es keine ist. */
export function germanDecimal(raw: string): string | null {
  const value = raw.trim();
  if (/^-?\d+(,\d+)?$/.test(value)) return value.replace(",", ".");
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(value)) return value.replace(/\./g, "").replace(",", ".");
  return null;
}

/** `TT.MM.JJJJ` oder `JJJJ-MM-TT` → `JJJJ-MM-TT`. Die Gueltigkeit prueft zod. */
export function germanDate(raw: string): string | null {
  const value = raw.trim();
  const german = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  if (german) return `${german[3]}-${german[2].padStart(2, "0")}-${german[1].padStart(2, "0")}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return null;
}

export function readPurchaseOrderCsv(bytes: Uint8Array): CsvReadResult {
  if (bytes.byteLength > MAX_CSV_BYTES) {
    return { ok: false, code: "file_too_large", reason: `Die Datei ist größer als ${MAX_CSV_BYTES / (1024 * 1024)} MB.` };
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, code: "not_utf8", reason: "Die Datei ist nicht als UTF-8 lesbar." };
  }

  let rows: string[][];
  try {
    rows = parse(text, {
      delimiter: ";",
      bom: true,
      skip_empty_lines: true,
      relax_column_count: true,
      // Anfuehrungszeichen mitten in einem ungequoteten Feld bleiben Text
      // (z. B. `=HYPERLINK("…")`), statt die ganze Datei zu verwerfen.
      relax_quotes: true,
      max_record_size: 8192,
      to_line: MAX_CSV_ROWS + 2,
    }) as string[][];
  } catch {
    return { ok: false, code: "malformed_csv", reason: "Die Datei ist kein lesbares CSV (Semikolon-getrennt)." };
  }

  if (rows.length === 0) return { ok: false, code: "empty", reason: "Die Datei ist leer." };

  const header = rows[0].map((cell) => cell.trim().toLowerCase());
  if (header.length !== CSV_COLUMNS.length || header.some((cell, index) => cell !== CSV_COLUMNS[index])) {
    return {
      ok: false,
      code: "wrong_columns",
      reason: `Die Kopfzeile passt nicht zur Vorlage. Erwartet: ${CSV_COLUMNS.join(";")}`,
    };
  }

  const dataRows = rows.slice(1);
  if (dataRows.length > MAX_CSV_ROWS) {
    return { ok: false, code: "too_many_rows", reason: `Mehr als ${MAX_CSV_ROWS} Zeilen werden nicht verarbeitet.` };
  }

  return { ok: true, ...groupRows(dataRows), rowsTotal: dataRows.length };
}

type RowProblem = SourceProblem;

function groupRows(rows: string[][]): { records: PurchaseOrderRecord[]; problems: SourceProblem[]; rejectedOrders: number } {
  const problems: SourceProblem[] = [];
  const orders = new Map<string, { firstLine: number; rows: Array<{ line: number; cells: Record<Column, string> }> }>();

  rows.forEach((cells, index) => {
    // Zeile 1 ist die Kopfzeile; die erste Datenzeile ist Zeile 2 der Datei.
    const line = index + 2;
    if (cells.length !== CSV_COLUMNS.length) {
      problems.push({ line, field: null, code: "wrong_column_count" });
      return;
    }
    const record = Object.fromEntries(CSV_COLUMNS.map((column, i) => [column, cells[i].trim()])) as Record<Column, string>;
    const key = record.bestellnummer;
    if (key === "") {
      problems.push({ line, field: "orderNumber", code: "missing" });
      return;
    }
    const group = orders.get(key) ?? { firstLine: line, rows: [] };
    group.rows.push({ line, cells: record });
    orders.set(key, group);
  });

  const records: PurchaseOrderRecord[] = [];
  let rejectedOrders = 0;

  for (const [orderNumber, group] of orders) {
    const groupProblems: RowProblem[] = [];
    const head = group.rows[0].cells;

    for (const { line, cells } of group.rows.slice(1)) {
      for (const column of ["bestelldatum", "lieferant", "lieferant_ustid", "lieferant_steuernummer"] as const) {
        if (cells[column] !== head[column]) groupProblems.push({ line, field: FIELD_OF[column], code: "inconsistent_header" });
      }
    }

    const lines = group.rows.map(({ line, cells }) => {
      const quantity = germanDecimal(cells.menge);
      const unitPrice = germanDecimal(cells.einzelpreis_netto);
      const taxRate = cells.steuersatz === "" ? null : germanDecimal(cells.steuersatz);
      if (quantity === null) groupProblems.push({ line, field: "quantity", code: "invalid_number" });
      if (unitPrice === null) groupProblems.push({ line, field: "unitPrice", code: "invalid_number" });
      if (cells.steuersatz !== "" && taxRate === null) groupProblems.push({ line, field: "taxRate", code: "invalid_number" });
      if (!/^\d{1,4}$/.test(cells.position)) groupProblems.push({ line, field: "lineNumber", code: "invalid_number" });
      return {
        line,
        value: {
          lineNumber: Number(cells.position),
          articleNumber: cells.artikelnummer === "" ? null : cells.artikelnummer,
          description: cells.beschreibung,
          quantity: quantity ?? "",
          unitCode: cells.einheit === "" ? null : cells.einheit.toUpperCase(),
          unitPrice: unitPrice ?? "",
          taxRate,
        },
      };
    });

    const orderDate = head.bestelldatum === "" ? null : germanDate(head.bestelldatum);
    if (head.bestelldatum !== "" && orderDate === null) {
      groupProblems.push({ line: group.firstLine, field: "orderDate", code: "invalid_date" });
    }

    const candidate = {
      externalId: orderNumber,
      orderNumber,
      orderDate,
      supplier: {
        name: head.lieferant,
        vatId: head.lieferant_ustid === "" ? null : head.lieferant_ustid,
        taxNumber: head.lieferant_steuernummer === "" ? null : head.lieferant_steuernummer,
      },
      lines: lines.map((entry) => entry.value),
    };

    const parsed = purchaseOrderRecordSchema.safeParse(candidate);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const [first, index, field] = issue.path;
        const line =
          first === "lines" && typeof index === "number" ? (lines[index]?.line ?? group.firstLine) : group.firstLine;
        const fieldName =
          first === "lines" && typeof field === "string" ? field : issue.path.map(String).join(".") || null;
        // Ein Feld, das schon beim Lesen als unlesbar gemeldet wurde, meldet
        // zod ein zweites Mal (leerer Wert) — einmal reicht.
        if (groupProblems.some((problem) => problem.line === line && problem.field === fieldName)) continue;
        groupProblems.push({ line, field: fieldName, code: codeOf(issue.code) });
      }
    }

    if (groupProblems.length > 0) {
      problems.push(...dedupe(groupProblems));
      rejectedOrders += 1;
      continue;
    }
    if (parsed.success) records.push(parsed.data);
  }

  problems.sort((a, b) => a.line - b.line);
  return { records, problems, rejectedOrders };
}

/** zod-Issue → stabiler Code (keine Meldungstexte, die Inhalt spiegeln koennten). */
function codeOf(code: string): string {
  if (code === "too_small") return "missing";
  if (code === "too_big") return "too_long";
  if (code === "invalid_format") return "invalid_format";
  return "invalid";
}

function dedupe(problems: SourceProblem[]): SourceProblem[] {
  const seen = new Set<string>();
  return problems.filter((problem) => {
    const key = `${problem.line}|${problem.field}|${problem.code}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Die CSV-Datei als `PurchaseOrderSource` — fuer den Sync, der nur die Schnittstelle kennt. */
export class CsvPurchaseOrderSource implements PurchaseOrderSource {
  readonly id = CSV_SOURCE_ID;
  readonly problems: SourceProblem[];
  readonly rowsTotal: number;
  readonly rejectedOrders: number;
  private readonly records: PurchaseOrderRecord[];

  constructor(read: Extract<CsvReadResult, { ok: true }>) {
    this.records = read.records;
    this.problems = read.problems;
    this.rowsTotal = read.rowsTotal;
    this.rejectedOrders = read.rejectedOrders;
  }

  /** Eine Datei kennt keinen Aenderungszeitpunkt — `since` gilt fuer sie nicht. */
  async *fetch(since: Date | null): AsyncIterable<PurchaseOrderRecord> {
    void since;
    yield* this.records;
  }
}
