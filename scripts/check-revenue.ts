/**
 * Perioden, Vorzeitraum, Delta und Chart-Zuordnung (Spec 12, Validation).
 *
 *   npx tsx scripts/check-revenue.ts
 *
 * Geprueft wird ausschliesslich die Rechenlogik **ausserhalb** der Datenbank:
 * `lib/revenue/period.ts`, `lib/revenue/chart.ts` und der URL-Zustand in
 * `lib/revenue/view.ts`. Die Summen selbst entstehen in `revenue_series` /
 * `revenue_totals` und werden gegen echte Daten in
 * `supabase/tests/12-umsatz.test.sql` und `scripts/e2e-umsatz.ts` geprueft —
 * hier laeuft weder Datenbank noch Server.
 */

import {
  computeDelta,
  deriveBucket,
  formatDelta,
  isoWeek,
  periodLabel,
  periodLabelLong,
  previousWindow,
  windowLength,
} from "@/lib/revenue/period";
import { buildChartRows, hasNegative, hasRevenue } from "@/lib/revenue/chart";
import { parseRevenueView, revenueQuery } from "@/lib/revenue/view";
import type { RevenuePoint } from "@/lib/revenue/types";

let passed = 0;
let failed = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  OK    ${label}: ${JSON.stringify(actual)}`);
  } else {
    failed += 1;
    console.log(
      `  FEHLT ${label}: erwartet ${JSON.stringify(expected)}, war ${JSON.stringify(actual)}`,
    );
  }
}

const TODAY = "2026-08-01";

/**
 * Zwischen Betrag und Waehrungszeichen steht bei `de-DE` ein **geschuetztes**
 * Leerzeichen (U+00A0), kein normales. Es sieht identisch aus, ist es aber
 * nicht — ohne diese Konstante scheiterte der Vergleich hier an zwei optisch
 * gleichen Zeichenketten.
 */
const NBSP = "\u00a0";

// ---------------------------------------------------------------------------
console.log("\n=== Zeitraumlaenge (inklusive beider Grenzen) ===");
{
  check("ein Tag", windowLength({ from: "2026-08-01", to: "2026-08-01" }), 1);
  check("laufendes Jahr", windowLength({ from: "2026-01-01", to: "2026-12-31" }), 365);
  check("Schaltjahr", windowLength({ from: "2028-01-01", to: "2028-12-31" }), 366);
  // Am 29.03.2026 wird auf Sommerzeit gestellt: Der Maerz hat 743 statt 744
  // Stunden. Ueber Stundendifferenzen gerechnet kaeme hier 30 heraus.
  check("Maerz mit Zeitumstellung", windowLength({ from: "2026-03-01", to: "2026-03-31" }), 31);
  check("Oktober mit Zeitumstellung", windowLength({ from: "2026-10-01", to: "2026-10-31" }), 31);
}

// ---------------------------------------------------------------------------
console.log("\n=== Bucket-Ableitung: Grenzen 31/32 und 182/183 Tage ===");
{
  const cases: [string, string, number, string][] = [
    ["2026-01-01", "2026-01-31", 31, "day"],
    ["2026-01-01", "2026-02-01", 32, "week"],
    ["2026-01-01", "2026-07-01", 182, "week"],
    ["2026-01-01", "2026-07-02", 183, "month"],
    ["2026-01-01", "2027-02-04", 400, "month"],
  ];

  for (const [from, to, days, bucket] of cases) {
    // Die Laenge steht mit im Test: Ohne sie wuerde eine falsche
    // Datumsarithmetik den Bucket zufaellig richtig treffen.
    check(`${days} Tage`, [windowLength({ from, to }), deriveBucket({ from, to })], [days, bucket]);
  }

  check("ein Tag", deriveBucket({ from: TODAY, to: TODAY }), "day");
  check("laufendes Jahr", deriveBucket({ from: "2026-01-01", to: "2026-12-31" }), "month");
}

// ---------------------------------------------------------------------------
console.log("\n=== Vorzeitraum: unmittelbar davor, gleich lang ===");
{
  check("Jahr 2026", previousWindow({ from: "2026-01-01", to: "2026-12-31" }), {
    from: "2025-01-01",
    to: "2025-12-31",
  });
  check("Monat August", previousWindow({ from: "2026-08-01", to: "2026-08-31" }), {
    from: "2026-07-01",
    to: "2026-07-31",
  });
  // 17 freie Tage -> die 17 Tage davor, nicht "der Vormonat".
  check("freier Zeitraum (17 Tage)", previousWindow({ from: "2026-08-01", to: "2026-08-17" }), {
    from: "2026-07-15",
    to: "2026-07-31",
  });
  check("ein Tag", previousWindow({ from: "2026-08-01", to: "2026-08-01" }), {
    from: "2026-07-31",
    to: "2026-07-31",
  });
  check("ueber den Jahreswechsel", previousWindow({ from: "2026-01-05", to: "2026-01-11" }), {
    from: "2025-12-29",
    to: "2026-01-04",
  });

  // Die Laenge muss exakt stimmen, sonst waere das Delta ein Vergleich
  // ungleicher Fenster.
  for (const window of [
    { from: "2026-01-01", to: "2026-12-31" },
    { from: "2026-08-01", to: "2026-08-17" },
    { from: "2026-02-01", to: "2026-02-28" },
  ]) {
    check(
      `gleiche Laenge ${window.from}`,
      windowLength(previousWindow(window)),
      windowLength(window),
    );
  }
}

// ---------------------------------------------------------------------------
console.log("\n=== Kalenderwoche (ISO 8601 / DIN 1355) ===");
{
  // 01.01.2026 ist ein Donnerstag, gehoert also zur KW 1 — die am Montag
  // davor, im Dezember 2025, beginnt.
  check("01.01.2026 (Do)", isoWeek("2026-01-01"), 1);
  check("29.12.2025 (Mo)", isoWeek("2025-12-29"), 1);
  check("27.07.2026 (Mo)", isoWeek("2026-07-27"), 31);
  // Ein Jahr, das an einem Donnerstag beginnt, hat 53 Wochen.
  check("31.12.2026 (Do)", isoWeek("2026-12-31"), 53);
  check("01.01.2027 (Fr)", isoWeek("2027-01-01"), 53);
}

// ---------------------------------------------------------------------------
console.log("\n=== Beschriftung ===");
{
  check("Tag kurz", periodLabel("2026-08-01", "day"), "01.08.");
  check("Woche kurz", periodLabel("2026-07-27", "week"), "KW 31");
  check("Monat kurz", periodLabel("2026-03-01", "month"), "Mär");

  check("Tag lang", periodLabelLong("2026-08-01", "day"), "01.08.2026");
  check("Woche lang", periodLabelLong("2026-07-27", "week"), "KW 31 · ab 27.07.2026");
  check("Monat lang", periodLabelLong("2026-03-01", "month"), "März 2026");
}

// ---------------------------------------------------------------------------
console.log("\n=== Delta gegen den Vorzeitraum ===");
{
  check("Anstieg", computeDelta("1200.00", "1000.00"), 20);
  check("Rueckgang", computeDelta("750.00", "1000.00"), -25);
  check("unveraendert", computeDelta("1000.00", "1000.00"), 0);
  check("auf null gefallen", computeDelta("0", "1000.00"), -100);
  check("eine Nachkommastelle", computeDelta("1234.56", "1000.00"), 23.5);

  // Der Nullfall — die Stelle, an der Infinity/NaN entstuenden.
  check("Vorzeitraum 0", computeDelta("1000.00", "0"), null);
  check("beide 0", computeDelta("0", "0"), null);
  check("Vorzeitraum 0, Anzeige", formatDelta(computeDelta("1000.00", "0")), "—");

  // Negativer Vorzeitraum (Storno-Ueberhang): Der Nenner ist der Betrag,
  // sonst kippte das Vorzeichen und ein Anstieg saehe wie ein Absturz aus.
  check("negativer Vorzeitraum", computeDelta("100.00", "-200.00"), 150);

  check("Anzeige positiv", formatDelta(20), "+20,0 %");
  check("Anzeige negativ", formatDelta(-25), "-25,0 %");
  check("Anzeige null", formatDelta(0), "0,0 %");
}

// ---------------------------------------------------------------------------
console.log("\n=== Chart-Zeilen: Zuordnung ueber die Position ===");
{
  const point = (periodStart: string, net: string, count = 1): RevenuePoint => ({
    periodStart,
    count,
    net,
    tax: "0",
    gross: net,
  });

  const current = [
    point("2026-01-01", "1000.00"),
    point("2026-02-01", "0.00", 0),
    point("2026-03-01", "-500.00"),
  ];
  const previous = [point("2025-01-01", "800.00"), point("2025-02-01", "1200.00")];

  const rows = buildChartRows(current, previous, "month");

  check("eine Zeile je Periode", rows.length, 3);
  check("Achsenbeschriftung", rows.map((row) => row.label), ["Jan", "Feb", "Mär"]);
  check("Schluessel ist das Periodendatum", rows[0].key, "2026-01-01");
  check("Betrag formatiert", rows[0].netText, `1.000,00${NBSP}€`);
  check("Vorzeitraum aus derselben Position", rows[0].previousNetText, `800,00${NBSP}€`);
  check("Vorzeitraum benannt", rows[0].previousLabel, "Januar 2025");
  check("Differenz mit Vorzeichen", rows[0].diffText, `+200,00${NBSP}€`);
  check("Differenz negativ", rows[1].diffText, `-1.200,00${NBSP}€`);
  // Der Vorzeitraum hat hier eine Periode weniger — die dritte Zeile bleibt
  // leer statt falsch zugeordnet.
  check("fehlender Vorzeitraum", [rows[2].previousNet, rows[2].diffText], [null, null]);
  check("negative Periode bleibt negativ", rows[2].net, -500);

  check("Storno-Ueberhang erkannt", hasNegative(rows), true);
  check("kein Ueberhang", hasNegative(buildChartRows(previous, [], "month")), false);

  check("Umsatz vorhanden", hasRevenue(current), true);
  check("leerer Zeitraum", hasRevenue([point("2026-01-01", "0", 0)]), false);
  // Ein Storno-Paar summiert sich auf 0, ist aber kein leerer Zeitraum: Es gab
  // Rechnungen, sie heben sich nur auf.
  check("Summe 0 mit Rechnungen", hasRevenue([point("2026-01-01", "0.00", 2)]), true);
}

// ---------------------------------------------------------------------------
console.log("\n=== URL-Zustand: Zeitfilter geteilt, Vergleich eigen ===");
{
  const standard = parseRevenueView({}, TODAY);
  check("Default laufendes Jahr", [standard.filter.from, standard.filter.to], [
    "2026-01-01",
    "2026-12-31",
  ]);
  check("Vergleich ist an", standard.compare, true);
  check("Default ohne Parameter", revenueQuery(standard.filter, standard.compare), "");

  const off = parseRevenueView({ compare: "off" }, TODAY);
  check("Vergleich abgeschaltet", off.compare, false);
  check("Abschaltung in der URL", revenueQuery(off.filter, off.compare), "?compare=off");

  const month = parseRevenueView({ range: "month" }, TODAY);
  check("Preset uebernommen", [month.filter.from, month.filter.to], ["2026-08-01", "2026-08-31"]);
  check("Preset serialisiert", revenueQuery(month.filter, month.compare), "?range=month");

  const custom = parseRevenueView(
    { range: "custom", from: "2026-08-01", to: "2026-08-17" },
    TODAY,
  );
  check(
    "freier Zeitraum",
    revenueQuery(custom.filter, custom.compare),
    "?range=custom&from=2026-08-01&to=2026-08-17",
  );

  // Was nur die Liste kennt, faellt beim Uebergang weg — sonst traegt /umsatz
  // eine Suche und eine Seitenzahl mit, die es dort nicht gibt.
  const fromList = parseRevenueView(
    { range: "month", q: "Muster", status: "draft", page: "4" },
    TODAY,
  );
  check("Listen-Parameter fallen weg", revenueQuery(fromList.filter, fromList.compare), "?range=month");
}

// ---------------------------------------------------------------------------
console.log(`\n${failed === 0 ? "ALLES GRUEN" : "ROT"}: ${passed} ok, ${failed} fehlgeschlagen.`);
process.exit(failed === 0 ? 0 : 1);
