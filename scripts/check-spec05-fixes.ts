/**
 * Die Befunde aus dem Spec-05-Review vom 03.08.2026, als Regressionsschutz.
 *
 *   npx tsx scripts/check-spec05-fixes.ts
 *
 * Jeder Fall hier ist einmal durchgegangen. Sie stehen nicht bei den anderen
 * Check-Skripten, weil sie keine Eigenschaft *eines* Moduls pruefen, sondern
 * jeweils die Naht zwischen zweien: Validierung gegen Datenbankgrenze,
 * gespeicherte Zeile gegen erzeugten Beleg, Formularrohwerte gegen Draft.
 */

import { invoiceDraftSchema } from "@/lib/invoice/draft/schema";
import { formToDraft, formDataToInput } from "@/lib/invoice/adapters/form";
import { storedToDraft } from "@/lib/invoice/finalize";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import type { Tables } from "@/lib/supabase/types";

let passed = 0;
let failed = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed += 1;
    console.log(`  OK    ${label}: ${JSON.stringify(actual)}`);
  } else {
    failed += 1;
    console.log(
      `  FEHLT ${label}: erwartet ${JSON.stringify(expected)}, war ${JSON.stringify(actual)}`,
    );
  }
}

const ORG = "00000000-0000-0000-0000-000000000001";

