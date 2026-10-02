import { CircleAlert, Info, TriangleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { FINDING_TYPE_LABEL, SEVERITY_LABEL, findingText } from "@/lib/incoming/labels";
import type { Tables } from "@/lib/supabase/types";

type Finding = Tables<"incoming_invoice_findings">;

const ORDER = { error: 0, warning: 1, info: 2 } as const;

const ICON = {
  error: CircleAlert,
  warning: TriangleAlert,
  info: Info,
} as const;

const TONE = {
  error: "text-destructive",
  warning: "text-final",
  info: "text-muted-foreground",
} as const;

/**
 * Befunde eines Eingangsbelegs, nach Schwere sortiert (Spec 18; Spec 20
 * ergaenzt Quittieren und Freigabe). Ein Befund traegt nie Dokumentinhalt —
 * angezeigt werden Art, Code bzw. Klartext und die Rechtsgrundlage.
 */
export function FindingsList({ findings }: { findings: readonly Finding[] }) {
  if (findings.length === 0) {
    return <p className="text-muted-foreground text-sm">Keine Befunde.</p>;
  }

  const sorted = [...findings].sort(
    (a, b) => ORDER[a.severity] - ORDER[b.severity] || a.code.localeCompare(b.code),
  );

  return (
    <ul className="flex flex-col divide-y divide-border/60">
      {sorted.map((finding) => {
        const Icon = ICON[finding.severity];
        return (
          <li key={finding.id} className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
            <Icon className={cn("mt-0.5 size-4 shrink-0", TONE[finding.severity])} aria-hidden />
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="text-sm">{findingText(finding.code)}</p>
              <p className="text-muted-foreground text-xs">
                {SEVERITY_LABEL[finding.severity]} · {FINDING_TYPE_LABEL[finding.finding_type]}
                {finding.legal_basis ? ` · ${finding.legal_basis}` : ""}
                {" · "}
                <code className="font-mono">{finding.code}</code>
              </p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
