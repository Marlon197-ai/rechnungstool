"use client";

import { AlertCircleIcon, RotateCcwIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * Die Fehlergrenze der eingeloggten Bereiche (Spec 12, AK „Fehlerzustand").
 *
 * Sie sitzt an der Route-Gruppe und nicht an einer einzelnen Seite: Der Fall,
 * den sie abfaengt, ist "eine Abfrage hat nicht geantwortet", und der kann auf
 * jeder dieser Seiten auftreten. Die Shell (Navigation, Mandant, Theme) bleibt
 * dabei stehen — nur der Inhaltsbereich wird ersetzt.
 *
 * **Warum es sie ueberhaupt gibt:** `lib/revenue/queries.ts` wirft, statt eine
 * fehlgeschlagene Abfrage als `0,00 €` auszugeben. Eine Null saehe aus wie ein
 * umsatzfreier Monat — der Nutzer koennte den Unterschied nicht erkennen und
 * wuerde eine falsche Zahl weiterverwenden. Lieber sichtbar kein Ergebnis als
 * unsichtbar ein falsches.
 *
 * `unstable_retry` statt `reset` (Next 16.2): `reset` rendert nur neu, ohne
 * erneut zu laden — bei einer fehlgeschlagenen Abfrage waere das genau der
 * wirkungslose Knopf.
 *
 * Die Fehlermeldung selbst wird **nicht** angezeigt. Sie kann einen Zeitraum,
 * eine Mandanten-ID oder einen Datenbankfehler enthalten; `rules/security.md`
 * laesst nichts davon in die Oberflaeche. Die `digest` ist der Faden zum
 * Server-Log und traegt selbst keine Daten.
 */
export default function AppError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  return (
    <div className="border-border bg-surface-1 ring-elevated flex flex-col items-center justify-center gap-3 rounded-xl border px-6 py-16 text-center">
      <div className="bg-destructive/10 text-destructive flex size-10 items-center justify-center rounded-lg">
        <AlertCircleIcon className="size-5" aria-hidden />
      </div>

      <div className="flex flex-col gap-1">
        <h2 className="text-base font-medium">Das hat nicht geklappt</h2>
        <p className="text-muted-foreground max-w-md text-sm">
          Die Daten für diese Ansicht konnten nicht geladen werden. Es wurde nichts verändert —
          Rechnungen und Belege sind unberührt.
        </p>
      </div>

      <Button onClick={() => unstable_retry()} variant="outline" className="mt-2">
        <RotateCcwIcon data-icon="inline-start" aria-hidden />
        Erneut versuchen
      </Button>

      {error.digest ? (
        <p className="text-muted-foreground font-mono text-xs">Kennung: {error.digest}</p>
      ) : null}
    </div>
  );
}
