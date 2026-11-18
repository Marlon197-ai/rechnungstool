import {
  buyerFromForm,
  formDataToInput,
  linesFromForm,
  smallBusinessFromProfile,
  type FormInvoiceInput,
} from "@/lib/invoice/adapters/form";
import type { Tables } from "@/lib/supabase/types";

/**
 * Formular-Adapter fuer Angebote (Spec 23 A).
 *
 * Wie `src/lib/invoice/adapters/form.ts`: normalisieren, nicht validieren,
 * nicht rechnen. Kaeufer, Positionen und § 19-Ableitung sind **dieselben
 * Funktionen** wie beim Rechnungsformular — eine zweite Ableitung der
 * Steuerkategorie waere eine zweite Stelle, an der ein manipulierter POST
 * einen USt-Ausweis auf ein § 19-Angebot bringen koennte.
 */

/** Rohwerte des Angebotsformulars. Kein Leistungsdatum, kein Ausgabepfad. */
export type FormQuoteInput = Omit<FormInvoiceInput, "serviceDate" | "outputMode"> & {
  validUntil: string;
  intro: string;
};

function nullIfBlank(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/** Formularwerte + Profil -> Kandidat fuer `quoteDraftSchema`. */
export function quoteFormToDraft(input: FormQuoteInput, profile: Tables<"profiles">): unknown {
  return {
    currency: "EUR",
    issueDate: input.issueDate.trim(),
    validUntil: input.validUntil.trim(),
    buyerReference: nullIfBlank(input.buyerReference),
    intro: nullIfBlank(input.intro),
    notes: nullIfBlank(input.notes),
    buyer: buyerFromForm(input),
    lines: linesFromForm(input.lines, profile),
    smallBusiness: smallBusinessFromProfile(profile),
  };
}

/**
 * Liest das Angebotsformular. Positionen und Kaeuferfelder nimmt die
 * Rechnungsvariante, damit leere Editorzeilen gleich behandelt werden.
 */
export function formDataToQuoteInput(formData: FormData): FormQuoteInput {
  // `serviceDate` und `outputMode` fallen bewusst weg — es gibt sie am Angebot nicht.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { serviceDate, outputMode, ...shared } = formDataToInput(formData);

  const text = (key: string): string => {
    const value = formData.get(key);
    return typeof value === "string" ? value : "";
  };

  return { ...shared, validUntil: text("validUntil"), intro: text("intro") };
}

/**
 * `numeric` aus PostgREST -> Eingabeschreibweise mit deutschem Komma
 * (`249.9` -> `"249,9"`). Kein Rechnen, nur das Trennzeichen; ohne
 * Tausenderpunkt, damit `parseGermanDecimal` den Wert unveraendert zurueckliest.
 */
function toInputDecimal(value: number | string): string {
  return String(value).replace(".", ",");
}

/**
 * Gespeichertes Angebot -> Formularwerte (Bearbeiten).
 *
 * Betraege kommen aus PostgREST als `number` und werden nur zu String gemacht,
 * nicht gerechnet — wie `draftToFormInput` bei Rechnungen.
 */
export function storedQuoteToFormInput(
  quote: Tables<"quotes">,
  items: Tables<"quote_items">[],
): FormQuoteInput {
  return {
    issueDate: quote.issue_date,
    validUntil: quote.valid_until,
    buyerReference: quote.buyer_reference ?? "",
    intro: quote.intro ?? "",
    notes: quote.notes ?? "",
    buyerName: quote.buyer_name ?? "",
    buyerAddressLine1: quote.buyer_address_line1 ?? "",
    buyerAddressLine2: quote.buyer_address_line2 ?? "",
    buyerPostalCode: quote.buyer_postal_code ?? "",
    buyerCity: quote.buyer_city ?? "",
    buyerCountryCode: quote.buyer_country_code,
    buyerVatId: quote.buyer_vat_id ?? "",
    buyerEmail: quote.buyer_email ?? "",
    lines: [...items]
      .sort((a, b) => a.position - b.position)
      .map((item) => ({
        description: item.description,
        quantity: toInputDecimal(item.quantity),
        unitPrice: toInputDecimal(item.unit_price),
        taxRate: toInputDecimal(item.tax_rate),
        unitCode: item.unit_code,
      })),
  };
}

/** Vorgabe fuer die Bindefrist eines neuen Angebots. */
export const DEFAULT_VALIDITY_DAYS = 30;

/**
 * ISO-Datum + Tage -> ISO-Datum. Ueber UTC gerechnet, damit Sommerzeit und
 * Zeitzone des Servers keinen Tag verschieben.
 */
export function addDaysIso(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
