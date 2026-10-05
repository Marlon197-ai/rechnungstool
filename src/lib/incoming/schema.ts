import { z } from "zod";

import {
  DECIMAL_STRING,
  MAX_AMOUNT,
  MAX_QUANTITY,
  isAmountInRange,
  isDecimalString,
  isQuantityInRange,
  toDecimal,
  type Decimal,
} from "@/lib/invoice/money";

/**
 * `IncomingInvoice` — die einzige normalisierte Zwischenform der
 * **Eingangs**seite (guidelines 027, CLAUDE.md Kernprinzip 1).
 *
 * Das Gegenstueck zu `InvoiceDraft`, und bewusst **nicht** dasselbe Objekt:
 * Ein Eingangsbeleg hat einen fremden Verkaeufer (`InvoiceDraft` nimmt ihn aus
 * dem eigenen Profil, `sellerFromProfile`), eine fremde Nummer (der
 * File-Adapter der Ausgangsseite verwirft sie absichtlich, guidelines 013) und
 * keinen Finalisierungsschritt. Jede Eingangsquelle — XRechnung CII, XRechnung
 * UBL, ZUGFeRD (18) und PDF ueber das Modell (19) — liefert ueber ihren
 * Adapter genau dieses Objekt.
 *
 * Drei Trennungen sind hier gezogen:
 *
 *  1. **Gelieferte Summen sind Daten, keine Rechenergebnisse.** `InvoiceDraft`
 *     fuehrt gar keine Summen, damit ein Adapter keine mitliefern kann. Hier
 *     ist das Gegenteil noetig: Was der Lieferant ausweist, gehoert zum Beleg
 *     und muss aufbewahrt werden. Es wird aber **nie geglaubt** — Spec 20
 *     rechnet es deterministisch nach und legt die Abweichung als Befund ab.
 *     Deshalb heissen die Felder `documentTotals` und nicht `totals`.
 *  2. **Betraege als Dezimal-String.** Wie auf der Ausgangsseite: Ein `number`
 *     haette den Wert schon beim Parsen verfaelscht, und ein Float-Betrag aus
 *     einem LLM-Output waere genau der Weg, auf dem er hereinkaeme. Das Schema
 *     weist ihn ab, statt ihn zu casten.
 *  3. **Normalisiert, nicht roh.** `ExtractionResult`
 *     (`src/lib/import/extraction.ts`) haelt bewusst rohe Strings — dort ist
 *     „30.07.2026" noch ein Fundstueck. Hier stehen ISO-Daten und
 *     Dezimal-Strings; normalisiert hat der Adapter, genau wie auf der
 *     Ausgangsseite (guidelines 002).
 *
 * Die Business-Terms stammen aus der EN-16931-Fassung der KoSIT-Konfiguration
 * (`tools/bin/kosit/config/EN16931-CII-validation.xsl`) bzw. der CII-Kurz-
 * referenz in `references/format-research.md` §5 — nicht aus dem Gedaechtnis.
 */

/**
 * Obergrenzen. Muster und Begruendung wie `MAX_EXTRACTION_LINES` /
 * `MAX_FIELD_LENGTH` in `src/lib/import/extraction.ts` (Review 29.08.2026, S2):
 * Eine Quelldatei darf 10 MiB gross sein, eine Positionszeile ist ein paar
 * Dutzend Zeichen lang. Ohne Grenze wird aus einem einzigen erlaubten Upload
 * eine Tabellenzeile in vielfacher Groesse der Quelle.
 *
 * Eigene Konstanten und kein Import aus `extraction.ts`: Die dortigen Zahlen
 * begrenzen das **rohe** Extraktionsergebnis der Ausgangsseite. Dass beide
 * heute gleich sind, ist kein Grund, sie aneinanderzubinden.
 */
export const MAX_INCOMING_LINES = 400;
export const MAX_INCOMING_FIELD_LENGTH = 2000;

/** Wie viele Steuergruppen ein Beleg hoechstens fuehrt (BG-23 je Kategorie/Satz). */
export const MAX_TAX_BREAKDOWN_ENTRIES = 32;

