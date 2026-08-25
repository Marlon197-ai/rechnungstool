"use client";

import { useActionState, useState } from "react";
import { LoaderIcon, Trash2Icon } from "lucide-react";

import { requestAccountDeletion } from "@/lib/account/actions";
import { initialDeletionActionState } from "@/lib/account/state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
 * Bestaetigung des Loeschantrags (Spec 14).
 *
 * Das Modal benennt beide Seiten ausdruecklich — was verschwindet und was aus
 * gesetzlicher Pflicht bleibt. Die Aufbewahrung ist die eine Folge, die der
 * Nutzer nach dem Antrag nicht mehr aendern kann; sie steht deshalb als
 * aktives Haekchen da und nicht als Andeutung im Fliesstext.
 *
 * `type="button"` am Einstieg, damit der Dialog nichts abschickt, was um ihn
 * herum steht.
 */
export function DeleteAccountDialog({ graceDays }: { graceDays: number }) {
  const [open, setOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [state, formAction, isPending] = useActionState(
    requestAccountDeletion,
    initialDeletionActionState,
  );

  return (
    <>
      <Button
        type="button"
        variant="destructive"
        onClick={() => setOpen(true)}
        className="self-start"
      >
        <Trash2Icon data-icon="inline-start" aria-hidden />
        Konto löschen
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form action={formAction} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>Konto löschen?</DialogTitle>
              <DialogDescription>
                Der Antrag sperrt dieses Konto sofort. Ausgeführt wird er nach{" "}
                {graceDays} Tagen — bis dahin lässt er sich jederzeit
                widerrufen.
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-3 text-sm">
              <div>
                <p className="font-medium">Gelöscht wird</p>
                <p className="text-muted-foreground">
                  Firmen- und Kontaktdaten, die Zugangsdaten, alle Entwürfe und
                  alle Datei-Importe samt hochgeladener Quelldateien.
                </p>
              </div>

              <div>
                <p className="font-medium">Erhalten bleibt</p>
                <p className="text-muted-foreground">
                  Jede finalisierte und stornierte Rechnung mit ihren Beträgen,
                  Empfängerdaten und Dateien. Sie wird aus gesetzlicher
                  Aufbewahrungspflicht 10 Jahre gespeichert und ist danach über
                  dieses Konto nicht mehr abrufbar.
                </p>
              </div>
            </div>

            <label className="border-border bg-surface-1 flex items-start gap-3 rounded-lg border p-3 text-sm">
              <Checkbox
                checked={acknowledged}
                onCheckedChange={(value) => setAcknowledged(value === true)}
                aria-label="Aufbewahrungspflicht zur Kenntnis genommen"
                className="mt-0.5"
              />
              <span>
                Mir ist bekannt, dass finalisierte Rechnungen 10 Jahre
                gespeichert bleiben und nicht gelöscht werden können.
              </span>
            </label>

            {/*
              Der Wert wird aus dem State geschrieben statt aus dem DOM: Das
              Haekchen ist eine Radix-Komponente, deren Zustand nicht
              zwangslaeufig als Formularfeld ankommt. Was der Server prueft,
              soll genau das sein, was der Nutzer gesehen hat.
            */}
            <input
              type="hidden"
              name="acknowledged"
              value={acknowledged ? "on" : "off"}
            />

            {state.status === "error" ? (
              <p role="alert" className="text-destructive text-sm">
                {state.message}
              </p>
            ) : null}

            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost" disabled={isPending}>
                  Abbrechen
                </Button>
              </DialogClose>
              <Button type="submit" variant="destructive" disabled={isPending}>
                {isPending ? (
                  <LoaderIcon
                    className="animate-spin"
                    data-icon="inline-start"
                    aria-hidden
                  />
                ) : (
                  <Trash2Icon data-icon="inline-start" aria-hidden />
                )}
                Löschung beantragen
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
