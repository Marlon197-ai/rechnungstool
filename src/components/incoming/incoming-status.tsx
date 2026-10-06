import { cn } from "@/lib/utils";
import { INCOMING_STATUS_LABEL } from "@/lib/incoming/labels";
import type { IncomingStatus as Status } from "@/lib/incoming/schema";

/**
 * Status eines Eingangsbelegs als Punkt + Label — dieselbe Sprache wie
 * `import-status.tsx` und `invoice-status.tsx` (design-system.md).
 *
 * Messing (`final`) erst ab der Freigabe: „eingelesen" und „geprueft" sind
 * Zwischenstaende, keine Entscheidung.
 */
const DOT: Record<Status, string> = {
  received: "bg-muted-foreground",
  extracted: "bg-primary",
  checked: "bg-primary",
  needs_review: "bg-destructive",
  approved: "bg-final",
  exported: "bg-final ring-final/30 ring-2",
  rejected: "bg-muted-foreground/50",
};

export function IncomingStatus({ status }: { status: Status }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span className={cn("size-2 shrink-0 rounded-full", DOT[status])} aria-hidden />
      {INCOMING_STATUS_LABEL[status]}
    </span>
  );
}
