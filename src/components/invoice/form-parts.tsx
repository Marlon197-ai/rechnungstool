"use client";

import type { ReactNode } from "react";
import { CircleAlert, Plus, TriangleAlert, Trash2 } from "lucide-react";

import {
  DEFAULT_QUANTITY,
  DEFAULT_TAX_RATE,
  type FormLineInput,
} from "@/lib/invoice/adapters/form";
import { DEFAULT_UNIT_CODE } from "@/lib/invoice/draft/schema";
import { formatEuro, parseGermanDecimal } from "@/lib/invoice/format";
import { isDecimalString, roundAmount, toDecimal } from "@/lib/invoice/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * Bausteine der Belegformulare — Rechnung (Spec 05) und Angebot (Spec 23 A).
 *
 * Aus `invoice-form.tsx` herausgeloest, unveraendert im Verhalten: Beide
 * Formulare sollen Empfaenger und Positionen identisch erfassen, sonst
 * koennte die Uebernahme Angebot -> Rechnung an einer Abweichung im Editor
 * haengen bleiben.
 */

/** Die Vorbelegung kommt aus dem Adapter — er entscheidet, was "unberuehrt" heisst. */
export function emptyLine(): FormLineInput {
  return {
    description: "",
    quantity: DEFAULT_QUANTITY,
    unitPrice: "",
    taxRate: DEFAULT_TAX_RATE,
    unitCode: DEFAULT_UNIT_CODE,
  };
}

export function Section({
  title,
  description,
  children,
  action,
}: {
  title: string;
  description: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-medium">{title}</h2>
          <p className="text-muted-foreground text-sm">{description}</p>
        </div>
        {action}
      </div>
      <div className="mt-5 flex flex-col gap-4">{children}</div>
    </section>
  );
}

export function FieldError({ id, message }: { id: string; message: string }) {
  return (
    <p
      id={id}
      role="alert"
      className="text-destructive flex items-start gap-1.5 text-xs"
    >
      <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
      {message}
    </p>
  );
}

/**
 * Die dritte Stufe neben `hint` (immer da, grau) und `error` (blockiert, rot):
 * Der Wert ist zulaessig, aber ungewoehnlich — deshalb eine Rueckfrage, die
 * niemanden aufhaelt. `role="status"` statt `alert`: Vorlesen ja, unterbrechen
 * nein, denn hier ist nichts falsch (`src/lib/invoice/hints.ts`).
 */
export function FieldWarning({ id, message }: { id: string; message: string }) {
  return (
    <p
      id={id}
      role="status"
      className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-500"
    >
      <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
      {message}
    </p>
  );
}

