import { ArrowDownRight, ArrowRight, ArrowUpRight } from "lucide-react";

import { formatDate, formatEuro } from "@/lib/invoice/format";
import { computeDelta, formatDelta, type DateWindow } from "@/lib/revenue/period";
import type { RevenueTotals } from "@/lib/revenue/types";
import { cn } from "@/lib/utils";

/**
 * Die Kennzahlen im aktiven Zeitraum (Spec 12, guidelines 018).
 *
 * Drei Groessen, und die Reihenfolge ist die Aussage: **Nettoumsatz** ist der
 * Umsatz, die **enthaltene USt** steht daneben und wird nie hinzuaddiert (sie
 * ist ein durchlaufender Posten), die **Anzahl** ordnet beides ein.
 *
 * Der Vergleich ist neutral eingefaerbt — kein Gruen/Rot. Gruen hiesse in
 * dieser App "bezahlt", und Zahlungen sind out of scope
 * (`rules/design-system.md`); ein rotes Minus waere ausserdem eine Wertung, die
 * eine Auswertung nicht treffen soll. Die Richtung steht im Pfeil, nicht in der
 * Farbe.
 */
export function RevenueKpis({
  totals,
  previous,
  window,
  previousWindow,
}: {
  totals: RevenueTotals;
  /** `null`, wenn der Vergleich abgeschaltet ist. */
  previous: RevenueTotals | null;
  window: DateWindow;
  previousWindow: DateWindow;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Kpi
        label="Nettoumsatz"
        value={formatEuro(totals.net)}
        delta={previous ? computeDelta(totals.net, previous.net) : undefined}
        comparison={previous ? formatEuro(previous.net) : undefined}
        previousWindow={previousWindow}
        emphasis
      />
      <Kpi
        label="Enthaltene USt"
        value={formatEuro(totals.tax)}
        delta={previous ? computeDelta(totals.tax, previous.tax) : undefined}
        comparison={previous ? formatEuro(previous.tax) : undefined}
        previousWindow={previousWindow}
      />
      <Kpi
        label="Ausgestellte Rechnungen"
        value={String(totals.count)}
        hint={`${formatDate(window.from)} – ${formatDate(window.to)} · ohne Entwürfe`}
        delta={previous ? computeDelta(String(totals.count), String(previous.count)) : undefined}
        comparison={previous ? String(previous.count) : undefined}
        previousWindow={previousWindow}
      />
    </div>
  );
}

function Kpi({
  label,
  value,
  hint,
  delta,
  comparison,
  previousWindow,
  emphasis,
}: {
  label: string;
  value: string;
  hint?: string;
  /** `undefined` = kein Vergleich gewuenscht, `null` = kein Bezugswert vorhanden. */
  delta?: number | null;
  comparison?: string;
  previousWindow: DateWindow;
  emphasis?: boolean;
}) {
  return (
    <div className="border-border bg-surface-1 ring-elevated flex flex-col gap-1 rounded-xl border px-4 py-3">
      <span className="text-muted-foreground text-xs">{label}</span>

      <span
        className={cn(
          "font-medium tabular-nums",
          emphasis ? "text-2xl tracking-tight" : "text-xl",
        )}
      >
        {value}
      </span>

      {delta !== undefined ? (
        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <DeltaIcon delta={delta} />
          <span className="tabular-nums">{formatDelta(delta)}</span>
          <span className="truncate">
            {delta === null
              ? "kein Vorzeitraum"
              : `ggü. ${comparison} (${formatDate(previousWindow.from)} – ${formatDate(previousWindow.to)})`}
          </span>
        </span>
      ) : null}

      {hint ? <span className="text-muted-foreground truncate text-xs tabular-nums">{hint}</span> : null}
    </div>
  );
}

/**
 * `null` bekommt einen waagerechten Pfeil, keinen leeren Platz: Ohne Bezugswert
 * gibt es keine Richtung — und ein fehlendes Symbol saehe aus wie "unveraendert".
 */
function DeltaIcon({ delta }: { delta: number | null }) {
  const Icon = delta === null || delta === 0 ? ArrowRight : delta > 0 ? ArrowUpRight : ArrowDownRight;
  return <Icon className="size-3.5 shrink-0" aria-hidden />;
}
