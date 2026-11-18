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
import { todayIso } from "@/lib/invoice/format";

/**
 * `InvoiceDraft` — die einzige normalisierte Zwischenform (guidelines 002,
 * rules/invoicing.md).
 *
 * Jede Eingabequelle (Formular heute, Datei-Import in Spec 10/11, CRM spaeter)
 * liefert ueber ihren Adapter genau dieses Objekt. Der Generator in Spec 06
 * kennt ausschliesslich `InvoiceDraft` — er weiss nicht, woher die Daten kommen.
 *
 * Zwei Trennungen sind hier bewusst gezogen:
 *
 *  1. **Eingaben vs. Rechenergebnisse.** Der Draft enthaelt *keine* Summen.
 *     Betraege entstehen ausschliesslich in `src/lib/invoice/tax` und werden
 *     als separates `InvoiceTotals` gefuehrt. Ein Adapter (und erst recht ein
 *     LLM) kann damit gar keine Summe "mitliefern", die dann geglaubt wuerde.
 *  2. **Betraege als String.** Menge, Einzelpreis und Steuersatz reisen als
 *     Dezimal-String, nicht als `number` — ein `number` haette den Wert schon
 *     beim Parsen verfaelscht. Die deutsche Eingabeschreibweise normalisiert
 *     der Adapter, nicht dieses Schema.
 */

const decimalString = z
  .string()
  .regex(DECIMAL_STRING, "Betrag hat kein gültiges Zahlenformat");

/**
 * Wertepruefung auf einem Dezimal-String, die **nie wirft**.
 *
 * zod v4 fuehrt alle Checks einer Kette aus, auch nachdem der Regex davor
 * fehlgeschlagen ist. Eine Verfeinerung, die `toDecimal` direkt aufruft, reisst
 * deshalb bei einer Eingabe wie "keineZahl" den ganzen Request ab, statt eine
 * Feldmeldung zu erzeugen. Ist der Wert kein Dezimalstring, meldet das bereits
 * der Regex — diese Pruefung haelt sich dann heraus.
 */
function decimalCheck(test: (value: Decimal) => boolean): (value: string) => boolean {
  return (value) => (isDecimalString(value) ? test(toDecimal(value)) : true);
}

/**
 * Ein Geldbetrag: Format **und** Wertebereich.
 *
 * Die Bereichspruefung gehoert hierher und nicht in die Engine — die Engine
 * rechnet, sie beurteilt nicht. Ohne sie liefe ein zu grosser Wert bis in den
 * `numeric field overflow` von Postgres (siehe `MAX_AMOUNT`).
 */
const amountString = decimalString.refine(
  decimalCheck(isAmountInRange),
  `Betrag liegt außerhalb des zulässigen Bereichs (max. ${MAX_AMOUNT})`,
);

/**
 * BT-146 Netto-Einzelpreis. Nie negativ — **BR-27** verbietet das ausdruecklich.
 *
 * Der Storno kehrt deshalb die *Menge* um, nicht den Preis (`storno.ts`); ein
 * negativer Einzelpreis waere ein sicherer Validierungsfehler im KoSIT-Lauf.
 */
const unitPriceString = amountString.refine(
  decimalCheck((value) => !value.isNegative()),
  "Einzelpreis darf nicht negativ sein (BR-27)",
);

/** BT-129 Menge. Negativ nur im Storno — das prueft `invoiceDraftSchema`. */
const quantityString = decimalString.refine(
  decimalCheck(isQuantityInRange),
  `Menge liegt außerhalb des zulässigen Bereichs (max. ${MAX_QUANTITY})`,
);

/**
 * BT-152 Steuersatz in Prozent.
 *
 * Bewusst ein *Bereich* und keine Liste aus 0/7/19: Ermaessigte Sonderfaelle und
 * spaetere EU-Saetze sollen nicht an einer Aufzaehlung scheitern. Was fachlich
 * wirklich haelt, ist die Kopplung an die Kategorie (BR-S-05, siehe unten) —
 * nicht eine Liste erlaubter Zahlen.
 */
const taxRateString = decimalString.refine(
  decimalCheck((rate) => !rate.isNegative() && rate.lessThanOrEqualTo(100)),
  "Steuersatz muss zwischen 0 und 100 % liegen",
);

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Existiert dieses Datum im Kalender?
 *
 * Bewusst von Hand statt ueber `Date.parse`: Das nimmt `2026-02-31` klaglos an
 * (V8 faellt dort auf die Legacy-Parsroutine zurueck), und der Fehler faellt
 * dann erst Postgres auf — als Meldung ohne Feldbezug.
 */
