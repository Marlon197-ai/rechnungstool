import { describe, expect, test } from "vitest";

import { bookingText, documentField, EXTF_WRITER } from "@/lib/incoming/datev/extf";
import type { Booking, DatevSettings, WriterInput } from "@/lib/incoming/datev/types";

/**
 * Der Schreiber fuer den DATEV-Buchungsstapel (Spec 22). Erwartungen aus der
 * Formatbeschreibung (developer.datev.de, DATEV-Format) und den Musterdaten
 * `EXTF_Buchungsstapel.csv` — siehe Kommentar in `extf.ts`.
 */

const DOC = "0b6f2c7e-3a1d-4c2b-9e8f-1a2b3c4d5e6f";

const SETTINGS: DatevSettings = {
  consultantNumber: 1234567,
  clientNumber: 10001,
  fiscalYearStart: "2026-01-01",
  glAccountLength: 4,
  chartOfAccounts: "SKR03",
};

const BOOKING: Booking = {
  invoiceId: "inv-1",
  documentId: DOC,
  amount: "119.00",
  side: "expense_debit",
  basis: "100.00",
  tax: "19.00",
  taxCategory: "S",
  taxRate: "19",
  taxKey: "401",
  expenseAccount: "4930",
  creditorAccount: "70001",
  documentDate: "2026-09-05",
  documentNumber: "RE 2026.0815",
  text: "Büro Müller GmbH",
};

function input(overrides: Partial<WriterInput> = {}): WriterInput {
  return {
    settings: SETTINGS,
    bookings: [BOOKING],
    createdAt: "2026-10-04T09:08:07.006Z",
    documentPaths: new Map([[DOC, EXTF_WRITER.documentPath(DOC, "xml")]]),
    ...overrides,
  };
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder("windows-1252").decode(bytes);
}

function renderOk(overrides: Partial<WriterInput> = {}) {
  const result = EXTF_WRITER.render(input(overrides));
  if (!result.ok) throw new Error(`Datei erwartet: ${JSON.stringify(result.failures)}`);
  return result.files;
}

/** Felder einer CSV-Zeile; reicht fuer die Testdaten (kein `;` in Textfeldern). */
const fields = (line: string) => line.split(";");

