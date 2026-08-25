/**
 * Referenzfaelle fuer die Steuer-Engine (Spec 05, Validation).
 *
 * Die Sollwerte sind *von Hand* gerechnet und stehen als Konstanten im Skript —
 * nicht aus der Engine abgeleitet. Ein Test, der sein Soll aus dem Pruefling
 * zieht, prueft nichts.
 *
 *   npx tsx scripts/check-tax-engine.ts
 */

import { calculateTotals } from "@/lib/invoice/tax/engine";
import { parseGermanDecimal } from "@/lib/invoice/format";
import { invoiceDraftSchema, type InvoiceDraft } from "@/lib/invoice/draft/schema";
import { roundAmount, sum as sumDecimals, toDecimal } from "@/lib/invoice/money";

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

function draft(overrides: Partial<InvoiceDraft>): InvoiceDraft {
  return invoiceDraftSchema.parse({
    documentType: 380,
    currency: "EUR",
    issueDate: "2026-07-26",
    serviceDate: "2026-07-20",
    buyerReference: "04011000-1234512345-06",
    notes: null,
    // Kam mit Spec 08 (Storno) ins Schema und fehlte hier — das Skript brach
    // seither beim ersten `draft()` ab, ohne eine einzige Prüfung zu fahren.
    precedingInvoice: null,
    seller: {
      legalName: "Lieferant GmbH",
      addressLine1: "Lieferantenstraße 20",
      addressLine2: null,
      postalCode: "80333",
      city: "München",
      countryCode: "DE",
      vatId: "DE123456789",
      taxNumber: null,
      contactName: "Heinz Müller",
      contactPhone: "+49 89 1234567",
      contactEmail: "info@lieferant.de",
    },
    buyer: {
      name: "Kunden AG Mitte",
      addressLine1: "Kundenstraße 15",
      addressLine2: null,
      postalCode: "69876",
      city: "Frankfurt",
      countryCode: "DE",
      vatId: null,
      email: "einkauf@kunden-ag.de",
    },
    lines: [],
    smallBusiness: { active: false, note: null },
    ...overrides,
  });
}

function line(
  quantity: string,
  unitPrice: string,
  taxRate: string,
  taxCategory: "S" | "Z" | "E" = "S",
) {
  return {
    description: `Position ${quantity} x ${unitPrice}`,
    quantity,
    unitPrice,
    taxRate,
    taxCategory,
    unitCode: "C62",
  };
}

// ---------------------------------------------------------------------------
console.log("\n=== Fall 1 — einfache 19%-Rechnung ===");
// Handrechnung:
//   P1: 3 x 100,00 = 300,00
//   P2: 1 x 249,50 = 249,50
//   Netto            549,50
//   19 % davon       549,50 x 0,19 = 104,405  -> half-up -> 104,41
//   Brutto           653,91
{
  const t = calculateTotals(
    draft({ lines: [line("3", "100.00", "19"), line("1", "249.50", "19")] }),
  );
  check("BT-131 Positionen", t.lineNets, ["300.00", "249.50"]);
  check("BT-106 Netto", t.lineTotal, "549.50");
  check("Gruppen-Anzahl", t.groups.length, 1);
  check("BT-116 Basis", t.groups[0].taxableAmount, "549.50");
  check("BT-117 Steuer (549,50 x 19% = 104,405 -> 104,41)", t.groups[0].taxAmount, "104.41");
  check("BT-110 Steuer gesamt", t.taxTotal, "104.41");
  check("BT-112 Brutto", t.grandTotal, "653.91");
  check("BT-115 Zahlbetrag", t.duePayable, "653.91");
}

