"use client";

import { useActionState, useMemo, useState, type ReactNode } from "react";
import { CircleAlert, Plus, ShieldCheck, Trash2 } from "lucide-react";

import { confirmImport } from "@/lib/invoice/actions";
import { initialInvoiceFormState } from "@/lib/invoice/state";
import type { FormInvoiceInput, FormLineInput } from "@/lib/invoice/adapters/form";
import { previewTotals } from "@/lib/invoice/preview";
import { DEFAULT_UNIT_CODE } from "@/lib/invoice/draft/schema";
import type { FieldConfidenceMap } from "@/lib/import/extraction";
import {
  bulkAcknowledge,
  canConfirm,
  needsOwnAcknowledgement,
  pendingFields,
  resolvePending,
  type LineOrigins,
  type PendingField,
} from "@/lib/import/review";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { TotalsPanel } from "@/components/invoice/totals-panel";
import { ReviewAllCheckbox, ReviewField } from "@/components/import/review-field";

/**
 * Das rechte Panel des Split-Views (Spec 11).
 *
 * **Warum jedes Feld kontrolliert ist** — anders als im Rechnungsformular, wo
 * nur die Positionen React-State sind. Hier muss der „2. Leseversuch"-Knopf
 * einen Wert *in* ein Feld schreiben können, und ein unkontrolliertes Feld
 * ließe sich nur über eine Ref manipulieren. Der Preis (mehr Renders) ist bei
 * einem Dokument mit wenigen Positionen bedeutungslos.
 *
 * **Warum `MarkedInput` außerhalb dieser Funktion steht.** Eine Komponente, die
 * im Rumpf einer anderen definiert wird, ist bei jedem Render eine neue
 * Komponente — React mountet sie neu, und das Eingabefeld verliert nach jedem
 * Zeichen den Fokus. In einem Formular, das durchgehend kontrolliert ist, wäre
 * das nicht ein Schönheitsfehler, sondern Unbenutzbarkeit.
 *
 * **Was hier nicht passiert: Rechnen.** Die Summen kommen aus derselben Engine
 * wie der Server (`previewTotals` → `calculateTotals`), sind aber reine
 * Anzeige. Verbindlich gerechnet wird beim Bestätigen, server-seitig, aus den
 * validierten Werten (`rules/invoicing.md`).
 */

type Props = {
  jobId: string;
  initialValues: FormInvoiceInput;
  confidence: FieldConfidenceMap | null;
  smallBusiness: { active: boolean; note: string | null };
};

function emptyLine(): FormLineInput {
  return {
    description: "",
    quantity: "1",
    unitPrice: "",
    taxRate: "19",
    unitCode: DEFAULT_UNIT_CODE,
  };
}

