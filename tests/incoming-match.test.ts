import { describe, expect, test } from "vitest";

import {
  DEFAULT_TOLERANCES,
  matchInvoiceToOrders,
  normalizeDescription,
  priceAllowance,
  type MatchInput,
  type PoCandidate,
} from "@/lib/incoming/match";
import type { IncomingInvoice, IncomingLine } from "@/lib/incoming/schema";
import { toDecimal } from "@/lib/invoice/money";

/**
 * Bestellabgleich (Spec 21). Alle Betraege und Grenzen sind von Hand
 * gerechnet und stehen als Literale da — kein Erwartungswert wird aus dem Code
 * abgeleitet, den der Test prueft.
 */

const SUPPLIER_KEY = "DE987654321";

function line(position: number, overrides: Partial<IncomingLine> = {}): IncomingLine {
  return {
    position,
    articleNumber: null,
    orderLineReference: null,
    description: "Position",
    quantity: "1",
    unitCode: "C62",
    unitPrice: "10.00",
    priceBaseQuantity: null,
    allowanceTotal: null,
    chargeTotal: null,
    taxRate: "19",
    taxCategory: "S",
    lineNet: "10.00",
    ...overrides,
  };
}

function invoice(overrides: Partial<IncomingInvoice> = {}): IncomingInvoice {
  return {
    source: "xrechnung_ubl",
    documentType: 380,
    currency: "EUR",
    externalNumber: "RE-1",
    issueDate: "2026-09-15",
    serviceDate: "2026-09-10",
    servicePeriod: null,
    buyerReference: null,
    purchaseOrderReference: "PO-4711",
    supplier: {
      name: "Büro Müller GmbH",
      addressLine1: null,
      addressLine2: null,
      postalCode: null,
      city: null,
      countryCode: "DE",
      vatId: SUPPLIER_KEY,
      taxNumber: null,
      iban: null,
    },
    buyer: { name: null, addressLine1: null, addressLine2: null, postalCode: null, city: null, countryCode: null, vatId: null },
    lines: [
      line(1, { articleNumber: "ART-100", description: "Wartung Serverschrank", quantity: "3", unitPrice: "100.00", lineNet: "300.00" }),
      line(2, { articleNumber: "ART-200", description: "Kabelbinder", quantity: "200", unitPrice: "20.00", priceBaseQuantity: "100", lineNet: "40.00" }),
    ],
    taxBreakdown: [],
    documentAllowanceCharges: [],
    documentTotals: {
      lineTotal: "340.00",
      allowanceTotal: null,
      chargeTotal: null,
      taxBasisTotal: "340.00",
      taxTotal: null,
      grandTotal: null,
      prepaidAmount: null,
      roundingAmount: null,
      duePayable: null,
    },
    ...overrides,
  };
}

const PO: PoCandidate = {
  id: "po-1",
  orderNumberNormalized: "PO4711",
  supplierKey: SUPPLIER_KEY,
  supplierName: "Büro Müller GmbH",
  supplierVatId: SUPPLIER_KEY,
  status: "open",
  lines: [
    { id: "pl-1", lineNumber: 1, articleNumber: "ART-100", description: "Wartung Serverschrank", quantity: "3", unitPrice: "100.00" },
    { id: "pl-2", lineNumber: 2, articleNumber: "ART-200", description: "Kabelbinder", quantity: "200", unitPrice: "0.20" },
  ],
};

function input(overrides: Partial<MatchInput> = {}): MatchInput {
  return {
    invoice: invoice(),
    invoiceLineIds: ["il-1", "il-2"],
    assignment: { kind: "auto" },
    candidates: [PO],
    approvedElsewhere: {},
    tolerances: DEFAULT_TOLERANCES,
    ...overrides,
  };
}

const codes = (result: ReturnType<typeof matchInvoiceToOrders>) =>
  result.findings.map((finding) => `${finding.severity}:${finding.code}`);

