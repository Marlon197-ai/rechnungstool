"use client";

import { useActionState } from "react";
import { LoaderIcon, RefreshCwIcon } from "lucide-react";

import { revalidateIncomingInvoice, type IncomingActionState } from "@/lib/incoming/actions";
import { Button } from "@/components/ui/button";

const INITIAL: IncomingActionState = { status: "idle", message: null };

/**
 * KoSIT-Pruefung erneut anstossen (Spec 18). Ersetzt nur die
 * `validation`-Befunde; der Beleg selbst bleibt unveraendert.
 */
export function RevalidateForm({ invoiceId }: { invoiceId: string }) {
  const [state, formAction, isPending] = useActionState(revalidateIncomingInvoice, INITIAL);

  return (
    <form action={formAction} className="flex flex-col items-start gap-2">
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <Button type="submit" variant="outline" size="sm" disabled={isPending}>
        {isPending ? (
          <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
        ) : (
          <RefreshCwIcon data-icon="inline-start" aria-hidden />
        )}
        {isPending ? "Prüft …" : "Formatprüfung erneut ausführen"}
      </Button>
      {state.message ? (
        <p
          role={state.status === "error" ? "alert" : "status"}
          className={state.status === "error" ? "text-destructive text-sm" : "text-muted-foreground text-sm"}
        >
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
