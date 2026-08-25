/**
 * Perioden, Vorzeitraum und Delta (Spec 12, guidelines 018).
 *
 * Hier liegt die **einzige** Rechenlogik der Umsatz-Ansicht ausserhalb der
 * Datenbank. Die Betraege selbst kommen fertig summiert aus `revenue_series` /
 * `revenue_totals`; was hier entsteht, sind Zeitraeume, Beschriftungen und ein
 * Prozentwert.
 *
 * Framework- und datenbankfrei — genau deshalb ist das Modul ohne laufende App
 * pruefbar (`scripts/check-revenue.ts`).
 */

import { Decimal } from "decimal.js";

import { isoFrom, parseIso } from "@/lib/invoice/filters";

/** Die Koernung der Zeitachse. Dieselben drei Werte kennt `revenue_series`. */
export type Bucket = "day" | "week" | "month";

export type DateWindow = { from: string; to: string };

// ---------------------------------------------------------------------------
// Zeitraum
// ---------------------------------------------------------------------------

/** Laenge in Tagen, **inklusive** beider Grenzen: 01.01.–01.01. ist 1 Tag. */
export function windowLength({ from, to }: DateWindow): number {
  const start = parseIso(from);
  const end = parseIso(to);
  // Ueber `Date.UTC` der reinen Kalenderwerte, nicht ueber die lokalen
  // Zeitstempel: Sonst waere die Differenz an einem Zeitumstellungstag 23 oder
  // 25 Stunden und die Division ergaebe 0,96 bzw. 1,04 Tage.
  const startUtc = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
  const endUtc = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
  return Math.round((endUtc - startUtc) / 86_400_000) + 1;
}

/**
 * Zeitraumlaenge -> Koernung (Spec 12).
 *
 *   bis 31 Tage    -> Tag     (ein Monat als Balkenreihe, noch lesbar)
 *   bis 26 Wochen  -> Woche   (182 Tage; ein Halbjahr ergibt 26 Balken)
 *   darueber       -> Monat
 *
 * **Genau eine** Ableitung im ganzen System: `revenue_series` bekommt den
 * Bucket als Argument und leitet nichts selbst ab. Zwei Ableitungen wuerden
 * irgendwann auseinanderlaufen, und die Abweichung faellt erst auf, wenn Chart
 * und Tabelle verschiedene Perioden zeigen.
 */
export function deriveBucket(window: DateWindow): Bucket {
  const days = windowLength(window);
  if (days <= 31) return "day";
  if (days <= 182) return "week";
  return "month";
}

/**
 * Das unmittelbar vorangehende, **gleich lange** Fenster.
 *
 * `von - Laenge` bis `von - 1 Tag`. Kalendarisch statt "ein Jahr zurueck":
 * Der Vergleich muss dieselbe Anzahl Tage umfassen, sonst vergliche man bei
 * einem freien Zeitraum von 17 Tagen gegen einen Monat.
 */
export function previousWindow(window: DateWindow): DateWindow {
  const days = windowLength(window);
  const start = parseIso(window.from);

  const previousTo = new Date(start);
  previousTo.setDate(start.getDate() - 1);

  const previousFrom = new Date(start);
  previousFrom.setDate(start.getDate() - days);

  return { from: isoFrom(previousFrom), to: isoFrom(previousTo) };
}

// ---------------------------------------------------------------------------
// Beschriftung
// ---------------------------------------------------------------------------

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mär",
  "Apr",
  "Mai",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Okt",
  "Nov",
  "Dez",
];

const MONTHS_LONG = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
];

/**
 * ISO-8601-Kalenderwoche (DIN 1355).
 *
 * Die Woche mit dem ersten Donnerstag des Jahres ist KW 1. Deshalb der Sprung
 * auf den Donnerstag derselben Woche, bevor gezaehlt wird — ohne ihn laege der
 * Jahreswechsel um bis zu drei Tage daneben, und die letzte Dezemberwoche
 * hiesse faelschlich KW 53 statt KW 1.
 */
