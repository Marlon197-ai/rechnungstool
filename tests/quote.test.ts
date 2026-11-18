import { describe, expect, test } from "vitest";

import { formToDraft } from "@/lib/invoice/adapters/form";
import { quoteToInvoiceFormInput } from "@/lib/invoice/adapters/quote";
import { invoiceDraftSchema } from "@/lib/invoice/draft/schema";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import {
  addDaysIso,
  formDataToQuoteInput,
  quoteFormToDraft,
  storedQuoteToFormInput,
  type FormQuoteInput,
} from "@/lib/quote/form";
import { quoteItemRows, quoteRow } from "@/lib/quote/rows";
import { quoteDraftSchema } from "@/lib/quote/schema";
import type { Tables } from "@/lib/supabase/types";

/**
 * Spec 23 A — Angebote: Zwischenform, Formular-Adapter und Uebernahme.
 *
 * Die wichtigste Zusage steht in „Summen identisch“: Ein Angebot und die
 * daraus uebernommene Rechnung laufen durch dieselbe Engine und muessen
 * dieselben Betraege ergeben (guidelines 035 P. 1/2).
 */

function profil(klein = false): Tables<"profiles"> {
  return {
    organization_id: "00000000-0000-4000-8000-000000000001",
    legal_name: "Muster GmbH",
    address_line1: "Hauptstr. 1",
    address_line2: null,
    postal_code: "10115",
    city: "Berlin",
    country_code: "DE",
    vat_id: "DE123456789",
    tax_number: null,
    is_small_business: klein,
    small_business_note: klein ? "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet." : null,
    seller_contact_name: null,
    seller_contact_phone: null,
    seller_contact_email: null,
  } as unknown as Tables<"profiles">;
}

function eingabe(overrides: Partial<FormQuoteInput> = {}): FormQuoteInput {
  return {
    issueDate: "2026-11-18",
    validUntil: "2026-12-18",
    buyerReference: "",
    intro: "Gerne bieten wir an:",
    notes: "",
    buyerName: "Kunde GmbH",
    buyerAddressLine1: "Weg 1",
    buyerAddressLine2: "",
    buyerPostalCode: "10115",
    buyerCity: "Berlin",
    buyerCountryCode: "de",
    buyerVatId: "",
    buyerEmail: "einkauf@kunde.example",
    lines: [
      { description: "Beratung", quantity: "3", unitPrice: "120,50", taxRate: "19", unitCode: "HUR" },
      { description: "Buch", quantity: "2", unitPrice: "19,99", taxRate: "7" },
    ],
    ...overrides,
  };
}

describe("quoteDraftSchema", () => {
  test("gueltige Eingabe ergibt einen Angebotsentwurf", () => {
    const parsed = quoteDraftSchema.safeParse(quoteFormToDraft(eingabe(), profil()));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    expect(parsed.data.buyer.countryCode).toBe("DE");
    expect(parsed.data.lines[0]).toMatchObject({ unitPrice: "120.50", taxCategory: "S", unitCode: "HUR" });
    expect(parsed.data.lines[1].unitCode).toBe("C62");
    expect(parsed.data.intro).toBe("Gerne bieten wir an:");
    expect(parsed.data.notes).toBeNull();
  });

  test("fehlender Empfaenger spricht vom Angebot", () => {
    const parsed = quoteDraftSchema.safeParse(quoteFormToDraft(eingabe({ buyerName: " " }), profil()));
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues.find((i) => i.path.join(".") === "buyer.name")?.message).toBe(
      "Name des Angebotsempfängers fehlt",
    );
  });

  test("Gueltig-bis vor dem Angebotsdatum zeigt aufs Feld", () => {
    const parsed = quoteDraftSchema.safeParse(
      quoteFormToDraft(eingabe({ validUntil: "2026-11-17" }), profil()),
    );
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues.map((i) => i.path.join("."))).toContain("validUntil");
  });

  test("fehlendes Gueltig-bis wird abgewiesen", () => {
    const parsed = quoteDraftSchema.safeParse(quoteFormToDraft(eingabe({ validUntil: "" }), profil()));
    expect(parsed.success).toBe(false);
  });

  test("negative Menge ist auf einem Angebot nicht zulaessig", () => {
    const parsed = quoteDraftSchema.safeParse(
      quoteFormToDraft(
        eingabe({ lines: [{ description: "X", quantity: "-1", unitPrice: "10", taxRate: "19" }] }),
        profil(),
      ),
    );
    expect(parsed.success).toBe(false);
  });

  test("Kleinunternehmer: alle Positionen E / 0 %, Hinweis aus dem Profil", () => {
    const parsed = quoteDraftSchema.safeParse(quoteFormToDraft(eingabe(), profil(true)));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.lines.every((l) => l.taxCategory === "E" && l.taxRate === "0")).toBe(true);
    expect(parsed.data.smallBusiness.active).toBe(true);
    expect(parsed.data.smallBusiness.note).toContain("§ 19");
  });
});

