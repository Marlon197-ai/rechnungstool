"use client";

import { useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";

import type { InvoiceFilter } from "@/lib/invoice/filters";
import { revenueQuery } from "@/lib/revenue/view";
import { RangePicker } from "@/components/invoice/range-picker";
import { Switch } from "@/components/ui/switch";

/**
 * Zeitfilter und Vergleichsschalter der Umsatz-Ansicht (Spec 12).
 *
 * Dieselbe Bauart wie die Toolbar der Liste (09): kein eigener State, jede
 * Aenderung geht in die URL, die Server Component liest den neuen Stand von
 * dort. Reload und Deep-Link stellen damit denselben Zustand her.
 *
 * Der Schalter steuert den Vergleich **als Ganzes** — Sekundaerserie im Chart
 * und Delta an den Kennzahlen. Zwei getrennte Schalter fuer dieselbe Frage
 * waeren zwei Wege, dieselbe Zahl verschwinden zu lassen.
 */
export function RevenueToolbar({
  filter,
  compare,
}: {
  filter: InvoiceFilter;
  compare: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();

  function apply(nextFilter: InvoiceFilter, nextCompare: boolean) {
    startTransition(() => {
      router.replace(`${pathname}${revenueQuery(nextFilter, nextCompare)}`, { scroll: false });
    });
  }

  return (
    <div
      data-pending={isPending ? "" : undefined}
      className="border-border bg-surface-1 ring-elevated flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-3 py-2.5 transition-opacity duration-100 data-pending:opacity-70"
    >
      <RangePicker
        filter={filter}
        onChange={(change) => apply({ ...filter, ...change }, compare)}
      />

      <label className="text-muted-foreground hover:text-foreground ml-auto flex cursor-pointer items-center gap-2 text-xs transition-colors duration-100">
        <Switch
          size="sm"
          checked={compare}
          onCheckedChange={(next) => apply(filter, next)}
          aria-label="Vorzeitraum vergleichen"
        />
        Vorzeitraum vergleichen
      </label>
    </div>
  );
}
