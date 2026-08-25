import type { Tables } from "@/lib/supabase/types";
import { parseGermanDecimal, todayIso } from "@/lib/invoice/format";
import { readDate } from "@/lib/import/confidence";
import type { ExtractionResult } from "@/lib/import/extraction";
import {
  DEFAULT_UNIT_CODE,
  SMALL_BUSINESS_CATEGORY,
  type InvoiceDraft,
  type TaxCategory,
} from "@/lib/invoice/draft/schema";
import { sellerFromProfile, type FormInvoiceInput } from "@/lib/invoice/adapters/form";

/**
 * Datei-Adapter (guidelines 002): `ExtractionResult` -> `InvoiceDraft`.
 *
 * Derselbe Vertrag wie beim Formular-Adapter: **nur Normalisierung**, keine
 * Berechnung, keine Persistenz, keine Formaterzeugung — und **er wirft nicht**.
 * Ob das Ergebnis gueltig ist, entscheidet danach `invoiceDraftSchema`; ob es
 * *stimmt*, entscheidet der Nutzer im Review (Spec 11). Wuerde hier etwas
 * werfen, saehe der Nutzer eine Fehlerseite statt eines markierten Feldes.
 *
 * **Was hier absichtlich nicht ankommt.** Die extrahierte Rechnungsnummer und
 * die im Dokument gefundenen Summen haben im `InvoiceDraft` kein Feld:
 *
 *  - Die Nummer vergibt ausschliesslich der Nummernkreis beim Finalisieren
 *    (guidelines 013). Eine uebernommene Fremdnummer waere ein Loch im
 *    eigenen, luekenlosen Kreis.
 *  - Die Summen entstehen ausschliesslich in der Steuer-Engine (Spec 05).
 *    Sie sind hier gelesen worden, um sie *gegenzupruefen* (guidelines 016) —
 *    nicht, um sie zu glauben.
 *
 * Beides ist damit strukturell ausgeschlossen und nicht bloss unterlassen.
 */

