import { Decimal } from "decimal.js";
import { describe, expect, test } from "vitest";

import { readNumber } from "@/lib/import/confidence";
import { incomingRuleConfidence } from "@/lib/incoming/confidence";
import { emptyIncomingExtraction, type IncomingExtraction } from "@/lib/incoming/extraction";
import {
  detectNumberFormat,
  isValidIban,
  isValidVatId,
  mapCurrency,
  mapDocumentKind,
  mapTaxCategory,
  readAmount,
} from "@/lib/incoming/extraction-rules";

/**
 * Feste Regeln der Eingangs-Extraktion (Spec 19, Review 04.10.2026, E1–E6).
 * Jede Regel liefert bei Mehrdeutigkeit `null`/`unknown` — geraten wird nicht.
 */

function beleg(overrides: Partial<IncomingExtraction> = {}): IncomingExtraction {
  return {
    ...emptyIncomingExtraction(),
    documentKind: "Rechnung",
    currency: "EUR",
    externalNumber: "R-1",
    issueDate: "30.07.2026",
    supplier: { ...emptyIncomingExtraction().supplier, name: "Lieferant GmbH", vatId: "DE123456789" },
    lines: [
      { description: "Wartung", quantity: "2", unitCode: null, unitPrice: "100,00", taxRate: "19", lineNet: "200,00" },
    ],
    taxBreakdown: [{ rate: "19", basisAmount: "200,00", taxAmount: "38,00", exemptionReason: null }],
    documentTotals: { lineTotal: "200,00", taxTotal: "38,00", grandTotal: "238,00", duePayable: "238,00" },
    ...overrides,
  };
}

describe("E1 — Waehrung", () => {
  test.each([
    ["EUR", "eur"],
    ["€", "eur"],
    ["Euro", "eur"],
    ["GBP", "foreign"],
    ["£", "foreign"],
    ["USD", "foreign"],
    ["CHF", "foreign"],
    ["Währung siehe AGB", "unknown"],
    [null, "unknown"],
  ] as const)("%s → %s", (raw, verdict) => {
    expect(mapCurrency(raw)).toBe(verdict);
  });

  test("readNumber streicht kein Pfund- oder Dollarzeichen mehr still weg", () => {
    expect(readNumber("£99.00")).toBeNull();
    expect(readNumber("$100")).toBeNull();
    expect(readNumber("99,00 €")?.toString()).toBe("99");
  });

  test("Fremdwaehrung am Beleg und im Betrag wird markiert", () => {
    const map = incomingRuleConfidence(
      beleg({ currency: "GBP", documentTotals: { lineTotal: "£200.00", taxTotal: null, grandTotal: null, duePayable: null } }),
    );
    expect(map["currency"]?.reasons).toEqual(["foreign_currency"]);
    expect(map["documentTotals.lineTotal"]?.reasons).toEqual(["foreign_currency"]);
  });

  test("fehlende Waehrung ist unsicher, nicht stillschweigend EUR", () => {
    expect(incomingRuleConfidence(beleg({ currency: null }))["currency"]?.reasons).toEqual(["missing"]);
  });
});

describe("E2 — Belegart", () => {
  test.each([
    ["Rechnung", 380],
    ["RECHNUNG Nr.", 380],
    ["Invoice", 380],
    ["Gutschrift", 381],
    ["Credit Note", 381],
    ["Korrekturrechnung", 384],
    ["Rechnungskorrektur", 384],
    ["Abschlagsrechnung", null],
    ["Stornorechnung", null],
    ["Proforma-Rechnung", null],
    [null, null],
  ] as const)("%s → %s", (raw, code) => {
    expect(mapDocumentKind(raw)).toBe(code);
  });

  test("unbekannte Belegart wird markiert", () => {
    expect(incomingRuleConfidence(beleg({ documentKind: "Abschlagsrechnung" }))["documentKind"]?.reasons).toEqual([
      "unknown_document_kind",
    ]);
  });
});

describe("E3 — Steuerkategorie", () => {
  const zero = new Decimal(0);

  test("positiver Satz ist immer S", () => {
    expect(mapTaxCategory(new Decimal(19), [])).toBe("S");
    expect(mapTaxCategory(new Decimal(7), ["irgendwas"])).toBe("S");
  });

  test.each([
    ["Steuerschuldnerschaft des Leistungsempfängers", "AE"],
    ["Reverse Charge gem. § 13b UStG", "AE"],
    ["Steuerfreie innergemeinschaftliche Lieferung", "K"],
    ["Ausfuhrlieferung, steuerfrei nach § 4 Nr. 1a UStG", "G"],
    ["Nullsatz nach § 12 Abs. 3 UStG", "Z"],
    ["Gemäß § 19 UStG wird keine Umsatzsteuer berechnet", "E"],
    ["Steuerfrei nach § 4 Nr. 14 UStG", "E"],
  ] as const)("0 %% mit „%s“ → %s", (note, category) => {
    expect(mapTaxCategory(zero, [note])).toBe(category);
  });

  test("0 % ohne Vermerk oder mit widerspruechlichen Vermerken → null", () => {
    expect(mapTaxCategory(zero, [null])).toBeNull();
    expect(mapTaxCategory(zero, ["Reverse Charge", "Ausfuhrlieferung"])).toBeNull();
  });

  test("ohne eindeutige Kategorie wird der Satz markiert", () => {
    const map = incomingRuleConfidence(
      beleg({ taxBreakdown: [{ rate: "0", basisAmount: "200,00", taxAmount: "0,00", exemptionReason: null }] }),
    );
    expect(map["taxBreakdown.0.rate"]?.reasons).toEqual(["unknown_tax_category"]);
  });

  test("der Vermerk am Beleg reicht fuer die Gruppe", () => {
    const map = incomingRuleConfidence(
      beleg({
        taxNotes: "Steuerschuldnerschaft des Leistungsempfängers",
        taxBreakdown: [{ rate: "0", basisAmount: "200,00", taxAmount: "0,00", exemptionReason: null }],
      }),
    );
    expect(map["taxBreakdown.0.rate"]).toBeUndefined();
  });
});