/** Wie viele Nachlaesse/Zuschlaege auf Belegebene (BG-20/BG-21) gefuehrt werden. */
export const MAX_DOCUMENT_ALLOWANCE_CHARGES = 32;

/**
 * Feldlaengen, die enger sind als `MAX_INCOMING_FIELD_LENGTH`.
 *
 * Wie in `src/lib/invoice/draft/schema.ts`: keine Normwerte — EN 16931 schreibt
 * fuer diese Felder keine Laenge vor. Sie sind der Riegel gegen das, was ohne
 * Grenze passiert, und grosszuegig genug fuer jeden echten Beleg.
 */
const LIMITS = {
  name: 200,
  addressLine: 200,
  postalCode: 20,
  city: 100,
  vatId: 30,
  /** IBAN ist nach ISO 13616 hoechstens 34 Zeichen lang. */
  iban: 34,
  reference: 200,
  description: 1000,
  exemptionReason: 1000,
} as const;

const decimalString = z
  .string()
  .regex(DECIMAL_STRING, "Betrag hat kein gültiges Zahlenformat");

/**
 * Wertepruefung auf einem Dezimal-String, die **nie wirft** — dieselbe
 * Konstruktion und derselbe Grund wie in `draft/schema.ts`: zod v4 fuehrt alle
 * Checks einer Kette aus, auch nach einem fehlgeschlagenen Regex davor. Ein
 * direkter `toDecimal`-Aufruf risse bei „keineZahl" den ganzen Request ab,
 * statt eine Feldmeldung zu erzeugen.
 */
function decimalCheck(test: (value: Decimal) => boolean): (value: string) => boolean {
  return (value) => (isDecimalString(value) ? test(toDecimal(value)) : true);
}

const amountString = decimalString.refine(
  decimalCheck(isAmountInRange),
  `Betrag liegt außerhalb des zulässigen Bereichs (max. ${MAX_AMOUNT})`,
);

const quantityString = decimalString.refine(
  decimalCheck(isQuantityInRange),
  `Menge liegt außerhalb des zulässigen Bereichs (max. ${MAX_QUANTITY})`,
);

/** BT-119/BT-152 Steuersatz in Prozent. */
const taxRateString = decimalString.refine(
  decimalCheck((rate) => !rate.isNegative() && rate.lessThanOrEqualTo(100)),
  "Steuersatz muss zwischen 0 und 100 % liegen",
);

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Existiert dieses Datum im Kalender? Von Hand statt ueber `Date.parse` — das
 * nimmt `2026-02-31` klaglos an; der Fehler faellt dann erst Postgres auf, als
 * Meldung ohne Feldbezug.
 */
function isRealCalendarDate(iso: string): boolean {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));

  if (month < 1 || month > 12 || day < 1) return false;

  const maxDay = month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1];
  return day <= maxDay;
}

/**
 * Jedes Datum eines Eingangsbelegs.
 *
 * Bewusst weiter gefasst als BT-2 auf der Ausgangsseite: Dort leitet sich das
 * Jahr des Nummernkreises aus dem Rechnungsdatum ab (guidelines 013), hier
 * gibt es keinen Nummernkreis. Was ein Lieferant auf seinen Beleg schreibt,
 * bestimmt er — der aeussere Rahmen deckt sich mit dem DB-Check.
 */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Datum muss im Format JJJJ-MM-TT vorliegen")
  .refine(isRealCalendarDate, "Dieses Datum gibt es nicht")
  .refine((v) => {
    const year = Number(v.slice(0, 4));
    return year >= 2000 && year < 2100;
  }, "Datum liegt außerhalb des zulässigen Zeitraums");

/** Optionaler Freitext mit Obergrenze. */
function boundedText(max: number, label: string) {
  return z.string().max(max, `${label} ist zu lang (max. ${max} Zeichen)`).nullable();
}

