import { describe, expect, test } from "vitest";

import { checkCalculation } from "@/lib/incoming/checks/calc";
import { checkDuplicates, shiftIsoDate } from "@/lib/incoming/checks/duplicates";
import {
  isSmallAmountInvoice,
  normalizeCompanyName,
  SMALL_AMOUNT_LIMIT,
} from "@/lib/incoming/checks/mandatory";
import { runIncomingChecks } from "@/lib/incoming/checks/run";
import { checkSupplierIdentity, checkSupplierMaster, supplierCoreName } from "@/lib/incoming/checks/supplier";
import type { CheckContext, CheckFinding, DuplicateCandidate } from "@/lib/incoming/checks/types";
import type { IncomingInvoice, IncomingLine } from "@/lib/incoming/schema";
import { incomingInvoiceSchema } from "@/lib/incoming/schema";

/**
 * Spec 20 — die Pruefstufe der Eingangsseite.
 *
 * Alle Betraege in diesen Tests sind **von Hand gerechnet** und stehen als
 * Literale da (Spec 20, Validation: „Betraege gegen eine unabhaengig
 * gerechnete Referenz"). Kein Test leitet seinen Erwartungswert aus dem
 * Code ab, den er prueft.
 */

const OWN = "Muster Handel GmbH";

function line(overrides: Partial<IncomingLine> & Pick<IncomingLine, "position">): IncomingLine {
  return {
    articleNumber: null,
    orderLineReference: null,
    description: "Leistung",
    quantity: "1",
    unitCode: "C62",
    unitPrice: "0.00",
    priceBaseQuantity: null,
    allowanceTotal: null,
    chargeTotal: null,
    taxRate: "19",
    taxCategory: "S",
    lineNet: null,
    ...overrides,
  };
}

/** Ein vollstaendiger, korrekt gerechneter Regelbeleg ueber 279,65 €. */
function validInvoice(): IncomingInvoice {
  return {
    source: "xrechnung_cii",
    documentType: 380,
    currency: "EUR",
    externalNumber: "RE-2026-0815",
    issueDate: "2026-09-01",
    serviceDate: "2026-08-31",
    servicePeriod: null,
    buyerReference: null,
    purchaseOrderReference: null,
    supplier: {
      name: "Zulieferer GmbH",
      addressLine1: "Industriestraße 5",
      addressLine2: null,
      postalCode: "60311",
      city: "Frankfurt",
      countryCode: "DE",
      vatId: "DE123456789",
      taxNumber: null,
      iban: null,
    },
    buyer: {
      name: OWN,
      addressLine1: "Hauptstraße 1",
      addressLine2: null,
      postalCode: "10115",
      city: "Berlin",
      countryCode: "DE",
      vatId: null,
    },
    lines: [
      // 2 x 95,00 = 190,00
      line({ position: 1, quantity: "2", unitPrice: "95.00", lineNet: "190.00" }),
      // 1 x 45,00 = 45,00
      line({ position: 2, quantity: "1", unitPrice: "45.00", lineNet: "45.00" }),
    ],
    // 235,00 x 19 % = 44,65
    taxBreakdown: [
      { category: "S", rate: "19", basisAmount: "235.00", taxAmount: "44.65", exemptionReason: null },
    ],
    documentAllowanceCharges: [],
    documentTotals: {
      lineTotal: "235.00",
      allowanceTotal: null,
      chargeTotal: null,
      taxBasisTotal: "235.00",
      taxTotal: "44.65",
      grandTotal: "279.65",
      prepaidAmount: null,
      roundingAmount: null,
      duePayable: "279.65",
    },
  };
}

function context(overrides: Partial<CheckContext> = {}): CheckContext {
  return { ownCompanyName: OWN, candidates: [], supplierMasterIban: null, confirmedIbans: [], otherSuppliers: [], ...overrides };
}

function codes(findings: readonly CheckFinding[]): string[] {
  return findings.map((finding) => finding.code);
}

describe("Fixture", () => {
  test("der Regelbeleg ist ein gueltiges IncomingInvoice", () => {
    const result = incomingInvoiceSchema.safeParse(validInvoice());
    expect(result.error?.issues).toBeUndefined();
  });
});

