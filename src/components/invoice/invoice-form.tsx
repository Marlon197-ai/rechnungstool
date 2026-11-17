"use client";

import { useActionState, useMemo, useState, type ReactNode } from "react";
import { CircleAlert, FileCode2, FileText, Info, Plus, TriangleAlert, Trash2 } from "lucide-react";

import { createDraft, updateDraft } from "@/lib/invoice/actions";
import { initialInvoiceFormState, type InvoiceFormState } from "@/lib/invoice/state";
import {
  DEFAULT_QUANTITY,
  DEFAULT_TAX_RATE,
  formDataToInput,
  formToMandatoryFieldsDraft,
  type FormInvoiceInput,
  type FormLineInput,
} from "@/lib/invoice/adapters/form";
import { checkMandatoryFields } from "@/lib/invoice/mandatory-fields";
import { serviceDateHint } from "@/lib/invoice/hints";
import { placeholderNumber } from "@/lib/invoice/number";
import { getProfileReadiness } from "@/lib/profile/readiness";
import { previewTotals } from "@/lib/invoice/preview";
import {
  OUTPUT_MODE_HINT,
  OUTPUT_MODE_LABEL,
  type OutputModeKey,
} from "@/lib/invoice/artifacts";
import { DEFAULT_UNIT_CODE } from "@/lib/invoice/draft/schema";
import { formatEuro, parseGermanDecimal } from "@/lib/invoice/format";
import { isDecimalString, roundAmount, toDecimal } from "@/lib/invoice/money";
import type { Tables } from "@/lib/supabase/types";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { TotalsPanel } from "@/components/invoice/totals-panel";
import { DeleteDraftButton } from "@/components/invoice/delete-draft-button";
import { ReadinessBanner } from "@/components/invoice/readiness-banner";
import { MandatoryFieldsBanner } from "@/components/invoice/mandatory-fields-banner";

/**
 * Rechnungs-Formular — der erste Adapter auf `InvoiceDraft`.
 *
 * Die Positionen liegen als React-State, weil die Live-Summen bei jeder
 * Eingabe neu gerechnet werden; alle uebrigen Felder bleiben unkontrolliert
 * (`defaultValue`) und werden nur nach einem Validierungsfehler aus
 * `state.values` neu belegt — React setzt ein Formular nach einer Form Action
 * sonst auf den gespeicherten Stand zurueck und verwirft die Eingaben.
 */

type Props = {
  profile: Tables<"profiles">;
  /** Vorbelegung: leer bei `/rechnungen/neu`, geladen bei `/rechnungen/[id]`. */
  initialValues: FormInvoiceInput;
  /** Gesetzt heisst "vorhandenen Entwurf bearbeiten". */
  invoiceId?: string;
};