// ---------------------------------------------------------------------------
console.log("\n=== Fall 2 — gemischt 19 % und 7 % ===");
// Handrechnung:
//   19 %: 2 x 99,99 = 199,98 ; 1 x 0,01 = 0,01   -> Basis 199,99
//         199,99 x 0,19 = 37,9981 -> 38,00
//    7 %: 5 x 13,33 =  66,65                     -> Basis  66,65
//          66,65 x 0,07 =  4,6655 -> 4,67
//   Netto  199,99 + 66,65 = 266,64
//   Steuer  38,00 + 4,67  =  42,67
//   Brutto 266,64 + 42,67 = 309,31
{
  const t = calculateTotals(
    draft({
      lines: [
        line("2", "99.99", "19"),
        line("5", "13.33", "7"),
        line("1", "0.01", "19"),
      ],
    }),
  );
  check("BT-131 Positionen", t.lineNets, ["199.98", "66.65", "0.01"]);
  check("BT-106 Netto", t.lineTotal, "266.64");
  check("Gruppen-Anzahl", t.groups.length, 2);
  check("Reihenfolge (hoher Satz zuerst)", t.groups.map((g) => g.taxRate), [
    "19.00",
    "7.00",
  ]);
  check("BT-116 Basis 19 %", t.groups[0].taxableAmount, "199.99");
  check("BT-117 Steuer 19 % (37,9981 -> 38,00)", t.groups[0].taxAmount, "38.00");
  check("BT-116 Basis 7 %", t.groups[1].taxableAmount, "66.65");
  check("BT-117 Steuer 7 % (4,6655 -> 4,67)", t.groups[1].taxAmount, "4.67");
  check("BT-110 Steuer gesamt", t.taxTotal, "42.67");
  check("BT-112 Brutto", t.grandTotal, "309.31");
}

// ---------------------------------------------------------------------------
console.log("\n=== Fall 2b — Gruppenbildung ist nachweislich nicht positionsweise ===");
// Gegenprobe zur Kernregel aus rules/invoicing.md: "Steuergruppen werden pro
// Steuersatz aggregiert, nicht pro Position aufsummiert."
//
// 5 Positionen a 1 x 0,03 = 0,03 (netto), 19 %:
//   positionsweise: 0,03 x 0,19 = 0,0057 -> 0,01 je Position -> 5 x 0,01 = 0,05
//   gruppenweise:   Basis 0,15  x 0,19   = 0,0285            -> 0,03
// Die 2 Cent Unterschied sind der Grund, warum die Regel existiert. Nur der
// gruppenweise Wert ist EN-16931-konform (BR-CO-17 rechnet ueber BT-116).
{
  const t = calculateTotals(draft({ lines: Array.from({ length: 5 }, () => line("1", "0.03", "19")) }));

  const perLineSum = roundAmount(
    sumDecimals(t.lineNets.map((net) => roundAmount(toDecimal(net).times(19).dividedBy(100)))),
  );

  check("BT-116 Basis", t.groups[0].taxableAmount, "0.15");
  check("BT-117 gruppenweise (0,15 x 19% = 0,0285 -> 0,03)", t.groups[0].taxAmount, "0.03");
  check("positionsweise ergaebe (5 x 0,01)", perLineSum, "0.05");
  check("die beiden unterscheiden sich", perLineSum !== t.groups[0].taxAmount, true);
  check("die Engine nimmt den gruppenweisen Wert", t.taxTotal, "0.03");
}

// ---------------------------------------------------------------------------
console.log("\n=== Fall 3 — Kleinunternehmer (E / 0 %, guidelines 019a) ===");
// Handrechnung: 10 x 85,00 = 850,00 ; 0 % -> Steuer 0,00 ; Brutto 850,00
//
// Kategorie ist `E` (Exempt from VAT), nicht `Z` (Zero rated): BR-E-10 verlangt
// den Befreiungsgrund, BR-Z-10 verbietet ihn — und § 19 UStG schreibt den
// Hinweis vor. Vom KoSIT-Validator erzwungen, siehe guidelines 019a.
{
  const t = calculateTotals(
    draft({
      lines: [line("10", "85.00", "0", "E")],
      smallBusiness: {
        active: true,
        note: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
      },
    }),
  );
  check("BT-106 Netto", t.lineTotal, "850.00");
  check("BT-118 Kategorie", t.groups[0].taxCategory, "E");
  check("BT-119 Satz", t.groups[0].taxRate, "0.00");
  check("BT-117 Steuer", t.groups[0].taxAmount, "0.00");
  check("BT-110 Steuer gesamt", t.taxTotal, "0.00");
  check("BT-112 Brutto = Netto", t.grandTotal, "850.00");
  check(
    "BT-120 Befreiungsgrund",
    t.groups[0].exemptionReason,
    "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
  );
}