describe("runIncomingChecks — der Regelfall", () => {
  test("ein korrekter, vollstaendiger Beleg hat keinen einzigen Befund", () => {
    const result = runIncomingChecks(validInvoice(), context());
    expect(result.findings).toEqual([]);
    expect(result.duplicateOfId).toBeNull();
    expect(result.smallAmount).toBe(false);
    expect(result.supplierKey).toBe("DE123456789");
    expect(result.externalNumberNormalized).toBe("RE20260815");
  });

  test("deterministisch: zwei Laeufe, gleiche Befunde in gleicher Reihenfolge", () => {
    const invoice = validInvoice();
    invoice.documentTotals.grandTotal = "300.00";
    invoice.serviceDate = null;
    invoice.buyer.name = "Andere Firma AG";

    const candidates: DuplicateCandidate[] = [
      candidate({ id: "b", externalNumberNormalized: "X1", grandTotal: "300.00" }),
      candidate({ id: "a", externalNumberNormalized: "X2", grandTotal: "300.00" }),
    ];

    const first = runIncomingChecks(invoice, context({ candidates }));
    const second = runIncomingChecks(invoice, context({ candidates: [...candidates].reverse() }));
    expect(second).toEqual(first);
    // Nach Schwere sortiert: Fehler zuerst.
    expect(first.findings[0].severity).toBe("error");
  });

  test("jeder Code passt auf den DB-CHECK und traegt keinen Dokumentinhalt", () => {
    const invoice = validInvoice();
    invoice.externalNumber = null;
    invoice.serviceDate = null;
    invoice.supplier.vatId = null;
    invoice.buyer = { ...invoice.buyer, name: "Fremd GmbH", addressLine1: null, postalCode: null, city: null };
    invoice.lines[0] = { ...invoice.lines[0], quantity: null, taxRate: null, lineNet: "1.00" };
    invoice.documentTotals.grandTotal = "1.00";

    const { findings } = runIncomingChecks(invoice, context());
    expect(findings.length).toBeGreaterThan(5);

    for (const finding of findings) {
      expect(finding.code).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
      // Rechtsgrundlage ist Pflicht fuer Pflichtangaben und Rechenbefunde.
      if (finding.type !== "duplicate") expect(finding.legalBasis).toBeTruthy();
      // Kein Betrag, kein Name aus dem Beleg im Befund.
      const serialized = JSON.stringify(finding);
      expect(serialized).not.toContain("279");
      expect(serialized).not.toContain("Fremd");
      expect(serialized).not.toContain("Zulieferer");
    }
  });
});

