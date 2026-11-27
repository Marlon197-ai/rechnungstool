import { describe, expect, test } from "vitest";

import { parseGermanDecimal, toGermanDecimalInput } from "@/lib/invoice/format";
import { draftToFormInput, type DraftWithItems } from "@/lib/invoice/queries";

/**
 * Ein gespeicherter Entwurf muss im Formular so erscheinen, wie er eingegeben
 * wurde — mit Dezimalkomma. Gefunden im Playwright-Durchlauf vom 27.11.2026:
 * "3,5" und "98,33" kamen als "3.5" und "98.33" zurueck. Das Angebot macht es
 * seit Spec 23 richtig; die Rechnung zog nicht nach.
 */
describe("toGermanDecimalInput", () => {
  test.each([
    [3.5, "3,5"],
    [98.33, "98,33"],
    [19, "19"],
    ["1234.5", "1234,5"],
    [-12.75, "-12,75"],
  ])("%s -> %s", (value, expected) => {
    expect(toGermanDecimalInput(value)).toBe(expected);
  });

  test("Hin und zurueck bleibt der Wert gleich", () => {
    for (const value of ["98.33", "1234.5", "0.0001", "12"]) {
      expect(parseGermanDecimal(toGermanDecimalInput(value))).toBe(value);
    }
  });
});

describe("draftToFormInput", () => {
  test("Menge, Preis und Steuersatz kommen mit Dezimalkomma ins Formular", () => {
    const draft = {
      invoice: {
        issue_date: "2026-11-27",
        service_date: null,
        buyer_reference: null,
        notes: null,
        buyer_name: "Kunde",
        buyer_address_line1: null,
        buyer_address_line2: null,
        buyer_postal_code: null,
        buyer_city: null,
        buyer_country_code: "DE",
        buyer_vat_id: null,
        buyer_email: null,
        output_mode: "erechnung",
      },
      items: [
        { description: "Beratung", quantity: 3.5, unit_price: 98.33, tax_rate: 19, unit_code: "HUR" },
        { description: "Buch", quantity: 2, unit_price: 24.95, tax_rate: 7, unit_code: "C62" },
      ],
    } as unknown as DraftWithItems;

    const lines = draftToFormInput(draft).lines;

    expect(lines.map((l) => [l.quantity, l.unitPrice, l.taxRate])).toEqual([
      ["3,5", "98,33", "19"],
      ["2", "24,95", "7"],
    ]);
  });
});
