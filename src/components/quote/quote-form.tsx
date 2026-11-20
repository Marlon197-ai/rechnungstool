"use client";

import { useActionState, useMemo, useState } from "react";
import { CircleAlert, Info } from "lucide-react";

import { createQuote, updateQuote } from "@/lib/quote/actions";
import type { FormQuoteInput } from "@/lib/quote/form";
import { initialQuoteFormState, type QuoteFormState } from "@/lib/quote/state";
import type { FormLineInput } from "@/lib/invoice/adapters/form";
import { previewTotals } from "@/lib/invoice/preview";
import type { Tables } from "@/lib/supabase/types";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { TotalsPanel } from "@/components/invoice/totals-panel";
import {
  BuyerFields,
  FieldError,
  LineItemsEditor,
  Section,
  TextField,
  emptyLine,
} from "@/components/invoice/form-parts";
import { DeleteQuoteButton } from "@/components/quote/delete-quote-button";

/**
 * Angebotsformular (Spec 23 A).
 *
 * Gleicher Aufbau wie das Rechnungsformular und **dieselben Bausteine** fuer
 * Empfaenger und Positionen (`form-parts.tsx`): Was hier erfasst wird, soll
 * bei der Uebernahme ohne Umweg im Rechnungsformular stehen. Die Live-Summen
 * sind Anzeige; gerechnet wird auf dem Server.
 *
 * Kein Ausgabepfad und kein Leistungsdatum — beide entscheiden sich erst an
 * der Rechnung.
 */

type Props = {
  profile: Tables<"profiles">;
  initialValues: FormQuoteInput;
  /** Gesetzt heisst "vorhandenes Angebot bearbeiten". */
  quoteId?: string;
  /** Loeschbar sind nur Entwuerfe ohne Nummer (guidelines 035 P. 5). */
  deletable?: boolean;
  /** „Neue Version“: Vorgaengerangebot (guidelines 035 P. 11). */
  supersedesQuoteId?: string;
};

export function QuoteForm({
  profile,
  initialValues,
  quoteId,
  deletable = false,
  supersedesQuoteId,
}: Props) {
  const isEdit = quoteId !== undefined;

  const [state, action, pending] = useActionState<QuoteFormState, FormData>(
    isEdit ? updateQuote : createQuote,
    initialQuoteFormState,
  );

  const smallBusiness = profile.is_small_business;

  const [lines, setLines] = useState<FormLineInput[]>(() =>
    initialValues.lines.length > 0 ? initialValues.lines : [emptyLine()],
  );

  // Nach einem Fehler kommen die Rohwerte zurueck (Muster aus dem Rechnungsformular).
  const [seenState, setSeenState] = useState(state);
  if (seenState !== state) {
    setSeenState(state);
    if (state.values && state.values.lines.length > 0) setLines(state.values.lines);
  }

  const preview = useMemo(
    () => previewTotals(lines, { active: smallBusiness, note: profile.small_business_note }),
    [lines, smallBusiness, profile.small_business_note],
  );

  const errorOf = (name: string) => state.fieldErrors?.[name];
  const valueOf = (name: string): string => {
    const key = name as keyof FormQuoteInput;
    const restored = state.values?.[key];
    if (typeof restored === "string") return restored;
    const initial = initialValues[key];
    return typeof initial === "string" ? initial : "";
  };

  const updateLine = (index: number, patch: Partial<FormLineInput>) =>
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  const addLine = () => setLines((current) => [...current, emptyLine()]);
  const removeLine = (index: number) =>
    setLines((current) =>
      current.length === 1 ? [emptyLine()] : current.filter((_, i) => i !== index),
    );

  return (
    <form action={action} className="flex flex-col gap-5">
      {isEdit && <input type="hidden" name="quoteId" value={quoteId} />}
      {!isEdit && supersedesQuoteId && (
        <input type="hidden" name="supersedesQuoteId" value={supersedesQuoteId} />
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex flex-col gap-5">
          <Section
            title="Angebotsdaten"
            description="Angebotsdatum und Bindefrist. Die Angebotsnummer wird beim Versenden vergeben — oder wenn vorher schon eine Rechnung daraus entsteht."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField
                name="issueDate"
                label="Angebotsdatum"
                type="date"
                defaultValue={valueOf("issueDate")}
                error={errorOf("issueDate")}
                className="tabular-nums"
              />

              <TextField
                name="validUntil"
                label="Gültig bis"
                type="date"
                defaultValue={valueOf("validUntil")}
                error={errorOf("validUntil")}
                hint="Bis zu diesem Tag ist das Angebot bindend."
                className="tabular-nums"
              />
            </div>

            <TextField
              name="buyerReference"
              label="Leitweg-ID / Käuferreferenz"
              defaultValue={valueOf("buyerReference")}
              error={errorOf("buyerReference")}
              hint="Optional. Wird in die Rechnung übernommen."
              className="font-mono"
            />

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="intro">Einleitung</Label>
              <Textarea
                id="intro"
                name="intro"
                defaultValue={valueOf("intro")}
                rows={3}
                placeholder="Vielen Dank für Ihre Anfrage. Gerne bieten wir Ihnen an:"
                aria-invalid={errorOf("intro") ? true : undefined}
                aria-describedby={errorOf("intro") ? "intro-error" : undefined}
              />
              {errorOf("intro") && <FieldError id="intro-error" message={errorOf("intro")!} />}
            </div>
          </Section>

          <BuyerFields
            valueOf={valueOf}
            errorOf={errorOf}
            title="Angebotsempfänger"
            description="Wird in die Rechnung übernommen. Für eine spätere XRechnung braucht es Postleitzahl, Ort und E-Mail."
            emailHint="Optional am Angebot, bei einer XRechnung später Pflicht."
          />

          <LineItemsEditor
            lines={lines}
            smallBusiness={smallBusiness}
            errorOf={errorOf}
            onUpdate={updateLine}
            onAdd={addLine}
            onRemove={removeLine}
          />

          <Section
            title="Bemerkung"
            description="Freitext, z. B. Zahlungs- oder Lieferbedingungen. Wird in die Rechnung übernommen."
          >
            <Textarea
              id="notes"
              name="notes"
              defaultValue={valueOf("notes")}
              rows={3}
              aria-invalid={errorOf("notes") ? true : undefined}
              aria-describedby={errorOf("notes") ? "notes-error" : undefined}
            />
            {errorOf("notes") && <FieldError id="notes-error" message={errorOf("notes")!} />}
          </Section>
        </div>

        <div className="flex flex-col gap-5 lg:sticky lg:top-5">
          <TotalsPanel preview={preview} smallBusiness={smallBusiness} />

          {smallBusiness && (
            <p className="border-border bg-surface-1 text-muted-foreground flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs">
              <Info className="text-final mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                Kleinunternehmer-Modus aktiv: Alle Positionen werden ohne Umsatzsteuer
                angeboten.
              </span>
            </p>
          )}
        </div>
      </div>

      <div className="bg-background/85 border-border sticky bottom-0 -mx-5 flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t px-5 py-3 backdrop-blur">
        {state.status === "error" && (
          <p role="alert" className="text-destructive mr-auto flex items-center gap-1.5 text-sm">
            <CircleAlert className="size-4 shrink-0" aria-hidden />
            {state.message}
          </p>
        )}

        {isEdit && deletable && quoteId ? <DeleteQuoteButton quoteId={quoteId} /> : null}

        <Button type="submit" disabled={pending}>
          {pending ? "Wird gespeichert…" : isEdit ? "Angebot speichern" : "Angebot anlegen"}
        </Button>
      </div>
    </form>
  );
}
