/**
 * Verifikation des Storno-Belegs (Spec 08).
 *
 *   npx tsx scripts/check-storno.ts
 *
 * Prueft zwei Dinge, die sonst nur behauptet waeren:
 *
 *  1. **Betragsspiegel** — jeder Betrag des Storno ist auf den Cent die
 *     Negation des Originals: Positions-Netto, Gruppenbasis, Gruppensteuer und
 *     alle Summen der BG-22.
 *  2. **Normative Gueltigkeit** — der Gegenbeleg mit negativen Betraegen laeuft
 *     durch dieselben drei Pruefungen wie eine regulaere Rechnung
 *     (KoSIT XRechnung, KoSIT ZUGFeRD-XML, veraPDF PDF/A-3b).
 *
 * Arbeitet auf denselben Fixtures wie `npm run gate` — kein zweiter Satz
 * Wahrheiten.
 */

import { FIXTURES } from "@/lib/invoice/generate/fixtures";
import { buildStornoDraft, parseStornoReason, STORNO_REASON_MAX } from "@/lib/invoice/storno";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { serializeCii } from "@/lib/invoice/generate/cii/serialize";
import { generateInvoicePdf } from "@/lib/invoice/generate/pdf/build";
import { assertValidatorReady, getValidator } from "@/lib/validation";
import type { InvoiceDraft } from "@/lib/invoice/draft/schema";
import type { Tables } from "@/lib/supabase/types";

const ORIGINAL_NUMBER = "RE-2026-0001";
const STORNO_NUMBER = "RE-2026-0002";
const STORNO_DATE = "2026-07-27";

/**
 * Fixture -> so, wie die Zeilen nach dem Finalisieren in der Datenbank stehen.
 *
 * Der Storno-Builder liest ausschliesslich die Zeile, nicht den Draft — deshalb
 * wird hier der Umweg ueber die Zeile bewusst gegangen und nicht abgekuerzt.
 */
function asStoredInvoice(draft: InvoiceDraft): {
  invoice: Tables<"invoices">;
  items: Tables<"invoice_items">[];
} {
  const totals = calculateTotals(draft);

  const invoice = {
    id: "00000000-0000-0000-0000-000000000001",
    organization_id: "00000000-0000-0000-0000-0000000000aa",
    status: "finalized",
    document_type: 380,
    number: ORIGINAL_NUMBER,
    issue_date: draft.issueDate,
    service_date: draft.serviceDate,
    currency: draft.currency,
    buyer_reference: draft.buyerReference,
    notes: draft.notes,
    buyer_name: draft.buyer.name,
    buyer_address_line1: draft.buyer.addressLine1,
    buyer_address_line2: draft.buyer.addressLine2,
    buyer_postal_code: draft.buyer.postalCode,
    buyer_city: draft.buyer.city,
    buyer_country_code: draft.buyer.countryCode,
    buyer_vat_id: draft.buyer.vatId,
    buyer_email: draft.buyer.email,
    seller_snapshot: draft.seller,
    tax_breakdown: totals.groups,
    total_net: Number(totals.taxBasisTotal),
    total_tax: Number(totals.taxTotal),
    total_gross: Number(totals.grandTotal),
    // Die beiden § 19-Spalten gehoeren zur Zeile — `is_small_business` ist in
    // der Datenbank NOT NULL mit Default `false`, eine echte Zeile traegt sie
    // also immer. Bis zum Review am 23.08.2026 fehlten sie hier, weil der
    // Storno-Builder den Zustand aus `tax_breakdown` zurueckrechnete (Befund
    // N2); seit er die Spalten liest, waere ihr Fehlen genau die Luecke, die
    // dieses Skript zudecken wuerde.
    is_small_business: draft.smallBusiness.active,
    small_business_note: draft.smallBusiness.note,
    output_mode: draft.outputMode,
  } as unknown as Tables<"invoices">;

  const items = draft.lines.map((line, index) => ({
    id: `00000000-0000-0000-0000-00000000010${index}`,
    invoice_id: invoice.id,
    position: index + 1,
    description: line.description,
    quantity: Number(line.quantity),
    unit_price: Number(line.unitPrice),
    tax_rate: Number(line.taxRate),
    tax_category: line.taxCategory,
    unit_code: line.unitCode,
    line_net: Number(totals.lineNets[index]),
  })) as unknown as Tables<"invoice_items">[];

  return { invoice, items };
}

