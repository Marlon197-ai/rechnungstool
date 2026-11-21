import Link from "next/link";

import { QUOTE_STATUSES, type QuoteStatus } from "@/lib/quote/status";
import { cn } from "@/lib/utils";
import { QuoteStatusDot, quoteStatusLabel } from "@/components/quote/quote-status";

/**
 * Inline-Toolbar der Angebotsliste (Spec 23 B, `rules/design-system.md`).
 *
 * Status-Chips direkt ueber der Tabelle, der aktive Filter ist immer sichtbar.
 * Server Component: Jeder Chip ist ein Link mit `?status=…` — kein lokaler
 * Zustand, mittlerer Klick und Zurueck-Taste funktionieren.
 */
const CHIP =
  "focus-visible:ring-ring/50 focus-visible:border-ring inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors duration-100 outline-none focus-visible:ring-3";

function chipClass(active: boolean): string {
  return cn(
    CHIP,
    active
      ? "border-border-hover bg-surface-3 text-foreground"
      : "border-border text-muted-foreground hover:bg-surface-2 hover:text-foreground",
  );
}

export function QuoteToolbar({ status }: { status: QuoteStatus | null }) {
  return (
    <nav
      aria-label="Angebote nach Status filtern"
      className="border-border bg-surface-1 ring-elevated flex flex-wrap items-center gap-1.5 rounded-xl border px-3 py-2.5"
    >
      <Link
        href="/angebote"
        aria-current={status === null ? "page" : undefined}
        className={chipClass(status === null)}
      >
        Alle
      </Link>
      {QUOTE_STATUSES.map((key) => (
        <Link
          key={key}
          href={`/angebote?status=${key}`}
          aria-current={status === key ? "page" : undefined}
          className={chipClass(status === key)}
        >
          <QuoteStatusDot status={key} />
          {quoteStatusLabel(key)}
        </Link>
      ))}
    </nav>
  );
}
