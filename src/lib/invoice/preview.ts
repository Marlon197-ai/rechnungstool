import { isDecimalString } from "@/lib/invoice/money";
import { parseGermanDecimal } from "@/lib/invoice/format";
import {
  DEFAULT_UNIT_CODE,
  SMALL_BUSINESS_CATEGORY,
  type TaxCategory,
} from "@/lib/invoice/draft/schema";
import {
  calculateTotals,
  type InvoiceTotals,
  type TaxRelevantDraft,
} from "@/lib/invoice/tax/engine";
import type { FormLineInput } from "@/lib/invoice/adapters/form";

/**
 * Live-Summen fuer das Formular.
 *
 * Ruft **dieselbe** Engine wie der Server auf (Spec 05, AK "Live-Summen") — es
 * gibt bewusst keine zweite Rechenimplementierung fuer die Anzeige. Der einzige
 * Unterschied ist die Toleranz: waehrend des Tippens sind Zeilen unvollstaendig
 * oder unlesbar. Statt dann gar nichts zu zeigen, rechnet die Vorschau mit den
 * Zeilen, die *schon* gueltig sind, und meldet die uebersprungenen mit.
 *
 * Die Vorschau ist reine Anzeige. Beim Speichern rechnet der Server aus den
 * validierten Werten neu; ein Client-Ergebnis wird nie uebernommen.
 */
export type PreviewTotals = {
  totals: InvoiceTotals;
  /** Indizes der Zeilen, die (noch) nicht in die Summe eingehen. */
  skipped: number[];
};

export function previewTotals(
  lines: FormLineInput[],
  smallBusiness: { active: boolean; note: string | null },
): PreviewTotals {
  const skipped: number[] = [];
  const usable: TaxRelevantDraft["lines"] = [];

  lines.forEach((line, index) => {
    const quantity = parseGermanDecimal(line.quantity);
    const unitPrice = parseGermanDecimal(line.unitPrice);
    const taxRate = smallBusiness.active ? "0" : parseGermanDecimal(line.taxRate);

    if (
      !isDecimalString(quantity) ||
      !isDecimalString(unitPrice) ||
      !isDecimalString(taxRate)
    ) {
      skipped.push(index);
      return;
    }

    usable.push({
      description: line.description,
      quantity,
      unitPrice,
      taxRate,
      taxCategory: (smallBusiness.active ? SMALL_BUSINESS_CATEGORY : "S") satisfies TaxCategory,
      unitCode: line.unitCode?.trim() || DEFAULT_UNIT_CODE,
    });
  });

  return { totals: calculateTotals({ lines: usable, smallBusiness }), skipped };
}
