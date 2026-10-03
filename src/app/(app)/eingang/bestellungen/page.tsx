import Link from "next/link";
import { ArrowLeft, ClipboardList } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { PoImportForm } from "@/components/incoming/po-import-form";
import { ToleranceForm } from "@/components/incoming/tolerance-form";
import { formatDate, formatDateTime, formatEuro } from "@/lib/invoice/format";
import { toDecimal } from "@/lib/invoice/money";
import { PURCHASE_ORDER_STATUS_LABEL, SYNC_PROBLEM_TEXT } from "@/lib/incoming/labels";
import { getTolerances, listPurchaseOrders, listSyncRuns } from "@/lib/incoming/po-queries";
import { requireActiveOrg } from "@/lib/tenant/active-org";

/**
 * Bestellungen (Spec 21): Import per CSV, Ergebnis der letzten Laeufe,
 * Toleranzen des Abgleichs und die Liste. Bestellungen werden hier nicht
 * angelegt oder bearbeitet — fuehrend ist die Quelle (CSV, spaeter das ERP).
 */
export const dynamic = "force-dynamic";

type RunProblem = { line: number; field: string | null; code: string };

export default async function BestellungenPage() {
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const [orders, runs, tolerances] = await Promise.all([
    listPurchaseOrders(activeOrg.id),
    listSyncRuns(activeOrg.id),
    getTolerances(activeOrg.id),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <Link
        href="/eingang"
        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 self-start text-sm transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <ArrowLeft className="size-4" aria-hidden />
        Eingang
      </Link>

      <PageHeader
        title="Bestellungen"
        description="Bestellungen aus dem ERP oder einer CSV-Datei. Jede Eingangsrechnung wird dagegen abgeglichen: Lieferant, Preis und Menge."
      />

      <section className="border-border bg-surface-1 ring-elevated flex flex-col gap-4 rounded-xl border p-5" aria-labelledby="import-heading">
        <h2 id="import-heading" className="text-sm font-medium">
          Import
        </h2>
        <PoImportForm />

        {runs.length > 0 && (
          <div className="flex flex-col gap-2">
            <h3 className="text-muted-foreground text-xs font-medium">Letzte Importläufe</h3>
            <ul className="divide-border/60 flex flex-col divide-y text-sm">
              {runs.map((run) => {
                const problems = (Array.isArray(run.problems) ? run.problems : []) as RunProblem[];
                return (
                  <li key={run.id} className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0">
                    <span className="tabular-nums">
                      {formatDateTime(run.started_at)} · {run.rows_total} Zeilen · {run.orders_created} neu ·{" "}
                      {run.orders_updated} aktualisiert · {run.orders_unchanged} unverändert ·{" "}
                      <span className={run.orders_rejected > 0 ? "text-destructive" : undefined}>
                        {run.orders_rejected} abgewiesen
                      </span>
                    </span>
                    {problems.length > 0 && (
                      <ul className="text-muted-foreground list-disc pl-5 text-xs">
                        {problems.slice(0, 10).map((problem) => (
                          <li key={`${problem.line}-${problem.field}-${problem.code}`}>
                            Zeile {problem.line}
                            {problem.field ? ` (${problem.field})` : ""}: {SYNC_PROBLEM_TEXT[problem.code] ?? problem.code}
                          </li>
                        ))}
                        {problems.length > 10 && <li>… und {problems.length - 10} weitere</li>}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      <section className="border-border bg-surface-1 ring-elevated flex flex-col gap-3 rounded-xl border p-5" aria-labelledby="tolerance-heading">
        <h2 id="tolerance-heading" className="text-sm font-medium">
          Toleranzen des Abgleichs
        </h2>
        <ToleranceForm tolerances={tolerances} />
      </section>

      {orders.length === 0 ? (
        <EmptyState
          icon={ClipboardList}
          title="Noch keine Bestellungen"
          description="Importieren Sie Bestellungen als CSV nach der Vorlage. Danach werden Eingangsrechnungen automatisch dagegen abgeglichen."
          action={null}
        />
      ) : (
        <div className="border-border bg-surface-1 ring-elevated overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[44rem] text-sm">
            <thead className="text-muted-foreground border-border border-b text-left">
              <tr>
                <th className="px-4 py-2.5 font-medium">Bestellnr.</th>
                <th className="px-4 py-2.5 font-medium">Lieferant</th>
                <th className="px-4 py-2.5 font-medium">Datum</th>
                <th className="px-4 py-2.5 text-right font-medium">Positionen</th>
                <th className="px-4 py-2.5 text-right font-medium">Netto</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => {
                const net = order.purchase_order_lines.reduce(
                  (sum, line) => sum.plus(toDecimal(line.quantity).times(toDecimal(line.unit_price))),
                  toDecimal("0"),
                );
                return (
                  <tr key={order.id} className="border-border/60 border-b last:border-0">
                    <td className="px-4 py-2.5 font-medium">{order.order_number}</td>
                    <td className="text-muted-foreground px-4 py-2.5">{order.supplier_name ?? order.supplier_key}</td>
                    <td className="text-muted-foreground px-4 py-2.5 tabular-nums">
                      {order.order_date ? formatDate(order.order_date) : "—"}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{order.purchase_order_lines.length}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatEuro(net.toFixed(2))}</td>
                    <td className="px-4 py-2.5">{PURCHASE_ORDER_STATUS_LABEL[order.status]}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