export function isRealCalendarDate(iso: string): boolean {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));

  if (month < 1 || month > 12 || day < 1) return false;

  const maxDay = month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1];
  return day <= maxDay;
}

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Datum muss im Format JJJJ-MM-TT vorliegen")
  .refine(isRealCalendarDate, "Dieses Datum gibt es nicht");

/** Aeusserer Rahmen fuer jedes Datum im Beleg — deckt sich mit dem DB-Check. */
export const boundedIsoDate = isoDate.refine((v) => {
  const year = Number(v.slice(0, 4));
  return year >= 2000 && year < 2100;
}, "Datum liegt außerhalb des zulässigen Zeitraums");

/** Wie viele Jahre zurueck bzw. voraus ein Rechnungsdatum liegen darf. */
const ISSUE_DATE_YEARS_BACK = 10;
const ISSUE_DATE_YEARS_AHEAD = 1;

/**
 * BT-2 Rechnungsdatum — enger gefasst als jedes andere Datum.
 *
 * Grund ist nicht Pedanterie, sondern guidelines 013: Aus diesem Datum leitet
 * sich das **Jahr des Nummernkreises** ab. Ein vertipptes "0202" oder "9999"
 * eroeffnet sonst einen eigenen Zaehler in einem Jahr, das es nicht gibt — und
 * die Zeile ist nach dem Finalisieren unveraenderbar.
 */
export const issueDateSchema = boundedIsoDate.refine((v) => {
  const currentYear = Number(todayIso().slice(0, 4));
  const year = Number(v.slice(0, 4));
  return (
    year >= currentYear - ISSUE_DATE_YEARS_BACK &&
    year <= currentYear + ISSUE_DATE_YEARS_AHEAD
  );
}, "Rechnungsdatum liegt zu weit in der Vergangenheit oder Zukunft");

/**
 * BT-72 Leistungsdatum.
 *
 * Nach hinten offener als BT-2 — eine nachberechnete Leistung kann aelter sein
 * als das Fenster des Nummernkreises. Nach vorn gilt dieselbe Grenze: Eine
 * Leistung, die weiter als ein Jahr in der Zukunft liegt, ist ein Tippfehler.
 */
const serviceDateSchema = boundedIsoDate.refine((v) => {
  const currentYear = Number(todayIso().slice(0, 4));
  return Number(v.slice(0, 4)) <= currentYear + ISSUE_DATE_YEARS_AHEAD;
}, "Leistungsdatum liegt zu weit in der Zukunft");

/**
 * Obergrenzen fuer Freitextfelder.
 *
 * Keine Normwerte — EN 16931 schreibt fuer diese Felder keine Laenge vor. Sie
 * sind der Riegel gegen das, was ohne Grenze passiert: Der Text geht
 * ungekuerzt in `wrap()` des PDF-Builders und ins XML, ein Megabyte in BT-22
 * laesst also die Finalisierung stehen. Grosszuegig genug fuer jeden echten
 * Beleg, klein genug, dass daraus keine Last wird.
 */
export const LIMITS = {
  name: 200,
  addressLine: 200,
  postalCode: 20,
  city: 100,
  vatId: 30,
  email: 254,
  buyerReference: 200,
  description: 1000,
  notes: 5000,
  /** Mehr Positionen hat kein Beleg, den diese App erzeugt. */
  lines: 500,
} as const;

/** Optionaler Freitext mit Obergrenze. */
export function boundedText(max: number, label: string) {
  return z.string().max(max, `${label} ist zu lang (max. ${max} Zeichen)`).nullable();
}

/**
 * UNTDID 5305. Die Liste ist die aus BR-DE-16 der KoSIT-Konfiguration und
 * damit weiter als der MVP-Bedarf — Reverse Charge (AE) und
 * innergemeinschaftliche Lieferung (K) kommen spaeter ohne Schema-Umbau dazu.
 * Die *fachliche* Einschraenkung auf S/E macht der Adapter, nicht das Schema.
 */
export const TAX_CATEGORIES = ["S", "Z", "E", "AE", "K", "G", "L", "M"] as const;
export const taxCategorySchema = z.enum(TAX_CATEGORIES);
export type TaxCategory = z.infer<typeof taxCategorySchema>;

/** UN/ECE Rec 20. `C62` = one/piece, der Default fuer Stueckzahlen. */
export const DEFAULT_UNIT_CODE = "C62";