describe("checkCalculation — Rechenkette nach EN 16931", () => {
  /**
   * Gemischte Saetze, Basismenge, Positions- und Belegnachlass, Vorauszahlung.
   * Handrechnung:
   *   A  3 x 19,99                    = 59,97   (19 %)
   *   B  2 x 12,50                    = 25,00   ( 7 %)
   *   C  250 x 12,00 / 100            = 30,00   (19 %)
   *   D  2 x 50,00 - 10,00 Nachlass   = 90,00   (19 %)
   *   BT-106                          = 204,97
   *   BT-107 5,00 (19 %), BT-108 2,00 (7 %)
   *   BT-109 204,97 - 5,00 + 2,00     = 201,97
   *   19 %: 59,97 + 30,00 + 90,00 - 5,00 = 174,97 -> x 0,19 = 33,2443 -> 33,24
   *    7 %: 25,00 + 2,00 = 27,00              -> x 0,07 = 1,89
   *   BT-110 33,24 + 1,89             = 35,13
   *   BT-112 201,97 + 35,13           = 237,10
   *   BT-115 237,10 - 100,00          = 137,10
   */
  function mixed(): IncomingInvoice {
    return {
      ...validInvoice(),
      lines: [
        line({ position: 1, quantity: "3", unitPrice: "19.99", lineNet: "59.97" }),
        line({ position: 2, quantity: "2", unitPrice: "12.50", taxRate: "7", lineNet: "25.00" }),
        line({
          position: 3,
          quantity: "250",
          unitPrice: "12.00",
          priceBaseQuantity: "100",
          lineNet: "30.00",
        }),
        line({
          position: 4,
          quantity: "2",
          unitPrice: "50.00",
          allowanceTotal: "10.00",
          lineNet: "90.00",
        }),
      ],
      documentAllowanceCharges: [
        { kind: "allowance", amount: "5.00", category: "S", rate: "19" },
        { kind: "charge", amount: "2.00", category: "S", rate: "7" },
      ],
      taxBreakdown: [
        { category: "S", rate: "19.00", basisAmount: "174.97", taxAmount: "33.24", exemptionReason: null },
        { category: "S", rate: "7.00", basisAmount: "27.00", taxAmount: "1.89", exemptionReason: null },
      ],
      documentTotals: {
        lineTotal: "204.97",
        allowanceTotal: "5.00",
        chargeTotal: "2.00",
        taxBasisTotal: "201.97",
        taxTotal: "35.13",
        grandTotal: "237.10",
        prepaidAmount: "100.00",
        roundingAmount: null,
        duePayable: "137.10",
      },
    };
  }

  test("gemischte Saetze mit Basismenge und Nachlaessen gehen glatt auf", () => {
    const result = checkCalculation(mixed());
    expect(result.findings).toEqual([]);
    expect(result.grossForThreshold).toBe("237.10");
  });

  /**
   * Ein falscher Wert verletzt die Gleichung, die ihn ergibt, **und** die, die
   * mit ihm weiterrechnet — genau wie im KoSIT-Schematron. Erwartet ist deshalb
   * jeweils die vollstaendige, von Hand bestimmte Menge.
   */
  test.each([
    // 3 x 19,99 = 59,97, ausgewiesen 59,98. BT-106 und die 19-%-Basis werden
    // aus den gelieferten Positionsbetraegen gebildet: je ein Cent zu viel.
    ["BT-131", (i: IncomingInvoice) => (i.lines[0].lineNet = "59.98"), ["calc_line_net", "calc_line_total", "calc_tax_group_basis"]],
    ["BT-106", (i: IncomingInvoice) => (i.documentTotals.lineTotal = "204.99"), ["calc_line_total", "calc_tax_basis_total"]],
    ["BT-107", (i: IncomingInvoice) => (i.documentTotals.allowanceTotal = "6.00"), ["calc_allowance_total", "calc_tax_basis_total"]],
    ["BT-108", (i: IncomingInvoice) => (i.documentTotals.chargeTotal = "2.50"), ["calc_charge_total", "calc_tax_basis_total"]],
    ["BT-109", (i: IncomingInvoice) => (i.documentTotals.taxBasisTotal = "202.97"), ["calc_tax_basis_total", "calc_grand_total"]],
    // 25,00 x 7 % = 1,75 statt der ausgewiesenen 1,89: 0,14 daneben, innerhalb
    // der BR-CO-17-Toleranz -> Warnung.
    ["BT-116", (i: IncomingInvoice) => (i.taxBreakdown[1].basisAmount = "25.00"), ["calc_tax_group_basis", "calc_tax_amount_rounding"]],
    ["BT-117", (i: IncomingInvoice) => (i.taxBreakdown[0].taxAmount = "35.00"), ["calc_tax_amount", "calc_tax_total"]],
    ["BT-110", (i: IncomingInvoice) => (i.documentTotals.taxTotal = "35.20"), ["calc_tax_total", "calc_grand_total"]],
    ["BT-112", (i: IncomingInvoice) => (i.documentTotals.grandTotal = "237.20"), ["calc_grand_total", "calc_due_payable"]],
    ["BT-115", (i: IncomingInvoice) => (i.documentTotals.duePayable = "237.10"), ["calc_due_payable"]],
  ])("ein falsches %s meldet die Gleichungen, in denen es steht", (_label, mutate, expected) => {
    const invoice = mixed();
    mutate(invoice);

    const { findings } = checkCalculation(invoice);
    expect(codes(findings).sort()).toEqual([...expected].sort());
    for (const finding of findings) {
      expect(finding.severity).toBe(finding.code === "calc_tax_amount_rounding" ? "warning" : "error");
    }
  });

  test("schon ein Cent Abweichung ist ein Befund (BR-CO-15 ist eine Gleichung)", () => {
    const invoice = mixed();
    invoice.documentTotals.grandTotal = "237.11";
    invoice.documentTotals.duePayable = "137.11";
    expect(codes(checkCalculation(invoice).findings)).toEqual(["calc_grand_total"]);
  });

  test("Schreibweise zaehlt nicht: 237.1 ist 237,10", () => {
    const invoice = mixed();
    invoice.documentTotals.grandTotal = "237.1";
    expect(checkCalculation(invoice).findings).toEqual([]);
  });

  test("Rundung x,xx5 kaufmaennisch: 3 x 0,335 = 1,005 -> 1,01", () => {
    const ok = validInvoice();
    ok.lines = [line({ position: 1, quantity: "3", unitPrice: "0.335", lineNet: "1.01" })];
    ok.taxBreakdown = [];
    ok.documentTotals = { ...ok.documentTotals, lineTotal: "1.01", taxBasisTotal: null, taxTotal: null, grandTotal: null, duePayable: null };
    expect(checkCalculation(ok).findings).toEqual([]);

    const truncated = structuredClone(ok);
    truncated.lines[0].lineNet = "1.00";
    truncated.documentTotals.lineTotal = "1.00";
    expect(codes(checkCalculation(truncated).findings)).toEqual(["calc_line_net"]);
  });

  test("BR-CO-17: 10,50 x 19 % = 1,995 -> 2,00; ±1,00 ist Warnung, mehr ist Fehler", () => {
    const base = validInvoice();
    base.lines = [line({ position: 1, quantity: "1", unitPrice: "10.50", lineNet: "10.50" })];
    base.taxBreakdown = [
      { category: "S", rate: "19", basisAmount: "10.50", taxAmount: "2.00", exemptionReason: null },
    ];
    base.documentTotals = {
      ...base.documentTotals,
      lineTotal: "10.50",
      taxBasisTotal: "10.50",
      taxTotal: null,
      grandTotal: null,
      duePayable: null,
    };
    expect(checkCalculation(base).findings).toEqual([]);

    const withinTolerance = structuredClone(base);
    withinTolerance.taxBreakdown[0].taxAmount = "1.99";
    const [warning] = checkCalculation(withinTolerance).findings;
    expect(warning).toMatchObject({ code: "calc_tax_amount_rounding", severity: "warning" });

    const beyond = structuredClone(base);
    beyond.taxBreakdown[0].taxAmount = "3.01";
    const [error] = checkCalculation(beyond).findings;
    expect(error).toMatchObject({
      code: "calc_tax_amount",
      severity: "error",
      fieldPath: "taxBreakdown.0.taxAmount",
    });
  });

  test("Gutschrift (381) mit negativer Mengenposition rechnet mit Vorzeichen", () => {
    // -2 x 95,00 = -190,00; -190,00 x 19 % = -36,10; Brutto -226,10
    const credit = validInvoice();
    credit.documentType = 381;
    credit.lines = [line({ position: 1, quantity: "-2", unitPrice: "95.00", lineNet: "-190.00" })];
    credit.taxBreakdown = [
      { category: "S", rate: "19", basisAmount: "-190.00", taxAmount: "-36.10", exemptionReason: null },
    ];
    credit.documentTotals = {
      ...credit.documentTotals,
      lineTotal: "-190.00",
      taxBasisTotal: "-190.00",
      taxTotal: "-36.10",
      grandTotal: "-226.10",
      duePayable: "-226.10",
    };
    expect(checkCalculation(credit).findings).toEqual([]);
  });

  test("Position mit einem Satz ohne Steuergruppe wird gemeldet", () => {
    const invoice = validInvoice();
    invoice.lines[1] = { ...invoice.lines[1], taxRate: "7" };
    expect(codes(checkCalculation(invoice).findings)).toContain("calc_tax_group_missing");
  });

  test("fehlende Zwischenwerte schalten die Pruefung darueber nicht ab", () => {
    // Ohne BT-109 und BT-110 rechnet die Kette mit eigenen Werten weiter und
    // sieht den falschen Bruttobetrag trotzdem.
    const invoice = validInvoice();
    invoice.documentTotals.taxBasisTotal = null;
    invoice.documentTotals.taxTotal = null;
    invoice.documentTotals.grandTotal = "280.00";
    invoice.documentTotals.duePayable = "280.00";
    expect(codes(checkCalculation(invoice).findings)).toEqual(["calc_grand_total"]);
  });

  test("Position ohne Menge oder Preis: kein Rechenbefund, gelieferter Betrag traegt weiter", () => {
    const invoice = validInvoice();
    invoice.lines[0] = { ...invoice.lines[0], quantity: null, unitPrice: null };
    expect(checkCalculation(invoice).findings).toEqual([]);
  });
});

