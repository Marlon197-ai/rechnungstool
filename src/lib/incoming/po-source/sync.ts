import type { createClient } from "@/lib/supabase/server";
import { normalizeExternalNumber, supplierKey } from "@/lib/incoming/schema";
import type {
  PurchaseOrderRecord,
  PurchaseOrderSource,
  SourceProblem,
} from "@/lib/incoming/po-source/types";
import type { Json } from "@/lib/supabase/types";

/**
 * Sync einer Bestellquelle in den Mandanten (Spec 21).
 *
 * Der Sync kennt nur `PurchaseOrderSource` — ob dahinter eine CSV-Datei oder
 * spaeter ein ERP steht, ist ihm gleich. Er ist **mandantengebunden**: Jeder
 * Lauf schreibt in genau eine Organisation, und die RLS (bzw. beim ERP-Sync im
 * Worker der ausdrueckliche Parameter) haelt das fest.
 *
 * **Idempotent:** `upsert_purchase_order` vergleicht Kopf und Positionen und
 * schreibt bei gleichem Inhalt nichts. Ein zweiter Import derselben Datei
 * ergibt nur `unchanged`.
 */

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type SyncResult = {
  runId: string | null;
  created: number;
  updated: number;
  unchanged: number;
  rejected: number;
  problems: SourceProblem[];
};

/** Datensatz → Zeilen fuer die RPC. Rein; die Spaltennamen sind die der Tabellen. */
export function toOrderRows(record: PurchaseOrderRecord): { header: { [key: string]: Json }; lines: Array<{ [key: string]: Json }> } {
  return {
    header: {
      order_number: record.orderNumber,
      order_number_normalized: normalizeExternalNumber(record.orderNumber),
      order_date: record.orderDate,
      // Derselbe Schluessel wie auf der Eingangsseite — nur so trifft der
      // Abgleich „Lieferant der Bestellung = Rechnungslieferant".
      supplier_key: supplierKey({
        name: record.supplier.name,
        addressLine1: null,
        addressLine2: null,
        postalCode: null,
        city: null,
        countryCode: null,
        vatId: record.supplier.vatId,
        taxNumber: record.supplier.taxNumber,
        iban: null,
      }),
      supplier_name: record.supplier.name,
      supplier_vat_id: record.supplier.vatId,
    },
    lines: record.lines.map((line) => ({
      line_number: line.lineNumber,
      article_number: line.articleNumber,
      description: line.description,
      quantity: line.quantity,
      unit_code: line.unitCode,
      unit_price: line.unitPrice,
      tax_rate: line.taxRate,
    })),
  };
}

export async function syncPurchaseOrders(
  supabase: Supabase,
  organizationId: string,
  source: PurchaseOrderSource,
  meta: { rowsTotal: number; rejectedBySource: number },
): Promise<SyncResult> {
  const result: SyncResult = { runId: null, created: 0, updated: 0, unchanged: 0, rejected: meta.rejectedBySource, problems: [] };
  let index = 0;

  for await (const record of source.fetch(null)) {
    index += 1;
    const rows = toOrderRows(record);
    const normalized = rows.header.order_number_normalized;
    if (typeof normalized !== "string" || normalized === "") {
      result.rejected += 1;
      result.problems.push({ line: index, field: "orderNumber", code: "invalid" });
      continue;
    }

    const { data, error } = await supabase.rpc("upsert_purchase_order", {
      p_organization_id: organizationId,
      p_source: source.id,
      p_external_id: record.externalId,
      p_header: rows.header,
      p_lines: rows.lines,
    });

    if (error || (data !== "created" && data !== "updated" && data !== "unchanged")) {
      // Typischer Fall: eine entfallene Position, auf die schon eine Rechnung
      // verweist (Fremdschluessel). Die Bestellung bleibt dann, wie sie war.
      result.rejected += 1;
      result.problems.push({
        line: index,
        field: null,
        code: error?.code === "23503" ? "order_line_in_use" : "order_not_saved",
      });
      continue;
    }

    result[data] += 1;
  }

  result.problems = [...source.problems, ...result.problems].slice(0, 1000);

  const { data: run } = await supabase
    .from("purchase_order_sync_runs")
    .insert({
      organization_id: organizationId,
      source: source.id,
      rows_total: meta.rowsTotal,
      orders_created: result.created,
      orders_updated: result.updated,
      orders_unchanged: result.unchanged,
      orders_rejected: result.rejected,
      problems: result.problems,
    })
    .select("id")
    .single();

  result.runId = run?.id ?? null;
  return result;
}