/**
 * Steuerkategorie im Kleinunternehmer-Modus (guidelines 019a).
 *
 * `E` (Exempt from VAT), **nicht** `Z` (Zero rated). Der Unterschied ist keine
 * Geschmacksfrage, sondern vom KoSIT-Validator erzwungen:
 *
 *   BR-E-10  Kategorie `E` **muss** einen Befreiungsgrund (BT-120/BT-121) haben.
 *   BR-Z-10  Kategorie `Z` darf **keinen** Befreiungsgrund haben.
 *
 * § 19 UStG verlangt den Hinweis auf der Rechnung. Ein Beleg mit `Z` koennte
 * ihn im XML gar nicht fuehren — die Kombination "Z + § 19-Hinweis", die
 * Spec 05/06 urspruenglich annahmen, ist nicht validierbar. Belegt durch einen
 * echten Validatorlauf, nicht durch Auslegung.
 */
export const SMALL_BUSINESS_CATEGORY = "E" as const;

/**
 * BR-DE-17 — zugelassene Belegarten. MVP: 380 Rechnung, 384 Storno (Spec 08).
 *
 * `384` ist "Corrected invoice" und steht in der Zulassungsliste von BR-DE-17
 * (abgelesen aus `XRechnung-CII-validation.xsl` der KoSIT-Konfiguration, nicht
 * aus dem Gedaechtnis). Die naheliegende Alternative `381` ("Credit note")
 * waere fachlich eine *Gutschrift* — ein eigener Anspruch des Kaeufers, kein
 * Zurueckziehen des Belegs. Guidelines 010 entscheidet deshalb fuer 384.
 */
export const documentTypeSchema = z.union([z.literal(380), z.literal(384)]);

/**
 * Die beiden Ausgabepfade (Spec 13, guidelines 011/019).
 *
 * Spiegelt den CHECK aus `spec13_invoice_output_mode`. Die Doppelung ist
 * dieselbe wie bei den Betragsgrenzen und ebenso gewollt: Das Schema gibt dem
 * Nutzer die Meldung am Feld, der CHECK bindet auch den Aufrufer, der das
 * Formular nie gesehen hat.
 */
export const OUTPUT_MODES = ["erechnung", "pdf_only"] as const;
export type OutputMode = (typeof OUTPUT_MODES)[number];

/**
 * BT-25/BT-26 — Referenz auf die vorausgegangene Rechnung.
 *
 * In CII `ram:InvoiceReferencedDocument` in der Settlement-Gruppe. Fuer den
 * Storno (Spec 08) ist das die Originalrechnung: Ohne diese Referenz waere der
 * Gegenbeleg maschinell nicht dem Beleg zuzuordnen, den er aufhebt — er saehe
 * aus wie eine Rechnung mit negativen Betraegen ohne Anlass.
 *
 * Das Datum (BT-26) ist optional und wird gefuehrt, weil es die Zuordnung
 * eindeutig macht, wenn ein Empfaenger Nummern mehrerer Lieferanten verwaltet.
 */
export const precedingInvoiceSchema = z.object({
  /** BT-25 Nummer der vorausgegangenen Rechnung. */
  number: z
    .string()
    .min(1, "Nummer der Vorgängerrechnung fehlt")
    .max(LIMITS.name, "Nummer der Vorgängerrechnung ist zu lang"),
  /** BT-26 Datum der vorausgegangenen Rechnung. */
  issueDate: boundedIsoDate.nullable(),
});

/**
 * BT-40/BT-55 Laendercode.
 *
 * Zwei Grossbuchstaben — bewusst ein Muster und keine eingebaute ISO-3166-Liste:
 * Eine Liste im Code veraltet und wuerde ein legitimes Land abweisen, sobald sie
 * einmal nicht nachgezogen wird. Ueber die *Gueltigkeit* des Codes entscheidet
 * der KoSIT-Lauf gegen die normative Codeliste; hier faellt nur heraus, was gar
 * kein Laendercode sein kann ("!!", "12").
 */
const countryCode = z
  .string()
  .regex(/^[A-Z]{2}$/, "Ländercode besteht aus zwei Buchstaben (z. B. DE)");

/**
 * Verkaeuferangaben (BG-4 + BG-6).
 *
 * Im Entwurf stammen sie live aus dem Profil des aktiven Mandanten; beim
 * Finalisieren friert Spec 07 sie als Snapshot ein. Der Draft haelt sie
 * deshalb als Werte, nicht als Referenz — der Generator soll nicht in die
 * Datenbank greifen muessen.
 *
 * Die Felder sind hier nullable, weil ein Entwurf mit unvollstaendigem Profil
 * speicherbar bleiben soll (Readiness-Banner statt Sperre). Die harte
 * Vollstaendigkeitspruefung ist `getProfileReadiness` beim Finalisieren (07)
 * bzw. die Profil-Pflichtfeldpruefung des Generators (06).
 */