describe("Kleinbetragsrechnung (§ 33 UStDV)", () => {
  /** Ein Beleg ohne alles, was § 33 erlaesst: Empfaenger, Steuer-ID, Nummer, Leistungsdatum. */
  function sparse(gross: string): IncomingInvoice {
    const invoice = validInvoice();
    invoice.externalNumber = null;
    invoice.serviceDate = null;
    invoice.supplier.vatId = null;
    invoice.buyer = {
      name: null,
      addressLine1: null,
      addressLine2: null,
      postalCode: null,
      city: null,
      countryCode: null,
      vatId: null,
    };
    invoice.lines = [line({ position: 1, quantity: "1", unitPrice: gross, taxRate: "0", taxCategory: "Z", lineNet: gross })];
    invoice.taxBreakdown = [
      { category: "Z", rate: "0", basisAmount: gross, taxAmount: "0.00", exemptionReason: null },
    ];
    invoice.documentTotals = {
      ...invoice.documentTotals,
      lineTotal: gross,
      taxBasisTotal: gross,
      taxTotal: "0.00",
      grandTotal: gross,
      duePayable: gross,
    };
    return invoice;
  }

  test("Grenze steht als Konstante bei 250,00", () => {
    expect(SMALL_AMOUNT_LIMIT).toBe("250.00");
  });

  test("250,00 € ist Kleinbetrag: Empfaenger, Steuer-ID, Nummer, Leistungsdatum entfallen", () => {
    const result = runIncomingChecks(sparse("250.00"), context());
    expect(result.smallAmount).toBe(true);
    // Uebrig bleibt nur, dass die Duplikatpruefung ohne Nummer nicht geht.
    expect(codes(result.findings)).toEqual(["duplicate_check_not_possible"]);
    expect(result.findings[0].severity).toBe("info");
  });

  test("250,01 € ist keiner: die volle Liste nach § 14 Abs. 4 UStG", () => {
    const result = runIncomingChecks(sparse("250.01"), context());
    expect(result.smallAmount).toBe(false);
    expect(codes(result.findings)).toEqual(
      expect.arrayContaining([
        "missing_buyer_name",
        "missing_buyer_address_line1",
        "missing_seller_tax_id",
        "missing_invoice_number",
        "missing_service_date",
        "duplicate_check_not_possible",
      ]),
    );
    const number = result.findings.find((f) => f.code === "missing_invoice_number");
    expect(number).toMatchObject({
      type: "missing_field",
      severity: "warning",
      fieldPath: "externalNumber",
      legalBasis: "§ 14 Abs. 4 Nr. 4 UStG",
    });
  });

  test("im Kleinbetrag nennt ein Befund § 33 UStDV als Grundlage", () => {
    const invoice = sparse("100.00");
    invoice.issueDate = null;
    const finding = runIncomingChecks(invoice, context()).findings.find(
      (f) => f.code === "missing_issue_date",
    );
    expect(finding?.legalBasis).toBe("§ 33 Satz 1 Nr. 2 UStDV");
  });

  test("Reverse Charge (§ 13b) und ig. Lieferung (§ 6a) sind nie Kleinbetrag", () => {
    const ae = sparse("100.00");
    ae.lines[0].taxCategory = "AE";
    expect(isSmallAmountInvoice(ae, "100.00")).toBe(false);

    const k = sparse("100.00");
    k.taxBreakdown[0].category = "K";
    expect(isSmallAmountInvoice(k, "100.00")).toBe(false);
  });

  test("ohne Bruttobetrag gilt die volle Pflicht", () => {
    expect(isSmallAmountInvoice(validInvoice(), null)).toBe(false);
  });
});

