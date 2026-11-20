import { cn } from "@/lib/utils";
import type { Tables } from "@/lib/supabase/types";

/**
 * Angebotsstatus als Punkt + Label (`rules/design-system.md`).
 *
 * Alle fuenf Werte der Spalte (Spec 23 A/B):
 *
 *   ● Entwurf      neutral
 *   ● Versendet    Petrol
 *   ● Angenommen   Petrol mit Ring
 *   ● Abgelehnt    entsaettigt
 *   ● In Rechnung  Messing — die Rechnung daraus ist der festgeschriebene Teil
 */

type QuoteStatusValue = Tables<"quotes">["status"];

const LABEL: Record<string, string> = {
  draft: "Entwurf",
  sent: "Versendet",
  accepted: "Angenommen",
  declined: "Abgelehnt",
  invoiced: "In Rechnung",
};

const DOT: Record<string, string> = {
  draft: "bg-muted-foreground",
  sent: "bg-primary",
  accepted: "bg-primary ring-primary/30 ring-2",
  declined: "bg-muted-foreground opacity-60",
  invoiced: "bg-final",
};

export function quoteStatusLabel(status: QuoteStatusValue): string {
  return LABEL[status] ?? status;
}

/** Nur der Punkt — fuer Filter-Chips, deren Label daneben steht. */
export function QuoteStatusDot({ status }: { status: QuoteStatusValue }) {
  return (
    <span
      className={cn("size-1.5 shrink-0 rounded-full", DOT[status] ?? DOT.draft)}
      aria-hidden
    />
  );
}

export function QuoteStatus({
  status,
  className,
}: {
  status: QuoteStatusValue;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-xs", className)}>
      <QuoteStatusDot status={status} />
      <span className="text-muted-foreground">{quoteStatusLabel(status)}</span>
    </span>
  );
}
