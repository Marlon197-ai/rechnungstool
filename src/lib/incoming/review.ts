import { Decimal } from "decimal.js";
import { z } from "zod";

import { readNumber } from "@/lib/import/confidence";
import { fieldConfidenceSchema, type FieldConfidenceMap } from "@/lib/import/extraction";
import type { PendingField } from "@/lib/import/review";
import { SCALE } from "@/lib/incoming/adapters/common";
import { toPersistPayload } from "@/lib/incoming/persist";
import {
  incomingInvoiceSchema,
  INCOMING_TAX_CATEGORIES,
  MAX_INCOMING_LINES,
  MAX_TAX_BREAKDOWN_ENTRIES,
  type IncomingInvoice,
} from "@/lib/incoming/schema";
import type { Json, Tables } from "@/lib/supabase/types";

/**
 * Das Review der Eingangsseite (Spec 19, Task 7) — framework-frei und ohne
 * Datenbank, wie `lib/import/review.ts` fuer die Ausgangsseite.
 *
 * Drei Uebersetzungen stehen hier und nur hier:
 *
 *  1. gespeicherter Beleg → Formularwerte (`reviewValuesFromRows`),
 *  2. Formularwerte → `IncomingInvoice` → Argumente fuer
 *     `save_incoming_review` (`reviewToInvoice`, `reviewPayload`),
 *  3. Schnappschuss ↔ heutiger Stand (`snapshotDiff`).
 *
 * **Die Feldnamen sind die Pfade der Extraktion** (`supplier.vatId`,
 * `lines.0.quantity`, `documentTotals.grandTotal`) — dieselben, unter denen
 * `field_confidence` markiert. So landet eine Markierung ohne zweite
 * Uebersetzungstabelle am richtigen Feld.
 *
 * Gerechnet wird nichts. Eingaben werden gelesen (deutsche Schreibweise oder
 * Punkt), auf die Spaltengenauigkeit geprueft und als Dezimal-String
 * weitergegeben; ob die Summen stimmen, entscheidet Spec 20 nach dem
 * Speichern.
 */

type InvoiceRow = Tables<"incoming_invoices">;
type LineRow = Tables<"incoming_invoice_lines">;

// ---------------------------------------------------------------------------
// Felder
// ---------------------------------------------------------------------------

export type HeadFieldKind = "text" | "date" | "amount" | "documentType";

export const HEAD_FIELDS = [
  { key: "documentType", label: "Belegart", kind: "documentType", group: "beleg" },
  { key: "externalNumber", label: "Rechnungsnummer des Lieferanten", kind: "text", group: "beleg" },
  { key: "issueDate", label: "Rechnungsdatum", kind: "date", group: "beleg" },
  { key: "serviceDate", label: "Leistungsdatum", kind: "date", group: "beleg" },
  { key: "servicePeriodStart", label: "Leistungszeitraum von", kind: "date", group: "beleg" },
  { key: "servicePeriodEnd", label: "Leistungszeitraum bis", kind: "date", group: "beleg" },
  { key: "purchaseOrderReference", label: "Bestellnummer", kind: "text", group: "beleg" },
  { key: "buyerReference", label: "Käuferreferenz / Leitweg-ID", kind: "text", group: "beleg" },
  { key: "supplier.name", label: "Firma", kind: "text", group: "lieferant" },
  { key: "supplier.addressLine1", label: "Straße und Hausnummer", kind: "text", group: "lieferant" },
  { key: "supplier.addressLine2", label: "Adresszusatz", kind: "text", group: "lieferant" },
  { key: "supplier.postalCode", label: "PLZ", kind: "text", group: "lieferant" },
  { key: "supplier.city", label: "Ort", kind: "text", group: "lieferant" },
  { key: "supplier.countryCode", label: "Land (z. B. DE)", kind: "text", group: "lieferant" },
  { key: "supplier.vatId", label: "USt-IdNr.", kind: "text", group: "lieferant" },
  { key: "supplier.taxNumber", label: "Steuernummer", kind: "text", group: "lieferant" },
  { key: "supplier.iban", label: "IBAN", kind: "text", group: "lieferant" },
  { key: "buyer.name", label: "Empfänger", kind: "text", group: "empfaenger" },
  { key: "buyer.vatId", label: "USt-IdNr. des Empfängers", kind: "text", group: "empfaenger" },
  { key: "documentTotals.lineTotal", label: "Summe Positionen (netto)", kind: "amount", group: "summen" },
  { key: "documentTotals.taxTotal", label: "Umsatzsteuer gesamt", kind: "amount", group: "summen" },
  { key: "documentTotals.grandTotal", label: "Bruttobetrag", kind: "amount", group: "summen" },
  { key: "documentTotals.duePayable", label: "Zahlbetrag", kind: "amount", group: "summen" },
] as const satisfies ReadonlyArray<{ key: string; label: string; kind: HeadFieldKind; group: string }>;