function Section({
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

function FieldError({ message }: { message: string }) {
  return (
    <p role="alert" className="text-destructive flex items-start gap-1.5 text-xs">
      <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
      {message}
    </p>
  );
}

/**
 * Ein Eingabefeld — mit Markierung, falls es eine gibt, und ohne, falls nicht.
 *
 * Die Fallunterscheidung steht **hier** und nicht an jeder Aufrufstelle: Ein
 * vergessenes `pending` wäre sonst ein unsicherer Wert, der ohne Prüfung
 * durchginge, und genau das soll das Review verhindern.
 *
 * Nicht markierte Felder bekommen die Hülle nicht — sie sind normal editierbar
 * und verlangen keine Bestätigung (Spec 11). Sonst wäre jedes Feld eine
 * Aufgabe und das Gate verlöre seine Aussage.
 */
function MarkedInput({
  field,
  label,
  value,
  onChange,
  mark,
  acknowledged,
  onAcknowledge,
  error,
  multiline,
  numeric,
  markClassName,
  ...rest
}: {
  field: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  mark?: PendingField;
  acknowledged: boolean;
  /** Review PR38 N1: eigener Haken fuer Sicherheits-Markierungen. */
  onAcknowledge?: (checked: boolean) => void;
  error?: string;
  multiline?: boolean;
  numeric?: boolean;
  /** Nur wirksam, wenn das Feld markiert ist — die Hülle braucht mehr Platz. */
  markClassName?: string;
} & Omit<React.ComponentProps<typeof Input>, "name" | "value" | "onChange">) {
  const control = (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={field}>{label}</Label>
      {multiline ? (
        <Textarea
          id={field}
          name={field}
          rows={2}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
        />
      ) : (
        <Input
          id={field}
          name={field}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          // `tabular-nums` an jedem Feld, in dem ein Betrag steht
          // (rules/design-system.md) — nicht optional.
          className={numeric ? "tabular-nums" : undefined}
          inputMode={numeric ? "decimal" : undefined}
          {...rest}
        />
      )}
      {error && <FieldError message={error} />}
    </div>
  );

  if (!mark) return control;

  return (
    <ReviewField
      pending={mark}
      acknowledged={acknowledged}
      onUseAlternative={onChange}
      current={value}
      className={markClassName}
      onAcknowledge={onAcknowledge}
    >
      {control}
    </ReviewField>
  );
}

export function ReviewForm({ jobId, initialValues, confidence, smallBusiness }: Props) {
  const [state, action, isPending] = useActionState(confirmImport, initialInvoiceFormState);

  const [values, setValues] = useState<FormInvoiceInput>(initialValues);
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<string>>(new Set());

  /**
   * Woher jede Position kommt — parallel zu `values.lines` geführt.
   *
   * Die Markierungen der Extraktion sprechen über die Positionen des
   * *Dokuments* (`lines.1.unitPrice`), die Liste hier ist aber editierbar.
   * Ohne diese Spur wanderte eine Markierung beim Löschen auf einen fremden
   * Wert, und die Markierung einer gelöschten Position machte das Gate zur
   * Sackgasse (Review 01.09.2026, S1). Jede Änderung an `lines` fasst deshalb
   * beide Zustände an — das ist die Bedingung, an der die Abbildung hängt.
   */
  const [origins, setOrigins] = useState<LineOrigins>(() =>
    initialValues.lines.map((_, index) => index),
  );

  const extracted = useMemo(() => pendingFields(confidence), [confidence]);
  const pending = useMemo(() => resolvePending(extracted, origins), [extracted, origins]);

  // Nachschlagen über den **Formular**-Feldnamen, weil die Felder unten so
  // heißen. Die Übersetzung aus dem Extraktionspfad steckt in `resolvePending`.
  const pendingByField = useMemo(() => {
    const map = new Map<string, PendingField>();
    for (const field of pending) map.set(field.field, field);
    return map;
  }, [pending]);

  const ready = canConfirm(pending, acknowledged);

  const preview = useMemo(
    () => previewTotals(values.lines, smallBusiness),
    [values.lines, smallBusiness],
  );

  const set = (key: keyof FormInvoiceInput, value: string): void =>
    setValues((current) => ({ ...current, [key]: value }));

  const setLine = (index: number, patch: Partial<FormLineInput>): void =>
    setValues((current) => ({
      ...current,
      lines: current.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    }));

  /** Eine leere Position ans Ende — sie stammt aus keinem Dokument (`null`). */
  const addLine = (): void => {
    setValues((current) => ({ ...current, lines: [...current.lines, emptyLine()] }));
    setOrigins((current) => [...current, null]);
  };

  const removeLine = (index: number): void => {
    setValues((current) => ({
      ...current,
      lines: current.lines.filter((_, i) => i !== index),
    }));
    setOrigins((current) => current.filter((_, i) => i !== index));
  };

  /**
   * Ein Haken für alle Markierungen (guidelines 034) — statt einer Quittung je
   * Feld. Quittiert werden die **aktuell** markierten Pfade; das Gate selbst
   * (`canConfirm`) bleibt die Mengenprüfung aus Spec 11 und ist damit nicht
   * schwächer geworden, nur mit einem Klick erfüllbar.
   */
  // Review PR38 N1: Sicherheits-Markierungen (Anweisungs-/unsichtbarer Text,
  // IBAN) bleiben aussen vor und werden am Feld einzeln quittiert.
  const acknowledgeAll = (checked: boolean): void =>
    setAcknowledged((current) => bulkAcknowledge(pending, current, checked));
  const acknowledgeOne = (path: string, checked: boolean): void =>
    setAcknowledged((current) => {
      const next = new Set(current);
      if (checked) next.add(path);
      else next.delete(path);
      return next;
    });
  const routine = pending.filter((field) => !needsOwnAcknowledgement(field));
  const routineDone = routine.every((field) => acknowledged.has(field.path));

  const errorOf = (field: string): string | undefined => state.fieldErrors?.[field];

  /** Sammelt die Markierungs-Props für ein Feld an einer Stelle. */
  const markProps = (field: string) => {
    const mark = pendingByField.get(field);
    return {
      mark,
      acknowledged: mark ? acknowledged.has(mark.path) : false,
      onAcknowledge:
        mark && needsOwnAcknowledgement(mark) ? (checked: boolean) => acknowledgeOne(mark.path, checked) : undefined,
      error: errorOf(field),
    };
  };

  const head = (field: keyof FormInvoiceInput & string, label: string) => ({
    field,
    label,
    value: String(values[field] ?? ""),
    onChange: (next: string) => set(field, next),
    ...markProps(field),
  });

  return (
    <form action={action} className="flex min-h-0 flex-col gap-5 overflow-y-auto pr-1">
      <input type="hidden" name="jobId" value={jobId} />

      {/* --- Confirm-Gate: Status ------------------------------------------- */}
      {pending.length > 0 && (
        <div
          className={`rounded-xl border p-4 ${
            ready
              ? "border-final/40 bg-final/[0.06]"
              : "border-destructive/40 bg-destructive/[0.04]"
          }`}
        >
          <p className="flex items-center gap-2 text-sm font-medium">
            <ShieldCheck
              className={`size-4 ${ready ? "text-final" : "text-destructive"}`}
              aria-hidden
            />
            {ready
              ? "Markierte Werte als geprüft bestätigt."
              : `${pending.length} markierte ${pending.length === 1 ? "Wert" : "Werte"} zu prüfen`}
          </p>
          <p className="text-muted-foreground mt-1.5 text-sm">
            {ready
              ? "Sie können den Import jetzt als Entwurf übernehmen."
              : "Diese Werte konnten nicht eindeutig gelesen werden. Bitte gegen das Dokument links prüfen und unten einmal bestätigen — Werte mit Hinweis auf manipulierten Text oder an der IBAN einzeln am Feld."}
          </p>

          {!ready && (
            <ul className="text-muted-foreground mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
              {pending.map((field) => (
                <li key={field.path} className="before:mr-1.5 before:content-['•']">
                  {field.label}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {state.status === "error" && state.message && (
        <p role="alert" className="text-destructive flex items-start gap-2 text-sm">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {state.message}
        </p>
      )}

      {/* --- Kopfdaten ------------------------------------------------------ */}
      <Section
        title="Rechnungsdaten"
        description="Aus dem Dokument gelesen. Die Rechnungsnummer vergibt erst das Finalisieren."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <MarkedInput {...head("issueDate", "Rechnungsdatum")} type="date" />
          <MarkedInput {...head("serviceDate", "Leistungsdatum")} type="date" />
        </div>
        <MarkedInput {...head("buyerReference", "Leitweg-ID / Käuferreferenz")} placeholder="optional" />
        <MarkedInput {...head("notes", "Hinweis")} multiline />
      </Section>

      {/* --- Empfänger ------------------------------------------------------ */}
      <Section title="Empfänger" description="Wer die Rechnung bekommt.">
        <MarkedInput {...head("buyerName", "Name")} />
        <div className="grid gap-4 sm:grid-cols-2">
          <MarkedInput {...head("buyerAddressLine1", "Straße und Hausnummer")} />
          <MarkedInput {...head("buyerAddressLine2", "Adresszusatz")} placeholder="optional" />
          <MarkedInput {...head("buyerPostalCode", "PLZ")} />
          <MarkedInput {...head("buyerCity", "Ort")} />
          <MarkedInput {...head("buyerCountryCode", "Land")} maxLength={2} />
          <MarkedInput {...head("buyerVatId", "USt-IdNr.")} placeholder="optional" />
        </div>
        <MarkedInput {...head("buyerEmail", "E-Mail")} type="email" placeholder="optional" />
      </Section>

      {/* --- Positionen ----------------------------------------------------- */}
      <Section
        title="Positionen"
        description="Beträge entstehen aus Menge und Einzelpreis — nie aus einer Summe im Dokument."
        action={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={addLine}
          >
            <Plus className="size-4" aria-hidden />
            Position
          </Button>
        }
      >
        {errorOf("lines") && <FieldError message={errorOf("lines")!} />}

        {values.lines.map((line, index) => (
          <div key={index} className="border-border/60 flex flex-col gap-3 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground text-xs font-medium">
                Position {index + 1}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Position ${index + 1} entfernen`}
                onClick={() => removeLine(index)}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>

            <MarkedInput
              field={`lines[${index}].description`}
              label="Beschreibung"
              value={line.description}
              onChange={(next) => setLine(index, { description: next })}
              {...markProps(`lines[${index}].description`)}
            />

            {/* Markierte Felder nehmen die ganze Zeile ein (siehe
                `review-field.tsx`) — in einer Viertelspalte wäre die
                Begründung nicht lesbar, und markierte Positionsfelder sind
                der Normalfall, nicht die Ausnahme. */}
            <div className="grid gap-3 sm:grid-cols-4">
              <MarkedInput
                field={`lines[${index}].quantity`}
                label="Menge"
                value={line.quantity}
                onChange={(next) => setLine(index, { quantity: next })}
                numeric
                markClassName="sm:col-span-4"
                {...markProps(`lines[${index}].quantity`)}
              />
              <MarkedInput
                field={`lines[${index}].unitPrice`}
                label="Einzelpreis"
                value={line.unitPrice}
                onChange={(next) => setLine(index, { unitPrice: next })}
                numeric
                markClassName="sm:col-span-4"
                {...markProps(`lines[${index}].unitPrice`)}
              />
              <MarkedInput
                field={`lines[${index}].taxRate`}
                label="Steuersatz %"
                value={line.taxRate}
                onChange={(next) => setLine(index, { taxRate: next })}
                numeric
                disabled={smallBusiness.active}
                markClassName="sm:col-span-4"
                {...markProps(`lines[${index}].taxRate`)}
              />
              <MarkedInput
                field={`lines[${index}].unitCode`}
                label="Einheit"
                value={line.unitCode ?? DEFAULT_UNIT_CODE}
                onChange={(next) => setLine(index, { unitCode: next })}
                markClassName="sm:col-span-4"
                {...markProps(`lines[${index}].unitCode`)}
              />
            </div>
          </div>
        ))}

        {values.lines.length === 0 && (
          <p className="text-muted-foreground text-sm">
            Aus dem Dokument wurde keine Position gelesen. Bitte mindestens eine erfassen.
          </p>
        )}
      </Section>

      <TotalsPanel preview={preview} smallBusiness={smallBusiness.active} />

      {/* --- Confirm-Gate: Aktion -------------------------------------------- */}
      <div className="border-border bg-surface-1 ring-elevated flex flex-col gap-4 rounded-xl border p-4">
        {routine.length > 0 && (
          <ReviewAllCheckbox count={routine.length} checked={routineDone} onChange={acknowledgeAll} />
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-muted-foreground text-sm">
            {ready
              ? "Übernimmt die Daten als Entwurf. Die Beträge werden dabei serverseitig neu berechnet."
              : "Erst nach Prüfung der markierten Werte möglich."}
          </p>
          <Button type="submit" disabled={!ready || isPending}>
            {isPending ? "Wird übernommen …" : "Import bestätigen"}
          </Button>
        </div>
      </div>
    </form>
  );
}
