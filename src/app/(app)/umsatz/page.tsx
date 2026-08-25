import Link from "next/link";
import { TrendingUp } from "lucide-react";

import { requireActiveOrg } from "@/lib/tenant/active-org";
import { formatDate } from "@/lib/invoice/format";
import { buildChartRows, hasRevenue } from "@/lib/revenue/chart";
import { deriveBucket, previousWindow } from "@/lib/revenue/period";
import { getRevenueSeries, getRevenueTotals } from "@/lib/revenue/queries";
import { parseRevenueView } from "@/lib/revenue/view";
import type { RevenuePoint, RevenueTotals } from "@/lib/revenue/types";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { RevenueChart } from "@/components/revenue/revenue-chart";
import { RevenueKpis } from "@/components/revenue/revenue-kpis";
import { RevenueTable } from "@/components/revenue/revenue-table";
import { RevenueToolbar } from "@/components/revenue/revenue-toolbar";

/**
 * Die Umsatz-Ansicht (Spec 12, guidelines 018).
 *
 * Server Component: Zeitraum, Koernung und beide Serien werden hier auf dem
 * Server aufgeloest. Interaktiv sind nur die Toolbar und das Chart — beide so
 * tief im Baum wie moeglich (`rules/code-conventions.md`).
 *
 * Der Zeitfilter ist derselbe wie in der Rechnungsliste (09) und lebt in der
 * URL: Ein Deep-Link auf einen Zeitraum stellt denselben Zustand her, und der
 * Weg vom Dashboard hierher nimmt den aktiven Zeitraum mit.
 */
export default async function UmsatzPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const { filter, compare } = parseRevenueView(await searchParams);

  const window = { from: filter.from, to: filter.to };
  const previous = previousWindow(window);
  const bucket = deriveBucket(window);

  // Der Vorzeitraum wird nur geholt, wenn er auch gezeigt wird — abgeschaltet
  // ist er kein Datensatz, den man vorsorglich mitfuehrt.
  const [series, totals, previousSeries, previousTotals] = await Promise.all([
    getRevenueSeries(activeOrg.id, window, bucket),
    getRevenueTotals(activeOrg.id, window),
    compare
      ? getRevenueSeries(activeOrg.id, previous, bucket)
      : Promise.resolve<RevenuePoint[]>([]),
    compare
      ? getRevenueTotals(activeOrg.id, previous)
      : Promise.resolve<RevenueTotals | null>(null),
  ]);

  const rows = buildChartRows(series, previousSeries, bucket);

  // Der Leerzustand haengt ausschliesslich am **aktiven** Zeitraum. Ein
  // Vorzeitraum mit Umsatz macht den aktuellen nicht voll: Die Frage lautet
  // "wie viel habe ich hier abgerechnet", und die Antwort ist dann "nichts".
  // Vor dieser Korrektur zeigte November 2026 Kacheln voller Nullen, nur weil
  // im Oktober ein Storno lag.
  const filled = hasRevenue(series);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Umsatz"
        description="Nettoumsatz je Periode, aggregiert über das Rechnungsdatum. Entwürfe zählen nicht; Stornos verrechnen sich in ihrer eigenen Periode."
      />

      <RevenueToolbar filter={filter} compare={compare} />

      {!filled ? (
        <EmptyState
          icon={TrendingUp}
          title="Keine Rechnungen in diesem Zeitraum"
          description={`Zwischen ${formatDate(window.from)} und ${formatDate(window.to)} wurde keine Rechnung ausgestellt. Weite den Zeitraum aus — oder schreibe die erste Rechnung für diesen Abschnitt.`}
          action={
            <Button asChild variant="outline">
              <Link href="/rechnungen">Zu den Rechnungen</Link>
            </Button>
          }
        />
      ) : (
        <>
          <RevenueKpis
            totals={totals}
            previous={previousTotals}
            window={window}
            previousWindow={previous}
          />

          <section className="border-border bg-surface-1 ring-elevated flex flex-col gap-3 rounded-xl border px-4 py-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2 className="text-sm font-medium">
                Verlauf
                <span className="text-muted-foreground ml-2 text-xs font-normal">
                  {BUCKET_HINT[bucket]}
                </span>
              </h2>

              <Legend compare={compare} previousLabel={`${formatDate(previous.from)} – ${formatDate(previous.to)}`} />
            </div>

            {/* Feste Hoehe: `ResponsiveContainer` misst seinen Elternknoten und
                bekaeme aus einer `auto`-Hoehe 0 zurueck. */}
            <RevenueChart rows={rows} compare={compare} className="h-72 sm:h-80" />
          </section>

          <RevenueTable points={series} bucket={bucket} totals={totals} />
        </>
      )}
    </div>
  );
}

const BUCKET_HINT = {
  day: "je Tag",
  week: "je Kalenderwoche",
  month: "je Monat",
} as const;

/**
 * Die Legende steht als HTML neben der Ueberschrift und nicht als
 * `<Legend>` im Chart: So traegt sie dieselbe Typografie wie der Rest der Seite
 * und rutscht nicht mit, wenn das Chart seine Hoehe aendert.
 */
function Legend({ compare, previousLabel }: { compare: boolean; previousLabel: string }) {
  return (
    <ul className="text-muted-foreground flex items-center gap-4 text-xs">
      <li className="flex items-center gap-1.5">
        <span className="bg-chart-1 size-2 rounded-[2px]" aria-hidden />
        Nettoumsatz
      </li>
      {compare ? (
        <li className="flex items-center gap-1.5">
          <span className="bg-muted-foreground/25 size-2 rounded-[2px]" aria-hidden />
          Vorzeitraum
          <span className="tabular-nums opacity-70">({previousLabel})</span>
        </li>
      ) : null}
    </ul>
  );
}