export type HeadKey = (typeof HEAD_FIELDS)[number]["key"];

export const LINE_FIELDS = [
  { key: "description", label: "Bezeichnung" },
  { key: "quantity", label: "Menge" },
  { key: "unitCode", label: "Einheit" },
  { key: "unitPrice", label: "Einzelpreis (netto)" },
  { key: "taxRate", label: "USt-Satz %" },
  { key: "lineNet", label: "Zeilenbetrag (netto)" },
] as const;

export type LineKey = (typeof LINE_FIELDS)[number]["key"];

export const TAX_FIELDS = [
  { key: "category", label: "Steuerart" },
  { key: "rate", label: "Satz %" },
  { key: "basisAmount", label: "Bemessungsgrundlage" },
  { key: "taxAmount", label: "Steuerbetrag" },
] as const;

export type TaxKey = (typeof TAX_FIELDS)[number]["key"];

/** Steuerarten nach UNTDID 5305 — dieselbe Liste wie das Schema, mit Klartext. */
export const TAX_CATEGORY_LABEL: Record<(typeof INCOMING_TAX_CATEGORIES)[number], string> = {
  S: "Normal (S)",
  Z: "Nullsatz (Z)",
  E: "Steuerfrei (E)",
  AE: "Reverse Charge (AE)",
  K: "Innergemeinschaftlich (K)",
  G: "Ausfuhr (G)",
  L: "Kanaren (L)",
  M: "Ceuta/Melilla (M)",
};

// ---------------------------------------------------------------------------
// Formularwerte
// ---------------------------------------------------------------------------

const MAX_INPUT = 2000;
const input = z.string().max(MAX_INPUT);

/**
 * Was vom Client kommt. Nur Strings, nur bekannte Schluessel, begrenzt —
 * `rules/code-conventions.md`: externe Daten sind `unknown`, bis zod sie
 * gesehen hat. Ob die Strings einen gueltigen Beleg ergeben, entscheidet erst
 * `reviewToInvoice`.
 */
export const reviewValuesSchema = z.object({
  head: z.object(Object.fromEntries(HEAD_FIELDS.map((field) => [field.key, input])) as Record<HeadKey, typeof input>),
  lines: z
    .array(z.object(Object.fromEntries(LINE_FIELDS.map((field) => [field.key, input])) as Record<LineKey, typeof input>))
    .max(MAX_INCOMING_LINES),
  taxBreakdown: z
    .array(
      z.object({
        ...(Object.fromEntries(TAX_FIELDS.map((field) => [field.key, input])) as Record<TaxKey, typeof input>),
        // Kein Eingabefeld, aber Teil des Belegs: wird unveraendert durchgereicht.
        exemptionReason: input,
      }),
    )
    .max(MAX_TAX_BREAKDOWN_ENTRIES),
});

export type ReviewValues = z.infer<typeof reviewValuesSchema>;
export type ReviewLine = ReviewValues["lines"][number];
export type ReviewTaxGroup = ReviewValues["taxBreakdown"][number];

/** `300.5` → `300,5` — die Schreibweise, in der der Nutzer Betraege eintippt. */
function show(value: number | string | null | undefined): string {
  return value === null || value === undefined ? "" : String(value).replace(".", ",");
}