describe("Zuordnung", () => {
  test("Bestellnummer der Rechnung → exakter Treffer, alles passt → matched", () => {
    const result = matchInvoiceToOrders(input());
    expect(result).toMatchObject({ purchaseOrderId: "po-1", assignment: "auto", status: "matched" });
    expect(result.findings).toEqual([]);
    expect(result.matches).toEqual([
      { invoiceLineId: "il-1", purchaseOrderLineId: "pl-1", matchedBy: "article_number" },
      { invoiceLineId: "il-2", purchaseOrderLineId: "pl-2", matchedBy: "article_number" },
    ]);
  });

  test("Bestellnummer normalisiert: „po 4711“ trifft PO-4711", () => {
    expect(matchInvoiceToOrders(input({ invoice: invoice({ purchaseOrderReference: "po 4711" }) })).purchaseOrderId).toBe("po-1");
  });

  test("ohne Nummer: genau eine offene Bestellung mit passender Summe → Vorschlag mit Warnung", () => {
    const result = matchInvoiceToOrders(input({ invoice: invoice({ purchaseOrderReference: null }) }));
    expect(result.purchaseOrderId).toBe("po-1");
    expect(codes(result)).toEqual(["warning:po_assigned_by_amount"]);
    expect(result.findings[0].relatedPurchaseOrderId).toBe("po-1");
  });

  test("unbekannte Nummer: gemeldet, dann Summenvergleich", () => {
    const result = matchInvoiceToOrders(input({ invoice: invoice({ purchaseOrderReference: "PO-9999" }) }));
    expect(codes(result)).toEqual(["warning:po_reference_unknown", "warning:po_assigned_by_amount"]);
  });

  test("zwei passende Bestellungen → keine Zuordnung, Kandidatenliste", () => {
    const twin = { ...PO, id: "po-2", orderNumberNormalized: "PO4712" };
    const result = matchInvoiceToOrders(input({ invoice: invoice({ purchaseOrderReference: null }), candidates: [PO, twin] }));
    expect(result).toMatchObject({ purchaseOrderId: null, status: "no_po" });
    expect(result.findings.map((finding) => [finding.code, finding.relatedPurchaseOrderId])).toEqual([
      ["po_ambiguous", "po-1"],
      ["po_ambiguous", "po-2"],
    ]);
  });

  test("geschlossene Bestellung ist kein Summen-Kandidat", () => {
    const result = matchInvoiceToOrders(
      input({ invoice: invoice({ purchaseOrderReference: null }), candidates: [{ ...PO, status: "closed" }] }),
    );
    expect(result).toMatchObject({ status: "no_po" });
    expect(codes(result)).toEqual(["warning:po_missing"]);
  });

  test("keine Bestellung → no_po (warning)", () => {
    const result = matchInvoiceToOrders(input({ invoice: invoice({ purchaseOrderReference: null }), candidates: [] }));
    expect(result).toMatchObject({ purchaseOrderId: null, status: "no_po" });
    expect(codes(result)).toEqual(["warning:po_missing"]);
  });

  test("manuell geloest → no_po, auch wenn die Nummer passen wuerde", () => {
    const result = matchInvoiceToOrders(input({ assignment: { kind: "manual", purchaseOrderId: null } }));
    expect(result).toMatchObject({ purchaseOrderId: null, assignment: "manual", status: "no_po" });
  });

  test("manuell gesetzt → genau diese Bestellung", () => {
    const other = { ...PO, id: "po-3", orderNumberNormalized: "X1" };
    const result = matchInvoiceToOrders(input({ assignment: { kind: "manual", purchaseOrderId: "po-3" }, candidates: [PO, other] }));
    expect(result).toMatchObject({ purchaseOrderId: "po-3", assignment: "manual", status: "matched" });
  });

  test("Gutschrift (381) wird nicht abgeglichen", () => {
    const result = matchInvoiceToOrders(input({ invoice: invoice({ documentType: 381 }) }));
    expect(result).toEqual({ purchaseOrderId: null, assignment: null, status: null, matches: [], findings: [] });
  });
});

describe("Lieferant", () => {
  test("Bestellung eines anderen Lieferanten → error, mismatch", () => {
    const result = matchInvoiceToOrders(
      input({ candidates: [{ ...PO, supplierKey: "DE111111111", supplierVatId: "DE111111111" }] }),
    );
    expect(result.status).toBe("mismatch");
    expect(codes(result)).toContain("error:po_supplier_mismatch");
  });
});

