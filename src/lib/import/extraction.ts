import { z } from "zod";

/**
 * `ExtractionResult` — was aus einem Dokument herausgelesen wurde, bevor
 * irgendjemand es glaubt.
 *
 * Beide Pfade muenden hier: der deterministische Markdown-Parser und die
 * LLM-Extraktion. Das ist die Struktur, die an `import_jobs.extraction_result`
 * haengt und die der File-Adapter spaeter in ein `InvoiceDraft` ueberfuehrt.
 *
 * **Warum jedes Feld ein roher String ist.** Was im Dokument steht, steht dort
 * so, wie es dort steht — „30.07.2026", „1.234,50", „19 %". Wuerde dieses
 * Schema schon Datums- und Zahlenformate erzwingen, muesste die Extraktion
 * normalisieren, und ein nicht normalisierbarer Wert waere ein harter Fehler
 * statt eines markierten Feldes. Genau das verbietet `rules/invoicing.md`:
 * „Nicht eindeutig extrahierbare Werte werden markiert, nicht geraten."
 * Normalisiert wird im Adapter, bewertet in `confidence.ts`.
 *
 * **Warum `documentTotals` existiert, obwohl kein LLM rechnet.** Die Summen
 * werden gelesen, aber **nie uebernommen** — sie sind ausschliesslich der
 * Gegenwert fuer die Konsistenzregel aus guidelines 016 (Positionssumme weicht
 * > 1 Cent von der im Dokument gefundenen Gesamtsumme ab → Felder markieren).
 * Der `InvoiceDraft` hat fuer sie kein Feld, sie koennen also gar nicht
 * versehentlich in eine Rechnung geraten.
 */

/**
 * Die Obergrenzen der Extraktion (Review 29.08.2026, Befund S2).
 *
 * Vorher war beides offen: Der Markdown-Parser kannte kein Zeilenmaximum, das
 * Schema keine Laengenbegrenzung. Eine Quelldatei darf 10 MiB gross sein
 * (`MAX_UPLOAD_BYTES`) — und eine gueltige Positionszeile ist im Template
 * knapp vierzehn Zeichen lang. Aus einem einzigen erlaubten Upload waere so
 * ein `extraction_result` **und** ein `field_confidence` in vielfacher Groesse
 * der Quelle geworden: beides vollstaendig im Speicher der Function gebaut, in
 * eine Tabellenzeile geschrieben und im Review Zeile fuer Zeile gerendert.
 * `ruleConfidence` markiert bis zu drei Felder je Position und vergroessert
 * das Ergebnis dabei noch einmal.
 *
 * Die Zahlen sind fachlich und nicht technisch begruendet: Ein Dokument ist
 * eine Rechnung (Spec 10, Out of Scope), und eine Rechnung mit mehr als 400
 * Positionen ist ein Sammelbeleg — der ausdruecklich nicht im MVP ist. 2000
 * Zeichen sind fuer eine Positionsbeschreibung grosszuegig und fuer eine
 * Adresse oder ein Datum um Groessenordnungen zu viel.
 *
 * Beide Grenzen wirken in **beiden** Pfaden: Der Parser scheitert hart mit
 * Zeilennummer (016), und im LLM-Pfad tragen sie ueber `z.toJSONSchema()` als
 * `maxItems`/`maxLength` bis in die Grammatik, mit der Ollama generiert —
 * `maxLength` dort gedeckelt auf `GRAMMAR_MAX_LENGTH` (`@/lib/llm/ollama-client`).
 */
export const MAX_EXTRACTION_LINES = 400;
export const MAX_FIELD_LENGTH = 2000;

/**
 * Grenzen fuer die Bewertung (`field_confidence`) — Befund S6 aus dem
 * Spec-11-Review.
 *
 * `MAX_EXTRACTION_LINES`/`MAX_FIELD_LENGTH` decken `extraction_result` ab, die
 * Bewertung daneben war unbegrenzt: beliebig viele Schluessel, beliebig lange
 * Schluessel, beliebig langes `alternative`. Beides steht in derselben Zeile
 * derselben Tabelle und kommt mittelbar aus derselben hochgeladenen Datei.
 *
 * Die Zahlen leiten sich aus dem ab, was `ruleConfidence` ueberhaupt erzeugen
 * kann: Schluessel sind Feldpfade (`buyer.name`, `lines.399.unitPrice`) — der
 * laengste liegt bei rund 20 Zeichen, 64 ist grosszuegig und trotzdem eine
 * Grenze. Bewertet werden je Position hoechstens die fuenf Felder aus
 * `extractionLineSchema`, dazu die Kopffelder; `+ 32` deckt sie mit Reserve.
 */
