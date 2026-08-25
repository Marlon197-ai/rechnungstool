/**
 * Filter-Zustand und Export-Namen (Spec 09, Validation).
 *
 *   npx tsx scripts/check-filters.ts
 *
 * Beide geprueften Module sind bewusst frei von Framework und Datenbank
 * (`lib/invoice/filters.ts`, `lib/invoice/artifacts.ts`) — genau deshalb sind
 * sie hier ohne laufende App pruefbar. Der Rest von 09 (RLS, Kennzahlen,
 * Downloads) braucht Datenbank bzw. Server und steht in
 * `supabase/tests/09-liste-export.test.sql` und `scripts/e2e-liste-export.ts`.
 */

import {
  DEFAULT_RANGE,
  filterToQuery,
  isFilterNarrowed,
  parseInvoiceFilter,
  resolveRange,
  type InvoiceFilter,
} from "@/lib/invoice/filters";
import { artifactFileName, isArtifactFormat, zipFileName } from "@/lib/invoice/artifacts";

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

// Fester Bezugstag statt `new Date()` — sonst waere dieser Test am
// Jahreswechsel rot, ohne dass sich Code geaendert haette.
const TODAY = "2026-07-29"; // ein Mittwoch

// ---------------------------------------------------------------------------
console.log("\n=== Zeit-Presets ===");
{
  check("Heute", resolveRange("today", TODAY), { from: "2026-07-29", to: "2026-07-29" });
  // DIN 1355 / ISO 8601: die Woche beginnt am Montag, nicht am Sonntag.
  check("Woche (Mo–So)", resolveRange("week", TODAY), { from: "2026-07-27", to: "2026-08-02" });
  check("Monat", resolveRange("month", TODAY), { from: "2026-07-01", to: "2026-07-31" });
  check("Jahr", resolveRange("year", TODAY), { from: "2026-01-01", to: "2026-12-31" });

  // Monatsende ueber die Jahresgrenze und im Schaltjahr — die haeufigsten
  // Stellen, an denen Datumsarithmetik danebengreift.
  check("Monat Dezember", resolveRange("month", "2026-12-15"), {
    from: "2026-12-01",
    to: "2026-12-31",
  });
  check("Monat Februar (Schaltjahr)", resolveRange("month", "2028-02-10"), {
    from: "2028-02-01",
    to: "2028-02-29",
  });
  check("Woche ueber den Monatswechsel", resolveRange("week", "2026-08-02"), {
    from: "2026-07-27",
    to: "2026-08-02",
  });
}

// ---------------------------------------------------------------------------
console.log("\n=== Default: laufendes Jahr, neueste zuerst, Seite 1 ===");
{
  const filter = parseInvoiceFilter({}, TODAY);
  check("Range", filter.range, DEFAULT_RANGE);
  check("Zeitraum", [filter.from, filter.to], ["2026-01-01", "2026-12-31"]);
  check("keine Statuseinschraenkung", filter.statuses, []);
  check("keine Suche", filter.search, "");
  check("Seite 1", filter.page, 1);
  check("nicht eingeschraenkt", isFilterNarrowed(filter), false);
}

// ---------------------------------------------------------------------------
console.log("\n=== Parsen ist tolerant, nie werfend ===");
{
  check("unbekannter Range faellt auf Default", parseInvoiceFilter({ range: "quartal" }, TODAY).range, "year");
  check(
    "unbekannter Status wird verworfen",
    parseInvoiceFilter({ status: "draft,haxx,storno" }, TODAY).statuses,
    ["draft", "storno"],
  );
  check("Seite 0 wird zu 1", parseInvoiceFilter({ page: "0" }, TODAY).page, 1);
  check("Seite -3 wird zu 1", parseInvoiceFilter({ page: "-3" }, TODAY).page, 1);
  check("Seite 'abc' wird zu 1", parseInvoiceFilter({ page: "abc" }, TODAY).page, 1);
  check("Suche wird getrimmt", parseInvoiceFilter({ q: "  Muster  " }, TODAY).search, "Muster");

  // Ein Array kommt vor, wenn ein Parameter mehrfach in der URL steht.
  check("mehrfacher Parameter: erster gewinnt", parseInvoiceFilter({ q: ["a", "b"] }, TODAY).search, "a");

  const status = parseInvoiceFilter({ status: ["storno", "draft"] }, TODAY).statuses;
  check("Status als Array", status, ["draft", "storno"]);
}