/** `"12.34"` -> `"-12.34"`, ohne zu rechnen — reiner Textvergleich als Sollwert. */
function expectedNegation(value: string): string {
  if (Number(value) === 0) return value;
  return value.startsWith("-") ? value.slice(1) : `-${value}`;
}

let failures = 0;

function check(label: string, actual: string, expected: string): void {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`    ${ok ? "OK  " : "ABW."} ${label.padEnd(34)} ${actual.padStart(12)}   erwartet ${expected}`);
}

async function main(): Promise<void> {
  const validator = getValidator();
  await assertValidatorReady(validator);
  console.log(`Validator: ${validator.kind}\n`);

  for (const fixture of FIXTURES) {
    console.log(`── ${fixture.name} ${"─".repeat(Math.max(0, 40 - fixture.name.length))}`);

    const { invoice, items } = asStoredInvoice(fixture.draft);
    const originalTotals = calculateTotals(fixture.draft);

    const storno = buildStornoDraft({
      original: invoice,
      items,
      issueDate: STORNO_DATE,
      reason: "Leistung wurde nicht erbracht.",
    });
    const stornoTotals = calculateTotals(storno);

    // --- 1) Betragsspiegel auf den Cent ------------------------------------
    console.log("  Betragsspiegel:");
    originalTotals.lineNets.forEach((net, index) => {
      check(`BT-131 Position ${index + 1}`, stornoTotals.lineNets[index], expectedNegation(net));
    });

    if (originalTotals.groups.length !== stornoTotals.groups.length) {
      failures += 1;
      console.log(`    ABW. Gruppenzahl ${stornoTotals.groups.length} statt ${originalTotals.groups.length}`);
    }

    originalTotals.groups.forEach((group, index) => {
      const mirrored = stornoTotals.groups[index];
      check(`BG-23 ${group.taxCategory}/${group.taxRate} Basis`, mirrored.taxableAmount, expectedNegation(group.taxableAmount));
      check(`BG-23 ${group.taxCategory}/${group.taxRate} Steuer`, mirrored.taxAmount, expectedNegation(group.taxAmount));
      check(
        `BT-120 ${group.taxCategory} Befreiungsgrund`,
        String(mirrored.exemptionReason),
        String(group.exemptionReason),
      );
    });

    check("BT-106 Summe Positionen", stornoTotals.lineTotal, expectedNegation(originalTotals.lineTotal));
    check("BT-109 Netto gesamt", stornoTotals.taxBasisTotal, expectedNegation(originalTotals.taxBasisTotal));
    check("BT-110 USt gesamt", stornoTotals.taxTotal, expectedNegation(originalTotals.taxTotal));
    check("BT-112 Brutto gesamt", stornoTotals.grandTotal, expectedNegation(originalTotals.grandTotal));
    check("BT-115 Zahlbetrag", stornoTotals.duePayable, expectedNegation(originalTotals.duePayable));
    check("BT-3 Belegart", String(storno.documentType), "384");
    check("BT-25 Vorgängerrechnung", String(storno.precedingInvoice?.number), ORIGINAL_NUMBER);
    check("BT-26 Datum Vorgänger", String(storno.precedingInvoice?.issueDate), fixture.draft.issueDate);

    // --- 2) Normative Pruefung ---------------------------------------------
    const xrXml = serializeCii({
      draft: storno,
      totals: stornoTotals,
      invoiceNumber: STORNO_NUMBER,
      profile: "xrechnung_cii",
    });
    const zfXml = serializeCii({
      draft: storno,
      totals: stornoTotals,
      invoiceNumber: STORNO_NUMBER,
      profile: "zugferd_en16931",
    });
    const pdf = await generateInvoicePdf(
      { draft: storno, totals: stornoTotals, invoiceNumber: STORNO_NUMBER, profile: "zugferd_en16931" },
      zfXml,
    );

    console.log("  Normative Prüfung:");
    const results = [
      { label: "XRechnung (KoSIT)", result: await validator.validateXml(xrXml, "xrechnung_cii") },
      { label: "ZUGFeRD-XML (KoSIT)", result: await validator.validateXml(zfXml, "zugferd_en16931") },
      { label: "ZUGFeRD-PDF (veraPDF)", result: await validator.validatePdfA(pdf) },
    ];

    for (const { label, result } of results) {
      console.log(`    ${result.valid ? "GÜLTIG" : "FEHLER"} ${label.padEnd(28)} ${result.engine}`);
      if (!result.valid) {
        failures += 1;
        for (const message of result.errors.slice(0, 8)) console.log(`           ${message}`);
      }
    }

    console.log("");
  }

  failures += checkReason();

  if (failures > 0) {
    console.error(`STORNO-CHECK ROT: ${failures} Abweichung(en).`);
    process.exit(1);
  }
  console.log("STORNO-CHECK GRÜN — Spiegelbild exakt, alle drei Prüfungen gültig.");
}

