/**
 * Die Form, in der Umsatzzahlen die Datenbank verlassen (Spec 12).
 *
 * Eigenes Modul, damit die reinen Module (`period.ts`, `chart.ts`) und die
 * Client-Komponenten diese Typen benutzen koennen, ohne den server-only
 * Datenzugriff (`queries.ts`, liest Cookies) mitzuziehen.
 *
 * Betraege sind **Strings**. Sie kommen als `numeric` ueber PostgREST und damit
 * in JS zunaechst als `number` an; der Wrapper macht sofort Strings daraus,
 * bevor irgendwo jemand addiert (`rules/code-conventions.md`: kein Float auf
 * Betraegen).
 */

export type RevenuePoint = {
  /** Erster Tag der Periode, ISO. Bei 'week' der Montag, bei 'month' der Erste. */
  periodStart: string;
  count: number;
  net: string;
  tax: string;
  gross: string;
};

export type RevenueTotals = {
  /** Anzahl der Rechnungen mit `status <> 'draft'` im Zeitraum. */
  count: number;
  /** Umsatz (018). */
  net: string;
  tax: string;
  gross: string;
};