const storedTaxGroup = z.object({
  category: z.string(),
  rate: z.union([z.string(), z.number()]).nullable(),
  basisAmount: z.union([z.string(), z.number()]).nullable(),
  taxAmount: z.union([z.string(), z.number()]).nullable(),
  exemptionReason: z.string().nullable().optional(),
});

export function reviewValuesFromRows(row: InvoiceRow, lines: readonly LineRow[]): ReviewValues {
  const head: Record<HeadKey, string> = {
    documentType: String(row.document_type),
    externalNumber: row.external_number ?? "",
    issueDate: row.issue_date ?? "",
    serviceDate: row.service_date ?? "",
    servicePeriodStart: row.service_period_start ?? "",
    servicePeriodEnd: row.service_period_end ?? "",
    purchaseOrderReference: row.purchase_order_reference ?? "",
    buyerReference: row.buyer_reference ?? "",
    "supplier.name": row.supplier_name ?? "",
    "supplier.addressLine1": row.supplier_address_line1 ?? "",
    "supplier.addressLine2": row.supplier_address_line2 ?? "",
    "supplier.postalCode": row.supplier_postal_code ?? "",
    "supplier.city": row.supplier_city ?? "",
    "supplier.countryCode": row.supplier_country_code ?? "",
    "supplier.vatId": row.supplier_vat_id ?? "",
    "supplier.taxNumber": row.supplier_tax_number ?? "",
    "supplier.iban": row.supplier_iban ?? "",
    "buyer.name": row.buyer_name ?? "",
    "buyer.vatId": row.buyer_vat_id ?? "",
    "documentTotals.lineTotal": show(row.document_line_total),
    "documentTotals.taxTotal": show(row.document_tax_total),
    "documentTotals.grandTotal": show(row.document_grand_total),
    "documentTotals.duePayable": show(row.document_due_payable),
  };

  const groups = z.array(storedTaxGroup).safeParse(row.tax_breakdown ?? []);

  return {
    head,
    lines: [...lines]
      .sort((a, b) => a.position - b.position)
      .map((line) => ({
        description: line.description,
        quantity: show(line.quantity),
        unitCode: line.unit_code ?? "",
        unitPrice: show(line.unit_price),
        taxRate: show(line.tax_rate),
        lineNet: show(line.line_net),
      })),
    taxBreakdown: (groups.success ? groups.data : []).map((group) => ({
      category: group.category,
      rate: show(group.rate),
      basisAmount: show(group.basisAmount),
      taxAmount: show(group.taxAmount),
      exemptionReason: group.exemptionReason ?? "",
    })),
  };
}

export function emptyReviewLine(): ReviewLine {
  return { description: "", quantity: "", unitCode: "", unitPrice: "", taxRate: "", lineNet: "" };
}

export function emptyReviewTaxGroup(): ReviewTaxGroup {
  return { category: "S", rate: "", basisAmount: "", taxAmount: "", exemptionReason: "" };
}

// ---------------------------------------------------------------------------
// Formularwerte → Beleg
// ---------------------------------------------------------------------------

export type ReviewErrors = Record<string, string>;

export type ReviewConversion =
  | { ok: true; invoice: IncomingInvoice }
  | { ok: false; errors: ReviewErrors };

/**
 * Formularwerte → `IncomingInvoice`. Feldfehler kommen unter demselben Pfad
 * zurueck, unter dem das Feld im Formular steht.
 */