describe("Pflichtangaben — Ergaenzungen zu checkMandatoryFields", () => {
  test("Leistungszeitraum genuegt fuer Nr. 6", () => {
    const invoice = validInvoice();
    invoice.serviceDate = null;
    invoice.servicePeriod = { start: "2026-08-01", end: "2026-08-31" };
    expect(runIncomingChecks(invoice, context()).findings).toEqual([]);
  });

  test("Position ohne Menge und ohne Steuersatz", () => {
    const invoice = validInvoice();
    invoice.lines[1] = { ...invoice.lines[1], quantity: null, taxRate: null };
    const found = runIncomingChecks(invoice, context()).findings;
    expect(found).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "missing_line_quantity", fieldPath: "lines.1.quantity" }),
        expect.objectContaining({
          code: "missing_line_tax_rate",
          fieldPath: "lines.1.taxRate",
          legalBasis: "§ 14 Abs. 4 Nr. 8 UStG",
        }),
      ]),
    );
  });

  function reverseCharge(note: string | null): IncomingInvoice {
    const invoice = validInvoice();
    invoice.lines = invoice.lines.map((l) => ({ ...l, taxRate: "0", taxCategory: "AE" as const }));
    invoice.taxBreakdown = [
      { category: "AE", rate: "0", basisAmount: "235.00", taxAmount: "0.00", exemptionReason: note },
    ];
    invoice.documentTotals = {
      ...invoice.documentTotals,
      taxTotal: "0.00",
      grandTotal: "235.00",
      duePayable: "235.00",
    };
    return invoice;
  }

  test("Reverse Charge ohne Hinweis: genau ein Befund nach § 14a Abs. 5 UStG", () => {
    const found = runIncomingChecks(reverseCharge(null), context()).findings;
    expect(codes(found)).toEqual(["missing_reverse_charge_note"]);
    expect(found[0]).toMatchObject({
      legalBasis: "§ 14a Abs. 5 UStG",
      fieldPath: "taxBreakdown.0.exemptionReason",
    });
  });

  test("Reverse Charge mit Hinweis: kein Befund", () => {
    const found = runIncomingChecks(
      reverseCharge("Steuerschuldnerschaft des Leistungsempfängers"),
      context(),
    ).findings;
    expect(found).toEqual([]);
  });
});

describe("Empfaenger ist der eigene Betrieb", () => {
  test.each([
    ["Muster Handel GmbH", "muster  handel gmbh"],
    ["Muster Handel GmbH", "Muster Handel"],
    ["Muster Handel GmbH & Co. KG", "Muster Handel"],
    ["Muster Handel UG (haftungsbeschränkt)", "MUSTER HANDEL"],
    ["Bäckerei Krume e.K.", "Bäckerei Krume"],
  ])("%s == %s", (a, b) => {
    expect(normalizeCompanyName(a)).toBe(normalizeCompanyName(b));
  });

  test("ein anderer Name ist eine Warnung, kein Fehler", () => {
    const invoice = validInvoice();
    invoice.buyer.name = "Muster Handel Nord GmbH";
    const found = runIncomingChecks(invoice, context()).findings;
    expect(found).toEqual([
      expect.objectContaining({
        type: "missing_field",
        severity: "warning",
        code: "buyer_not_own_company",
        fieldPath: "buyer.name",
      }),
    ]);
  });

  test("keine eigene Firmierung in den Stammdaten: kein Vergleich", () => {
    const invoice = validInvoice();
    invoice.buyer.name = "Ganz Andere AG";
    expect(runIncomingChecks(invoice, context({ ownCompanyName: null })).findings).toEqual([]);
  });
});

function candidate(overrides: Partial<DuplicateCandidate> & Pick<DuplicateCandidate, "id">): DuplicateCandidate {
  return {
    status: "checked",
    supplierKey: "DE123456789",
    externalNumberNormalized: "RE20260815",
    issueDate: "2026-09-01",
    grandTotal: "279.65",
    duplicateOfId: null,
    ...overrides,
  };
}

