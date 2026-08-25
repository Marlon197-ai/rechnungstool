import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { formatDate, formatEuro } from "@/lib/invoice/format";
import type { InvoiceListRow } from "@/lib/invoice/queries";
import { InvoiceStatus, invoiceStatusInfo } from "@/components/invoice/invoice-status";
import { cn } from "@/lib/utils";

/**
 * Die letzten Rechnungen auf dem Dashboard (Spec 12).
 *
 * **Keine zweite Rechnungsliste**: kein Filter, keine Sortierung, keine
 * Auswahl, keine Bulk-Aktion — das ist alles Spec 09, und ein zweiter Ort mit
 * eigener Logik waere ein zweiter Ort, an dem sie falsch sein kann. Hier stehen
 * acht Zeilen und ein Link auf die vollstaendige Liste.
 *
 * Das Ziel jeder Zeile ist `/rechnungen/[id]`. Diese Route entscheidet selbst,
 * ob der Editor oder die schreibgeschuetzte Detailansicht erscheint — eine
 * Rechnung hat eine Adresse, und welche Ansicht sie traegt, haengt an ihrem
 * Zustand und nicht daran, wo geklickt wurde.
 *
 * Entwuerfe sind bewusst dabei, obwohl sie kein Umsatz sind (017/018): Sie sind
 * genau das, woran weitergearbeitet wird.
 */
export function RecentInvoices({ rows }: { rows: InvoiceListRow[] }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-sm font-medium">Zuletzt bearbeitet</h2>
        <Link
          href="/rechnungen"
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex items-center gap-1 rounded-md text-xs transition-colors duration-100 outline-none focus-visible:ring-3"
        >
          Alle Rechnungen
          <ArrowRight className="size-3" aria-hidden />
        </Link>
      </div>

      <ul className="border-border bg-surface-1 ring-elevated divide-border divide-y overflow-hidden rounded-xl border">
        {rows.map((row) => {
          const status = invoiceStatusInfo(row);

          return (
            <li key={row.id}>
              <Link
                href={`/rechnungen/${row.id}`}
                className="hover:bg-surface-2 focus-visible:ring-ring/60 grid grid-cols-[7.5rem_minmax(6rem,1fr)_auto] items-center gap-x-4 px-4 py-2.5 text-sm transition-colors duration-100 outline-none focus-visible:ring-2 focus-visible:ring-inset sm:grid-cols-[7.5rem_8rem_minmax(6rem,1fr)_5.5rem_7rem]"
              >
                <InvoiceStatus invoice={row} className="whitespace-nowrap" />

                <span className="text-muted-foreground hidden truncate font-mono text-xs sm:block">
                  {row.number ?? "Entwurf"}
                </span>

                <span className="truncate">{row.buyer_name ?? "Ohne Empfänger"}</span>

                <span className="text-muted-foreground hidden text-xs whitespace-nowrap tabular-nums sm:block">
                  {formatDate(row.issue_date)}
                </span>

                <span
                  className={cn(
                    "text-right whitespace-nowrap tabular-nums",
                    status.struck && "text-muted-foreground line-through",
                  )}
                >
                  {formatEuro(String(row.total_gross))}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