export function reviewToInvoice(values: ReviewValues): ReviewConversion {
  const errors: ReviewErrors = {};
  const { head } = values;

  const text = (key: HeadKey): string | null => head[key].trim() || null;

  const amount = (raw: string, path: string, scale: number): string | null => {
    const value = raw.trim();
    if (value === "") return null;
    const parsed = readNumber(value);
    if (parsed === null) {
      errors[path] = "Keine Zahl. Bitte z. B. 1.234,56 eingeben.";
      return null;
    }
    if (parsed.decimalPlaces() > scale) {
      errors[path] = `Höchstens ${scale} Nachkommastellen.`;
      return null;
    }
    return parsed.toFixed();
  };

  const documentType = Number(head.documentType);
  if (documentType !== 380 && documentType !== 381 && documentType !== 384) {
    errors.documentType = "Bitte eine Belegart wählen.";
  }

  const periodStart = text("servicePeriodStart");
  const periodEnd = text("servicePeriodEnd");
  if ((periodStart === null) !== (periodEnd === null)) {
    errors[periodStart === null ? "servicePeriodStart" : "servicePeriodEnd"] =
      "Ein Leistungszeitraum braucht Beginn und Ende.";
  }

  // Die Steuerart einer Position: Ein positiver Satz ist immer `S`
  // (EN 16931). Bei 0 % gilt die Steuerart der 0-%-Gruppe — aber nur, wenn es
  // genau eine gibt. Sonst bleibt sie leer, und die Pruefung in Spec 20 sieht
  // es; geraten wird sie nicht.
  const zeroGroups = values.taxBreakdown.filter((group) => readNumber(group.rate.trim())?.isZero() ?? false);
  const zeroCategory = zeroGroups.length === 1 ? zeroGroups[0].category : null;

  const lines = values.lines.map((line, index) => {
    const path = `lines.${index}`;
    const taxRate = amount(line.taxRate, `${path}.taxRate`, SCALE.rate);
    if (line.description.trim() === "") errors[`${path}.description`] = "Bezeichnung fehlt.";
    return {
      position: index + 1,
      articleNumber: null,
      orderLineReference: null,
      description: line.description.trim(),
      quantity: amount(line.quantity, `${path}.quantity`, SCALE.quantity),
      unitCode: line.unitCode.trim().toUpperCase() || null,
      unitPrice: amount(line.unitPrice, `${path}.unitPrice`, SCALE.price),
      priceBaseQuantity: null,
      allowanceTotal: null,
      chargeTotal: null,
      taxRate,
      taxCategory: taxRate === null ? null : new Decimal(taxRate).greaterThan(0) ? "S" : zeroCategory,
      lineNet: amount(line.lineNet, `${path}.lineNet`, SCALE.amount),
    };
  });

  const taxBreakdown = values.taxBreakdown.map((group, index) => {
    const path = `taxBreakdown.${index}`;
    return {
      category: group.category,
      rate: amount(group.rate, `${path}.rate`, SCALE.rate),
      basisAmount: amount(group.basisAmount, `${path}.basisAmount`, SCALE.amount),
      taxAmount: amount(group.taxAmount, `${path}.taxAmount`, SCALE.amount),
      exemptionReason: group.exemptionReason.trim() || null,
    };
  });

  const candidate = {
    source: "pdf_llm",
    documentType,
    currency: "EUR",
    externalNumber: text("externalNumber"),
    issueDate: text("issueDate"),
    serviceDate: text("serviceDate"),
    servicePeriod: periodStart && periodEnd ? { start: periodStart, end: periodEnd } : null,
    buyerReference: text("buyerReference"),
    purchaseOrderReference: text("purchaseOrderReference"),
    supplier: {
      name: head["supplier.name"].trim(),
      addressLine1: text("supplier.addressLine1"),
      addressLine2: text("supplier.addressLine2"),
      postalCode: text("supplier.postalCode"),
      city: text("supplier.city"),
      countryCode: text("supplier.countryCode")?.toUpperCase() ?? null,
      vatId: text("supplier.vatId")?.replace(/\s/g, "").toUpperCase() ?? null,
      taxNumber: text("supplier.taxNumber"),
      iban: text("supplier.iban")?.replace(/\s/g, "").toUpperCase() ?? null,
    },
    buyer: {
      name: text("buyer.name"),
      addressLine1: null,
      addressLine2: null,
      postalCode: null,
      city: null,
      countryCode: null,
      vatId: text("buyer.vatId")?.replace(/\s/g, "").toUpperCase() ?? null,
    },
    lines,
    taxBreakdown,
    documentAllowanceCharges: [],
    documentTotals: {
      lineTotal: amount(head["documentTotals.lineTotal"], "documentTotals.lineTotal", SCALE.amount),
      allowanceTotal: null,
      chargeTotal: null,
      taxBasisTotal: null,
      taxTotal: amount(head["documentTotals.taxTotal"], "documentTotals.taxTotal", SCALE.amount),
      grandTotal: amount(head["documentTotals.grandTotal"], "documentTotals.grandTotal", SCALE.amount),
      prepaidAmount: null,
      roundingAmount: null,
      duePayable: amount(head["documentTotals.duePayable"], "documentTotals.duePayable", SCALE.amount),
    },
  };

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const parsed = incomingInvoiceSchema.safeParse(candidate);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = formPath(issue.path);
      if (!errors[path]) errors[path] = issue.message;
    }
    return { ok: false, errors };
  }
  return { ok: true, invoice: parsed.data };
}