/** Leer heisst `null` — dieselbe Regel wie im Formular-Adapter. */
function nullIfBlank(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/**
 * Rohwert -> Dezimal-String.
 *
 * Nicht Umrechenbares wird **durchgereicht**, nicht verworfen. Ein „ca. 100"
 * kommt als „ca.100" beim Nutzer an — `parseGermanDecimal` entfernt vor der
 * Formatpruefung jeden Leerraum, weshalb es nicht zeichengleich bleibt, wohl
 * aber erkennbar. Der Punkt ist die Spur: Die zod-Meldung zeigt auf den Wert,
 * der wirklich im Dokument stand, und `field_confidence` hat das Feld ohnehin
 * als unsicher markiert. Ein stilles `null` haette genau das gekappt.
 */
function toDecimal(raw: string | null): string {
  const value = nullIfBlank(raw);
  if (value === null) return "";

  // Waehrungs- und Prozentzeichen sind Notation, keine Aussage — sie fallen
  // weg, damit „100,00 €" als Zahl durchgeht.
  const cleaned = value
    .replace(/[€$£]/g, "")
    .replace(/%/g, "")
    .replace(/\b(EUR|eur)\b/g, "")
    .trim();

  return parseGermanDecimal(cleaned);
}

/**
 * Mengeneinheit -> UN/ECE-Rec-20-Code.
 *
 * Nur die Faelle, die auf deutschen Rechnungen tatsaechlich stehen. Alles
 * andere faellt auf `C62` (Stueck) zurueck statt zu raten — eine falsch
 * geratene Einheit waere im XML nicht als Unsicherheit erkennbar.
 */
const UNIT_CODES: Record<string, string> = {
  stück: "C62",
  stueck: "C62",
  stk: "C62",
  st: "C62",
  x: "C62",
  stunde: "HUR",
  stunden: "HUR",
  std: "HUR",
  h: "HUR",
  tag: "DAY",
  tage: "DAY",
  monat: "MON",
  monate: "MON",
  kg: "KGM",
  kilogramm: "KGM",
  g: "GRM",
  gramm: "GRM",
  km: "KMT",
  m: "MTR",
  meter: "MTR",
  liter: "LTR",
  l: "LTR",
  pauschal: "C62",
};

function toUnitCode(raw: string | null): string {
  const value = nullIfBlank(raw);
  if (value === null) return DEFAULT_UNIT_CODE;

  const normalized = value.toLowerCase().replace(/[.\s]/g, "");
  const mapped = UNIT_CODES[normalized];
  if (mapped) return mapped;

  // Steht dort bereits ein Code (`C62`, `HUR`), wird er uebernommen.
  const upper = value.trim().toUpperCase();
  return /^[A-Z0-9]{1,3}$/.test(upper) ? upper : DEFAULT_UNIT_CODE;
}

/**
 * Extraktionsergebnis + Profil -> **Formularwerte** (Spec 11).
 *
 * Dieselbe Normalisierung wie `fileToDraft`, nur eine Stufe frueher: Was
 * herauskommt, ist die Vorbelegung des Review-Formulars und noch kein Draft.
 *
 * **Warum das Review nicht direkt auf `fileToDraft` aufsetzt.** Sobald der
 * Nutzer ein Feld angefasst hat, sind es *seine* Eingaben und nicht mehr die
 * Extraktion. Sie laufen deshalb beim Bestaetigen durch **dieselbe Bahn wie
 * das Formular** (`formToDraft` -> `invoiceDraftSchema` -> Steuer-Engine,
 * server-seitig neu gerechnet). Ein zweiter Weg in den Draft waere ein zweiter
 * Ort, an dem Betraege entstehen koennen — genau das schliesst
 * `rules/invoicing.md` aus.
 *
 * Der Datei-Adapter bestimmt damit, **was ankommt**; wie daraus eine Rechnung
 * wird, entscheidet unveraendert die Formular-Bahn.
 *
 * Zwei Felder werden bewusst umgeschrieben statt durchgereicht:
 *
 *  - **Datum** wird nach ISO normalisiert, weil das Formularfeld ein
 *    `<input type="date">` ist. Ein nicht lesbares Datum ergibt einen leeren
 *    Wert — das Feld ist dann sichtbar leer statt stillschweigend falsch, und
 *    `field_confidence` hat es ohnehin markiert.
 *  - **Zahlen** verlieren Waehrungs- und Prozentzeichen, weil `formToDraft`
 *    sie sonst nicht parst. „ca. 100" bleibt dagegen stehen: Der Nutzer soll
 *    im Feld sehen, was im Dokument stand.
 */
export function extractionToFormInput(
  extraction: ExtractionResult,
  profile: Tables<"profiles">,
): FormInvoiceInput {
  const smallBusiness = profile.is_small_business;

  return {
    issueDate: readDate(extraction.issueDate) ?? "",
    serviceDate: readDate(extraction.serviceDate) ?? "",
    buyerReference: nullIfBlank(extraction.buyerReference) ?? "",
    notes: nullIfBlank(extraction.notes) ?? "",
    buyerName: nullIfBlank(extraction.buyer.name) ?? "",
    buyerAddressLine1: nullIfBlank(extraction.buyer.addressLine1) ?? "",
    buyerAddressLine2: nullIfBlank(extraction.buyer.addressLine2) ?? "",
    buyerPostalCode: nullIfBlank(extraction.buyer.postalCode) ?? "",
    buyerCity: nullIfBlank(extraction.buyer.city) ?? "",
    buyerCountryCode: (nullIfBlank(extraction.buyer.countryCode) ?? "DE")
      .toUpperCase()
      .slice(0, 2),
    buyerVatId: nullIfBlank(extraction.buyer.vatId) ?? "",
    buyerEmail: nullIfBlank(extraction.buyer.email) ?? "",
    // Siehe `fileToDraft`: Der Ausgabepfad steht in keiner hochgeladenen Datei.
    outputMode: "erechnung",
    lines: extraction.lines.map((line) => ({
      description: line.description.trim(),
      quantity: toDecimal(line.quantity),
      unitPrice: toDecimal(line.unitPrice),
      // Beim Kleinunternehmer entscheidet das Profil, nicht das Dokument
      // (guidelines 019a) — dieselbe Ableitung wie in `fileToDraft`.
      taxRate: smallBusiness ? "0" : toDecimal(line.taxRate),
      unitCode: toUnitCode(line.unitCode),
    })),
  };
}

/**
 * Extraktionsergebnis + Profil -> `InvoiceDraft`.
 *
 * Rueckgabetyp `unknown` wie beim Formular-Adapter: Was hier herauskommt, ist
 * ein *Kandidat*. Erst `invoiceDraftSchema.safeParse` macht daraus einen
 * `InvoiceDraft` — und genau diese Reihenfolge verhindert, dass unvalidierte
 * Modellausgabe als geprueftes Objekt weitergereicht wird.
 */
export function fileToDraft(
  extraction: ExtractionResult,
  profile: Tables<"profiles">,
): unknown {
  const smallBusiness = profile.is_small_business;
  // guidelines 019a — dieselbe Ableitung wie im Formular: aus dem **Profil**,
  // nie aus dem Dokument. Sonst entschiede eine hochgeladene Datei darueber,
  // ob auf der eigenen Rechnung Umsatzsteuer ausgewiesen wird.
  const taxCategory: TaxCategory = smallBusiness ? SMALL_BUSINESS_CATEGORY : "S";

  return {
    documentType: 380,
    currency: "EUR",
    // Ein unlesbares Datum wird roh durchgereicht, ein fehlendes auf heute
    // gesetzt — der Entwurf entsteht heute, und der Nutzer korrigiert im
    // Review. Ein leeres Pflichtfeld waere hier nur eine Fehlermeldung ohne
    // Hinweis darauf, was gemeint war.
    issueDate:
      readDate(extraction.issueDate) ?? nullIfBlank(extraction.issueDate) ?? todayIso(),
    serviceDate: readDate(extraction.serviceDate) ?? nullIfBlank(extraction.serviceDate),
    buyerReference: nullIfBlank(extraction.buyerReference),
    notes: nullIfBlank(extraction.notes),
    // Eine Vorgaengerrechnung entsteht nur im Storno-Pfad (Spec 08), nie aus
    // einem Import.
    precedingInvoice: null,
    seller: sellerFromProfile(profile),
    buyer: {
      name: nullIfBlank(extraction.buyer.name) ?? "",
      addressLine1: nullIfBlank(extraction.buyer.addressLine1),
      addressLine2: nullIfBlank(extraction.buyer.addressLine2),
      postalCode: nullIfBlank(extraction.buyer.postalCode),
      city: nullIfBlank(extraction.buyer.city),
      countryCode: (nullIfBlank(extraction.buyer.countryCode) ?? "DE")
        .toUpperCase()
        .slice(0, 2),
      vatId: nullIfBlank(extraction.buyer.vatId),
      email: nullIfBlank(extraction.buyer.email),
    },
    lines: extraction.lines.map((line) => ({
      description: line.description.trim(),
      quantity: toDecimal(line.quantity),
      unitPrice: toDecimal(line.unitPrice),
      taxRate: smallBusiness ? "0" : toDecimal(line.taxRate),
      taxCategory,
      unitCode: toUnitCode(line.unitCode),
    })),
    smallBusiness: {
      active: smallBusiness,
      note: smallBusiness ? nullIfBlank(profile.small_business_note) : null,
    },
    // Spec 13: Ein Import liefert nie den Ausgabepfad — er steht in keiner
    // hochgeladenen Datei und waere aus ihr auch nicht erschliessbar. Der
    // Regelfall gilt, und der Nutzer kann ihn im Review (Spec 11) noch aendern,
    // solange der Beleg ein Entwurf ist.
    outputMode: "erechnung",
  } satisfies Record<keyof InvoiceDraft, unknown>;
}