export const draftSellerSchema = z.object({
  legalName: boundedText(LIMITS.name, "Firmierung"),
  addressLine1: boundedText(LIMITS.addressLine, "Anschrift"),
  addressLine2: boundedText(LIMITS.addressLine, "Adresszusatz"),
  postalCode: boundedText(LIMITS.postalCode, "Postleitzahl"),
  city: boundedText(LIMITS.city, "Ort"),
  countryCode,
  vatId: boundedText(LIMITS.vatId, "USt-IdNr."),
  taxNumber: boundedText(LIMITS.vatId, "Steuernummer"),
  contactName: boundedText(LIMITS.name, "Ansprechpartner"),
  contactPhone: boundedText(LIMITS.name, "Telefonnummer"),
  contactEmail: boundedText(LIMITS.email, "E-Mail"),
});

/** Erwerber (BG-7 + BG-8). Wird pro Rechnung frei eingegeben, kein CRM im MVP. */
export const draftBuyerSchema = z.object({
  name: z
    .string()
    .min(1, "Name des Rechnungsempfängers fehlt")
    .max(LIMITS.name, `Name ist zu lang (max. ${LIMITS.name} Zeichen)`),
  addressLine1: boundedText(LIMITS.addressLine, "Straße und Hausnummer"),
  addressLine2: boundedText(LIMITS.addressLine, "Adresszusatz"),
  postalCode: boundedText(LIMITS.postalCode, "Postleitzahl"),
  city: boundedText(LIMITS.city, "Ort"),
  countryCode,
  vatId: boundedText(LIMITS.vatId, "USt-IdNr."),
  /**
   * BT-58. Fuer die XRechnung Pflicht — deshalb wird hier auch die *Form*
   * geprueft und nicht nur die Laenge: Eine unbrauchbare Adresse soll im Feld
   * auffallen und nicht erst im KoSIT-Gate beim Finalisieren.
   */
  email: z
    .email("E-Mail-Adresse ist nicht gültig")
    .max(LIMITS.email, "E-Mail-Adresse ist zu lang")
    .nullable(),
});

/** Eine Rechnungsposition (BG-25). Enthaelt Eingaben, kein Positions-Netto. */
export const draftLineSchema = z.object({
  description: z
    .string()
    .min(1, "Beschreibung fehlt")
    .max(LIMITS.description, `Beschreibung ist zu lang (max. ${LIMITS.description} Zeichen)`),
  quantity: quantityString,
  /** BT-146 Netto-Einzelpreis. Netto, nie brutto. */
  unitPrice: unitPriceString,
  /** BT-152 Steuersatz in Prozent, z. B. "19". */
  taxRate: taxRateString,
  taxCategory: taxCategorySchema,
  /** BT-130 */
  unitCode: z
    .string()
    .regex(/^[A-Z0-9]{1,3}$/, "Mengeneinheit muss ein UN/ECE-Rec-20-Code sein"),
});

/**
 * Positionsliste und § 19-Zustand — geteilt mit `QuoteDraft` (Spec 23 A).
 *
 * Gleiche Schemas heisst: `calculateTotals` nimmt einen Angebotsentwurf ohne
 * Umweg an (`TaxRelevantDraft`), und Angebot und Rechnung koennen bei
 * identischen Positionen keine verschiedenen Summen ergeben.
 */
export const draftLinesSchema = z
  .array(draftLineSchema)
  .min(1, "Mindestens eine Position ist erforderlich")
  .max(LIMITS.lines, `Mehr als ${LIMITS.lines} Positionen sind nicht möglich`);

/**
 * guidelines 011/019a. Ist der Modus aktiv, zwingt der Adapter alle Positionen
 * auf `E`/0 % und der Hinweistext nach § 19 UStG wird zur Pflicht — er landet
 * als BT-120 (Befreiungsgrund) im XML.
 */
export const draftSmallBusinessSchema = z.object({
  active: z.boolean(),
  note: boundedText(LIMITS.notes, "Kleinunternehmer-Hinweis"),
});