/**
 * Woher der Beleg kommt. Die Quelle entscheidet, wie belastbar die Werte sind:
 * `xrechnung_cii`/`xrechnung_ubl`/`zugferd` sind deterministisch geparst (18),
 * `pdf_llm` ist gelesen und geschaetzt (19) — und wird deshalb im Review
 * anders behandelt.
 */
export const INCOMING_SOURCES = [
  "xrechnung_cii",
  "xrechnung_ubl",
  "zugferd",
  "pdf_llm",
] as const;
export const incomingSourceSchema = z.enum(INCOMING_SOURCES);
export type IncomingSource = (typeof INCOMING_SOURCES)[number];

/**
 * BT-3 Belegart (UNTDID 1001).
 *
 * Weiter als auf der Ausgangsseite (dort nur 380/384, BR-DE-17): Als
 * **Empfaenger** hat man nicht in der Hand, was der Lieferant schickt, und
 * eine Gutschrift (381) ist ein voellig normaler Eingangsbeleg. 384 ist die
 * korrigierte Rechnung.
 */
export const INCOMING_DOCUMENT_TYPES = [380, 381, 384] as const;
export const incomingDocumentTypeSchema = z.union([
  z.literal(380),
  z.literal(381),
  z.literal(384),
]);

/** UNTDID 5305, Liste wie auf der Ausgangsseite (BR-DE-16). */
export const INCOMING_TAX_CATEGORIES = ["S", "Z", "E", "AE", "K", "G", "L", "M"] as const;
export const incomingTaxCategorySchema = z.enum(INCOMING_TAX_CATEGORIES);

const countryCode = z
  .string()
  .regex(/^[A-Z]{2}$/, "Ländercode besteht aus zwei Buchstaben (z. B. DE)");

/**
 * Der Lieferant (BG-4 auf dem Eingangsbeleg — aus unserer Sicht der Verkaeufer).
 *
 * Alles ausser dem Namen ist nullable: Ein eingelesener Beleg kann
 * unvollstaendig sein, und **das ist ein Befund, kein Parse-Fehler**
 * (Spec 20, `missing_field`). Wuerde das Schema hier Pflichtfelder erzwingen,
 * liesse sich ein fehlerhafter Eingangsbeleg gar nicht erst ablegen — und
 * genau er ist der, den der Nutzer sehen muss.
 */
export const incomingSupplierSchema = z.object({
  /** BT-27 Seller name — BR-06: ohne ihn ist es keine Rechnung. */
  name: z
    .string()
    .min(1, "Name des Lieferanten fehlt")
    .max(LIMITS.name, `Name ist zu lang (max. ${LIMITS.name} Zeichen)`),
  addressLine1: boundedText(LIMITS.addressLine, "Straße und Hausnummer"),
  addressLine2: boundedText(LIMITS.addressLine, "Adresszusatz"),
  postalCode: boundedText(LIMITS.postalCode, "Postleitzahl"),
  city: boundedText(LIMITS.city, "Ort"),
  countryCode: countryCode.nullable(),
  /** BT-31 Seller VAT identifier. */
  vatId: boundedText(LIMITS.vatId, "USt-IdNr."),
  /** BT-32 Seller tax registration identifier. */
  taxNumber: boundedText(LIMITS.vatId, "Steuernummer"),
  /**
   * BT-84 Payment account identifier. Steht am Lieferanten und nicht am Beleg,
   * weil Spec 21/22 ihn dort brauchen — und weil eine wechselnde IBAN bei
   * gleichem Lieferanten genau das Signal ist, auf das eine Eingangs-
   * rechnungspruefung schaut.
   */
  iban: boundedText(LIMITS.iban, "IBAN"),
});

/**
 * Der Rechnungsempfaenger (BG-7) — aus unserer Sicht **wir**.
 *
 * Er wird nicht uebernommen, sondern geprueft (Spec 20): § 14 Abs. 4 Nr. 1
 * UStG verlangt Name und Anschrift auch des Leistungsempfaengers, und eine
 * Rechnung an eine andere Firma ist kein Beleg fuer den Vorsteuerabzug dieses
 * Mandanten (`buyer_not_own_company`). Alles nullable aus demselben Grund wie
 * beim Lieferanten: Eine Luecke ist ein Befund, kein Parse-Fehler.
 */
