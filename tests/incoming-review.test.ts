import { describe, expect, it } from "vitest";

import { toPersistPayload } from "@/lib/incoming/persist";
import {
  incomingPendingFields,
  relocate,
  reviewPayload,
  reviewToInvoice,
  reviewValuesFromRows,
  snapshotDiff,
} from "@/lib/incoming/review";
import { invoiceFromRows } from "@/lib/incoming/rows";
import type { Tables } from "@/lib/supabase/types";

/**
 * Review der Eingangsseite (Spec 19, Task 7): Zeilen ⇄ Formular ⇄ Beleg,
 * Markierungen und der Unterschied zum Schnappschuss.
 */

type InvoiceRow = Tables<"incoming_invoices">;
type LineRow = Tables<"incoming_invoice_lines">;

function row(overrides: Partial<InvoiceRow> = {}): InvoiceRow {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    organization_id: "00000000-0000-4000-8000-000000000002",
    source: "pdf_llm",
    status: "extracted",
    document_type: 380,
    currency: "EUR",
    external_number: "RE-1",
    external_number_normalized: "RE1",
    issue_date: "2026-07-30",
    service_date: null,
    service_period_start: null,
    service_period_end: null,
    buyer_reference: null,
    purchase_order_reference: null,
    supplier_name: "Büro Müller GmbH",
    supplier_address_line1: "Hauptstraße 5",
    supplier_address_line2: null,
    supplier_postal_code: "50667",
    supplier_city: "Köln",
    supplier_country_code: "DE",
    supplier_vat_id: "DE123456789",
    supplier_tax_number: null,
    supplier_iban: null,
    buyer_name: "Testfirma A GmbH",
    buyer_address_line1: null,
    buyer_address_line2: null,
    buyer_postal_code: null,
    buyer_city: null,
    buyer_country_code: null,
    buyer_vat_id: null,
    document_line_total: 300,
    document_tax_total: 57,
    document_grand_total: 357,
    document_due_payable: 357,
    document_tax_basis_total: null,
    document_allowance_total: null,
    document_charge_total: null,
    document_prepaid_amount: null,
    document_rounding_amount: null,
    document_allowance_charges: [],
    tax_breakdown: [{ category: "S", rate: "19", basisAmount: "300", taxAmount: "57", exemptionReason: null }],
    ...overrides,
  } as InvoiceRow;
}

function line(position: number, overrides: Partial<LineRow> = {}): LineRow {
  return {
    id: `00000000-0000-4000-8000-00000000010${position}`,
    incoming_invoice_id: "00000000-0000-4000-8000-000000000001",
    organization_id: "00000000-0000-4000-8000-000000000002",
    created_at: "2026-10-25T10:00:00Z",
    position,
    article_number: null,
    order_line_reference: null,
    description: `Leistung ${position}`,
    quantity: 3,
    unit_code: "HUR",
    unit_price: 50.5,
    price_base_quantity: null,
    allowance_total: null,
    charge_total: null,
    tax_rate: 19,
    tax_category: "S",
    line_net: 151.5,
    ...overrides,
  } as LineRow;
}

describe("reviewValuesFromRows / reviewToInvoice", () => {
  it("Rundreise ohne Aenderung ergibt denselben Beleg wie die Zeilen", () => {
    const lines = [line(1), line(2)];
    const values = reviewValuesFromRows(row(), lines);
    expect(values.lines[0].unitPrice).toBe("50,5");

    const result = reviewToInvoice(values);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const stored = invoiceFromRows(row(), lines);
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    // Was gespeichert wuerde, ist genau das, was schon gespeichert ist.
    expect(toPersistPayload(result.invoice, null)).toEqual(toPersistPayload(stored.invoice, null));
  });

  it("liest deutsche Schreibweise und meldet Unlesbares am Feld", () => {
    const values = reviewValuesFromRows(row(), [line(1)]);
    values.lines[0].unitPrice = "1.234,56";
    values.lines[0].quantity = "drei";
    values.head["documentTotals.grandTotal"] = "12,345";

    const result = reviewToInvoice(values);
    expect(result).toMatchObject({
      ok: false,
      errors: {
        "lines.0.quantity": expect.stringContaining("Keine Zahl"),
        "documentTotals.grandTotal": expect.stringContaining("Nachkommastellen"),
      },
    });

    values.lines[0].quantity = "3";
    values.head["documentTotals.grandTotal"] = "357,00";
    const ok = reviewToInvoice(values);
    expect(ok.ok && ok.invoice.lines[0].unitPrice).toBe("1234.56");
  });

  it("Pflichtangaben und Formfehler kommen unter dem Formularpfad zurueck", () => {
    const values = reviewValuesFromRows(row(), [line(1)]);
    values.head["supplier.name"] = " ";
    values.head.servicePeriodStart = "2026-07-01";
    values.lines[0].description = "";
    const result = reviewToInvoice(values);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Object.keys(result.errors)).toEqual(
      expect.arrayContaining(["servicePeriodEnd", "lines.0.description"]),
    );

    values.head.servicePeriodStart = "";
    values.lines[0].description = "Wartung";
    const missingName = reviewToInvoice(values);
    expect(missingName.ok === false && missingName.errors["supplier.name"]).toBeTruthy();
  });

  it("Steuerart einer 0-%-Position nur aus genau einer 0-%-Gruppe", () => {
    const values = reviewValuesFromRows(
      row({ tax_breakdown: [{ category: "AE", rate: "0", basisAmount: "151.5", taxAmount: "0", exemptionReason: "Reverse Charge" }] }),
      [line(1, { tax_rate: 0, tax_category: "AE" })],
    );
    const result = reviewToInvoice(values);
    expect(result.ok && result.invoice.lines[0].taxCategory).toBe("AE");
    // Der Befreiungsgrund hat kein Feld, geht aber nicht verloren.
    expect(result.ok && result.invoice.taxBreakdown[0].exemptionReason).toBe("Reverse Charge");

    values.taxBreakdown.push({ category: "E", rate: "0", basisAmount: "0", taxAmount: "0", exemptionReason: "" });
    const ambiguous = reviewToInvoice(values);
    expect(ambiguous.ok && ambiguous.invoice.lines[0].taxCategory).toBeNull();
  });
});

