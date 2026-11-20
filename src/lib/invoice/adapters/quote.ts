import type { FormInvoiceInput } from "@/lib/invoice/adapters/form";
import { storedQuoteToFormInput } from "@/lib/quote/form";
import type { Tables } from "@/lib/supabase/types";

/**
 * Angebots-Adapter (Spec 23 A, guidelines 035 P. 2).
 *
 * Gespeichertes Angebot -> **Formularwerte** der Rechnung, analog
 * `extractionToFormInput` beim Datei-Import. Was der Nutzer danach speichert,
 * laeuft durch dieselbe Bahn wie jede Formulareingabe (`formToDraft` ->
 * `invoiceDraftSchema` -> Steuer-Engine, server-seitig neu gerechnet). In den
 * Generator geht damit weiterhin nur `InvoiceDraft` (Kernprinzip 1). Keine KI,
 * keine Rechnung im Adapter.
 *
 * Bewusst **nicht** uebernommen:
 *  - das Angebotsdatum — die Rechnung traegt das Datum ihrer Ausstellung;
 *  - der Verweis „Bezug: Angebot …“ — die Nummer steht erst beim Anlegen der
 *    Rechnung fest; den Verweis schreibt der Datenbank-Trigger in BT-22.
 *  - Einleitung und Bindefrist — sie gehoeren zum Angebot, nicht zur Rechnung.
 */
export function quoteToInvoiceFormInput(
  quote: Tables<"quotes">,
  items: Tables<"quote_items">[],
  today: string,
): FormInvoiceInput {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { validUntil, intro, ...shared } = storedQuoteToFormInput(quote, items);

  return { ...shared, issueDate: today, serviceDate: "", outputMode: "erechnung" };
}
