"use client";

import {
  useActionState,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CircleAlert, Info } from "lucide-react";
import { updateProfile } from "@/lib/profile/actions";
import {
  initialProfileFormState,
  type ProfileFormState,
} from "@/lib/profile/state";
import {
  DEFAULT_SMALL_BUSINESS_NOTE,
  type ProfileFieldName,
} from "@/lib/profile/schema";
import type { Tables } from "@/lib/supabase/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

type FieldErrors = ProfileFormState["fieldErrors"];

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="text-muted-foreground text-sm">{description}</p>
      </div>
      <div className="mt-5 flex flex-col gap-4">{children}</div>
    </section>
  );
}

function TextField({
  name,
  label,
  defaultValue,
  error,
  hint,
  ...inputProps
}: {
  name: ProfileFieldName;
  label: string;
  defaultValue?: string;
  error?: string;
  hint?: string;
} & Omit<React.ComponentProps<typeof Input>, "name" | "defaultValue">) {
  const hintId = hint ? `${name}-hint` : undefined;
  const errorId = error ? `${name}-error` : undefined;

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={name}>{label}</Label>
      <Input
        id={name}
        name={name}
        defaultValue={defaultValue}
        aria-invalid={error ? true : undefined}
        aria-describedby={
          [errorId, hintId].filter(Boolean).join(" ") || undefined
        }
        {...inputProps}
      />
      {hint && (
        <p id={hintId} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
      {error && (
        <p
          id={errorId}
          role="alert"
          className="text-destructive flex items-start gap-1.5 text-xs"
        >
          <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          {error}
        </p>
      )}
    </div>
  );
}

export function ProfileForm({ profile }: { profile: Tables<"profiles"> }) {
  const [state, action, pending] = useActionState<ProfileFormState, FormData>(
    updateProfile,
    initialProfileFormState,
  );

  const [prefix, setPrefix] = useState(
    state.values?.invoice_prefix ?? profile.invoice_prefix,
  );
  const [smallBusiness, setSmallBusiness] = useState(profile.is_small_business);

  // Nach dem Speichern laedt die Seite die Profilzeile neu (refresh() in der
  // Action). Ohne diesen Abgleich bliebe der Schalter auf dem Stand des
  // Seitenaufrufs stehen: React setzt das Formular nach der Action zurueck, das
  // versteckte Kaestchen des Switch faellt auf seinen Serverwert von vorher, und
  // der Nutzer sieht den alten Zustand neben einer korrekt gespeicherten Zeile.
  // Muster "State beim Render angleichen" wie unten bei seenState.
  const [serverSmallBusiness, setServerSmallBusiness] = useState(
    profile.is_small_business,
  );
  if (serverSmallBusiness !== profile.is_small_business) {
    setServerSmallBusiness(profile.is_small_business);
    setSmallBusiness(profile.is_small_business);
  }

  const [note, setNote] = useState(
    state.values?.small_business_note ?? profile.small_business_note ?? "",
  );

  // Eine Erfolgsmeldung neben bereits wieder geaenderten Feldern waere gelogen.
  // Muster "State beim Render angleichen": beim naechsten Action-Ergebnis
  // erscheint die Meldung wieder.
  const [seenState, setSeenState] = useState(state);
  const [statusDismissed, setStatusDismissed] = useState(false);
  if (seenState !== state) {
    setSeenState(state);
    setStatusDismissed(false);
  }

  /**
   * Der Kleinunternehmer-Schalter traegt bewusst kein `name`: Der Wert kommt
   * beim Absenden aus dem State, nicht aus dem DOM. Grund ist das versteckte
   * Kaestchen, das der Radix-Switch mitrendert — siehe `resetEcho` unten.
   */
  const submit = (formData: FormData) => {
    formData.set("is_small_business", smallBusiness ? "on" : "off");
    return action(formData);
  };

  /**
   * React setzt das Formular nach jeder Action zurueck. Das versteckte
   * Kaestchen des Switch faellt dabei auf den Stand des Seitenaufrufs zurueck
   * und meldet das als Aenderung — gemessen am 02.08.2026: `reset` auf dem
   * Formular, ~20 ms spaeter ein untrusted Klick auf dem Kaestchen. Ungefiltert
   * kippt er den Schalter auf den alten Wert und verwirft die Erfolgsmeldung,
   * waehrend gespeichert der neue Wert ist.
   *
   * Verworfen wird deshalb genau die erste Meldung nach einem Reset. Jede echte
   * Eingabe raeumt das Fenster vorher weg, damit nichts haengen bleibt, wenn der
   * Reset gar kein Echo ausloest (Schalter seit dem Laden unveraendert).
   */
  const formRef = useRef<HTMLFormElement>(null);
  const resetEcho = useRef(false);

  // Nativ statt ueber `onReset`: Das reset-Ereignis blubbert nicht, und React
  // haengt seine Listener an die Wurzel — die JSX-Variante feuert nie.
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const merken = () => {
      resetEcho.current = true;
    };
    form.addEventListener("reset", merken);
    return () => form.removeEventListener("reset", merken);
  }, []);

  const echoVerwerfen = () => {
    if (!resetEcho.current) return false;
    resetEcho.current = false;
    return true;
  };

  const errors: FieldErrors = state.fieldErrors;
  const errorOf = (name: ProfileFieldName) => errors?.[name];

  /**
   * Vorbelegung eines Feldes. Nach einer Form Action setzt React das Formular
   * automatisch zurueck — ohne die vom Server zurueckgegebenen Rohwerte fielen
   * die Felder nach einem Validierungsfehler auf den gespeicherten Stand
   * zurueck und die Eingaben waeren verloren.
   */
  const valueOf = (name: ProfileFieldName, saved: string | null) =>
    state.values?.[name] ?? saved ?? "";

  // Ein neuer Praefix startet eine eigene Zaehlsequenz — Zaehlerschluessel ist
  // (organization_id, prefix, year). Die Lueckenlosigkeit bleibt je Praefix und
  // Jahr gewahrt, die Nummerierung beginnt aber sichtbar neu.
  const prefixChanged =
    prefix.trim().toUpperCase() !== profile.invoice_prefix.toUpperCase();

  return (
    <form
      ref={formRef}
      action={submit}
      onChange={() => setStatusDismissed(true)}
      className="flex flex-col gap-5"
    >
      <Section
        title="Firmierung"
        description="Der Name, unter dem du Rechnungen ausstellst — er erscheint als Verkäufer auf jedem Beleg."
      >
        <TextField
          name="legal_name"
          label="Firmierung"
          defaultValue={valueOf("legal_name", profile.legal_name)}
          error={errorOf("legal_name")}
          autoComplete="organization"
        />
      </Section>

      <Section
        title="Anschrift"
        description="Vollständige Geschäftsanschrift. Postleitzahl und Ort sind für die XRechnung Pflicht."
      >
        <TextField
          name="address_line1"
          label="Straße und Hausnummer"
          defaultValue={valueOf("address_line1", profile.address_line1)}
          error={errorOf("address_line1")}
          autoComplete="street-address"
        />

        <TextField
          name="address_line2"
          label="Adresszusatz"
          defaultValue={valueOf("address_line2", profile.address_line2)}
          error={errorOf("address_line2")}
          hint="Optional, z. B. Gebäude oder Stockwerk."
        />

        <div className="grid gap-4 sm:grid-cols-[minmax(0,10rem)_1fr]">
          <TextField
            name="postal_code"
            label="Postleitzahl"
            defaultValue={valueOf("postal_code", profile.postal_code)}
            error={errorOf("postal_code")}
            autoComplete="postal-code"
            inputMode="numeric"
            className="tabular-nums"
          />

          <TextField
            name="city"
            label="Ort"
            defaultValue={valueOf("city", profile.city)}
            error={errorOf("city")}
            autoComplete="address-level2"
          />
        </div>

        <div className="sm:max-w-[10rem]">
          <TextField
            name="country_code"
            label="Land"
            defaultValue={valueOf("country_code", profile.country_code)}
            error={errorOf("country_code")}
            maxLength={2}
            autoComplete="country"
            hint="Ländercode, z. B. DE."
            className="uppercase"
          />
        </div>
      </Section>

      <Section
        title="Steuer"
        description="Eine der beiden Angaben genügt — ohne mindestens eine lässt sich keine E-Rechnung ausstellen."
      >
        <TextField
          name="vat_id"
          label="USt-IdNr."
          defaultValue={valueOf("vat_id", profile.vat_id)}
          error={errorOf("vat_id")}
          hint="Deutsche Nummern haben das Format DE123456789."
          className="font-mono"
        />

        <TextField
          name="tax_number"
          label="Steuernummer"
          defaultValue={valueOf("tax_number", profile.tax_number)}
          error={errorOf("tax_number")}
          hint="Die vom Finanzamt vergebene Nummer, z. B. 201/113/40209."
          className="font-mono"
        />
      </Section>

      <Section
        title="Verkäufer-Kontakt"
        description="Ansprechpartner für Rückfragen zur Rechnung. Die XRechnung verlangt Name, Telefon und E-Mail."
      >
        <TextField
          name="seller_contact_name"
          label="Ansprechpartner"
          defaultValue={valueOf("seller_contact_name", profile.seller_contact_name)}
          error={errorOf("seller_contact_name")}
          autoComplete="name"
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            name="seller_contact_phone"
            label="Telefon"
            defaultValue={valueOf("seller_contact_phone", profile.seller_contact_phone)}
            error={errorOf("seller_contact_phone")}
            type="tel"
            autoComplete="tel"
          />

          <TextField
            name="seller_contact_email"
            label="E-Mail"
            defaultValue={valueOf("seller_contact_email", profile.seller_contact_email)}
            error={errorOf("seller_contact_email")}
            type="email"
            autoComplete="email"
          />
        </div>
      </Section>

      <Section
        title="Rechnungseinstellungen"
        description="Nummernkreis und Besteuerungsform. Beides wirkt sich auf jede künftige Rechnung aus."
      >
        <div className="sm:max-w-[12rem]">
          <TextField
            name="invoice_prefix"
            label="Rechnungspräfix"
            value={prefix}
            onChange={(event) => setPrefix(event.target.value)}
            error={errorOf("invoice_prefix")}
            maxLength={10}
            hint={`Ergibt Nummern wie ${(prefix.trim() || "RE").toUpperCase()}-${new Date().getFullYear()}-0001.`}
            className="font-mono uppercase"
          />
        </div>

        {prefixChanged && (
          <p className="border-final/30 bg-final/10 text-foreground flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm">
            <Info className="text-final mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              Ein neues Präfix startet eine eigene Zählsequenz: Die nächste
              Rechnung unter{" "}
              <span className="font-mono">
                {(prefix.trim() || "RE").toUpperCase()}
              </span>{" "}
              beginnt wieder bei 0001. Bereits vergebene Nummern bleiben
              unberührt, und die Lückenlosigkeit gilt weiterhin je Präfix und
              Jahr.
            </span>
          </p>
        )}

        <div className="border-border flex flex-col gap-4 border-t pt-4">
          <div className="flex items-start justify-between gap-6">
            <div className="flex flex-col gap-1">
              <Label htmlFor="is_small_business">Kleinunternehmer nach § 19 UStG</Label>
              <p className="text-muted-foreground text-sm">
                Rechnungen weisen dann keine Umsatzsteuer aus und tragen den
                Hinweistext.
              </p>
            </div>

            <Switch
              id="is_small_business"
              checked={smallBusiness}
              onPointerDown={() => {
                resetEcho.current = false;
              }}
              onKeyDown={() => {
                resetEcho.current = false;
              }}
              onCheckedChange={(checked) => {
                if (echoVerwerfen()) return;
                setSmallBusiness(checked);
                // Der Hinweis ist Pflicht, sobald der Modus an ist — also
                // gleich mit dem Standardtext vorbelegen statt leer lassen.
                if (checked && note.trim() === "") {
                  setNote(DEFAULT_SMALL_BUSINESS_NOTE);
                }
                setStatusDismissed(true);
              }}
            />
          </div>

          {smallBusiness && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="small_business_note">
                Hinweistext auf der Rechnung
              </Label>
              <Textarea
                id="small_business_note"
                name="small_business_note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={2}
                aria-invalid={errorOf("small_business_note") ? true : undefined}
                aria-describedby={
                  errorOf("small_business_note")
                    ? "small_business_note-error"
                    : undefined
                }
              />
              {errorOf("small_business_note") ? (
                <p
                  id="small_business_note-error"
                  role="alert"
                  className="text-destructive flex items-start gap-1.5 text-xs"
                >
                  <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
                  {errorOf("small_business_note")}
                </p>
              ) : (
                <p className="text-muted-foreground text-xs">
                  Pflichtangabe, solange der Modus aktiv ist. Formulierung frei
                  wählbar.
                </p>
              )}
            </div>
          )}
        </div>
      </Section>

      {/* Der Speichern-Balken bleibt sichtbar, damit am Ende eines langen
          Formulars niemand nach dem Button suchen muss. */}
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

        <Button type="submit" disabled={pending}>
          {pending ? "Wird gespeichert…" : "Speichern"}
        </Button>
      </div>
    </form>
  );
}
