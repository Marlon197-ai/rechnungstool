import { z } from "zod";

import {
  draftSellerSchema,
  invoiceDraftSchema,
  type InvoiceDraft,
} from "@/lib/invoice/draft/schema";
import { toDecimal } from "@/lib/invoice/money";
import { formatDate } from "@/lib/invoice/format";
import type { Tables } from "@/lib/supabase/types";

/**
 * Storno-Builder (Spec 08, guidelines 010).
 *
 * Aus einer finalisierten Rechnung entsteht hier der **Entwurf des
 * Gegenbelegs** — und sonst nichts. Keine Persistenz, kein Nummernkreis, keine
 * Formaterzeugung, kein DB-Zugriff. Damit gilt fuer den Storno dieselbe Regel
 * wie fuer jede andere Eingabequelle: Er liefert ein `InvoiceDraft`, und nur
 * dieses geht in den Generator (rules/invoicing.md).
 *
 * ## Warum hier nichts gerechnet wird
 *
 * Die einzige Operation auf Geld ist ein **Vorzeichenwechsel an der Menge**.
 * Alle Betraege entstehen anschliessend in der Steuer-Engine aus demselben Code
 * wie beim Original. Das ist der Grund, warum der Storno auf den Cent das
 * Spiegelbild ist, ohne dass diese Datei das zusichern muesste:
 *
 *   `roundAmount` rundet mit ROUND_HALF_UP, also *von der Null weg* und damit
 *   vorzeichensymmetrisch. Fuer jeden Wert gilt `round(-x) = -round(x)` — auf
 *   Positions-, Gruppen- und Summenebene gleichermassen (siehe money.ts).
 *
 * Wuerde der Storno stattdessen die fertigen Betraege des Originals negieren,
 * gaebe es zwei Rechenwege fuer denselben Beleg. Genau das soll es nicht geben.
 *
 * ## Warum die Menge negiert wird und nicht der Preis
 *
 * **BR-27** ("The Item net price (BT-146) shall NOT be negative") und BR-28
 * verbieten negative Preise; fuer die Menge (BT-129) gibt es kein solches
 * Verbot. Abgelesen aus `EN16931-CII-validation.xsl` der KoSIT-Konfiguration,
 * gegen die validiert wird — ein negativer Einzelpreis waere ein sicherer
 * Validierungsfehler.
 */

export class StornoBuildError extends Error {}

/**
 * Der Grund (BT-22) — eine Definition fuer alle drei Einstiege.
 *
 * Bis zum Review am 06.08.2026 begrenzte ihn nur der POST-Handler auf 500
 * Zeichen; Vorschau-Route und Vorschau-Seite nahmen ihn ungeprueft (Befund B5).
 * Das hatte zwei Folgen: eine Vorschau, die sich anschliessend nicht
 * festschreiben liess — also genau der WYSIWYG-Bruch, den `reasonStale` im
 * Panel verhindern soll —, und ab 5000 Zeichen ein ZodError aus
 * `invoiceDraftSchema`, den die Vorschau-Route nicht faengt: HTTP 500 statt
 * einer Meldung.
 *
 * Die Laenge orientiert sich daran, was auf dem Blatt noch lesbar umbricht.
 */
export const STORNO_REASON_MAX = 500;

export const stornoReasonSchema = z
  .string()
  .trim()
  .max(STORNO_REASON_MAX, `Der Grund ist zu lang — höchstens ${STORNO_REASON_MAX} Zeichen.`)
  .transform((value) => (value === "" ? null : value))
  .nullable()
  .optional();

/**
 * Den Grund aus einer beliebigen Quelle normalisieren.
 *
 * Gibt entweder den geprueften Text (oder `null`) zurueck oder die Meldung,
 * warum er nicht verwendbar ist — nie eine Ausnahme: Alle drei Aufrufer haben
 * dafuer bereits einen Weg, ein Problem anzuzeigen.
 */
export function parseStornoReason(
  raw: string | null | undefined,
): { ok: true; reason: string | null } | { ok: false; message: string } {
  const parsed = stornoReasonSchema.safeParse(raw ?? undefined);
  return parsed.success
    ? { ok: true, reason: parsed.data ?? null }
    : { ok: false, message: parsed.error.issues[0]?.message ?? "Ungültige Eingabe." };
}

/**
 * Vorzeichenwechsel auf einem Dezimal-String.
 *
 * `-0` wird abgefangen, weil im XML zwar formal zulaessig, aber ein Wert, den
 * kein Empfaenger erwartet.
 *
 * Nachgemessen am 27.08.2026 (Review R3): Der Zweig ist mit der heutigen
 * Geldschicht **unerreichbar**. Decimal fuehrt das Vorzeichen der Null intern
 * weiter — `new Money("0").negated().isNegative()` ist `true` —, gibt es ueber
 * `toString()` aber nie aus. Die Bedingung bleibt als Absicherung stehen, falls
 * `money.ts` einmal auf eine andere Bibliothek wechselt; sie ist nicht das,
 * was die Zusage heute traegt. `tests/storno.test.ts` prueft deshalb die
 * Zusage, nicht diesen Zweig.
 */
function negate(value: string): string {
  const negated = toDecimal(value).negated();
  return negated.isZero() ? "0" : negated.toString();
}