export const MAX_FIELD_PATH_LENGTH = 64;
export const MAX_CONFIDENCE_ENTRIES = MAX_EXTRACTION_LINES * 5 + 32;

const nullableText = z.string().max(MAX_FIELD_LENGTH).nullable();

/**
 * Die `.describe()`-Texte sind **nicht** Doku, sondern Teil der Extraktion.
 *
 * `z.toJSONSchema()` traegt sie in das JSON-Schema, das an Ollama geht — sie
 * sind damit die Feldanweisung an das Modell. Empirisch auf dieser Hardware:
 * ohne sie hat `qwen2.5vl:3b` in einem Lauf den Typnamen („strings") als Wert
 * zurueckgegeben. Sie sind knapp und nennen ein Beispiel, weil ein kleines
 * Modell an einem Beispiel mehr hat als an einer Definition.
 */
export const extractionLineSchema = z.object({
  description: z
    .string()
    .max(MAX_FIELD_LENGTH)
    .describe("Bezeichnung der Leistung, woertlich aus der Positionstabelle"),
  quantity: nullableText.describe("Menge dieser Position, z. B. 2 oder 1,5"),
  unitPrice: nullableText.describe(
    "Netto-Einzelpreis dieser Position ohne Waehrungszeichen, z. B. 100,00",
  ),
  taxRate: nullableText.describe("Steuersatz dieser Position in Prozent, z. B. 19"),
  unitCode: nullableText.describe(
    "Mengeneinheit, falls angegeben, z. B. Stueck, Stunde, kg. Sonst null",
  ),
});

export const extractionBuyerSchema = z.object({
  name: nullableText.describe("Firma oder Name des Rechnungsempfaengers"),
  addressLine1: nullableText.describe("Strasse und Hausnummer des Empfaengers"),
  addressLine2: nullableText.describe("Adresszusatz des Empfaengers, sonst null"),
  postalCode: nullableText.describe("Postleitzahl des Empfaengers"),
  city: nullableText.describe("Ort des Empfaengers"),
  countryCode: nullableText.describe("Laenderkuerzel des Empfaengers, z. B. DE"),
  vatId: nullableText.describe("Umsatzsteuer-Identifikationsnummer des Empfaengers"),
  email: nullableText.describe("E-Mail-Adresse des Empfaengers"),
});

export const extractionSchema = z.object({
  /**
   * Die Nummer aus dem Quelldokument. Sie wird **nicht** uebernommen — die
   * Rechnungsnummer vergibt ausschliesslich der Nummernkreis beim Finalisieren
   * (guidelines 013). Sie steht hier, damit das Review zeigen kann, welches
   * Dokument gemeint war.
   */
  invoiceNumber: nullableText.describe("Rechnungsnummer, wie sie im Dokument steht"),
  issueDate: nullableText.describe("Rechnungsdatum, wie es im Dokument steht, z. B. 30.07.2026"),
  serviceDate: nullableText.describe("Liefer- oder Leistungsdatum, sonst null"),
  buyerReference: nullableText.describe("Leitweg-ID des Empfaengers, sonst null"),
  notes: nullableText.describe("Freitext-Hinweis auf der Rechnung, sonst null"),
  buyer: extractionBuyerSchema,
  lines: z
    .array(extractionLineSchema)
    .max(MAX_EXTRACTION_LINES)
    .describe("Alle Zeilen der Positionstabelle"),
  /** Nur Gegenprobe (016), nie Eingabewert. */
  documentTotals: z
    .object({
      net: nullableText.describe("Ausgewiesene Nettosumme, woertlich aus dem Dokument"),
      tax: nullableText.describe("Ausgewiesener Steuerbetrag, woertlich aus dem Dokument"),
      gross: nullableText.describe("Ausgewiesene Bruttosumme, woertlich aus dem Dokument"),
    })
    .nullable()
    .describe("Die im Dokument ausgewiesenen Summen. Nicht selbst berechnen"),
});

export type ExtractionLine = z.infer<typeof extractionLineSchema>;
export type ExtractionBuyer = z.infer<typeof extractionBuyerSchema>;
export type ExtractionResult = z.infer<typeof extractionSchema>;

/**
 * Feldbewertung fuers Review (guidelines 016).
 *
 * `certain` heisst nicht „richtig", sondern „ohne Hinweis auf ein Problem".
 * Die Unterscheidung ist wichtig, weil im Markdown-Pfad alles `certain` ist —
 * dort wurde nichts geraten, dort wurde geparst.
 */
export type FieldConfidence = "certain" | "unsure";

/**
 * Die moeglichen Gruende, einmal aufgeschrieben.
 *
 * Bis zum Review-Nachtrag standen sie zweimal da — als Union und als
 * `z.enum([...])` im Schema. Zwei Listen, die dasselbe meinen, laufen
 * auseinander; ausserdem ist die Laenge dieser Liste die einzige ehrliche
 * Obergrenze fuer `reasons` (Befund S6).
 */
