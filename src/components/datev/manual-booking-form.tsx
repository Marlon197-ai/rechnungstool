"use client";

import { useActionState } from "react";

import { bookOutsideExport, type DatevActionState } from "@/lib/incoming/datev/actions";
import { MANUAL_BOOKING_REASON_LABEL, MANUAL_BOOKING_REASONS } from "@/lib/incoming/labels";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

const INITIAL: DatevActionState = { status: "idle", message: null };

/**
 * „Ausserhalb des Exports gebucht" (Review Spec 22, L4). Endgueltig — deshalb
 * hinter einem aufklappbaren Bereich und mit Pflicht-Erlaeuterung.
 */
export function ManualBookingForm({ invoiceId }: { invoiceId: string }) {
  const [state, formAction, isPending] = useActionState(bookOutsideExport, INITIAL);

  if (state.status === "success") {
    return <p role="status" className="text-muted-foreground text-xs">{state.message}</p>;
  }

  return (
    <details className="text-xs">
      <summary className="text-muted-foreground hover:text-foreground cursor-pointer select-none">
        Außerhalb des Exports gebucht …
      </summary>
      <form action={formAction} className="mt-2 flex flex-col gap-2">
        <input type="hidden" name="invoiceId" value={invoiceId} />
        <select
          name="reason"
          required
          defaultValue=""
          className="border-border bg-surface-1 h-8 rounded-md border px-2 text-xs focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <option value="" disabled>
            Grund wählen
          </option>
          {MANUAL_BOOKING_REASONS.map((reason) => (
            <option key={reason} value={reason}>
              {MANUAL_BOOKING_REASON_LABEL[reason]}
            </option>
          ))}
        </select>
        <Textarea name="note" required maxLength={1000} rows={2} placeholder="Wo und wie gebucht (z. B. Buchungsnummer der Kanzlei)" />
        <p className="text-muted-foreground">Endgültig: Der Beleg wird danach nie mehr exportiert.</p>
        <div className="flex items-center gap-2">
          <Button type="submit" variant="outline" size="sm" disabled={isPending}>
            {isPending ? "Speichert …" : "Vermerken"}
          </Button>
          {state.status === "error" ? <span role="alert" className="text-destructive">{state.message}</span> : null}
        </div>
      </form>
    </details>
  );
}
