import { z } from "zod";

/**
 * Vokabular des DATEV-Exports (Spec 22).
 *
 * Diese Datei ist bewusst **formatfrei**: Sie beschreibt, was ein Export
 * fachlich enthaelt (Buchung, Beleg, Einstellungen), nicht wie die Datei
 * aussieht. Das Dateiformat kapselt `BookingBatchWriter` (`extf.ts`).
 */

export const CHARTS_OF_ACCOUNTS = ["SKR03", "SKR04"] as const;
export type ChartOfAccounts = (typeof CHARTS_OF_ACCOUNTS)[number];

/**
 * Formular der Einstellungen. Die Grenzen sind die des Headers im
 * DATEV-Format (developer.datev.de, DATEV-Format > Header, Felder 11, 12, 14)
 * und spiegeln die CHECKs der Migration.
 */
export const datevSettingsSchema = z.object({
  consultantNumber: z.coerce
    .number("Beraternummer muss eine Zahl sein")
    .int("Beraternummer muss eine ganze Zahl sein")
    .min(1001, "Beraternummer liegt zwischen 1001 und 9999999")
    .max(9999999, "Beraternummer liegt zwischen 1001 und 9999999"),
  clientNumber: z.coerce
    .number("Mandantennummer muss eine Zahl sein")
    .int("Mandantennummer muss eine ganze Zahl sein")
    .min(1, "Mandantennummer fehlt")
    .max(99999, "Mandantennummer liegt zwischen 1 und 99999"),
  fiscalYearStart: z
    .string()
    .regex(/^\d{4}-\d{2}-01$/, "Das Wirtschaftsjahr beginnt an einem Monatsersten"),
  glAccountLength: z.coerce
    .number("Sachkontenlänge muss eine Zahl sein")
    .int()
    .min(4, "Sachkontenlänge mindestens 4")
    .max(8, "Sachkontenlänge höchstens 8"),
  chartOfAccounts: z.enum(CHARTS_OF_ACCOUNTS, "Kontenrahmen SKR03 oder SKR04 wählen"),
});

export type DatevSettings = z.infer<typeof datevSettingsSchema>;

/** Kontonummer als Ziffernfolge (fuehrende Nullen bleiben). Spiegelt den CHECK. */
export const accountNumberSchema = z.string().regex(/^[0-9]{1,9}$/, "Kontonummer: nur Ziffern, höchstens 9");

/**
 * Ein Eingangsbeleg, so wie der Export ihn braucht. Alle Betraege als
 * Dezimal-Strings (`::text` aus der Datenbank) — nie `number`.
 */
export type BookingInput = {
  invoiceId: string;
  /** Beleg-ID der Verknuepfung Buchung ↔ Belegdatei (`datev_document_id`). */
  documentId: string;
  documentType: number;
  issueDate: string | null;
  externalNumber: string | null;
  supplierName: string | null;
  /** BT-112 wie ausgewiesen — der Pruefwert, gegen den nachgerechnet wird. */
  grandTotal: string | null;
  taxBreakdown: Array<{
    category: string;
    rate: string | null;
    basisAmount: string | null;
  }>;
  lines: Array<{
    taxRate: string | null;
    lineNet: string | null;
    quantity: string | null;
    unitPrice: string | null;
    priceBaseQuantity: string | null;
    allowanceTotal: string | null;
    chargeTotal: string | null;
  }>;
  allowanceCharges: Array<{ kind: "allowance" | "charge"; amount: string; rate: string | null }>;
  creditorAccount: string | null;
  expenseAccount: string | null;
  /** Gibt es eine Quelldatei, die ins Paket kann? */
  hasSource: boolean;
};

/**
 * Eine Buchungszeile: eine je Steuergruppe einer Rechnung.
 *
 * `side` sagt fachlich, ob das Aufwandskonto belastet (`expense_debit`, Rechnung)
 * oder entlastet wird (`expense_credit`, Gutschrift oder negative Rechnung).
 * Wie das im Buchungsstapel kodiert wird (Soll/Haben-Kennzeichen, Konto vs.
 * Gegenkonto), entscheidet der Schreiber nach der Formatquelle.
 */
export type Booking = {
  invoiceId: string;
  documentId: string;
  /** Brutto der Gruppe, positiv, 2 NK. */
  amount: string;
  side: "expense_debit" | "expense_credit";
  /** Netto und Steuer der Gruppe, nachgerechnet, positiv, 2 NK. */
  basis: string;
  tax: string;
  taxCategory: string;
  taxRate: string;
  taxKey: string;
  expenseAccount: string;
  creditorAccount: string;
  documentDate: string;
  documentNumber: string | null;
  /** Rohtext fuer den Buchungstext. Laenge und Zeichensatz bringt der Schreiber in Form. */
  text: string | null;
};

export const EXCLUSION_CODES = [
  "issue_date_missing",
  "accounts_missing",
  "tax_breakdown_incomplete",
  "grand_total_missing",
  "amount_mismatch",
  "zero_amount",
  "tax_key_unknown",
  "source_missing",
] as const;
export type ExclusionCode = (typeof EXCLUSION_CODES)[number];

export type BookingResult =
  | { ok: true; bookings: Booking[]; grossTotal: string }
  | { ok: false; reason: ExclusionCode };

/** Eine Datei im Paket. */
export type PackageFile = { path: string; bytes: Uint8Array };

export type WriterInput = {
  settings: DatevSettings;
  bookings: readonly Booking[];
  /** Erzeugungszeitpunkt des Laufs (ISO). Der Schreiber nimmt ihn statt `new Date()`. */
  createdAt: string;
  /** Beleg-ID → Pfad der Belegdatei im Paket (aus `documentPath`). */
  documentPaths: ReadonlyMap<string, string>;
};

/**
 * Das Dateiformat. Ein Schreiber wird **ausschliesslich** nach der offiziellen
 * Formatquelle gebaut (Spec 22) und nennt sie im Code-Kommentar.
 *
 * `render` ist vollstaendig oder gar nicht (guidelines 024): Kann ein Beleg
 * nicht dargestellt werden (Zeichensatz, Laenge), meldet der Schreiber ihn in
 * `failures`, und der Lauf bricht ab.
 */
export interface BookingBatchWriter {
  readonly formatVersion: string;
  /**
   * Ist eine Import-Probe mit einer Datei dieses Schreibers in DATEV (beim
   * Steuerberater oder in einer Testumgebung) ohne Nacharbeit durchgelaufen?
   * Bis dahin bleibt der Export gesperrt (guidelines 030).
   */
  readonly importVerified: boolean;
  render(input: WriterInput):
    | { ok: true; files: PackageFile[] }
    | { ok: false; failures: Array<{ invoiceId: string; code: string }> };
  /** Pfad der Belegdatei im Paket — Teil der Belegverknuepfung. */
  documentPath(documentId: string, extension: "xml" | "pdf"): string;
}

/** Die Steuerschluessel-Tabelle, versioniert und mit Quelle. */
export type TaxKeyTable = {
  /** `null`: keine Tabelle — jeder Beleg ist ausgeschlossen. */
  version: string | null;
  source: string | null;
  /**
   * Mit dem Steuerberater abgestimmt? Die Vorschau rechnet auch mit einer
   * nicht abgestimmten Tabelle; exportiert wird erst nach der Abstimmung.
   */
  reconciled: boolean;
  entries: ReadonlyArray<{ chart: ChartOfAccounts; category: string; rate: string; key: string }>;
};
