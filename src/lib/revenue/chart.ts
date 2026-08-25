/**
 * Aus zwei Serien wird eine Chart-Tabelle (Spec 12).
 *
 * Recharts bekommt **eine** Zeile je Periode mit beiden Werten darin — die
 * Alternative waeren zwei getrennte Datensaetze, die sich die X-Achse teilen
 * muessten. Damit haetten Tooltip und Legende keine gemeinsame Zeile mehr, und
 * genau die verlangt die Spec ("der Tooltip zeigt beide Werte plus die
 * Differenz").
 *
 * Reine Funktion, ohne React und ohne Datenbank — die Zuordnung von aktuellem
 * zu vorherigem Zeitraum ist der Teil, der falsch sein kann, und der ist hier
 * pruefbar (`scripts/check-revenue.ts`).
 */

import { Decimal } from "decimal.js";

import { formatEuro, formatEuroSigned } from "@/lib/invoice/format";
import { periodLabel, periodLabelLong, type Bucket } from "@/lib/revenue/period";
import type { RevenuePoint } from "@/lib/revenue/types";

export type ChartRow = {
  /** `period_start` der aktuellen Periode — stabiler Schluessel, nie ein Index. */
  key: string;
  /** Achsenbeschriftung: `01.08.` · `KW 31` · `Aug`. */
  label: string;
  /** Ausgeschrieben, fuer den Tooltip. */
  fullLabel: string;
  /**
   * Der Wert als Zahl — ausschliesslich fuer die **Geometrie** des Balkens.
   * Angezeigt wird `netText`, das aus dem Dezimal-String kommt. Ein Balken ist
   * hoechstens ein paar hundert Pixel hoch; eine Rundung im letzten Bit hat
   * dort keine Bedeutung, in der Beschriftung haette sie eine.
   */
  net: number;
  netText: string;
  count: number;
  /** `null`, sobald der Vorzeitraum an dieser Stelle keine Periode mehr hat. */
  previousNet: number | null;
  previousNetText: string | null;
  previousLabel: string | null;
  /** Differenz aktuell − vorher, mit Vorzeichen. `null` ohne Gegenstueck. */
  diffText: string | null;
};

/**
 * Zuordnung **ueber die Position**, nicht ueber das Datum.
 *
 * Der Vorzeitraum liegt per Definition davor; ein Vergleich ueber gleiche Daten
 * gaebe es nicht zu finden. Die erste Periode des einen Fensters gehoert zur
 * ersten des anderen. Beide Fenster sind gleich lang (`previousWindow`) und
 * werden mit demselben Bucket geholt, deshalb stimmt die Laenge im Regelfall
 * ueberein — bei Monatsgrenzen kann sie um eine Periode abweichen (Februar),
 * und dann bleibt der Vergleichswert eben leer statt falsch zugeordnet.
 */
export function buildChartRows(
  current: RevenuePoint[],
  previous: RevenuePoint[],
  bucket: Bucket,
): ChartRow[] {
  return current.map((point, index) => {
    const before = previous[index];

    return {
      key: point.periodStart,
      label: periodLabel(point.periodStart, bucket),
      fullLabel: periodLabelLong(point.periodStart, bucket),
      net: Number(point.net),
      netText: formatEuro(point.net),
      count: point.count,
      previousNet: before ? Number(before.net) : null,
      previousNetText: before ? formatEuro(before.net) : null,
      previousLabel: before ? periodLabelLong(before.periodStart, bucket) : null,
      diffText: before
        ? formatEuroSigned(new Decimal(point.net).minus(before.net).toString())
        : null,
    };
  });
}

/** Hat die Serie ueberhaupt einen Wert ungleich 0? Entscheidet ueber den Empty State. */
export function hasRevenue(points: RevenuePoint[]): boolean {
  return points.some((point) => !new Decimal(point.net).isZero() || point.count > 0);
}

/** Reicht eine Periode unter die Nulllinie (Storno-Ueberhang)? */
export function hasNegative(rows: ChartRow[]): boolean {
  return rows.some((row) => row.net < 0 || (row.previousNet ?? 0) < 0);
}
