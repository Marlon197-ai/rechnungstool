import type { Tables } from "@/lib/supabase/types";
import type { MandatoryFieldsDraft } from "@/lib/invoice/mandatory-fields";
import { parseGermanDecimal } from "@/lib/invoice/format";
import {
  DEFAULT_UNIT_CODE,
  SMALL_BUSINESS_CATEGORY,
  type InvoiceDraft,
  type TaxCategory,
} from "@/lib/invoice/draft/schema";

/**
 * Formular-Adapter (guidelines 002).
 *
 * Einziger Job: Rohwerte aus dem Rechnungsformular in ein `InvoiceDraft`
 * ueberfuehren. **Keine Berechnung, keine Persistenz, keine Formaterzeugung** —
 * genau die drei Dinge, die `rules/invoicing.md` einem Adapter verbietet.
 *
 * Der Adapter validiert auch nicht: er normalisiert. Ob das Ergebnis gueltig
 * ist, entscheidet anschliessend `invoiceDraftSchema`. Diese Trennung ist der
 * Grund, warum hier nichts wirft — sonst kaeme der Nutzer bei einem Tippfehler
 * im Betrag nie bis zur Feldfehlermeldung.
 */

/** Rohwerte, wie sie aus dem Formular kommen: alles String, nichts geparst. */
export type FormLineInput = {
  description: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  unitCode?: string;
};

export type FormInvoiceInput = {
  issueDate: string;
  serviceDate: string;
  buyerReference: string;
  notes: string;
  buyerName: string;
  buyerAddressLine1: string;
  buyerAddressLine2: string;
  buyerPostalCode: string;
  buyerCity: string;
  buyerCountryCode: string;
  buyerVatId: string;
  buyerEmail: string;
  lines: FormLineInput[];
  /**
   * Spec 13 — der Ausgabepfad, pro Rechnung gewaehlt (guidelines 019).
   *
   * Als String und nicht als `OutputMode`, weil er wie jeder andere Formularwert
   * roh aus dem Request kommt; geprueft wird er erst im Schema. Ein unbekannter
   * Wert wird dort abgewiesen und nicht stillschweigend auf den Default gebogen
   * — sonst bekaeme ein manipulierter POST eine E-Rechnung, wo der Nutzer
   * gerade etwas anderes gewaehlt zu haben glaubt.
   */
  outputMode: string;
};

/**
 * Vorbelegung einer frisch hinzugefuegten Positionszeile.
 *
 * Steht hier und nicht nur im Formular, weil `formDataToInput` sie kennen muss:
 * Eine Zeile gilt genau dann als "gar nicht angefasst", wenn sie noch exakt
 * diesen Stand hat.
 */
export const DEFAULT_QUANTITY = "1";
export const DEFAULT_TAX_RATE = "19";

