import { describe, expect, test } from "vitest";

import {
  CSV_COLUMNS,
  CSV_TEMPLATE,
  CsvPurchaseOrderSource,
  germanDate,
  germanDecimal,
  MAX_CSV_BYTES,
  readPurchaseOrderCsv,
} from "@/lib/incoming/po-source/csv";
import { toOrderRows } from "@/lib/incoming/po-source/sync";

/**
 * CSV-Quelle fuer Bestellungen (Spec 21): Format, deutsches Dezimalkomma,
 * Fehlerzeilen mit Zeilennummer und Feld, „ganz oder gar nicht" je Bestellung
 * und Formel-Praefixe als Text.
 */

const HEADER = CSV_COLUMNS.join(";");
const utf8 = (text: string) => new TextEncoder().encode(text);

function read(text: string) {
  const result = readPurchaseOrderCsv(utf8(text));
  if (!result.ok) throw new Error(`erwartet ok, bekam ${result.code}`);
  return result;
}

describe("Zahlen und Daten", () => {
  test.each([
    ["100,00", "100.00"],
    ["0,2", "0.2"],
    ["1.234,56", "1234.56"],
    ["1234", "1234"],
    ["12.34", null], // Punkt als Dezimaltrenner ist nicht das Format
    ["=1+1", null],
    ["", null],
  ])("germanDecimal(%s) → %s", (raw, expected) => {
    expect(germanDecimal(raw)).toBe(expected);
  });

  test.each([
    ["01.08.2026", "2026-08-01"],
    ["1.8.2026", "2026-08-01"],
    ["2026-08-01", "2026-08-01"],
    ["08/01/2026", null],
  ])("germanDate(%s) → %s", (raw, expected) => {
    expect(germanDate(raw)).toBe(expected);
  });
});

describe("Vorlage", () => {
  test("die Download-Vorlage liest sich als eine Bestellung mit zwei Positionen", async () => {
    const result = read(CSV_TEMPLATE);
    expect(result.problems).toEqual([]);
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({
      externalId: "PO-4711",
      orderNumber: "PO-4711",
      orderDate: "2026-08-01",
      supplier: { name: "Büro Müller GmbH", vatId: "DE987654321", taxNumber: null },
    });
    expect(result.records[0].lines).toEqual([
      { lineNumber: 1, articleNumber: "ART-100", description: "Wartung Serverschrank", quantity: "3", unitCode: "HUR", unitPrice: "100.00", taxRate: "19" },
      { lineNumber: 2, articleNumber: "ART-200", description: "Kabelbinder", quantity: "200", unitCode: "C62", unitPrice: "0.20", taxRate: "19" },
    ]);

    const source = new CsvPurchaseOrderSource(result);
    const fetched = [];
    for await (const record of source.fetch(null)) fetched.push(record);
    expect(fetched).toEqual(result.records);
  });

  test("BOM wird ignoriert", () => {
    expect(read("﻿" + CSV_TEMPLATE).records).toHaveLength(1);
  });

  test("Abbildung fuer den Sync: normalisierte Nummer und derselbe Lieferantenschluessel wie im Eingang", () => {
    const { header, lines } = toOrderRows(read(CSV_TEMPLATE).records[0]);
    expect(header).toMatchObject({ order_number_normalized: "PO4711", supplier_key: "DE987654321" });
    expect(lines[1]).toMatchObject({ line_number: 2, unit_price: "0.20", quantity: "200" });
  });
});

