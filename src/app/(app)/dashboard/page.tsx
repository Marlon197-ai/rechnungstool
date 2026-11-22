import Link from "next/link";
import { ArrowRight, FileText } from "lucide-react";

import { requireActiveOrg } from "@/lib/tenant/active-org";
import { hasAnyInvoice, listRecentInvoices } from "@/lib/invoice/queries";
import { formatDate } from "@/lib/invoice/format";
import { buildChartRows, hasRevenue } from "@/lib/revenue/chart";
import { deriveBucket, previousWindow } from "@/lib/revenue/period";
import { getRevenueSeries, getRevenueTotals } from "@/lib/revenue/queries";
import { parseRevenueView, revenueQuery } from "@/lib/revenue/view";
import type { RevenuePoint, RevenueTotals } from "@/lib/revenue/types";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { RecentInvoices } from "@/components/revenue/recent-invoices";
import { RevenueChart } from "@/components/revenue/revenue-chart";
import { RevenueKpis } from "@/components/revenue/revenue-kpis";
import { RevenueToolbar } from "@/components/revenue/revenue-toolbar";
import { countIncomingWaiting } from "@/lib/incoming/queries";

/** Genug, um den Faden aufzunehmen; zu wenig, um eine zweite Liste zu sein. */
const RECENT_LIMIT = 8;

/**
 * Die Landeseite (Spec 12).
 *
 * Sie beantwortet zwei Fragen und nicht mehr: "Wie steht es gerade?"
 * (Kennzahlen im aktiven Zeitraum) und "Woran habe ich zuletzt gearbeitet?"
 * (die letzten acht Rechnungen). Alles Weitere ist einen Klick entfernt —
 * der Verlauf in `/umsatz`, die vollstaendige Liste in `/rechnungen`.
 *
 * Zeitfilter und Vergleichsschalter sind dieselben wie dort und liegen in
 * denselben Query-Parametern (`rules/design-system.md`). Deshalb traegt der
 * Link "Umsatz ansehen" den aktiven Zeitraum mit, statt auf den Default zu
 * springen.
 */
export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // `null` heisst hier nur noch „eingeloggt, aber ohne Mandanten"; den Satz
  // dazu setzt die Shell. Anmelden und Fehlerfall erledigt requireActiveOrg().
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const { filter, compare } = parseRevenueView(await searchParams);

  const window = { from: filter.from, to: filter.to };
  const previous = previousWindow(window);
  const bucket = deriveBucket(window);

  const [waiting, hasAny, recent, series, totals, previousSeries, previousTotals] = await Promise.all([
    countIncomingWaiting(activeOrg.id),
    hasAnyInvoice(activeOrg.id),
    listRecentInvoices(activeOrg.id, RECENT_LIMIT),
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
  // Wie in `/umsatz`: allein der aktive Zeitraum entscheidet.
  const filled = hasRevenue(series);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Dashboard"
        description="Umsatz im aktiven Zeitraum und die letzten Rechnungen."
        action={
          <Button asChild>
            <Link href="/rechnungen/neu">Neue Rechnung</Link>
          </Button>
        }
      />

      {/* Spec 25: Was auf die Prüfung durch den Menschen wartet — unabhängig
          vom Umsatzzeitraum, daher außerhalb der Umsatz-Kacheln. */}
      <Link
        href="/eingang?wartet=1"
        className="border-border bg-surface-1 hover:border-border-hover ring-elevated flex items-baseline justify-between gap-3 rounded-xl border px-4 py-3 text-sm transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <span className="text-muted-foreground">Eingangsrechnungen: wartet auf Prüfung</span>
        <span className="text-lg font-medium tabular-nums">{waiting}</span>
      </Link>

      {/* Der frische Account bekommt keine Kacheln voller Nullen: "0,00 €" ist
          hier keine Information, sondern Rauschen vor der eigentlichen Aufgabe
          (`rules/design-system.md`, Empty States). */}
      {!hasAny ? (
        <EmptyState
          icon={FileText}
          title="Noch keine Rechnungen"
          description="Sobald die erste Rechnung ausgestellt ist, stehen hier Nettoumsatz, enthaltene USt und der Verlauf. Entwürfe zählen nicht mit — der Umsatz beginnt mit dem Finalisieren."
          action={
            <Button asChild>
              <Link href="/rechnungen/neu">Erste Rechnung erstellen</Link>
            </Button>
          }
        />
      ) : (
        <>
          <RevenueToolbar filter={filter} compare={compare} />

          <RevenueKpis
            totals={totals}
            previous={previousTotals}
            window={window}
            previousWindow={previous}
          />

          <section className="border-border bg-surface-1 ring-elevated flex flex-col gap-2 rounded-xl border px-4 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2 className="text-sm font-medium">
                Umsatzverlauf
                <span className="text-muted-foreground ml-2 text-xs font-normal">
                  {BUCKET_HINT[bucket]}
                </span>
              </h2>

              <Link
                href={`/umsatz${revenueQuery(filter, compare)}`}
                className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex items-center gap-1 rounded-md text-xs transition-colors duration-100 outline-none focus-visible:ring-3"
              >
                Umsatz ansehen
                <ArrowRight className="size-3" aria-hidden />
              </Link>
            </div>

            {filled ? (
              <RevenueChart rows={rows} compare={compare} variant="mini" className="h-32" />
            ) : (
              // Ein Chart aus lauter Nullbalken saehe aus wie ein Fehler. Der
              // Satz sagt, was der Fall ist — es gibt Rechnungen, nur nicht
              // hier.
              <p className="text-muted-foreground py-6 text-center text-sm">
                Zwischen {formatDate(window.from)} und {formatDate(window.to)} wurde keine Rechnung
                ausgestellt.
              </p>
            )}
          </section>

          <RecentInvoices rows={recent} />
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
