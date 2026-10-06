import { decimal, normalizeRate, roundAmount, toDecimal, type Decimal } from "@/lib/invoice/money";
import { taxKeyFor } from "@/lib/incoming/datev/tax-keys";
import type {
  Booking,
  BookingInput,
  BookingResult,
  ChartOfAccounts,
  TaxKeyTable,
} from "@/lib/incoming/datev/types";

/**
 * Buchungszeilen eines freigegebenen Eingangsbelegs (Spec 22). Rein und
 * deterministisch.
 *
 * ## Was gebucht wird
 *
 * **Eine Zeile je Steuergruppe** (BG-23): Bruttobetrag der Gruppe auf das
 * Aufwandskonto gegen das Kreditorenkonto, mit dem Steuerschluessel der
 * Gruppe. Die Betraege kommen aus den **nachgerechneten** Werten, nicht aus
 * den gelieferten Strings:
 *
 *   Steuer der Gruppe = BT-116 x BT-119 / 100, half-up auf 2 NK (BR-CO-17,
 *                       dieselbe Rundung wie `checks/calc.ts`)
 *   Brutto der Gruppe = BT-116 + nachgerechnete Steuer
 *
 * Die Gruppenbasis BT-116 hat die Pruefstufe (Spec 20, BR-S-08 u. a.) gegen
 * die Positionen nachgerechnet — ein freigegebener Beleg hat dort keinen
 * offenen Fehler. Sie wird hier trotzdem noch einmal gegen die Positionen
 * gehalten, wo alle Eingaben vorliegen: Der Export ist der Punkt, an dem ein
 * Fehler nach aussen geht.
 *
 * ## Vollstaendig oder gar nicht (guidelines 024)
 *
 * Die Summe aller Zeilen muss **exakt** dem ausgewiesenen Bruttobetrag
 * (BT-112) entsprechen. Weicht sie ab — typisch: eine Gruppensteuer, die der
 * Lieferant je Position gerundet hat und die die Pruefstufe innerhalb der
 * BR-CO-17-Toleranz als Warnung zuliess —, wird der Beleg ausgeschlossen und
 * mit Grund gelistet. Eine Buchung, die nicht zum Beleg passt, waere schlimmer
 * als keine: Der Steuerberater muesste sie finden.
 *
 * ## Soll/Haben
 *
 * Rechnung (380, 384) mit positivem Betrag belastet das Aufwandskonto.
 * Gutschrift (381) entlastet es — ebenso eine Rechnung mit negativem Betrag.
 * `amount` ist immer positiv; die Richtung steht in `side`.
 */

export type BookingContext = {
  chart: ChartOfAccounts;
  taxKeys: TaxKeyTable;
};

const ZERO = decimal(0);

function opt(value: string | null): Decimal | null {
  return value === null ? null : toDecimal(value);
}

function sumAll(values: readonly Decimal[]): Decimal {
  return values.reduce<Decimal>((acc, value) => acc.plus(value), ZERO);
}

/** Exakter Vergleich auf 2 NK (wie `checks/calc.ts`). */
function equalAmounts(a: Decimal, b: Decimal): boolean {
  return roundAmount(a) === roundAmount(b);
}

/**
 * Nettobasis je Steuersatz aus den Positionen und Belegnachlaessen — oder
 * `null`, wenn eine Eingabe fehlt (dann bleibt es bei der Pruefung aus Spec 20).
 */
function basisByRateFromLines(input: BookingInput): Map<string, Decimal> | null {
  if (input.lines.length === 0) return null;

  const result = new Map<string, Decimal>();
  const add = (rate: string, amount: Decimal) => {
    result.set(rate, (result.get(rate) ?? ZERO).plus(amount));
  };

  for (const line of input.lines) {
    if (line.taxRate === null) return null;

    const quantity = opt(line.quantity);
    const price = opt(line.unitPrice);
    const base = opt(line.priceBaseQuantity) ?? decimal(1);
    const net =
      quantity !== null && price !== null && !base.isZero()
        ? toDecimal(roundAmount(quantity.times(price).dividedBy(base)))
            .minus(opt(line.allowanceTotal) ?? 0)
            .plus(opt(line.chargeTotal) ?? 0)
        : opt(line.lineNet);
    if (net === null) return null;

    add(normalizeRate(line.taxRate), net);
  }

  for (const ac of input.allowanceCharges) {
    if (ac.rate === null) return null;
    const amount = toDecimal(ac.amount);
    add(normalizeRate(ac.rate), ac.kind === "charge" ? amount : amount.negated());
  }

  return result;
}

