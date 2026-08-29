/**
 * Der Filter-Zustand der Rechnungsliste — und ab Spec 12 auch der von Dashboard
 * und Umsatz-Ansicht (`rules/design-system.md`: "Dashboard und Umsatz-Ansicht
 * teilen sich denselben Filter-State").
 *
 * Er lebt vollstaendig in der URL und nicht in React-State. Das ist hier keine
 * Stilfrage:
 *
 *  - Die Liste ist eine **Server Component**. Ein Filter im Client-State kaeme
 *    nie beim Server an; die Abfrage muesste in den Browser wandern und damit
 *    an der RLS vorbei ihren eigenen Weg suchen.
 *  - Ein gefilterter Blick ist teilbar und bookmarkbar, und Zurueck im Browser
 *    tut, was es soll.
 *  - Wenn Spec 12 denselben Zustand liest, muss er an einer Stelle liegen, die
 *    beide Seiten kennen — die Query-Parameter sind diese Stelle.
 *
 * Deshalb ist dieses Modul reines, framework-freies Parsen und Serialisieren:
 * Es kennt weder `useSearchParams` noch Supabase.
 */

import { todayIso } from "@/lib/invoice/format";

/** Die vier Anzeigezustaende aus `invoice-status.tsx`, als Filterwert. */
export const STATUS_KEYS = ["draft", "finalized", "cancelled", "storno"] as const;
export type StatusKey = (typeof STATUS_KEYS)[number];

export const STATUS_LABELS: Record<StatusKey, string> = {
  draft: "Entwurf",
  finalized: "Final",
  cancelled: "Storniert",
  storno: "Stornorechnung",
};

/** Zeit-Presets als Segmented Control, plus `custom` fuer den Datepicker. */
export const RANGE_KEYS = ["today", "week", "month", "year", "custom"] as const;
export type RangeKey = (typeof RANGE_KEYS)[number];

export const RANGE_LABELS: Record<RangeKey, string> = {
  today: "Heute",
  week: "Woche",
  month: "Monat",
  year: "Jahr",
  custom: "Zeitraum",
};

/** Default laut Spec 09: laufendes Jahr. */
export const DEFAULT_RANGE: RangeKey = "year";

export const PAGE_SIZE = 50;

/**
 * Obergrenze fuer den Suchbegriff (Review 28.08.2026, Befund S2).
 *
 * Der Begriff geht in zwei nicht-indizierte ILIKE-Muster — in die Liste und in
 * `revenue_totals` fuer die Kopfzeile. Ungekuerzt traegt eine URL davon
 * mehrere Kilobyte, und beide Abfragen tragen sie mit. 120 Zeichen sind fuer
 * eine Rechnungsnummer oder einen Firmennamen weit jenseits dessen, was
 * jemand tippt; abgeschnitten wird still, weil eine Fehlermeldung ueber eine
 * Suchanfrage, die ohnehin nichts findet, dem Nutzer nichts sagt.
 */
export const SEARCH_MAX = 120;

/**
 * Obergrenze fuer die Seitenzahl (Review 28.08.2026, Befund S3).
 *
 * `?page=999999999` erzeugte ein OFFSET in Milliardenhoehe, das zusammen mit
 * `count: exact` ausgefuehrt wurde. Die Zahl ist bewusst grosszuegig — bei
 * `PAGE_SIZE` 50 sind das 500.000 Rechnungen — und trotzdem eine Grenze.
 * Genauer waere die Klammer an `pageCount`; die steht hier aber nicht zur
 * Verfuegung, weil `parseInvoiceFilter` rein ist und die Gesamtzahl erst aus
 * der Abfrage kommt, die diesen Filter benutzt.
 */
export const PAGE_MAX = 10_000;

export type InvoiceFilter = {
  range: RangeKey;
  /** Aufgeloester Zeitraum, ISO. Bei einem Preset abgeleitet, bei `custom` gesetzt. */
  from: string;
  to: string;
  /** Leer heisst "alle" — nicht "keine". */
  statuses: StatusKey[];
  search: string;
  /** 1-basiert, wie in der URL. */
  page: number;
};

// ---------------------------------------------------------------------------
// Zeitraum
// ---------------------------------------------------------------------------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Datumsarithmetik ueber `Date`, aber nur mit den lokalen Gettern und Settern —
 * nie ueber `toISOString()`. Das waere UTC und wuerde am fruehen Abend deutscher
 * Zeit auf den Folgetag zeigen (siehe `todayIso`).
 *
 * Exportiert, weil `lib/revenue/period.ts` (12) auf demselben Zeitraum rechnet:
 * Vorzeitraum und Bucket-Laenge muessen dieselbe Datumsarithmetik benutzen wie
 * die Presets, sonst weicht der Vergleichszeitraum um einen Tag ab.
 */
