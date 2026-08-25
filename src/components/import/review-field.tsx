"use client";

import { Check, TriangleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { reasonText, type PendingField } from "@/lib/import/review";

/**
 * Die Hülle um ein markiertes Feld im Review (Spec 11).
 *
 * Drei Dinge macht sie sichtbar, und alle drei sind Pflicht aus der Spec:
 *
 *  1. **Dass** das Feld unsicher ist — deutlich, nicht dezent.
 *  2. **Warum** — im Klartext, nicht als Kürzel. Eine Markierung, die sich
 *     nicht erklärt, wird zu Rauschen, und dann liest sie niemand mehr.
 *  3. **Der zweite Kandidat**, wenn die beiden Leseversuche uneinig waren:
 *     „beide Kandidaten werden angeboten; der Nutzer wählt einen oder tippt
 *     selbst."
 *
 * Nicht markierte Felder bekommen diese Hülle **nicht** — sie sind normal
 * editierbar und verlangen keine Bestätigung. Sonst wäre jedes Feld eine
 * Aufgabe, und das Gate verlöre seine Aussage.
 *
 * **Warum die Hülle Platz einfordern darf** (`className` von außen). In der
 * vierspaltigen Positionszeile ist eine Zelle rund 100 px breit; Begründung
 * und Kandidat brachen dort auf ein Wort je Zeile um, und der Knopf „2.
 * Leseversuch" war dreizeilig. Das ist nicht der Ausnahmefall, sondern der
 * Normalfall: Die Summen-Gegenprobe aus guidelines 016 markiert bei einer
 * Abweichung **Menge und Einzelpreis jeder Position**. Ein markiertes
 * Positionsfeld nimmt deshalb die ganze Zeile ein — die Markierung soll
 * gelesen werden, nicht bloß vorhanden sein.
 */

type Props = {
  pending: PendingField;
  acknowledged: boolean;
  onAcknowledge: () => void;
  /** Übernimmt den Kandidaten aus Pass 2 in das Eingabefeld. */
  onUseAlternative: (value: string) => void;
  /** Der aktuell im Feld stehende Wert — für den Vergleich mit dem Kandidaten. */
  current: string;
  /** Platzierung in der Umgebung — Positionsfelder brauchen die ganze Zeile. */
  className?: string;
  children: React.ReactNode;
};

export function ReviewField({
  pending,
  acknowledged,
  onAcknowledge,
  onUseAlternative,
  current,
  className,
  children,
}: Props) {
  const alternative = pending.alternative;

  // Der Kandidat wird nur angeboten, solange er sich vom aktuellen Wert
  // unterscheidet. Ein Knopf, der nichts ändert, sieht aus wie eine Wahl und
  // ist keine.
  const showAlternative =
    typeof alternative === "string" &&
    alternative.trim() !== "" &&
    alternative.trim() !== current.trim();

  return (
    <div
      data-acknowledged={acknowledged || undefined}
      className={cn(
        "rounded-lg border p-3 transition-colors duration-100 ease-[cubic-bezier(0.25,0.46,0.45,0.94)]",
        acknowledged
          ? "border-border bg-surface-1"
          : "border-destructive/40 bg-destructive/[0.04]",
        className,
      )}
    >
      {children}

      <p
        className={cn(
          "mt-2 flex items-start gap-1.5 text-xs",
          acknowledged ? "text-muted-foreground" : "text-destructive",
        )}
      >
        <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
        <span>{reasonText(pending)}</span>
      </p>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {showAlternative && (
          <button
            type="button"
            onClick={() => onUseAlternative(alternative)}
            className={cn(
              "border-border bg-surface-2 hover:border-border-hover focus-visible:ring-ring/50 rounded-md border px-2 py-1",
              "text-xs transition-colors duration-100 focus-visible:ring-2 focus-visible:outline-none",
            )}
          >
            2. Leseversuch: <span className="font-medium tabular-nums">{alternative}</span>
          </button>
        )}

        <label
          className={cn(
            "ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs",
            "focus-within:ring-ring/50 transition-colors duration-100 focus-within:ring-2",
            acknowledged
              ? "text-final"
              : "text-foreground hover:bg-surface-2",
          )}
        >
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={onAcknowledge}
            className="sr-only"
          />
          <span
            aria-hidden
            className={cn(
              "flex size-4 items-center justify-center rounded border transition-colors duration-100",
              acknowledged ? "border-final bg-final/15" : "border-border",
            )}
          >
            {acknowledged && <Check className="size-3" />}
          </span>
          {acknowledged ? "Geprüft" : "Als geprüft markieren"}
        </label>
      </div>
    </div>
  );
}