describe("Fehler — gesammelt, mit Zeile und Feld, ganz oder gar nicht", () => {
  test("eine kaputte Zeile verwirft die ganze Bestellung, andere Bestellungen kommen durch", () => {
    const text = `${HEADER}
A-1;01.08.2026;Lieferant A;DE111111111;;1;;Stift;10;C62;1,00;19
A-1;01.08.2026;Lieferant A;DE111111111;;2;;Papier;viele;C62;2,00;19
B-1;02.08.2026;Lieferant B;DE222222222;;1;;Toner;1;C62;50,00;19
`;
    const result = read(text);
    expect(result.records.map((record) => record.orderNumber)).toEqual(["B-1"]);
    expect(result.rejectedOrders).toBe(1);
    expect(result.problems).toEqual([{ line: 3, field: "quantity", code: "invalid_number" }]);
  });

  test("Kopfangaben, die sich innerhalb einer Bestellung widersprechen", () => {
    const text = `${HEADER}
A-1;01.08.2026;Lieferant A;DE111111111;;1;;Stift;10;C62;1,00;19
A-1;02.08.2026;Lieferant A;DE111111111;;2;;Papier;5;C62;2,00;19
`;
    const result = read(text);
    expect(result.records).toEqual([]);
    expect(result.problems).toEqual([{ line: 3, field: "orderDate", code: "inconsistent_header" }]);
  });

  test("doppelte Positionsnummer, fehlende Beschreibung, falsche Spaltenzahl", () => {
    const text = `${HEADER}
A-1;;Lieferant A;;;1;;Stift;10;C62;1,00;19
A-1;;Lieferant A;;;1;;;5;C62;2,00;19
B-1;;Lieferant B
`;
    const result = read(text);
    expect(result.records).toEqual([]);
    expect(result.problems).toEqual(
      expect.arrayContaining([
        { line: 3, field: "description", code: "missing" },
        { line: 4, field: null, code: "wrong_column_count" },
      ]),
    );
    expect(result.problems.some((problem) => problem.field === "lines")).toBe(true);
  });

  test("Formel-Praefixe in Textfeldern bleiben Text, in Zahlenfeldern sind sie keine Zahl", () => {
    const text = `${HEADER}
A-1;;=HYPERLINK("http://evil");;;1;@SUMME;+cmd|' /C calc'!A0;1;C62;1,00;19
B-1;;Lieferant B;;;1;;Toner;=1+1;C62;50,00;19
`;
    const result = read(text);
    expect(result.records).toHaveLength(1);
    expect(result.records[0].supplier.name).toBe('=HYPERLINK("http://evil")');
    expect(result.records[0].lines[0]).toMatchObject({ articleNumber: "@SUMME", description: "+cmd|' /C calc'!A0" });
    expect(result.problems).toEqual([{ line: 3, field: "quantity", code: "invalid_number" }]);
  });

  test("keine Zellinhalte in den Problemen", () => {
    const text = `${HEADER}
A-1;01.08.2026;Geheim GmbH;DE111111111;;1;;Stift;xx;C62;1,00;19
`;
    expect(JSON.stringify(read(text).problems)).not.toContain("Geheim");
  });
});

describe("Datei am Inhalt geprueft", () => {
  test.each([
    ["falsche Kopfzeile", utf8("nummer;datum\n1;2"), "wrong_columns"],
    ["kein UTF-8", new Uint8Array([0xff, 0xfe, 0x00, 0x41]), "not_utf8"],
    ["leer", utf8(""), "empty"],
    ["Markdown statt CSV", utf8("# Bestellung\n\n| a | b |"), "wrong_columns"],
  ] as const)("%s → %s", (_label, bytes, code) => {
    const result = readPurchaseOrderCsv(bytes);
    expect(result.ok ? null : result.code).toBe(code);
  });

  test("zu gross → file_too_large", () => {
    const result = readPurchaseOrderCsv(new Uint8Array(MAX_CSV_BYTES + 1));
    expect(result.ok ? null : result.code).toBe("file_too_large");
  });

  test("Tausendertrennzeichen-Mengen und Steuersatz leer", () => {
    const text = `${HEADER}
A-1;;Lieferant A;;;1;;Schrauben;1.000;C62;0,05;
`;
    expect(read(text).records[0].lines[0]).toMatchObject({ quantity: "1000", unitPrice: "0.05", taxRate: null });
  });
});
