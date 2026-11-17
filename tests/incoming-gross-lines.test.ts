import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";

import { adaptLlmExtraction } from "@/lib/incoming/adapters/llm";
import { checkCalculation } from "@/lib/incoming/checks/calc";
import { emptyIncomingExtraction, type IncomingExtraction } from "@/lib/incoming/extraction";

/**
 * Bruttopositionen (guidelines 034, Punkt 7; Nutzerentscheidung 08.11.2026).
 *
 * Shop-Rechnungen fuehren ihre Positionen oft brutto: Die Positionsbetraege
 * ergeben den Rechnungsbetrag, der Kopf weist Netto und Steuer getrennt aus.
 * Das Modell liest die Zahlen richtig ab — aber `unitPrice`/`lineNet` sind
 * Nettofelder (EN 16931 BT-146/BT-131). Der Adapter erkennt den Fall
 * deterministisch und rechnet mit Decimal auf netto um; gerechnet wird nie
 * im Modell (CLAUDE.md, Kernprinzip 2).
 */

function invoiceWith(overrides: Partial<IncomingExtraction>): IncomingExtraction {
  return {
    ...emptyIncomingExtraction(),
    documentKind: "Rechnung",
    currency: "EUR",
    externalNumber: "4711",
    issueDate: "18.10.2026",
    supplier: {
      name: "Shop GmbH",
      addressLine1: null,
      addressLine2: null,
      postalCode: null,
      city: null,
      countryCode: "DE",
      vatId: null,
      taxNumber: null,
      iban: null,
    },
    buyer: { name: null, vatId: null },
    ...overrides,
  };
}

const eq = (actual: string | null | undefined, expected: string) =>
  expect(actual === null || actual === undefined ? null : new Decimal(actual).toFixed(4)).toBe(
    new Decimal(expected).toFixed(4),
  );

