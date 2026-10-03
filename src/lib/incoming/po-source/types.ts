import { z } from "zod";

import {
  DECIMAL_STRING,
  isAmountInRange,
  isDecimalString,
  isQuantityInRange,
  toDecimal,
} from "@/lib/invoice/money";

/**
 * Bestellungen aus einer Quelle (Spec 21) — das Gegenstueck zum Adapter-
 * Prinzip der Rechnungen (guidelines 002/027): Jede Quelle liefert genau
 * `PurchaseOrderRecord`, der Sync kennt nur dieses Objekt.
 *
 * Heute gibt es eine Quelle (CSV). Ein ERP-Adapter ist spaeter eine weitere
 * Implementierung von `PurchaseOrderSource` plus ein Sync-Job im Worker —
 * siehe `references/erp-adapter.md`.
 */

const MAX_TEXT = 200;
const MAX_DESCRIPTION = 1000;
export const MAX_ORDER_LINES = 9999;

/** Werte wie im Schema der Eingangsseite: Dezimal-String, nie `number`. */
function decimal(scale: number, check: (value: string) => boolean, message: string) {
  return z
    .string()
    .regex(DECIMAL_STRING, "kein gültiger Dezimalwert")
    .refine((value) => (value.split(".")[1] ?? "").length <= scale, `höchstens ${scale} Nachkommastellen`)
    .refine((value) => (isDecimalString(value) ? check(value) : true), message);
}

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Datum muss JJJJ-MM-TT sein")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, "Dieses Datum gibt es nicht");

export const purchaseOrderLineRecordSchema = z.object({
  lineNumber: z.int().min(1).max(MAX_ORDER_LINES),
  articleNumber: z.string().max(MAX_TEXT).nullable(),
  description: z.string().min(1, "Beschreibung fehlt").max(MAX_DESCRIPTION),
  /** Bestellte Menge, > 0. */
  quantity: decimal(4, (v) => toDecimal(v).greaterThan(0) && isQuantityInRange(toDecimal(v)), "Menge muss größer als 0 sein"),
  unitCode: z.string().regex(/^[A-Z0-9]{1,3}$/, "Einheit muss ein UN/ECE-Rec-20-Code sein").nullable(),
  /** Netto-Einzelpreis je Einheit, >= 0. */
  unitPrice: decimal(4, (v) => !toDecimal(v).isNegative() && isAmountInRange(toDecimal(v)), "Preis darf nicht negativ sein"),
  taxRate: decimal(2, (v) => !toDecimal(v).isNegative() && toDecimal(v).lessThanOrEqualTo(100), "Steuersatz zwischen 0 und 100").nullable(),
});

export const purchaseOrderRecordSchema = z
  .object({
    /** Kennung in der Quelle; (Mandant, Quelle, Kennung) ist der Sync-Schluessel. */
    externalId: z.string().min(1).max(MAX_TEXT),
    orderNumber: z.string().min(1, "Bestellnummer fehlt").max(MAX_TEXT),
    orderDate: isoDate.nullable(),
    supplier: z.object({
      name: z.string().min(1, "Lieferant fehlt").max(MAX_TEXT),
      vatId: z.string().max(30).nullable(),
      taxNumber: z.string().max(30).nullable(),
    }),
    lines: z.array(purchaseOrderLineRecordSchema).min(1, "Bestellung ohne Position").max(MAX_ORDER_LINES),
  })
  .refine(
    (record) => new Set(record.lines.map((line) => line.lineNumber)).size === record.lines.length,
    { message: "Positionsnummer doppelt", path: ["lines"] },
  );

export type PurchaseOrderLineRecord = z.infer<typeof purchaseOrderLineRecordSchema>;
export type PurchaseOrderRecord = z.infer<typeof purchaseOrderRecordSchema>;

/**
 * Ein Problem beim Lesen: Zeile (bzw. Datensatz) und Feld, dazu ein Code —
 * **nie der Zellinhalt** (`purchase_order_sync_runs.problems`, PII-frei).
 */
export type SourceProblem = {
  /** 1-basierte Zeile der Quelle (CSV) oder laufende Nummer des Datensatzes. */
  line: number;
  field: string | null;
  code: string;
};

/**
 * Eine Bestellquelle. `fetch(since)` liefert alle Bestellungen, die sich seit
 * `since` geaendert haben (`null` = alle). Datensaetze, die die Quelle nicht
 * lesen konnte, liefert sie nicht — sie stehen danach in `problems`.
 */
export interface PurchaseOrderSource {
  readonly id: string;
  fetch(since: Date | null): AsyncIterable<PurchaseOrderRecord>;
  readonly problems: readonly SourceProblem[];
}
