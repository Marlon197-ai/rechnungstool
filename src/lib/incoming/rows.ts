import { incomingInvoiceSchema, type IncomingInvoice } from "@/lib/incoming/schema";
import type { Tables } from "@/lib/supabase/types";

/**
 * Gespeicherte Zeilen → `IncomingInvoice` (Spec 19, Teil 2).
 *
 * Bei XRechnung und ZUGFeRD ist die Datei das Original; die Pruefstufe liest
 * sie neu (Spec 18/20). Ein `pdf_llm`-Beleg hat kein solches Original — was
 * gilt, ist der im Review bestaetigte Stand **in der Datenbank**. Genau ihn
 * prueft Spec 20 dann, und dafuer braucht er dieselbe Form wie jeder andere
 * Beleg.
 *
 * Beleg-Spalten statt Stammsatz: Es zaehlen die Ausstellerangaben, wie sie auf
 * diesem Beleg stehen (`supplier_*`, Review Spec 17 S1), nicht die des
 * Lieferanten-Stammsatzes, der beim ersten Beleg entstand.
 *
 * **Zahlen.** PostgREST liefert `numeric` als JSON-Zahl. Fuer die Spalten hier
 * (`numeric(14,2)`/`(14,4)`/`(5,2)`, also hoechstens 14 signifikante Stellen)
 * ist `String(zahl)` exakt: Ein double traegt 15 Stellen verlustfrei, und die
 * kuerzeste Darstellung ist dann genau das gespeicherte Dezimal. Gerechnet
 * wird damit nichts — der String geht weiter in Decimal.
 *
 * zod am Ende, wie bei jedem Adapter: Was aus `jsonb` kommt
 * (`tax_breakdown`), ist bis dahin `unknown`.
 */

type InvoiceRow = Tables<"incoming_invoices">;
type LineRow = Tables<"incoming_invoice_lines">;

export function invoiceFromRows(
  row: InvoiceRow,
  lines: readonly LineRow[],
): { ok: true; invoice: IncomingInvoice } | { ok: false; reason: string } {
  const candidate = {
    source: row.source,
    documentType: row.document_type,
    currency: row.currency,
    externalNumber: row.external_number,
    issueDate: row.issue_date,
    serviceDate: row.service_date,
    servicePeriod:
      row.service_period_start && row.service_period_end
        ? { start: row.service_period_start, end: row.service_period_end }
        : null,
    buyerReference: row.buyer_reference,
    purchaseOrderReference: row.purchase_order_reference,
    supplier: {
      name: row.supplier_name ?? "",
      addressLine1: row.supplier_address_line1,
      addressLine2: row.supplier_address_line2,
      postalCode: row.supplier_postal_code,
      city: row.supplier_city,
      countryCode: row.supplier_country_code,
      vatId: row.supplier_vat_id,
      taxNumber: row.supplier_tax_number,
      iban: row.supplier_iban,
    },
    buyer: {
      name: row.buyer_name,
      addressLine1: row.buyer_address_line1,
      addressLine2: row.buyer_address_line2,
      postalCode: row.buyer_postal_code,
      city: row.buyer_city,
      countryCode: row.buyer_country_code,
      vatId: row.buyer_vat_id,
    },
    lines: [...lines]
      .sort((a, b) => a.position - b.position)
      .map((line) => ({
        position: line.position,
        articleNumber: line.article_number,
        orderLineReference: line.order_line_reference,
        description: line.description,
        quantity: text(line.quantity),
        unitCode: line.unit_code,
        unitPrice: text(line.unit_price),
        priceBaseQuantity: text(line.price_base_quantity),
        allowanceTotal: text(line.allowance_total),
        chargeTotal: text(line.charge_total),
        taxRate: text(line.tax_rate),
        taxCategory: line.tax_category,
        lineNet: text(line.line_net),
      })),
    taxBreakdown: row.tax_breakdown ?? [],
    documentAllowanceCharges: row.document_allowance_charges ?? [],
    documentTotals: {
      lineTotal: text(row.document_line_total),
      allowanceTotal: text(row.document_allowance_total),
      chargeTotal: text(row.document_charge_total),
      taxBasisTotal: text(row.document_tax_basis_total),
      taxTotal: text(row.document_tax_total),
      grandTotal: text(row.document_grand_total),
      prepaidAmount: text(row.document_prepaid_amount),
      roundingAmount: text(row.document_rounding_amount),
      duePayable: text(row.document_due_payable),
    },
  };

  const parsed = incomingInvoiceSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join(".") ?? "";
    return { ok: false, reason: `${issue?.message ?? "Ungültiger Beleg"}${path ? ` (${path})` : ""}.` };
  }
  return { ok: true, invoice: parsed.data };
}

function text(value: number | string | null): string | null {
  return value === null ? null : String(value);
}
