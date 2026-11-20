import type { InvoiceTotals } from "@/lib/invoice/tax/engine";
import { numeric } from "@/lib/supabase/numeric";
import type { QuoteDraft } from "@/lib/quote/schema";

/**
 * `QuoteDraft` + Summen -> Spaltenwerte (Spec 23 A).
 *
 * Die einzige Stelle, an der ein Angebotsentwurf zur Zeile wird. Status,
 * Nummer und Vergabezeitpunkt fehlen bewusst: Sie setzt ausschliesslich der
 * Trigger bei der Uebernahme (guidelines 035 P. 5) — und die Feldliste von
 * `update_quote_draft` kennt sie gar nicht.
 */
export function quoteRow(draft: QuoteDraft, totals: InvoiceTotals) {
  return {
    currency: draft.currency,
    issue_date: draft.issueDate,
    valid_until: draft.validUntil,
    buyer_reference: draft.buyerReference,
    intro: draft.intro,
    notes: draft.notes,
    buyer_name: draft.buyer.name,
    buyer_address_line1: draft.buyer.addressLine1,
    buyer_address_line2: draft.buyer.addressLine2,
    buyer_postal_code: draft.buyer.postalCode,
    buyer_city: draft.buyer.city,
    buyer_country_code: draft.buyer.countryCode,
    buyer_vat_id: draft.buyer.vatId,
    buyer_email: draft.buyer.email,
    is_small_business: draft.smallBusiness.active,
    small_business_note: draft.smallBusiness.note,
    total_net: numeric(totals.taxBasisTotal),
    total_tax: numeric(totals.taxTotal),
    total_gross: numeric(totals.grandTotal),
    tax_breakdown: totals.groups,
  };
}

export function quoteItemRows(quoteId: string, draft: QuoteDraft, totals: InvoiceTotals) {
  return draft.lines.map((line, index) => ({
    quote_id: quoteId,
    position: index + 1,
    description: line.description,
    quantity: numeric(line.quantity),
    unit_price: numeric(line.unitPrice),
    tax_rate: numeric(line.taxRate),
    tax_category: line.taxCategory,
    unit_code: line.unitCode,
    line_net: numeric(totals.lineNets[index]),
  }));
}
