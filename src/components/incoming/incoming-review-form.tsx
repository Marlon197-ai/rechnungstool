"use client";

import { useMemo, useState, useTransition, type ReactNode } from "react";
import { CircleAlert, Plus, ShieldCheck, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ReviewAllCheckbox, ReviewField } from "@/components/import/review-field";
import { bulkAcknowledge, needsOwnAcknowledgement } from "@/lib/import/review";
import { saveIncomingReview, type IncomingReviewState } from "@/lib/incoming/actions";
import { DOCUMENT_TYPE_LABEL } from "@/lib/incoming/labels";
import {
  emptyReviewLine,
  emptyReviewTaxGroup,
  HEAD_FIELDS,
  incomingPendingFields,
  LINE_FIELDS,
  relocate,
  TAX_CATEGORY_LABEL,
  TAX_FIELDS,
  type HeadKey,
  type Origins,
  type ReviewValues,
} from "@/lib/incoming/review";
import { cn } from "@/lib/utils";

/**
 * Review eines geschaetzten Eingangsbelegs (Spec 19, Task 7).
 *
 * Dieselben Regeln wie das Review der Ausgangsseite (Spec 11), anderer
 * Inhalt: Markierte Felder tragen die Hülle aus `ReviewField` und muessen
 * quittiert werden, bevor gespeichert werden kann; nicht markierte sind
 * normal editierbar. **Auch Markierungen ohne Eingabefeld** (Waehrung,
 * Steuervermerke, eine verworfene Steuergruppe) stehen sichtbar und
 * quittierbar oben — eine Markierung, die nirgends erscheint, waere keine.
 *
 * Lehre aus Spec 10: Auf schwacher Hardware ist „fast alles unsicher" der
 * Normalfall. Die Liste der offenen Punkte bleibt deshalb kurz (nur Labels)
 * und schrumpft mit jedem quittierten Feld; die Begruendung steht am Feld.
 *
 * Markierungen haengen am Wert, nicht an der Zeilennummer: Positionen und
 * Steuergruppen fuehren ihren Ursprungsindex mit (`origins`), damit eine
 * Markierung beim Loeschen einer anderen Zeile nicht auf einen fremden Wert
 * wandert (Review Spec 11, Befund S1).
 */

type Props = {
  invoiceId: string;
  initialValues: ReviewValues;
  confidence: unknown;
};