/**
 * Der Grund (BT-22) — eine Regel fuer alle drei Einstiege.
 *
 * Review 06.08.2026, Befund B5: Begrenzt hat ihn nur der POST-Handler, Vorschau-
 * Route und Vorschau-Seite nahmen ihn ungeprueft. Das ergab eine Vorschau, die
 * sich nicht festschreiben liess, und ab 5000 Zeichen einen ZodError aus
 * `invoiceDraftSchema`, den die Vorschau-Route nicht faengt — HTTP 500 statt
 * einer Meldung. Seither gilt `parseStornoReason` fuer alle drei.
 */
function checkReason(): number {
  console.log("── Grund (BT-22), Review 06.08.2026 ────────");
  let failed = 0;

  const cases: Array<[string, unknown, unknown]> = [
    ["fehlt", parseStornoReason(undefined), { ok: true, reason: null }],
    ["null", parseStornoReason(null), { ok: true, reason: null }],
    ["leer", parseStornoReason(""), { ok: true, reason: null }],
    ["nur Leerzeichen", parseStornoReason("   "), { ok: true, reason: null }],
    [
      "wird getrimmt",
      parseStornoReason("  Leistung entfiel  "),
      { ok: true, reason: "Leistung entfiel" },
    ],
    [
      `genau ${STORNO_REASON_MAX} Zeichen`,
      parseStornoReason("x".repeat(STORNO_REASON_MAX)).ok,
      true,
    ],
    [
      `${STORNO_REASON_MAX + 1} Zeichen abgewiesen`,
      parseStornoReason("x".repeat(STORNO_REASON_MAX + 1)).ok,
      false,
    ],
    ["5001 Zeichen abgewiesen (vorher HTTP 500)", parseStornoReason("x".repeat(5001)).ok, false],
  ];

  for (const [label, actual, expected] of cases) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) failed += 1;
    console.log(`    ${ok ? "OK  " : "FEHLER"} ${label.padEnd(42)} ${JSON.stringify(actual)}`);
  }

  const tooLong = parseStornoReason("x".repeat(600));
  const namesLimit = !tooLong.ok && tooLong.message.includes(String(STORNO_REASON_MAX));
  if (!namesLimit) failed += 1;
  console.log(`    ${namesLimit ? "OK  " : "FEHLER"} ${"Meldung nennt die Grenze".padEnd(42)} ${
    tooLong.ok ? "" : tooLong.message
  }`);

  console.log("");
  return failed;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