describe("reviewPayload", () => {
  it("enthaelt nur korrigierbare Spalten", () => {
    const values = reviewValuesFromRows(row(), [line(1)]);
    const result = reviewToInvoice(values);
    if (!result.ok) throw new Error("Rundreise gescheitert");
    const payload = reviewPayload(result.invoice);

    expect(payload.invoice).not.toHaveProperty("source");
    expect(payload.invoice).not.toHaveProperty("profile_id");
    expect(payload.invoice).not.toHaveProperty("supplier_key");
    expect(payload.invoice.external_number).toBe("RE-1");
    expect(payload.invoice.external_number_normalized).toBe("RE1");
    expect(payload.lines).toHaveLength(1);
  });
});

describe("incomingPendingFields", () => {
  it("bildet Markierungen auf Felder ab und zeigt auch solche ohne Feld", () => {
    const values = reviewValuesFromRows(row(), [line(1)]);
    const pending = incomingPendingFields(
      {
        documentKind: { level: "unsure", reasons: ["unknown_document_kind"] },
        currency: { level: "unsure", reasons: ["missing"] },
        "lines.0.unitPrice": { level: "unsure", reasons: ["pass_mismatch"], alternative: "5,05" },
        "lines.4.quantity": { level: "unsure", reasons: ["missing"] },
        "taxBreakdownDropped.1.rate": { level: "unsure", reasons: ["unknown_tax_category"] },
      },
      values,
    );

    const byPath = Object.fromEntries(pending.map((entry) => [entry.path, entry]));
    expect(byPath.documentKind).toMatchObject({ field: "documentType", hasField: true, label: "Belegart" });
    expect(byPath.currency).toMatchObject({ hasField: false, label: "Währung" });
    expect(byPath["lines.0.unitPrice"]).toMatchObject({ hasField: true, alternative: "5,05" });
    expect(byPath["lines.4.quantity"].hasField).toBe(false);
    expect(byPath["taxBreakdownDropped.1.rate"]).toMatchObject({ hasField: false, label: "Steuergruppe 2 (nicht übernommen)" });
  });

  it("eine ungueltige Bewertung ergibt keine Markierungen statt eines Absturzes", () => {
    expect(incomingPendingFields({ x: { level: "vielleicht" } }, reviewValuesFromRows(row(), []))).toEqual([]);
  });
});

describe("snapshotDiff", () => {
  const snapshot = {
    supplier: {},
    invoice: { ...toPersistPayload(invoiceFromOk(row(), [line(1)]), null).invoice },
    lines: toPersistPayload(invoiceFromOk(row(), [line(1)]), null).lines,
  };

  it("unveraendert heisst leer — trotz Zahl gegen String", () => {
    expect(snapshotDiff(snapshot, row(), [line(1)])).toEqual([]);
    // Der Schnappschuss eines anderen Schreibers kann Nullen tragen.
    const padded = {
      ...snapshot,
      invoice: { ...snapshot.invoice, document_line_total: "300.00" },
      lines: [{ ...snapshot.lines[0], unit_price: "50.5000" }],
    };
    expect(snapshotDiff(padded, row(), [line(1)])).toEqual([]);
  });

  it("zeigt geaenderte Kopf- und Positionsfelder sowie hinzugekommene Positionen", () => {
    const changes = snapshotDiff(snapshot, row({ supplier_iban: "DE89370400440532013000" }), [
      line(1, { unit_price: 55 }),
      line(2),
    ]);
    expect(changes).toEqual([
      { label: "IBAN", before: "—", after: "DE89370400440532013000" },
      { label: "Position 1: Einzelpreis", before: "50,5", after: "55" },
      { label: "Position 2", before: "—", after: "Leistung 2" },
    ]);
  });

  it("ohne Schnappschuss: null statt „keine Aenderung“", () => {
    expect(snapshotDiff(null, row(), [])).toBeNull();
  });
});

function invoiceFromOk(invoiceRow: InvoiceRow, lines: LineRow[]) {
  const result = invoiceFromRows(invoiceRow, lines);
  if (!result.ok) throw new Error(result.reason);
  return result.invoice;
}

describe("relocate", () => {
  const initial = { lines: 3, taxBreakdown: 1 };

  it("folgt der Zeile, wenn eine davor geloescht wird", () => {
    // Zeile 0 geloescht: Ursprung 1 steht jetzt an Stelle 0.
    expect(relocate("lines.1.unitPrice", [1, 2], [0], initial)).toBe("lines.0.unitPrice");
  });

  it("entfaellt mit der geloeschten Zeile — auch der letzten", () => {
    expect(relocate("lines.2.quantity", [0, 1], [0], initial)).toBeUndefined();
    expect(relocate("taxBreakdown.0.rate", [0, 1, 2], [], initial)).toBeUndefined();
  });

  it("eine Zeile, die der Beleg nie hatte, hat kein Feld", () => {
    expect(relocate("lines.7.quantity", [0, 1, 2], [0], initial)).toBeNull();
  });

  it("Kopffelder bleiben, wie sie sind; neue Zeilen tragen null", () => {
    expect(relocate("supplier.iban", [0, 1, 2, null], [0], initial)).toBe("supplier.iban");
    expect(relocate("lines.0.description", [null, 0], [0], initial)).toBe("lines.1.description");
  });
});
