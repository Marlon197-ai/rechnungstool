import { Check, Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { IMPORT_STATUS_LABEL, type ImportJobStatus } from "@/components/import/import-status";
import type { Database } from "@/lib/supabase/types";

/**
 * „Import in Arbeit" als eigener Zustand (`rules/design-system.md`, Empty
 * States).
 *
 * Bewusst **kein Fortschrittsbalken**: Weder der Markdown-Parser noch die
 * LLM-Extraktion kennen einen Prozentwert. Ein Balken müsste ihn erfinden, und
 * ein erfundener Fortschritt ist schlimmer als gar keiner — er verspricht eine
 * Restzeit, die niemand kennt. Gezeigt werden stattdessen die Stufen, die es
 * wirklich gibt, mit der aktuellen als pulsierendem Punkt.
 *
 * Der PDF-Pfad bekommt einen zusätzlichen Hinweis: Dort zieht ein lokaler
 * Worker (guidelines 008), und wenn der nicht läuft, wartet der Job. Das ist
 * kein Fehler des Nutzers, aber er soll es erklärt bekommen statt eine Anzeige
 * anzustarren, die sich nie bewegt.
 */

type FileType = Database["public"]["Enums"]["import_file_type"] | null;

/** Die Stufen je Pfad — genau die, die die Statusmaschine kennt (Spec 10). */
const STAGES: Record<"pdf" | "markdown", ImportJobStatus[]> = {
  markdown: ["uploaded", "parsing", "extracted"],
  pdf: ["uploaded", "extracting", "extracted"],
};

export function ImportProgress({
  status,
  fileType,
}: {
  jobId: string;
  status: ImportJobStatus;
  fileType: FileType;
}) {
  const stages = STAGES[fileType === "pdf" ? "pdf" : "markdown"];
  const current = stages.indexOf(status);

  return (
    <div className="border-border bg-surface-1 ring-elevated flex flex-col gap-5 rounded-xl border p-6">
      <ol className="flex flex-col gap-3">
        {stages.map((stage, index) => {
          const done = current > index;
          const active = current === index;

          return (
            <li key={stage} className="flex items-center gap-3 text-sm">
              <span
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-full",
                  done && "bg-final/15 text-final",
                  active && "bg-primary/15 text-primary",
                  !done && !active && "bg-surface-2 text-muted-foreground",
                )}
                aria-hidden
              >
                {done ? (
                  <Check className="size-3" />
                ) : active ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <span className="bg-muted-foreground/40 size-1.5 rounded-full" />
                )}
              </span>
              <span className={cn(done || active ? "text-foreground" : "text-muted-foreground")}>
                {IMPORT_STATUS_LABEL[stage]}
              </span>
            </li>
          );
        })}
      </ol>

      <p className="text-muted-foreground text-sm">
        {fileType === "pdf"
          ? "Die Auswertung läuft auf dem lokalen Extraktions-Worker. Läuft er gerade nicht, bleibt der Import stehen, bis er wieder da ist — die Datei geht dabei nicht verloren."
          : "Die Datei wird gegen die Vorlage gelesen. Das dauert nur einen Moment."}
      </p>
    </div>
  );
}