/** Die Vorbelegung kommt aus dem Adapter — er entscheidet, was "unberuehrt" heisst. */
function emptyLine(): FormLineInput {
  return {
    description: "",
    quantity: DEFAULT_QUANTITY,
    unitPrice: "",
    taxRate: DEFAULT_TAX_RATE,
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

/**
 * Der Ausgabepfad dieser Rechnung (Spec 13, guidelines 019).
 *
 * **Pro Rechnung, nicht im Profil** — und deshalb hier: Der Kleinunternehmer
 * mit einem B2B-Kunden braucht fuer genau diesen Kunden eine E-Rechnung, auch
 * wenn seine uebrigen Belege PDFs sind. Ein Profil-Schalter waere fuer ihn
 * dauerhaft falsch eingestellt.
 *
 * Zwei Radios statt eines Schalters: Beide Optionen tragen einen Namen und
 * einen Satz Folge. Ein Schalter „ohne XML" haette die Ausnahme zur
 * Standardeinstellung mit Ausschaltknopf gemacht und die Wahl als
 * Formatdetail dargestellt — sie ist aber eine Entscheidung ueber den Beleg.
 */
function OutputModeChoice({
  value,
  onChange,
}: {
  value: OutputModeKey;
  onChange: (next: OutputModeKey) => void;
}) {
  const options: Array<{ key: OutputModeKey; icon: typeof FileCode2 }> = [
    { key: "erechnung", icon: FileCode2 },
    { key: "pdf_only", icon: FileText },
  ];

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="sr-only">Ausgabepfad</legend>

      {options.map(({ key, icon: Icon }) => {
        const selected = value === key;

        return (
          <label
            key={key}
            htmlFor={`outputMode-${key}`}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors duration-100",
              selected
                ? "border-primary/50 bg-primary/5"
                : "border-border bg-surface-2 hover:bg-surface-3",
            )}
          >
            <input
              type="radio"
              id={`outputMode-${key}`}
              name="outputMode"
              value={key}
              checked={selected}
              onChange={() => onChange(key)}
              className="accent-primary mt-0.5 size-4 shrink-0"
            />
            <span className="flex flex-col gap-0.5">
              <span className="flex items-center gap-1.5 text-sm font-medium">
                <Icon className="text-muted-foreground size-3.5" aria-hidden />
                {OUTPUT_MODE_LABEL[key]}
              </span>
              <span className="text-muted-foreground text-xs">{OUTPUT_MODE_HINT[key]}</span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

function FieldError({ id, message }: { id: string; message: string }) {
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
function FieldWarning({ id, message }: { id: string; message: string }) {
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

function TextField({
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

export function InvoiceForm({ profile, initialValues, invoiceId }: Props) {
  const isEdit = invoiceId !== undefined;

  const [state, action, pending] = useActionState<InvoiceFormState, FormData>(
    isEdit ? updateDraft : createDraft,
    initialInvoiceFormState,
  );

  const smallBusiness = profile.is_small_business;

  const [lines, setLines] = useState<FormLineInput[]>(() =>
    initialValues.lines.length > 0 ? initialValues.lines : [emptyLine()],
  );

  // Kontrolliert, weil die Wahl den Text daneben und den Hinweis im
  // Summen-Streifen sofort mitzieht. Der Default ist die E-Rechnung — sie ist
  // der Regelfall (guidelines 011/019).
  const [outputMode, setOutputMode] = useState<OutputModeKey>(() =>
    initialValues.outputMode === "pdf_only" ? "pdf_only" : "erechnung",
  );

  /**
   * Der Formularstand fuer die beiden Banner.
   *
   * Die Kaeufer-Felder sind unkontrolliert (siehe Kopfkommentar) — statt sie
   * allein fuer eine Anzeige zu kontrollieren, liest der Schnappschuss sie bei
   * jeder Eingabe aus dem Formular. Gelesen wird mit `formDataToInput`, also
   * **derselben** Funktion, die auch die Server Action benutzt: Der Banner
   * beurteilt damit exakt die Werte, die beim Speichern ankaemen, und nicht
   * eine zweite Auslegung derselben Felder.
   */
  const [snapshot, setSnapshot] = useState<FormInvoiceInput>(initialValues);

  // Nach einem Fehler kommen die Rohwerte vom Server zurueck — auch die
  // Positionen, damit im Editor genau das steht, worauf sich die Meldung
  // bezieht. Muster "State beim Render angleichen".
  const [seenState, setSeenState] = useState(state);
  const [statusDismissed, setStatusDismissed] = useState(false);
  if (seenState !== state) {
    setSeenState(state);
    setStatusDismissed(false);
    if (state.values && state.values.lines.length > 0) {
      setLines(state.values.lines);
    }
    // Wie die Positionen: Nach einem Validierungsfehler soll im Formular
    // stehen, was der Nutzer abgeschickt hat — nicht der gespeicherte Stand.
    if (state.values) {
      setOutputMode(state.values.outputMode === "pdf_only" ? "pdf_only" : "erechnung");
      setSnapshot(state.values);
    }
  }

  const preview = useMemo(
    () =>
      previewTotals(lines, {
        active: smallBusiness,
        note: profile.small_business_note,
      }),
    [lines, smallBusiness, profile.small_business_note],
  );

  // Der Ausgabepfad entscheidet, welche Verkaeuferangaben Pflicht sind: Die
  // CIUS-Kontaktfelder (BR-DE-5/6/7) verlangt nur die E-Rechnung (Spec 13).
  // Deshalb steht der Banner hier im Formular und nicht auf der Seite darueber
  // — er muss die Wahl daneben sofort mitziehen.
  const readiness = useMemo(
    () => getProfileReadiness(profile, outputMode),
    [profile, outputMode],
  );

  // Nur im PDF-Pfad: Dort ersetzt der Pflichtangaben-Check das KoSIT-Gate
  // (guidelines 019). Im E-Rechnungs-Pfad meldet KoSIT dieselben Luecken
  // ausfuehrlicher, ein zweiter Banner waere Doppelung.
  const mandatoryProblems = useMemo(
    () =>
      outputMode === "pdf_only"
        ? checkMandatoryFields(
            formToMandatoryFieldsDraft(snapshot, profile),
            preview.totals,
            // Der Entwurf hat noch keine Nummer, und das ist kein Mangel: Sie
            // entsteht erst unter der Zaehlersperre (guidelines 007). Der
            // Banner rechnet deshalb mit derselben Platzhalter-Nummer wie der
            // Preflight, statt eine Luecke zu melden, die keine ist.
            placeholderNumber(profile, snapshot.issueDate || initialValues.issueDate),
          )
        : [],
    [outputMode, snapshot, profile, preview.totals, initialValues.issueDate],
  );

  // Rueckfrage am Leistungsdatum (siehe `hints.ts`): zulaessig, aber selten
  // gewollt. Sie liest denselben Schnappschuss wie die Banner — der Hinweis
  // erscheint und verschwindet also mit der Eingabe, ohne eigenen State.
  const serviceDateAhead = useMemo(
    () => serviceDateHint(snapshot.issueDate, snapshot.serviceDate),
    [snapshot.issueDate, snapshot.serviceDate],
  );

  const errorOf = (name: string) => state.fieldErrors?.[name];
  const valueOf = (name: keyof FormInvoiceInput & string) => {
    const restored = state.values?.[name];
    if (typeof restored === "string") return restored;
    const initial = initialValues[name];
    return typeof initial === "string" ? initial : "";
  };

  function updateLine(index: number, patch: Partial<FormLineInput>) {
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
    setStatusDismissed(true);
  }

  function addLine() {
    setLines((current) => [...current, emptyLine()]);
    setStatusDismissed(true);
  }

  function removeLine(index: number) {
    // Mindestens eine Zeile bleibt stehen — ein Formular ganz ohne Position
    // waere ein Zustand, aus dem man nur ueber "Hinzufuegen" wieder herauskommt.
    setLines((current) =>
      current.length === 1 ? [emptyLine()] : current.filter((_, i) => i !== index),
    );
    setStatusDismissed(true);
  }

  /** Positions-Netto fuer die Zeilenanzeige. Dieselbe Regel wie in der Engine
   *  (BT-131 = Menge x Einzelpreis, auf 2 NK) — hier nur fuer die Vorschau. */
  function lineNet(line: FormLineInput): string | null {
    const quantity = parseGermanDecimal(line.quantity);
    const unitPrice = parseGermanDecimal(line.unitPrice);
    if (!isDecimalString(quantity) || !isDecimalString(unitPrice)) return null;
    return roundAmount(toDecimal(quantity).times(toDecimal(unitPrice)));
  }

  return (
    <form
      action={action}
      onChange={(event) => {
        setStatusDismissed(true);
        setSnapshot(formDataToInput(new FormData(event.currentTarget)));
      }}
      className="flex flex-col gap-5"
    >
      {isEdit && <input type="hidden" name="invoiceId" value={invoiceId} />}

      {/* Beide Banner stehen im Formular und nicht auf der Seite darueber:
          Ihre Aussage haengt an Feldern, die der Nutzer gerade tippt — die
          Ausgabepfad-Wahl beim einen, Empfaenger und Positionen beim anderen.
          Server-gerendert waeren sie nach dem ersten Klick veraltet. */}
      <ReadinessBanner readiness={readiness} />
      <MandatoryFieldsBanner problems={mandatoryProblems} />

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex flex-col gap-5">
          <Section
            title="Rechnungsdaten"
            description="Rechnungsdatum und Leistungsdatum. Die Rechnungsnummer wird erst beim Finalisieren vergeben."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField
                name="issueDate"
                label="Rechnungsdatum"
                type="date"
                defaultValue={valueOf("issueDate")}
                error={errorOf("issueDate")}
                className="tabular-nums"
              />

              <TextField
                name="serviceDate"
                label="Leistungsdatum"
                type="date"
                defaultValue={valueOf("serviceDate")}
                error={errorOf("serviceDate")}
                warning={serviceDateAhead}
                hint="Zeitpunkt der Lieferung oder Leistung."
                className="tabular-nums"
              />
            </div>

            <TextField
              name="buyerReference"
              label="Leitweg-ID / Käuferreferenz"
              defaultValue={valueOf("buyerReference")}
              error={errorOf("buyerReference")}
              hint="Bei XRechnung Pflicht: an Behörden die Leitweg-ID, an Firmen z. B. Bestell- oder Kundennummer. Bei ZUGFeRD freiwillig."
              className="font-mono"
            />
          </Section>

          <Section
            title="Rechnungsempfänger"
            description="Wird pro Rechnung eingegeben. Postleitzahl und Ort sind für die XRechnung Pflicht."
          >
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
              hint="Bei XRechnung Pflicht (elektronische Adresse des Empfängers). Bei ZUGFeRD freiwillig."
            />
          </Section>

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

          <Section
            title="Ausgabepfad"
            description="Was beim Finalisieren entsteht. Nur im Entwurf änderbar — danach gehört die Wahl zum Beleg."
          >
            <OutputModeChoice value={outputMode} onChange={setOutputMode} />
            {errorOf("outputMode") && (
              <FieldError id="outputMode-error" message={errorOf("outputMode")!} />
            )}
          </Section>

          <Section
            title="Bemerkung"
            description="Freitext, der auf der Rechnung erscheint."
          >
            <Textarea
              id="notes"
              name="notes"
              defaultValue={valueOf("notes")}
              rows={3}
              aria-invalid={errorOf("notes") ? true : undefined}
              aria-describedby={errorOf("notes") ? "notes-error" : undefined}
            />
            {errorOf("notes") && (
              <FieldError id="notes-error" message={errorOf("notes")!} />
            )}
          </Section>
        </div>

        <div className="flex flex-col gap-5 lg:sticky lg:top-5">
          <TotalsPanel preview={preview} smallBusiness={smallBusiness} />

          {smallBusiness && (
            <p className="border-border bg-surface-1 text-muted-foreground flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs">
              <Info className="text-final mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                Kleinunternehmer-Modus aktiv: Alle Positionen werden mit 0 %
                ausgewiesen und die Rechnung trägt den Hinweis nach § 19 UStG.
              </span>
            </p>
          )}

          {/* Die Wahl steht weiter unten im Formular; der Summen-Streifen ist
              beim Arbeiten im Blick. Ein Beleg ohne XML soll nicht erst beim
              Finalisieren auffallen. */}
          {outputMode === "pdf_only" && (
            <p className="border-border bg-surface-1 text-muted-foreground flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs">
              <FileText className="text-final mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                Sonstige Rechnung: Es entsteht nur das PDF, keine E-Rechnung. Der
                Beleg wird trotzdem geprüft, nummeriert und archiviert wie jeder
                andere.
              </span>
            </p>
          )}
        </div>
      </div>

      <div className="bg-background/85 border-border sticky bottom-0 -mx-5 flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t px-5 py-3 backdrop-blur">
        {!statusDismissed && state.status === "success" && (
          <p role="status" className="text-muted-foreground mr-auto text-sm">
            {state.message}
          </p>
        )}

        {state.status === "error" && (
          <p
            role="alert"
            className="text-destructive mr-auto flex items-center gap-1.5 text-sm"
          >
            <CircleAlert className="size-4 shrink-0" aria-hidden />
            {state.message}
          </p>
        )}

        {isEdit && invoiceId ? <DeleteDraftButton invoiceId={invoiceId} /> : null}

        <Button type="submit" disabled={pending}>
          {pending
            ? "Wird gespeichert…"
            : isEdit
              ? "Entwurf speichern"
              : "Entwurf anlegen"}
        </Button>
      </div>
    </form>
  );
}