describe("Review Spec 21, H4: Lieferant ueber gemeinsame Merkmale", () => {
  const nameOnly: PoCandidate = { ...PO, supplierKey: "BÜRO MÜLLER GMBH", supplierVatId: null };

  test("Bestellung nur mit Namen, Rechnung mit USt-IdNr., gleicher Name → kein Befund", () => {
    const result = matchInvoiceToOrders(input({ candidates: [nameOnly] }));
    expect(result.status).toBe("matched");
    expect(result.findings).toEqual([]);
  });

  test("Name nur in Schreibweise anders (Satzzeichen, Gross/Klein) → gleich", () => {
    const result = matchInvoiceToOrders(
      input({ candidates: [{ ...nameOnly, supplierName: "büro  müller, GmbH", supplierKey: "BÜRO MÜLLER, GMBH" }] }),
    );
    expect(result.findings).toEqual([]);
  });

  test("kein gemeinsames Steuermerkmal, Name abweichend → warning, kein error", () => {
    const result = matchInvoiceToOrders(
      input({ candidates: [{ ...nameOnly, supplierName: "Müller Bürobedarf KG", supplierKey: "MÜLLER BÜROBEDARF KG" }] }),
    );
    expect(codes(result)).toEqual(["warning:po_supplier_unverified"]);
    expect(result.status).toBe("matched");
  });

  test("USt-IdNr. auf beiden Seiten gleich, Name abweichend → kein Befund", () => {
    const result = matchInvoiceToOrders(input({ candidates: [{ ...PO, supplierName: "Mueller Buero GmbH" }] }));
    expect(result.findings).toEqual([]);
  });

  test("USt-IdNr. in anderer Schreibweise ist dieselbe", () => {
    const result = matchInvoiceToOrders(input({ candidates: [{ ...PO, supplierVatId: "de 987 654 321" }] }));
    expect(result.findings).toEqual([]);
  });

  test("Steuernummer auf beiden Seiten gleich (Bestellung ohne USt-IdNr.) → kein Befund", () => {
    const withTax = invoice({
      supplier: { ...invoice().supplier, vatId: null, taxNumber: "013/815/08151" },
    });
    const order: PoCandidate = { ...PO, supplierVatId: null, supplierKey: "01381508151" };
    expect(matchInvoiceToOrders(input({ invoice: withTax, candidates: [order] })).findings).toEqual([]);
  });

  test("Steuernummer auf beiden Seiten verschieden → error", () => {
    const withTax = invoice({
      supplier: { ...invoice().supplier, vatId: null, taxNumber: "013/815/08151" },
    });
    const order: PoCandidate = { ...PO, supplierVatId: null, supplierKey: "99999999999" };
    expect(codes(matchInvoiceToOrders(input({ invoice: withTax, candidates: [order] })))).toContain(
      "error:po_supplier_mismatch",
    );
  });

  test("Rechnung mit USt-IdNr., Bestellung mit Steuernummer, Name gleich → kein Befund", () => {
    const order: PoCandidate = { ...PO, supplierVatId: null, supplierKey: "01381508151" };
    expect(matchInvoiceToOrders(input({ candidates: [order] })).findings).toEqual([]);
  });

  test("Summenvorschlag findet die Bestellung, die nur den Namen fuehrt", () => {
    const result = matchInvoiceToOrders(input({ invoice: invoice({ purchaseOrderReference: null }), candidates: [nameOnly] }));
    expect(result.purchaseOrderId).toBe("po-1");
    expect(codes(result)).toEqual(["warning:po_assigned_by_amount"]);
  });

  test("Summenvorschlag nicht bei nur vermutetem Lieferanten", () => {
    const other: PoCandidate = { ...nameOnly, supplierName: "Andere GmbH", supplierKey: "ANDERE GMBH" };
    const result = matchInvoiceToOrders(input({ invoice: invoice({ purchaseOrderReference: null }), candidates: [other] }));
    expect(result).toMatchObject({ purchaseOrderId: null, status: "no_po" });
  });
});

describe("Positionen", () => {
  test("Bestellpositions-Referenz (BT-132) vor Artikelnummer", () => {
    const lines = [line(1, { orderLineReference: "2", articleNumber: "ART-100", quantity: "100", unitPrice: "0.20", lineNet: "20.00" })];
    const result = matchInvoiceToOrders(input({ invoice: invoice({ lines }), invoiceLineIds: ["il-1"] }));
    expect(result.matches).toEqual([{ invoiceLineId: "il-1", purchaseOrderLineId: "pl-2", matchedBy: "order_line_reference" }]);
  });

  test("ohne Anker: normalisierte Beschreibung", () => {
    expect(normalizeDescription("  Wartung,  SERVERSCHRANK! ")).toBe("wartung serverschrank");
    const lines = [line(1, { description: "wartung serverschrank", quantity: "3", unitPrice: "100.00" })];
    const result = matchInvoiceToOrders(input({ invoice: invoice({ lines }), invoiceLineIds: ["il-1"] }));
    expect(result.matches[0]).toMatchObject({ purchaseOrderLineId: "pl-1", matchedBy: "description" });
  });

  test("ungeklaerte Position wird gemeldet, nicht geraten → partial", () => {
    const lines = [...invoice().lines, line(3, { description: "Anfahrt", quantity: "1", unitPrice: "50.00" })];
    const result = matchInvoiceToOrders(input({ invoice: invoice({ lines }), invoiceLineIds: ["il-1", "il-2", "il-3"] }));
    expect(result.status).toBe("partial");
    expect(result.findings).toEqual([
      { type: "po_mismatch", severity: "warning", code: "po_line_unmatched", fieldPath: "lines.2", relatedPurchaseOrderId: null },
    ]);
  });

  test("zwei Bestellpositionen mit gleicher Beschreibung → nicht geraten", () => {
    const po = { ...PO, lines: [...PO.lines, { ...PO.lines[0], id: "pl-3", lineNumber: 3, articleNumber: null }] };
    const lines = [line(1, { description: "Wartung Serverschrank", quantity: "1", unitPrice: "100.00" })];
    const result = matchInvoiceToOrders(input({ invoice: invoice({ lines }), invoiceLineIds: ["il-1"], candidates: [po] }));
    expect(codes(result)).toEqual(["warning:po_line_unmatched"]);
  });
});

