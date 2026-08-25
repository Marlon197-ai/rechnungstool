import { formatDate, formatEuro } from "@/lib/invoice/format";
import type { InvoiceFilter } from "@/lib/invoice/filters";
import type { RevenueTotals } from "@/lib/revenue/types";

/**
 * Die Kennzahlen ueber der Liste (guidelines 018).
 *
 * Sie zaehlen **alle Rechnungen mit `status <> 'draft'`** im aktiven Filter —
 * nicht nur die finalisierten. Beim Storno wechselt das Original auf
 * `cancelled`, waehrend der Gegenbeleg eine eigene finalisierte Rechnung mit
 * negativen Betraegen ist; ein Filter auf `finalized` naehme das Original
 * heraus, behielte den negativen Gegenbeleg und wuerde den Umsatz doppelt
 * mindern. Ein Storno-Paar hebt sich hier auf, statt ins Minus zu ziehen.
 *
 * Entwuerfe fliessen nicht ein (017). Genau das ist die eine Stelle, an der ein
 * Missverstaendnis entstehen kann — deshalb steht "ausgestellt" ausdruecklich
 * am Label und nicht nur in der Doku.
 *
 * Gerechnet wird hier nichts: Die Zahlen kommen aus `public.revenue_totals`,
 * derselben Quelle wie Dashboard und Umsatz-Ansicht (12).
 */
export function InvoiceMetrics({
  totals,
  filter,
}: {
  totals: RevenueTotals;
  filter: InvoiceFilter;
}) {
  return (
    <div className="border-border bg-surface-1 ring-elevated flex flex-wrap items-baseline gap-x-8 gap-y-2 rounded-xl border px-4 py-3">
      <Metric
        label="Ausgestellt"
        value={`${totals.count}`}
        hint={totals.count === 1 ? "Rechnung" : "Rechnungen"}
      />
      <Metric label="Bruttosumme" value={formatEuro(totals.gross)} />

      <p className="text-muted-foreground ml-auto text-xs tabular-nums">
        {formatDate(filter.from)} – {formatDate(filter.to)}
        <span className="ml-2">· ohne Entwürfe</span>
      </p>
    </div>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className="text-base font-medium tabular-nums">
        {value}
        {hint ? <span className="text-muted-foreground ml-1.5 text-xs font-normal">{hint}</span> : null}
      </span>
    </div>
  );
}
