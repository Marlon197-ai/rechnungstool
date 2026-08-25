import Link from "next/link";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";

import { filterToQuery, PAGE_SIZE, type InvoiceFilter } from "@/lib/invoice/filters";
import { cn } from "@/lib/utils";

/**
 * Seitennavigation der Rechnungsliste.
 *
 * Bewusst als `<Link>` und nicht als Button: Die Seite ist Teil des Filters und
 * lebt damit in der URL (`filters.ts`). Das macht sie teilbar und laesst den
 * Zurueck-Knopf des Browsers tun, was er soll — beides waere mit Client-State
 * verloren.
 */
export function InvoicePagination({
  filter,
  page,
  pageCount,
  total,
}: {
  filter: InvoiceFilter;
  page: number;
  pageCount: number;
  total: number;
}) {
  if (pageCount <= 1) return null;

  const first = (page - 1) * PAGE_SIZE + 1;
  const last = Math.min(page * PAGE_SIZE, total);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-muted-foreground text-xs tabular-nums">
        {first}–{last} von {total}
      </p>

      <div className="flex items-center gap-1.5">
        <PageLink filter={filter} page={page - 1} disabled={page <= 1} label="Vorherige Seite">
          <ChevronLeftIcon className="size-3.5" aria-hidden />
          Zurück
        </PageLink>

        <span className="text-muted-foreground px-1 text-xs tabular-nums">
          Seite {page} von {pageCount}
        </span>

        <PageLink
          filter={filter}
          page={page + 1}
          disabled={page >= pageCount}
          label="Nächste Seite"
        >
          Weiter
          <ChevronRightIcon className="size-3.5" aria-hidden />
        </PageLink>
      </div>
    </div>
  );
}

function PageLink({
  filter,
  page,
  disabled,
  label,
  children,
}: {
  filter: InvoiceFilter;
  page: number;
  disabled: boolean;
  label: string;
  children: React.ReactNode;
}) {
  const className = cn(
    "border-border inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors duration-100 outline-none",
    disabled
      ? "text-muted-foreground/50 pointer-events-none opacity-60"
      : "text-muted-foreground hover:bg-surface-2 hover:text-foreground focus-visible:ring-ring/50 focus-visible:border-ring focus-visible:ring-3",
  );

  if (disabled) {
    return (
      <span aria-disabled className={className}>
        {children}
      </span>
    );
  }

  return (
    <Link
      href={`/rechnungen${filterToQuery({ ...filter, page })}`}
      aria-label={label}
      scroll={false}
      className={className}
    >
      {children}
    </Link>
  );
}
