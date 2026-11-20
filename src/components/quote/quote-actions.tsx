"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Check, CircleAlert, FileDown, FileText, LoaderIcon, Send } from "lucide-react";

import { issueQuote, regenerateQuotePdf, setQuoteDecision } from "@/lib/quote/actions";
import type { QuoteFormState } from "@/lib/quote/state";
import { canDecide, canInvoice, canSupersede, type QuoteStatus } from "@/lib/quote/status";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * Aktionen eines Angebots je Status (Spec 23 B, guidelines 035 P. 7–11).
 *
 * Welche Knoepfe es gibt, entscheiden die Regeln in `status.ts`; die
 * Datenbank erzwingt sie ein zweites Mal. Jede Aktion leitet bei Erfolg
 * selbst auf die Detailseite um — hier bleibt nur die Fehlermeldung.
 */

function useQuoteAction() {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run(action: () => Promise<QuoteFormState>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.status === "error") setError(result.message ?? "Das hat nicht geklappt.");
    });
  }

  return { isPending, error, run };
}

function ErrorLine({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-destructive flex items-start gap-2 text-sm">
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      {message}
    </p>
  );
}

/**
 * „Versenden“ mit Bestaetigung. Wie beim Finalisieren (rules/design-system.md)
 * benennt der Dialog die Unveraenderbarkeit ausdruecklich.
 */
export function IssueQuoteButton({ quoteId, hasNumber }: { quoteId: string; hasNumber: boolean }) {
  const [open, setOpen] = useState(false);
  const { isPending, error, run } = useQuoteAction();

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <Send data-icon="inline-start" aria-hidden />
        Versenden
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Angebot versenden?</DialogTitle>
            <DialogDescription>
              {hasNumber
                ? "Das Angebot behält seine Nummer."
                : "Das Angebot bekommt jetzt seine Angebotsnummer."}{" "}
              Versendet wird der <strong>gespeicherte</strong> Stand — ungespeicherte Änderungen im
              Formular gehen verloren. Danach ist das Angebot <strong>unveränderbar</strong>: Inhalt,
              Positionen und Beträge lassen sich nicht mehr bearbeiten, Änderungen gehen nur noch als
              neue Version. Das PDF wird erzeugt und abgelegt — verschicken musst du es selbst.
            </DialogDescription>
          </DialogHeader>

          <ErrorLine message={error} />

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={isPending}>
                Abbrechen
              </Button>
            </DialogClose>
            <Button type="button" onClick={() => run(() => issueQuote(quoteId))} disabled={isPending}>
              {isPending ? (
                <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
              ) : (
                <Send data-icon="inline-start" aria-hidden />
              )}
              Festschreiben und PDF erzeugen
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Aktionsleiste in der Seitenspalte eines nicht mehr bearbeitbaren Angebots.
 */
export function QuoteActions({
  quoteId,
  status,
  pdfReady,
  pdfMissing,
}: {
  quoteId: string;
  status: QuoteStatus;
  /** Bestaetigtes PDF liegt ab. */
  pdfReady: boolean;
  /** Versendet, aber das PDF fehlt (Ablage gescheitert). */
  pdfMissing: boolean;
}) {
  const { isPending, error, run } = useQuoteAction();

  return (
    <div className="flex flex-col gap-3">
      {pdfReady ? (
        <div className="grid grid-cols-2 gap-2">
          <Button asChild variant="outline">
            <a href={`/api/quotes/${quoteId}/pdf`} target="_blank" rel="noopener">
              <FileText data-icon="inline-start" aria-hidden />
              PDF ansehen
            </a>
          </Button>
          <Button asChild variant="outline">
            <a href={`/api/quotes/${quoteId}/pdf?download=1`}>
              <FileDown data-icon="inline-start" aria-hidden />
              Herunterladen
            </a>
          </Button>
        </div>
      ) : null}

      {pdfMissing ? (
        <div className="border-destructive/30 bg-destructive/5 flex flex-col gap-2 rounded-lg border p-3">
          <p className="text-sm">
            Das Angebot ist festgeschrieben, aber das PDF fehlt noch. Es wird aus den unveränderten
            Daten erzeugt.
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => run(() => regenerateQuotePdf(quoteId))}
            disabled={isPending}
          >
            {isPending ? (
              <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
            ) : (
              <FileText data-icon="inline-start" aria-hidden />
            )}
            PDF erzeugen
          </Button>
        </div>
      ) : null}

      {canDecide(status) ? (
        <div role="group" aria-label="Antwort des Kunden" className="grid grid-cols-2 gap-2">
          {(["accepted", "declined"] as const).map((decision) => {
            const active = status === decision;
            return (
              <Button
                key={decision}
                type="button"
                variant="outline"
                aria-pressed={active}
                disabled={isPending || active}
                onClick={() => run(() => setQuoteDecision(quoteId, decision))}
                // Der aktive Zustand muss ohne Farbe erkennbar sein: Haken + Rahmen.
                className={cn(
                  active &&
                    "border-primary/60 bg-primary/10 text-foreground dark:border-primary/60 dark:bg-primary/15 disabled:opacity-100",
                )}
              >
                {active ? <Check data-icon="inline-start" aria-hidden /> : null}
                {decision === "accepted" ? "Angenommen" : "Abgelehnt"}
              </Button>
            );
          })}
        </div>
      ) : null}

      {canInvoice(status) ? (
        <Button asChild>
          <Link href={`/rechnungen/neu?angebot=${quoteId}`}>Rechnung erstellen</Link>
        </Button>
      ) : null}

      {status === "declined" ? (
        <p className="text-muted-foreground text-xs">
          Aus einem abgelehnten Angebot entsteht keine Rechnung. Ändert der Kunde seine Meinung,
          zuerst auf „Angenommen“ setzen.
        </p>
      ) : null}

      {canSupersede(status) ? (
        <Button asChild variant="ghost">
          <Link href={`/angebote/neu?von=${quoteId}`}>Neue Version anlegen</Link>
        </Button>
      ) : null}

      <ErrorLine message={error} />
    </div>
  );
}
