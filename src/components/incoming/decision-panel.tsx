"use client";

import { useActionState, useState } from "react";
import { BadgeCheckIcon, LoaderIcon, XCircleIcon } from "lucide-react";

import {
  approveIncomingInvoice,
  rejectIncomingInvoice,
  type IncomingActionState,
} from "@/lib/incoming/actions";
import { REJECTION_REASON_LABEL, REJECTION_REASONS } from "@/lib/incoming/labels";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const INITIAL: IncomingActionState = { status: "idle", message: null };

/**
 * Freigeben oder Ablehnen (Spec 20).
 *
 * `blockers` kommt vom Server und benennt, was eine Freigabe heute verhindert —
 * dieselben Bedingungen, die der DB-Guard prueft. Die Schaltflaeche ist dann
 * deaktiviert; entscheidend bleibt der Guard, nicht diese Anzeige.
 */
export function DecisionPanel({
  invoiceId,
  blockers,
}: {
  invoiceId: string;
  blockers: readonly string[];
}) {
  const [approveState, approveAction, approving] = useActionState(approveIncomingInvoice, INITIAL);
  const [rejectState, rejectAction, rejecting] = useActionState(rejectIncomingInvoice, INITIAL);
  const [reason, setReason] = useState<string>("");

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <form action={approveAction} className="flex flex-col gap-3">
        <input type="hidden" name="invoiceId" value={invoiceId} />
        <h3 className="text-sm font-medium">Freigeben</h3>
        {blockers.length > 0 ? (
          <ul className="text-muted-foreground flex list-disc flex-col gap-1 pl-5 text-sm">
            {blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">
            Keine offenen Fehler, alle Warnungen quittiert. Die Freigabe ist der Schritt, ab dem der Beleg nicht mehr geändert wird.
          </p>
        )}
        <Button type="submit" disabled={approving || blockers.length > 0} className="self-start">
          {approving ? (
            <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
          ) : (
            <BadgeCheckIcon data-icon="inline-start" aria-hidden />
          )}
          Freigeben
        </Button>
        {approveState.message ? (
          <p role={approveState.status === "error" ? "alert" : "status"} className={approveState.status === "error" ? "text-destructive text-sm" : "text-muted-foreground text-sm"}>
            {approveState.message}
          </p>
        ) : null}
      </form>

      <form action={rejectAction} className="flex flex-col gap-3">
        <input type="hidden" name="invoiceId" value={invoiceId} />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">Ablehnen</legend>
          {REJECTION_REASONS.map((value) => (
            <label
              key={value}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-md px-2 py-1 text-sm transition-colors duration-100",
                "hover:bg-surface-2 has-[:focus-visible]:outline-ring has-[:focus-visible]:outline-2",
              )}
            >
              <input
                type="radio"
                name="reason"
                value={value}
                checked={reason === value}
                onChange={() => setReason(value)}
                className="accent-primary mt-0.5"
              />
              {REJECTION_REASON_LABEL[value]}
            </label>
          ))}
        </fieldset>
        <Textarea
          name="note"
          maxLength={1000}
          placeholder={reason === "other" ? "Erläuterung (Pflicht)" : "Erläuterung (optional)"}
          required={reason === "other"}
          aria-label="Erläuterung zur Ablehnung"
          rows={3}
        />
        <Button type="submit" variant="outline" disabled={rejecting || reason === ""} className="self-start">
          {rejecting ? (
            <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
          ) : (
            <XCircleIcon data-icon="inline-start" aria-hidden />
          )}
          Ablehnen
        </Button>
        {rejectState.message ? (
          <p role={rejectState.status === "error" ? "alert" : "status"} className={rejectState.status === "error" ? "text-destructive text-sm" : "text-muted-foreground text-sm"}>
            {rejectState.message}
          </p>
        ) : null}
      </form>
    </div>
  );
}
