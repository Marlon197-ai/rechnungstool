import { describe, expect, test } from "vitest";

import {
  DEFAULT_RANGE,
  PAGE_MAX,
  SEARCH_MAX,
  filterToQuery,
  parseInvoiceFilter,
  resolveRange,
} from "@/lib/invoice/filters";

/**
 * Der Filter-Zustand der Rechnungsliste (Spec 09, Review 28.08.2026).
 *
 * `parseInvoiceFilter` ist die Stelle, an der Query-Parameter — also fremde
 * Eingabe — zu Werten werden, die in zwei Abfragen gehen: in die Liste und in
 * `revenue_totals`. Die Datei prueft genau diese Grenze und nicht die
 * Darstellung: Was hier durchkommt, landet in einem ILIKE-Muster und in einem
 * OFFSET.
 *
 * Der Zeitraum wird mit festem „heute" geprueft — sonst waere der Test am
 * 31. Dezember ein anderer als am 1. Januar.
 */

const HEUTE = "2026-08-28";

describe("parseInvoiceFilter — die Grenzen gegen fremde Eingabe", () => {
  test("kappt den Suchbegriff auf SEARCH_MAX (Befund S2)", () => {
    const filter = parseInvoiceFilter({ q: "x".repeat(SEARCH_MAX + 500) }, HEUTE);

    expect(filter.search).toHaveLength(SEARCH_MAX);
  });

  test("trimmt vor dem Kappen — Leerraum verbraucht kein Budget", () => {
    const filter = parseInvoiceFilter({ q: `   ${"y".repeat(10)}   ` }, HEUTE);

    expect(filter.search).toBe("y".repeat(10));
  });

  test("deckelt die Seitenzahl auf PAGE_MAX (Befund S3)", () => {
    expect(parseInvoiceFilter({ page: "999999999" }, HEUTE).page).toBe(PAGE_MAX);
    expect(parseInvoiceFilter({ page: "2" }, HEUTE).page).toBe(2);
  });

  test.each([["0"], ["-3"], ["abc"], [""]])(
    "faellt bei page=%s auf die erste Seite zurueck",
    (roh) => {
      expect(parseInvoiceFilter({ page: roh }, HEUTE).page).toBe(1);
    },
  );

  test("nimmt nur bekannte Status-Schluessel an", () => {
    const filter = parseInvoiceFilter({ status: "draft,erfunden,storno" }, HEUTE);

    expect(filter.statuses).toEqual(["draft", "storno"]);
  });

  test("faellt bei unbekanntem Zeitraum auf den Default zurueck", () => {
    expect(parseInvoiceFilter({ range: "alles" }, HEUTE).range).toBe(DEFAULT_RANGE);
    expect(parseInvoiceFilter({}, HEUTE).range).toBe(DEFAULT_RANGE);
  });

  test("nimmt ein freies Datum nur im ISO-Format und dreht verdrehte Grenzen um", () => {
    const kaputt = parseInvoiceFilter({ range: "custom", from: "28.08.2026" }, HEUTE);
    expect(kaputt.from).toBe(resolveRange("custom", HEUTE).from);

    const verdreht = parseInvoiceFilter(
      { range: "custom", from: "2026-08-31", to: "2026-08-01" },
      HEUTE,
    );
    expect(verdreht.from).toBe("2026-08-01");
    expect(verdreht.to).toBe("2026-08-31");
  });

  // Ein Parameter kann in einer URL mehrfach stehen; dann liefert Next ein
  // Array. Ohne `first` ginge das Array in die Abfrage.
  test("nimmt bei mehrfach gesetztem Parameter den ersten Wert", () => {
    expect(parseInvoiceFilter({ q: ["eins", "zwei"] }, HEUTE).search).toBe("eins");
  });
});

describe("filterToQuery", () => {
  test("laesst Defaults weg — /rechnungen und ?range=year&page=1 sind dieselbe Adresse", () => {
    expect(filterToQuery(parseInvoiceFilter({}, HEUTE))).toBe("");
  });

  test("ist zum Parsen invers, soweit der Filter ihn traegt", () => {
    const roh = { range: "custom", from: "2026-01-05", to: "2026-02-05", status: "storno", q: "Muster, GmbH", page: "3" };
    const filter = parseInvoiceFilter(roh, HEUTE);
    const zurueck = parseInvoiceFilter(
      Object.fromEntries(new URLSearchParams(filterToQuery(filter).slice(1))),
      HEUTE,
    );

    expect(zurueck).toEqual(filter);
  });
});
