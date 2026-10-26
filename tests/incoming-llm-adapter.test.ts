import { describe, expect, it } from "vitest";

import { adaptLlmExtraction } from "@/lib/incoming/adapters/llm";
import { emptyIncomingExtraction, type IncomingExtraction } from "@/lib/incoming/extraction";

/**
 * LLM-Extraktion → `IncomingInvoice` (Spec 19, Teil 2).
 *
 * Die Zusage des Adapters: Was eindeutig lesbar ist, kommt normalisiert an;
 * was nicht, wird `null` und markiert — nie geraten, nie gerundet.
 */

function sample(overrides: Partial<IncomingExtraction> = {}): IncomingExtraction {
  return {
    ...emptyIncomingExtraction(),
    documentKind: "Rechnung",
    currency: "EUR",
    externalNumber: "RE-2026-0815",
    issueDate: "30.07.2026",
    serviceDate: "28.07.2026",
    supplier: {
      name: "Büro Müller GmbH",
      addressLine1: "Hauptstraße 5",
      addressLine2: null,
      postalCode: "50667",
      city: "Köln",
      countryCode: "DE",
      vatId: "DE 123 456 789",
      taxNumber: null,
      iban: "DE89 3704 0044 0532 0130 00",
    },
    buyer: { name: "Testfirma A GmbH", vatId: null },
    lines: [
      { description: "Wartung", quantity: "3", unitCode: "Std.", unitPrice: "100,00", taxRate: "19", lineNet: "300,00" },
      { description: "Kabel", quantity: "1.500", unitCode: "Stück", unitPrice: "0,20", taxRate: "19", lineNet: "300,00" },
    ],
    taxBreakdown: [{ rate: "19", basisAmount: "600,00", taxAmount: "114,00", exemptionReason: null }],
    documentTotals: { lineTotal: "600,00", taxTotal: "114,00", grandTotal: "714,00", duePayable: "714,00" },
    ...overrides,
  };
}