export const incomingBuyerSchema = z.object({
  /** BT-44 Buyer name. */
  name: boundedText(LIMITS.name, "Name des Empfängers"),
  addressLine1: boundedText(LIMITS.addressLine, "Straße des Empfängers"),
  addressLine2: boundedText(LIMITS.addressLine, "Adresszusatz des Empfängers"),
  postalCode: boundedText(LIMITS.postalCode, "Postleitzahl des Empfängers"),
  city: boundedText(LIMITS.city, "Ort des Empfängers"),
  countryCode: countryCode.nullable(),
  /** BT-48 Buyer VAT identifier. */
  vatId: boundedText(LIMITS.vatId, "USt-IdNr. des Empfängers"),
});

/** Eine Position des Eingangsbelegs (BG-25). */
export const incomingLineSchema = z.object({
  /** BT-126 LineID. Fortlaufend ab 1, vom Adapter vergeben. */
  position: z.int().min(1).max(MAX_INCOMING_LINES),
  /**
   * BT-155 Item Seller's identifier — die Artikelnummer des Lieferanten.
   * Anker des Positionsabgleichs gegen die Bestellung (Spec 21). `default(null)`:
   * Quellen, die sie nicht kennen (19, LLM), muessen sie nicht liefern.
   */
  articleNumber: boundedText(LIMITS.reference, "Artikelnummer").default(null),
  /**
   * BT-132 Referenced purchase order line reference — auf welche
   * Bestellposition sich die Position bezieht. Der schaerfste Anker des
   * Positionsabgleichs (Spec 21), wenn der Lieferant ihn setzt.
   */
  orderLineReference: boundedText(LIMITS.reference, "Bestellposition").default(null),
  /** BT-153 Item name. */
  description: z
    .string()
    .min(1, "Beschreibung fehlt")
    .max(LIMITS.description, `Beschreibung ist zu lang (max. ${LIMITS.description} Zeichen)`),
  /** BT-129 Invoiced quantity. Negativ moeglich — eine Gutschriftposition. */
  quantity: quantityString.nullable(),
  /** BT-130 Unit of measure code (UN/ECE Rec 20). */
  unitCode: z
    .string()
    .regex(/^[A-Z0-9]{1,3}$/, "Mengeneinheit muss ein UN/ECE-Rec-20-Code sein")
    .nullable(),
  /** BT-146 Item net price. */
  unitPrice: amountString.nullable(),
  /**
   * BT-149 Item price base quantity — „Preis je 100 Stueck". Fehlt sie, gilt 1.
   * Ohne sie waere jede Position mit Staffelpreis ein falscher Rechenbefund.
   */
  priceBaseQuantity: quantityString.nullable(),
  /** Summe der Positions-Nachlaesse (BG-27, Σ BT-136), wie geliefert. */
  allowanceTotal: amountString.nullable(),
  /** Summe der Positions-Zuschlaege (BG-28, Σ BT-141), wie geliefert. */
  chargeTotal: amountString.nullable(),
  /** BT-152 Invoiced item VAT rate. */
  taxRate: taxRateString.nullable(),
  /** BT-151 Invoiced item VAT category code. */
  taxCategory: incomingTaxCategorySchema.nullable(),
  /**
   * BT-131 Invoice line net amount — **wie geliefert**, nicht nachgerechnet.
   * Spec 20 vergleicht ihn gegen `quantity × unitPrice` und legt die Abweichung
   * als `calc_mismatch` ab.
   */
  lineNet: amountString.nullable(),
});

/** Eine Steuergruppe der Aufschluesselung (BG-23). */
export const incomingTaxBreakdownEntrySchema = z.object({
  /** BT-118 VAT category code. */
  category: incomingTaxCategorySchema,
  /** BT-119 VAT category rate. */
  rate: taxRateString.nullable(),
  /** BT-116 VAT category taxable amount. */
  basisAmount: amountString.nullable(),
  /** BT-117 VAT category tax amount. */
  taxAmount: amountString.nullable(),
  /** BT-120 VAT exemption reason text. */
  exemptionReason: boundedText(LIMITS.exemptionReason, "Befreiungsgrund"),
});

