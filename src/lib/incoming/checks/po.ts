import type { createClient } from "@/lib/supabase/server";
import {
  DEFAULT_TOLERANCES,
  matchInvoiceToOrders,
  type Assignment,
  type PoCandidate,
  type Tolerances,
} from "@/lib/incoming/match";
import {
  alphanumeric,
  normalizeExternalNumber,
  supplierKey,
  supplierNameKey,
  type IncomingInvoice,
} from "@/lib/incoming/schema";
import { toDecimal } from "@/lib/invoice/money";

/**
 * Bestellabgleich ausfuehren und speichern (Spec 21) — Teil der Pruefstufe.
 *
 * Laedt, was `matchInvoiceToOrders` braucht, und schreibt das Ergebnis ueber
 * `apply_po_match` (Gate `incoming_checks`). Den Status des Belegs setzt
 * danach `apply_incoming_checks` aus allen Befunden — der Freigabe-Guard aus
 * Spec 20 greift unveraendert.
 *
 * Alle Mengen und Preise kommen als **Text** aus der Datenbank (`::text`):
 * Der Abgleich rechnet mit Decimal, ein JS-`number` dazwischen waere die
 * Float-Strecke, die `rules/invoicing.md` ausschliesst.
 */

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type PoMatchOutcome = { ok: true } | { ok: false; code: string; error: string };

const fail = (code: string, error: string): PoMatchOutcome => ({ ok: false, code, error });