const invoiceDraftFields = z.object({
  documentType: documentTypeSchema,
  /** rules/invoicing.md: "Waehrung im MVP ausschliesslich EUR." */
  currency: z.literal("EUR"),
  /** BT-2. guidelines 013: das Jahr des Nummernkreises kommt hieraus. */
  issueDate: issueDateSchema,
  /**
   * BT-72 Liefer-/Leistungsdatum.
   *
   * Weiter gefasst als BT-2: Ein Leistungsdatum darf aelter sein als das enge
   * Fenster des Rechnungsdatums (nachberechnete Leistungen), und aus ihm folgt
   * kein Nummernkreis.
   */
  serviceDate: serviceDateSchema.nullable(),
  /** BT-10 Leitweg-ID. Fuer XRechnung Pflicht (BR-DE-15), fuer ZUGFeRD nicht. */
  buyerReference: boundedText(LIMITS.buyerReference, "Leitweg-ID / Käuferreferenz"),
  /** BT-22 Freitext. */
  notes: boundedText(LIMITS.notes, "Bemerkung"),
  /**
   * BT-25/BT-26. Bei einer regulaeren Rechnung `null`; beim Storno (Spec 08)
   * die Originalrechnung. Kein Adapter darf das Feld weglassen — deshalb
   * nullable statt optional.
   */
  precedingInvoice: precedingInvoiceSchema.nullable(),
  seller: draftSellerSchema,
  buyer: draftBuyerSchema,
  lines: draftLinesSchema,
  smallBusiness: draftSmallBusinessSchema,
  /**
   * Spec 13 / guidelines 019 — welcher Ausgabepfad fuer diesen Beleg gilt.
   *
   * Steht im Draft und nicht erst in der Zeile, weil er das **Dokument**
   * bestimmt: `pdf_only` erzeugt ein PDF/A-3b ohne eingebettetes XML und
   * durchlaeuft statt KoSIT das Gate aus veraPDF und Pflichtangaben-Check.
   * Waere er nur eine Spalte, muesste der Generator ihn nachschlagen — und
   * Vorschau und Festschreibung koennten unterschiedliche Dokumente erzeugen.
   *
   * Der Default ist die E-Rechnung: Sie ist der Regelfall, `pdf_only` die
   * bewusste Ausnahme (011).
   */
  outputMode: z.enum(OUTPUT_MODES).default("erechnung"),
});

/**
 * Regeln, die eine einzelne Position nicht selbst pruefen kann, weil sie den
 * Beleg brauchen. Geteilt mit `quoteDraftSchema` — ein Angebot ist dabei immer
 * wie eine regulaere Rechnung (380) zu behandeln.
 */
export function checkDraftLines(
  draft: { documentType: number; lines: DraftLine[] },
  ctx: z.RefinementCtx,
): void {
  draft.lines.forEach((line, index) => {
    // Negative Mengen sind die Form, in der ein Storno entsteht (BR-27 verbietet
    // den negativen Preis, nicht die negative Menge — siehe `storno.ts`). Auf
    // einer regulaeren Rechnung haben sie nichts zu suchen: Dort waeren sie
    // entweder ein Tippfehler oder ein Weg, an der Storno-Kette vorbei einen
    // Gegenbetrag zu buchen.
    // Dieselbe Vorsicht wie bei `decimalCheck`: Ein unlesbarer Wert hat seine
    // Meldung schon, hier darf er nichts mehr ausloesen.
    if (!isDecimalString(line.quantity) || !isDecimalString(line.taxRate)) return;

    if (draft.documentType !== 384 && toDecimal(line.quantity).isNegative()) {
      ctx.addIssue({
        code: "custom",
        path: ["lines", index, "quantity"],
        message: "Menge darf auf einer Rechnung nicht negativ sein",
      });
    }

    // BR-S-05: Zum Regelsatz (`S`) gehoert ein Satz groesser null. Ohne diese
    // Pruefung entsteht ein Entwurf, der sich bis zum KoSIT-Gate der
    // Finalisierung unauffaellig verhaelt und dort mit einer Formatmeldung
    // scheitert, die nicht auf das Feld zeigt.
    if (line.taxCategory === "S" && toDecimal(line.taxRate).isZero()) {
      ctx.addIssue({
        code: "custom",
        path: ["lines", index, "taxRate"],
        message: "Zum Regelsteuersatz gehört ein Satz über 0 % (BR-S-05)",
      });
    }
  });
}

export const invoiceDraftSchema = invoiceDraftFields.superRefine(checkDraftLines);

export type PrecedingInvoice = z.infer<typeof precedingInvoiceSchema>;
export type DraftSeller = z.infer<typeof draftSellerSchema>;
export type DraftBuyer = z.infer<typeof draftBuyerSchema>;
export type DraftLine = z.infer<typeof draftLineSchema>;
export type InvoiceDraft = z.infer<typeof invoiceDraftSchema>;
