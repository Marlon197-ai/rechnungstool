"use client";

import { useActionState } from "react";

import { saveDatevSettings, type DatevActionState } from "@/lib/incoming/datev/actions";
import type { DatevSettings } from "@/lib/incoming/datev/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const INITIAL: DatevActionState = { status: "idle", message: null };

/** DATEV-Einstellungen des Mandanten (Spec 22). Ohne sie ist der Export gesperrt. */
export function DatevSettingsForm({ settings }: { settings: DatevSettings | null }) {
  const [state, formAction, isPending] = useActionState(saveDatevSettings, INITIAL);

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground text-xs">Beraternummer</span>
          <Input name="consultantNumber" inputMode="numeric" defaultValue={settings?.consultantNumber ?? ""} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground text-xs">Mandantennummer</span>
          <Input name="clientNumber" inputMode="numeric" defaultValue={settings?.clientNumber ?? ""} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground text-xs">Beginn des Wirtschaftsjahres</span>
          <Input name="fiscalYearStart" type="date" defaultValue={settings?.fiscalYearStart ?? ""} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground text-xs">Sachkontenlänge</span>
          <Input name="glAccountLength" inputMode="numeric" defaultValue={settings?.glAccountLength ?? 4} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground text-xs">Kontenrahmen</span>
          {/* key: React setzt das Formular nach der Action auf den Standardwert
              beim Mounten zurueck — ohne Neuaufbau stuende hier wieder der alte
              Kontenrahmen, und das naechste Speichern schriebe ihn still zurueck. */}
          <select
            key={settings?.chartOfAccounts ?? "SKR03"}
            name="chartOfAccounts"
            defaultValue={settings?.chartOfAccounts ?? "SKR03"}
            className="border-border bg-surface-1 h-9 rounded-md border px-3 text-sm focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <option value="SKR03">SKR03</option>
            <option value="SKR04">SKR04</option>
          </select>
        </label>
      </div>
      <p className="text-muted-foreground text-xs">
        Die Angaben stammen von Ihrer Steuerkanzlei. Jeder Exportlauf hält die Einstellungen fest, mit denen er entstand.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={isPending}>
          {isPending ? "Speichert …" : "Einstellungen speichern"}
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
