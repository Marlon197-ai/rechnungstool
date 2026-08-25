"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Search, X } from "lucide-react";

import {
  filterToQuery,
  isFilterNarrowed,
  resolveRange,
  STATUS_KEYS,
  STATUS_LABELS,
  type InvoiceFilter,
  type StatusKey,
} from "@/lib/invoice/filters";
import { RangePicker } from "@/components/invoice/range-picker";
import { StatusDot } from "@/components/invoice/invoice-status";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * Die Inline-Toolbar der Rechnungsliste (`rules/design-system.md`).
 *
 * Suche, Status-Chips und Zeitfilter stehen nebeneinander direkt ueber der
 * Tabelle — kein Filter-Panel, kein versteckter Zustand. Was gefiltert ist,
 * ist sichtbar.
 *
 * Die Komponente haelt **keinen** Filterzustand. Sie liest den aufgeloesten
 * Filter als Prop und schreibt jede Aenderung in die URL (`filters.ts`); die
 * Liste ist eine Server Component und bekommt den neuen Stand von dort. Der
 * einzige lokale State ist der Text im Suchfeld, und der existiert nur, weil
 * die Eingabe entprellt wird — ohne das liefe pro Tastendruck eine Abfrage.
 */

/** Wartezeit nach dem letzten Tastendruck, bevor gesucht wird. */
const SEARCH_DEBOUNCE_MS = 300;

export function InvoiceToolbar({ filter }: { filter: InvoiceFilter }) {
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();

  const [search, setSearch] = useState(filter.search);
  // Die letzte Suche, die diese Komponente selbst ausgeloest hat. Ohne diesen
  // Vergleich wuerde ein Rendern mit neuem Prop den gerade getippten Text
  // ueberschreiben — die URL liegt immer einen Wimpernschlag hinter der
  // Tastatur.
  const submitted = useRef(filter.search);

  useEffect(() => {
    if (filter.search !== submitted.current) {
      submitted.current = filter.search;
      setSearch(filter.search);
    }
  }, [filter.search]);

  function apply(next: InvoiceFilter) {
    startTransition(() => {
      router.replace(`${pathname}${filterToQuery(next)}`, { scroll: false });
    });
  }

  /** Jede Filteraenderung setzt auf Seite 1 zurueck — Seite 7 eines anderen
   *  Filters ist eine andere Menge und meist eine leere. */
  function applyChange(change: Partial<InvoiceFilter>) {
    apply({ ...filter, ...change, page: 1 });
  }

  useEffect(() => {
    if (search === submitted.current) return;

    const timer = setTimeout(() => {
      submitted.current = search;
      applyChange({ search });
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
    // `applyChange` haengt an `filter` und wuerde den Timer bei jedem
    // Server-Roundtrip neu aufziehen. Ausgeloest wird hier ausschliesslich vom
    // getippten Text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  function toggleStatus(key: StatusKey) {
    const active = filter.statuses.includes(key);
    applyChange({
      statuses: active
        ? filter.statuses.filter((entry) => entry !== key)
        : // Reihenfolge aus STATUS_KEYS statt Klickreihenfolge: derselbe Filter
          // soll immer dieselbe URL ergeben.
          STATUS_KEYS.filter((entry) => entry === key || filter.statuses.includes(entry)),
    });
  }

  return (
    <div
      data-pending={isPending ? "" : undefined}
      className="border-border bg-surface-1 ring-elevated flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-3 py-2.5 transition-opacity duration-100 data-pending:opacity-70"
    >
      <div className="relative min-w-56 flex-1">
        <Search
          className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
          aria-hidden
        />
        <Input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Nummer oder Empfänger"
          aria-label="Rechnungen durchsuchen"
          className="pl-8"
        />
      </div>

      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Status filtern">
        {STATUS_KEYS.map((key) => {
          const active = filter.statuses.includes(key);
          return (
            <button
              key={key}
              type="button"
              onClick={() => toggleStatus(key)}
              aria-pressed={active}
              className={cn(
                "focus-visible:ring-ring/50 focus-visible:border-ring inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors duration-100 outline-none focus-visible:ring-3",
                active
                  ? "border-border-hover bg-surface-3 text-foreground"
                  : "border-border text-muted-foreground hover:bg-surface-2 hover:text-foreground",
              )}
            >
              <StatusDot kind={key} />
              {STATUS_LABELS[key]}
            </button>
          );
        })}
      </div>

      <RangePicker filter={filter} onChange={applyChange} />

      {isFilterNarrowed(filter) ? (
        <button
          type="button"
          onClick={() => apply({ ...filter, range: "year", ...resolveRange("year"), statuses: [], search: "", page: 1 })}
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition-colors duration-100 outline-none focus-visible:ring-3"
        >
          <X className="size-3" aria-hidden />
          Filter zurücksetzen
        </button>
      ) : null}
    </div>
  );
}
