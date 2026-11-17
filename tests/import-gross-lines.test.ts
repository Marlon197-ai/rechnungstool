import { describe, expect, it } from "vitest";

import { readNumber } from "@/lib/import/confidence";
import { emptyExtraction, type ExtractionResult, type FieldConfidenceMap } from "@/lib/import/extraction";
import { convertGrossOutgoing } from "@/lib/import/gross-lines";

/**
 * Bruttopositionen auf der Ausgangsseite (guidelines 034, Punkt 10).
 *
 * Wie auf der Eingangsseite (Punkt 7): Ergeben Menge × Einzelpreis aller
 * Positionen exakt den ausgewiesenen Bruttobetrag und nicht den Nettobetrag,
 * rechnet der Code mit Decimal auf netto um. Anders als dort gibt es keinen
 * Positionsbetrag und keine sichtbaren Summen im Review — der Hinweis steht
 * deshalb an jedem umgerechneten Einzelpreis.
 */

function extraction(lines: ExtractionResult["lines"], totals: ExtractionResult["documentTotals"]): ExtractionResult {
  return { ...emptyExtraction(), lines, documentTotals: totals };
}

const line = (description: string, quantity: string, unitPrice: string, taxRate: string | null = "19") => ({
  description,
  quantity,
  unitPrice,
  taxRate,
  unitCode: null,
});

const sumNet = (result: ExtractionResult) =>
  result.lines
    .reduce(
      (acc, l) =>
        acc.plus(readNumber(l.quantity)!.times(readNumber(l.unitPrice)!).toDecimalPlaces(2, 4)),
      readNumber("0")!,
    )
    .toFixed(2);

describe("convertGrossOutgoing", () => {
  it("rechnet Bruttoeinzelpreise auf netto um und markiert jeden", () => {
    const before: FieldConfidenceMap = {
      "lines.0.quantity": { level: "unsure", reasons: ["totals_mismatch"] },
      "lines.0.unitPrice": { level: "unsure", reasons: ["totals_mismatch"] },
      "lines.1.unitPrice": { level: "unsure", reasons: ["totals_mismatch", "pass_mismatch"], alternative: "5,95 €" },
    };
    const converted = convertGrossOutgoing(
      extraction(
        [line("Kaffee", "2", "11,90 €"), line("Tasse", "1", "5,95 €"), line("Rabatt", "1", "-2,38 €")],
        { net: "23,00 €", tax: "4,37 €", gross: "27,37 €" },
      ),
      before,
    );

    expect(converted).not.toBeNull();
    if (!converted) return;
    expect(converted.result.lines.map((l) => l.unitPrice)).toEqual(["10", "5", "-2"]);
    expect(sumNet(converted.result)).toBe("23.00");

    expect(converted.confidence["lines.0.quantity"]).toBeUndefined();
    expect(converted.confidence["lines.0.unitPrice"]?.reasons).toEqual(["gross_lines_converted"]);
    expect(converted.confidence["lines.2.unitPrice"]?.reasons).toEqual(["gross_lines_converted"]);
    // Der Kandidat aus Pass 2 kommt ebenfalls netto an.
    expect(converted.confidence["lines.1.unitPrice"]?.reasons).toEqual(["pass_mismatch", "gross_lines_converted"]);
    expect(converted.confidence["lines.1.unitPrice"]?.alternative).toBe("5");
  });

  it("legt eine Rundungsdifferenz auf die groesste Position, deren Preis exakt aufgeht", () => {
    const converted = convertGrossOutgoing(
      extraction([line("A", "1", "9,99"), line("B", "1", "9,99"), line("C", "2", "9,99")], {
        net: "33,58",
        tax: "6,38",
        gross: "39,96",
      }),
      {},
    );

    expect(converted).not.toBeNull();
    if (!converted) return;
    expect(sumNet(converted.result)).toBe("33.58");
    expect(converted.confidence["lines.2.unitPrice"]?.reasons).toEqual([
      "gross_lines_converted",
      "gross_rounding_adjusted",
    ]);
    expect(converted.confidence["lines.0.unitPrice"]?.reasons).toEqual(["gross_lines_converted"]);
  });

  it("laesst eine Nettorechnung unveraendert", () => {
    expect(
      convertGrossOutgoing(
        extraction([line("Wartung", "3", "100,00")], { net: "300,00", tax: "57,00", gross: "357,00" }),
        {},
      ),
    ).toBeNull();
  });

  it("rechnet ohne ausgewiesene Summen nicht um", () => {
    expect(convertGrossOutgoing(extraction([line("X", "1", "119,00")], null), {})).toBeNull();
  });

  it("rechnet nicht um, wenn ein Satz fehlt", () => {
    expect(
      convertGrossOutgoing(
        extraction([line("X", "1", "119,00", null)], { net: "100,00", tax: "19,00", gross: "119,00" }),
        {},
      ),
    ).toBeNull();
  });

  it("rechnet nicht um, wenn nach der Umrechnung mehr als Rundung fehlt", () => {
    expect(
      convertGrossOutgoing(
        extraction([line("X", "1", "119,00")], { net: "90,00", tax: "29,00", gross: "119,00" }),
        {},
      ),
    ).toBeNull();
  });
});
