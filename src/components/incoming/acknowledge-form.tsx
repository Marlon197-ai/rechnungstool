"use client";

import { useActionState } from "react";
import { CheckIcon, LoaderIcon } from "lucide-react";

import { acknowledgeIncomingFinding, type IncomingActionState } from "@/lib/incoming/actions";
import { Button } from "@/components/ui/button";

const INITIAL: IncomingActionState = { status: "idle", message: null };

/**
 * Eine Warnung ausdruecklich quittieren (Spec 20). Wer und wann setzt die
 * Datenbank selbst; ein Fehler oder ein Hinweis laesst sich nicht quittieren.
 */
export function AcknowledgeForm({ findingId }: { findingId: string }) {
  const [state, formAction, isPending] = useActionState(acknowledgeIncomingFinding, INITIAL);

  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="findingId" value={findingId} />
      <Button type="submit" variant="ghost" size="sm" disabled={isPending}>
        {isPending ? (
          <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
        ) : (
          <CheckIcon data-icon="inline-start" aria-hidden />
        )}
        Quittieren
      </Button>
      {state.status === "error" && state.message ? (
        <span role="alert" className="text-destructive text-xs">
          {state.message}
        </span>
      ) : null}
    </form>
  );
}