/** zod-Pfad → Formularpfad. `servicePeriod.end` steht im Formular als `servicePeriodEnd`. */
function formPath(path: ReadonlyArray<PropertyKey>): string {
  const joined = path.map(String).join(".");
  if (joined === "servicePeriod" || joined === "servicePeriod.end") return "servicePeriodEnd";
  if (joined === "servicePeriod.start") return "servicePeriodStart";
  return joined || "form";
}

/**
 * Der korrigierte Beleg als Argumente fuer `save_incoming_review`: nur die
 * korrigierbaren Spalten (Positivliste der RPC), Positionen vollstaendig.
 */
export function reviewPayload(invoice: IncomingInvoice): { invoice: Record<string, Json>; lines: Json[] } {
  const payload = toPersistPayload(invoice, null);
  const picked: Record<string, Json> = {};
  for (const column of EDITABLE_COLUMNS) {
    const value = payload.invoice[column];
    picked[column] = value === undefined ? null : value;
  }
  return { invoice: picked, lines: payload.lines as Json[] };
}

/** Spiegelt `v_editable` in `save_incoming_review` (Migration 20261019120000). */
const EDITABLE_COLUMNS = [
  "document_type", "external_number", "external_number_normalized",
  "issue_date", "service_date", "service_period_start", "service_period_end",
  "buyer_reference", "purchase_order_reference", "currency",
  "document_line_total", "document_tax_basis_total", "document_tax_total",
  "document_grand_total", "document_due_payable", "tax_breakdown",
  "buyer_name", "buyer_vat_id",
  "supplier_name", "supplier_address_line1", "supplier_address_line2", "supplier_postal_code",
  "supplier_city", "supplier_country_code", "supplier_vat_id", "supplier_tax_number", "supplier_iban",
] as const;

// ---------------------------------------------------------------------------
// Markierungen
// ---------------------------------------------------------------------------

/** Pfade der Bewertung, die im Formular anders heissen. */
const PATH_ALIAS: Record<string, string> = { documentKind: "documentType" };

const LABEL: Record<string, string> = {
  ...Object.fromEntries(HEAD_FIELDS.map((field) => [field.key, field.label])),
  documentKind: "Belegart",
  currency: "Währung",
  taxNotes: "Vermerke zur Umsatzsteuer",
};

export function reviewFieldLabel(path: string): string {
  const line = /^lines\.(\d+)\.(.+)$/.exec(path);
  if (line) {
    const field = LINE_FIELDS.find((entry) => entry.key === line[2]);
    return `Position ${Number(line[1]) + 1}: ${field?.label ?? line[2]}`;
  }
  const group = /^taxBreakdown\.(\d+)\.(.+)$/.exec(path);
  if (group) {
    const field = TAX_FIELDS.find((entry) => entry.key === group[2]);
    return `Steuergruppe ${Number(group[1]) + 1}: ${field?.label ?? group[2]}`;
  }
  const dropped = /^taxBreakdownDropped\.(\d+)\./.exec(path);
  if (dropped) return `Steuergruppe ${Number(dropped[1]) + 1} (nicht übernommen)`;
  return LABEL[path] ?? path;
}

