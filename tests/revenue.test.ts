import { describe, expect, test } from "vitest";

import { MAX_RANGE_DAYS, parseInvoiceFilter } from "@/lib/invoice/filters";
import {
  computeDelta,
  deriveBucket,
  formatDelta,
  previousWindow,
  windowLength,
} from "@/lib/revenue/period";

/**
 * Die Rechenlogik der Umsatz-Ansicht ausserhalb der Datenbank (Spec 12,
 * Review 03.09.2026, Befund S5).
 *
 * Die Spec verlangt die Bucket-Ableitung ausdruecklich unit-getestet, mit den
 * Grenzen 31/32 und 182/183 Tagen. Geprueft wurde sie bis hierher nur in
 * `scripts/check-revenue.ts` — einem Skript, das niemand aufruft, weil es
 * weder in `npm test` noch in der CI steht. Damit war die Zusicherung
 * vorhanden, aber ungeschuetzt: Eine verschobene Grenze waere erst aufgefallen,
 * wenn Chart und Tabelle verschiedene Perioden zeigen.
 *
 * Das Skript bleibt (es prueft zusaetzlich Beschriftungen, Kalenderwochen und
 * die Chart-Zuordnung gegen eine Beispielserie). Hier steht der Teil, dessen
 * Bruch unbemerkt bliebe.
 *
 * Betraege sind Strings — sie kommen als `numeric` aus SQL und werden nie in
 * Float gerechnet (`rules/invoicing.md`).
 */

const HEUTE = "2026-09-03";

describe("deriveBucket — die Grenzen der Koernung", () => {
  test.each([
    ["2026-01-01", "2026-01-31", 31, "day"],
    ["2026-01-01", "2026-02-01", 32, "week"],
    ["2026-01-01", "2026-07-01", 182, "week"],
    ["2026-01-01", "2026-07-02", 183, "month"],
    ["2026-01-01", "2027-02-04", 400, "month"],
  ] as const)("%s..%s sind %i Tage -> %s", (from, to, tage, bucket) => {
    expect(windowLength({ from, to })).toBe(tage);
    expect(deriveBucket({ from, to })).toBe(bucket);
  });

  test("ein einzelner Tag ist ein Tag, keine leere Achse", () => {
    expect(windowLength({ from: HEUTE, to: HEUTE })).toBe(1);
    expect(deriveBucket({ from: HEUTE, to: HEUTE })).toBe("day");
  });

  // Am 29.03.2026 wird auf Sommerzeit gestellt. Ueber lokale Zeitstempel
  // gerechnet haette der Maerz 743 statt 744 Stunden und damit 30,96 Tage.
  test("die Zeitumstellung verschiebt die Laenge nicht", () => {
    expect(windowLength({ from: "2026-03-01", to: "2026-03-31" })).toBe(31);
    expect(windowLength({ from: "2026-10-01", to: "2026-10-31" })).toBe(31);
  });

  test("der laengste erlaubte Zeitraum bleibt eine Monatsachse (Befund S1)", () => {
    const filter = parseInvoiceFilter(
      { range: "custom", from: "1900-01-01", to: "2026-12-31" },
      HEUTE,
    );

    expect(windowLength(filter)).toBe(MAX_RANGE_DAYS);
    expect(deriveBucket(filter)).toBe("month");
  });
});

describe("previousWindow — gleich lang, unmittelbar davor", () => {
  test.each([
    ["Jahr", "2026-01-01", "2026-12-31", "2025-01-01", "2025-12-31"],
    ["Monat", "2026-08-01", "2026-08-31", "2026-07-01", "2026-07-31"],
    ["ein Tag", "2026-08-01", "2026-08-01", "2026-07-31", "2026-07-31"],
  ])("%s", (_label, from, to, erwartetVon, erwartetBis) => {
    expect(previousWindow({ from, to })).toEqual({ from: erwartetVon, to: erwartetBis });
  });

  test("ein freier Zeitraum von 17 Tagen vergleicht gegen 17 Tage", () => {
    const fenster = { from: "2026-08-01", to: "2026-08-17" };
    const davor = previousWindow(fenster);

    expect(windowLength(davor)).toBe(windowLength(fenster));
    expect(davor).toEqual({ from: "2026-07-15", to: "2026-07-31" });
  });
});

describe("computeDelta — der Nullfall ist kein Prozentwert", () => {
  test("rechnet gegen den Vorzeitraum", () => {
    expect(computeDelta("8290.00", "6000.00")).toBe(38.2);
    expect(computeDelta("500.00", "1000.00")).toBe(-50);
  });

  test("ohne Bezugswert gibt es kein Delta — kein Infinity, kein NaN", () => {
    // "von 0 auf 1.000" ist keine Steigerung um unendlich Prozent, sondern ein
    // Anfang. Beide Sonderwerte waeren im DOM sichtbar.
    expect(computeDelta("1000.00", "0")).toBeNull();
    expect(computeDelta("0", "0")).toBeNull();
    expect(formatDelta(computeDelta("1000.00", "0"))).toBe("—");
  });

  test("ein negativer Vorzeitraum kippt das Vorzeichen nicht", () => {
    // Storno-Ueberhang im Vorzeitraum: Der Anstieg bleibt ein Plus, weil der
    // Nenner der Betrag ist.
    expect(computeDelta("100.00", "-200.00")).toBe(150);
  });

  test("formatiert deutsch, mit Vorzeichen auch im Plus", () => {
    expect(formatDelta(38.2)).toBe("+38,2 %");
    expect(formatDelta(-12.5)).toBe("-12,5 %");
    expect(formatDelta(0)).toBe("0,0 %");
  });
});
