import {
  normalizeExternalNumber,
  supplierKey,
  type IncomingInvoice,
} from "@/lib/incoming/schema";
import type { Json } from "@/lib/supabase/types";

/**
 * `IncomingInvoice` → Zeilen fuer `public.persist_incoming_invoice` (Spec 18).
 *
 * Rein und getestet. Die Spaltennamen sind die der Tabellen — die RPC liest die
 * Objekte mit `jsonb_populate_record`, ein Tippfehler hier waere dort eine still
 * leere Spalte. `tests/incoming-persist.test.ts` haelt die Namen gegen die
 * generierten Typen fest.
 *
 * Betraege bleiben Strings: Postgres liest `"266.64"` verlustfrei in
 * `numeric(14,2)`; ein JS-`number` dazwischen waere genau die Float-Strecke,
 * die `rules/invoicing.md` ausschliesst. Dass der String hoechstens so viele
 * Nachkommastellen hat, wie die Spalte haelt, hat der Adapter geprueft
 * (`SCALE`, `adapters/common.ts`).
 */

export type PersistPayload = {
  supplier: { [key: string]: Json };
  invoice: { [key: string]: Json };
  lines: Array<{ [key: string]: Json }>;
};

export function toPersistPayload(invoice: IncomingInvoice, profileId: string | null): PersistPayload {
  const { supplier, buyer, documentTotals: totals } = invoice;

  return {
    supplier: {
      supplier_key: supplierKey(supplier),
      name: supplier.name,
      address_line1: supplier.addressLine1,
      address_line2: supplier.addressLine2,
      postal_code: supplier.postalCode,
      city: supplier.city,
      country_code: supplier.countryCode,
      vat_id: supplier.vatId,
      tax_number: supplier.taxNumber,
      iban: supplier.iban,
    },
    invoice: {
      source: invoice.source,
      document_type: invoice.documentType,
      external_number: invoice.externalNumber,
      external_number_normalized: invoice.externalNumber
        ? normalizeExternalNumber(invoice.externalNumber)
        : null,
      issue_date: invoice.issueDate,
      service_date: invoice.serviceDate,
      service_period_start: invoice.servicePeriod?.start ?? null,
      service_period_end: invoice.servicePeriod?.end ?? null,
      buyer_reference: invoice.buyerReference,
      purchase_order_reference: invoice.purchaseOrderReference,
      currency: invoice.currency,
      document_line_total: totals.lineTotal,
      document_tax_basis_total: totals.taxBasisTotal,
      document_tax_total: totals.taxTotal,
      document_grand_total: totals.grandTotal,
      document_due_payable: totals.duePayable,
      document_allowance_total: totals.allowanceTotal,
      document_charge_total: totals.chargeTotal,
      document_prepaid_amount: totals.prepaidAmount,
      document_rounding_amount: totals.roundingAmount,
      tax_breakdown: invoice.taxBreakdown.map((entry) => ({ ...entry })),
      document_allowance_charges: invoice.documentAllowanceCharges.map((entry) => ({ ...entry })),
      buyer_name: buyer.name,
      buyer_address_line1: buyer.addressLine1,
      buyer_address_line2: buyer.addressLine2,
      buyer_postal_code: buyer.postalCode,
      buyer_city: buyer.city,
      buyer_country_code: buyer.countryCode,
      buyer_vat_id: buyer.vatId,
      profile_id: profileId,
    },
    lines: invoice.lines.map((line) => ({
      position: line.position,
      description: line.description,
      quantity: line.quantity,
      unit_code: line.unitCode,
      unit_price: line.unitPrice,
      price_base_quantity: line.priceBaseQuantity,
      allowance_total: line.allowanceTotal,
      charge_total: line.chargeTotal,
      tax_rate: line.taxRate,
      tax_category: line.taxCategory,
      line_net: line.lineNet,
    })),
  };
}
