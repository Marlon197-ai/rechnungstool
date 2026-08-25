import { invoiceDraftSchema, type InvoiceDraft } from "@/lib/invoice/draft/schema";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import type { GenerationInput } from "@/lib/invoice/generate/types";
import type { InvoiceProfile } from "@/lib/invoice/generate/profiles";

/**
 * Repraesentative Entwuerfe fuer die Generator-Verifikation (Spec 06, Task 6).
 *
 * Liegt in `src/`, nicht in `scripts/`: Spec 07 (Finalisierung) und Spec 13
 * (Kleinunternehmer-PDF) brauchen dieselben Faelle, und ein zweiter Satz
 * Fixtures waere ein zweiter Satz Wahrheiten.
 *
 * Die Betraege sind dieselben wie in `scripts/check-tax-engine.ts` — damit
 * laesst sich das erzeugte XML direkt gegen die dort von Hand gerechneten
 * Sollwerte lesen.
 */

const SELLER = {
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
};

const BUYER = {
  name: "Kunden AG Mitte",
  addressLine1: "Kundenstraße 15",
  addressLine2: null,
  postalCode: "69876",
  city: "Frankfurt",
  countryCode: "DE",
  vatId: null,
  email: "einkauf@kunden-ag.de",
};

function draft(overrides: Partial<InvoiceDraft>): InvoiceDraft {
  return invoiceDraftSchema.parse({
    documentType: 380,
    currency: "EUR",
    issueDate: "2026-07-26",
    serviceDate: "2026-07-20",
    // Leitweg-ID im Format der Koordinierungsstelle: grobe Zuordnung, feine
    // Zuordnung, Pruefziffer.
    buyerReference: "04011000-1234512345-06",
    notes: null,
    precedingInvoice: null,
    seller: SELLER,
    buyer: BUYER,
    lines: [],
    smallBusiness: { active: false, note: null },
    ...overrides,
  });
}

export type Fixture = { name: string; draft: InvoiceDraft };

export const FIXTURES: Fixture[] = [
  {
    name: "einfach-19",
    draft: draft({
      notes: "Rechnung gemäß Bestellung vom 01.07.2026.",
      lines: [
        {
          description: "Beratungsleistung Juli 2026",
          quantity: "3",
          unitPrice: "100.00",
          taxRate: "19",
          taxCategory: "S",
          unitCode: "C62",
        },
        {
          description: "Projektpauschale",
          quantity: "1",
          unitPrice: "249.50",
          taxRate: "19",
          taxCategory: "S",
          unitCode: "C62",
        },
      ],
    }),
  },
  {
    name: "gemischt-19-7",
    draft: draft({
      lines: [
        {
          description: "Beratungsleistung",
          quantity: "2",
          unitPrice: "99.99",
          taxRate: "19",
          taxCategory: "S",
          unitCode: "C62",
        },
        {
          description: "Broschüre (ermäßigt)",
          quantity: "5",
          unitPrice: "13.33",
          taxRate: "7",
          taxCategory: "S",
          unitCode: "C62",
        },
        {
          description: "Kleinteil",
          quantity: "1",
          unitPrice: "0.01",
          taxRate: "19",
          taxCategory: "S",
          unitCode: "C62",
        },
      ],
    }),
  },
  {
    name: "kleinunternehmer-e",
    draft: draft({
      smallBusiness: {
        active: true,
        note: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
      },
      lines: [
        {
          description: "Webseite Relaunch",
          quantity: "10",
          unitPrice: "85.00",
          taxRate: "0",
          taxCategory: "E",
          unitCode: "C62",
        },
      ],
    }),
  },
];

/** Fixture + Profil -> fertige Generator-Eingabe (inkl. berechneter Summen). */
export function fixtureInput(fixture: Fixture, profile: InvoiceProfile): GenerationInput {
  return {
    draft: fixture.draft,
    totals: calculateTotals(fixture.draft),
    invoiceNumber: "RE-2026-0001",
    profile,
  };
}
