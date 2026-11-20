/**
 * Mail-Vorlagen (Spec 24, guidelines 036 P. 4).
 *
 * Feste Platzhalter, deterministisch ersetzt. Kein Template-Motor, keine
 * Ausdruecke: `{name}` wird zum Wert, alles andere bleibt Text.
 */

export type MailKind = "invoice" | "quote";
export type TemplateField = "subject" | "body";

export const PLACEHOLDERS: Record<MailKind, readonly string[]> = {
  invoice: ["nummer", "datum", "betrag", "empfaenger", "firma"],
  quote: ["nummer", "datum", "betrag", "empfaenger", "firma", "gueltig_bis"],
};

export const DEFAULT_TEMPLATES: Record<MailKind, Record<TemplateField, string>> = {
  invoice: {
    subject: "Rechnung {nummer}",
    body:
      "Guten Tag,\n\n" +
      "anbei erhalten Sie unsere Rechnung {nummer} vom {datum} über {betrag}.\n\n" +
      "Mit freundlichen Grüßen\n{firma}",
  },
  quote: {
    subject: "Angebot {nummer}",
    body:
      "Guten Tag,\n\n" +
      "anbei erhalten Sie unser Angebot {nummer} vom {datum} über {betrag}. " +
      "Es ist gültig bis {gueltig_bis}.\n\n" +
      "Mit freundlichen Grüßen\n{firma}",
  },
};

/** `{wort}` ohne Leerzeichen — `{ nummer }` ist kein Platzhalter, sondern Text. */
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Platzhalter im Text, die es fuer diese Belegart nicht gibt (in Reihenfolge, ohne Doppelte). */
export function unknownPlaceholders(text: string, kind: MailKind): string[] {
  const allowed = new Set(PLACEHOLDERS[kind]);
  const unknown: string[] = [];
  for (const [, name] of text.matchAll(PLACEHOLDER)) {
    if (!allowed.has(name) && !unknown.includes(name)) unknown.push(name);
  }
  return unknown;
}

/** Ersetzt bekannte Platzhalter; fehlende Werte werden zu leerem Text. */
export function fillTemplate(text: string, values: Partial<Record<string, string>>): string {
  return text.replace(PLACEHOLDER, (match, name: string) =>
    name in values ? (values[name] ?? "") : match,
  );
}

/** Eigene Vorlage oder — leer bzw. nicht gesetzt — der Standardtext. */
export function resolveTemplate(
  stored: string | null | undefined,
  kind: MailKind,
  field: TemplateField,
): string {
  return stored && stored.trim() !== "" ? stored : DEFAULT_TEMPLATES[kind][field];
}

/** Eine Zeile: jede Folge von Zeilenumbruechen wird zu einem Leerzeichen. */
export function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").replace(/\s{2,}/g, " ").trim();
}

/** Bewusst schlicht: genau ein @, keine Leer- oder Steuerzeichen, Punkt in der Domain. */
const EMAIL = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;

export function validEmail(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length <= 254 && EMAIL.test(trimmed) ? trimmed : null;
}