describe("formDataToQuoteInput", () => {
  test("liest Kopf, Gueltig-bis, Einleitung und Positionen", () => {
    const fd = new FormData();
    fd.set("issueDate", "2026-11-18");
    fd.set("validUntil", "2026-12-18");
    fd.set("intro", "Hallo");
    fd.set("buyerName", "Kunde GmbH");
    fd.set("lines[1].description", "B");
    fd.set("lines[1].quantity", "1");
    fd.set("lines[1].unitPrice", "5");
    fd.set("lines[1].taxRate", "19");
    fd.set("lines[0].description", "A");
    fd.set("lines[0].quantity", "2");
    fd.set("lines[0].unitPrice", "10");
    fd.set("lines[0].taxRate", "19");
    // Ausgabepfad und Leistungsdatum gibt es am Angebot nicht.
    fd.set("outputMode", "pdf_only");

    const input = formDataToQuoteInput(fd);
    expect(input.validUntil).toBe("2026-12-18");
    expect(input.intro).toBe("Hallo");
    expect(input.lines.map((l) => l.description)).toEqual(["A", "B"]);
    expect(input).not.toHaveProperty("outputMode");
    expect(input).not.toHaveProperty("serviceDate");
  });
});

describe("Zeilen und Gegenrichtung", () => {
  test("quoteRow/quoteItemRows bilden Draft und Summen ab", () => {
    const draft = quoteDraftSchema.parse(quoteFormToDraft(eingabe(), profil()));
    const totals = calculateTotals(draft);
    const row = quoteRow(draft, totals);

    expect(row).toMatchObject({
      issue_date: "2026-11-18",
      valid_until: "2026-12-18",
      buyer_name: "Kunde GmbH",
      intro: "Gerne bieten wir an:",
      is_small_business: false,
    });
    expect(String(row.total_net)).toBe(totals.taxBasisTotal);
    expect(row).not.toHaveProperty("status");
    expect(row).not.toHaveProperty("number");

    const items = quoteItemRows("q-1", draft, totals);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ quote_id: "q-1", position: 1, unit_code: "HUR" });
    expect(String(items[0].line_net)).toBe("361.50");
  });

  test("gespeichertes Angebot -> Formularwerte -> derselbe Draft", () => {
    const draft = quoteDraftSchema.parse(quoteFormToDraft(eingabe(), profil()));
    const totals = calculateTotals(draft);
    const stored = { ...quoteRow(draft, totals), id: "q-1", number: null } as unknown as Tables<"quotes">;
    const items = quoteItemRows("q-1", draft, totals) as unknown as Tables<"quote_items">[];

    const again = quoteDraftSchema.parse(
      quoteFormToDraft(storedQuoteToFormInput(stored, items), profil()),
    );
    expect(calculateTotals(again)).toEqual(totals);
    // Rueckweg mit deutschem Komma, wie der Nutzer es eingibt.
    expect(storedQuoteToFormInput(stored, items).lines[0].unitPrice).toBe("120,50");
  });
});

describe("Uebernahme in die Rechnung (quoteToInvoiceFormInput)", () => {
  test("Summen von Angebot und Rechnung sind identisch", () => {
    const draft = quoteDraftSchema.parse(quoteFormToDraft(eingabe(), profil()));
    const totals = calculateTotals(draft);
    const stored = { ...quoteRow(draft, totals), id: "q-1", number: null } as unknown as Tables<"quotes">;
    const items = quoteItemRows("q-1", draft, totals) as unknown as Tables<"quote_items">[];

    const form = quoteToInvoiceFormInput(stored, items, "2026-11-20");
    const invoice = invoiceDraftSchema.parse(formToDraft(form, profil()));
    const invoiceTotals = calculateTotals(invoice);

    expect(invoiceTotals.taxBasisTotal).toBe(totals.taxBasisTotal);
    expect(invoiceTotals.taxTotal).toBe(totals.taxTotal);
    expect(invoiceTotals.grandTotal).toBe(totals.grandTotal);
    expect(invoiceTotals.groups).toEqual(totals.groups);
  });

  test("Rechnungsdatum ist heute, Bemerkung ohne Verweis (den setzt die DB)", () => {
    const draft = quoteDraftSchema.parse(
      quoteFormToDraft(eingabe({ notes: "Zahlbar in 14 Tagen" }), profil()),
    );
    const totals = calculateTotals(draft);
    const stored = {
      ...quoteRow(draft, totals),
      id: "q-1",
      number: "AN-2026-0001",
    } as unknown as Tables<"quotes">;
    const items = quoteItemRows("q-1", draft, totals) as unknown as Tables<"quote_items">[];

    const form = quoteToInvoiceFormInput(stored, items, "2026-11-20");
    expect(form.issueDate).toBe("2026-11-20");
    expect(form.serviceDate).toBe("");
    expect(form.notes).toBe("Zahlbar in 14 Tagen");
    expect(form.notes).not.toContain("AN-2026-0001");
    expect(form.outputMode).toBe("erechnung");
    expect(form.buyerName).toBe("Kunde GmbH");
    expect(form.lines).toHaveLength(2);
  });
});

describe("addDaysIso", () => {
  test("ueber Monats-, Jahres- und Schaltjahresgrenzen", () => {
    expect(addDaysIso("2026-11-18", 30)).toBe("2026-12-18");
    expect(addDaysIso("2026-12-15", 30)).toBe("2027-01-14");
    expect(addDaysIso("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDaysIso("2026-03-28", 2)).toBe("2026-03-30");
  });
});
