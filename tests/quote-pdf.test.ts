import { createHash } from "node:crypto";

import { describe, expect, test } from "vitest";

import { generateQuotePdf } from "@/lib/invoice/generate/pdf/build";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { quoteFormToDraft } from "@/lib/quote/form";
import { QuotePdfError, quotePdfInput, quotePdfPath, storedQuoteToDraft } from "@/lib/quote/pdf";
import { quoteItemRows, quoteRow } from "@/lib/quote/rows";
import { quoteDraftSchema } from "@/lib/quote/schema";
import type { Tables } from "@/lib/supabase/types";
import { readPdfText } from "../worker/render";

/**
 * Spec 23 B — Angebots-PDF: Abbildung aus der gespeicherten Zeile und das
 * Blatt selbst (guidelines 035 P. 8/9).
 */

const ORG = "00000000-0000-4000-8000-000000000001";
const QUOTE_ID = "00000000-0000-4000-8000-0000000000a1";

function profil(overrides: Record<string, unknown> = {}): Tables<"profiles"> {
  return {
    organization_id: ORG,
    legal_name: "Muster GmbH",
    address_line1: "Hauptstr. 1",
    address_line2: null,
    postal_code: "10115",
    city: "Berlin",
    country_code: "DE",
    vat_id: "DE123456789",
    tax_number: null,
    is_small_business: false,
    small_business_note: null,
    seller_contact_name: null,
    seller_contact_phone: null,
    seller_contact_email: null,
    ...overrides,
  } as unknown as Tables<"profiles">;
}

/** Wie PostgREST die Zeile liefert: `numeric` als number. */
function gespeichert(number: string | null = "AN-2026-0007") {
  const draft = quoteDraftSchema.parse(
    quoteFormToDraft(
      {
        issueDate: "2026-11-20",
        validUntil: "2026-12-20",
        buyerReference: "",
        intro: "Gerne bieten wir Ihnen an:",
        notes: "Zahlbar nach Leistung.",
        buyerName: "Kunde GmbH",
        buyerAddressLine1: "Weg 1",
        buyerAddressLine2: "",
        buyerPostalCode: "10115",
        buyerCity: "Berlin",
        buyerCountryCode: "DE",
        buyerVatId: "",
        buyerEmail: "",
        lines: [
          { description: "Beratung", quantity: "3", unitPrice: "120,50", taxRate: "19", unitCode: "HUR" },
          { description: "Buch", quantity: "2", unitPrice: "19,99", taxRate: "7" },
        ],
      },
      profil(),
    ),
  );
  const totals = calculateTotals(draft);
  const row = quoteRow(draft, totals);

  const quote = {
    ...row,
    id: QUOTE_ID,
    organization_id: ORG,
    status: number ? "sent" : "draft",
    number,
    numbered_at: number ? "2026-11-20T10:00:00Z" : null,
    sent_at: number ? "2026-11-20T10:00:00Z" : null,
    decided_at: null,
    pdf_path: number ? quotePdfPath(ORG, QUOTE_ID) : null,
    pdf_sha256: null,
    supersedes_quote_id: null,
    created_at: "2026-11-20T09:00:00Z",
    total_net: Number(row.total_net),
    total_tax: Number(row.total_tax),
    total_gross: Number(row.total_gross),
  } as unknown as Tables<"quotes">;

  const items = quoteItemRows(QUOTE_ID, draft, totals).map((item, index) => ({
    ...item,
    id: `00000000-0000-4000-8000-00000000000${index}`,
    created_at: "2026-11-20T09:00:00Z",
    quantity: Number(item.quantity),
    unit_price: Number(item.unit_price),
    tax_rate: Number(item.tax_rate),
    line_net: Number(item.line_net),
  })) as unknown as Tables<"quote_items">[];

  return { quote, items, totals };
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describe("quotePdfInput", () => {
  test("Summen aus der Engine, identisch mit der Zeile", () => {
    const { quote, items, totals } = gespeichert();
    const input = quotePdfInput(quote, items, profil());

    expect(input.number).toBe("AN-2026-0007");
    expect(input.totals.grandTotal).toBe(totals.grandTotal);
    expect(input.draft.seller.legalName).toBe("Muster GmbH");
    expect(input.draft.intro).toBe("Gerne bieten wir Ihnen an:");
  });

  test("ohne Nummer kein PDF", () => {
    const { quote, items } = gespeichert(null);
    expect(() => quotePdfInput(quote, items, profil())).toThrow(QuotePdfError);
  });

  test("abweichende gespeicherte Summe verhindert das Blatt", () => {
    const { quote, items } = gespeichert();
    const manipuliert = { ...quote, total_gross: quote.total_gross + 1 };
    expect(() => quotePdfInput(manipuliert, items, profil())).toThrow(/Summen/);
  });

  test("ohne Firmennamen im Profil kein PDF", () => {
    const { quote, items } = gespeichert();
    expect(() => quotePdfInput(quote, items, profil({ legal_name: " " }))).toThrow(/Firmenname/);
  });

  test("Positionen in gespeicherter Reihenfolge, § 19 aus der Zeile", () => {
    const { quote, items } = gespeichert();
    const draft = storedQuoteToDraft(
      { ...quote, is_small_business: true, small_business_note: "§ 19" },
      [...items].reverse(),
    );
    expect(draft.lines.map((l) => l.description)).toEqual(["Beratung", "Buch"]);
    expect(draft.smallBusiness).toEqual({ active: true, note: "§ 19" });
  });
});

describe("generateQuotePdf", () => {
  test("byte-stabil: zweiter Lauf, dieselben Bytes", async () => {
    const { quote, items } = gespeichert();
    const input = quotePdfInput(quote, items, profil());
    const [a, b] = await Promise.all([generateQuotePdf(input), generateQuotePdf(input)]);
    expect(sha(a)).toBe(sha(b));
  });

  test("Blatt zeigt Angebot, Nummer, Frist, Einleitung und Summe; kein Anhang", async () => {
    const { quote, items } = gespeichert();
    const bytes = await generateQuotePdf(quotePdfInput(quote, items, profil()));

    const raw = Buffer.from(bytes).toString("latin1");
    expect(raw.startsWith("%PDF-")).toBe(true);
    expect(raw).not.toContain("/EmbeddedFiles");
    expect(raw).not.toContain("factur-x");

    const layer = await readPdfText(bytes);
    expect(layer).not.toBeNull();
    // Review PR38 M1: Die Sichtbarkeitspruefung darf an einem echten, vom
    // Generator erzeugten Blatt (eingebettete Schriften) nichts entfernen.
    expect(layer?.hiddenPieces).toBe(0);
    const text = layer?.text;
    for (const expected of [
      "ANGEBOT",
      "AN-2026-0007",
      "Angebotsdatum",
      "20.11.2026",
      "Gültig bis",
      "20.12.2026",
      "Angebotsempfänger",
      "Gerne bieten wir Ihnen an:",
      "Beratung",
      "Gesamtbetrag",
      "472,97",
    ]) {
      expect(text).toContain(expected);
    }
    expect(text).not.toContain("RECHNUNG");
  });
});
