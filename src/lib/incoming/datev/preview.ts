import { decimal, roundAmount, toDecimal, type Decimal } from "@/lib/invoice/money";
import { buildBookings, signedTotal, type BookingContext } from "@/lib/incoming/datev/booking";
import type { Booking, BookingInput, ExclusionCode } from "@/lib/incoming/datev/types";

/**
 * Vorschau eines Exports (Spec 22): welche freigegebenen Belege exportierbar
 * sind, welche nicht und warum, und die Summen je Steuersatz. Rein — dieselbe
 * Funktion entscheidet in der Vorschau und im Lauf, damit beide nie
 * voneinander abweichen.
 */

export type ExportableInvoice = {
  input: BookingInput;
  bookings: Booking[];
  /** BT-112, 2 NK — genau der Wert, den die RPC gegen den Beleg vergleicht. */
  grossTotal: string;
};

export type ExcludedInvoice = { input: BookingInput; reason: ExclusionCode };

export type RateTotal = {
  category: string;
  rate: string;
  /** Saldo aus Sicht des Aufwandskontos: Gutschriften mindern. */
  basis: string;
  tax: string;
  gross: string;
};

export type ExportPreview = {
  exportable: ExportableInvoice[];
  excluded: ExcludedInvoice[];
  totalsByRate: RateTotal[];
  /** Summen-Pruefwert: Σ BT-112 der exportierbaren Belege. */
  grossTotal: string;
  /** Saldo aller Buchungen (Gutschriften negativ). */
  bookedTotal: string;
};

export function previewExport(inputs: readonly BookingInput[], context: BookingContext): ExportPreview {
  const exportable: ExportableInvoice[] = [];
  const excluded: ExcludedInvoice[] = [];

  for (const input of inputs) {
    const result = buildBookings(input, context);
    if (result.ok) exportable.push({ input, bookings: result.bookings, grossTotal: result.grossTotal });
    else excluded.push({ input, reason: result.reason });
  }

  const totals = new Map<string, { category: string; rate: string; basis: Decimal; tax: Decimal; gross: Decimal }>();
  for (const booking of exportable.flatMap((e) => e.bookings)) {
    const key = `${booking.taxCategory}|${booking.taxRate}`;
    const entry = totals.get(key) ?? {
      category: booking.taxCategory,
      rate: booking.taxRate,
      basis: decimal(0),
      tax: decimal(0),
      gross: decimal(0),
    };
    const sign = booking.side === "expense_debit" ? 1 : -1;
    entry.basis = entry.basis.plus(toDecimal(booking.basis).times(sign));
    entry.tax = entry.tax.plus(toDecimal(booking.tax).times(sign));
    entry.gross = entry.gross.plus(toDecimal(booking.amount).times(sign));
    totals.set(key, entry);
  }

  const totalsByRate = [...totals.values()]
    .sort((a, b) => toDecimal(b.rate).comparedTo(toDecimal(a.rate)) || a.category.localeCompare(b.category))
    .map((t) => ({
      category: t.category,
      rate: t.rate,
      basis: roundAmount(t.basis),
      tax: roundAmount(t.tax),
      gross: roundAmount(t.gross),
    }));

  return {
    exportable,
    excluded,
    totalsByRate,
    grossTotal: roundAmount(exportable.reduce((acc, e) => acc.plus(toDecimal(e.grossTotal)), decimal(0))),
    bookedTotal: signedTotal(exportable.flatMap((e) => e.bookings)),
  };
}
