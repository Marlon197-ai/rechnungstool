/**
 * Adapter, Live-Vorschau und Readiness (Spec 05, Validation).
 *
 *   npx tsx scripts/check-adapter.ts
 *
 * Der wichtigste Fall hier ist "Live vs. Server": Die Vorschau im Browser und
 * die massgebliche Berechnung auf dem Server muessen zeichengleich dasselbe
 * liefern. Sie tun das nicht zufaellig, sondern weil beide dieselbe Engine
 * aufrufen — dieser Test haelt genau das fest.
 */

import { formToDraft, type FormInvoiceInput } from "@/lib/invoice/adapters/form";
import { invoiceDraftSchema } from "@/lib/invoice/draft/schema";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { previewTotals } from "@/lib/invoice/preview";
import { getProfileReadiness } from "@/lib/profile/readiness";
import type { Tables } from "@/lib/supabase/types";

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

function profile(overrides: Partial<Tables<"profiles">> = {}): Tables<"profiles"> {
  return {
    organization_id: "00000000-0000-0000-0000-000000000001",
    legal_name: "Lieferant GmbH",
    address_line1: "Lieferantenstraße 20",
    address_line2: null,
    postal_code: "80333",
    city: "München",
    country_code: "DE",
    vat_id: "DE123456789",
    tax_number: null,
    invoice_prefix: "RE",
    is_small_business: false,
    small_business_note: null,
    created_at: "2026-07-26T00:00:00Z",
    seller_contact_name: "Heinz Müller",
    seller_contact_phone: "+49 89 1234567",
    seller_contact_email: "info@lieferant.de",
    ...overrides,
  };
}