describe("adaptLlmExtraction", () => {
  it("normalisiert einen sauberen Beleg ohne neue Markierungen", () => {
    const result = adaptLlmExtraction(sample(), {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { invoice, confidence } = result;
    expect(invoice.source).toBe("pdf_llm");
    expect(invoice.documentType).toBe(380);
    expect(invoice.issueDate).toBe("2026-07-30");
    expect(invoice.serviceDate).toBe("2026-07-28");
    expect(invoice.supplier.vatId).toBe("DE123456789");
    expect(invoice.supplier.iban).toBe("DE89370400440532013000");
    // Das Format des Belegs ist deutsch (`100,00`), also ist `1.500` eintausendfünfhundert.
    expect(invoice.lines[1].quantity).toBe("1500");
    expect(invoice.lines[0].unitCode).toBe("HUR");
    expect(invoice.lines[1].unitCode).toBe("C62");
    expect(invoice.lines[0].lineNet).toBe("300");
    expect(invoice.lines[0].taxCategory).toBe("S");
    expect(invoice.taxBreakdown).toEqual([
      { category: "S", rate: "19", basisAmount: "600", taxAmount: "114", exemptionReason: null },
    ]);
    expect(invoice.documentTotals.grandTotal).toBe("714");
    expect(confidence).toEqual({});
  });

  it("veraendert die hereingegebene Bewertung nicht", () => {
    const incoming = { externalNumber: { level: "unsure" as const, reasons: ["pass_mismatch" as const] } };
    const result = adaptLlmExtraction(sample({ issueDate: "irgendwann" }), incoming);
    expect(result.ok).toBe(true);
    expect(incoming).toEqual({ externalNumber: { level: "unsure", reasons: ["pass_mismatch"] } });
    if (result.ok) {
      expect(result.confidence.externalNumber.reasons).toEqual(["pass_mismatch"]);
      expect(result.confidence.issueDate.reasons).toContain("not_a_date");
    }
  });

  it("scheitert an einer fremden Waehrung — im Feld oder im Betrag", () => {
    expect(adaptLlmExtraction(sample({ currency: "USD" }), {})).toMatchObject({ ok: false, code: "unsupported_currency" });
    const pound = sample();
    pound.documentTotals = { lineTotal: "£600.00", taxTotal: null, grandTotal: null, duePayable: null };
    expect(adaptLlmExtraction(pound, {})).toMatchObject({ ok: false, code: "unsupported_currency" });
  });

  it("scheitert ohne lesbaren Lieferanten", () => {
    const result = adaptLlmExtraction(sample({ supplier: { ...sample().supplier, name: "  " } }), {});
    expect(result).toMatchObject({ ok: false, code: "supplier_missing" });
  });

  it("fehlende Waehrung bleibt EUR, ist aber nicht hier zu entscheiden (Regel-Confidence markiert)", () => {
    const result = adaptLlmExtraction(sample({ currency: null }), {});
    expect(result.ok && result.invoice.currency).toBe("EUR");
  });

  it("mehrdeutige Zahl wird null und markiert statt geraten", () => {
    const extraction = sample();
    // Nur mehrdeutige Zahlen im ganzen Beleg: Das Format ist nicht bestimmbar.
    extraction.lines = [{ description: "Kabel", quantity: "1.500", unitCode: null, unitPrice: "2", taxRate: "19", lineNet: null }];
    extraction.taxBreakdown = [];
    extraction.documentTotals = null;
    const result = adaptLlmExtraction(extraction, {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.invoice.lines[0].quantity).toBeNull();
    expect(result.confidence["lines.0.quantity"].reasons).toContain("ambiguous_number");
  });

  it("mehr Nachkommastellen als die Spalte haelt: null statt still gerundet", () => {
    const extraction = sample();
    extraction.lines[0].lineNet = "300,005";
    const result = adaptLlmExtraction(extraction, {});
    expect(result.ok && result.invoice.lines[0].lineNet).toBeNull();
    expect(result.ok && result.confidence["lines.0.lineNet"].reasons).toContain("not_a_number");
  });

  it("unbekannte Einheit wird nicht zu Stueck", () => {
    const extraction = sample();
    extraction.lines[0].unitCode = "Rolle";
    const result = adaptLlmExtraction(extraction, {});
    expect(result.ok && result.invoice.lines[0].unitCode).toBeNull();
    expect(result.ok && result.confidence["lines.0.unitCode"].reasons).toContain("unrecognized_value");
  });

  it("Gutschrift, Korrektur und Unbekanntes", () => {
    expect(adaptLlmExtraction(sample({ documentKind: "Gutschrift" }), {})).toMatchObject({ ok: true, invoice: { documentType: 381 } });
    const unknown = adaptLlmExtraction(sample({ documentKind: "Abschlagsrechnung" }), {});
    expect(unknown).toMatchObject({ ok: true, invoice: { documentType: 380 } });
    expect(unknown.ok && unknown.confidence.documentKind.reasons).toContain("unknown_document_kind");
  });

  it("Leistungszeitraum: vollstaendig uebernommen, verkehrt markiert", () => {
    const period = adaptLlmExtraction(
      sample({ serviceDate: null, servicePeriodStart: "01.07.2026", servicePeriodEnd: "31.07.2026" }),
      {},
    );
    expect(period.ok && period.invoice.servicePeriod).toEqual({ start: "2026-07-01", end: "2026-07-31" });

    const reversed = adaptLlmExtraction(
      sample({ serviceDate: null, servicePeriodStart: "31.07.2026", servicePeriodEnd: "01.07.2026" }),
      {},
    );
    expect(reversed.ok && reversed.invoice.servicePeriod).toBeNull();
    expect(reversed.ok && reversed.confidence.servicePeriodStart.reasons).toContain("not_a_date");
  });

  it("0-%-Gruppe ohne eindeutigen Vermerk faellt aus der Aufschluesselung und ist markiert", () => {
    const extraction = sample({
      taxBreakdown: [{ rate: "0", basisAmount: "600,00", taxAmount: "0,00", exemptionReason: null }],
    });
    const result = adaptLlmExtraction(extraction, {});
    expect(result.ok && result.invoice.taxBreakdown).toEqual([]);
    expect(result.ok && result.confidence["taxBreakdownDropped.0.rate"].reasons).toContain("unknown_tax_category");
    expect(result.ok && result.confidence["taxBreakdown.0.rate"]).toBeUndefined();

    const reverseCharge = adaptLlmExtraction(
      sample({
        taxNotes: "Steuerschuldnerschaft des Leistungsempfängers",
        taxBreakdown: [{ rate: "0", basisAmount: "600,00", taxAmount: "0,00", exemptionReason: null }],
      }),
      {},
    );
    expect(reverseCharge.ok && reverseCharge.invoice.taxBreakdown[0].category).toBe("AE");
  });

  it("Markierungen folgen der Gruppe, wenn eine davor wegfaellt", () => {
    const extraction = sample({
      taxBreakdown: [
        { rate: "0", basisAmount: "100,00", taxAmount: "0,00", exemptionReason: null },
        { rate: "19", basisAmount: "500,00", taxAmount: "95,00", exemptionReason: null },
      ],
    });
    // Pass 2 hat beim Steuerbetrag der **zweiten** Gruppe etwas anderes gelesen.
    const result = adaptLlmExtraction(extraction, {
      "taxBreakdown.1.taxAmount": { level: "unsure", reasons: ["pass_mismatch"], alternative: "59,00" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.invoice.taxBreakdown).toHaveLength(1);
    expect(result.invoice.taxBreakdown[0].taxAmount).toBe("95");
    // Die Markierung sitzt jetzt an der Gruppe, die im Beleg an Stelle 0 steht.
    expect(result.confidence["taxBreakdown.0.taxAmount"]).toMatchObject({ alternative: "59,00" });
    expect(result.confidence["taxBreakdown.1.taxAmount"]).toBeUndefined();
    expect(result.confidence["taxBreakdownDropped.0.rate"].reasons).toContain("unknown_tax_category");
  });

  it("Position ohne Bezeichnung bleibt stehen, als fehlend markiert", () => {
    const extraction = sample();
    extraction.lines[0].description = " ";
    const result = adaptLlmExtraction(extraction, {});
    expect(result.ok && result.invoice.lines.map((line) => line.position)).toEqual([1, 2]);
    expect(result.ok && result.confidence["lines.0.description"].reasons).toContain("missing");
  });

  it("Text ueber der Feldgrenze wird null, nicht abgeschnitten", () => {
    const result = adaptLlmExtraction(sample({ purchaseOrderReference: "x".repeat(201) }), {});
    expect(result.ok && result.invoice.purchaseOrderReference).toBeNull();
    expect(result.ok && result.confidence.purchaseOrderReference.reasons).toContain("unrecognized_value");
  });

  it("Betrag ausserhalb des Bereichs: Feld null, Zeile bleibt", () => {
    const extraction = sample();
    extraction.lines[0].unitPrice = "99999999999999,00";
    const result = adaptLlmExtraction(extraction, {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.invoice.lines[0].unitPrice).toBeNull();
    expect(result.invoice.lines[0].description).toBe("Wartung");
  });
});
