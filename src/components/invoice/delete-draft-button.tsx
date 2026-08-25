"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LoaderIcon, Trash2Icon } from "lucide-react";

import { deleteDrafts } from "@/lib/invoice/actions";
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
 * Einzelnes Loeschen eines Entwurfs — mit Bestaetigung (Spec 09).
 *
 * Die Bestaetigung ist nicht dekorativ: Der Entwurf wird hart geloescht, es
 * gibt keinen Papierkorb (Soft-Delete ist Spec 14 und betrifft etwas anderes).
 * Sie benennt zugleich, warum das unbedenklich ist — ein Entwurf traegt keine
 * Nummer und reisst deshalb keine Luecke in den Nummernkreis (GoBD,
 * `rules/invoicing.md`).
 *
 * `type="button"`, weil dieser Knopf im Editor-Formular steht: Ein
 * Submit-Button wuerde beim Oeffnen des Dialogs das Formular abschicken.
 */
export function DeleteDraftButton({ invoiceId }: { invoiceId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function confirm() {
    startTransition(async () => {
      const result = await deleteDrafts([invoiceId]);

      if (result.status === "error") {
        setError(result.message);
        return;
      }

      setOpen(false);
      router.replace("/rechnungen");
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
        Entwurf löschen
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Entwurf löschen?</DialogTitle>
            <DialogDescription>
              Dieser Entwurf trägt keine Rechnungsnummer und reißt beim Löschen keine Lücke in den
              Nummernkreis. Das Löschen lässt sich nicht rückgängig machen.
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
