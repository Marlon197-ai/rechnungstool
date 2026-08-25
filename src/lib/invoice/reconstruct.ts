import {
  draftSellerSchema,
  invoiceDraftSchema,
  type InvoiceDraft,
  type PrecedingInvoice,
} from "@/lib/invoice/draft/schema";
import type { Tables } from "@/lib/supabase/types";

/**
 * Rekonstruktion eines **festgeschriebenen** Belegs aus seiner eigenen Zeile.
 *
 * Der Unterschied zu `storedToDraft` (finalize.ts) ist genau ein Feld, und es
 * ist das entscheidende: Der Verkaeufer kommt aus `seller_snapshot`, **nicht**
 * live aus dem heutigen Profil. Fuer einen Entwurf ist das Profil richtig — er
 * soll den aktuellen Stand einfrieren. Fuer einen bereits eingefrorenen Beleg
 * waere es falsch: Nach der naechsten Stammdatenaenderung entstuende ein anderes
 * Dokument als das archivierte, und die Zusage aus Spec 07 („die Artefakte sind
 * deterministisch aus der finalisierten Zeile + Snapshot reproduzierbar") waere
 * nicht einloesbar.
 *
 * Genau diese Reproduzierbarkeit ist der Reparaturweg: Fehlt ein archiviertes
 * Artefakt, laesst es sich hieraus neu erzeugen — die Zeile ist unveraenderbar,
 * also ist auch das Ergebnis dasselbe. Ohne diese Funktion gaebe es fuer eine
 * Rechnung, deren Archivierung einmal gescheitert ist, keinen Weg zurueck.
 *
 * Alles andere steht auf der Zeile (`invoiceRow` schreibt jedes Draft-Feld) —
 * bis auf BT-25/BT-26. Der Verweis auf die Vorgaengerrechnung eines Storno
 * haengt an `cancels_invoice_id` und braucht einen zweiten Datensatz; er wird
 * deshalb hereingereicht, statt diese reine Funktion an die Datenbank zu binden.
 */

export class ReconstructionError extends Error {}

export function finalizedToDraft(
  invoice: Tables<"invoices">,
  items: Tables<"invoice_items">[],
  preceding: PrecedingInvoice | null,
): InvoiceDraft {
  const seller = draftSellerSchema.safeParse(invoice.seller_snapshot);
  if (!seller.success) {
    throw new ReconstructionError(
      "Diese Rechnung trägt keinen verwertbaren Verkäufer-Snapshot. Ohne ihn lässt sich das archivierte Dokument nicht reproduzieren.",
    );
  }

  if (items.length === 0) {
    throw new ReconstructionError("Diese Rechnung hat keine Position.");
  }

  return invoiceDraftSchema.parse({
    documentType: invoice.document_type,
    currency: invoice.currency,
    issueDate: invoice.issue_date,
    serviceDate: invoice.service_date,
    buyerReference: invoice.buyer_reference,
    notes: invoice.notes,
    precedingInvoice: preceding,
    seller: seller.data,
    buyer: {
      name: invoice.buyer_name ?? "",
      addressLine1: invoice.buyer_address_line1,
      addressLine2: invoice.buyer_address_line2,
      postalCode: invoice.buyer_postal_code,
      city: invoice.buyer_city,
      countryCode: invoice.buyer_country_code,
      vatId: invoice.buyer_vat_id,
      email: invoice.buyer_email,
    },
    lines: items.map((item) => ({
      description: item.description,
      quantity: String(item.quantity),
      unitPrice: String(item.unit_price),
      taxRate: String(item.tax_rate),
      taxCategory: item.tax_category,
      unitCode: item.unit_code,
    })),
    smallBusiness: {
      active: invoice.is_small_business,
      note: invoice.is_small_business ? invoice.small_business_note : null,
    },
    // Ohne ihn wuerde die Reparatur eines PDF-only-Belegs ein ZUGFeRD-PDF
    // erzeugen — ein anderes Dokument als das, auf das die unveraenderbare
    // Zeile zeigt (Spec 13).
    outputMode: invoice.output_mode,
  });
}