export async function applyPurchaseOrderMatch(
  supabase: Supabase,
  invoiceId: string,
  organizationId: string,
  invoice: IncomingInvoice,
  gateToken: string,
): Promise<PoMatchOutcome> {
  const { data: state, error: stateError } = await supabase
    .from("incoming_invoices")
    .select("purchase_order_id, po_assignment")
    .eq("id", invoiceId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (stateError || !state) return fail("po_state_unavailable", "Der Beleg ließ sich für den Bestellabgleich nicht laden.");

  const assignment: Assignment =
    state.po_assignment === "manual"
      ? { kind: "manual", purchaseOrderId: state.purchase_order_id }
      : { kind: "auto" };

  const { data: lineRows, error: linesError } = await supabase
    .from("incoming_invoice_lines")
    .select("id, position")
    .eq("incoming_invoice_id", invoiceId)
    .eq("organization_id", organizationId)
    .order("position", { ascending: true });
  if (linesError) return fail("po_lines_unavailable", "Die Positionen ließen sich nicht laden.");

  const lineIdByPosition = new Map((lineRows ?? []).map((row) => [row.position, row.id]));
  const invoiceLineIds = invoice.lines.map((line) => lineIdByPosition.get(line.position) ?? "");

  const candidates = await loadCandidates(supabase, organizationId, invoice, assignment);
  if (!candidates) return fail("po_candidates_unavailable", "Die Bestellungen ließen sich nicht laden.");

  const approvedElsewhere = await loadApprovedElsewhere(supabase, organizationId, invoiceId, candidates);
  if (!approvedElsewhere) return fail("po_quantities_unavailable", "Die bereits freigegebenen Mengen ließen sich nicht laden.");

  const tolerances = await loadTolerances(supabase, organizationId);
  if (!tolerances) return fail("po_tolerances_unavailable", "Die Toleranzen ließen sich nicht laden.");

  const result = matchInvoiceToOrders({
    invoice,
    invoiceLineIds,
    assignment,
    candidates,
    approvedElsewhere,
    tolerances,
  });

  const { error } = await supabase.rpc("apply_po_match", {
    p_invoice_id: invoiceId,
    // `null` muss als SQL-NULL ankommen; der Typgenerator fuehrt
    // Funktionsargumente nie als nullable (wie in `checks/apply.ts`).
    p_purchase_order_id: result.purchaseOrderId as string,
    p_assignment: result.assignment as string,
    p_match_status: result.status as string,
    p_matches: result.matches,
    p_findings: result.findings,
    p_gate_token: gateToken,
  });

  if (error) return fail("po_match_not_saved", "Das Ergebnis des Bestellabgleichs konnte nicht gespeichert werden.");
  return { ok: true };
}

const PO_COLUMNS =
  "id, order_number_normalized, supplier_key, supplier_name, supplier_vat_id, status, purchase_order_lines(id, line_number, article_number, description, quantity::text, unit_price::text)";

type PoRow = {
  id: string;
  order_number_normalized: string;
  supplier_key: string;
  supplier_name: string | null;
  supplier_vat_id: string | null;
  status: PoCandidate["status"];
  purchase_order_lines: Array<{
    id: string;
    line_number: number;
    article_number: string | null;
    description: string;
    quantity: string;
    unit_price: string;
  }>;
};

/** Kandidaten: gleiche Nummer, offene Bestellungen desselben Lieferanten, die manuell gesetzte. */
async function loadCandidates(
  supabase: Supabase,
  organizationId: string,
  invoice: IncomingInvoice,
  assignment: Assignment,
): Promise<PoCandidate[] | null> {
  const rows = new Map<string, PoRow>();
  const collect = (data: unknown) => {
    for (const row of (data ?? []) as PoRow[]) rows.set(row.id, row);
  };

  if (assignment.kind === "manual") {
    if (assignment.purchaseOrderId) {
      const { data, error } = await supabase
        .from("purchase_orders")
        .select(PO_COLUMNS)
        .eq("organization_id", organizationId)
        .eq("id", assignment.purchaseOrderId);
      if (error) return null;
      collect(data);
    }
  } else {
    const reference = invoice.purchaseOrderReference ? normalizeExternalNumber(invoice.purchaseOrderReference) : "";
    if (reference !== "") {
      const { data, error } = await supabase
        .from("purchase_orders")
        .select(PO_COLUMNS)
        .eq("organization_id", organizationId)
        .eq("order_number_normalized", reference)
        .limit(10);
      if (error) return null;
      collect(data);
    }

    const { data, error } = await supabase
      .from("purchase_orders")
      .select(PO_COLUMNS)
      .eq("organization_id", organizationId)
      .in("supplier_key", candidateSupplierKeys(invoice))
      .in("status", ["open", "partially_invoiced"])
      .limit(200);
    if (error) return null;
    collect(data);
  }

  return [...rows.values()].map((row) => ({
    id: row.id,
    orderNumberNormalized: row.order_number_normalized,
    supplierKey: row.supplier_key,
    supplierName: row.supplier_name,
    supplierVatId: row.supplier_vat_id,
    status: row.status,
    lines: row.purchase_order_lines.map((line) => ({
      id: line.id,
      lineNumber: line.line_number,
      articleNumber: line.article_number,
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.unit_price,
    })),
  }));
}

/**
 * Schluessel, unter denen eine Bestellung desselben Lieferanten liegen kann
 * (Review Spec 21, H4). Die Bestellung bildet ihren Schluessel aus dem, was das
 * ERP liefert — USt-IdNr., sonst Steuernummer, sonst Name; nie die IBAN. Gesucht
 * wird deshalb unter jedem dieser Merkmale der Rechnung, nicht nur unter ihrem
 * eigenen Schluessel. Ob es wirklich derselbe Lieferant ist, entscheidet danach
 * `compareSupplier`.
 */
function candidateSupplierKeys(invoice: IncomingInvoice): string[] {
  const { supplier } = invoice;
  const keys = [
    supplierKey(supplier),
    alphanumeric(supplier.vatId),
    supplier.taxNumber?.replace(/\D/g, "") ?? "",
    supplierNameKey(supplier.name),
  ];
  return [...new Set(keys.filter((key) => key !== ""))];
}

/** Bereits freigegebene Mengen je Bestellposition aus anderen Belegen (Teilrechnungen). */
async function loadApprovedElsewhere(
  supabase: Supabase,
  organizationId: string,
  invoiceId: string,
  candidates: readonly PoCandidate[],
): Promise<Record<string, string> | null> {
  const lineIds = candidates.flatMap((candidate) => candidate.lines.map((line) => line.id));
  if (lineIds.length === 0) return {};

  const { data, error } = await supabase
    .from("incoming_invoice_po_matches")
    .select("purchase_order_line_id, incoming_invoice_lines(quantity::text), incoming_invoices(status, document_type)")
    .eq("organization_id", organizationId)
    .neq("incoming_invoice_id", invoiceId)
    .in("purchase_order_line_id", lineIds);
  if (error) return null;

  const sums: Record<string, string> = {};
  for (const row of (data ?? []) as Array<{
    purchase_order_line_id: string;
    incoming_invoice_lines: { quantity: string | null } | null;
    incoming_invoices: { status: string; document_type: number } | null;
  }>) {
    const invoiceRow = row.incoming_invoices;
    const quantity = row.incoming_invoice_lines?.quantity;
    if (!invoiceRow || !quantity) continue;
    if (invoiceRow.status !== "approved" && invoiceRow.status !== "exported") continue;
    if (invoiceRow.document_type === 381) continue;
    sums[row.purchase_order_line_id] = toDecimal(sums[row.purchase_order_line_id] ?? "0").plus(toDecimal(quantity)).toFixed();
  }
  return sums;
}

async function loadTolerances(supabase: Supabase, organizationId: string): Promise<Tolerances | null> {
  const { data, error } = await supabase
    .from("purchase_order_tolerances")
    .select("price_relative::text, price_absolute::text, quantity_relative::text")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) return null;
  if (!data) return DEFAULT_TOLERANCES;
  return {
    priceRelative: data.price_relative,
    priceAbsolute: data.price_absolute,
    quantityRelative: data.quantity_relative,
  };
}