export function TextField({
  name,
  label,
  defaultValue,
  error,
  hint,
  warning,
  ...inputProps
}: {
  name: string;
  label: string;
  defaultValue?: string;
  error?: string;
  hint?: string;
  warning?: string | null;
} & Omit<React.ComponentProps<typeof Input>, "name" | "defaultValue">) {
  const hintId = hint ? `${name}-hint` : undefined;
  const errorId = error ? `${name}-error` : undefined;
  // Nur eine Meldung je Feld: Ein Fehler blockiert, die Rueckfrage nicht —
  // beide gleichzeitig zu zeigen hiesse, den Nutzer zwischen ihnen waehlen zu
  // lassen, obwohl nur eine ihn aufhaelt.
  const warningId = warning && !error ? `${name}-warning` : undefined;

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={name}>{label}</Label>
      <Input
        id={name}
        name={name}
        defaultValue={defaultValue}
        aria-invalid={error ? true : undefined}
        aria-describedby={[errorId, warningId, hintId].filter(Boolean).join(" ") || undefined}
        {...inputProps}
      />
      {hint && (
        <p id={hintId} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
      {warningId && <FieldWarning id={warningId} message={warning!} />}
      {error && <FieldError id={errorId!} message={error} />}
    </div>
  );
}

type FieldAccess = {
  valueOf: (name: string) => string;
  errorOf: (name: string) => string | undefined;
};

/** Empfaenger-Block (BG-7/BG-8). Feldnamen wie in `FormInvoiceInput`. */
export function BuyerFields({
  valueOf,
  errorOf,
  title,
  description,
  emailHint,
}: FieldAccess & { title: string; description: string; emailHint: string }) {
  return (
    <Section title={title} description={description}>
          <TextField
            name="buyerName"
            label="Name"
            defaultValue={valueOf("buyerName")}
            error={errorOf("buyerName")}
            autoComplete="organization"
          />

          <TextField
            name="buyerAddressLine1"
            label="Straße und Hausnummer"
            defaultValue={valueOf("buyerAddressLine1")}
            error={errorOf("buyerAddressLine1")}
          />

          <TextField
            name="buyerAddressLine2"
            label="Adresszusatz"
            defaultValue={valueOf("buyerAddressLine2")}
            error={errorOf("buyerAddressLine2")}
            hint="Optional."
          />

          <div className="grid gap-4 sm:grid-cols-[minmax(0,10rem)_1fr]">
            <TextField
              name="buyerPostalCode"
              label="Postleitzahl"
              defaultValue={valueOf("buyerPostalCode")}
              error={errorOf("buyerPostalCode")}
              inputMode="numeric"
              className="tabular-nums"
            />

            <TextField
              name="buyerCity"
              label="Ort"
              defaultValue={valueOf("buyerCity")}
              error={errorOf("buyerCity")}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-[minmax(0,10rem)_1fr]">
            <TextField
              name="buyerCountryCode"
              label="Land"
              defaultValue={valueOf("buyerCountryCode") || "DE"}
              error={errorOf("buyerCountryCode")}
              maxLength={2}
              hint="Ländercode."
              className="uppercase"
            />

            <TextField
              name="buyerVatId"
              label="USt-IdNr."
              defaultValue={valueOf("buyerVatId")}
              error={errorOf("buyerVatId")}
              hint="Optional."
              className="font-mono"
            />
          </div>

          <TextField
            name="buyerEmail"
            label="E-Mail"
            type="email"
            defaultValue={valueOf("buyerEmail")}
            error={errorOf("buyerEmail")}
            hint={emailHint}
          />
    </Section>
  );
}

/** Positions-Netto fuer die Zeilenanzeige. Dieselbe Regel wie in der Engine
 *  (BT-131 = Menge x Einzelpreis, auf 2 NK) — hier nur fuer die Vorschau. */
function lineNet(line: FormLineInput): string | null {
  const quantity = parseGermanDecimal(line.quantity);
  const unitPrice = parseGermanDecimal(line.unitPrice);
  if (!isDecimalString(quantity) || !isDecimalString(unitPrice)) return null;
  return roundAmount(toDecimal(quantity).times(toDecimal(unitPrice)));
}

/** Positionseditor (BG-25). Die Zeilen fuehrt das Formular als State (Live-Summen). */
export function LineItemsEditor({
  lines,
  smallBusiness,
  errorOf,
  onUpdate,
  onAdd,
  onRemove,
}: {
  lines: FormLineInput[];
  smallBusiness: boolean;
  errorOf: FieldAccess["errorOf"];
  onUpdate: (index: number, patch: Partial<FormLineInput>) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
}) {
  const updateLine = onUpdate;
  const addLine = onAdd;
  const removeLine = onRemove;

  return (
    <Section
      title="Positionen"
      description={
        smallBusiness
          ? "Alle Positionen ohne Umsatzsteuer — der Kleinunternehmer-Modus ist aktiv."
          : "Beschreibung, Menge, Netto-Einzelpreis und Steuersatz je Position."
      }
      action={
        <Button type="button" variant="outline" size="sm" onClick={addLine}>
          <Plus className="size-4" aria-hidden />
          Position
        </Button>
      }
    >
      {errorOf("lines") && (
        <FieldError id="lines-error" message={errorOf("lines")!} />
      )}

      <div className="flex flex-col gap-3">
        {lines.map((line, index) => {
          const net = lineNet(line);

          return (
            <div
              key={index}
              className="border-border bg-surface-2 rounded-lg border p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <span className="text-muted-foreground text-xs tabular-nums">
                  Position {index + 1}
                </span>

                <button
                  type="button"
                  onClick={() => removeLine(index)}
                  aria-label={`Position ${index + 1} entfernen`}
                  className="text-muted-foreground hover:text-destructive hover:bg-surface-3 focus-visible:ring-ring rounded-md p-1 transition-colors duration-100 focus-visible:ring-2 focus-visible:outline-none"
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </div>

              <div className="mt-3 flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`lines[${index}].description`}>
                    Beschreibung
                  </Label>
                  <Input
                    id={`lines[${index}].description`}
                    name={`lines[${index}].description`}
                    value={line.description}
                    onChange={(event) =>
                      updateLine(index, { description: event.target.value })
                    }
                    aria-invalid={
                      errorOf(`lines[${index}].description`) ? true : undefined
                    }
                  />
                  {errorOf(`lines[${index}].description`) && (
                    <FieldError
                      id={`lines[${index}].description-error`}
                      message={errorOf(`lines[${index}].description`)!}
                    />
                  )}
                </div>

                <div
                  className={
                    smallBusiness
                      ? "grid gap-3 sm:grid-cols-[minmax(0,7rem)_minmax(0,10rem)_1fr]"
                      : "grid gap-3 sm:grid-cols-[minmax(0,7rem)_minmax(0,10rem)_minmax(0,7rem)_1fr]"
                  }
                >
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`lines[${index}].quantity`}>Menge</Label>
                    <Input
                      id={`lines[${index}].quantity`}
                      name={`lines[${index}].quantity`}
                      value={line.quantity}
                      onChange={(event) =>
                        updateLine(index, { quantity: event.target.value })
                      }
                      inputMode="decimal"
                      className="tabular-nums"
                      aria-invalid={
                        errorOf(`lines[${index}].quantity`) ? true : undefined
                      }
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`lines[${index}].unitPrice`}>
                      Einzelpreis netto
                    </Label>
                    <Input
                      id={`lines[${index}].unitPrice`}
                      name={`lines[${index}].unitPrice`}
                      value={line.unitPrice}
                      onChange={(event) =>
                        updateLine(index, { unitPrice: event.target.value })
                      }
                      inputMode="decimal"
                      placeholder="0,00"
                      className="tabular-nums"
                      aria-invalid={
                        errorOf(`lines[${index}].unitPrice`) ? true : undefined
                      }
                    />
                  </div>

                  {!smallBusiness && (
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`lines[${index}].taxRate`}>USt. %</Label>
                      <Input
                        id={`lines[${index}].taxRate`}
                        name={`lines[${index}].taxRate`}
                        value={line.taxRate}
                        onChange={(event) =>
                          updateLine(index, { taxRate: event.target.value })
                        }
                        inputMode="decimal"
                        className="tabular-nums"
                        aria-invalid={
                          errorOf(`lines[${index}].taxRate`) ? true : undefined
                        }
                      />
                    </div>
                  )}

                  <div className="flex flex-col gap-1.5">
                    <span className="text-muted-foreground text-sm">
                      Positionssumme
                    </span>
                    <output className="flex h-9 items-center justify-end text-sm tabular-nums">
                      {net === null ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        formatEuro(net)
                      )}
                    </output>
                  </div>
                </div>

                {/* Mengeneinheit reist mit, ist aber kein Feld im MVP:
                    C62 (Stück) deckt den Regelfall ab. */}
                <input
                  type="hidden"
                  name={`lines[${index}].unitCode`}
                  value={line.unitCode ?? DEFAULT_UNIT_CODE}
                />

                {[
                  `lines[${index}].quantity`,
                  `lines[${index}].unitPrice`,
                  `lines[${index}].taxRate`,
                ]
                  .filter((key) => errorOf(key))
                  .map((key) => (
                    <FieldError
                      key={key}
                      id={`${key}-error`}
                      message={errorOf(key)!}
                    />
                  ))}
              </div>
            </div>
          );
        })}
      </div>
    </Section>
  );
}