describe("Preis — Toleranz 0,5 % bzw. 1,00 €, die grosszuegigere", () => {
  test("Toleranz: bei 100,00 gilt 1,00 € (0,5 % waeren 0,50 €)", () => {
    expect(priceAllowance(toDecimal("100.00"), DEFAULT_TOLERANCES).toFixed(2)).toBe("1.00");
  });

  test("Toleranz: bei 1000,00 gilt 0,5 % = 5,00 €", () => {
    expect(priceAllowance(toDecimal("1000.00"), DEFAULT_TOLERANCES).toFixed(2)).toBe("5.00");
  });

  test.each([
    ["101.00", false], // genau auf der Kante (+1,00 €)
    ["101.01", true],  // einen Cent darueber
    ["99.00", false],  // nach unten ebenso
    ["105.00", true],  // +5 % → Warnung
  ])("Einzelpreis %s statt 100,00 → Abweichung %s", (price, deviates) => {
    const lines = [line(1, { articleNumber: "ART-100", quantity: "1", unitPrice: price })];
    const result = matchInvoiceToOrders(input({ invoice: invoice({ lines }), invoiceLineIds: ["il-1"] }));
    expect(codes(result).includes("warning:po_price_deviation")).toBe(deviates);
    expect(result.status).toBe(deviates ? "mismatch" : "matched");
  });

  test("Preisbasis (BT-149): 20,00 je 100 Stueck = 0,20 je Stueck, passt", () => {
    expect(codes(matchInvoiceToOrders(input()))).not.toContain("warning:po_price_deviation");
  });
});

describe("Menge — Ueberfakturierung ueber Teilrechnungen", () => {
  const single = (quantity: string) =>
    invoice({ lines: [line(1, { articleNumber: "ART-100", quantity, unitPrice: "100.00" })] });

  test("erste Teilrechnung 2 von 3 → in Ordnung", () => {
    const result = matchInvoiceToOrders(input({ invoice: single("2"), invoiceLineIds: ["il-1"] }));
    expect(result.status).toBe("matched");
  });

  test("zweite Teilrechnung 1 bei bereits freigegebenen 2 → genau auf der Kante, in Ordnung", () => {
    const result = matchInvoiceToOrders(input({ invoice: single("1"), invoiceLineIds: ["il-1"], approvedElsewhere: { "pl-1": "2" } }));
    expect(result.status).toBe("matched");
  });

  test("zweite Teilrechnung 2 bei bereits freigegebenen 2 → error (zusammen 4 von 3)", () => {
    const result = matchInvoiceToOrders(input({ invoice: single("2"), invoiceLineIds: ["il-1"], approvedElsewhere: { "pl-1": "2" } }));
    expect(result.status).toBe("mismatch");
    expect(codes(result)).toEqual(["error:po_over_invoiced"]);
    expect(result.findings[0].fieldPath).toBe("lines.0.quantity");
  });

  test("zwei Rechnungspositionen auf dieselbe Bestellposition zaehlen zusammen", () => {
    const lines = [
      line(1, { articleNumber: "ART-100", quantity: "2", unitPrice: "100.00" }),
      line(2, { articleNumber: "ART-100", quantity: "2", unitPrice: "100.00" }),
    ];
    const result = matchInvoiceToOrders(input({ invoice: invoice({ lines }), invoiceLineIds: ["il-1", "il-2"] }));
    expect(codes(result)).toEqual(["error:po_over_invoiced", "error:po_over_invoiced"]);
  });

  test("Mengentoleranz 10 %: 3,3 von 3 ist auf der Kante, 3,31 darueber", () => {
    const tolerances = { ...DEFAULT_TOLERANCES, quantityRelative: "10" };
    expect(matchInvoiceToOrders(input({ invoice: single("3.3"), invoiceLineIds: ["il-1"], tolerances })).status).toBe("matched");
    expect(matchInvoiceToOrders(input({ invoice: single("3.31"), invoiceLineIds: ["il-1"], tolerances })).status).toBe("mismatch");
  });
});
