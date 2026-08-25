import { z } from "zod";

/**
 * Server-seitige Validierung der Verkaeufer-Stammdaten. Client-Validierung ist
 * reine UX (rules/code-conventions.md).
 *
 * Leitgedanke: Das Schema prueft die *Form* eines Feldes, nicht die
 * Vollstaendigkeit des Profils. Ein halb ausgefuelltes Profil muss speicherbar
 * bleiben — ob es fuer eine Rechnung reicht, beantwortet getProfileReadiness()
 * (readiness.ts). Einzige Ausnahme: der §19-Hinweis, der ohne seinen Toggle
 * sinnlos waere und mit ihm zwingend ist.
 */

/** Vorbelegung fuer den Kleinunternehmer-Hinweis. Der Nutzer kann ihn
 *  umformulieren — Pflicht ist, dass ueberhaupt einer dasteht. */
export const DEFAULT_SMALL_BUSINESS_NOTE =
  "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.";

/** Leeres Feld heisst "nicht erfasst", nicht "leerer String" — sonst
 *  unterscheidet die Readiness-Pruefung `null` und `""`. */
function emptyToNull(value: string): string | null {
  return value === "" ? null : value;
}

/**
 * C0/C1-Steuerzeichen ausser Tabulator, Zeilenumbruch und Wagenruecklauf.
 *
 * Warum das hier steht und nicht erst der Validator es faengt (Review
 * 02.08.2026): Diese Zeichen sind in XML 1.0 schlicht **nicht darstellbar** —
 * weder direkt noch als Entity. Der CII-Serialisierer schreibt sie trotzdem
 * hinein, und KoSIT bricht beim Einlesen ab, bevor irgendeine Regel greift.
 * Belegt mit dem echten Werkzeug (KoSIT 1.6.2):
 *
 *   SXXP0003 Ungültiges XML-Zeichen (Unicode: 0xb) wurde im Elementcontent
 *   des Dokuments gefunden.
 *
 * Fuer den Nutzer heisst das: Jede Finalisierung scheitert, mit einer Meldung
 * ueber einen Java-Temp-Pfad statt ueber sein Stammdatenfeld — und zwar
 * dauerhaft, bis er das unsichtbare Zeichen von selbst findet. Der Weg dorthin
 * ist kein Angriff, sondern Alltag: eine aus einem PDF oder aus Word kopierte
 * Firmierung. `trim()` entfernt solche Zeichen nur am Rand, nicht in der Mitte.
 */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

function text(max: number, label: string) {
  return z
    .string()
    .trim()
    .max(max, `${label}: höchstens ${max} Zeichen.`)
    .refine(
      (value) => !CONTROL_CHARS.test(value),
      `${label}: enthält ein unsichtbares Steuerzeichen — meist aus einer Kopie aus PDF oder Word. Bitte den Text neu eintippen.`,
    );
}

