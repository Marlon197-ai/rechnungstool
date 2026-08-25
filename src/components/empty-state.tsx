import type { ComponentType, ReactNode } from "react";

type EmptyStateProps = {
  icon: ComponentType<{ className?: string }>;
  title: string;
  description: string;
  /** Naechste Aktion. Pflicht laut design-system.md: nie eine leere Flaeche
   *  ohne Erklaerung und ohne Weg nach vorn. */
  action: ReactNode;
};

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: EmptyStateProps) {
  return (
    <div className="border-border bg-surface-1 ring-elevated flex flex-col items-center justify-center gap-3 rounded-xl border px-6 py-16 text-center">
      <div className="bg-surface-2 text-muted-foreground flex size-10 items-center justify-center rounded-lg">
        <Icon className="size-5" />
      </div>
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-medium">{title}</h2>
        <p className="text-muted-foreground max-w-md text-sm">{description}</p>
      </div>
      <div className="mt-2">{action}</div>
    </div>
  );
}
