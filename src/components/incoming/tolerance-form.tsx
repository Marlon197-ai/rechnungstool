"use client";

import { useActionState } from "react";

import { updatePurchaseOrderTolerances, type IncomingActionState } from "@/lib/incoming/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Tolerances } from "@/lib/incoming/match";

const INITIAL: IncomingActionState = { status: "idle", message: null };

/** Toleranzen des Bestellabgleichs (Spec 21). Jede Aenderung protokolliert die Datenbank. */
export function ToleranceForm({ tolerances }: { tolerances: Tolerances }) {
  const [state, formAction, isPending] = useActionState(updatePurchaseOrderTolerances, INITIAL);
  const comma = (value: string) => value.replace(".", ",");
  // Nach einem Fehler die eingereichten Werte, sonst der gespeicherte Stand.
  const valueOf = (name: keyof Tolerances) => state.values?.[name] ?? comma(tolerances[name]);

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground text-xs">Preis relativ (%)</span>
          <Input name="priceRelative" inputMode="decimal" defaultValue={valueOf("priceRelative")} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground text-xs">Preis absolut (€)</span>
          <Input name="priceAbsolute" inputMode="decimal" defaultValue={valueOf("priceAbsolute")} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground text-xs">Menge relativ (%)</span>
          <Input name="quantityRelative" inputMode="decimal" defaultValue={valueOf("quantityRelative")} required />
        </label>
      </div>
      <p className="text-muted-foreground text-xs">
        Beim Preis gilt die großzügigere der beiden Grenzen. Werte genau auf der Grenze gelten als passend.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" size="sm" disabled={isPending}>
          {isPending ? "Speichert …" : "Toleranzen speichern"}
        </Button>
        {state.message ? (
          <span role={state.status === "error" ? "alert" : "status"} className={state.status === "error" ? "text-destructive text-sm" : "text-muted-foreground text-sm"}>
            {state.message}
          </span>
        ) : null}
      </div>
    </form>
  );
}