/**
 * Kleinunternehmer-Zustand aus dem Original uebernehmen.
 *
 * Aus der **Zeile des Originals** und nicht aus dem heutigen Profil: Ob zum
 * Zeitpunkt der Originalrechnung § 19 galt, steht in diesem Beleg — nicht in
 * den Stammdaten von heute. Haette der Nutzer den Modus seither umgestellt,
 * wuerde ein Blick ins Profil dem Storno einen anderen Befreiungsgrund (BT-120)
 * geben als dem Original, und das Spiegelbild waere keines mehr.
 *
 * Bis zum Review am 23.08.2026 (Befund N2) las diese Funktion den Zustand
 * stattdessen aus `tax_breakdown` zurueck — sie suchte die Gruppe `E` mit
 * gesetztem Befreiungsgrund. Das war eine Ableitung, wo eine Angabe daneben
 * lag: `is_small_business` und `small_business_note` stehen als Spalten auf
 * demselben unveraenderbaren Beleg, sind also genauso „von damals" und dabei
 * die Quelle, aus der die Aufschluesselung ueberhaupt erst entstand
 * (`exemptionReasonFor` in der Steuer-Engine).
 *
 * Der Unterschied war nicht ausnutzbar — kaeme kein Grund heraus, braeche der
 * Preflight an BR-E-10 bzw. am Pflichtangaben-Check ab. Genau das ist die
 * unangenehme Haelfte: Die Folge waere keine falsche Rechnung, sondern eine
 * dauerhaft **nicht stornierbare**. Damit steht der Zustand jetzt an denselben
 * zwei Spalten wie in `storedToDraft` und `finalizedToDraft` — drei Einstiege,
 * eine Lesart.
 */
function smallBusinessFromOriginal(
  original: Tables<"invoices">,
): InvoiceDraft["smallBusiness"] {
  return {
    active: original.is_small_business,
    note: original.is_small_business ? original.small_business_note : null,
  };
}

/**
 * BT-22 des Storno.
 *
 * Der Verweis auf das Original steht immer drin — auch ohne Grund. Er ist die
 * menschenlesbare Entsprechung zu BT-25 und macht den Beleg fuer sich allein
 * verstaendlich. Ein angegebener Grund kommt dahinter, nicht anstelle.
 */
function stornoNote(originalNumber: string, originalIssueDate: string, reason: string | null): string {
  const base = `Storno zu Rechnung ${originalNumber} vom ${formatDate(originalIssueDate)}.`;
  const trimmed = reason?.trim();
  return trimmed ? `${base} ${trimmed}` : base;
}

export type StornoInput = {
  /** Die finalisierte Originalrechnung. */
  original: Tables<"invoices">;
  /** Ihre Positionen, nach `position` sortiert. */
  items: Tables<"invoice_items">[];
  /** Ausstellungsdatum des Storno — heute, nicht das Datum des Originals. */
  issueDate: string;
  /** Freitext des Nutzers, optional. Landet als Zusatz in BT-22. */
  reason: string | null;
};

/**
 * Original -> Storno-Entwurf.
 *
 * Der Verkaeufer kommt aus dem **Snapshot des Originals**, nicht aus dem
 * heutigen Profil: Der Gegenbeleg muss denselben Aussteller tragen wie der
 * Beleg, den er aufhebt. Hat das Original keinen Snapshot, ist es nicht
 * regulaer finalisiert worden — dann wird geworfen statt still das Profil
 * einzusetzen.
 */
export function buildStornoDraft(input: StornoInput): InvoiceDraft {
  const { original, items, issueDate, reason } = input;

  if (!original.number) {
    throw new StornoBuildError("Die Originalrechnung hat keine Nummer — sie ist nicht finalisiert.");
  }

  const seller = draftSellerSchema.safeParse(original.seller_snapshot);
  if (!seller.success) {
    throw new StornoBuildError(
      "Die Originalrechnung trägt keinen verwertbaren Verkäufer-Snapshot. Ohne ihn lässt sich kein Gegenbeleg mit demselben Aussteller erzeugen.",
    );
  }

  if (items.length === 0) {
    throw new StornoBuildError("Die Originalrechnung hat keine Position.");
  }

  return invoiceDraftSchema.parse({
    documentType: 384,
    currency: original.currency,
    issueDate,
    // Das Leistungsdatum bleibt das des Originals: Storniert wird der Umsatz
    // von damals, nicht einer von heute.
    serviceDate: original.service_date,
    // Die Leitweg-ID gehoert zum Empfaenger und muss mitwandern — ohne sie
    // waere der Storno als XRechnung nicht zustellbar (BR-DE-15).
    buyerReference: original.buyer_reference,
    notes: stornoNote(original.number, original.issue_date, reason),
    precedingInvoice: { number: original.number, issueDate: original.issue_date }, // BT-25/BT-26
    seller: seller.data,
    buyer: {
      name: original.buyer_name ?? "",
      addressLine1: original.buyer_address_line1,
      addressLine2: original.buyer_address_line2,
      postalCode: original.buyer_postal_code,
      city: original.buyer_city,
      countryCode: original.buyer_country_code,
      vatId: original.buyer_vat_id,
      email: original.buyer_email,
    },
    lines: items.map((item) => ({
      description: item.description,
      quantity: negate(String(item.quantity)),
      // Preis, Satz und Kategorie bleiben unangetastet — sie sind die
      // Eigenschaften der Leistung, nicht der Richtung.
      unitPrice: String(item.unit_price),
      taxRate: String(item.tax_rate),
      taxCategory: item.tax_category,
      unitCode: item.unit_code,
    })),
    smallBusiness: smallBusinessFromOriginal(original),
    // Spec 13: Der Gegenbeleg erbt den Ausgabepfad des Originals. Alles andere
    // waere eine Aussage ueber den Storno, die der Nutzer nie getroffen hat —
    // eine E-Rechnung, die eine PDF-Rechnung aufhebt, oder umgekehrt. Der
    // Spiegel gilt fuer die Form ebenso wie fuer die Betraege.
    outputMode: original.output_mode,
  });
}
