/**
 * Deutsche Notation fuer Anzeige und Eingabe (rules/design-system.md §Formatierung).
 *
 * Wichtig: Diese Funktionen sind *Darstellung*, nicht Rechnung. Sie bekommen
 * bereits gerundete Betraege aus der Engine und runden nicht selbst nach —
 * "Gerundet wird nur an definierten Stellen, nicht beilaeufig beim Formatieren"
 * (rules/code-conventions.md).
 */

const euroFormat = new Intl.NumberFormat("de-DE", {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const plainFormat = new Intl.NumberFormat("de-DE", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * `"1234.56"` -> `"1.234,56 €"`.
 *
 * `Number()` ist hier unbedenklich und trotzdem begruendungsbeduerftig: Der
 * Wert kommt bereits auf zwei Nachkommastellen gerundet aus der Engine und
 * wird nur noch angezeigt. Gerechnet wird mit diesem `number` nichts.
 */
export function formatEuro(amount: string): string {
  return euroFormat.format(Number(amount));
}

const euroSignedFormat = new Intl.NumberFormat("de-DE", {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: "exceptZero",
});

/**
 * Wie `formatEuro`, aber mit ausdruecklichem Vorzeichen: `+1.234,56 €`.
 *
 * Nur fuer **Differenzen** (Spec 12, Tooltip des Vergleichszeitraums). Ein
 * Bestandswert traegt nie ein Plus — dort waere es Rauschen.
 */
export function formatEuroSigned(amount: string): string {
  return euroSignedFormat.format(Number(amount));
}

/** Wie `formatEuro`, aber ohne Waehrungszeichen — fuer Spalten mit eigener Kopfzeile. */
export function formatAmount(amount: string): string {
  return plainFormat.format(Number(amount));
}

/** `"19.00"` -> `"19 %"`, `"7.50"` -> `"7,5 %"`. */
export function formatRate(rate: string): string {
  const n = Number(rate);
  const text = new Intl.NumberFormat("de-DE", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(n);
  return `${text} %`;
}

/** ISO `"2026-07-26"` -> `"26.07.2026"`. Ohne `Date`, um Zeitzonen-Drift zu vermeiden. */
export function formatDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const [, year, month, day] = match;
  return `${day}.${month}.${year}`;
}

/**
 * Zeitstempel aus der Datenbank -> `"30.07.2026, 08:14"`.
 *
 * Fuer Dinge, die *passiert* sind (ein Upload, ein Lauf) — im Gegensatz zu
 * `formatDate`, das ein fachliches Datum ohne Uhrzeit zeigt. Hier ist die
 * lokale Zeitzone richtig: Der Nutzer will wissen, wann *er* die Datei
 * hochgeladen hat.
 */
export function formatDateTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;

  return new Intl.DateTimeFormat("de-DE", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
}

/**
 * Heute als ISO-Datum, ohne Zeitzonen-Umweg ueber `toISOString()`.
 *
 * `toISOString()` liefert UTC: Am fruehen Abend deutscher Zeit ist das bereits
 * — bzw. noch — ein anderer Tag. Ein Beleg traegt aber das Datum, an dem er
 * hier ausgestellt wird, und aus diesem Datum leitet sich zusaetzlich das Jahr
 * des Nummernkreises ab (guidelines 013).
 */
export function todayIso(): string {
  const now = new Date();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * Deutsche Eingabe -> normalisierter Dezimal-String.
 *
 * `"1.234,56"` -> `"1234.56"`, `"1234,5"` -> `"1234.5"`, `"12"` -> `"12"`.
 *
 * Bewusst tolerant, weil das die *Normalisierung* ist und nicht die Validierung:
 * Was hier nicht in ein sauberes Format faellt, faellt anschliessend im
 * zod-Schema durch (`DECIMAL_STRING`) und bekommt dort eine Feldfehlermeldung.
 * Diese Funktion darf deshalb nie werfen.
 */
export function parseGermanDecimal(input: string): string {
  const trimmed = input.trim().replace(/\s| /g, "");
  if (trimmed === "") return "";

  const hasComma = trimmed.includes(",");
  // Punkt ist Tausendertrenner, sobald ein Komma da ist. Ohne Komma bleibt der
  // Punkt das Dezimaltrennzeichen ("12.50" ist die haeufigste Fehleingabe und
  // meint nie zwoelftausendfuenfhundert).
  const normalized = hasComma
    ? trimmed.replace(/\./g, "").replace(",", ".")
    : trimmed;

  return normalized;
}

/**
 * Gespeicherter Dezimalwert -> Formularfeld, Gegenstueck zu
 * `parseGermanDecimal`: `98.33` -> `"98,33"`.
 *
 * Kein Runden, kein Tausenderpunkt — nur das Trennzeichen wird getauscht,
 * damit der Wert so zurueckkommt, wie er eingegeben wurde, und beim erneuten
 * Speichern unveraendert bleibt.
 */
export function toGermanDecimalInput(value: number | string): string {
  return String(value).replace(".", ",");
}