/**
 * Ein Nachlass oder Zuschlag auf Belegebene (BG-20/BG-21).
 *
 * Steht als Liste und nicht nur als Summe (BT-107/BT-108), weil er einer
 * Steuergruppe zugeordnet ist (BT-95/BT-102) und deren Basis veraendert
 * (BT-116). Mit der Summe allein liesse sich BR-CO-13 pruefen, die
 * Gruppenbasis aber nicht.
 */
export const incomingDocumentAllowanceChargeSchema = z.object({
  kind: z.enum(["allowance", "charge"]),
  /** BT-92 / BT-99 */
  amount: amountString,
  /** BT-95 / BT-102 */
  category: incomingTaxCategorySchema.nullable(),
  /** BT-96 / BT-103 */
  rate: taxRateString.nullable(),
});

/**
 * Die im Dokument **ausgewiesenen** Summen (BG-22).
 *
 * Kein LLM rechnet, und kein Lieferant rechnet fuer uns: Diese Werte werden
 * gelesen und aufbewahrt, weil sie Bestandteil des Belegs sind — die
 * verbindliche Zahl entsteht in Spec 20 deterministisch aus den Positionen.
 */
export const incomingDocumentTotalsSchema = z.object({
  /** BT-106 Sum of Invoice line net amount. */
  lineTotal: amountString.nullable(),
  /** BT-107 Sum of allowances on document level. */
  allowanceTotal: amountString.nullable(),
  /** BT-108 Sum of charges on document level. */
  chargeTotal: amountString.nullable(),
  /** BT-109 Invoice total amount without VAT. */
  taxBasisTotal: amountString.nullable(),
  /** BT-110 Invoice total VAT amount. */
  taxTotal: amountString.nullable(),
  /** BT-112 Invoice total amount with VAT. */
  grandTotal: amountString.nullable(),
  /** BT-113 Paid amount (Vorauszahlung). */
  prepaidAmount: amountString.nullable(),
  /** BT-114 Rounding amount. */
  roundingAmount: amountString.nullable(),
  /** BT-115 Amount due for payment. */
  duePayable: amountString.nullable(),
});

/**
 * Leistungszeitraum (BG-14, BT-73/BT-74).
 *
 * Auf der Ausgangsseite fuehrt der Draft nur BT-72 (ein Datum) — im Eingang
 * kommen Zeitraeume real vor (Wartungsvertrag, Abrechnungsmonat), und sie
 * entscheiden die Periodenzuordnung beim DATEV-Export (22).
 */
export const incomingServicePeriodSchema = z
  .object({
    start: isoDate,
    end: isoDate,
  })
  .refine((p) => p.start <= p.end, {
    message: "Der Leistungszeitraum endet vor seinem Beginn",
    path: ["end"],
  });

