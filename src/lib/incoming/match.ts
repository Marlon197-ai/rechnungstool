import { toDecimal, type Decimal } from "@/lib/invoice/money";
import {
  alphanumeric,
  normalizeExternalNumber,
  supplierNameKey,
  type IncomingFindingSeverity,
  type IncomingInvoice,
  type IncomingSupplier,
} from "@/lib/incoming/schema";

/**
 * Bestellabgleich (Spec 21) — 2-Wege: Bestellung ↔ Rechnung. Eine reine
 * Funktion: Was sie braucht (Kandidaten, bereits freigegebene Mengen,
 * Toleranzen), reicht der Aufrufer herein; sie liest nichts und rechnet nur
 * mit Decimal.
 *
 * **Zuordnung** in dieser Reihenfolge:
 *   0. Manuell gesetzt oder geloest → genau das.
 *   1. Bestellnummer der Rechnung (BT-13), normalisiert → exakter Treffer.
 *   2. Sonst: genau **eine** offene Bestellung desselben Lieferanten, deren
 *      Summe innerhalb der Preistoleranz zur Nettosumme passt → Vorschlag mit
 *      `warning`, keine stille Zuordnung. Mehrere → keine Zuordnung, je
 *      Kandidat ein Befund.
 *   3. Sonst: `no_po` (`warning`).
 *
 * **Positionen** ueber Bestellpositions-Referenz (BT-132), sonst
 * Artikelnummer (BT-155), sonst normalisierte Beschreibung. Was nicht
 * eindeutig passt, wird gemeldet, nicht geraten.
 *
 * **Pruefungen je zugeordneter Position:** Lieferant der Bestellung =
 * Rechnungslieferant (`error` bei abweichendem Steuermerkmal, `warning` wenn
 * nicht vergleichbar — `compareSupplier`), Einzelpreis innerhalb der Toleranz
 * (`warning`), Menge ≤ bestellt abzueglich bereits freigegebener Rechnungen
 * plus Mengentoleranz (`error`, Ueberfakturierung ueber mehrere Teilrechnungen).
 * Grenzen sind inklusive: genau auf der Kante ist noch in Ordnung.
 *
 * Gutschriften (381) werden nicht abgeglichen — sie fakturieren nichts.
 */

export type PoLine = {
  id: string;
  lineNumber: number;
  articleNumber: string | null;
  description: string;
  /** Dezimal-String. */
  quantity: string;
  /** Netto je Einheit, Dezimal-String. */
  unitPrice: string;
};

export type PoCandidate = {
  id: string;
  orderNumberNormalized: string;
  supplierKey: string;
  /** Lieferantenmerkmale der Bestellung, so wie die Quelle sie liefert (Review Spec 21, H4). */
  supplierName: string | null;
  supplierVatId: string | null;
  status: "open" | "partially_invoiced" | "closed";
  lines: PoLine[];
};

/** Prozent bzw. Euro als Dezimal-String, z. B. `0.5` (= 0,5 %) und `1.00`. */
export type Tolerances = {
  priceRelative: string;
  priceAbsolute: string;
  quantityRelative: string;
};

export const DEFAULT_TOLERANCES: Tolerances = {
  priceRelative: "0.5",
  priceAbsolute: "1.00",
  quantityRelative: "0",
};

export type Assignment =
  | { kind: "auto" }
  | { kind: "manual"; purchaseOrderId: string | null };

export type MatchInput = {
  invoice: IncomingInvoice;
  /** `incoming_invoice_lines.id` je Position (Index = Position − 1). */
  invoiceLineIds: readonly string[];
  assignment: Assignment;
  candidates: readonly PoCandidate[];
  /** Bereits freigegebene Menge je Bestellposition aus **anderen** Rechnungen. */
  approvedElsewhere: Readonly<Record<string, string>>;
  tolerances: Tolerances;
};

export type PoMatchStatus = "matched" | "partial" | "mismatch" | "no_po";

export type PoFinding = {
  type: "po_mismatch";
  severity: IncomingFindingSeverity;
  code: string;
  fieldPath: string | null;
  relatedPurchaseOrderId: string | null;
};

export type PoLineMatch = {
  invoiceLineId: string;
  purchaseOrderLineId: string;
  matchedBy: "order_line_reference" | "article_number" | "description";
};

