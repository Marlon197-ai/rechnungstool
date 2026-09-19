import { describe, expect, test } from "vitest";

import {
  MAX_INCOMING_FIELD_LENGTH,
  MAX_INCOMING_LINES,
  incomingInvoiceSchema,
  normalizeExternalNumber,
  supplierKey,
  type IncomingInvoice,
} from "@/lib/incoming/schema";

/**
 * `IncomingInvoice` — die normalisierte Zwischenform der Eingangsseite
 * (Spec 17, guidelines 027).
 *
 * Geprueft wird hier nicht, dass zod funktioniert, sondern die vier Zusagen,
 * die dieses Schema fuer die folgenden Pakete traegt:
 *
 *   1. Ein vollstaendiger Beleg passiert — sonst waere jedes Abweisen wertlos.
 *   2. Ein **Float**-Betrag kommt nicht durch. Das ist der Weg, auf dem ein
 *      LLM-Output (19) einen verfaelschten Wert einschleppen wuerde:
 *      `119.0` als `number` ist bereits beim Parsen kein exakter Wert mehr.
 *   3. Fremdwaehrung wird abgewiesen (rules/invoicing.md: EUR im MVP). Ein
 *      Beleg in USD mit `currency`-Feld „EUR" waere sonst ein stiller
 *      Rechenfehler ueber die gesamte Pipeline.
 *   4. Laenge und Positionsanzahl sind begrenzt — derselbe Riegel wie
 *      `MAX_EXTRACTION_LINES`/`MAX_FIELD_LENGTH` auf der Ausgangsseite
 *      (Review 29.08.2026, S2): Eine 10-MiB-Quelldatei darf keine
 *      Tabellenzeile in vielfacher Groesse erzeugen.
 */

function validInvoice(): IncomingInvoice {
  return {
    source: "xrechnung_cii",
    documentType: 380,
    currency: "EUR",
    externalNumber: "RE-2026-0815",
    issueDate: "2026-09-01",
    serviceDate: "2026-08-31",
    servicePeriod: null,
    buyerReference: "04011000-1234512345-06",
    purchaseOrderReference: "B-2026-4711",
    supplier: {
      name: "Zulieferer GmbH",
      addressLine1: "Industriestraße 5",
      addressLine2: null,
      postalCode: "60311",
      city: "Frankfurt",
      countryCode: "DE",
      vatId: "DE123456789",
      taxNumber: null,
      iban: "DE02120300000000202051",
    },
    lines: [
      {
        position: 1,
        description: "Wartung Serverschrank",
        quantity: "2",
        unitCode: "HUR",
        unitPrice: "95.00",
        taxRate: "19",
        taxCategory: "S",
        lineNet: "190.00",
      },
      {
        position: 2,
        description: "Anfahrtspauschale",
        quantity: "1",
        unitCode: "C62",
        unitPrice: "45.00",
        taxRate: "19",
        taxCategory: "S",
        lineNet: "45.00",
      },
    ],
    taxBreakdown: [
      {
        category: "S",
        rate: "19",
        basisAmount: "235.00",
        taxAmount: "44.65",
        exemptionReason: null,
      },
    ],
    documentTotals: {
      lineTotal: "235.00",
      taxBasisTotal: "235.00",
      taxTotal: "44.65",
      grandTotal: "279.65",
      duePayable: "279.65",
    },
  };
}

/** Kurzform: das gueltige Objekt mit genau einer Abweichung. */
function withChange(change: Record<string, unknown>): unknown {
  return { ...validInvoice(), ...change };
}