export function isoWeek(iso: string): number {
  const date = parseIso(iso);
  const thursday = new Date(date);
  thursday.setDate(date.getDate() - ((date.getDay() + 6) % 7) + 3);

  const firstThursday = new Date(thursday.getFullYear(), 0, 4);
  firstThursday.setDate(
    firstThursday.getDate() - ((firstThursday.getDay() + 6) % 7) + 3,
  );

  const diff = Date.UTC(thursday.getFullYear(), thursday.getMonth(), thursday.getDate())
    - Date.UTC(firstThursday.getFullYear(), firstThursday.getMonth(), firstThursday.getDate());

  return Math.round(diff / (7 * 86_400_000)) + 1;
}

/** Kurz, fuer die Achse: `01.08.` · `KW 31` · `Aug`. */
export function periodLabel(periodStart: string, bucket: Bucket): string {
  const date = parseIso(periodStart);

  switch (bucket) {
    case "day":
      return `${`${date.getDate()}`.padStart(2, "0")}.${`${date.getMonth() + 1}`.padStart(2, "0")}.`;
    case "week":
      return `KW ${isoWeek(periodStart)}`;
    case "month":
      return MONTHS_SHORT[date.getMonth()];
  }
}

/** Ausgeschrieben, fuer Tabelle und Tooltip: `Samstag, 01.08.2026` · `KW 31 · ab 27.07.2026` · `August 2026`. */
export function periodLabelLong(periodStart: string, bucket: Bucket): string {
  const date = parseIso(periodStart);
  const day = `${date.getDate()}`.padStart(2, "0");
  const month = `${date.getMonth() + 1}`.padStart(2, "0");

  switch (bucket) {
    case "day":
      return `${day}.${month}.${date.getFullYear()}`;
    case "week":
      // Der Wochenanfang steht dabei, weil "KW 31" allein kaum jemand einem
      // Datum zuordnet — und weil er bei einem freien Zeitraum vor dessen
      // Beginn liegen kann (siehe Migration).
      return `KW ${isoWeek(periodStart)} · ab ${day}.${month}.${date.getFullYear()}`;
    case "month":
      return `${MONTHS_LONG[date.getMonth()]} ${date.getFullYear()}`;
  }
}

// ---------------------------------------------------------------------------
// Delta
// ---------------------------------------------------------------------------

/**
 * Veraenderung gegenueber dem Vorzeitraum, in Prozent.
 *
 * `null` heisst "nicht ausweisbar" und wird als „—" angezeigt: Ohne Umsatz im
 * Vorzeitraum gibt es keinen Bezugswert. Eine Division durch 0 ergaebe
 * `Infinity`, und `0/0` ergaebe `NaN` — beides waere im DOM sichtbar und
 * inhaltlich falsch, denn "von 0 auf 1.000" ist keine Steigerung um unendlich
 * Prozent, sondern ein Anfang.
 *
 * Der Nenner ist der **Betrag** des Vorzeitraums: Bei einem negativen
 * Vorzeitraum (Storno-Ueberhang) soll ein Anstieg ein Plus bleiben und nicht
 * durch das Vorzeichen kippen.
 *
 * Gerechnet wird mit Decimal, obwohl das Ergebnis nur angezeigt wird —
 * `rules/code-conventions.md` laesst Float-Arithmetik auf Betraegen nicht zu,
 * und die Eingaben hier *sind* Betraege.
 */
export function computeDelta(current: string, previous: string): number | null {
  const before = new Decimal(previous);
  if (before.isZero()) return null;

  const now = new Decimal(current);
  return now.minus(before).div(before.abs()).times(100).toDecimalPlaces(1).toNumber();
}

const percentFormat = new Intl.NumberFormat("de-DE", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
  signDisplay: "exceptZero",
});

/** `12.4` -> `"+12,4 %"`, `null` -> `"—"`. */
export function formatDelta(delta: number | null): string {
  return delta === null ? "—" : `${percentFormat.format(delta)} %`;
}