export type MatchResult = {
  purchaseOrderId: string | null;
  assignment: "auto" | "manual" | null;
  status: PoMatchStatus | null;
  matches: PoLineMatch[];
  findings: PoFinding[];
};

const OPEN: ReadonlySet<PoCandidate["status"]> = new Set(["open", "partially_invoiced"]);

function finding(
  severity: IncomingFindingSeverity,
  code: string,
  fieldPath: string | null = null,
  relatedPurchaseOrderId: string | null = null,
): PoFinding {
  return { type: "po_mismatch", severity, code, fieldPath, relatedPurchaseOrderId };
}

/** Kleinbuchstaben, Leerraum gefaltet, Satzzeichen weg — „Kabelbinder, schwarz" = „kabelbinder schwarz". */
export function normalizeDescription(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function normalizeArticle(value: string | null): string | null {
  const normalized = value?.trim().toUpperCase() ?? "";
  return normalized === "" ? null : normalized;
}

/** Summe einer Bestellung: Σ Menge × Preis. */
export function orderTotal(order: PoCandidate): Decimal {
  return order.lines.reduce(
    (total, line) => total.plus(toDecimal(line.quantity).times(toDecimal(line.unitPrice))),
    toDecimal("0"),
  );
}

/** Erlaubte Abweichung bei einem Referenzwert: die grosszuegigere von relativ und absolut. */
export function priceAllowance(reference: Decimal, tolerances: Tolerances): Decimal {
  const relative = reference.abs().times(toDecimal(tolerances.priceRelative)).dividedBy(100);
  const absolute = toDecimal(tolerances.priceAbsolute);
  return relative.greaterThan(absolute) ? relative : absolute;
}

export type SupplierComparison = "same" | "different" | "unverifiable";

/**
 * Lieferant der Bestellung ↔ Rechnungslieferant (Review Spec 21, H4).
 *
 * Verglichen wird, was **beide** Seiten fuehren — nicht der `supplier_key`.
 * Der entsteht auf jeder Seite aus dem staerksten vorhandenen Merkmal; fuehrt
 * das ERP nur den Namen und die Rechnung die USt-IdNr., waeren die Schluessel
 * verschieden, obwohl es derselbe Lieferant ist.
 *
 *   1. USt-IdNr. auf beiden Seiten → gleich oder `different`.
 *   2. Sonst Steuernummer auf beiden Seiten → gleich oder `different`.
 *   3. Sonst der Name: gleich → `same`; abweichend oder fehlend →
 *      `unverifiable`. Ein abweichender Name allein ist kein Beweis fuer einen
 *      anderen Lieferanten (Firmierung, Tippfehler), sperrt also nicht.
 *
 * Die Steuernummer der Bestellung steht nicht in einer eigenen Spalte, sondern
 * nur im Schluessel: Ohne USt-IdNr. bildet `supplierKey` ihn aus der
 * Steuernummer (nur Ziffern), sonst aus dem Namen.
 */
export function compareSupplier(supplier: IncomingSupplier, order: PoCandidate): SupplierComparison {
  const invoiceVat = alphanumeric(supplier.vatId);
  const orderVat = alphanumeric(order.supplierVatId);
  if (invoiceVat && orderVat) return invoiceVat === orderVat ? "same" : "different";

  const invoiceTax = supplier.taxNumber?.replace(/\D/g, "") ?? "";
  const orderTax = orderTaxNumber(order);
  if (invoiceTax && orderTax) return invoiceTax === orderTax ? "same" : "different";

  const invoiceName = normalizeDescription(supplier.name);
  const orderName = order.supplierName ? normalizeDescription(order.supplierName) : "";
  return invoiceName !== "" && invoiceName === orderName ? "same" : "unverifiable";
}

function orderTaxNumber(order: PoCandidate): string {
  if (alphanumeric(order.supplierVatId)) return "";
  if (!/^\d+$/.test(order.supplierKey)) return "";
  if (order.supplierName && supplierNameKey(order.supplierName) === order.supplierKey) return "";
  return order.supplierKey;
}

/** Netto der Rechnung fuer den Summenvergleich (Stufe 2): BT-109, sonst BT-106, sonst Σ BT-131. */
function invoiceNet(invoice: IncomingInvoice): Decimal | null {
  const totals = invoice.documentTotals;
  const value = totals.taxBasisTotal ?? totals.lineTotal;
  if (value !== null) return toDecimal(value);
  if (invoice.lines.length === 0 || invoice.lines.some((line) => line.lineNet === null)) return null;
  return invoice.lines.reduce((sum, line) => sum.plus(toDecimal(line.lineNet ?? "0")), toDecimal("0"));
}

export function matchInvoiceToOrders(input: MatchInput): MatchResult {
  const { invoice, assignment, candidates } = input;

  if (invoice.documentType === 381) {
    return { purchaseOrderId: null, assignment: null, status: null, matches: [], findings: [] };
  }

  const findings: PoFinding[] = [];
  let order: PoCandidate | null = null;
  let assignedBy: "auto" | "manual" = "auto";

  if (assignment.kind === "manual") {
    assignedBy = "manual";
    if (assignment.purchaseOrderId === null) {
      return { purchaseOrderId: null, assignment: "manual", status: "no_po", matches: [], findings: [finding("warning", "po_missing")] };
    }
    order = candidates.find((candidate) => candidate.id === assignment.purchaseOrderId) ?? null;
    if (!order) {
      return {
        purchaseOrderId: null,
        assignment: "manual",
        status: "no_po",
        matches: [],
        findings: [finding("warning", "po_assigned_not_found")],
      };
    }
  } else {
    const reference = invoice.purchaseOrderReference ? normalizeExternalNumber(invoice.purchaseOrderReference) : "";

    if (reference !== "") {
      const byNumber = candidates.filter((candidate) => candidate.orderNumberNormalized === reference);
      if (byNumber.length === 1) {
        order = byNumber[0];
      } else if (byNumber.length > 1) {
        // Dieselbe Nummer aus zwei Quellen — nicht raten.
        for (const candidate of byNumber) findings.push(finding("warning", "po_ambiguous", "purchaseOrderReference", candidate.id));
        return { purchaseOrderId: null, assignment: "auto", status: "no_po", matches: [], findings };
      } else {
        findings.push(finding("warning", "po_reference_unknown", "purchaseOrderReference"));
      }
    }

    if (!order) {
      const net = invoiceNet(invoice);
      // Ohne Nummer nur Bestellungen, deren Lieferant nachweislich derselbe ist.
      const sameSupplier = candidates.filter(
        (candidate) => OPEN.has(candidate.status) && compareSupplier(invoice.supplier, candidate) === "same",
      );
      const fitting =
        net === null
          ? []
          : sameSupplier.filter((candidate) => {
              const total = orderTotal(candidate);
              return total.minus(net).abs().lessThanOrEqualTo(priceAllowance(total, input.tolerances));
            });

      if (fitting.length === 1) {
        order = fitting[0];
        findings.push(finding("warning", "po_assigned_by_amount", null, order.id));
      } else if (fitting.length > 1) {
        for (const candidate of fitting) findings.push(finding("warning", "po_ambiguous", null, candidate.id));
        return { purchaseOrderId: null, assignment: "auto", status: "no_po", matches: [], findings };
      } else {
        findings.push(finding("warning", "po_missing"));
        return { purchaseOrderId: null, assignment: "auto", status: "no_po", matches: [], findings };
      }
    }
  }

  const supplierComparison = compareSupplier(invoice.supplier, order);
  if (supplierComparison === "different") {
    findings.push(finding("error", "po_supplier_mismatch", "supplier", order.id));
  } else if (supplierComparison === "unverifiable") {
    findings.push(finding("warning", "po_supplier_unverified", "supplier", order.id));
  }

  const { matches, unmatched } = matchLines(invoice, input.invoiceLineIds, order);

  for (const index of unmatched) {
    findings.push(finding("warning", "po_line_unmatched", `lines.${index}`));
  }

  findings.push(...checkMatchedLines(invoice, input.invoiceLineIds, order, matches, input));

  const hasDeviation = findings.some(
    (entry) => entry.severity === "error" || entry.code === "po_price_deviation",
  );
  const status: PoMatchStatus = hasDeviation ? "mismatch" : unmatched.length > 0 ? "partial" : "matched";

  return { purchaseOrderId: order.id, assignment: assignedBy, status, matches, findings };
}

function matchLines(
  invoice: IncomingInvoice,
  invoiceLineIds: readonly string[],
  order: PoCandidate,
): { matches: PoLineMatch[]; unmatched: number[] } {
  const matches: PoLineMatch[] = [];
  const unmatched: number[] = [];

  invoice.lines.forEach((line, index) => {
    const invoiceLineId = invoiceLineIds[index];
    if (!invoiceLineId) {
      unmatched.push(index);
      return;
    }

    const reference = line.orderLineReference?.trim() ?? "";
    if (/^\d{1,4}$/.test(reference)) {
      const hit = order.lines.filter((poLine) => poLine.lineNumber === Number(reference));
      if (hit.length === 1) {
        matches.push({ invoiceLineId, purchaseOrderLineId: hit[0].id, matchedBy: "order_line_reference" });
        return;
      }
    }

    const article = normalizeArticle(line.articleNumber);
    if (article) {
      const hit = order.lines.filter((poLine) => normalizeArticle(poLine.articleNumber) === article);
      if (hit.length === 1) {
        matches.push({ invoiceLineId, purchaseOrderLineId: hit[0].id, matchedBy: "article_number" });
        return;
      }
    }

    const description = normalizeDescription(line.description);
    const hit = order.lines.filter((poLine) => normalizeDescription(poLine.description) === description);
    if (description !== "" && hit.length === 1) {
      matches.push({ invoiceLineId, purchaseOrderLineId: hit[0].id, matchedBy: "description" });
      return;
    }

    unmatched.push(index);
  });

  return { matches, unmatched };
}

function checkMatchedLines(
  invoice: IncomingInvoice,
  invoiceLineIds: readonly string[],
  order: PoCandidate,
  matches: readonly PoLineMatch[],
  input: MatchInput,
): PoFinding[] {
  const findings: PoFinding[] = [];
  const poLineById = new Map(order.lines.map((poLine) => [poLine.id, poLine]));
  const indexById = new Map(invoiceLineIds.map((id, index) => [id, index]));

  // Mengen je Bestellposition aufsummieren: Zwei Rechnungspositionen auf
  // dieselbe Bestellposition zaehlen zusammen.
  const invoicedHere = new Map<string, { quantity: Decimal; indexes: number[] }>();

  for (const match of matches) {
    const poLine = poLineById.get(match.purchaseOrderLineId);
    const index = indexById.get(match.invoiceLineId);
    if (!poLine || index === undefined) continue;
    const line = invoice.lines[index];

    if (line.unitPrice !== null) {
      const base = line.priceBaseQuantity === null ? toDecimal("1") : toDecimal(line.priceBaseQuantity);
      const invoicePrice = toDecimal(line.unitPrice).dividedBy(base);
      const orderPrice = toDecimal(poLine.unitPrice);
      if (invoicePrice.minus(orderPrice).abs().greaterThan(priceAllowance(orderPrice, input.tolerances))) {
        findings.push(finding("warning", "po_price_deviation", `lines.${index}.unitPrice`, order.id));
      }
    }

    if (line.quantity === null) {
      findings.push(finding("warning", "po_line_quantity_missing", `lines.${index}.quantity`, order.id));
      continue;
    }

    const entry = invoicedHere.get(poLine.id) ?? { quantity: toDecimal("0"), indexes: [] };
    entry.quantity = entry.quantity.plus(toDecimal(line.quantity));
    entry.indexes.push(index);
    invoicedHere.set(poLine.id, entry);
  }

  for (const [poLineId, { quantity, indexes }] of invoicedHere) {
    const poLine = poLineById.get(poLineId);
    if (!poLine) continue;
    const ordered = toDecimal(poLine.quantity);
    const already = toDecimal(input.approvedElsewhere[poLineId] ?? "0");
    const allowed = ordered
      .minus(already)
      .plus(ordered.times(toDecimal(input.tolerances.quantityRelative)).dividedBy(100));

    if (quantity.greaterThan(allowed)) {
      for (const index of indexes) {
        findings.push(finding("error", "po_over_invoiced", `lines.${index}.quantity`, order.id));
      }
    }
  }

  return findings;
}