describe("incomingInvoiceSchema — der Regelfall", () => {
  test("ein vollstaendiger Beleg passiert", () => {
    const result = incomingInvoiceSchema.safeParse(validInvoice());
    expect(result.error?.issues).toBeUndefined();
    expect(result.success).toBe(true);
  });

  test("ein unvollstaendiger Beleg passiert ebenfalls — Luecken sind Befunde, keine Parse-Fehler", () => {
    // Genau dieser Beleg ist der, den der Nutzer sehen muss (Spec 20,
    // `missing_field`). Wuerde das Schema ihn abweisen, liesse er sich gar
    // nicht erst ablegen.
    const sparse = withChange({
      source: "pdf_llm",
      serviceDate: null,
      buyerReference: null,
      purchaseOrderReference: null,
      supplier: { ...validInvoice().supplier, vatId: null, taxNumber: null, iban: null },
      taxBreakdown: [],
      documentTotals: {
        lineTotal: null,
        taxBasisTotal: null,
        taxTotal: null,
        grandTotal: null,
        duePayable: null,
      },
    });

    expect(incomingInvoiceSchema.safeParse(sparse).success).toBe(true);
  });

  test("alle vier Quellen sind zugelassen", () => {
    for (const source of ["xrechnung_cii", "xrechnung_ubl", "zugferd", "pdf_llm"]) {
      expect(incomingInvoiceSchema.safeParse(withChange({ source })).success).toBe(true);
    }
    expect(incomingInvoiceSchema.safeParse(withChange({ source: "email" })).success).toBe(false);
  });

  test("Gutschrift (381) und korrigierte Rechnung (384) sind Eingangsbelege wie jeder andere", () => {
    expect(incomingInvoiceSchema.safeParse(withChange({ documentType: 381 })).success).toBe(true);
    expect(incomingInvoiceSchema.safeParse(withChange({ documentType: 384 })).success).toBe(true);
    expect(incomingInvoiceSchema.safeParse(withChange({ documentType: 325 })).success).toBe(false);
  });
});

describe("incomingInvoiceSchema — kein Float kommt durch", () => {
  test("ein Betrag als number wird abgewiesen", () => {
    const invoice = validInvoice();
    const floatLine = {
      ...invoice,
      lines: [{ ...invoice.lines[0], unitPrice: 95.0 }],
    };

    const result = incomingInvoiceSchema.safeParse(floatLine);
    expect(result.success).toBe(false);
  });

  test("auch eine gelieferte Summe als number wird abgewiesen", () => {
    const invoice = validInvoice();
    const result = incomingInvoiceSchema.safeParse({
      ...invoice,
      documentTotals: { ...invoice.documentTotals, grandTotal: 279.65 },
    });
    expect(result.success).toBe(false);
  });

  test("ein Betrag mit Komma oder Währungszeichen wird abgewiesen — normalisiert hat der Adapter", () => {
    const invoice = validInvoice();
    for (const bad of ["279,65", "279.65 EUR", "1.234,50"]) {
      const result = incomingInvoiceSchema.safeParse({
        ...invoice,
        documentTotals: { ...invoice.documentTotals, grandTotal: bad },
      });
      expect(result.success, `"${bad}" wurde akzeptiert`).toBe(false);
    }
  });

  test("ein Betrag jenseits der Spaltengrenze wird abgewiesen", () => {
    const invoice = validInvoice();
    const result = incomingInvoiceSchema.safeParse({
      ...invoice,
      documentTotals: { ...invoice.documentTotals, grandTotal: "99999999999999.99" },
    });
    expect(result.success).toBe(false);
  });
});

describe("incomingInvoiceSchema — Fremdwährung", () => {
  test("USD wird abgewiesen", () => {
    expect(incomingInvoiceSchema.safeParse(withChange({ currency: "USD" })).success).toBe(false);
  });

  test("auch CHF und ein leeres Feld werden abgewiesen", () => {
    for (const currency of ["CHF", "", "eur"]) {
      expect(
        incomingInvoiceSchema.safeParse(withChange({ currency })).success,
        `"${currency}" wurde akzeptiert`,
      ).toBe(false);
    }
  });
});

