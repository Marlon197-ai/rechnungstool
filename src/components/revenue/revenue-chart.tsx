"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { formatAmount } from "@/lib/invoice/format";
import type { ChartRow } from "@/lib/revenue/chart";
import { cn } from "@/lib/utils";

/**
 * Der Umsatzverlauf (Spec 12, `rules/design-system.md`: "hochwertiges Chart mit
 * Gradient-Fill, weichen Achsen, gedaempftem Grid").
 *
 * Client-Komponente, weil Recharts im Browser misst — aber eine **duenne**:
 * Zeilen, Beschriftungen und Differenzen kommen fertig aus `lib/revenue/chart`,
 * hier steht nur noch Darstellung. Gerechnet wird nichts (018).
 *
 * Farben ausschliesslich ueber Tokens (`var(--chart-1)` …). Damit stimmt das
 * Chart in beiden Themes, ohne dass die Komponente vom Theme weiss — ein
 * fester Hex-Wert waere in einem der beiden Modi falsch
 * (`rules/design-system.md`: keine Hex-Werte in Komponenten).
 */

/** Eigene ID je Variante: Zwei Charts auf einer Seite duerfen sich den Verlauf nicht teilen. */
const GRADIENT_ID = { full: "revenue-fill-full", mini: "revenue-fill-mini" } as const;

type Variant = keyof typeof GRADIENT_ID;

export function RevenueChart({
  rows,
  compare,
  variant = "full",
  className,
}: {
  rows: ChartRow[];
  compare: boolean;
  variant?: Variant;
  className?: string;
}) {
  const mini = variant === "mini";
  const gradientId = GRADIENT_ID[variant];

  // Die Nulllinie wird nur gezeichnet, wenn es etwas zu trennen gibt. Bei rein
  // positiven Perioden faellt sie mit der Achse zusammen und waere ein zweiter
  // Strich an derselben Stelle.
  const showZeroLine = rows.some((row) => row.net < 0 || (compare && (row.previousNet ?? 0) < 0));

  return (
    <div className={cn("w-full", className)}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={rows}
          margin={
            mini
              ? { top: 4, right: 0, left: 0, bottom: 0 }
              : { top: 8, right: 4, left: 4, bottom: 0 }
          }
          barGap={2}
        >
          <defs>
            {/* Der Verlauf laeuft nach unten aus, damit der Balken auf der
                Flaeche steht statt auf ihr zu kleben. */}
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.95} />
              <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.45} />
            </linearGradient>
          </defs>

          {!mini ? (
            <CartesianGrid
              // Nur waagerecht: Senkrechte Linien wuerden die Balken einrahmen
              // und das Raster vor den Inhalt stellen.
              vertical={false}
              stroke="var(--border)"
              strokeDasharray="3 3"
              strokeOpacity={0.7}
            />
          ) : null}

          <XAxis
            dataKey="label"
            tickLine={false}
            axisLine={false}
            tickMargin={mini ? 4 : 8}
            interval="preserveStartEnd"
            minTickGap={mini ? 24 : 12}
            tick={{ fill: "var(--muted-foreground)", fontSize: mini ? 10 : 11 }}
            height={mini ? 18 : 24}
          />

          {!mini ? (
            <YAxis
              width={72}
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
              tickFormatter={(value: number) => formatAmount(String(value))}
            />
          ) : null}

          {showZeroLine ? <ReferenceLine y={0} stroke="var(--border-hover)" /> : null}

          <Tooltip
            content={<RevenueTooltip compare={compare} />}
            // Ohne eigenen Cursor legt Recharts eine helle Flaeche ueber die
            // Spalte, die im Dark Mode wie ein Fehler aussieht.
            cursor={{ fill: "var(--surface-2)" }}
          />

          {/* Der Vorzeitraum steht **hinter** dem aktuellen Wert und traegt
              keine Fuellung, nur eine gedaempfte Flaeche — er ist Bezug, nicht
              zweite Aussage. */}
          {compare ? (
            <Bar
              dataKey="previousNet"
              name="Vorzeitraum"
              fill="var(--muted-foreground)"
              fillOpacity={0.25}
              radius={[3, 3, 0, 0]}
              isAnimationActive={false}
            />
          ) : null}

          <Bar
            dataKey="net"
            name="Nettoumsatz"
            fill={`url(#${gradientId})`}
            radius={[3, 3, 0, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Der Tooltip zeigt beide Werte plus die Differenz (Spec 12).
 *
 * Die Betraege kommen als **fertige Strings** aus der Zeile und werden hier
 * nicht noch einmal formatiert — sonst gaebe es zwei Formatierungen desselben
 * Wertes, und die Tabelle unter dem Chart koennte anders aussehen als der
 * Tooltip darueber.
 */
function RevenueTooltip({
  active,
  payload,
  compare,
}: {
  active?: boolean;
  payload?: { payload: ChartRow }[];
  compare: boolean;
}) {
  const row = active ? payload?.[0]?.payload : undefined;
  if (!row) return null;

  return (
    <div className="border-border bg-popover ring-elevated min-w-52 rounded-lg border px-3 py-2 shadow-lg">
      <p className="text-xs font-medium">{row.fullLabel}</p>

      <dl className="mt-2 flex flex-col gap-1 text-xs">
        <Line label="Nettoumsatz" value={row.netText} strong />
        <Line
          label={row.count === 1 ? "Rechnung" : "Rechnungen"}
          value={String(row.count)}
        />

        {compare ? (
          <>
            <div className="border-border/70 mt-1 border-t pt-1.5" />
            <Line label={row.previousLabel ?? "Vorzeitraum"} value={row.previousNetText ?? "—"} muted />
            <Line label="Differenz" value={row.diffText ?? "—"} />
          </>
        ) : null}
      </dl>
    </div>
  );
}

function Line({
  label,
  value,
  strong,
  muted,
}: {
  label: string;
  value: string;
  strong?: boolean;
  muted?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-6">
      <dt className={cn("text-muted-foreground", muted && "opacity-80")}>{label}</dt>
      <dd className={cn("tabular-nums", strong && "font-medium", muted && "text-muted-foreground")}>
        {value}
      </dd>
    </div>
  );
}
