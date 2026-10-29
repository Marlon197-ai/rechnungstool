"use client";

import { useActionState } from "react";

import { assignPurchaseOrder, type IncomingActionState } from "@/lib/incoming/actions";
import { Button } from "@/components/ui/button";

const INITIAL: IncomingActionState = { status: "idle", message: null };

type Option = { id: string; label: string };

/**
 * Bestellung manuell zuordnen oder die Zuordnung loesen (Spec 21, vor der
 * Freigabe). Danach laufen die Pruefungen neu.
 */
export function PoAssignForm({
  invoiceId,
  currentId,
  options,
}: {
  invoiceId: string;
  currentId: string | null;
  options: readonly Option[];
}) {
  const [state, formAction, isPending] = useActionState(assignPurchaseOrder, INITIAL);

  return (
    <form action={formAction} className="flex flex-wrap items-end gap-3 text-sm">
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <label className="flex min-w-60 flex-col gap-1">
        <span className="text-muted-foreground text-xs">Bestellung</span>
        {/* key: React setzt das Formular nach der Action auf den Standardwert
            beim Mounten zurueck — ohne Neuaufbau stuende hier wieder die alte
            Bestellung, und ein zweiter Klick ordnete sie still erneut zu. */}
        <select
          key={currentId ?? ""}
          name="purchaseOrderId"
          defaultValue={currentId ?? ""}
          className="border-border bg-surface-1 hover:border-border-hover h-8 rounded-lg border px-2 transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <option value="">Keine Bestellung (Zuordnung lösen)</option>
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <Button type="submit" variant="outline" size="sm" disabled={isPending}>
        {isPending ? "Prüft …" : "Zuordnung übernehmen"}
      </Button>
      {state.message ? (
        <span role={state.status === "error" ? "alert" : "status"} className={state.status === "error" ? "text-destructive" : "text-muted-foreground"}>
          {state.message}
        </span>
      ) : null}
    </form>
  );
}
