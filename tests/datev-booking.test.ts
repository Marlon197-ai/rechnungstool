import { describe, expect, test } from "vitest";

import { buildBookings, signedTotal, type BookingContext } from "@/lib/incoming/datev/booking";
import { previewExport } from "@/lib/incoming/datev/preview";
import { TAX_KEY_TABLE, taxKeyFor } from "@/lib/incoming/datev/tax-keys";
import { accountNumberSchema, datevSettingsSchema, type BookingInput, type TaxKeyTable } from "@/lib/incoming/datev/types";

/**
 * Buchungszeilen des DATEV-Exports (Spec 22). Alle Betraege sind von Hand
 * gerechnet und stehen als Literale da.
 *
 * Die Steuerschluessel unten (`T19`, `T7`, …) sind **Testwerte**, keine
 * DATEV-Schluessel. Die ausgelieferte Tabelle (`tax-keys.ts`) prueft ein
 * eigener Test unten.
 */

const TEST_KEYS: TaxKeyTable = {
  version: "test-1",
  source: "Testfixture, keine DATEV-Werte",
  reconciled: true,
  entries: [
    { chart: "SKR03", category: "S", rate: "19", key: "T19" },
    { chart: "SKR03", category: "S", rate: "7", key: "T7" },
    { chart: "SKR03", category: "Z", rate: "0", key: "T0Z" },
    { chart: "SKR03", category: "E", rate: "0", key: "T0E" },
  ],
};

const CTX: BookingContext = { chart: "SKR03", taxKeys: TEST_KEYS };

function input(overrides: Partial<BookingInput> = {}): BookingInput {
  return {
    invoiceId: "11111111-1111-4111-8111-111111111111",
    documentId: "22222222-2222-4222-8222-222222222222",
    documentType: 380,
    issueDate: "2026-09-15",
    externalNumber: "R-2026-001",
    supplierName: "Büro Müller GmbH",
    grandTotal: "119.00",
    taxBreakdown: [{ category: "S", rate: "19.00", basisAmount: "100.00" }],
    lines: [],
    allowanceCharges: [],
    creditorAccount: "70001",
    expenseAccount: "4930",
    hasSource: true,
    ...overrides,
  };
}

function ok(result: ReturnType<typeof buildBookings>) {
  if (!result.ok) throw new Error(`erwartet ok, bekam ${result.reason}`);
  return result;
}

describe("buildBookings — Betraege", () => {
  test("ein Steuersatz: 100,00 netto, 19 % → 119,00 im Soll des Aufwandskontos", () => {
    const result = ok(buildBookings(input(), CTX));
    expect(result.bookings).toHaveLength(1);
    expect(result.bookings[0]).toMatchObject({
      amount: "119.00",
      basis: "100.00",
      tax: "19.00",
      side: "expense_debit",
      taxCategory: "S",
      taxRate: "19.00",
      taxKey: "T19",
      expenseAccount: "4930",
      creditorAccount: "70001",
      documentDate: "2026-09-15",
      documentNumber: "R-2026-001",
      text: "Büro Müller GmbH",
    });
    expect(result.grossTotal).toBe("119.00");
  });

  test("gemischte Steuersaetze: eine Zeile je Satz, Summe = Brutto", () => {
    // 100,00 x 19 % = 19,00 → 119,00; 50,00 x 7 % = 3,50 → 53,50; Σ 172,50
    const result = ok(
      buildBookings(
        input({
          grandTotal: "172.50",
          taxBreakdown: [
            { category: "S", rate: "19", basisAmount: "100.00" },
            { category: "S", rate: "7", basisAmount: "50.00" },
          ],
        }),
        CTX,
      ),
    );
    expect(result.bookings.map((b) => [b.taxRate, b.amount, b.tax])).toEqual([
      ["19.00", "119.00", "19.00"],
      ["7.00", "53.50", "3.50"],
    ]);
    expect(signedTotal(result.bookings)).toBe("172.50");
  });

  test("Rundung half-up auf der Gruppensteuer (x,xx5)", () => {
    // 0,50 x 7 % = 0,035 → 0,04 (half-up, nicht banker's 0,04/0,03); Brutto 0,54
    const half = ok(
      buildBookings(input({ grandTotal: "0.54", taxBreakdown: [{ category: "S", rate: "7", basisAmount: "0.50" }] }), CTX),
    );
    expect(half.bookings[0]).toMatchObject({ tax: "0.04", amount: "0.54" });

    // 10,05 x 19 % = 1,9095 → 1,91; Brutto 11,96
    const down = ok(
      buildBookings(input({ grandTotal: "11.96", taxBreakdown: [{ category: "S", rate: "19", basisAmount: "10.05" }] }), CTX),
    );
    expect(down.bookings[0]).toMatchObject({ tax: "1.91", amount: "11.96" });
  });

  test("Gutschrift (381) entlastet das Aufwandskonto", () => {
    const result = ok(buildBookings(input({ documentType: 381 }), CTX));
    expect(result.bookings[0]).toMatchObject({ amount: "119.00", side: "expense_credit" });
    expect(signedTotal(result.bookings)).toBe("-119.00");
    // Der Pruefwert fuer die RPC ist BT-112 wie ausgewiesen (positiv).
    expect(result.grossTotal).toBe("119.00");
  });

  test("Rechnung mit negativem Betrag entlastet ebenfalls", () => {
    const result = ok(
      buildBookings(
        input({ grandTotal: "-119.00", taxBreakdown: [{ category: "S", rate: "19", basisAmount: "-100.00" }] }),
        CTX,
      ),
    );
    expect(result.bookings[0]).toMatchObject({ amount: "119.00", side: "expense_credit", basis: "100.00", tax: "19.00" });
  });

  test("0-%-Gruppen (Z und E) mit eigenem Schluessel", () => {
    // 100,00 x 19 % → 119,00; Z 20,00; E 30,00; Σ 169,00
    const result = ok(
      buildBookings(
        input({
          grandTotal: "169.00",
          taxBreakdown: [
            { category: "S", rate: "19", basisAmount: "100.00" },
            { category: "Z", rate: "0", basisAmount: "20.00" },
            { category: "E", rate: "0", basisAmount: "30.00" },
          ],
        }),
        CTX,
      ),
    );
    expect(result.bookings.map((b) => [b.taxKey, b.amount])).toEqual([
      ["T19", "119.00"],
      ["T0Z", "20.00"],
      ["T0E", "30.00"],
    ]);
  });

  test("Gegenprobe gegen die Positionen inkl. Basismenge und Belegnachlass", () => {
    // Position: 10 x 12,00 / 1 = 120,00; Belegnachlass 20,00 (19 %) → Basis 100,00
    const result = ok(
      buildBookings(
        input({
          lines: [
            {
              taxRate: "19",
              lineNet: "120.00",
              quantity: "10",
              unitPrice: "12.00",
              priceBaseQuantity: "1",
              allowanceTotal: null,
              chargeTotal: null,
            },
          ],
          allowanceCharges: [{ kind: "allowance", amount: "20.00", rate: "19" }],
        }),
        CTX,
      ),
    );
    expect(result.bookings[0].amount).toBe("119.00");
  });
});

