import {
  normalizeExternalNumber,
  supplierKey,
  type IncomingInvoice,
} from "@/lib/incoming/schema";
import type { Json, TablesInsert } from "@/lib/supabase/types";

/**
 * `IncomingInvoice` → Zeilen fuer `public.persist_incoming_invoice` (Spec 18).
 *
 * Rein und getestet. Die Spaltennamen sind die der Tabellen — die RPC liest die
 * Objekte mit `jsonb_populate_record`, ein Tippfehler hier waere dort eine still
 * leere Spalte. Die `satisfies`-Klauseln halten die Namen deshalb zur
 * Compile-Zeit gegen die generierten Typen fest: Eine Spalte, die es nicht
 * gibt, ist ein Typfehler.
 *
 * Betraege bleiben Strings: Postgres liest `"266.64"` verlustfrei in
 * `numeric(14,2)`; ein JS-`number` dazwischen waere genau die Float-Strecke,
 * die `rules/invoicing.md` ausschliesst. Dass der String hoechstens so viele
 * Nachkommastellen hat, wie die Spalte haelt, hat der Adapter geprueft
 * (`SCALE`, `adapters/common.ts`).
 */

type Columns<T> = { [K in keyof T]?: Json };

export type PersistPayload = {
  supplier: Columns<TablesInsert<"suppliers">> & { [key: string]: Json | undefined };
  invoice: Columns<TablesInsert<"incoming_invoices">> & { [key: string]: Json | undefined };
  lines: Array<Columns<TablesInsert<"incoming_invoice_lines">> & { [key: string]: Json | undefined }>;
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
    } satisfies Columns<TablesInsert<"suppliers">>,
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
      // Review Spec 17 (S1): die Ausstellerangaben, wie sie auf dem Beleg
      // stehen — unabhaengig vom Stammsatz, der beim ersten Beleg entsteht und
      // danach gepflegt wird.
      supplier_name: supplier.name,
      supplier_address_line1: supplier.addressLine1,
      supplier_address_line2: supplier.addressLine2,
      supplier_postal_code: supplier.postalCode,
      supplier_city: supplier.city,
      supplier_country_code: supplier.countryCode,
      supplier_vat_id: supplier.vatId,
      supplier_tax_number: supplier.taxNumber,
      supplier_iban: supplier.iban,
      profile_id: profileId,
    } satisfies Columns<TablesInsert<"incoming_invoices">>,
    lines: invoice.lines.map((line) => ({
      position: line.position,
      article_number: line.articleNumber,
      order_line_reference: line.orderLineReference,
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
    }) satisfies Columns<TablesInsert<"incoming_invoice_lines">>),
  };
}