function formInput(overrides: Partial<FormInvoiceInput> = {}): FormInvoiceInput {
  return {
    issueDate: "2026-07-26",
    serviceDate: "2026-07-20",
    buyerReference: "04011000-1234512345-06",
    notes: "",
    buyerName: "Kunden AG Mitte",
    buyerAddressLine1: "Kundenstraße 15",
    buyerAddressLine2: "",
    buyerPostalCode: "69876",
    buyerCity: "Frankfurt",
    buyerCountryCode: "de",
    buyerVatId: "",
    buyerEmail: "einkauf@kunden-ag.de",
    outputMode: "erechnung",
    lines: [
      { description: "Beratung", quantity: "2", unitPrice: "99,99", taxRate: "19" },
      { description: "Broschüre", quantity: "5", unitPrice: "13,33", taxRate: "7" },
    ],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
console.log("\n=== Adapter: reine Normalisierung ===");
{
  const parsed = invoiceDraftSchema.safeParse(formToDraft(formInput(), profile()));
  if (!parsed.success) {
    failed += 1;
    console.log("  FEHLT Draft nicht valide:", parsed.error.issues);
  } else {
    const d = parsed.data;
    check("deutsche Beträge normalisiert", d.lines.map((l) => l.unitPrice), ["99.99", "13.33"]);
    check("Ländercode zu Großbuchstaben", d.buyer.countryCode, "DE");
    check("leere Felder zu null", d.notes, null);
    check("Mengeneinheit vorbelegt", d.lines[0].unitCode, "C62");
    check("documentType 380", d.documentType, 380);
    check("Währung EUR", d.currency, "EUR");
    check("Verkäufer live aus dem Profil", d.seller.legalName, "Lieferant GmbH");
    check("Verkäufer-Kontakt übernommen", d.seller.contactEmail, "info@lieferant.de");

    // Der Adapter rechnet nicht: im Draft steht kein einziger Summenwert.
    check(
      "Draft enthält keine Summen",
      Object.keys(d).filter((k) => /total|sum|amount/i.test(k)),
      [],
    );
  }
}

// ---------------------------------------------------------------------------
console.log("\n=== Kleinunternehmer wird erzwungen, nicht vom Formular übernommen ===");
{
  // Das Formular schickt 19 % — ein manipulierter POST koennte das tun.
  const input = formInput({
    lines: [{ description: "Leistung", quantity: "10", unitPrice: "85,00", taxRate: "19" }],
  });

  const parsed = invoiceDraftSchema.safeParse(
    formToDraft(
      input,
      profile({
        is_small_business: true,
        small_business_note: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
      }),
    ),
  );

  if (!parsed.success) {
    failed += 1;
    console.log("  FEHLT Draft nicht valide:", parsed.error.issues);
  } else {
    const d = parsed.data;
    check("Steuersatz auf 0 gezwungen (Formular sagte 19)", d.lines[0].taxRate, "0");
    // guidelines 019a: `E`, nicht `Z` — BR-Z-10 verbietet bei `Z` den
    // Befreiungsgrund, den § 19 UStG gerade verlangt.
    check("Kategorie auf E gezwungen", d.lines[0].taxCategory, "E");
    check("§19-Hinweis im Draft", d.smallBusiness.note !== null, true);

    const totals = calculateTotals(d);
    check("kein USt-Ausweis", totals.taxTotal, "0.00");
    check("Brutto = Netto", totals.grandTotal, totals.lineTotal);
    check("Befreiungsgrund gesetzt (BT-120)", totals.groups[0].exemptionReason !== null, true);
  }
}

// ---------------------------------------------------------------------------
console.log("\n=== Live-Vorschau (Client) == Server-Berechnung ===");
{
  const cases: Array<[string, FormInvoiceInput, Tables<"profiles">]> = [
    ["19 % einfach", formInput({ lines: [{ description: "A", quantity: "3", unitPrice: "100,00", taxRate: "19" }] }), profile()],
    ["gemischt 19/7", formInput(), profile()],
    [
      "Kleinunternehmer",
      formInput({ lines: [{ description: "A", quantity: "10", unitPrice: "85,00", taxRate: "19" }] }),
      profile({ is_small_business: true, small_business_note: "§ 19 UStG" }),
    ],
    [
      "krumme Beträge",
      formInput({
        lines: [
          { description: "A", quantity: "1", unitPrice: "0,333", taxRate: "19" },
          { description: "B", quantity: "7", unitPrice: "1,115", taxRate: "7" },
          { description: "C", quantity: "3", unitPrice: "19,99", taxRate: "19" },
        ],
      }),
      profile(),
    ],
  ];

  for (const [label, input, prof] of cases) {
    const parsed = invoiceDraftSchema.safeParse(formToDraft(input, prof));
    if (!parsed.success) {
      failed += 1;
      console.log(`  FEHLT ${label}: Draft nicht valide`);
      continue;
    }

    const server = calculateTotals(parsed.data);
    const client = previewTotals(input.lines, {
      active: prof.is_small_business,
      note: prof.small_business_note,
    }).totals;

    check(
      `${label} — identisch (Brutto ${server.grandTotal})`,
      JSON.stringify(client) === JSON.stringify(server),
      true,
    );
  }
}

// ---------------------------------------------------------------------------
console.log("\n=== Vorschau überspringt unvollständige Zeilen, statt zu werfen ===");
{
  const preview = previewTotals(
    [
      { description: "Fertig", quantity: "2", unitPrice: "50,00", taxRate: "19" },
      { description: "Noch nicht", quantity: "", unitPrice: "", taxRate: "19" },
      { description: "Tippfehler", quantity: "1", unitPrice: "abc", taxRate: "19" },
    ],
    { active: false, note: null },
  );

  check("übersprungene Zeilen gemeldet", preview.skipped, [1, 2]);
  check("gültige Zeile zählt trotzdem", preview.totals.lineTotal, "100.00");
  check("Steuer auf den gültigen Teil", preview.totals.taxTotal, "19.00");
}

// ---------------------------------------------------------------------------
console.log("\n=== Validierung greift bei fehlenden Pflichtangaben ===");
{
  const noBuyer = invoiceDraftSchema.safeParse(
    formToDraft(formInput({ buyerName: "  " }), profile()),
  );
  check("leerer Empfängername abgelehnt", noBuyer.success, false);

  const noLines = invoiceDraftSchema.safeParse(
    formToDraft(formInput({ lines: [] }), profile()),
  );
  check("Rechnung ohne Position abgelehnt", noLines.success, false);

  const badAmount = invoiceDraftSchema.safeParse(
    formToDraft(
      formInput({ lines: [{ description: "A", quantity: "1", unitPrice: "keine Zahl", taxRate: "19" }] }),
      profile(),
    ),
  );
  check("unlesbarer Betrag abgelehnt", badAmount.success, false);

  const badDate = invoiceDraftSchema.safeParse(
    formToDraft(formInput({ issueDate: "26.07.2026" }), profile()),
  );
  check("falsches Datumsformat abgelehnt", badDate.success, false);
}

// ---------------------------------------------------------------------------
console.log("\n=== Readiness-Gate: unvollständiges Profil sperrt den Entwurf nicht ===");
{
  const incomplete = profile({ seller_contact_phone: null, city: null });
  const readiness = getProfileReadiness(incomplete);

  check("Profil nicht bereit", readiness.ready, false);
  check("fehlende Felder benannt", readiness.missing.map((m) => m.key), ["city", "seller_contact_phone"]);

  // Entscheidend: der Entwurf ist trotzdem baubar und valide.
  const parsed = invoiceDraftSchema.safeParse(formToDraft(formInput(), incomplete));
  check("Entwurf trotzdem valide (weiches Gate)", parsed.success, true);
}

console.log(`\n=== Ergebnis: ${passed} grün, ${failed} rot ===\n`);
process.exit(failed === 0 ? 0 : 1);