describe("Duplikate", () => {
  const subject = {
    supplierKey: "DE123456789",
    externalNumberNormalized: "RE20260815",
    issueDate: "2026-09-01",
    grandTotal: "279.65",
  };

  test("Ebene 2: gleiche Nummer beim Erstbeleg -> error mit Verweis", () => {
    const result = checkDuplicates(subject, [candidate({ id: "first" })]);
    expect(result.duplicateOfId).toBe("first");
    expect(result.findings).toEqual([
      expect.objectContaining({
        type: "duplicate",
        severity: "error",
        code: "duplicate_external_number",
        relatedInvoiceId: "first",
      }),
    ]);
  });

  test("anders geschriebene Nummer desselben Lieferanten ist derselbe Beleg", () => {
    const invoice = validInvoice();
    invoice.externalNumber = "re 2026/0815";
    const result = runIncomingChecks(invoice, context({ candidates: [candidate({ id: "first" })] }));
    expect(result.duplicateOfId).toBe("first");
  });

  test.each([
    ["abgelehnt", { status: "rejected" as const }],
    ["selbst Duplikat", { duplicateOfId: "other" }],
    ["noch nicht geprueft", { status: "extracted" as const }],
    ["anderer Lieferant", { supplierKey: "DE999999999" }],
  ])("kein Erstbeleg, wenn der Kandidat %s ist", (_label, overrides) => {
    const result = checkDuplicates(subject, [candidate({ id: "x", ...overrides })]);
    expect(result.duplicateOfId).toBeNull();
    expect(result.findings.filter((f) => f.severity === "error")).toEqual([]);
  });

  test("Ebene 3: gleiche Summe, andere Nummer, 30 Tage -> Verdacht", () => {
    const result = checkDuplicates(subject, [
      candidate({ id: "s", externalNumberNormalized: "RE20260900", issueDate: "2026-10-01" }),
    ]);
    expect(result.duplicateOfId).toBeNull();
    expect(result.findings).toEqual([
      expect.objectContaining({ severity: "warning", code: "duplicate_suspected", relatedInvoiceId: "s" }),
    ]);
  });

  test("Ebene 3: 31 Tage, andere Summe oder abgelehnt -> kein Verdacht", () => {
    const result = checkDuplicates(subject, [
      candidate({ id: "late", externalNumberNormalized: "X1", issueDate: "2026-10-02" }),
      candidate({ id: "sum", externalNumberNormalized: "X2", grandTotal: "279.66" }),
      candidate({ id: "rej", externalNumberNormalized: "X3", status: "rejected" }),
    ]);
    expect(result.findings).toEqual([]);
  });

  test("Betragsvergleich ist dezimal, nicht textuell", () => {
    const result = checkDuplicates(subject, [
      candidate({ id: "s", externalNumberNormalized: "X1", grandTotal: "279.650" }),
    ]);
    expect(codes(result.findings)).toEqual(["duplicate_suspected"]);
  });

  test("ohne Nummer: als nicht durchfuehrbar gemeldet, nicht still uebersprungen", () => {
    const result = checkDuplicates({ ...subject, externalNumberNormalized: null }, [
      candidate({ id: "first" }),
    ]);
    expect(result.findings).toEqual([
      expect.objectContaining({ severity: "info", code: "duplicate_check_not_possible" }),
    ]);
    expect(result.duplicateOfId).toBeNull();
  });
});

describe("Review Spec 20, G2: Verdacht ueber Lieferantengrenzen (Ebene 3b)", () => {
  const subject = {
    supplierKey: "DE123456789",
    externalNumberNormalized: "RE20260815",
    issueDate: "2026-09-01",
    grandTotal: "279.65",
  };

  test("gleiche Nummer und Summe unter anderem Schluessel -> warning, kein error", () => {
    // Einmal ueber die USt-IdNr., einmal ueber die Steuernummer erkannt.
    const result = checkDuplicates(subject, [candidate({ id: "pdf", supplierKey: "01381508151" })]);
    expect(result.duplicateOfId).toBeNull();
    expect(result.findings).toEqual([
      expect.objectContaining({
        type: "duplicate",
        severity: "warning",
        code: "duplicate_suspected_cross_supplier",
        relatedInvoiceId: "pdf",
      }),
    ]);
  });

  test("auch ausserhalb des 30-Tage-Fensters (Nummer und Betrag tragen den Verdacht)", () => {
    const result = checkDuplicates(subject, [
      candidate({ id: "alt", supplierKey: "01381508151", issueDate: "2026-01-01" }),
    ]);
    expect(codes(result.findings)).toEqual(["duplicate_suspected_cross_supplier"]);
  });

  test.each([
    ["andere Summe", { grandTotal: "279.66" }],
    ["andere Nummer", { externalNumberNormalized: "RE20260816" }],
    ["abgelehnt", { status: "rejected" as const }],
    ["Summe fehlt", { grandTotal: null }],
  ])("kein Verdacht ueber Lieferantengrenzen bei %s", (_label, overrides) => {
    const result = checkDuplicates(subject, [candidate({ id: "x", supplierKey: "01381508151", ...overrides })]);
    expect(codes(result.findings)).not.toContain("duplicate_suspected_cross_supplier");
  });

  test("derselbe Schluessel bleibt Ebene 2, nicht 3b", () => {
    const result = checkDuplicates(subject, [candidate({ id: "first" })]);
    expect(codes(result.findings)).toEqual(["duplicate_external_number"]);
  });
});

