import { isPdfOnly } from "@/lib/invoice/artifacts";
import type { Tables } from "@/lib/supabase/types";

/**
 * Kanonische Definition von "rechnungsbereit".
 *
 * Einzige Quelle dieser Definition — Spec 05 (Formular) und Spec 07
 * (Finalisierung) fragen dieselbe Funktion, damit Anzeige und Sperre nicht
 * auseinanderlaufen koennen.
 *
 * Grundlage sind die Verkaeufer-Pflichtangaben der XRechnung (CIUS zu
 * EN 16931), gegen die Format-Doku geprueft:
 *   BR-DE-2  BG-6  Verkaeufer-Kontakt muss vorhanden sein
 *   BR-DE-3  BT-37 Ort
 *   BR-DE-4  BT-38 Postleitzahl
 *   BR-DE-5  BT-41 Kontaktname
 *   BR-DE-6  BT-42 Telefon
 *   BR-DE-7  BT-43 E-Mail
 *   BR-DE-16 mindestens BT-31 (USt-IdNr.) ODER BT-32 (Steuernummer)
 * Dazu aus EN 16931 selbst: BT-27 Verkaeufername, BG-5 Anschrift mit
 * BT-35 Strasse und BT-40 Laendercode.
 *
 * ## Zwei Ausgabepfade, eine Definition (Spec 13)
 *
 * BR-DE-5/6/7 sind Regeln der **XRechnung-CIUS**, nicht des Umsatzsteuerrechts:
 * § 14 UStG verlangt vom Rechnungssteller Name, Anschrift und Steuernummer,
 * aber weder Ansprechpartner noch Telefonnummer. Im Ausgabepfad `pdf_only`
 * entsteht kein XML, das diese Regeln je durchlaufen wuerde — sie dort trotzdem
 * zu fordern, blockierte ausgerechnet den haeufigsten Fall aus Spec 13
 * (Kleinunternehmer an Privatkunden) an einer Anforderung, die fuer diesen
 * Beleg nicht gilt.
 *
 * Deshalb traegt jeder Eintrag seinen `scope`, und der Ausgabepfad filtert.
 * Ausdruecklich **kein** zweiter Regelsatz: Es bleibt eine Funktion, eine
 * Liste und eine Herkunftsangabe je Feld — der Pfad entscheidet nur, welche
 * Teilmenge zaehlt (`rules/code-conventions.md`).
 *
 * Diese Funktion ist rein: kein DB-Zugriff, keine Seiteneffekte. Sie beurteilt
 * nur den uebergebenen Stand.
 */

/** Nur die Felder, die die Bereitschaft bestimmen. Passt sowohl auf eine
 *  `profiles`-Zeile als auch auf validierte Formularwerte. */
export type ReadinessInput = Pick<
  Tables<"profiles">,
  | "legal_name"
  | "address_line1"
  | "postal_code"
  | "city"
  | "country_code"
  | "vat_id"
  | "tax_number"
  | "seller_contact_name"
  | "seller_contact_phone"
  | "seller_contact_email"
  | "is_small_business"
  | "small_business_note"
>;

/** Feldschluessel der Fehlliste — identisch mit den Formularnamen, damit die
 *  UI von der Fehlliste direkt auf das Feld verweisen kann. */
export type MissingFieldKey =
  | "legal_name"
  | "address_line1"
  | "postal_code"
  | "city"
  | "country_code"
  | "tax_id"
  | "seller_contact_name"
  | "seller_contact_phone"
  | "seller_contact_email"
  | "small_business_note";

/**
 * Fuer welche Belege die Angabe Pflicht ist.
 *
 * `always` — jede Rechnung, unabhaengig vom Ausgabepfad.
 * `erechnung` — nur der E-Rechnungs-Pfad; eine Regel der XRechnung-CIUS, die
 *   ohne XML keinen Adressaten hat.
 */
export type ReadinessScope = "always" | "erechnung";

export type MissingField = {
  key: MissingFieldKey;
  /** Deutsche Bezeichnung, direkt anzeigbar. */
  label: string;
  /** Woher die Pflicht kommt — macht die Liste nachvollziehbar statt bevormundend. */
  rule: string;
  scope: ReadinessScope;
};

export type ProfileReadiness = {
  ready: boolean;
  missing: MissingField[];
};

