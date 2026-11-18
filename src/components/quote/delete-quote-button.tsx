"use client";

import { useState, useTransition } from "react";
import { LoaderIcon, Trash2Icon } from "lucide-react";

import { deleteQuote } from "@/lib/quote/actions";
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
 * Loeschen eines Angebotsentwurfs mit Bestaetigung (Muster `DeleteDraftButton`).
 *
 * Nur fuer Entwuerfe ohne Nummer — eine vergebene Angebotsnummer kann schon
 * beim Kunden liegen (guidelines 035 P. 5); die Seite blendet den Knopf dann
 * aus, die Datenbank lehnt es zusaetzlich ab.
 *
 * `type="button"`, weil der Knopf im Formular steht.
 */
export function DeleteQuoteButton({ quoteId }: { quoteId: string }) {
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function confirm() {
    startTransition(async () => {
      // Bei Erfolg leitet die Aktion selbst auf die Liste um.
      const result = await deleteQuote(quoteId);
      if (result.status === "error") setError(result.message ?? "Löschen fehlgeschlagen.");
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        onClick={() => setOpen(true)}
        className="text-muted-foreground hover:text-destructive"
      >
        Angebot löschen
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Angebot löschen?</DialogTitle>
            <DialogDescription>
              Dieser Entwurf trägt noch keine Angebotsnummer. Das Löschen lässt sich nicht
              rückgängig machen.
            </DialogDescription>
          </DialogHeader>

          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={isPending}>
                Abbrechen
              </Button>
            </DialogClose>
            <Button type="button" variant="destructive" onClick={confirm} disabled={isPending}>
              {isPending ? (
                <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
              ) : (
                <Trash2Icon data-icon="inline-start" aria-hidden />
              )}
              Endgültig löschen
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