describe("buildBookings — Ausschluss statt Raten", () => {
  test("Gruppensteuer je Position gerundet: Summe ≠ Brutto → amount_mismatch", () => {
    // Nachgerechnet 119,00, ausgewiesen 119,01 (BR-CO-17-Toleranz, Warnung in Spec 20)
    expect(buildBookings(input({ grandTotal: "119.01" }), CTX)).toEqual({ ok: false, reason: "amount_mismatch" });
  });

  test("Positionen passen nicht zur Gruppenbasis → amount_mismatch", () => {
    const lines = [
      { taxRate: "19", lineNet: "90.00", quantity: null, unitPrice: null, priceBaseQuantity: null, allowanceTotal: null, chargeTotal: null },
    ];
    expect(buildBookings(input({ lines }), CTX)).toEqual({ ok: false, reason: "amount_mismatch" });
  });

  test.each([
    ["issue_date_missing", { issueDate: null }],
    ["accounts_missing", { creditorAccount: null }],
    ["accounts_missing", { expenseAccount: null }],
    ["source_missing", { hasSource: false }],
    ["tax_breakdown_incomplete", { taxBreakdown: [] }],
    ["tax_breakdown_incomplete", { taxBreakdown: [{ category: "S", rate: null, basisAmount: "100.00" }] }],
    ["tax_breakdown_incomplete", { taxBreakdown: [{ category: "S", rate: "19", basisAmount: null }] }],
    ["grand_total_missing", { grandTotal: null }],
  ] as const)("%s", (reason, overrides) => {
    expect(buildBookings(input(overrides as Partial<BookingInput>), CTX)).toEqual({ ok: false, reason });
  });

  test("Beleg ohne Betrag → zero_amount", () => {
    expect(
      buildBookings(input({ grandTotal: "0.00", taxBreakdown: [{ category: "Z", rate: "0", basisAmount: "0.00" }] }), CTX),
    ).toEqual({ ok: false, reason: "zero_amount" });
  });

  test("Kombination ohne Schluessel (Reverse Charge AE) → tax_key_unknown", () => {
    expect(
      buildBookings(input({ grandTotal: "100.00", taxBreakdown: [{ category: "AE", rate: "0", basisAmount: "100.00" }] }), CTX),
    ).toEqual({ ok: false, reason: "tax_key_unknown" });
  });

  test("anderer Kontenrahmen ohne Eintraege → tax_key_unknown", () => {
    expect(buildBookings(input(), { chart: "SKR04", taxKeys: TEST_KEYS })).toEqual({
      ok: false,
      reason: "tax_key_unknown",
    });
  });

  test("die ausgelieferte Tabelle: 401/402 aus DATEV Dok. 0907048, nicht abgestimmt", () => {
    expect(TAX_KEY_TABLE.version).toBe("0907048-2026");
    expect(TAX_KEY_TABLE.reconciled).toBe(false);
    for (const chart of ["SKR03", "SKR04"] as const) {
      expect(taxKeyFor(TAX_KEY_TABLE, chart, "S", "19.00")).toBe("401");
      expect(taxKeyFor(TAX_KEY_TABLE, chart, "S", "7")).toBe("402");
      expect(taxKeyFor(TAX_KEY_TABLE, chart, "AE", "0")).toBeNull();
      expect(taxKeyFor(TAX_KEY_TABLE, chart, "Z", "0")).toBeNull();
    }
  });

  test("taxKeyFor normalisiert den Satz (19.00 = 19)", () => {
    expect(taxKeyFor(TEST_KEYS, "SKR03", "S", "19.00")).toBe("T19");
    expect(taxKeyFor(TEST_KEYS, "SKR03", "S", "16")).toBeNull();
  });
});

