import type { InvoiceDraft } from "@/lib/invoice/draft/schema";
import type { InvoiceTotals } from "@/lib/invoice/tax/engine";
import type { InvoiceProfile } from "@/lib/invoice/generate/profiles";

/**
 * Eingabe des Generators.
 *
 * Bewusst genau drei Teile — und **keine** Datenbankverbindung, kein Supabase-
 * Client, kein Request-Kontext:
 *
 *  - `draft`   die normalisierte Zwischenform (Spec 05). Der Generator kennt
 *              die Quelle nicht.
 *  - `totals`  die fertig gerechneten Betraege. Der Generator **rechnet
 *              nicht** (Spec 06, AK) — er bekommt sie und mappt sie.
 *  - `number`  die Rechnungsnummer (BT-1). Die Vergabe gehoert zum
 *              Finalisieren (Spec 07); fuer die Vorschau steht hier ein
 *              Platzhalter.
 *
 * Der Verkaeufer steckt im `draft` — fuer die Vorschau live aus dem Profil,
 * beim Finalisieren aus dem Snapshot. Welche Quelle gilt, entscheidet der
 * Aufrufer (Spec 07), nicht der Generator.
 */
export type GenerationInput = {
  draft: InvoiceDraft;
  totals: InvoiceTotals;
  /** BT-1. Beim Finalisieren die vergebene Nummer, in der Vorschau ein Platzhalter. */
  invoiceNumber: string;
  profile: InvoiceProfile;
};

/**
 * Gemeinsame Basis aller Fehler, die auf die **Eingabe** zurueckgehen.
 *
 * Der Unterschied zu einem Programmierfehler ist fuer den Aufrufer wesentlich:
 * Diese hier kann ein Nutzer beheben, und Spec 07 uebersetzt sie deshalb in
 * anzeigbare Gate-Probleme statt in einen Absturz. `problems` traegt die
 * einzelnen Beanstandungen, damit die Oberflaeche sie einzeln auflisten kann.
 */
export abstract class GeneratorInputError extends Error {
  readonly problems: readonly string[];

  constructor(message: string, problems: readonly string[]) {
    super(message);
    this.problems = problems;
  }
}

/** Fehler des Generators, wenn eine Profil-Pflichtangabe fehlt.
 *
 *  Eigener Typ, damit der Aufrufer ihn von einem Programmierfehler
 *  unterscheiden kann: Spec 06 verlangt "einen klaren Fehler, wenn ein
 *  Pflichtfeld des gewaehlten Profils fehlt (statt stumm unvollstaendiges XML
 *  zu erzeugen)". */
export class MissingProfileFieldError extends GeneratorInputError {
  constructor(profileLabel: string, missing: readonly string[]) {
    super(
      `${profileLabel}: Pflichtangaben fehlen — ${missing.join(", ")}. ` +
        `Es wurde kein unvollständiges Dokument erzeugt.`,
      missing,
    );
    this.name = "MissingProfileFieldError";
  }

  /** Alias auf `problems` — der Name, unter dem Spec 06/07 den Fall kennen. */
  get missing(): readonly string[] {
    return this.problems;
  }
}

/**
 * Ein Feldwert enthaelt ein Zeichen, das in einem XML-Dokument nicht vorkommen
 * darf (Review 03.08.2026).
 *
 * Frueher lief so ein Wert bis in die Datei und scheiterte erst im KoSIT-Lauf
 * mit `SXXP0003` — einer Meldung, die weder Feld noch Zeichen nennt und nach
 * einem Werkzeugproblem aussieht. Ein Steuerzeichen ist in XML nicht
 * maskierbar, sondern verboten; es gibt also nichts zu reparieren, nur
 * abzulehnen.
 */
export class UnsupportedCharacterError extends GeneratorInputError {
  constructor(problems: readonly string[]) {
    super(
      `Der Beleg enthält Zeichen, die in einer E-Rechnung nicht zulässig sind — ` +
        `${problems.join("; ")}. Es wurde kein Dokument erzeugt.`,
      problems,
    );
    this.name = "UnsupportedCharacterError";
  }
}

/**
 * Ein Zeichen laesst sich im PDF nicht darstellen, weil die eingebettete
 * Schrift keine Glyphe dafuer hat (Review 03.08.2026).
 *
 * Bewusst ein Fehler und keine stille Ersetzung: `drawText` wirft bei fehlenden
 * Glyphen nicht, sondern zeichnet `.notdef`. Ein Beleg an einen Kunden mit
 * chinesischem Namen zeigte BT-44 damit gar nicht an — eine Pflichtangabe, die
 * im XML korrekt stand und auf dem Blatt fehlte. Lieber kein Dokument als eines,
 * dessen sichtbarer Teil den Empfaenger verschweigt.
 */
export class UnsupportedGlyphError extends GeneratorInputError {
  constructor(problems: readonly string[]) {
    super(
      `Der Beleg enthält Zeichen, die die Belegschrift nicht darstellen kann — ` +
        `${problems.join("; ")}. Bitte in lateinischer Schrift angeben.`,
      problems,
    );
    this.name = "UnsupportedGlyphError";
  }
}
