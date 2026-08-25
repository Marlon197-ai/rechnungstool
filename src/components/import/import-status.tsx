import { cn } from "@/lib/utils";
import type { Database } from "@/lib/supabase/types";

/**
 * Job-Status als Punkt + Label — dieselbe Sprache wie `invoice-status.tsx`
 * (`rules/design-system.md`: Punkt + Label, nie ein gefuellter Pill).
 *
 * Kein Gruen fuer „extrahiert": Extrahiert heisst **Vorschlag liegt vor**, nicht
 * „fertig". Die Rechnung entsteht erst, wenn der Nutzer im Review bestaetigt
 * (Spec 11) — ein gruener Punkt wuerde eine Freigabe suggerieren, die niemand
 * erteilt hat.
 */

export type ImportJobStatus = Database["public"]["Enums"]["import_job_status"];

export const IMPORT_STATUS_LABEL: Record<ImportJobStatus, string> = {
  uploaded: "Wartet",
  parsing: "Wird gelesen",
  extracting: "Wird ausgewertet",
  extracted: "Bereit zur Prüfung",
  failed: "Fehlgeschlagen",
  confirmed: "Übernommen",
};

const DOT: Record<ImportJobStatus, string> = {
  uploaded: "bg-muted-foreground",
  // Die laufenden Zustaende pulsieren — das ist die einzige Bewegung auf der
  // Seite und sagt „hier passiert gerade etwas", ohne einen Fortschrittsbalken
  // zu erfinden, dessen Prozentwert niemand kennt.
  parsing: "bg-primary animate-pulse",
  extracting: "bg-primary animate-pulse",
  extracted: "bg-final",
  failed: "bg-destructive",
  confirmed: "bg-final ring-final/30 ring-2",
};

export function ImportStatus({ status }: { status: ImportJobStatus }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span className={cn("size-2 shrink-0 rounded-full", DOT[status])} aria-hidden />
      {IMPORT_STATUS_LABEL[status]}
    </span>
  );
}

/** Läuft gerade etwas? Steuert das automatische Nachladen der Liste. */
export function isImportRunning(status: ImportJobStatus): boolean {
  return status === "uploaded" || status === "parsing" || status === "extracting";
}