describe("E4 — Zahlenformat je Beleg", () => {
  test("Format aus eindeutigen Zahlen", () => {
    expect(detectNumberFormat(["1.234,56", "2"])).toBe("de");
    expect(detectNumberFormat(["1,234.56", "2"])).toBe("en");
    expect(detectNumberFormat(["1,500", "1.500", "2"])).toBe("unknown");
    expect(detectNumberFormat(["1,50", "1.50"])).toBe("unknown");
  });

  test("1,500 ist im englischen Beleg 1500, im deutschen 1,5, ohne Format mehrdeutig", () => {
    expect(readAmount("1,500", "en")).toEqual({ kind: "number", value: new Decimal(1500) });
    expect(readAmount("1,500", "de")).toEqual({ kind: "number", value: new Decimal(1.5) });
    expect(readAmount("1,500", "unknown")).toEqual({ kind: "ambiguous" });
    expect(readAmount("1.500", "unknown")).toEqual({ kind: "ambiguous" });
  });

  test("englischer Beleg: Positionen und Summe werden richtig gelesen, keine Fehlmarkierung", () => {
    const englisch = beleg({
      lines: [{ description: "Licence", quantity: "1", unitCode: null, unitPrice: "1,500.00", taxRate: "19", lineNet: "1,500.00" }],
      taxBreakdown: [{ rate: "19", basisAmount: "1,500.00", taxAmount: "285.00", exemptionReason: null }],
      documentTotals: { lineTotal: "1,500.00", taxTotal: "285.00", grandTotal: "1,785.00", duePayable: "1,785.00" },
    });
    expect(incomingRuleConfidence(englisch)).toEqual({});
  });

  test("ohne eindeutiges Format wird eine mehrdeutige Zahl markiert statt gelesen", () => {
    const unklar = beleg({
      lines: [{ description: "Licence", quantity: "1", unitCode: null, unitPrice: "1,500", taxRate: "19", lineNet: null }],
      taxBreakdown: [],
      documentTotals: null,
    });
    expect(incomingRuleConfidence(unklar)["lines.0.unitPrice"]?.reasons).toEqual(["ambiguous_number"]);
  });
});

describe("E5 — IBAN und USt-IdNr.", () => {
  test("IBAN: Pruefziffer und Laenge", () => {
    expect(isValidIban("DE89 3704 0044 0532 0130 00")).toBe(true);
    expect(isValidIban("GB82WEST12345698765432")).toBe(true);
    expect(isValidIban("DE89370400440532013001")).toBe(false); // Pruefziffer
    expect(isValidIban("DE8937040044053201300")).toBe(false); // Laenge
    expect(isValidIban("keine IBAN")).toBe(false);
  });

  test("USt-IdNr.: Form", () => {
    expect(isValidVatId("DE123456789")).toBe(true);
    expect(isValidVatId("DE 123 456 789")).toBe(true);
    expect(isValidVatId("DE12345678")).toBe(false);
    expect(isValidVatId("ATU12345678")).toBe(true);
    expect(isValidVatId("013/815/08151")).toBe(false);
  });

  test("ungueltige IBAN und USt-IdNr. werden markiert", () => {
    const map = incomingRuleConfidence(
      beleg({ supplier: { ...beleg().supplier, iban: "DE89370400440532013001", vatId: "DE12345" } }),
    );
    expect(map["supplier.iban"]?.reasons).toEqual(["invalid_iban"]);
    expect(map["supplier.vatId"]?.reasons).toEqual(["invalid_vat_id"]);
  });
});

describe("E6 — Gegenprobe mit ausgewiesenem Zeilenbetrag", () => {
  test("Positionsrabatt: der ausgewiesene Zeilenbetrag zaehlt, kein Fehlalarm", () => {
    // 2 x 100,00 = 200,00, abzueglich 10 % Rabatt → ausgewiesen 180,00
    const rabatt = beleg({
      lines: [{ description: "Wartung", quantity: "2", unitCode: null, unitPrice: "100,00", taxRate: "19", lineNet: "180,00" }],
      taxBreakdown: [{ rate: "19", basisAmount: "180,00", taxAmount: "34,20", exemptionReason: null }],
      documentTotals: { lineTotal: "180,00", taxTotal: "34,20", grandTotal: "214,20", duePayable: "214,20" },
    });
    expect(incomingRuleConfidence(rabatt)).toEqual({});
  });

  test("ohne Zeilenbetrag rechnet die Gegenprobe Menge x Preis", () => {
    const ohne = beleg({
      lines: [{ description: "Wartung", quantity: "2", unitCode: null, unitPrice: "100,00", taxRate: "19", lineNet: null }],
      documentTotals: { lineTotal: "250,00", taxTotal: null, grandTotal: null, duePayable: null },
    });
    expect(incomingRuleConfidence(ohne)["lines.0.quantity"]?.reasons).toEqual(["totals_mismatch"]);
  });
});
