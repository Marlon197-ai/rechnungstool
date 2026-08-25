/**
 * Der URL-Zustand von `/umsatz` und `/dashboard` (Spec 12).
 *
 * Der Zeitfilter wird **nicht nachgebaut**: `parseInvoiceFilter` aus Spec 09
 * bleibt die eine Stelle, an der `range`/`from`/`to` gelesen werden
 * (`rules/design-system.md`: "Dashboard und Umsatz-Ansicht teilen sich
 * denselben Filter-State"). Dieses Modul ergaenzt genau einen eigenen Zustand —
 * den Vergleichszeitraum — und schreibt beim Serialisieren die Parameter
 * weg, die es hier nicht gibt.
 *
 * Warum nicht `filterToQuery` mitbenutzen: Wer aus der Liste mit `?q=Muster`
 * und `?page=4` herueberkommt, traegt diese Parameter sonst in eine Seite, die
 * weder sucht noch blaettert — und aus der sie beim naechsten Klick wieder
 * herausfielen. Der Zeitraum ist das, was beide Seiten teilen; alles andere ist
 * Rauschen in der Adresszeile.
 */

import {
  DEFAULT_RANGE,
  parseInvoiceFilter,
  type InvoiceFilter,
} from "@/lib/invoice/filters";
import { todayIso } from "@/lib/invoice/format";

type RawSearchParams = Record<string, string | string[] | undefined>;

/** Der Vergleich ist an, solange er nicht ausdruecklich abgeschaltet wurde. */
export const COMPARE_PARAM = "compare";
const COMPARE_OFF = "off";

export type RevenueView = {
  filter: InvoiceFilter;
  /** Sekundaerserie und Delta anzeigen? */
  compare: boolean;
};

export function parseRevenueView(params: RawSearchParams, today = todayIso()): RevenueView {
  const raw = params[COMPARE_PARAM];
  const value = Array.isArray(raw) ? raw[0] : raw;

  return {
    filter: parseInvoiceFilter(params, today),
    // Default an: Eine Zahl ohne Bezugsgroesse beantwortet die Frage "wie
    // entwickelt sich der Umsatz" nicht. Abschalten kann man ihn trotzdem —
    // bei stark schwankenden Perioden verdeckt die zweite Serie mehr, als sie
    // erklaert.
    compare: value !== COMPARE_OFF,
  };
}

/**
 * `RevenueView` -> Query-String, mit denselben Schluesseln wie Spec 09.
 *
 * Defaults fallen weg, damit `/umsatz` und `/umsatz?range=year&compare=on`
 * dieselbe Adresse sind.
 */
export function revenueQuery(filter: InvoiceFilter, compare: boolean): string {
  const params = new URLSearchParams();

  if (filter.range !== DEFAULT_RANGE) params.set("range", filter.range);
  if (filter.range === "custom") {
    params.set("from", filter.from);
    params.set("to", filter.to);
  }
  if (!compare) params.set(COMPARE_PARAM, COMPARE_OFF);

  const query = params.toString();
  return query === "" ? "" : `?${query}`;
}