describe("Review Spec 20, G3: Zeitfenster der Kandidaten", () => {
  test("± 30 Tage ueber Monats-, Jahres- und Schaltjahresgrenzen", () => {
    expect(shiftIsoDate("2026-09-15", -30)).toBe("2026-08-16");
    expect(shiftIsoDate("2026-09-15", 30)).toBe("2026-10-15");
    expect(shiftIsoDate("2026-01-10", -30)).toBe("2025-12-11");
    expect(shiftIsoDate("2028-02-15", 30)).toBe("2028-03-16"); // 2028 ist Schaltjahr
  });
});

describe("Review Spec 17, S1: Bankverbindung gegen den Stammsatz", () => {
  const withIban = (iban: string | null): IncomingInvoice => {
    const invoice = validInvoice();
    return { ...invoice, supplier: { ...invoice.supplier, iban } };
  };

  test("gleiche IBAN, nur anders geschrieben: kein Befund", () => {
    expect(checkSupplierMaster(withIban("DE89 3704 0044 0532 0130 00"), "de89370400440532013000")).toEqual([]);
  });

  test("neue IBAN: quittierbare Warnung am Feld, ohne Inhalt", () => {
    expect(checkSupplierMaster(withIban("DE02120300000000202051"), "DE89370400440532013000")).toEqual([
      {
        type: "supplier_mismatch",
        severity: "warning",
        code: "supplier_iban_changed",
        fieldPath: "supplier.iban",
        legalBasis: null,
        relatedInvoiceId: null,
      },
    ]);
  });

  test("eine Seite ohne IBAN: nichts zu vergleichen", () => {
    expect(checkSupplierMaster(withIban(null), "DE89370400440532013000")).toEqual([]);
    expect(checkSupplierMaster(withIban("DE02120300000000202051"), null)).toEqual([]);
    expect(checkSupplierMaster(withIban("  "), "DE89370400440532013000")).toEqual([]);
  });

  test("die Pruefstufe meldet den Wechsel, sonst nichts", () => {
    const invoice = withIban("DE02120300000000202051");
    expect(codes(runIncomingChecks(invoice, context({ supplierMasterIban: "DE89370400440532013000" })).findings)).toEqual([
      "supplier_iban_changed",
    ]);
    // Seit M4 (07.11.2026): gleiche IBAN wie der Stammsatz ist erst still,
    // wenn sie schon einmal freigegeben wurde.
    expect(
      runIncomingChecks(
        invoice,
        context({ supplierMasterIban: "DE02 1203 0000 0000 2020 51", confirmedIbans: ["DE02120300000000202051"] }),
      ).findings,
    ).toEqual([]);
  });
});