describe("previewExport", () => {
  test("trennt exportierbar und ausgeschlossen, summiert je Satz mit Gutschrift als Minderung", () => {
    const a = input({ invoiceId: "a" });
    const credit = input({
      invoiceId: "c",
      documentType: 381,
      grandTotal: "53.50",
      taxBreakdown: [{ category: "S", rate: "7", basisAmount: "50.00" }],
    });
    const mixed = input({
      invoiceId: "m",
      grandTotal: "172.50",
      taxBreakdown: [
        { category: "S", rate: "19", basisAmount: "100.00" },
        { category: "S", rate: "7", basisAmount: "50.00" },
      ],
    });
    const noAccounts = input({ invoiceId: "x", creditorAccount: null });

    const preview = previewExport([a, credit, mixed, noAccounts], CTX);

    expect(preview.exportable.map((e) => e.input.invoiceId)).toEqual(["a", "c", "m"]);
    expect(preview.excluded).toEqual([{ input: noAccounts, reason: "accounts_missing" }]);
    // 19 %: 119,00 + 119,00 = 238,00 brutto, 200,00 netto, 38,00 Steuer
    // 7 %: 53,50 - 53,50 (Gutschrift) = 0,00
    expect(preview.totalsByRate).toEqual([
      { category: "S", rate: "19.00", basis: "200.00", tax: "38.00", gross: "238.00" },
      { category: "S", rate: "7.00", basis: "0.00", tax: "0.00", gross: "0.00" },
    ]);
    // Pruefwert = Σ BT-112 wie ausgewiesen: 119,00 + 53,50 + 172,50
    expect(preview.grossTotal).toBe("345.00");
    // Saldo der Buchungen: 119,00 - 53,50 + 172,50
    expect(preview.bookedTotal).toBe("238.00");
  });
});

describe("Einstellungen und Konten", () => {
  const valid = {
    consultantNumber: "1234567",
    clientNumber: "10001",
    fiscalYearStart: "2026-01-01",
    glAccountLength: "4",
    chartOfAccounts: "SKR03",
  };

  test("gueltige Einstellungen", () => {
    expect(datevSettingsSchema.parse(valid)).toEqual({
      consultantNumber: 1234567,
      clientNumber: 10001,
      fiscalYearStart: "2026-01-01",
      glAccountLength: 4,
      chartOfAccounts: "SKR03",
    });
  });

  test.each([
    ["Wirtschaftsjahr nicht am Monatsersten", { fiscalYearStart: "2026-01-02" }],
    ["Kontenrahmen unbekannt", { chartOfAccounts: "SKR99" }],
    ["Beraternummer keine Zahl", { consultantNumber: "12a" }],
    ["Beraternummer 0", { consultantNumber: "0" }],
    ["Sachkontenlaenge 3", { glAccountLength: "3" }],
    ["Sachkontenlaenge 10", { glAccountLength: "10" }],
  ])("abgewiesen: %s", (_label, overrides) => {
    expect(datevSettingsSchema.safeParse({ ...valid, ...overrides }).success).toBe(false);
  });

  test("Kontonummern: nur Ziffern, fuehrende Nullen bleiben", () => {
    expect(accountNumberSchema.parse("04930")).toBe("04930");
    expect(accountNumberSchema.safeParse("49 30").success).toBe(false);
    expect(accountNumberSchema.safeParse("=4930").success).toBe(false);
    expect(accountNumberSchema.safeParse("1234567890").success).toBe(false);
  });
});