/** Leere Eingaben werden zu `null`, nicht zu `""` — wie in Spec 04 bei den Stammdaten. */
function nullIfBlank(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/**
 * Baut den Verkaeufer-Teil aus dem Profil des aktiven Mandanten.
 *
 * Der Entwurf liest den Verkaeufer **live** (Spec 05, Abhaengigkeiten); den
 * Snapshot friert erst Spec 07 beim Finalisieren ein. Deshalb steht hier eine
 * Projektion des Profils und keine Kopie in der Rechnungszeile.
 */
export function sellerFromProfile(profile: Tables<"profiles">): InvoiceDraft["seller"] {
  return {
    legalName: nullIfBlank(profile.legal_name),
    addressLine1: nullIfBlank(profile.address_line1),
    addressLine2: nullIfBlank(profile.address_line2),
    postalCode: nullIfBlank(profile.postal_code),
    city: nullIfBlank(profile.city),
    countryCode: profile.country_code,
    vatId: nullIfBlank(profile.vat_id),
    taxNumber: nullIfBlank(profile.tax_number),
    contactName: nullIfBlank(profile.seller_contact_name),
    contactPhone: nullIfBlank(profile.seller_contact_phone),
    contactEmail: nullIfBlank(profile.seller_contact_email),
  };
}

/**
 * Formularwerte + Profil -> `InvoiceDraft`.
 *
 * Die Steuerkategorie wird nicht vom Formular geliefert, sondern aus dem
 * Profil abgeleitet (guidelines 011): Im Kleinunternehmer-Modus ist jede
 * Position zwingend `Z`/0 %, sonst `S` mit dem eingegebenen Satz. Das ist
 * bewusst hier und nicht im Formular — sonst koennte ein manipulierter POST
 * einen USt-Ausweis auf einer § 19-Rechnung erzwingen.
 */
export function formToDraft(
  input: FormInvoiceInput,
  profile: Tables<"profiles">,
): unknown {
  return {
    documentType: 380,
    currency: "EUR",
    issueDate: input.issueDate.trim(),
    serviceDate: nullIfBlank(input.serviceDate),
    buyerReference: nullIfBlank(input.buyerReference),
    notes: nullIfBlank(input.notes),
    // BT-25 gibt es im Formular nicht: Eine Vorgaengerrechnung entsteht nur im
    // Storno-Pfad (Spec 08), und der laeuft ueber `src/lib/invoice/storno.ts`,
    // nicht ueber dieses Formular.
    precedingInvoice: null,
    seller: sellerFromProfile(profile),
    buyer: buyerFromForm(input),
    lines: linesFromForm(input.lines, profile),
    smallBusiness: smallBusinessFromProfile(profile),
    outputMode: input.outputMode,
  };
}

/** Die Kaeuferfelder des Formulars — geteilt mit dem Angebotsformular (Spec 23 A). */
export type FormBuyerInput = Pick<
  FormInvoiceInput,
  | "buyerName"
  | "buyerAddressLine1"
  | "buyerAddressLine2"
  | "buyerPostalCode"
  | "buyerCity"
  | "buyerCountryCode"
  | "buyerVatId"
  | "buyerEmail"
>;

export function buyerFromForm(input: FormBuyerInput) {
  return {
    name: input.buyerName.trim(),
    addressLine1: nullIfBlank(input.buyerAddressLine1),
    addressLine2: nullIfBlank(input.buyerAddressLine2),
    postalCode: nullIfBlank(input.buyerPostalCode),
    city: nullIfBlank(input.buyerCity),
    countryCode: (nullIfBlank(input.buyerCountryCode) ?? "DE").toUpperCase(),
    vatId: nullIfBlank(input.buyerVatId),
    email: nullIfBlank(input.buyerEmail),
  };
}

/**
 * Positionen aus dem Formular. Die Steuerkategorie kommt aus dem Profil, nicht
 * aus dem Request (siehe `formToDraft`).
 */
export function linesFromForm(lines: FormLineInput[], profile: Tables<"profiles">) {
  const smallBusiness = profile.is_small_business;
  // guidelines 019a: Kleinunternehmer ist `E` (Exempt from VAT), nicht `Z`.
  const taxCategory: TaxCategory = smallBusiness ? SMALL_BUSINESS_CATEGORY : "S";

  return lines.map((line) => ({
    description: line.description.trim(),
    quantity: parseGermanDecimal(line.quantity),
    unitPrice: parseGermanDecimal(line.unitPrice),
    taxRate: smallBusiness ? "0" : parseGermanDecimal(line.taxRate),
    taxCategory,
    unitCode: (line.unitCode?.trim() || DEFAULT_UNIT_CODE).toUpperCase(),
  }));
}

export function smallBusinessFromProfile(profile: Tables<"profiles">) {
  const active = profile.is_small_business;
  return { active, note: active ? nullIfBlank(profile.small_business_note) : null };
}

/**
 * Derselbe Formularstand, aber nur die Felder, die § 14 UStG betreffen
 * (Spec 13).
 *
 * Warum nicht einfach `formToDraft`: Das liefert bewusst `unknown` — der
 * Adapter normalisiert, ueber Gueltigkeit entscheidet das Schema. Waehrend des
 * Tippens ist der Stand aber fast nie gueltig, und genau dann soll der Banner
 * etwas sagen koennen. Dieser Ausschnitt ist deshalb getypt und ungeprueft:
 * Er behauptet keine gueltige Rechnung, sondern beschreibt den aktuellen Stand.
 *
 * Die **Beurteilung** bleibt vollstaendig bei `checkMandatoryFields` — hier
 * wird nur umgehaengt, keine Regel wiederholt.
 */
export function formToMandatoryFieldsDraft(
  input: FormInvoiceInput,
  profile: Tables<"profiles">,
): MandatoryFieldsDraft {
  return {
    seller: sellerFromProfile(profile),
    buyer: {
      name: input.buyerName.trim(),
      addressLine1: nullIfBlank(input.buyerAddressLine1),
      postalCode: nullIfBlank(input.buyerPostalCode),
      city: nullIfBlank(input.buyerCity),
    },
    issueDate: input.issueDate.trim(),
    lines: input.lines.map((line) => ({ description: line.description.trim() })),
  };
}

/**
 * Liest die Formularfelder aus `FormData`.
 *
 * Positionen kommen als `lines[i].feld`; die Indizes muessen nicht dicht sein,
 * weil der Positions-Editor Zeilen entfernen kann, ohne neu durchzunummerieren.
 * Die Reihenfolge folgt dem numerischen Index, nicht der Reihenfolge im
 * FormData-Body — sonst haenge die Positionsnummer an der Serialisierung des
 * Browsers.
 */
/** Steht die Zeile noch exakt so da, wie der Editor sie angelegt hat? */
function isUntouchedLine(line: FormLineInput): boolean {
  const blank = (value: string | undefined) => (value ?? "").trim() === "";

  if (!blank(line.description) || !blank(line.unitPrice)) return false;

  const quantity = line.quantity.trim();
  const taxRate = line.taxRate.trim();

  return (
    (quantity === "" || quantity === DEFAULT_QUANTITY) &&
    (taxRate === "" || taxRate === DEFAULT_TAX_RATE)
  );
}

export function formDataToInput(formData: FormData): FormInvoiceInput {
  const text = (key: string): string => {
    const value = formData.get(key);
    return typeof value === "string" ? value : "";
  };

  const indices = new Set<number>();
  for (const key of formData.keys()) {
    const match = /^lines\[(\d+)\]\./.exec(key);
    if (match) indices.add(Number(match[1]));
  }

  const lines = [...indices]
    .sort((a, b) => a - b)
    .map((i) => ({
      description: text(`lines[${i}].description`),
      quantity: text(`lines[${i}].quantity`),
      unitPrice: text(`lines[${i}].unitPrice`),
      taxRate: text(`lines[${i}].taxRate`),
      unitCode: text(`lines[${i}].unitCode`),
    }))
    // Eine frisch hinzugefuegte, nicht ausgefuellte Zeile ist kein Fehler,
    // sondern ein leeres Feld im Editor — sie faellt still weg. Sonst wuerde
    // ein versehentlicher Klick auf "Position" das Speichern blockieren, bis
    // die Zeile von Hand geloescht wird.
    //
    // "Nicht ausgefuellt" heisst dabei: **kein einziges** Feld weicht vom Stand
    // beim Hinzufuegen ab. Frueher genuegten leere Beschreibung und leerer
    // Preis — damit verschwand auch eine Zeile, in der jemand schon eine Menge
    // eingetragen hatte, kommentarlos aus dem Beleg. Wer irgendetwas eingegeben
    // hat, bekommt jetzt eine Feldmeldung statt einer verschwundenen Zeile.
    .filter((line) => !isUntouchedLine(line));

  return {
    issueDate: text("issueDate"),
    serviceDate: text("serviceDate"),
    buyerReference: text("buyerReference"),
    notes: text("notes"),
    buyerName: text("buyerName"),
    buyerAddressLine1: text("buyerAddressLine1"),
    buyerAddressLine2: text("buyerAddressLine2"),
    buyerPostalCode: text("buyerPostalCode"),
    buyerCity: text("buyerCity"),
    buyerCountryCode: text("buyerCountryCode"),
    buyerVatId: text("buyerVatId"),
    buyerEmail: text("buyerEmail"),
    // Fehlt das Feld im Request, gilt der Regelfall. Ein *gesetzter*, aber
    // unbekannter Wert kommt dagegen ungefiltert durch und scheitert im Schema
    // — hier still auf den Default zu biegen hiesse, eine E-Rechnung zu
    // erzeugen, wo jemand etwas anderes angefordert hat.
    outputMode: text("outputMode") || "erechnung",
    lines,
  };
}