export const incomingInvoiceSchema = z
  .object({
    source: incomingSourceSchema,
    /** BT-3 */
    documentType: incomingDocumentTypeSchema,
    /** rules/invoicing.md: „Waehrung im MVP ausschliesslich EUR." (BT-5) */
    currency: z.literal("EUR", "Nur Rechnungen in EUR werden verarbeitet"),
    /**
     * BT-1 Invoice number — die Nummer **des Lieferanten**. Anders als im
     * File-Adapter der Ausgangsseite wird sie hier gefuehrt und nicht
     * verworfen: Sie ist zusammen mit dem Lieferanten der fachliche
     * Duplikatschluessel (Spec 20).
     */
    externalNumber: z
      .string()
      .min(1, "Rechnungsnummer des Lieferanten fehlt")
      .max(LIMITS.reference, "Rechnungsnummer ist zu lang")
      // Nullable seit Spec 20: Ein Beleg ohne Nummer muss ablegbar sein, damit
      // er als Pflichtangaben-Befund sichtbar wird — sonst verschwaende er
      // schon beim Einlesen (19, LLM-Quelle). Fuer XML ist BT-1 ohnehin Pflicht.
      .nullable(),
    /** BT-2 Invoice issue date. Nullable aus demselben Grund wie die Nummer. */
    issueDate: isoDate.nullable(),
    /** BT-72 Actual delivery date. */
    serviceDate: isoDate.nullable(),
    /** BG-14 Invoicing period. Entweder Datum oder Zeitraum, oder keins von beiden. */
    servicePeriod: incomingServicePeriodSchema.nullable(),
    /** BT-10 Buyer reference — unsere Leitweg-ID bzw. Kostenstelle. */
    buyerReference: boundedText(LIMITS.reference, "Käuferreferenz"),
    /** BT-13 Purchase order reference — der Anker des Bestellabgleichs (21). */
    purchaseOrderReference: boundedText(LIMITS.reference, "Bestellnummer"),
    supplier: incomingSupplierSchema,
    buyer: incomingBuyerSchema,
    lines: z
      .array(incomingLineSchema)
      .max(
        MAX_INCOMING_LINES,
        `Mehr als ${MAX_INCOMING_LINES} Positionen werden nicht verarbeitet`,
      ),
    taxBreakdown: z
      .array(incomingTaxBreakdownEntrySchema)
      .max(MAX_TAX_BREAKDOWN_ENTRIES, "Zu viele Steuergruppen"),
    documentAllowanceCharges: z
      .array(incomingDocumentAllowanceChargeSchema)
      .max(MAX_DOCUMENT_ALLOWANCE_CHARGES, "Zu viele Nachlässe oder Zuschläge"),
    documentTotals: incomingDocumentTotalsSchema,
  })
  .refine((invoice) => !(invoice.serviceDate !== null && invoice.servicePeriod !== null), {
    message: "Leistungsdatum und Leistungszeitraum schließen einander aus",
    path: ["servicePeriod"],
  })
  .refine(
    (invoice) =>
      invoice.lines.every((line, index) => line.position === index + 1),
    {
      message: "Positionsnummern müssen lückenlos bei 1 beginnen",
      path: ["lines"],
    },
  );

export type IncomingSupplier = z.infer<typeof incomingSupplierSchema>;
export type IncomingBuyer = z.infer<typeof incomingBuyerSchema>;
export type IncomingDocumentAllowanceCharge = z.infer<
  typeof incomingDocumentAllowanceChargeSchema
>;
export type IncomingLine = z.infer<typeof incomingLineSchema>;
export type IncomingTaxBreakdownEntry = z.infer<typeof incomingTaxBreakdownEntrySchema>;
export type IncomingDocumentTotals = z.infer<typeof incomingDocumentTotalsSchema>;
export type IncomingInvoice = z.infer<typeof incomingInvoiceSchema>;

/**
 * Die Statusmaschine, einmal aufgeschrieben.
 *
 * Spiegelt `public.incoming_invoice_status` und den Uebergangs-Trigger aus
 * `spec17_incoming_invoices`. Die Doppelung ist dieselbe wie bei den
 * Betragsgrenzen und ebenso gewollt: Die Datenbank bindet auch den Aufrufer,
 * der diesen Code nie gesehen hat.
 */
export const INCOMING_STATUSES = [
  "received",
  "extracted",
  "checked",
  "needs_review",
  "approved",
  "exported",
  "rejected",
] as const;
export type IncomingStatus = (typeof INCOMING_STATUSES)[number];

/** Befundarten (Spec 20/21). Der Befund selbst traegt nie einen Betrag. */
export const INCOMING_FINDING_TYPES = [
  "duplicate",
  "missing_field",
  "calc_mismatch",
  "po_mismatch",
  "validation",
  "supplier_mismatch",
] as const;
export type IncomingFindingType = (typeof INCOMING_FINDING_TYPES)[number];