describe("Bruttopositionen", () => {
  it("rechnet Bruttopositionen auf netto um, wenn sie den Bruttobetrag ergeben", () => {
    const result = adaptLlmExtraction(
      invoiceWith({
        lines: [
          { description: "Kaffee", quantity: "2", unitCode: "Stk", unitPrice: "11,90 €", taxRate: "19", lineNet: "23,80 €" },
          { description: "Tasse", quantity: "1", unitCode: "Stk", unitPrice: "5,95 €", taxRate: "19", lineNet: "5,95 €" },
          { description: "Rabatt", quantity: "1", unitCode: "Stk", unitPrice: "-2,38 €", taxRate: "19", lineNet: "-2,38 €" },
        ],
        taxBreakdown: [{ rate: "19", basisAmount: "23,00", taxAmount: "4,37", exemptionReason: null }],
        documentTotals: { lineTotal: "23,00 €", taxTotal: "4,37 €", grandTotal: "27,37 €", duePayable: "27,37 €" },
      }),
      {},
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [kaffee, tasse, rabatt] = result.invoice.lines;
    eq(kaffee.unitPrice, "10");
    eq(kaffee.lineNet, "20");
    eq(tasse.lineNet, "5");
    eq(rabatt.unitPrice, "-2");
    eq(rabatt.lineNet, "-2");

    // Ein Hinweis am Beleg, keine Markierung je Position.
    expect(result.confidence["documentTotals.lineTotal"]?.reasons).toContain("gross_lines_converted");
    expect(Object.keys(result.confidence).filter((path) => path.startsWith("lines."))).toEqual([]);

    // Die Rechenkette aus Spec 20 geht danach auf.
    expect(checkCalculation(result.invoice).findings.filter((f) => f.code.startsWith("calc_"))).toEqual([]);
  });

  it("legt eine Rundungsdifferenz auf die groesste Position und markiert nur sie", () => {
    const result = adaptLlmExtraction(
      invoiceWith({
        lines: [
          { description: "A", quantity: "1", unitCode: "Stk", unitPrice: "9,99", taxRate: "19", lineNet: "9,99" },
          { description: "B", quantity: "1", unitCode: "Stk", unitPrice: "9,99", taxRate: "19", lineNet: "9,99" },
          { description: "C", quantity: "2", unitCode: "Stk", unitPrice: "9,99", taxRate: "19", lineNet: "19,98" },
        ],
        // 39,96 brutto; netto je Position 8,40 / 8,40 / 16,79 = 33,59 —
        // ausgewiesen ist 33,58 (auf der Summe gerundet).
        taxBreakdown: [{ rate: "19", basisAmount: "33,58", taxAmount: "6,38", exemptionReason: null }],
        documentTotals: { lineTotal: "33,58", taxTotal: "6,38", grandTotal: "39,96", duePayable: "39,96" },
      }),
      {},
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const nets = result.invoice.lines.map((line) => new Decimal(line.lineNet ?? "0"));
    expect(nets.reduce((a, b) => a.plus(b), new Decimal(0)).toFixed(2)).toBe("33.58");
    // Die Differenz traegt C, die betragsmaessig groesste Position.
    expect(result.confidence["lines.2.lineNet"]?.reasons).toContain("gross_rounding_adjusted");
    // Menge × Einzelpreis passt auch an der ausgeglichenen Position.
    expect(checkCalculation(result.invoice).findings.filter((f) => f.code.startsWith("calc_"))).toEqual([]);
    expect(result.confidence["lines.0.lineNet"]).toBeUndefined();
    expect(result.confidence["documentTotals.lineTotal"]?.reasons).toContain("gross_lines_converted");
  });

  it("laesst eine Nettorechnung unveraendert", () => {
    const result = adaptLlmExtraction(
      invoiceWith({
        lines: [{ description: "Wartung", quantity: "3", unitCode: "Std", unitPrice: "100,00", taxRate: "19", lineNet: "300,00" }],
        taxBreakdown: [{ rate: "19", basisAmount: "300,00", taxAmount: "57,00", exemptionReason: null }],
        documentTotals: { lineTotal: "300,00", taxTotal: "57,00", grandTotal: "357,00", duePayable: "357,00" },
      }),
      {},
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    eq(result.invoice.lines[0].lineNet, "300");
    expect(result.confidence["documentTotals.lineTotal"]).toBeUndefined();
  });

  it("rechnet nicht um, wenn die Positionen weder Netto noch Brutto ergeben", () => {
    const result = adaptLlmExtraction(
      invoiceWith({
        lines: [{ description: "X", quantity: "1", unitCode: "Stk", unitPrice: "50,00", taxRate: "19", lineNet: "50,00" }],
        taxBreakdown: [{ rate: "19", basisAmount: "100,00", taxAmount: "19,00", exemptionReason: null }],
        documentTotals: { lineTotal: "100,00", taxTotal: "19,00", grandTotal: "119,00", duePayable: "119,00" },
      }),
      {},
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    eq(result.invoice.lines[0].lineNet, "50");
    expect(result.confidence["documentTotals.lineTotal"]?.reasons ?? []).not.toContain("gross_lines_converted");
  });

  it("rechnet nicht um, wenn eine Differenz groesser als Rundung bleibt", () => {
    // Brutto passt zum Rechnungsbetrag, aber der ausgewiesene Nettobetrag
    // passt zu keiner Umrechnung — dann entscheidet der Mensch im Review.
    const result = adaptLlmExtraction(
      invoiceWith({
        lines: [{ description: "X", quantity: "1", unitCode: "Stk", unitPrice: "119,00", taxRate: "19", lineNet: "119,00" }],
        taxBreakdown: [{ rate: "19", basisAmount: "90,00", taxAmount: "29,00", exemptionReason: null }],
        documentTotals: { lineTotal: "90,00", taxTotal: "29,00", grandTotal: "119,00", duePayable: "119,00" },
      }),
      {},
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    eq(result.invoice.lines[0].lineNet, "119");
    expect(result.confidence["documentTotals.lineTotal"]?.reasons ?? []).not.toContain("gross_lines_converted");
  });

  it("rechnet nicht um, wenn ein Steuersatz fehlt", () => {
    const result = adaptLlmExtraction(
      invoiceWith({
        // Eine Position mit Satz, eine ohne: Kein Satz wird geerbt, und ohne
        // Satz laesst sich die zweite nicht umrechnen.
        lines: [
          { description: "X", quantity: "1", unitCode: "Stk", unitPrice: "119,00", taxRate: "19", lineNet: "119,00" },
          { description: "Y", quantity: "1", unitCode: "Stk", unitPrice: "119,00", taxRate: null, lineNet: "119,00" },
        ],
        taxBreakdown: [{ rate: "19", basisAmount: "200,00", taxAmount: "38,00", exemptionReason: null }],
        documentTotals: { lineTotal: "200,00", taxTotal: "38,00", grandTotal: "238,00", duePayable: "238,00" },
      }),
      {},
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    eq(result.invoice.lines[0].lineNet, "119");
  });

  it("uebernimmt den einzigen Satz der Aufschluesselung, wenn die Positionen keinen tragen", () => {
    // Wie die Lobomy-Rechnung: kein Satz je Position, unten „Umsatzsteuer 7 %".
    // Das Modell schrieb an jede Position „0" — das steht nicht im Dokument.
    const result = adaptLlmExtraction(
      invoiceWith({
        lines: [
          { description: "Brot", quantity: "2", unitCode: "Stk", unitPrice: "5,35", taxRate: "0", lineNet: "10,70" },
          { description: "Rabatt", quantity: "1", unitCode: "Stk", unitPrice: "-1,07", taxRate: null, lineNet: "-1,07" },
        ],
        taxNotes: "7%",
        taxBreakdown: [{ rate: "7%", basisAmount: "9,00", taxAmount: "0,63", exemptionReason: null }],
        documentTotals: { lineTotal: "9,00", taxTotal: "0,63", grandTotal: "9,63", duePayable: "9,63" },
      }),
      {},
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const line of result.invoice.lines) eq(line.taxRate, "7");
    eq(result.invoice.lines[0].lineNet, "10");
    eq(result.invoice.lines[1].lineNet, "-1");
    expect(result.confidence["taxBreakdown.0.rate"]?.reasons).toContain("line_rate_from_breakdown");
    expect(result.confidence["documentTotals.lineTotal"]?.reasons).toContain("gross_lines_converted");
    expect(checkCalculation(result.invoice).findings.filter((f) => f.code.startsWith("calc_"))).toEqual([]);
  });

  it("uebernimmt keinen Satz, wenn die Aufschluesselung mehrere Saetze hat", () => {
    const result = adaptLlmExtraction(
      invoiceWith({
        lines: [{ description: "X", quantity: "1", unitCode: "Stk", unitPrice: "10,00", taxRate: null, lineNet: "10,00" }],
        taxBreakdown: [
          { rate: "7", basisAmount: "5,00", taxAmount: "0,35", exemptionReason: null },
          { rate: "19", basisAmount: "5,00", taxAmount: "0,95", exemptionReason: null },
        ],
        documentTotals: { lineTotal: "10,00", taxTotal: "1,30", grandTotal: "11,30", duePayable: "11,30" },
      }),
      {},
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.invoice.lines[0].taxRate).toBeNull();
    expect(result.confidence["taxBreakdown.0.rate"]?.reasons ?? []).not.toContain("line_rate_from_breakdown");
  });

  it("laesst echte 0-%-Positionen stehen, wenn die Aufschluesselung 0 % ausweist", () => {
    const result = adaptLlmExtraction(
      invoiceWith({
        lines: [{ description: "Buch", quantity: "1", unitCode: "Stk", unitPrice: "10,00", taxRate: "0", lineNet: "10,00" }],
        taxNotes: "steuerfrei nach § 4 UStG",
        taxBreakdown: [{ rate: "0", basisAmount: "10,00", taxAmount: "0,00", exemptionReason: "steuerfrei nach § 4 UStG" }],
        documentTotals: { lineTotal: "10,00", taxTotal: "0,00", grandTotal: "10,00", duePayable: "10,00" },
      }),
      {},
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    eq(result.invoice.lines[0].taxRate, "0");
    expect(result.confidence["taxBreakdown.0.rate"]?.reasons ?? []).not.toContain("line_rate_from_breakdown");
  });

  it("hebt die Summen-Gegenprobe auf, die vor der Umrechnung auf den Bruttowerten anschlug", () => {
    const extraction = invoiceWith({
      lines: [
        { description: "Kaffee", quantity: "2", unitCode: "Stk", unitPrice: "11,90", taxRate: "19", lineNet: "23,80" },
        { description: "Tasse", quantity: "1", unitCode: "Stk", unitPrice: "5,95", taxRate: "19", lineNet: "5,95" },
      ],
      taxBreakdown: [{ rate: "19", basisAmount: "25,00", taxAmount: "4,75", exemptionReason: null }],
      documentTotals: { lineTotal: "25,00", taxTotal: "4,75", grandTotal: "29,75", duePayable: "29,75" },
    });
    // So kommt die Bewertung aus `incomingRuleConfidence` (Summen-Gegenprobe).
    const before = {
      "lines.0.quantity": { level: "unsure" as const, reasons: ["totals_mismatch" as const] },
      "lines.0.unitPrice": { level: "unsure" as const, reasons: ["totals_mismatch" as const, "pass_mismatch" as const] },
      "lines.1.quantity": { level: "unsure" as const, reasons: ["totals_mismatch" as const] },
      "lines.1.unitPrice": { level: "unsure" as const, reasons: ["totals_mismatch" as const] },
    };

    const result = adaptLlmExtraction(extraction, before);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.confidence["lines.0.quantity"]).toBeUndefined();
    expect(result.confidence["lines.1.unitPrice"]).toBeUndefined();
    // Ein anderer Grund bleibt stehen.
    expect(result.confidence["lines.0.unitPrice"]?.reasons).toEqual(["pass_mismatch"]);
  });

  it("laesst die Summen-Gegenprobe stehen, wenn nicht umgerechnet wurde", () => {
    const result = adaptLlmExtraction(
      invoiceWith({
        lines: [{ description: "X", quantity: "1", unitCode: "Stk", unitPrice: "50,00", taxRate: "19", lineNet: "50,00" }],
        taxBreakdown: [{ rate: "19", basisAmount: "100,00", taxAmount: "19,00", exemptionReason: null }],
        documentTotals: { lineTotal: "100,00", taxTotal: "19,00", grandTotal: "119,00", duePayable: "119,00" },
      }),
      { "lines.0.quantity": { level: "unsure", reasons: ["totals_mismatch"] } },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.confidence["lines.0.quantity"]?.reasons).toEqual(["totals_mismatch"]);
  });

  it("rechnet auch den Kandidaten aus Pass 2 auf netto um", () => {
    // Sonst boete das Review einen Bruttowert fuer ein Nettofeld an.
    const result = adaptLlmExtraction(
      invoiceWith({
        lines: [{ description: "Kaffee", quantity: "2", unitCode: "Stk", unitPrice: "11,90", taxRate: "19", lineNet: "23,80" }],
        taxBreakdown: [{ rate: "19", basisAmount: "20,00", taxAmount: "3,80", exemptionReason: null }],
        documentTotals: { lineTotal: "20,00", taxTotal: "3,80", grandTotal: "23,80", duePayable: "23,80" },
      }),
      {
        "lines.0.unitPrice": { level: "unsure", reasons: ["pass_mismatch"], alternative: "11,95 €" },
        "lines.0.lineNet": { level: "unsure", reasons: ["pass_mismatch"], alternative: "kaputt" },
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 11,95 / 1,19 = 10,0420... -> vier Stellen, deutsch geschrieben wie im Review
    expect(result.confidence["lines.0.unitPrice"]?.alternative).toBe("10,042");
    // Ein unlesbarer Kandidat wird nicht als Bruttowert stehen gelassen.
    expect(result.confidence["lines.0.lineNet"]?.alternative).toBeNull();
  });
});
