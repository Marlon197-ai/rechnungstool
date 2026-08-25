import { describe, expect, test } from "vitest";

import { calculateTotals, type TaxRelevantDraft } from "@/lib/invoice/tax/engine";

/**
 * Rauchtest der Steuer-Engine (Spec 15).
 *
 * Bewusst schmal: Die vollstaendige Abdeckung der Rechenregeln gehoert zu
 * Spec 05 und 13, und die Beleg-Wahrheit steht ohnehin im KoSIT-Lauf. Was
 * dieser Test sichert, ist die Zusage aus CLAUDE.md, Prinzip 2 — **kein LLM
 * rechnet, Betraege entstehen deterministisch mit Decimal**. Genau diese
 * Eigenschaft geht bei einer unbedachten Aenderung als Erstes verloren, und
 * zwar lautlos: `0.1 + 0.2` faellt in keinem Typcheck auf.
 */

function zeile(
  quantity: string,
  unitPrice: string,
  taxRate: string,
  taxCategory: "S" | "E" = "S",
) {
  return {
    description: "Leistung",
    quantity,
    unitPrice,
    taxRate,
    taxCategory,
    unitCode: "C62",
  };
}

function entwurf(lines: TaxRelevantDraft["lines"], klein = false): TaxRelevantDraft {
  return {
    lines,
    smallBusiness: {
      active: klein,
      note: klein ? "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet." : "",
    },
  };
}

describe("calculateTotals", () => {
  test("rechnet den Regelfall auf zwei Nachkommastellen", () => {
    const totals = calculateTotals(entwurf([zeile("1", "100", "19")]));

    expect(totals.lineNets).toEqual(["100.00"]);
    expect(totals.lineTotal).toBe("100.00");
    expect(totals.taxTotal).toBe("19.00");
    expect(totals.grandTotal).toBe("119.00");
    expect(totals.duePayable).toBe("119.00");
  });

  test("fasst gleiche Steuersaetze zu einer Gruppe zusammen, verschiedene nicht", () => {
    const totals = calculateTotals(
      entwurf([zeile("1", "100", "19"), zeile("2", "50", "19"), zeile("1", "100", "7")]),
    );

    expect(totals.groups).toHaveLength(2);

    const neunzehn = totals.groups.find((g) => g.taxRate === "19.00");
    expect(neunzehn?.taxableAmount).toBe("200.00");
    expect(neunzehn?.taxAmount).toBe("38.00");

    const sieben = totals.groups.find((g) => g.taxRate === "7.00");
    expect(sieben?.taxableAmount).toBe("100.00");
    expect(sieben?.taxAmount).toBe("7.00");

    expect(totals.taxTotal).toBe("45.00");
    expect(totals.grandTotal).toBe("345.00");
  });

  /**
   * Der eigentliche Grund fuer diesen Test. Mit `number` waere
   * `0.1 * 3 = 0.30000000000000004`; die Engine muss `0.30` liefern, und die
   * Steuer darf nicht aus gerundeten Zwischenwerten entstehen.
   */
  test("rechnet mit Decimal, nicht mit Gleitkomma", () => {
    const totals = calculateTotals(entwurf([zeile("3", "0.1", "19")]));

    expect(totals.lineNets).toEqual(["0.30"]);
    expect(totals.lineTotal).toBe("0.30");
    expect(totals.taxTotal).toBe("0.06");
    expect(totals.grandTotal).toBe("0.36");
  });

  test("Kleinunternehmer: eine befreite Gruppe, keine Steuer, brutto = netto", () => {
    const totals = calculateTotals(entwurf([zeile("2", "100", "0", "E")], true));

    expect(totals.taxTotal).toBe("0.00");
    expect(totals.grandTotal).toBe(totals.lineTotal);
    expect(totals.groups).toHaveLength(1);
    expect(totals.groups[0].taxCategory).toBe("E");
    expect(totals.groups[0].exemptionReason).toContain("§ 19 UStG");
  });

  test("Storno: negative Mengen ergeben durchgaengig negative Betraege", () => {
    const totals = calculateTotals(entwurf([zeile("-1", "100", "19")]));

    expect(totals.lineNets).toEqual(["-100.00"]);
    expect(totals.taxTotal).toBe("-19.00");
    expect(totals.grandTotal).toBe("-119.00");
  });

  test("ohne Positionen bleibt alles bei null", () => {
    const totals = calculateTotals(entwurf([]));

    expect(totals.lineTotal).toBe("0.00");
    expect(totals.taxTotal).toBe("0.00");
    expect(totals.grandTotal).toBe("0.00");
    expect(totals.groups).toEqual([]);
  });
});
