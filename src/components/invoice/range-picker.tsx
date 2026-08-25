"use client";

import {
  RANGE_KEYS,
  RANGE_LABELS,
  resolveRange,
  type InvoiceFilter,
  type RangeKey,
} from "@/lib/invoice/filters";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * Der Zeitfilter: Presets als Segmented Control plus freier Zeitraum
 * (`rules/design-system.md`).
 *
 * Herausgeloest aus der Toolbar der Rechnungsliste (09), weil Spec 12 denselben
 * Filter braucht: "Dashboard und Umsatz-Ansicht teilen sich denselben
 * Filter-State". Geteilt ist damit beides — der Zustand (`lib/invoice/filters`)
 * und das Bedienelement. Ein zweiter Nachbau saehe beim ersten Mal gleich aus
 * und driftete beim ersten Detail auseinander.
 *
 * Die Komponente haelt **keinen** State und kennt weder Router noch URL: Sie
 * bekommt den aufgeloesten Filter und meldet Aenderungen nach oben. Wohin die
 * gehen, entscheidet die aufrufende Seite — die Liste haengt Suche und
 * Seitenzahl an, die Umsatz-Ansicht den Vergleichsschalter.
 */
export function RangePicker({
  filter,
  onChange,
  className,
}: {
  filter: InvoiceFilter;
  onChange: (change: Partial<InvoiceFilter>) => void;
  className?: string;
}) {
  function selectRange(range: RangeKey) {
    if (range === "custom") {
      // Der freie Zeitraum startet auf dem, was gerade sichtbar ist — sonst
      // springt die Ansicht beim Umschalten auf einen fremden Ausschnitt.
      onChange({ range, from: filter.from, to: filter.to });
      return;
    }
    onChange({ range, ...resolveRange(range) });
  }

  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2", className)}>
      <div
        className="border-border bg-surface-2 inline-flex items-center rounded-md border p-0.5"
        role="group"
        aria-label="Zeitraum"
      >
        {RANGE_KEYS.map((key) => {
          const active = filter.range === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => selectRange(key)}
              aria-pressed={active}
              className={cn(
                "focus-visible:ring-ring/50 h-6 rounded-[min(var(--radius-md),8px)] px-2 text-xs transition-colors duration-100 outline-none focus-visible:ring-3",
                active
                  ? "bg-surface-1 text-foreground ring-elevated shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {RANGE_LABELS[key]}
            </button>
          );
        })}
      </div>

      {filter.range === "custom" ? (
        <div className="flex items-center gap-1.5">
          <Input
            type="date"
            value={filter.from}
            max={filter.to}
            onChange={(event) => (event.target.value ? onChange({ from: event.target.value }) : undefined)}
            aria-label="Zeitraum von"
            className="h-7 w-[9.5rem] text-xs"
          />
          <span className="text-muted-foreground text-xs">bis</span>
          <Input
            type="date"
            value={filter.to}
            min={filter.from}
            onChange={(event) => (event.target.value ? onChange({ to: event.target.value }) : undefined)}
            aria-label="Zeitraum bis"
            className="h-7 w-[9.5rem] text-xs"
          />
        </div>
      ) : null}
    </div>
  );
}
