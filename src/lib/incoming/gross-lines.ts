import type { IncomingInvoice, IncomingLine } from "@/lib/incoming/schema";
import { decimal, roundAmount, toDecimal, type Decimal } from "@/lib/invoice/money";

/**
 * Bruttopositionen auf netto umrechnen (guidelines 034, Punkt 7).
 *
 * Shop-Rechnungen fuehren ihre Positionen oft brutto: Die Positionsbetraege
 * ergeben den Rechnungsbetrag, der Kopf weist Netto und Steuer getrennt aus.
 * Das Modell liest die Zahlen richtig — aber `unitPrice`/`lineNet` sind
 * Nettofelder (EN 16931 BT-146/BT-131). Die Umrechnung ist Rechnen, also
 * Code mit Decimal, nie das Modell (CLAUDE.md, Kernprinzip 2).
 *
 * **Erkannt wird nur der eindeutige Fall:** Die Positionen ergeben exakt den
 * ausgewiesenen Bruttobetrag und nicht den Nettobetrag, jede Position hat
 * Betrag und Steuersatz, und nach der Umrechnung bleibt je Steuersatz hoechstens
 * eine Rundungsdifferenz zur ausgewiesenen Bemessungsgrundlage. Alles andere
 * bleibt unveraendert — die Summen-Gegenprobe markiert es, und der Mensch
 * entscheidet im Review.
 *
 * Gerundet wird wie in der Pruefkette (Spec 20): Einzelpreis auf vier Stellen,
 * Positions-Netto = Menge × Einzelpreis auf zwei Stellen, kaufmaennisch. Die
 * Differenz zur ausgewiesenen Bemessungsgrundlage einer Steuergruppe traegt
 * deren betragsmaessig groesste Position, deren Einzelpreis sich dazu exakt
 * nachfuehren laesst; nur sie wird markiert.
 */

const PRICE_SCALE = 4;
const AMOUNT_SCALE = 2;
const ONE_CENT = decimal("0.01");

export type GrossConversion = {
  lines: IncomingLine[];
  /** Positionen (Index), deren Netto die Rundungsdifferenz aufgenommen hat. */
  adjusted: number[];
};

export function convertGrossLines(invoice: IncomingInvoice): GrossConversion | null {
  const { lines, taxBreakdown, documentTotals } = invoice;
  if (lines.length === 0) return null;

  const lineTotal = dec(documentTotals.lineTotal);
  const grandTotal = dec(documentTotals.grandTotal);
  if (lineTotal === null || grandTotal === null || lineTotal.equals(grandTotal)) return null;

  const grosses = lines.map((line) => dec(line.lineNet));
  const rates = lines.map((line) => dec(line.taxRate));
  if (grosses.some((g) => g === null) || rates.some((r) => r === null)) return null;

  const grossSum = sum(grosses as Decimal[]);
  if (!grossSum.equals(grandTotal) || grossSum.equals(lineTotal)) return null;

  // Umrechnen, Position fuer Position.
  const converted: IncomingLine[] = lines.map((line, index) => {
    const factor = (rates[index] as Decimal).dividedBy(100).plus(1);
    const quantity = dec(line.quantity);
    const unitGross = dec(line.unitPrice);
    const unitNet = unitGross === null ? null : round(unitGross.dividedBy(factor), PRICE_SCALE);
    const lineNet =
      quantity !== null && unitNet !== null
        ? round(quantity.times(unitNet), AMOUNT_SCALE)
        : round((grosses[index] as Decimal).dividedBy(factor), AMOUNT_SCALE);

    return {
      ...line,
      unitPrice: unitNet === null ? null : text(unitNet),
      lineNet: text(lineNet),
    };
  });

  // Je Steuersatz gegen die ausgewiesene Bemessungsgrundlage abgleichen.
  const groups = new Map<string, number[]>();
  rates.forEach((rate, index) => {
    const key = (rate as Decimal).toFixed(AMOUNT_SCALE);
    groups.set(key, [...(groups.get(key) ?? []), index]);
  });

  const adjusted: number[] = [];

  for (const [rateKey, indexes] of groups) {
    const target = basisFor(rateKey, groups.size, taxBreakdown, lineTotal);
    if (target === null) return null;

    const nets = indexes.map((index) => toDecimal(converted[index].lineNet as string));
    const difference = target.minus(sum(nets));
    if (difference.isZero()) continue;

    // Mehr als ein Cent je Position ist keine Rundung mehr.
    if (difference.abs().greaterThan(ONE_CENT.times(indexes.length))) return null;

    // Die Differenz traegt die betragsmaessig groesste Position, bei der
    // Menge × nachgefuehrter Einzelpreis den neuen Betrag exakt ergibt — sonst
    // die groesste ueberhaupt (dann meldet Spec 20 die Abweichung, und die
    // Position ist ohnehin markiert).
    const bySize = [...indexes].sort((a, b) =>
      toDecimal(converted[b].lineNet as string).abs().comparedTo(toDecimal(converted[a].lineNet as string).abs()),
    );
    const withPrice = bySize.map((index) => {
      const lineNet = toDecimal(converted[index].lineNet as string).plus(difference);
      const quantity = dec(converted[index].quantity);
      const unitPrice =
        quantity === null || quantity.isZero() ? null : round(lineNet.dividedBy(quantity), PRICE_SCALE);
      const consistent = unitPrice !== null && round(quantity!.times(unitPrice), AMOUNT_SCALE).equals(lineNet);
      return { index, lineNet, unitPrice, consistent };
    });
    const chosen = withPrice.find((candidate) => candidate.consistent) ?? withPrice[0];

    converted[chosen.index] = {
      ...converted[chosen.index],
      lineNet: text(chosen.lineNet),
      ...(chosen.consistent && chosen.unitPrice !== null ? { unitPrice: text(chosen.unitPrice) } : {}),
    };
    adjusted.push(chosen.index);
  }

  return { lines: converted, adjusted };
}

/**
 * Die ausgewiesene Bemessungsgrundlage eines Steuersatzes: aus der
 * Steueraufschluesselung, sonst — bei nur einem Satz — der Nettobetrag.
 */
function basisFor(
  rateKey: string,
  groupCount: number,
  taxBreakdown: IncomingInvoice["taxBreakdown"],
  lineTotal: Decimal,
): Decimal | null {
  const matching = taxBreakdown.filter((group) => {
    const rate = dec(group.rate);
    return rate !== null && rate.toFixed(AMOUNT_SCALE) === rateKey;
  });
  if (matching.length === 1) return dec(matching[0].basisAmount);
  return groupCount === 1 ? lineTotal : null;
}

function dec(value: string | null | undefined): Decimal | null {
  if (value === null || value === undefined || value.trim() === "") return null;
  try {
    return toDecimal(value);
  } catch {
    return null;
  }
}

/** Kaufmaennisch (ROUND_HALF_UP) — wie `roundAmount`, aber mit waehlbarer Skala. */
function round(value: Decimal, places: number): Decimal {
  return places === AMOUNT_SCALE
    ? toDecimal(roundAmount(value))
    : value.toDecimalPlaces(places, 4 /* ROUND_HALF_UP */);
}

/** Wie der Adapter Betraege ablegt: ohne erzwungene Nachkommastellen. */
function text(value: Decimal): string {
  return value.toString();
}

function sum(values: readonly Decimal[]): Decimal {
  return values.reduce((acc, value) => acc.plus(value), decimal(0));
}
