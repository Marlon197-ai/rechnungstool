"use client";

import { useActionState } from "react";

import { saveMailSettings } from "@/lib/mail/actions";
import { initialMailSettingsState } from "@/lib/mail/state";
import { DEFAULT_TEMPLATES, PLACEHOLDERS, type MailKind } from "@/lib/mail/template";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

/**
 * Mail-Vorlagen je Mandant (Spec 24, guidelines 036 P. 4). Leere Felder
 * heissen „Standardtext“ — der steht als Platzhaltertext im Feld.
 */

export type MailSettingsValues = {
  invoiceSubject: string;
  invoiceBody: string;
  quoteSubject: string;
  quoteBody: string;
  defaultWay: "eml" | "mailto";
};

const SECTIONS: Array<{ kind: MailKind; title: string; subject: keyof MailSettingsValues; body: keyof MailSettingsValues }> = [
  { kind: "invoice", title: "Rechnung", subject: "invoiceSubject", body: "invoiceBody" },
  { kind: "quote", title: "Angebot", subject: "quoteSubject", body: "quoteBody" },
];

export function MailSettingsForm({ initial }: { initial: MailSettingsValues }) {
  const [state, formAction, isPending] = useActionState(saveMailSettings, initialMailSettingsState);
  const values = (state.values ?? initial) as Record<string, string>;
  const errors = state.fieldErrors ?? {};
  // Neuaufbau nach jedem Speichern, damit die Felder den gespeicherten Stand zeigen.
  const formKey = `${state.status}-${values.defaultWay}-${values.invoiceSubject}-${values.quoteSubject}`;

  return (
    <form key={formKey} action={formAction} className="flex flex-col gap-6">
      {SECTIONS.map((section) => (
        <fieldset key={section.kind} className="flex flex-col gap-3">
          <legend className="text-sm font-medium">{section.title}</legend>
          <p className="text-muted-foreground text-xs">
            Platzhalter:{" "}
            {PLACEHOLDERS[section.kind].map((name) => (
              <code key={name} className="bg-surface-2 mr-1 rounded px-1 py-0.5 font-mono">
                {`{${name}}`}
              </code>
            ))}
          </p>

          <label className="flex flex-col gap-1.5 text-sm">
            Betreff
            <Input
              name={section.subject}
              defaultValue={values[section.subject] ?? ""}
              placeholder={DEFAULT_TEMPLATES[section.kind].subject}
              maxLength={200}
              aria-invalid={errors[section.subject] ? true : undefined}
            />
            {errors[section.subject] ? (
              <span className="text-destructive text-xs">{errors[section.subject]}</span>
            ) : null}
          </label>

          <label className="flex flex-col gap-1.5 text-sm">
            Text
            <Textarea
              name={section.body}
              defaultValue={values[section.body] ?? ""}
              placeholder={DEFAULT_TEMPLATES[section.kind].body}
              rows={7}
              maxLength={5000}
              aria-invalid={errors[section.body] ? true : undefined}
            />
            {errors[section.body] ? (
              <span className="text-destructive text-xs">{errors[section.body]}</span>
            ) : (
              <span className="text-muted-foreground text-xs">Leer lassen für den Standardtext.</span>
            )}
          </label>
        </fieldset>
      ))}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Vorgabe im Dialog</legend>
        {(
          [
            ["mailto", "E-Mail-Programm öffnen", "Geht mit jedem Mailprogramm und mit Webmail; der Beleg wird heruntergeladen."],
            ["eml", "Entwurfsdatei für Outlook (.eml)", "Enthält den Beleg schon als Anhang."],
          ] as const
        ).map(([value, label, hint]) => (
          <label
            key={value}
            className={cn(
              "focus-within:ring-ring/50 flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm transition-colors duration-100 focus-within:ring-3",
              values.defaultWay === value ? "border-primary/60 bg-primary/10" : "border-border hover:bg-surface-2",
            )}
          >
            <input
              type="radio"
              name="defaultWay"
              value={value}
              defaultChecked={values.defaultWay === value}
              className="accent-primary mt-0.5"
            />
            <span>
              <span className="font-medium">{label}</span>
              <span className="text-muted-foreground block text-xs">{hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={isPending}>
          {isPending ? "Speichert …" : "Vorlagen speichern"}
        </Button>
        {state.message ? (
          <span
            role={state.status === "error" ? "alert" : "status"}
            className={state.status === "error" ? "text-destructive text-sm" : "text-muted-foreground text-sm"}
          >
            {state.message}
          </span>
        ) : null}
      </div>
    </form>
  );
}
