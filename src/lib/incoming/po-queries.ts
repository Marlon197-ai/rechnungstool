import { createClient } from "@/lib/supabase/server";
import { DEFAULT_TOLERANCES, type Tolerances } from "@/lib/incoming/match";

/**
 * Lesende Abfragen zum Bestellabgleich (Spec 21). Zusaetzlich zur RLS
 * explizit auf den Mandanten gefiltert (Defense in Depth). Mengen und Preise
 * als Text — angezeigt wird, was gespeichert ist, nicht ein Float davon.
 */

export async function listPurchaseOrders(organizationId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("purchase_orders")
    .select("id, order_number, order_date, supplier_name, supplier_key, status, synced_at, purchase_order_lines(quantity::text, unit_price::text)")
    .eq("organization_id", organizationId)
    .order("order_date", { ascending: false, nullsFirst: false })
    .order("order_number", { ascending: true })
    .limit(200);
  if (error) throw new Error("Bestellungen konnten nicht geladen werden.");
  return data ?? [];
}

export async function listSyncRuns(organizationId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("purchase_order_sync_runs")
    .select("id, source, started_at, rows_total, orders_created, orders_updated, orders_unchanged, orders_rejected, problems")
    .eq("organization_id", organizationId)
    .order("started_at", { ascending: false })
    .limit(5);
  if (error) throw new Error("Importläufe konnten nicht geladen werden.");
  return data ?? [];
}

export async function getTolerances(organizationId: string): Promise<Tolerances> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("purchase_order_tolerances")
    .select("price_relative::text, price_absolute::text, quantity_relative::text")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw new Error("Toleranzen konnten nicht geladen werden.");
  return data
    ? { priceRelative: data.price_relative, priceAbsolute: data.price_absolute, quantityRelative: data.quantity_relative }
    : DEFAULT_TOLERANCES;
}

/** Abgleichsansicht eines Belegs: zugeordnete Bestellung, Matches, waehlbare Bestellungen. */
export async function getMatchView(invoiceId: string, organizationId: string, supplierKey: string | null, purchaseOrderId: string | null) {
  const supabase = await createClient();

  const [order, matches, assignable] = await Promise.all([
    purchaseOrderId
      ? supabase
          .from("purchase_orders")
          .select("id, order_number, order_date, supplier_name, status, purchase_order_lines(id, line_number, article_number, description, quantity::text, unit_price::text, unit_code)")
          .eq("organization_id", organizationId)
          .eq("id", purchaseOrderId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase
      .from("incoming_invoice_po_matches")
      .select("incoming_invoice_line_id, purchase_order_line_id, matched_by")
      .eq("organization_id", organizationId)
      .eq("incoming_invoice_id", invoiceId),
    supabase
      .from("purchase_orders")
      .select("id, order_number, order_date, supplier_name, status")
      .eq("organization_id", organizationId)
      .or(supplierKey ? `status.neq.closed,supplier_key.eq.${quote(supplierKey)}` : "status.neq.closed")
      .order("order_date", { ascending: false, nullsFirst: false })
      .limit(100),
  ]);

  if (order.error || matches.error || assignable.error) {
    throw new Error("Der Bestellabgleich konnte nicht geladen werden.");
  }

  return { order: order.data, matches: matches.data ?? [], assignable: assignable.data ?? [] };
}

/** Wert fuer einen PostgREST-`or()`-Filter, maskiert (wie `quoteForOr` in invoice/queries.ts). */
function quote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