// ---------------------------------------------------------------------------
console.log("\n=== Freier Zeitraum ===");
{
  const custom = parseInvoiceFilter(
    { range: "custom", from: "2026-04-01", to: "2026-04-30" },
    TODAY,
  );
  check("uebernommen", [custom.from, custom.to], ["2026-04-01", "2026-04-30"]);

  // Wer erst das Ende setzt, dreht die Grenzen. Tauschen ist freundlicher als
  // eine leere Liste ohne erkennbaren Grund.
  const swapped = parseInvoiceFilter(
    { range: "custom", from: "2026-09-30", to: "2026-09-01" },
    TODAY,
  );
  check("verdrehte Grenzen getauscht", [swapped.from, swapped.to], ["2026-09-01", "2026-09-30"]);

  const garbage = parseInvoiceFilter({ range: "custom", from: "gestern", to: "31.12.2026" }, TODAY);
  check("Unsinn faellt auf das Jahr zurueck", [garbage.from, garbage.to], ["2026-01-01", "2026-12-31"]);
}

// ---------------------------------------------------------------------------
console.log("\n=== Serialisieren: Defaults erzeugen keine Query ===");
{
  check("Default ist die nackte URL", filterToQuery(parseInvoiceFilter({}, TODAY)), "");

  const filter: InvoiceFilter = {
    ...parseInvoiceFilter({}, TODAY),
    statuses: ["draft", "storno"],
    search: "Muster & Co",
    page: 3,
  };
  check(
    "Query vollstaendig",
    filterToQuery(filter),
    "?status=draft%2Cstorno&q=Muster+%26+Co&page=3",
  );

  // Round-Trip: was serialisiert wurde, muss unveraendert zurueckkommen.
  const roundTrip = parseInvoiceFilter(
    Object.fromEntries(new URLSearchParams(filterToQuery(filter).slice(1))),
    TODAY,
  );
  check("Round-Trip stabil", roundTrip, filter);

  const customFilter: InvoiceFilter = {
    range: "custom",
    from: "2026-02-01",
    to: "2026-02-28",
    statuses: [],
    search: "",
    page: 1,
  };
  check(
    "custom fuehrt beide Grenzen mit",
    filterToQuery(customFilter),
    "?range=custom&from=2026-02-01&to=2026-02-28",
  );
  check(
    "custom Round-Trip",
    parseInvoiceFilter(
      Object.fromEntries(new URLSearchParams(filterToQuery(customFilter).slice(1))),
      TODAY,
    ),
    customFilter,
  );
}

// ---------------------------------------------------------------------------
console.log("\n=== Welcher Empty State greift ===");
{
  check("Default nicht eingeschraenkt", isFilterNarrowed(parseInvoiceFilter({}, TODAY)), false);
  check("Suche schraenkt ein", isFilterNarrowed(parseInvoiceFilter({ q: "x" }, TODAY)), true);
  check("Status schraenkt ein", isFilterNarrowed(parseInvoiceFilter({ status: "draft" }, TODAY)), true);
  check("Monat schraenkt ein", isFilterNarrowed(parseInvoiceFilter({ range: "month" }, TODAY)), true);
}

// ---------------------------------------------------------------------------
console.log("\n=== Dateinamen ===");
{
  check("PDF", artifactFileName("RE-2026-0001", "zugferd"), "RE-2026-0001.pdf");
  check("XML", artifactFileName("RE-2026-0001", "xrechnung"), "RE-2026-0001.xml");
  check("ohne Nummer", artifactFileName(null, "zugferd"), "rechnung.pdf");

  // Das Praefix ist pro Mandant einstellbar und damit beeinflusst. Nichts
  // davon darf ungefiltert in einen Content-Disposition-Header oder einen
  // Pfad im Archiv geraten.
  check("Pfadtrenner entschaerft", artifactFileName("RE/2026/0001", "zugferd"), "RE-2026-0001.pdf");
  check(
    "Traversal entschaerft",
    artifactFileName("../../etc/passwd", "xrechnung"),
    "..-..-etc-passwd.xml",
  );
  check('Anfuehrungszeichen entschaerft', artifactFileName('RE"2026', "zugferd"), "RE-2026.pdf");
  check("Zeilenumbruch entschaerft", artifactFileName("RE\r\n2026", "zugferd"), "RE--2026.pdf");
  check("Umlaute entschaerft", artifactFileName("RÄ-2026-0001", "zugferd"), "R--2026-0001.pdf");

  check("Archivname", zipFileName("2026-07-29"), "rechnungen-2026-07-29.zip");

  check("Format erkannt", isArtifactFormat("zugferd"), true);
  check("Format erkannt", isArtifactFormat("xrechnung"), true);
  check("Unbekanntes Format abgelehnt", isArtifactFormat("ubl"), false);
  check("Nicht-String abgelehnt", isArtifactFormat(42), false);
}

console.log(`\n=== Ergebnis: ${passed} grün, ${failed} rot ===\n`);
process.exit(failed === 0 ? 0 : 1);
