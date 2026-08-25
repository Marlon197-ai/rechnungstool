import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Das Dokument-Blatt: helles Papier auf der dunklen Arbeitsflaeche
 * (references/design-analysis.md §4 — "Urkunde vs. Arbeit"). Es bleibt in
 * beiden Themes hell, weil eine Rechnung ein Dokument ist und kein UI-Panel.
 *
 * Hier nur das Primitive. Der reale Beleginhalt kommt mit dem Generator (06)
 * und der Detailansicht (09).
 */
export function DocumentSheet({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-slot="document-sheet"
      className={cn(
        "bg-sheet text-sheet-foreground shadow-sheet mx-auto w-full max-w-2xl rounded-lg p-8",
        className,
      )}
    >
      {children}
    </div>
  );
}