describe("EXTF-Schreiber", () => {
  test("Header: 31 Felder, EXTF 700 / Kategorie 21 / Buchungsstapel 13", () => {
    const [file] = renderOk();
    const header = fields(decode(file.bytes).split("\r\n")[0]);
    expect(header).toHaveLength(31);
    expect(header.slice(0, 6)).toEqual(['"EXTF"', "700", "21", '"Buchungsstapel"', "13", "20261004090807006"]);
    expect(header[10]).toBe("1234567"); // Beraternummer
    expect(header[11]).toBe("10001"); // Mandantennummer
    expect(header[12]).toBe("20260101"); // WJ-Beginn
    expect(header[13]).toBe("4"); // Sachkontenlaenge
    expect(header[14]).toBe("20260901"); // Datum von
    expect(header[15]).toBe("20260930"); // Datum bis
    expect(header[20]).toBe("0"); // Festschreibung
    expect(header[21]).toBe('"EUR"');
    expect(header[26]).toBe('"03"'); // SKR03
  });

  test("Spaltenzeile mit 125 Feldern, CR/LF, CP1252 ohne BOM", () => {
    const [file] = renderOk();
    expect(file.path).toBe("EXTF_Buchungsstapel_2026-09.csv");
    expect(file.bytes[0]).toBe(0x22); // '"' — kein BOM
    const text = decode(file.bytes);
    expect(text.endsWith("\r\n")).toBe(true);
    expect(text.replace(/\r\n/g, "")).not.toContain("\n");
    const columns = fields(text.split("\r\n")[1]);
    expect(columns).toHaveLength(125);
    expect(columns[0]).toBe("Umsatz (ohne Soll/Haben-Kz)");
    expect(columns[8]).toBe("BU-Schlüssel");
    expect(columns[113]).toBe("Festschreibung");
    // „ü“ als ein Byte 0xFC (CP1252)
    expect(Array.from(file.bytes)).toContain(0xfc);
  });

  test("Buchung: Rechnung → Kreditor im Haben, Aufwand als Gegenkonto", () => {
    const [file] = renderOk();
    const row = fields(decode(file.bytes).split("\r\n")[2]);
    expect(row).toHaveLength(125);
    expect(row[0]).toBe("119,00");
    expect(row[1]).toBe('"H"');
    expect(row[6]).toBe("70001");
    expect(row[7]).toBe("4930");
    expect(row[8]).toBe('"401"');
    expect(row[9]).toBe("0509"); // TTMM
    expect(row[10]).toBe('"RE20260815"');
    expect(row[13]).toBe('"Büro Müller GmbH"');
    expect(row[47]).toBe('"Belegdatei"');
    expect(row[48]).toBe(`"Belege/${DOC}.xml"`);
    expect(row[113]).toBe("0");
  });

  test("Gutschrift → S", () => {
    const [file] = renderOk({ bookings: [{ ...BOOKING, side: "expense_credit" }] });
    expect(fields(decode(file.bytes).split("\r\n")[2])[1]).toBe('"S"');
  });

  test("eine Datei je Monat; abweichendes Wirtschaftsjahr im Header", () => {
    const files = renderOk({
      settings: { ...SETTINGS, fiscalYearStart: "2025-07-01" },
      bookings: [BOOKING, { ...BOOKING, invoiceId: "inv-2", documentDate: "2026-03-31" }],
    });
    expect(files.map((f) => f.path)).toEqual(["EXTF_Buchungsstapel_2026-03.csv", "EXTF_Buchungsstapel_2026-09.csv"]);
    const header = (i: number) => fields(decode(files[i].bytes).split("\r\n")[0]);
    expect(header(0)[12]).toBe("20250701");
    expect(header(1)[12]).toBe("20260701");
  });

  test("dieselbe Eingabe ergibt dieselben Bytes", () => {
    expect(renderOk()[0].bytes).toEqual(renderOk()[0].bytes);
  });

  test.each([
    ["Betrag zu gross", { amount: "12345678901.00" }, "amount_out_of_range"],
    ["Betrag 0", { amount: "0.00" }, "amount_out_of_range"],
    ["Sachkonto zu lang", { expenseAccount: "49300" }, "expense_account_length"],
    ["Kreditor zu lang", { creditorAccount: "700001" }, "creditor_account_length"],
    ["Steuerschluessel kein Zahlwert", { taxKey: "T19" }, "tax_key_invalid"],
    ["Zeichen ausserhalb CP1252", { text: "Łódź Sp. z o.o." }, "text_not_encodable"],
  ] as const)("%s → keine Datei", (_name, override, code) => {
    const result = EXTF_WRITER.render(input({ bookings: [BOOKING, { ...BOOKING, ...override }] }));
    expect(result).toEqual({ ok: false, failures: [{ invoiceId: "inv-1", code }] });
  });

  test("Beleg ohne Pfad im Paket → document_missing", () => {
    expect(EXTF_WRITER.render(input({ documentPaths: new Map() }))).toEqual({
      ok: false,
      failures: [{ invoiceId: "inv-1", code: "document_missing" }],
    });
  });

  test("documentPath nimmt nur UUIDs", () => {
    expect(EXTF_WRITER.documentPath(DOC, "pdf")).toBe(`Belege/${DOC}.pdf`);
    expect(() => EXTF_WRITER.documentPath("../x", "pdf")).toThrow();
  });
});

describe("Feldaufbereitung", () => {
  test("Belegfeld 1: nur zulaessige Zeichen, letzte 36, kein Formel-Praefix", () => {
    expect(documentField("RE-2026/0815")).toBe("RE-2026/0815");
    expect(documentField("Nr. 12, Ä;ö:")).toBe("Nr12");
    expect(documentField("-=+1")).toBe("1");
    expect(documentField("A".repeat(10) + "B".repeat(36))).toBe("B".repeat(36));
    expect(documentField(null)).toBe("");
  });

  test("Buchungstext: Steuerzeichen raus, hoechstens 60, Formel-Praefix entschaerft", () => {
    expect(bookingText("  Müller\tGmbH\n ")).toBe("Müller GmbH");
    expect(bookingText("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(Array.from(bookingText("x".repeat(80)))).toHaveLength(60);
    expect(bookingText(null)).toBe("");
  });

  test("Anfuehrungszeichen im Text werden verdoppelt", () => {
    const [file] = renderOk({ bookings: [{ ...BOOKING, text: 'Firma "Nord" KG' }] });
    expect(decode(file.bytes)).toContain('"Firma ""Nord"" KG"');
  });
});
