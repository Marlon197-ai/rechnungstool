import Link from "next/link";

import { formatDate, formatEuro } from "@/lib/invoice/format";
import type { QuoteListRow } from "@/lib/quote/queries";
import { isExpired, isQuoteStatus } from "@/lib/quote/status";
import { cn } from "@/lib/utils";
import { QuoteStatus } from "@/components/quote/quote-status";

/**
 * Angebotsliste (Spec 23 A/B). Server Component — keine Auswahl; der Filter
 * nach Status steht in `quote-toolbar.tsx` darueber. Versendete Angebote mit
 * ueberschrittener Frist tragen den Hinweis „abgelaufen“ (nur Anzeige).
 *
 * Gleiches Raster und gleiche Zeilenlogik wie die Rechnungsliste: Die Zeile
 * ist ein Link (mittlerer Klick, Ziel in der Statusleiste), Betraege stehen
 * tabellarisch.
 */
const GRID =
  "grid grid-cols-[6.5rem_minmax(7rem,1fr)_5.5rem_6.5rem] items-center gap-x-3 md:grid-cols-[6.5rem_8rem_minmax(7rem,1fr)_5.5rem_8.5rem_6.5rem]";

export function QuoteTable({ rows, today }: { rows: QuoteListRow[]; today: string }) {
  return (
    <div className="border-border bg-surface-1 ring-elevated overflow-x-auto rounded-xl border">
      <div
        className={cn(
          GRID,
          "text-muted-foreground border-border bg-surface-2 min-w-max border-b px-4 py-2 text-xs font-medium whitespace-nowrap",
        )}
      >
        <span>Status</span>
        <span className="hidden md:block">Nummer</span>
        <span>Empfänger</span>
        <span>Datum</span>
        <span className="hidden md:block">Gültig bis</span>
        <span className="text-right">Netto</span>
      </div>

      <ul className="divide-border min-w-max divide-y">
        {rows.map((row) => (
          <li key={row.id} className="hover:bg-surface-2 transition-colors duration-100">
            <Link
              href={`/angebote/${row.id}`}
              className={cn(
                GRID,
                "focus-visible:ring-ring/60 px-4 py-2.5 text-sm outline-none focus-visible:-outline-offset-2 focus-visible:ring-2 focus-visible:ring-inset",
              )}
            >
              <QuoteStatus status={row.status} className="whitespace-nowrap" />

              <span className="text-muted-foreground hidden truncate font-mono text-xs md:block">
                {row.number ?? "—"}
              </span>

              <span className="truncate">{row.buyer_name ?? "Ohne Empfänger"}</span>

              <span className="text-muted-foreground text-xs whitespace-nowrap tabular-nums">
                {formatDate(row.issue_date)}
              </span>

              <span className="text-muted-foreground hidden text-xs whitespace-nowrap tabular-nums md:block">
                {formatDate(row.valid_until)}
                {isQuoteStatus(row.status) && isExpired(row.status, row.valid_until, today) ? (
                  <span className="text-destructive ml-1.5">abgelaufen</span>
                ) : null}
              </span>

              <span className="text-right whitespace-nowrap tabular-nums">
                {formatEuro(String(row.total_net))}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