// ---------------------------------------------------------------------------
console.log("\n=== Fall 4 — keine Doppelrundung (Position -> Gruppe -> Summe) ===");
// 3 Positionen a 0,333 x 1 = 0,333 -> je 0,33 (BT-131)
// Basis = 0,99 (nicht 0,999!). 19 % davon = 0,1881 -> 0,19
// Waere zwischendurch nochmal gerundet oder mit ungerundeten 0,999 gerechnet,
// kaeme 0,19 vs. 0,19 — deshalb zusaetzlich die Basis selbst pruefen.
{
  const t = calculateTotals(
    draft({ lines: [line("1", "0.333", "19"), line("1", "0.333", "19"), line("1", "0.333", "19")] }),
  );
  check("BT-131 je Position (0,333 -> 0,33)", t.lineNets, ["0.33", "0.33", "0.33"]);
  check("BT-116 Basis = Summe der gerundeten Positionen (0,99, nicht 1,00)", t.groups[0].taxableAmount, "0.99");
  check("BT-117 Steuer (0,99 x 19% = 0,1881 -> 0,19)", t.groups[0].taxAmount, "0.19");
  check("BT-112 Brutto", t.grandTotal, "1.18");
}

// ---------------------------------------------------------------------------
console.log("\n=== Fall 5 — Rundungsmodus half-up an der Cent-Grenze ===");
// 1 x 0,125 -> exakt halber Cent. half-up muss 0,13 ergeben, nicht 0,12.
{
  const t = calculateTotals(draft({ lines: [line("1", "0.125", "19")] }));
  check("BT-131 (0,125 -> half-up -> 0,13)", t.lineNets, ["0.13"]);

  // Und dieselbe Grenze auf der Steuerzeile: Basis 50,00 bei 19 % ist 9,50 —
  // sauber. Basis 2,50 bei 19 % = 0,475 -> 0,48.
  const t2 = calculateTotals(draft({ lines: [line("1", "2.50", "19")] }));
  check("BT-117 (2,50 x 19% = 0,475 -> 0,48)", t2.groups[0].taxAmount, "0.48");
}

// ---------------------------------------------------------------------------
console.log("\n=== Fall 6 — deutsche Eingabe wird normalisiert ===");
{
  check("1.234,56", parseGermanDecimal("1.234,56"), "1234.56");
  check("1234,5", parseGermanDecimal("1234,5"), "1234.5");
  check("12.50 (Punkt ohne Komma bleibt Dezimaltrenner)", parseGermanDecimal("12.50"), "12.50");
  check("  42  ", parseGermanDecimal("  42  "), "42");
  check("leer", parseGermanDecimal("   "), "");
}

// ---------------------------------------------------------------------------
console.log("\n=== Fall 7 — Engine ist rein (gleiche Eingabe, gleiches Ergebnis) ===");
{
  const d = draft({ lines: [line("2", "99.99", "19"), line("5", "13.33", "7")] });
  const a = JSON.stringify(calculateTotals(d));
  const b = JSON.stringify(calculateTotals(d));
  check("zweiter Aufruf identisch", a === b, true);
  check("Draft unveraendert (keine Seiteneffekte)", d.lines.length, 2);
}

// ---------------------------------------------------------------------------
console.log(`\n=== Ergebnis: ${passed} grün, ${failed} rot ===\n`);
process.exit(failed === 0 ? 0 : 1);