export function IncomingReviewForm({ invoiceId, initialValues, confidence }: Props) {
  const [values, setValues] = useState<ReviewValues>(initialValues);
  const [lineOrigins, setLineOrigins] = useState<Origins>(() => initialValues.lines.map((_, i) => i));
  const [taxOrigins, setTaxOrigins] = useState<Origins>(() => initialValues.taxBreakdown.map((_, i) => i));
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<string>>(new Set());
  const [state, setState] = useState<IncomingReviewState>({ status: "idle", message: null });
  const [isPending, startTransition] = useTransition();

  // Die Markierungen sprechen ueber die Zeilen des Dokuments; abgebildet wird
  // auf die aktuelle Stelle. Eine Markierung an einer geloeschten Zeile
  // entfaellt — ihr Wert ist nicht mehr Teil des Belegs.
  const pending = useMemo(() => {
    const all = incomingPendingFields(confidence, initialValues);
    return all.flatMap((entry) => {
      const moved = relocate(entry.field, lineOrigins, taxOrigins, {
        lines: initialValues.lines.length,
        taxBreakdown: initialValues.taxBreakdown.length,
      });
      if (moved === undefined) return [];
      return [{ ...entry, field: moved ?? entry.field, hasField: moved !== null && entry.hasField }];
    });
  }, [confidence, initialValues, lineOrigins, taxOrigins]);

  const markByField = useMemo(
    () => new Map(pending.filter((entry) => entry.hasField).map((entry) => [entry.field, entry])),
    [pending],
  );
  const withoutField = pending.filter((entry) => !entry.hasField);
  const ready = pending.every((entry) => acknowledged.has(entry.path));
  const errors = state.errors ?? {};

  // Ein Haken fuer alle Markierungen (guidelines 034) statt einer Quittung je
  // Feld — ausser Sicherheits-Markierungen (Anweisungs-/unsichtbarer Text, jede
  // an der IBAN): die quittiert der Nutzer am Feld einzeln (Review PR38 N1).
  const acknowledgeAll = (checked: boolean) =>
    setAcknowledged((current) => bulkAcknowledge(pending, current, checked));
  const routine = pending.filter((entry) => !needsOwnAcknowledgement(entry));
  const routineDone = routine.every((entry) => acknowledged.has(entry.path));
  const ownAcknowledge = (entry: { path: string; reasons: readonly string[] }) =>
    needsOwnAcknowledgement(entry)
      ? (checked: boolean) =>
          setAcknowledged((current) => {
            const next = new Set(current);
            if (checked) next.add(entry.path);
            else next.delete(entry.path);
            return next;
          })
      : undefined;

  const setHead = (key: HeadKey, value: string) =>
    setValues((current) => ({ ...current, head: { ...current.head, [key]: value } }));

  const setLine = (index: number, key: (typeof LINE_FIELDS)[number]["key"], value: string) =>
    setValues((current) => ({
      ...current,
      lines: current.lines.map((line, i) => (i === index ? { ...line, [key]: value } : line)),
    }));

  const setGroup = (index: number, key: (typeof TAX_FIELDS)[number]["key"], value: string) =>
    setValues((current) => ({
      ...current,
      taxBreakdown: current.taxBreakdown.map((group, i) => (i === index ? { ...group, [key]: value } : group)),
    }));

  const submit = () =>
    startTransition(async () => {
      setState(await saveIncomingReview(invoiceId, values));
    });

  /** Eingabefeld mit Markierung, falls es eine gibt — die Fallunterscheidung steht nur hier. */
  const field = (path: string, label: string, value: string, onChange: (value: string) => void, numeric = false, type = "text") => {
    const mark = markByField.get(path);
    const control = (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={path}>{label}</Label>
        <Input
          id={path}
          type={type}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={errors[path] ? true : undefined}
          className={numeric ? "tabular-nums" : undefined}
          inputMode={numeric ? "decimal" : undefined}
        />
        {errors[path] && <FieldError message={errors[path]} />}
      </div>
    );
    if (!mark) return control;
    return (
      <ReviewField
        pending={mark}
        acknowledged={acknowledged.has(mark.path)}
        onUseAlternative={onChange}
        current={value}
        onAcknowledge={ownAcknowledge(mark)}
      >
        {control}
      </ReviewField>
    );
  };

  /** Eine Zelle im Raster. Markierte Felder nehmen die ganze Zeile — die Begruendung soll gelesen werden. */
  const cell = (path: string, node: ReactNode, wide = false) => (
    <div key={path} className={wide || markByField.has(path) ? "sm:col-span-2" : undefined}>
      {node}
    </div>
  );

  const head = (key: HeadKey) => {
    const spec = HEAD_FIELDS.find((entry) => entry.key === key)!;
    if (spec.kind === "documentType") {
      const mark = markByField.get(key);
      const control = (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={key}>{spec.label}</Label>
          <select
            id={key}
            value={values.head[key]}
            onChange={(event) => setHead(key, event.target.value)}
            className={SELECT_CLASS}
          >
            {Object.entries(DOCUMENT_TYPE_LABEL).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
          {errors[key] && <FieldError message={errors[key]} />}
        </div>
      );
      return mark ? (
        <ReviewField
          pending={mark}
          acknowledged={acknowledged.has(mark.path)}
          onUseAlternative={() => undefined}
          current={values.head[key]}
          onAcknowledge={ownAcknowledge(mark)}
        >
          {control}
        </ReviewField>
      ) : (
        control
      );
    }
    return field(
      key,
      spec.label,
      values.head[key],
      (value) => setHead(key, value),
      spec.kind === "amount",
      spec.kind === "date" ? "date" : "text",
    );
  };

  const group = (name: string) =>
    HEAD_FIELDS.filter((entry) => entry.group === name).map((entry) => cell(entry.key, head(entry.key)));

  return (
    <div className="flex min-h-0 flex-col gap-5 overflow-y-auto pr-1">
      {/* --- Stand der Pruefung ------------------------------------------- */}
      {pending.length > 0 && (
        <div
          className={cn(
            "rounded-xl border p-4 transition-colors duration-100",
            ready ? "border-final/40 bg-final/[0.06]" : "border-destructive/40 bg-destructive/[0.04]",
          )}
        >
          <p className="flex items-center gap-2 text-sm font-medium">
            <ShieldCheck className={cn("size-4", ready ? "text-final" : "text-destructive")} aria-hidden />
            {ready
              ? "Markierte Werte als geprüft bestätigt."
              : `${pending.length} markierte ${pending.length === 1 ? "Wert" : "Werte"} zu prüfen`}
          </p>
          <p className="text-muted-foreground mt-1.5 text-sm">
            {ready
              ? "Sie können speichern. Danach laufen Pflichtangaben-, Rechen- und Duplikatprüfung."
              : "Diese Werte hat das lokale Modell nicht eindeutig gelesen. Bitte gegen das Dokument links prüfen und unten einmal bestätigen — Werte mit Hinweis auf manipulierten Text oder an der IBAN einzeln am Feld."}
          </p>
          {!ready && (
            <ul className="text-muted-foreground mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
              {pending.map((entry) => (
                <li key={entry.path} className="before:mr-1.5 before:content-['•']">
                  {entry.label}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {withoutField.length > 0 && (
        <Section title="Hinweise ohne Eingabefeld" description="Diese Angaben wurden gelesen, haben aber kein eigenes Feld. Bitte am Dokument prüfen.">
          <div className="grid gap-3">
            {withoutField.map((entry) => (
              <ReviewField
                key={entry.path}
                pending={entry}
                acknowledged={acknowledged.has(entry.path)}
                onUseAlternative={() => undefined}
                current=""
                onAcknowledge={ownAcknowledge(entry)}
              >
                <p className="text-sm font-medium">{entry.label}</p>
              </ReviewField>
            ))}
          </div>
        </Section>
      )}

      <Section title="Beleg" description="Nummer und Daten, wie sie auf der Rechnung stehen.">
        <div className="grid gap-4 sm:grid-cols-2">{group("beleg")}</div>
      </Section>

      <Section title="Lieferant" description="Der Rechnungssteller — Absender der Rechnung, nicht Ihr Unternehmen.">
        <div className="grid gap-4 sm:grid-cols-2">{group("lieferant")}</div>
      </Section>

      <Section title="Empfänger" description="An wen die Rechnung gerichtet ist. Die Prüfung vergleicht das mit Ihren Stammdaten.">
        <div className="grid gap-4 sm:grid-cols-2">{group("empfaenger")}</div>
      </Section>

      <Section
        title="Positionen"
        description="Beträge netto, wie ausgewiesen. Ob Menge × Preis den Zeilenbetrag ergibt, prüft der Prüflauf."
        action={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setValues((current) => ({ ...current, lines: [...current.lines, emptyReviewLine()] }));
              setLineOrigins((current) => [...current, null]);
            }}
          >
            <Plus className="size-4" aria-hidden />
            Position
          </Button>
        }
      >
        {values.lines.map((line, index) => (
          <div key={`${lineOrigins[index] ?? "neu"}-${index}`} className="border-border/60 flex flex-col gap-3 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground text-xs font-medium">Position {index + 1}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Position ${index + 1} entfernen`}
                onClick={() => {
                  setValues((current) => ({ ...current, lines: current.lines.filter((_, i) => i !== index) }));
                  setLineOrigins((current) => current.filter((_, i) => i !== index));
                }}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {LINE_FIELDS.map((spec) =>
                cell(
                  `lines.${index}.${spec.key}`,
                  field(
                    `lines.${index}.${spec.key}`,
                    spec.label,
                    line[spec.key],
                    (value) => setLine(index, spec.key, value),
                    spec.key !== "description" && spec.key !== "unitCode",
                  ),
                  spec.key === "description",
                ),
              )}
            </div>
          </div>
        ))}
        {values.lines.length === 0 && (
          <p className="text-muted-foreground text-sm">Aus dem Dokument wurde keine Position gelesen.</p>
        )}
      </Section>

      <Section
        title="Steueraufschlüsselung"
        description="Je Steuersatz eine Gruppe, wie auf der Rechnung ausgewiesen."
        action={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setValues((current) => ({ ...current, taxBreakdown: [...current.taxBreakdown, emptyReviewTaxGroup()] }));
              setTaxOrigins((current) => [...current, null]);
            }}
          >
            <Plus className="size-4" aria-hidden />
            Steuergruppe
          </Button>
        }
      >
        {values.taxBreakdown.map((taxGroup, index) => (
          <div key={`${taxOrigins[index] ?? "neu"}-${index}`} className="border-border/60 flex flex-col gap-3 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground text-xs font-medium">Steuergruppe {index + 1}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Steuergruppe ${index + 1} entfernen`}
                onClick={() => {
                  setValues((current) => ({ ...current, taxBreakdown: current.taxBreakdown.filter((_, i) => i !== index) }));
                  setTaxOrigins((current) => current.filter((_, i) => i !== index));
                }}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`taxBreakdown.${index}.category`}>Steuerart</Label>
                <select
                  id={`taxBreakdown.${index}.category`}
                  value={taxGroup.category}
                  onChange={(event) => setGroup(index, "category", event.target.value)}
                  className={SELECT_CLASS}
                >
                  {Object.entries(TAX_CATEGORY_LABEL).map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              {TAX_FIELDS.filter((spec) => spec.key !== "category").map((spec) =>
                cell(
                  `taxBreakdown.${index}.${spec.key}`,
                  field(`taxBreakdown.${index}.${spec.key}`, spec.label, taxGroup[spec.key], (value) => setGroup(index, spec.key, value), true),
                ),
              )}
            </div>
          </div>
        ))}
      </Section>

      <Section title="Ausgewiesene Summen" description="Wie auf der Rechnung angegeben — nicht nachgerechnet. Die Rechenprobe ist Teil der Prüfung.">
        <div className="grid gap-4 sm:grid-cols-2">{group("summen")}</div>
      </Section>

      {state.message && (
        <p
          role={state.status === "error" ? "alert" : "status"}
          className={cn("flex items-start gap-2 text-sm", state.status === "error" ? "text-destructive" : "text-final")}
        >
          {state.status === "error" ? <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> : <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />}
          {state.message}
        </p>
      )}

      <div className="border-border bg-surface-1 ring-elevated flex flex-col gap-4 rounded-xl border p-4">
        {routine.length > 0 && (
          <ReviewAllCheckbox count={routine.length} checked={routineDone} onChange={acknowledgeAll} />
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-muted-foreground text-sm">
            {ready
              ? "Speichert die Korrektur (protokolliert) und führt die Prüfung aus."
              : "Erst nach Prüfung der markierten Werte möglich."}
          </p>
          <Button type="button" disabled={!ready || isPending} onClick={submit}>
            {isPending ? "Wird gespeichert …" : "Speichern und prüfen"}
          </Button>
        </div>
      </div>
    </div>
  );
}

const SELECT_CLASS =
  "border-input bg-surface-1 hover:border-border-hover h-9 rounded-lg border px-2.5 text-sm transition-colors duration-100 ease-[cubic-bezier(0.25,0.46,0.45,0.94)] focus-visible:ring-ring/50 focus-visible:ring-2 focus-visible:outline-none";

function Section({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  children: ReactNode;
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

