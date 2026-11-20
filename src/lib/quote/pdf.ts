import { sellerFromProfile } from "@/lib/invoice/adapters/form";
import type { QuotePdfInput } from "@/lib/invoice/generate/pdf/build";
import { toDecimal } from "@/lib/invoice/money";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { quoteDraftSchema, type QuoteDraft } from "@/lib/quote/schema";
import type { Tables } from "@/lib/supabase/types";

/**
 * Gespeichertes Angebot -> Eingabe des Angebots-PDF (Spec 23 B).
 *
 * Reine Funktionen, kein Supabase-Client: Die Ablage steht in `archive.ts`.
 */

/** Pfad im Artefakt-Bucket — derselbe, den `issue_quote` in die Zeile schreibt. */
export function quotePdfPath(organizationId: string, quoteId: string): string {
  return `${organizationId}/quotes/${quoteId}/angebot.pdf`;
}

/** Dateiname beim Herunterladen. */
export function quotePdfFileName(number: string): string {
  return `Angebot_${number}.pdf`;
}

/**
 * Zeile + Positionen -> `QuoteDraft`.
 *
 * Positionen und § 19-Zustand kommen aus der **Zeile**, nicht aus dem
 * heutigen Profil — wie `storedToDraft` bei Rechnungen: Was gespeichert und
 * versendet wurde, gilt.
 */
export function storedQuoteToDraft(
  quote: Tables<"quotes">,
  items: Tables<"quote_items">[],
): QuoteDraft {
  return quoteDraftSchema.parse({
    currency: quote.currency,
    issueDate: quote.issue_date,
    validUntil: quote.valid_until,
    buyerReference: quote.buyer_reference,
    intro: quote.intro,
    notes: quote.notes,
    buyer: {
      name: quote.buyer_name ?? "",
      addressLine1: quote.buyer_address_line1,
      addressLine2: quote.buyer_address_line2,
      postalCode: quote.buyer_postal_code,
      city: quote.buyer_city,
      countryCode: quote.buyer_country_code,
      vatId: quote.buyer_vat_id,
      email: quote.buyer_email,
    },
    lines: [...items]
      .sort((a, b) => a.position - b.position)
      .map((item) => ({
        description: item.description,
        // `numeric` kommt als number aus PostgREST; nur zu String, nicht gerechnet.
        quantity: String(item.quantity),
        unitPrice: String(item.unit_price),
        taxRate: String(item.tax_rate),
        taxCategory: item.tax_category,
        unitCode: item.unit_code,
      })),
    smallBusiness: {
      active: quote.is_small_business,
      note: quote.is_small_business ? quote.small_business_note : null,
    },
  });
}

export class QuotePdfError extends Error {}

/**
 * Zeile + Positionen + Profil -> `QuotePdfInput`.
 *
 * Die Summen rechnet die Engine neu und gleicht sie mit den gespeicherten ab:
 * Weichen sie ab, entsteht kein Blatt. Ein PDF mit anderen Betraegen als die
 * Angebotszeile waere genau der Bruch zwischen Bild und Daten, den das Modell
 * ausschliessen soll (Kernprinzip 2).
 *
 * Der Verkaeufer kommt aus dem Profil zum Zeitpunkt des Erzeugens. Abgelegt
 * wird das PDF genau einmal (guidelines 035 P. 8) — danach gilt das Blatt.
 */
export function quotePdfInput(
  quote: Tables<"quotes">,
  items: Tables<"quote_items">[],
  profile: Tables<"profiles">,
): QuotePdfInput {
  if (!quote.number) {
    throw new QuotePdfError("Ein Angebots-PDF gibt es erst mit vergebener Nummer.");
  }

  const seller = sellerFromProfile(profile);
  if (!seller.legalName?.trim()) {
    throw new QuotePdfError(
      "In den Stammdaten fehlt der Firmenname — ohne ihn entsteht kein Angebots-PDF.",
    );
  }

  const draft = storedQuoteToDraft(quote, items);
  const totals = calculateTotals(draft);

  const stored = [quote.total_net, quote.total_tax, quote.total_gross];
  const computed = [totals.taxBasisTotal, totals.taxTotal, totals.grandTotal];
  if (stored.some((value, index) => !toDecimal(String(value)).equals(toDecimal(computed[index])))) {
    throw new QuotePdfError("Die gespeicherten Summen passen nicht zu den Positionen.");
  }

  return {
    draft: {
      seller,
      buyer: draft.buyer,
      lines: draft.lines,
      notes: draft.notes,
      smallBusiness: draft.smallBusiness,
      issueDate: draft.issueDate,
      validUntil: draft.validUntil,
      buyerReference: draft.buyerReference,
      intro: draft.intro,
    },
    totals,
    number: quote.number,
  };
}