/**
 * Alle markierten Felder, in stabiler Reihenfolge. `field` ist der Pfad im
 * Formular — oder `null`, wenn es dafuer kein Eingabefeld gibt (Waehrung,
 * Vermerke, eine verworfene Steuergruppe). Auch diese muessen sichtbar und
 * quittierbar sein: Eine Markierung, die nirgends erscheint, ist keine.
 */
export function incomingPendingFields(
  confidence: unknown,
  values: ReviewValues,
): Array<PendingField & { hasField: boolean }> {
  const parsed = fieldConfidenceSchema.safeParse(confidence);
  if (!parsed.success) return [];
  const map: FieldConfidenceMap = parsed.data;

  return Object.entries(map)
    .filter(([, entry]) => entry.level === "unsure")
    .map(([path, entry]) => {
      const field = PATH_ALIAS[path] ?? path;
      return {
        path,
        field,
        label: reviewFieldLabel(path),
        reasons: entry.reasons,
        ...(entry.alternative !== undefined ? { alternative: entry.alternative } : {}),
        hasField: hasFormField(field, values),
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path, "de", { numeric: true }));
}

/** Ursprungsindex je aktueller Zeile; `null` fuer eine im Review angelegte. */
export type Origins = ReadonlyArray<number | null>;

/**
 * Formularpfad einer Markierung auf den aktuellen Stand der Listen abbilden
 * (Review Spec 11, Befund S1: markiert wird ein Wert, nicht eine
 * Zeilennummer).
 *
 * - `undefined`: Die Zeile ist geloescht — ihr Wert ist nicht mehr Teil des
 *   Belegs, die Markierung entfaellt.
 * - `null`: Der Beleg hatte diese Zeile nie; die Markierung hat kein Feld und
 *   steht bei den Hinweisen ohne Eingabefeld.
 */
export function relocate(
  field: string,
  lineOrigins: Origins,
  taxOrigins: Origins,
  /** Wie viele Zeilen der gespeicherte Beleg hatte — vor jedem Loeschen. */
  initial: { lines: number; taxBreakdown: number },
): string | null | undefined {
  for (const [prefix, pattern, origins, count] of [
    ["lines", /^lines\.(\d+)\.(.+)$/, lineOrigins, initial.lines],
    ["taxBreakdown", /^taxBreakdown\.(\d+)\.(.+)$/, taxOrigins, initial.taxBreakdown],
  ] as const) {
    const match = pattern.exec(field);
    if (!match) continue;
    const origin = Number(match[1]);
    if (origin >= count) return null;
    const index = origins.indexOf(origin);
    return index === -1 ? undefined : `${prefix}.${index}.${match[2]}`;
  }
  return field;
}

function hasFormField(field: string, values: ReviewValues): boolean {
  if (HEAD_FIELDS.some((entry) => entry.key === field)) return true;
  const line = /^lines\.(\d+)\.(.+)$/.exec(field);
  if (line) return Number(line[1]) < values.lines.length && LINE_FIELDS.some((entry) => entry.key === line[2]);
  const group = /^taxBreakdown\.(\d+)\.(.+)$/.exec(field);
  if (group) return Number(group[1]) < values.taxBreakdown.length && TAX_FIELDS.some((entry) => entry.key === group[2]);
  return false;
}

// ---------------------------------------------------------------------------
// Unterschied zum Schnappschuss
// ---------------------------------------------------------------------------

export type SnapshotChange = { label: string; before: string; after: string };

const COLUMN_LABEL: Record<string, string> = {
  document_type: "Belegart",
  external_number: "Rechnungsnummer",
  issue_date: "Rechnungsdatum",
  service_date: "Leistungsdatum",
  service_period_start: "Leistungszeitraum von",
  service_period_end: "Leistungszeitraum bis",
  buyer_reference: "Käuferreferenz",
  purchase_order_reference: "Bestellnummer",
  document_line_total: "Summe Positionen",
  document_tax_total: "Umsatzsteuer gesamt",
  document_grand_total: "Bruttobetrag",
  document_due_payable: "Zahlbetrag",
  tax_breakdown: "Steueraufschlüsselung",
  buyer_name: "Empfänger",
  buyer_vat_id: "USt-IdNr. des Empfängers",
  supplier_name: "Lieferant",
  supplier_address_line1: "Straße",
  supplier_address_line2: "Adresszusatz",
  supplier_postal_code: "PLZ",
  supplier_city: "Ort",
  supplier_country_code: "Land",
  supplier_vat_id: "USt-IdNr.",
  supplier_tax_number: "Steuernummer",
  supplier_iban: "IBAN",
};

const LINE_COLUMN_LABEL: Record<string, string> = {
  description: "Bezeichnung",
  quantity: "Menge",
  unit_code: "Einheit",
  unit_price: "Einzelpreis",
  tax_rate: "USt-Satz",
  line_net: "Zeilenbetrag",
};

const snapshotSchema = z.object({
  invoice: z.record(z.string(), z.unknown()),
  lines: z.array(z.record(z.string(), z.unknown())),
});

/**
 * Was sich gegenueber dem Einlesen geaendert hat — Feld fuer Feld, Position
 * fuer Position. Verglichen wird nach **Wert**: `100` und `"100.00"` sind
 * derselbe Betrag (der Schnappschuss haelt Strings, PostgREST liefert Zahlen).
 *
 * Ohne Schnappschuss (Altbestand, Spec 19 Fundament) gibt es nichts zu
 * vergleichen — dann `null`, nicht eine leere Liste: „keine Aenderung" waere
 * eine Behauptung.
 */
export function snapshotDiff(
  snapshot: unknown,
  row: InvoiceRow,
  lines: readonly LineRow[],
): SnapshotChange[] | null {
  const parsed = snapshotSchema.safeParse(snapshot);
  if (!parsed.success) return null;
  const before = parsed.data;
  const current = row as unknown as Record<string, unknown>;
  const changes: SnapshotChange[] = [];

  for (const [column, label] of Object.entries(COLUMN_LABEL)) {
    if (!sameValue(before.invoice[column], current[column])) {
      changes.push({ label, before: display(before.invoice[column]), after: display(current[column]) });
    }
  }

  const beforeLines = new Map(before.lines.map((line) => [Number(line.position), line]));
  const afterLines = new Map(lines.map((line) => [line.position, line as unknown as Record<string, unknown>]));
  const positions = [...new Set([...beforeLines.keys(), ...afterLines.keys()])].sort((a, b) => a - b);

  for (const position of positions) {
    const old = beforeLines.get(position);
    const now = afterLines.get(position);
    if (!old || !now) {
      changes.push({
        label: `Position ${position}`,
        before: old ? display(old.description) : "—",
        after: now ? display(now.description) : "entfernt",
      });
      continue;
    }
    for (const [column, label] of Object.entries(LINE_COLUMN_LABEL)) {
      if (!sameValue(old[column], now[column])) {
        changes.push({ label: `Position ${position}: ${label}`, before: display(old[column]), after: display(now[column]) });
      }
    }
  }

  return changes;
}

function sameValue(a: unknown, b: unknown): boolean {
  const na = a === undefined || a === "" ? null : a;
  const nb = b === undefined || b === "" ? null : b;
  if (na === null || nb === null) return na === nb;
  if (isNumeric(na) && isNumeric(nb)) return new Decimal(String(na)).equals(new Decimal(String(nb)));
  if (typeof na === "object" || typeof nb === "object") return stableJson(na) === stableJson(nb);
  return String(na) === String(nb);
}

function isNumeric(value: unknown): boolean {
  return typeof value === "number" || (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value));
}

/** JSON mit sortierten Schluesseln und Zahlen nach Wert — fuer `tax_breakdown`. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  if (isNumeric(value)) return new Decimal(String(value)).toFixed();
  return JSON.stringify(value ?? null);
}

function display(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return `${value.length} Gruppe(n)`;
  if (typeof value === "object") return "geändert";
  return String(value).replace(/^(-?\d+)\.(\d+)$/, "$1,$2");
}
