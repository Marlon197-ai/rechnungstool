import { z } from "zod";

import { taxCategorySchema, type InvoiceDraft } from "@/lib/invoice/draft/schema";
import type { InvoiceTotals, TaxGroup } from "@/lib/invoice/tax/engine";
import { numeric } from "@/lib/supabase/numeric";

/**
 * `InvoiceDraft` + `InvoiceTotals` -> Spaltenwerte.
 *
 * Die einzige Stelle, an der ein Draft zu Datenbankzeilen wird. Sie liegt
 * bewusst nicht in `actions.ts`: Seit Spec 08 legt auch die
 * Storno-Orchestrierung eine Rechnungszeile an, und zwei Abbildungen desselben
 * Drafts waeren zwei Gelegenheiten, sie auseinanderlaufen zu lassen — die Zeile
 * und das erzeugte Dokument muessen aus derselben Quelle stammen.
 *
 * Betraege gehen als Dezimal-String durch `numeric()`, nicht als `number`
 * (siehe dort).
 */

export function invoiceRow(draft: InvoiceDraft, totals: InvoiceTotals) {
  return {
    document_type: draft.documentType,
    currency: draft.currency,
    issue_date: draft.issueDate,
    service_date: draft.serviceDate,
    buyer_reference: draft.buyerReference,
    notes: draft.notes,
    buyer_name: draft.buyer.name,
    buyer_address_line1: draft.buyer.addressLine1,
    buyer_address_line2: draft.buyer.addressLine2,
    buyer_postal_code: draft.buyer.postalCode,
    buyer_city: draft.buyer.city,
    buyer_country_code: draft.buyer.countryCode,
    buyer_vat_id: draft.buyer.vatId,
    buyer_email: draft.buyer.email,
    total_net: numeric(totals.taxBasisTotal),
    total_tax: numeric(totals.taxTotal),
    total_gross: numeric(totals.grandTotal),
    tax_breakdown: totals.groups,
    // guidelines 011/019a: Der § 19-Zustand gehoert auf den Beleg, nicht ins
    // Profil. Vorher las ihn `storedToDraft` beim Finalisieren aus den
    // *heutigen* Stammdaten — wer den Modus zwischen Anlegen und Finalisieren
    // umstellte, bekam einen Beleg, der weder zum Entwurf noch zur Anzeige
    // passte (Review 03.08.2026).
    is_small_business: draft.smallBusiness.active,
    small_business_note: draft.smallBusiness.note,
    // Spec 13 / guidelines 019: Der Ausgabepfad gehoert auf den Beleg. Er
    // entscheidet, welches Dokument entsteht und welches Gate greift — waere er
    // nicht Teil dieser Projektion, koennten Zeile und erzeugtes Dokument
    // verschiedene Pfade meinen.
    output_mode: draft.outputMode,
  };
}

/**
 * Die Gegenrichtung fuer `tax_breakdown`.
 *
 * Die Spalte ist `jsonb` und kommt als `unknown` heraus — externe Daten
 * bleiben `unknown`, bis sie validiert sind (`rules/code-conventions.md`),
 * auch wenn sie aus der eigenen Datenbank stammen. Die Detailansicht (09) zeigt
 * die Aufschluesselung genau so an, wie sie beim Finalisieren eingefroren
 * wurde; sie rechnet sie nicht nach. Ein Nachrechnen waere ein zweiter
 * Rechenweg fuer einen unveraenderbaren Beleg.
 *
 * Eine kaputte Aufschluesselung ergibt eine leere Liste statt eines Absturzes:
 * Die uebrige Detailansicht — Summen, Beleg, Downloads — bleibt dann nutzbar.
 */
const storedTaxGroupSchema = z.object({
  taxCategory: taxCategorySchema,
  taxRate: z.string(),
  taxableAmount: z.string(),
  taxAmount: z.string(),
  exemptionReason: z.string().nullable().catch(null).default(null),
});

export function taxGroupsFromRow(taxBreakdown: unknown): TaxGroup[] {
  const parsed = z.array(storedTaxGroupSchema).safeParse(taxBreakdown);
  return parsed.success ? parsed.data : [];
}

export function itemRows(invoiceId: string, draft: InvoiceDraft, totals: InvoiceTotals) {
  return draft.lines.map((line, index) => ({
    invoice_id: invoiceId,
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