function isBlank(value: string | null | undefined): boolean {
  return value === null || value === undefined || value.trim() === "";
}

/**
 * @param outputMode Ausgabepfad des Belegs (Spec 13). Der Default ist der
 *   E-Rechnungs-Pfad: Wer den Modus nicht kennt — die Stammdaten-Seite etwa,
 *   die kein Beleg ist —, bekommt die vollstaendige Liste. Ein Default in die
 *   andere Richtung liesse eine vergessene Durchreichung wie eine erfuellte
 *   Anforderung aussehen.
 */
export function getProfileReadiness(
  profile: ReadinessInput,
  outputMode: string = "erechnung",
): ProfileReadiness {
  const all: MissingField[] = [];

  if (isBlank(profile.legal_name)) {
    all.push({
      key: "legal_name",
      label: "Firmierung",
      rule: "BT-27 — Name des Verkäufers",
      scope: "always",
    });
  }

  if (isBlank(profile.address_line1)) {
    all.push({
      key: "address_line1",
      label: "Straße und Hausnummer",
      rule: "BT-35 — Anschrift des Verkäufers",
      scope: "always",
    });
  }

  if (isBlank(profile.postal_code)) {
    all.push({
      key: "postal_code",
      label: "Postleitzahl",
      rule: "BT-38 — Pflicht laut BR-DE-4",
      scope: "always",
    });
  }

  if (isBlank(profile.city)) {
    all.push({
      key: "city",
      label: "Ort",
      rule: "BT-37 — Pflicht laut BR-DE-3",
      scope: "always",
    });
  }

  if (isBlank(profile.country_code)) {
    all.push({
      key: "country_code",
      label: "Land",
      rule: "BT-40 — Ländercode des Verkäufers",
      scope: "always",
    });
  }

  // BR-DE-16: eines von beiden genuegt. Deshalb ein gemeinsamer Eintrag statt
  // zwei einzelner — sonst forderte die Liste sichtbar mehr, als die Regel will.
  // Derselbe Inhalt steht als § 14 Abs. 4 Nr. 2 UStG auch im Gesetz, gilt also
  // fuer beide Ausgabepfade.
  if (isBlank(profile.vat_id) && isBlank(profile.tax_number)) {
    all.push({
      key: "tax_id",
      label: "USt-IdNr. oder Steuernummer",
      rule: "BT-31 / BT-32 — mindestens eine, laut BR-DE-16",
      scope: "always",
    });
  }

  // Die drei Kontaktangaben sind der CIUS-Teil (BR-DE-5/6/7). Sie entscheiden,
  // ob ein XML durch KoSIT kommt — auf einem PDF ohne XML fordert sie niemand.
  if (isBlank(profile.seller_contact_name)) {
    all.push({
      key: "seller_contact_name",
      label: "Ansprechpartner",
      rule: "BT-41 — Pflicht laut BR-DE-5",
      scope: "erechnung",
    });
  }

  if (isBlank(profile.seller_contact_phone)) {
    all.push({
      key: "seller_contact_phone",
      label: "Telefon",
      rule: "BT-42 — Pflicht laut BR-DE-6",
      scope: "erechnung",
    });
  }

  if (isBlank(profile.seller_contact_email)) {
    all.push({
      key: "seller_contact_email",
      label: "E-Mail",
      rule: "BT-43 — Pflicht laut BR-DE-7",
      scope: "erechnung",
    });
  }

  // Das Speichern erzwingt den Hinweistext bereits (schema.ts). Hier steht er
  // trotzdem, weil die Zeile auch anders entstehen kann als ueber dieses
  // Formular — und eine §19-Rechnung ohne Hinweis ist nicht rechtskonform.
  if (profile.is_small_business && isBlank(profile.small_business_note)) {
    all.push({
      key: "small_business_note",
      label: "Kleinunternehmer-Hinweis",
      rule: "§ 19 UStG — Pflichtangabe bei Kleinunternehmer-Modus",
      scope: "always",
    });
  }

  // Der Hinweis ist im PDF-Pfad genauso Pflicht wie im XML (§ 14 Abs. 4 Nr. 8
  // UStG) — deshalb `always`. Gefiltert wird nur der CIUS-Teil.
  const missing = isPdfOnly(outputMode)
    ? all.filter((field) => field.scope === "always")
    : all;

  return { ready: missing.length === 0, missing };
}