function profile(over: Partial<Tables<"profiles">> = {}): Tables<"profiles"> {
  return {
    organization_id: ORG,
    legal_name: "Muster GmbH",
    address_line1: "Musterweg 1",
    address_line2: null,
    postal_code: "10115",
    city: "Berlin",
    country_code: "DE",
    vat_id: "DE123456789",
    tax_number: null,
    invoice_prefix: "RE",
    is_small_business: false,
    small_business_note: null,
    seller_contact_name: "Alex Muster",
    seller_contact_phone: "+49 30 123456",
    seller_contact_email: "kontakt@muster.de",
    created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

function formInput(over: Record<string, unknown> = {}) {
  return {
    issueDate: "2026-08-03",
    serviceDate: "",
    buyerReference: "",
    notes: "",
    buyerName: "Kunden AG",
    buyerAddressLine1: "Kundenweg 2",
    buyerAddressLine2: "",
    buyerPostalCode: "20095",
    buyerCity: "Hamburg",
    buyerCountryCode: "DE",
    buyerVatId: "",
    buyerEmail: "rechnung@kunden.ag",
    lines: [{ description: "Beratung", quantity: "10", unitPrice: "100", taxRate: "19" }],
    ...over,
  };
}

function parse(over: Record<string, unknown> = {}, prof = profile()) {
  return invoiceDraftSchema.safeParse(formToDraft(formInput(over) as never, prof));
}

/** Eine gespeicherte Rechnungszeile, wie `invoiceRow` sie schreibt. */
function invoiceRowFor(smallBusiness: boolean): Tables<"invoices"> {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    organization_id: ORG,
    status: "draft",
    document_type: 380,
    number: null,
    issue_date: "2026-08-03",
    service_date: null,
    currency: "EUR",
    buyer_reference: null,
    buyer_name: "Kunden AG",
    buyer_address_line1: "Kundenweg 2",
    buyer_address_line2: null,
    buyer_postal_code: "20095",
    buyer_city: "Hamburg",
    buyer_country_code: "DE",
    buyer_vat_id: null,
    buyer_email: "rechnung@kunden.ag",
    notes: null,
    seller_snapshot: null,
    tax_breakdown: [],
    total_net: 1000 as unknown as number,
    total_tax: 0 as unknown as number,
    total_gross: 1000 as unknown as number,
    is_small_business: smallBusiness,
    small_business_note: smallBusiness ? "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet." : null,
    output_mode: "erechnung",
    quote_id: null,
    spec_version: null,
    cancels_invoice_id: null,
    cancelled_at: null,
    cancelled_by_invoice_id: null,
    replaces_invoice_id: null,
    artifact_pdf_path: null,
    artifact_xml_path: null,
    created_at: "2026-08-03T08:00:00Z",
    finalized_at: null,
  };
}

function itemRowFor(taxCategory: string, taxRate: number): Tables<"invoice_items"> {
  return {
    id: "22222222-2222-2222-2222-222222222222",
    invoice_id: "11111111-1111-1111-1111-111111111111",
    position: 1,
    description: "Beratung",
    quantity: 10 as unknown as number,
    unit_price: 100 as unknown as number,
    tax_rate: taxRate as unknown as number,
    tax_category: taxCategory,
    unit_code: "C62",
    line_net: 1000 as unknown as number,
    created_at: "2026-08-03T08:00:00Z",
  };
}

// ---------------------------------------------------------------------------
console.log("\n=== Steuersatz und Beträge haben Grenzen (Review 1/3) ===");
check("Satz 999 % abgewiesen", parse({ lines: [{ description: "X", quantity: "1", unitPrice: "100", taxRate: "999" }] }).success, false);
check("negativer Satz abgewiesen", parse({ lines: [{ description: "X", quantity: "1", unitPrice: "100", taxRate: "-19" }] }).success, false);
check("Kategorie S mit 0 % abgewiesen (BR-S-05)", parse({ lines: [{ description: "X", quantity: "1", unitPrice: "100", taxRate: "0" }] }).success, false);
check("negativer Einzelpreis abgewiesen (BR-27)", parse({ lines: [{ description: "X", quantity: "1", unitPrice: "-100", taxRate: "19" }] }).success, false);
check("negative Menge auf Rechnung abgewiesen", parse({ lines: [{ description: "X", quantity: "-5", unitPrice: "100", taxRate: "19" }] }).success, false);
check("Betrag über der Spaltengrenze abgewiesen", parse({ lines: [{ description: "X", quantity: "1", unitPrice: "9999999999999", taxRate: "19" }] }).success, false);
check("ermäßigter Satz 7 % weiterhin gültig", parse({ lines: [{ description: "X", quantity: "1", unitPrice: "100", taxRate: "7" }] }).success, true);

console.log("\n=== Datum, Land, E-Mail, Längen (Review 2/3) ===");
check("31. Februar abgewiesen", parse({ issueDate: "2026-02-31" }).success, false);
check("29.02. im Nicht-Schaltjahr abgewiesen", parse({ issueDate: "2025-02-29" }).success, false);
// Innerhalb des Rechnungsdatum-Fensters (heute -10/+1 Jahre) — sonst greift die
// Bereichsgrenze und die Schaltjahrlogik käme gar nicht zum Zug.
check("29.02. im Schaltjahr gültig", parse({ issueDate: "2024-02-29" }).success, true);
check("Jahr 9999 abgewiesen", parse({ issueDate: "9999-12-31" }).success, false);
check("Ländercode '!!' abgewiesen", parse({ buyerCountryCode: "!!" }).success, false);
check("Ländercode '12' abgewiesen", parse({ buyerCountryCode: "12" }).success, false);
check("Ländercode 'at' wird normalisiert", parse({ buyerCountryCode: "at" }).success, true);
check("unbrauchbare E-Mail abgewiesen", parse({ buyerEmail: "kein-email" }).success, false);
check("Bemerkung mit 200.000 Zeichen abgewiesen", parse({ notes: "A".repeat(200000) }).success, false);
check("Beschreibung mit 100.000 Zeichen abgewiesen", parse({ lines: [{ description: "B".repeat(100000), quantity: "1", unitPrice: "1", taxRate: "19" }] }).success, false);
check(
  "20.000 Positionen abgewiesen",
  parse({ lines: Array.from({ length: 20000 }, () => ({ description: "X", quantity: "1", unitPrice: "1", taxRate: "19" })) }).success,
  false,
);

console.log("\n=== Kleinunternehmer-Status hängt am Beleg, nicht am Profil (Review 3/3) ===");
{
  // Beleg wurde als §19-Rechnung angelegt, das Profil steht heute auf regelbesteuert.
  const draft = storedToDraft(invoiceRowFor(true), [itemRowFor("E", 0)], profile({ is_small_business: false }));
  check("Status kommt aus der Zeile", draft.smallBusiness.active, true);
  check("Befreiungsgrund bleibt erhalten (BR-E-10)", Boolean(draft.smallBusiness.note), true);
  check("Befreiungsgrund landet in der Steuergruppe", calculateTotals(draft).groups[0].exemptionReason !== null, true);
}
{
  // Umgekehrt: regelbesteuert angelegt, Profil steht heute auf §19.
  const draft = storedToDraft(invoiceRowFor(false), [itemRowFor("S", 19)], profile({ is_small_business: true, small_business_note: "§ 19" }));
  check("kein nachträglicher §19-Status", draft.smallBusiness.active, false);
  check("Umsatzsteuer bleibt ausgewiesen", calculateTotals(draft).taxTotal, "190.00");
}

console.log("\n=== Angefangene Positionszeilen verschwinden nicht mehr still ===");
{
  const fd = new FormData();
  fd.set("issueDate", "2026-08-03");
  fd.set("buyerName", "Kunden AG");
  for (const [i, line] of [
    { description: "Echt", quantity: "1", unitPrice: "100", taxRate: "19" },
    // nur die Menge angefasst — vorher fiel diese Zeile kommentarlos weg
    { description: "", quantity: "7", unitPrice: "", taxRate: "19" },
    // voellig unberuehrt, so wie der Editor sie anlegt
    { description: "", quantity: "1", unitPrice: "", taxRate: "19" },
  ].entries()) {
    for (const [key, value] of Object.entries(line)) fd.set(`lines[${i}].${key}`, value);
  }

  const input = formDataToInput(fd);
  check("angefasste Zeile bleibt erhalten", input.lines.length, 2);
  check("unberührte Zeile fällt weg", input.lines.some((l) => l.quantity === "7"), true);

  const parsed = invoiceDraftSchema.safeParse(formToDraft(input, profile()));
  check("halbe Zeile ergibt Feldfehler statt stiller Löschung", parsed.success, false);
  if (!parsed.success) {
    check(
      "Fehler zeigt auf die Position",
      parsed.error.issues.some((i) => i.path[0] === "lines" && i.path[1] === 1),
      true,
    );
  }
}

console.log(`\n=== Ergebnis: ${passed} grün, ${failed} rot ===\n`);
process.exit(failed === 0 ? 0 : 1);