export const INCOMING_FINDING_SEVERITIES = ["error", "warning", "info"] as const;
export type IncomingFindingSeverity = (typeof INCOMING_FINDING_SEVERITIES)[number];

/**
 * Normalisierte Rechnungsnummer fuer die Duplikatpruefung (Spec 20).
 *
 * „RE 2026-0815", „re-2026/0815" und „RE20260815" sind derselbe Beleg, wenn
 * derselbe Lieferant sie schickt. Die Normalisierung entfernt alles, was keine
 * Ziffer und kein Buchstabe ist, und faltet auf Grossbuchstaben.
 *
 * Steht hier und nicht erst in 20, weil die **Spalte**
 * `incoming_invoices.external_number_normalized` schon in 17 angelegt wird —
 * und eine Spalte ohne die zugehoerige Funktion waere eine Einladung, sie
 * unterschiedlich zu befuellen.
 */
export function normalizeExternalNumber(value: string): string {
  return value.replace(/[^0-9a-zA-Z]/g, "").toUpperCase();
}

/**
 * Schluessel eines Lieferanten innerhalb eines Mandanten.
 *
 * Kette: USt-IdNr. → Steuernummer → IBAN → Firmierung. Die ersten drei sind
 * Merkmale, die der Lieferant nicht beliebig variiert; der Name ist es nicht,
 * steht aber am Ende, damit **jeder** Beleg einen Schluessel bekommt. Genau das
 * verlangt `suppliers.supplier_key` — die Spalte ist `not null` und traegt den
 * Unique-Index `(organization_id, supplier_key)` (Spec 17).
 *
 * Die IBAN-Stufe kam mit Spec 18 dazu (Entscheidung 20.09.2026): Ein
 * eingehender Beleg ohne beide Steuermerkmale ist haeufig genug, und die IBAN
 * identifiziert den Zahlungsempfaenger schaerfer als eine Firmierung, die sich
 * in jedem Tippfehler aufspaltet. Sie steht aber **hinter** den Steuermerkmalen,
 * weil eine wechselnde IBAN bei gleichem Lieferanten fachlich ein Warnsignal
 * ist (Spec 21) und kein Identitaetswechsel.
 *
 * **Normalisiert wird je Stufe unterschiedlich**, weil die Merkmale
 * unterschiedlich geschrieben werden:
 *   - USt-IdNr. und IBAN: alles ausser Ziffern und Buchstaben faellt weg
 *     („DE 123 456 789" und „DE123456789" sind derselbe Lieferant).
 *   - Steuernummer: **nur Ziffern** — die Trennzeichen sind je Bundesland
 *     anders gesetzt („013/815/08151", „013 815 08151").
 *   - Name: Leerraum gefaltet, sonst unveraendert uebernommen.
 *
 * Ein Praefix je Stufe braucht es nicht: Eine auf Alphanumerik reduzierte
 * USt-IdNr. ist elf bis vierzehn Zeichen mit fuehrendem Laendercode, eine
 * Steuernummer sind reine Ziffern, eine IBAN ist bis zu 34 Zeichen lang. Die
 * Wertebereiche ueberschneiden sich nicht.
 */
export function supplierKey(supplier: IncomingSupplier): string {
  const vatId = alphanumeric(supplier.vatId);
  if (vatId) return vatId;

  const taxNumber = supplier.taxNumber?.replace(/\D/g, "") ?? "";
  if (taxNumber) return taxNumber;

  const iban = alphanumeric(supplier.iban);
  if (iban) return iban;

  return supplierNameKey(supplier.name);
}

/** Letzte Stufe von `supplierKey`: der Name, Leerraum gefaltet, Grossbuchstaben. */
export function supplierNameKey(name: string): string {
  return name.replace(/\s+/g, " ").trim().toUpperCase();
}

/** Ziffern und Buchstaben, auf Grossbuchstaben gefaltet. Leerstring = kein Wert. */
export function alphanumeric(value: string | null): string {
  return (value ?? "").replace(/[^0-9a-zA-Z]/g, "").toUpperCase();
}