export function isoFrom(date: Date): string {
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function parseIso(iso: string): Date {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year, month - 1, day);
}

/**
 * Preset -> konkreter Zeitraum, relativ zu heute.
 *
 * "Woche" beginnt am Montag (DIN 1355 / ISO 8601), nicht am Sonntag — die App
 * ist deutsch, und ein Wochenumsatz, der am Sonntag anfaengt, waere schlicht
 * eine andere Zahl als die im Kopf des Nutzers.
 */
export function resolveRange(range: RangeKey, today = todayIso()): { from: string; to: string } {
  const now = parseIso(today);

  switch (range) {
    case "today":
      return { from: today, to: today };

    case "week": {
      const weekday = (now.getDay() + 6) % 7; // Montag = 0
      const monday = new Date(now);
      monday.setDate(now.getDate() - weekday);
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      return { from: isoFrom(monday), to: isoFrom(sunday) };
    }

    case "month": {
      const first = new Date(now.getFullYear(), now.getMonth(), 1);
      const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return { from: isoFrom(first), to: isoFrom(last) };
    }

    case "year":
    case "custom":
      return {
        from: `${now.getFullYear()}-01-01`,
        to: `${now.getFullYear()}-12-31`,
      };
  }
}

// ---------------------------------------------------------------------------
// Parsen
// ---------------------------------------------------------------------------

type RawSearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Query-Parameter -> `InvoiceFilter`.
 *
 * Tolerant gegen alles, was in einer URL stehen kann: Unbekannte Werte fallen
 * auf den Default zurueck, statt einen Fehler zu erzeugen. Eine manipulierte
 * URL soll eine langweilige Liste zeigen und keinen Stacktrace — die
 * Mandantentrennung haengt ohnehin nicht am Filter, sondern an der RLS.
 */
export function parseInvoiceFilter(params: RawSearchParams, today = todayIso()): InvoiceFilter {
  const rawRange = first(params.range);
  const range: RangeKey =
    RANGE_KEYS.find((key) => key === rawRange) ?? DEFAULT_RANGE;

  const preset = resolveRange(range, today);

  let from = preset.from;
  let to = preset.to;

  if (range === "custom") {
    const rawFrom = first(params.from);
    const rawTo = first(params.to);
    if (rawFrom && ISO_DATE.test(rawFrom)) from = rawFrom;
    if (rawTo && ISO_DATE.test(rawTo)) to = rawTo;
    // Verdrehte Grenzen kommen vor, wenn jemand erst das Ende setzt. Tauschen
    // ist freundlicher als eine leere Liste ohne erkennbaren Grund.
    if (from > to) [from, to] = [to, from];
  }

  const rawStatus = params.status;
  const statusValues = Array.isArray(rawStatus)
    ? rawStatus
    : rawStatus
      ? rawStatus.split(",")
      : [];

  const statuses = STATUS_KEYS.filter((key) => statusValues.includes(key));

  const page = Number.parseInt(first(params.page) ?? "1", 10);

  return {
    range,
    from,
    to,
    statuses,
    search: (first(params.q) ?? "").trim().slice(0, SEARCH_MAX),
    page: Number.isFinite(page) && page > 0 ? Math.min(page, PAGE_MAX) : 1,
  };
}

// ---------------------------------------------------------------------------
// Serialisieren
// ---------------------------------------------------------------------------

/**
 * `InvoiceFilter` -> Query-String.
 *
 * Defaults werden weggelassen: `/rechnungen` und
 * `/rechnungen?range=year&page=1` sollen dieselbe URL sein, sonst sieht der
 * Nutzer nach dem ersten Klick eine Adresszeile voller Rauschen.
 */
export function filterToQuery(filter: InvoiceFilter): string {
  const params = new URLSearchParams();

  if (filter.range !== DEFAULT_RANGE) params.set("range", filter.range);
  if (filter.range === "custom") {
    params.set("from", filter.from);
    params.set("to", filter.to);
  }
  if (filter.statuses.length > 0) params.set("status", filter.statuses.join(","));
  if (filter.search !== "") params.set("q", filter.search);
  if (filter.page > 1) params.set("page", String(filter.page));

  const query = params.toString();
  return query === "" ? "" : `?${query}`;
}

/** Ist ueberhaupt etwas eingeschraenkt? Entscheidet, welcher Empty State greift. */
export function isFilterNarrowed(filter: InvoiceFilter): boolean {
  return (
    filter.range !== DEFAULT_RANGE ||
    filter.statuses.length > 0 ||
    filter.search !== ""
  );
}