export function buildBookings(input: BookingInput, context: BookingContext): BookingResult {
  if (input.issueDate === null) return { ok: false, reason: "issue_date_missing" };
  if (input.creditorAccount === null || input.expenseAccount === null) {
    return { ok: false, reason: "accounts_missing" };
  }
  if (!input.hasSource) return { ok: false, reason: "source_missing" };

  const groups = input.taxBreakdown;
  if (groups.length === 0 || groups.some((g) => g.rate === null || g.basisAmount === null)) {
    return { ok: false, reason: "tax_breakdown_incomplete" };
  }
  if (input.grandTotal === null) return { ok: false, reason: "grand_total_missing" };

  // Gegenprobe der Gruppenbasis gegen die Positionen, je Satz.
  const fromLines = basisByRateFromLines(input);
  if (fromLines !== null) {
    const fromGroups = new Map<string, Decimal>();
    for (const group of groups) {
      const rate = normalizeRate(group.rate as string);
      fromGroups.set(rate, (fromGroups.get(rate) ?? ZERO).plus(toDecimal(group.basisAmount as string)));
    }
    const rates = new Set([...fromLines.keys(), ...fromGroups.keys()]);
    for (const rate of rates) {
      if (!equalAmounts(fromLines.get(rate) ?? ZERO, fromGroups.get(rate) ?? ZERO)) {
        return { ok: false, reason: "amount_mismatch" };
      }
    }
  }

  // Gutschrift: alles mit umgekehrtem Vorzeichen.
  const sign = input.documentType === 381 ? -1 : 1;

  const computed = groups.map((group) => {
    const basis = toDecimal(group.basisAmount as string);
    const rate = toDecimal(group.rate as string);
    const tax = toDecimal(roundAmount(basis.times(rate).dividedBy(100)));
    return { group, basis, tax, gross: basis.plus(tax) };
  });

  const grossSum = sumAll(computed.map((c) => c.gross));
  if (!equalAmounts(grossSum, toDecimal(input.grandTotal))) {
    return { ok: false, reason: "amount_mismatch" };
  }

  const bookings: Booking[] = [];
  for (const { group, basis, tax, gross } of computed) {
    const signed = gross.times(sign);
    // Eine Gruppe ohne Betrag ist keine Buchung.
    if (signed.isZero()) continue;

    const taxKey = taxKeyFor(context.taxKeys, context.chart, group.category, group.rate as string);
    if (taxKey === null) return { ok: false, reason: "tax_key_unknown" };

    // Basis und Steuer haben das Vorzeichen des Bruttos; als Betrag positiv.
    bookings.push({
      invoiceId: input.invoiceId,
      documentId: input.documentId,
      amount: roundAmount(signed.abs()),
      side: signed.isPositive() ? "expense_debit" : "expense_credit",
      basis: roundAmount(basis.abs()),
      tax: roundAmount(tax.abs()),
      taxCategory: group.category,
      taxRate: normalizeRate(group.rate as string),
      taxKey,
      expenseAccount: input.expenseAccount,
      creditorAccount: input.creditorAccount,
      documentDate: input.issueDate,
      documentNumber: input.externalNumber,
      text: input.supplierName,
    });
  }

  if (bookings.length === 0) return { ok: false, reason: "zero_amount" };

  return { ok: true, bookings, grossTotal: roundAmount(toDecimal(input.grandTotal)) };
}

/**
 * Vorzeichenbehafteter Saldo der Buchungen eines Belegs aus Sicht des
 * Aufwandskontos (Soll positiv). Fuer die Gegenprobe im Test und in der
 * Vorschau: Er ist der Bruttobetrag, bei der Gutschrift negativ.
 */
export function signedTotal(bookings: readonly Booking[]): string {
  return roundAmount(
    sumAll(bookings.map((b) => (b.side === "expense_debit" ? toDecimal(b.amount) : toDecimal(b.amount).negated()))),
  );
}
