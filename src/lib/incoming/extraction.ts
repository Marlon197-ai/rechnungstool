import { z } from "zod";

import { MAX_FIELD_LENGTH } from "@/lib/import/extraction";
import { MAX_INCOMING_LINES, MAX_TAX_BREAKDOWN_ENTRIES } from "@/lib/incoming/schema";

/**
 * `IncomingExtraction` — was das Modell aus einer **eingehenden** PDF gelesen
 * hat, bevor irgendjemand es glaubt.
 *
 * Das Gegenstueck zu `src/lib/import/extraction.ts`, und bewusst ein eigenes
 * Schema (guidelines 027): Die Perspektive ist umgekehrt.
 *
 *   - **Der Absender ist der Lieferant.** Auf der Ausgangsseite wird der
 *     Verkaeufer gar nicht extrahiert, er kommt aus dem eigenen Profil
 *     (`sellerFromProfile`). Hier ist er der wichtigste Block ueberhaupt —
 *     und der, den das Modell am leichtesten mit dem Empfaenger verwechselt.
 *   - **Die fremde Rechnungsnummer bleibt.** Auf der Ausgangsseite wird sie
 *     ausdruecklich verworfen, weil die Nummer der Nummernkreis vergibt
 *     (guidelines 013). Hier ist sie zusammen mit dem Lieferanten der
 *     fachliche Duplikatschluessel (Spec 20).
 *   - **Gelieferte Summen und Steueraufschluesselung werden gelesen.** Auf der
 *     Ausgangsseite dienen die Summen nur als Gegenprobe; hier gehoeren sie
 *     zum aufbewahrungspflichtigen Beleg (Spec 17, `documentTotals`).
 *
 * **Jedes Feld ist ein roher String**, aus demselben Grund wie drueben: Was im
 * Dokument steht, steht dort so, wie es dort steht. Normalisiert wird im
 * Adapter, bewertet in `confidence.ts`. `rules/invoicing.md`: „Nicht eindeutig
 * extrahierbare Werte werden markiert, nicht geraten."
 *
 * **Kein Feld ist ein Wahrheitsanspruch.** Das Modell rechnet nichts
 * (`rules/security.md`), es ergaenzt nichts, und es entscheidet nichts ueber
 * den Status des Belegs. Die Summen werden in Spec 20 deterministisch
 * nachgerechnet — was hier steht, ist nur, was auf dem Papier stand.
 *
 * Die Grenzen werden **importiert statt neu gesetzt** — eine zweite Zahl fuer
 * dieselbe Sache liefe irgendwann auseinander (Review 29.08.2026, Befund S2).
 * Positions- und Steuergruppenzahl kommen aus `incoming/schema.ts`, weil das
 * Ergebnis dort landet; die Feldlaenge aus `import/extraction.ts`, weil sie
 * begrenzt, was **das Modell** ausgeben darf, und das ist auf beiden Seiten
 * dieselbe Frage.
 */

const nullableText = z.string().max(MAX_FIELD_LENGTH).nullable();

/**
 * Die `.describe()`-Texte sind Teil der Extraktion, nicht Doku — sie tragen
 * ueber `z.toJSONSchema()` als Feldanweisung bis in die Grammatik, mit der
 * Ollama generiert. Sie nennen deshalb ein Beispiel: Ein kleines Modell hat an
 * einem Beispiel mehr als an einer Definition.
 *
 * Hier tragen sie zusaetzlich die **Rollenabgrenzung**. „Des Rechnungsstellers
 * (Absender)" steht in jedem einzelnen Lieferantenfeld und nicht nur einmal im
 * Prompt — die Verwechslung von Absender und Empfaenger ist der
 * wahrscheinlichste inhaltliche Fehler auf dieser Seite, und er faellt im
 * Review nicht unbedingt auf, weil beide Bloecke plausibel aussehen.
 */
export const incomingExtractionSupplierSchema = z.object({
  name: nullableText.describe("Firma des Rechnungsstellers (Absender der Rechnung)"),
  addressLine1: nullableText.describe("Strasse und Hausnummer des Rechnungsstellers"),
  addressLine2: nullableText.describe("Adresszusatz des Rechnungsstellers, sonst null"),
  postalCode: nullableText.describe("Postleitzahl des Rechnungsstellers"),
  city: nullableText.describe("Ort des Rechnungsstellers"),
  countryCode: nullableText.describe("Laenderkuerzel des Rechnungsstellers, z. B. DE"),
  vatId: nullableText.describe(
    "Umsatzsteuer-Identifikationsnummer des Rechnungsstellers, z. B. DE123456789",
  ),
  taxNumber: nullableText.describe(
    "Steuernummer des Rechnungsstellers, z. B. 013/815/08151. Nicht die USt-IdNr.",
  ),
  iban: nullableText.describe("IBAN des Rechnungsstellers fuer die Zahlung, sonst null"),
});

/**
 * Der Empfaenger — also **wir**.
 *
 * Er wird gelesen, aber nicht uebernommen: Wer wir sind, steht in den eigenen
 * Stammdaten und nicht auf einem fremden Beleg. Er dient der Kontrolle, dass
 * die Rechnung ueberhaupt an diesen Mandanten gerichtet ist, und er gibt dem
 * Modell einen Platz fuer die Empfaengerdaten — ohne ihn landen sie sonst
 * beim Lieferanten.
 */
export const incomingExtractionBuyerSchema = z.object({
  name: nullableText.describe("Firma des Rechnungsempfaengers"),
  vatId: nullableText.describe("Umsatzsteuer-Identifikationsnummer des Empfaengers, sonst null"),
});

