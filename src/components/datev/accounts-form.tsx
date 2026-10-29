"use client";

import { useActionState } from "react";

import { saveInvoiceAccounts, saveSupplierAccounts, type DatevActionState } from "@/lib/incoming/datev/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const INITIAL: DatevActionState = { status: "idle", message: null };

type Accounts = { creditorAccount: string | null; expenseAccount: string | null };

/**
 * Kontierung fuer den DATEV-Export (Spec 22): Standard des Lieferanten oder
 * Abweichung dieser Rechnung. Konten kommen nur aus dieser Eingabe — nie aus
 * einem Modell.
 */
export function AccountsForm({
  mode,
  targetId,
  values,
  placeholder,
}: {
  mode: "supplier" | "invoice";
  targetId: string;
  values: Accounts | null;
  placeholder?: Accounts | null;
}) {
  const [state, formAction, isPending] = useActionState(
    mode === "supplier" ? saveSupplierAccounts : saveInvoiceAccounts,
    INITIAL,
  );
  // Nach einem Fehler die eingereichten Werte, sonst der gespeicherte Stand.
  const valueOf = (name: keyof Accounts) => state.values?.[name] ?? values?.[name] ?? "";

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name={mode === "supplier" ? "supplierId" : "invoiceId"} value={targetId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground text-xs">Kreditorenkonto</span>
          <Input
            name="creditorAccount"
            inputMode="numeric"
            defaultValue={valueOf("creditorAccount")}
            placeholder={placeholder?.creditorAccount ?? undefined}
            required={mode === "supplier"}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground text-xs">Aufwandskonto</span>
          <Input
            name="expenseAccount"
            inputMode="numeric"
            defaultValue={valueOf("expenseAccount")}
            placeholder={placeholder?.expenseAccount ?? undefined}
            required={mode === "supplier"}
          />
        </label>
      </div>
      {mode === "invoice" ? (
        <p className="text-muted-foreground text-xs">Leere Felder: Es gilt der Standard des Lieferanten.</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" size="sm" disabled={isPending}>
          {isPending ? "Speichert …" : mode === "supplier" ? "Standard speichern" : "Abweichung speichern"}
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
