import { Decimal } from "decimal.js";

import { readNumber } from "@/lib/import/confidence";
import type { ConfidenceReason, ExtractionResult, FieldConfidenceMap } from "@/lib/import/extraction";

/**
 * Bruttopositionen auf der Ausgangsseite (guidelines 034, Punkt 10).
 *
 * Gegenstueck zu `src/lib/incoming/gross-lines.ts` (Punkt 7). Die Ausgangsseite
 * kennt keinen Positionsbetrag — Netto, Steuer und Summen rechnet spaeter die
 * Steuer-Engine aus Menge × Einzelpreis. Umgerechnet wird deshalb nur der
 * Einzelpreis: brutto ÷ (1 + Satz) auf vier Stellen, kaufmaennisch.
 *
 * **Erkannt wird nur der eindeutige Fall:** Jede Position hat Menge,
 * Einzelpreis und Satz; die Summe der auf zwei Stellen gerundeten Produkte ist
 * exakt der ausgewiesene Bruttobetrag und nicht der Nettobetrag; und nach der
 * Umrechnung fehlt zum Nettobetrag hoechstens ein Cent je Position. Diese
 * Differenz traegt die betragsmaessig groesste Position, deren neuer
 * Einzelpreis sie exakt abbildet — gibt es keine, wird nicht umgerechnet.
 * Gerechnet wird mit Decimal, nie im Modell (CLAUDE.md, Kernprinzip 2).
 *
 * Die Summen sind im Review der Ausgangsseite kein Feld (`NOT_IN_FORM`). Der
 * Hinweis steht deshalb an jedem umgerechneten Einzelpreis — mit dem
 * Sammelhaken bleibt das ein Klick. Die Summen-Gegenprobe, die vorher auf den
 * Bruttowerten anschlug, faellt weg; der Kandidat aus Pass 2 wird auf
 * demselben Weg umgerechnet.
 */

const PRICE_SCALE = 4;
const AMOUNT_SCALE = 2;
const ONE_CENT = new Decimal("0.01");

export function convertGrossOutgoing(
  result: ExtractionResult,
  confidence: FieldConfidenceMap,
): { result: ExtractionResult; confidence: FieldConfidenceMap } | null {
  const totals = result.documentTotals;
  const net = readNumber(totals?.net ?? null);
  const gross = readNumber(totals?.gross ?? null);
  if (net === null || gross === null || net.equals(gross) || result.lines.length === 0) return null;

  const parsed = result.lines.map((line) => ({
    quantity: readNumber(line.quantity),
    price: readNumber(line.unitPrice),
    rate: readNumber(line.taxRate),
  }));
  if (parsed.some((p) => p.quantity === null || p.price === null || p.rate === null || p.rate.isNegative())) {
    return null;
  }

  const lines = parsed as Array<{ quantity: Decimal; price: Decimal; rate: Decimal }>;
  const grossSum = sum(lines.map((l) => round(l.quantity.times(l.price), AMOUNT_SCALE)));
  if (!grossSum.equals(gross) || grossSum.equals(net)) return null;

  const factors = lines.map((l) => l.rate.dividedBy(100).plus(1));
  const unitNets = lines.map((l, i) => round(l.price.dividedBy(factors[i]), PRICE_SCALE));
  const lineNets = lines.map((l, i) => round(l.quantity.times(unitNets[i]), AMOUNT_SCALE));

  const difference = net.minus(sum(lineNets));
  if (difference.abs().greaterThan(ONE_CENT.times(lines.length))) return null;

  let adjusted: number | null = null;
  if (!difference.isZero()) {
    const bySize = lines.map((_, i) => i).sort((a, b) => lineNets[b].abs().comparedTo(lineNets[a].abs()));
    for (const index of bySize) {
      const quantity = lines[index].quantity;
      if (quantity.isZero()) continue;
      const target = lineNets[index].plus(difference);
      const unit = round(target.dividedBy(quantity), PRICE_SCALE);
      if (round(quantity.times(unit), AMOUNT_SCALE).equals(target)) {
        unitNets[index] = unit;
        adjusted = index;
        break;
      }
    }
    if (adjusted === null) return null;
  }

  const map: FieldConfidenceMap = structuredClone(confidence);
  const mark = (path: string, reason: ConfidenceReason) => {
    const entry = map[path];
    if (!entry) map[path] = { level: "unsure", reasons: [reason] };
    else if (!entry.reasons.includes(reason)) entry.reasons.push(reason);
  };
  const unmark = (path: string, reason: ConfidenceReason) => {
    const entry = map[path];
    if (!entry) return;
    entry.reasons = entry.reasons.filter((existing) => existing !== reason);
    if (entry.reasons.length === 0) delete map[path];
  };

  lines.forEach((_, index) => {
    unmark(`lines.${index}.quantity`, "totals_mismatch");
    unmark(`lines.${index}.unitPrice`, "totals_mismatch");
    mark(`lines.${index}.unitPrice`, "gross_lines_converted");

    const entry = map[`lines.${index}.unitPrice`];
    if (entry && typeof entry.alternative === "string") {
      const candidate = readNumber(entry.alternative);
      entry.alternative =
        candidate === null ? null : german(round(candidate.dividedBy(factors[index]), PRICE_SCALE));
    }
  });
  if (adjusted !== null) mark(`lines.${adjusted}.unitPrice`, "gross_rounding_adjusted");

  return {
    result: {
      ...result,
      lines: result.lines.map((line, index) => ({ ...line, unitPrice: german(unitNets[index]) })),
    },
    confidence: map,
  };
}

function round(value: Decimal, places: number): Decimal {
  return value.toDecimalPlaces(places, Decimal.ROUND_HALF_UP);
}

function sum(values: readonly Decimal[]): Decimal {
  return values.reduce((acc, value) => acc.plus(value), new Decimal(0));
}

/** So, wie das Review Zahlen zeigt und `readNumber` sie wieder liest. */
function german(value: Decimal): string {
  return value.toString().replace(".", ",");
}