export const incomingExtractionLineSchema = z.object({
  description: z
    .string()
    .max(MAX_FIELD_LENGTH)
    .describe("Bezeichnung der Leistung, woertlich aus der Positionstabelle"),
  quantity: nullableText.describe("Menge dieser Position, z. B. 2 oder 1,5"),
  unitCode: nullableText.describe(
    "Mengeneinheit, falls angegeben, z. B. Stueck, Stunde, kg. Sonst null",
  ),
  unitPrice: nullableText.describe(
    "Netto-Einzelpreis dieser Position ohne Waehrungszeichen, z. B. 100,00",
  ),
  taxRate: nullableText.describe("Steuersatz dieser Position in Prozent, z. B. 19"),
  /**
   * Der Zeilenbetrag **wie ausgewiesen**. Er wird nicht berechnet und nicht
   * geglaubt: Spec 20 vergleicht ihn gegen `quantity x unitPrice` und legt die
   * Abweichung als `calc_mismatch` ab.
   */
  lineNet: nullableText.describe(
    "Ausgewiesener Nettobetrag dieser Zeile, woertlich. Nicht selbst berechnen",
  ),
});

export const incomingExtractionTaxSchema = z.object({
  rate: nullableText.describe("Steuersatz dieser Gruppe in Prozent, z. B. 19"),
  basisAmount: nullableText.describe("Nettobetrag dieser Steuergruppe, woertlich"),
  taxAmount: nullableText.describe("Steuerbetrag dieser Steuergruppe, woertlich"),
  exemptionReason: nullableText.describe(
    "Grund der Steuerbefreiung, falls angegeben. Sonst null",
  ),
});

export const incomingExtractionSchema = z.object({
  /**
   * Review 04.10.2026 (E2): Die Belegart. Woertlich die Ueberschrift — die
   * Zuordnung auf 380/381/384 trifft `mapDocumentKind`, nicht das Modell.
   */
  documentKind: nullableText.describe(
    "Ueberschrift bzw. Art des Belegs woertlich, z. B. Rechnung, Gutschrift, Korrekturrechnung",
  ),
  /** Review E1: Die Waehrung, woertlich. Nur EUR wird verarbeitet. */
  currency: nullableText.describe("Waehrung der Betraege, wie im Dokument angegeben, z. B. EUR oder €"),
  /**
   * Review E3: Vermerke zur Umsatzsteuer, woertlich. Sie entscheiden bei 0 %
   * zwischen steuerfrei, Reverse Charge, innergemeinschaftlich, Ausfuhr und
   * Nullsatz (`mapTaxCategory`).
   */
  taxNotes: nullableText.describe(
    "Alle Vermerke zur Umsatzsteuer woertlich, z. B. Steuerschuldnerschaft des Leistungsempfaengers. Sonst null",
  ),
  externalNumber: nullableText.describe(
    "Rechnungsnummer des Rechnungsstellers, wie sie im Dokument steht",
  ),
  issueDate: nullableText.describe("Rechnungsdatum, wie es im Dokument steht, z. B. 30.07.2026"),
  serviceDate: nullableText.describe("Liefer- oder Leistungsdatum, sonst null"),
  servicePeriodStart: nullableText.describe("Beginn des Leistungszeitraums, sonst null"),
  servicePeriodEnd: nullableText.describe("Ende des Leistungszeitraums, sonst null"),
  purchaseOrderReference: nullableText.describe("Bestellnummer, falls angegeben. Sonst null"),
  buyerReference: nullableText.describe("Leitweg-ID oder Kostenstelle, sonst null"),
  supplier: incomingExtractionSupplierSchema,
  buyer: incomingExtractionBuyerSchema,
  lines: z
    .array(incomingExtractionLineSchema)
    .max(MAX_INCOMING_LINES)
    .describe("Alle Zeilen der Positionstabelle"),
  taxBreakdown: z
    .array(incomingExtractionTaxSchema)
    .max(MAX_TAX_BREAKDOWN_ENTRIES)
    .describe("Die ausgewiesene Steueraufschluesselung, eine Zeile je Steuersatz"),
  documentTotals: z
    .object({
      lineTotal: nullableText.describe("Ausgewiesene Summe der Positionen (netto), woertlich"),
      taxTotal: nullableText.describe("Ausgewiesener Steuerbetrag insgesamt, woertlich"),
      grandTotal: nullableText.describe("Ausgewiesener Bruttobetrag, woertlich"),
      duePayable: nullableText.describe("Ausgewiesener Zahlbetrag, woertlich"),
    })
    .nullable()
    .describe("Die im Dokument ausgewiesenen Summen. Nicht selbst berechnen"),
});

export type IncomingExtractionSupplier = z.infer<typeof incomingExtractionSupplierSchema>;
export type IncomingExtractionLine = z.infer<typeof incomingExtractionLineSchema>;
export type IncomingExtractionTax = z.infer<typeof incomingExtractionTaxSchema>;
export type IncomingExtraction = z.infer<typeof incomingExtractionSchema>;

/** Ein leeres Ergebnis — der Ausgangspunkt jeder Eingangs-Extraktion. */
export function emptyIncomingExtraction(): IncomingExtraction {
  return {
    documentKind: null,
    currency: null,
    taxNotes: null,
    externalNumber: null,
    issueDate: null,
    serviceDate: null,
    servicePeriodStart: null,
    servicePeriodEnd: null,
    purchaseOrderReference: null,
    buyerReference: null,
    supplier: {
      name: null,
      addressLine1: null,
      addressLine2: null,
      postalCode: null,
      city: null,
      countryCode: null,
      vatId: null,
      taxNumber: null,
      iban: null,
    },
    buyer: { name: null, vatId: null },
    lines: [],
    taxBreakdown: [],
    documentTotals: null,
  };
}