describe("Security-Review M4: Zahlungsumleitung ueber einen neuen Lieferanten", () => {
  const IBAN = "DE02120300000000202051";
  const KEY = "DE123456789"; // supplierKey der Testrechnung (USt-IdNr.)

  const invoiceWith = (supplier: Partial<IncomingInvoice["supplier"]>): IncomingInvoice => {
    const invoice = validInvoice();
    return { ...invoice, supplier: { ...invoice.supplier, ...supplier } };
  };

  const identity = (overrides: Partial<Parameters<typeof checkSupplierIdentity>[1]> = {}) => ({
    supplierKey: KEY,
    masterIban: IBAN,
    confirmedIbans: [] as string[],
    otherSuppliers: [],
    ...overrides,
  });

  describe("Bankverbindung unbestaetigt", () => {
    test("erster Beleg: Stammsatz traegt die Beleg-IBAN, trotzdem Warnung", () => {
      expect(checkSupplierIdentity(invoiceWith({ iban: IBAN }), identity())).toEqual([
        {
          type: "supplier_mismatch",
          severity: "warning",
          code: "supplier_bank_unconfirmed",
          fieldPath: "supplier.iban",
          legalBasis: null,
          relatedInvoiceId: null,
        },
      ]);
    });

    test("nach einer Freigabe mit derselben IBAN still — Schreibweise egal", () => {
      expect(
        checkSupplierIdentity(invoiceWith({ iban: IBAN }), identity({ confirmedIbans: ["de02 1203 0000 0000 2020 51"] })),
      ).toEqual([]);
    });

    test("freigegeben war eine andere IBAN: weiter unbestaetigt", () => {
      expect(
        codes(checkSupplierIdentity(invoiceWith({ iban: IBAN }), identity({ confirmedIbans: ["DE89370400440532013000"] }))),
      ).toEqual(["supplier_bank_unconfirmed"]);
    });

    test("ohne IBAN auf dem Beleg nichts zu bestaetigen", () => {
      expect(checkSupplierIdentity(invoiceWith({ iban: null }), identity())).toEqual([]);
      expect(checkSupplierIdentity(invoiceWith({ iban: "  " }), identity())).toEqual([]);
    });

    test("weicht die IBAN vom Stammsatz ab, meldet das nur supplier_iban_changed", () => {
      const invoice = invoiceWith({ iban: IBAN });
      const findings = runIncomingChecks(invoice, context({ supplierMasterIban: "DE89370400440532013000" })).findings;
      expect(codes(findings)).toEqual(["supplier_iban_changed"]);
    });
  });

  describe("gleiche IBAN bei einem anderen Lieferanten", () => {
    test("Verdacht, wenn ein anderer Schluessel dieselbe IBAN traegt", () => {
      const findings = checkSupplierIdentity(
        invoiceWith({ iban: IBAN }),
        identity({
          confirmedIbans: [IBAN],
          otherSuppliers: [{ supplierKey: "DE999999999", name: "Ganz Andere AG", iban: "DE02 1203 0000 0000 2020 51" }],
        }),
      );
      expect(codes(findings)).toEqual(["supplier_iban_other_supplier"]);
      expect(findings[0]?.relatedInvoiceId).toBeNull();
    });

    test("andere IBAN beim anderen Lieferanten: kein Verdacht", () => {
      expect(
        checkSupplierIdentity(
          invoiceWith({ iban: IBAN }),
          identity({
            confirmedIbans: [IBAN],
            otherSuppliers: [{ supplierKey: "DE999999999", name: "Ganz Andere AG", iban: "DE89370400440532013000" }],
          }),
        ),
      ).toEqual([]);
    });

    test("der eigene Stammsatz zaehlt nie als anderer Lieferant", () => {
      expect(
        checkSupplierIdentity(
          invoiceWith({ iban: IBAN }),
          identity({ confirmedIbans: [IBAN], otherSuppliers: [{ supplierKey: KEY, name: "Zulieferer GmbH", iban: IBAN }] }),
        ),
      ).toEqual([]);
    });
  });

  describe("aehnliche Firmierung", () => {
    test("gleicher Kernname, anderer Schluessel: Verdacht am Namen", () => {
      const findings = checkSupplierIdentity(
        invoiceWith({ iban: null, name: "Zulieferer GmbH & Co. KG" }),
        identity({ otherSuppliers: [{ supplierKey: "DE999999999", name: "ZULIEFERER GMBH", iban: null }] }),
      );
      expect(findings).toEqual([
        {
          type: "supplier_mismatch",
          severity: "warning",
          code: "supplier_name_similar",
          fieldPath: "supplier.name",
          legalBasis: null,
          relatedInvoiceId: null,
        },
      ]);
    });

    test("anderer Kernname: kein Verdacht", () => {
      expect(
        checkSupplierIdentity(
          invoiceWith({ iban: null, name: "Zulieferer Nord GmbH" }),
          identity({ otherSuppliers: [{ supplierKey: "DE999999999", name: "Zulieferer GmbH", iban: null }] }),
        ),
      ).toEqual([]);
    });

    test("alle drei Warnungen zusammen — sortiert, ohne Inhalt", () => {
      const invoice = invoiceWith({ iban: IBAN, vatId: "DE123456780", name: "Zulieferer GmbH." });
      const findings = runIncomingChecks(
        invoice,
        context({
          supplierMasterIban: IBAN,
          otherSuppliers: [{ supplierKey: "DE123456789", name: "Zulieferer GmbH", iban: IBAN }],
        }),
      ).findings;
      expect(codes(findings)).toEqual([
        "supplier_bank_unconfirmed",
        "supplier_iban_other_supplier",
        "supplier_name_similar",
      ]);
      expect(JSON.stringify(findings)).not.toMatch(/Zulieferer|DE02/);
    });
  });

  describe("supplierCoreName", () => {
    test.each([
      ["Zulieferer GmbH", "ZULIEFERER"],
      ["Zulieferer GmbH & Co. KG", "ZULIEFERER"],
      ["zulieferer  gmbh", "ZULIEFERER"],
      ["Müller & Söhne e.K.", "MÜLLER SÖHNE"],
      ["Müller und Söhne", "MÜLLER SÖHNE"],
      ["Bau UG (haftungsbeschränkt)", "BAU"],
      ["Acme B.V.", "ACME"],
      ["Rossi S.p.A.", "ROSSI"],
      ["AG Nord Logistik GmbH", "AG NORD LOGISTIK"],
    ])("%s → %s", (name, core) => {
      expect(supplierCoreName(name)).toBe(core);
    });

    test("nur eine Rechtsform bleibt als Name stehen statt leer", () => {
      expect(supplierCoreName("GmbH")).toBe("GMBH");
      expect(supplierCoreName("")).toBe("");
      expect(supplierCoreName(null)).toBe("");
    });
  });
});
