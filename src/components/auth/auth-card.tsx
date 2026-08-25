import type { ReactNode } from "react";
import { Receipt } from "lucide-react";

// Rahmen fuer alle Auth-Seiten: bewusst ohne App-Shell (keine Navigation,
// kein Mandant — beides existiert vor dem Login nicht).
export function AuthCard({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center px-6 py-12">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex items-center gap-2">
          <span className="bg-primary/12 text-primary flex size-7 items-center justify-center rounded-md">
            <Receipt className="size-4" aria-hidden />
          </span>
          <span className="text-sm font-semibold tracking-tight">
            E-Rechnung
          </span>
        </div>

        <div className="border-border bg-surface-1 ring-elevated flex flex-col gap-5 rounded-xl border p-6">
          <div className="flex flex-col gap-1">
            <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
            {description ? (
              <p className="text-muted-foreground text-sm">{description}</p>
            ) : null}
          </div>

          {children}
        </div>
      </div>
    </main>
  );
}
