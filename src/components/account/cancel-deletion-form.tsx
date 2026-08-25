"use client";

import { useActionState } from "react";
import { LoaderIcon, Undo2Icon } from "lucide-react";

import { cancelAccountDeletion } from "@/lib/account/actions";
import { initialDeletionActionState } from "@/lib/account/state";
import { Button } from "@/components/ui/button";

/**
 * Widerruf des Loeschantrags (Spec 14).
 *
 * Bewusst ohne Rueckfrage-Modal: Der Widerruf stellt den Normalzustand wieder
 * her und vernichtet nichts. Eine Bestaetigung waere hier nur eine Huerde vor
 * dem harmlosen Weg — die Bestaetigung steht am Antrag, wo sie hingehoert.
 */
export function CancelDeletionForm({ requestId }: { requestId: string }) {
  const [state, formAction, isPending] = useActionState(
    cancelAccountDeletion,
    initialDeletionActionState,
  );

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="requestId" value={requestId} />

      {state.status === "error" ? (
        <p role="alert" className="text-destructive text-sm">
          {state.message}
        </p>
      ) : null}

      <Button type="submit" disabled={isPending} className="self-start">
        {isPending ? (
          <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
        ) : (
          <Undo2Icon data-icon="inline-start" aria-hidden />
        )}
        Löschung widerrufen
      </Button>
    </form>
  );
}