/** USt-IdNr. ohne Leerzeichen, in Grossbuchstaben — so steht sie im XML (BT-31). */
function normalizeVatId(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

/**
 * Die Feldregeln, ohne feldübergreifende Bedingungen.
 *
 * Getrennt vom §19-Zusammenhang, weil die Action nur die **tatsächlich
 * übermittelten** Felder validiert und schreibt: Ein Feld, das gar nicht im
 * Request stand, darf weder eine Meldung erzeugen noch die gespeicherte Zeile
 * überschreiben.
 */
export const profileFieldsSchema = z
  .object({
    // BT-27
    legal_name: text(200, "Firmierung").transform(emptyToNull),

    // BG-5 — Anschrift des Verkaeufers
    address_line1: text(150, "Straße und Hausnummer").transform(emptyToNull),
    address_line2: text(150, "Adresszusatz").transform(emptyToNull),
    postal_code: text(20, "Postleitzahl").transform(emptyToNull),
    city: text(100, "Ort").transform(emptyToNull),
    // BT-40. Nicht optional: die Spalte ist not null, und ohne Land ist keine
    // Adresse auswertbar.
    country_code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/, "Land: zweistelliger Ländercode, z. B. DE."),

    // BT-31. Deutsche Nummern werden formatgeprueft; auslaendische Formate
    // sind zu vielfaeltig, um sie hier zu erzwingen — sie duerfen nicht
    // blockieren, nur weil dieses Formular sie nicht kennt.
    vat_id: text(20, "USt-IdNr.")
      .transform(normalizeVatId)
      .refine(
        (value) => !value.startsWith("DE") || /^DE\d{9}$/.test(value),
        "Eine deutsche USt-IdNr. besteht aus DE und neun Ziffern, z. B. DE123456789.",
      )
      .transform(emptyToNull),

    // BT-32
    tax_number: text(30, "Steuernummer").transform(emptyToNull),

    // BG-6 — Verkaeufer-Kontakt
    seller_contact_name: text(100, "Ansprechpartner").transform(emptyToNull),
    seller_contact_phone: text(40, "Telefon").transform(emptyToNull),
    seller_contact_email: text(200, "E-Mail")
      .refine(
        (value) => value === "" || z.email().safeParse(value).success,
        "Bitte eine gültige E-Mail-Adresse eingeben.",
      )
      .transform(emptyToNull),

    // Praefix des Nummernkreises. Es landet unveraendert in der Rechnungsnummer
    // (`PRAEFIX-JAHR-0001`), deshalb nur Zeichen, die dort nicht stoeren.
    invoice_prefix: z
      .string()
      .trim()
      .toUpperCase()
      .min(1, "Rechnungspräfix darf nicht leer sein.")
      .max(10, "Rechnungspräfix: höchstens 10 Zeichen.")
      .regex(
        /^[A-Z0-9]([A-Z0-9-]*[A-Z0-9])?$/,
        "Rechnungspräfix: nur Buchstaben, Ziffern und Bindestriche, nicht am Ende.",
      ),

    is_small_business: z.boolean(),
    small_business_note: text(500, "Kleinunternehmer-Hinweis").transform(
      emptyToNull,
    ),
  });

/**
 * Teilmenge der Felder — was die Action tatsächlich zu sehen bekommt.
 *
 * Der §19-Hinweis steckt bewusst **nicht** hier drin: Ob er vorliegt, ist eine
 * Eigenschaft der **gespeicherten Zeile**, nicht des Requests. Ein Request, der
 * den Hinweis gar nicht mitschickt, lässt einen bereits gespeicherten
 * unberührt — geprüft wird deshalb der Stand nach dem Schreiben
 * (`violatesSmallBusinessRule`).
 */
export const profilePatchSchema = profileFieldsSchema.partial();

export const SMALL_BUSINESS_NOTE_REQUIRED =
  "Im Kleinunternehmer-Modus ist der Hinweistext eine Pflichtangabe.";

/**
 * Die feldübergreifende Regel aus § 19 UStG, angewandt auf den Zustand, den die
 * Zeile **nach** dem Speichern hätte. Anders als die übrigen Rechnungsfelder
 * blockiert sie das Speichern (AK Zeile 33) — eine §19-Rechnung ohne
 * Hinweistext ist nicht rechtskonform.
 */
export function violatesSmallBusinessRule(effective: {
  is_small_business: boolean;
  small_business_note: string | null;
}): boolean {
  return (
    effective.is_small_business &&
    (effective.small_business_note === null ||
      effective.small_business_note.trim() === "")
  );
}

/** Validierte Werte, so wie sie in die DB gehen. */
export type ProfileValues = z.output<typeof profileFieldsSchema>;

/** Nur die Felder, die im Request standen. */
export type ProfilePatch = z.output<typeof profilePatchSchema>;

/** Feldnamen des Formulars — Basis fuer die Fehlerzuordnung in der UI. */
export type ProfileFieldName = keyof z.input<typeof profileFieldsSchema>;