describe("incomingInvoiceSchema — Grenzen", () => {
  test("ein überlanges Freitextfeld wird abgewiesen", () => {
    const invoice = validInvoice();
    const result = incomingInvoiceSchema.safeParse({
      ...invoice,
      lines: [{ ...invoice.lines[0], description: "x".repeat(MAX_INCOMING_FIELD_LENGTH + 1) }],
    });
    expect(result.success).toBe(false);
  });

  test("ein überlanger Lieferantenname wird abgewiesen", () => {
    const invoice = validInvoice();
    const result = incomingInvoiceSchema.safeParse({
      ...invoice,
      supplier: { ...invoice.supplier, name: "x".repeat(201) },
    });
    expect(result.success).toBe(false);
  });

  test(`mehr als ${MAX_INCOMING_LINES} Positionen werden abgewiesen`, () => {
    const invoice = validInvoice();
    const template = invoice.lines[0];
    const lines = Array.from({ length: MAX_INCOMING_LINES + 1 }, (_, index) => ({
      ...template,
      position: index + 1,
    }));

    expect(incomingInvoiceSchema.safeParse({ ...invoice, lines }).success).toBe(false);

    // Die Gegenprobe gehoert dazu: Ohne sie bewiese der Fall oben nur, dass
    // irgendetwas an diesem Objekt falsch ist.
    expect(
      incomingInvoiceSchema.safeParse({ ...invoice, lines: lines.slice(0, MAX_INCOMING_LINES) })
        .success,
    ).toBe(true);
  });

  test("Positionsnummern müssen lückenlos bei 1 beginnen", () => {
    const invoice = validInvoice();
    const result = incomingInvoiceSchema.safeParse({
      ...invoice,
      lines: [{ ...invoice.lines[0], position: 7 }],
    });
    expect(result.success).toBe(false);
  });
});

describe("incomingInvoiceSchema — Daten und Zeitraum", () => {
  test("ein Datum, das es nicht gibt, wird abgewiesen", () => {
    expect(incomingInvoiceSchema.safeParse(withChange({ issueDate: "2026-02-31" })).success).toBe(
      false,
    );
  });

  test("Leistungsdatum und Leistungszeitraum schließen einander aus", () => {
    const both = withChange({
      serviceDate: "2026-08-31",
      servicePeriod: { start: "2026-08-01", end: "2026-08-31" },
    });
    expect(incomingInvoiceSchema.safeParse(both).success).toBe(false);

    const periodOnly = withChange({
      serviceDate: null,
      servicePeriod: { start: "2026-08-01", end: "2026-08-31" },
    });
    expect(incomingInvoiceSchema.safeParse(periodOnly).success).toBe(true);
  });

  test("ein Zeitraum, der vor seinem Beginn endet, wird abgewiesen", () => {
    const backwards = withChange({
      serviceDate: null,
      servicePeriod: { start: "2026-08-31", end: "2026-08-01" },
    });
    expect(incomingInvoiceSchema.safeParse(backwards).success).toBe(false);
  });
});

describe("Duplikat-Schlüssel", () => {
  test("Schreibweisen derselben Nummer fallen zusammen", () => {
    const variants = ["RE 2026-0815", "re-2026/0815", "RE20260815", "  RE_2026.0815 "];
    for (const variant of variants) {
      expect(normalizeExternalNumber(variant)).toBe("RE20260815");
    }
  });

  test("verschiedene Nummern bleiben verschieden", () => {
    expect(normalizeExternalNumber("RE-2026-0815")).not.toBe(
      normalizeExternalNumber("RE-2026-0816"),
    );
  });

  test("der Lieferantenschlüssel nimmt zuerst die USt-IdNr.", () => {
    const supplier = validInvoice().supplier;
    expect(supplierKey(supplier)).toBe("DE123456789");
    expect(supplierKey({ ...supplier, vatId: null, taxNumber: "013/815/08151" })).toBe(
      "013/815/08151",
    );
    expect(supplierKey({ ...supplier, vatId: null, taxNumber: null })).toBe("ZULIEFERER GMBH");
  });
});