export const CONFIDENCE_REASONS = [
  "pass_mismatch",
  "not_a_number",
  "not_a_date",
  "missing",
  "totals_mismatch",
  // Eingangsseite (Spec 19, Review 04.10.2026)
  "foreign_currency",
  "ambiguous_number",
  "unknown_document_kind",
  "unknown_tax_category",
  "invalid_iban",
  "invalid_vat_id",
  // LLM-Adapter der Eingangsseite (Spec 19, Teil 2): gelesen, aber in keine
  // bekannte Form zu bringen (Einheit, Laendercode, Feldlaenge)
  "unrecognized_value",
  // Der zweite Leseversuch ist gescheitert (Zeitgrenze, kein gueltiges JSON):
  // Es gab keinen Vergleich, also auch keine Abweichung (guidelines 034).
  "second_pass_failed",
  // Bruttopositionen (guidelines 034, Punkt 7): Hinweis am Nettobetrag, dass
  // umgerechnet wurde, und die Position, die die Rundungsdifferenz traegt.
  "gross_lines_converted",
  "gross_rounding_adjusted",
  // Kein Satz je Position, genau einer in der Aufschluesselung: gilt fuer alle.
  "line_rate_from_breakdown",
  // Anweisungszeilen wurden vor dem Lesen aus dem Text entfernt (Punkt 9).
  "instruction_text_removed",
  // Unsichtbarer Text (Render-Modus 3, weiss auf weiss) wurde vor dem Lesen
  // entfernt (Review PR38 M1, 24.11.2026).
  "hidden_text_removed",
] as const;

export type ConfidenceReason = (typeof CONFIDENCE_REASONS)[number];

export type FieldConfidenceEntry = {
  level: FieldConfidence;
  reasons: ConfidenceReason[];
  /**
   * Der abweichende Wert aus dem zweiten Pass — nur bei `pass_mismatch`.
   *
   * Ohne ihn wüsste das Review (Spec 11) zwar, **dass** die beiden Pässe
   * uneinig waren, könnte aber nur einen der beiden Kandidaten anbieten. Genau
   * das verlangt Spec 11 anders: „Bei abweichenden Werten werden **beide
   * Kandidaten** angeboten; der Nutzer wählt einen oder tippt selbst."
   *
   * `null` heißt „Pass 2 hat hier nichts gelesen" und ist deshalb eine echte
   * Aussage — nicht dasselbe wie ein fehlendes Feld, das es gar nicht zum
   * Vergleich gebracht hat.
   */
  alternative?: string | null;
};

/** Feldpfad (z. B. `buyer.name`, `lines.0.quantity`) -> Bewertung. */
export type FieldConfidenceMap = Record<string, FieldConfidenceEntry>;

/**
 * Schema fuer die Bewertung, wie sie aus `import_jobs.field_confidence`
 * zurueckkommt.
 *
 * **Warum das validiert wird, obwohl es aus der eigenen Datenbank kommt.** Die
 * Spalte ist `jsonb` — ihr Inhalt ist fuer TypeScript `unknown`, und was dort
 * steht, stammt mittelbar aus einer hochgeladenen Datei. `rules/code-conventions.md`:
 * „Externe Daten sind `unknown`, bis sie zod-validiert sind." Ein direkter
 * Cast waere die Stelle, an der ein alter oder manipulierter Datensatz
 * unbemerkt als geprueft durchginge.
 */
export const fieldConfidenceSchema = z.record(
  z.string().max(MAX_FIELD_PATH_LENGTH),
  z.object({
    level: z.enum(["certain", "unsure"]),
    reasons: z.array(z.enum(CONFIDENCE_REASONS)).max(CONFIDENCE_REASONS.length),
    alternative: z.string().max(MAX_FIELD_LENGTH).nullable().optional(),
  }),
).refine((map) => Object.keys(map).length <= MAX_CONFIDENCE_ENTRIES, {
  message: `Mehr als ${MAX_CONFIDENCE_ENTRIES} bewertete Felder.`,
});

/** Ein leeres Ergebnis — der Ausgangspunkt jeder Extraktion. */
export function emptyExtraction(): ExtractionResult {
  return {
    invoiceNumber: null,
    issueDate: null,
    serviceDate: null,
    buyerReference: null,
    notes: null,
    buyer: {
      name: null,
      addressLine1: null,
      addressLine2: null,
      postalCode: null,
      city: null,
      countryCode: null,
      vatId: null,
      email: null,
    },
    lines: [],
    documentTotals: null,
  };
}
