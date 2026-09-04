import { describe, expect, test } from "vitest";

import { checkMandatoryFields } from "@/lib/invoice/mandatory-fields";
import { calculateTotals, showsTaxAmounts, type TaxRelevantDraft } from "@/lib/invoice/tax/engine";
import type { TaxCategory } from "@/lib/invoice/draft/schema";

/**
 * Der Pflichtangaben-Check und die Belegdarstellung (Spec 13, Review 03.09.2026).
 *
 * Beide haengen an derselben Unterscheidung: Wird fuer eine Steuergruppe
 * **keine Steuer erhoben** (`E`, `AE`, `K`, `G` — dann ist der Hinweis die
 * Pflichtangabe nach § 14 Abs. 4 Nr. 8), oder ist sie **mit 0 % besteuert**
 * (`Z` — dann sind Satz und Betrag die Pflichtangabe, und EN 16931 verbietet
 * den Hinweis sogar, BR-Z-10)?
 *
 * Bis zum 03.09.2026 stand an beiden Stellen dieselbe, zu weite Menge. Die
 * Folgen waren zwei:
 *
 *   S1  Eine `Z`-Rechnung liess sich als „sonstige Rechnung" **nie**
 *       festschreiben — das Gate forderte einen Grund, den die Engine fuer `Z`
 *       bewusst nie liefert. Dieselbe Rechnung ging als E-Rechnung glatt durch.
 *   S2  Ihr Beleg trug weder USt-Spalte noch Steuerbetrag noch Hinweis: Das
 *       Blatt sagte zur Umsatzsteuer gar nichts, waehrend das eingebettete XML
 *       die Gruppe `Z` mit 0 % fuehrte.
 *
 * Beide Faelle sind heute nur ueber PostgREST erreichbar (Formular und Import
 * erzeugen `S` oder `E`) — aber der CHECK auf `invoice_items` laesst alle acht
 * Codes zu, und `rules/security.md` behandelt genau das als Eingabe.
 */

const seller = {
  legalName: "Lieferant GmbH",
  addressLine1: "Hauptstraße 1",
  postalCode: "60311",
  city: "Frankfurt",
  taxNumber: "013/815/08151",
  vatId: null,
};

const buyer = {
  name: "Kunden AG",
  addressLine1: "Marktplatz 2",
  postalCode: "69876",
  city: "Musterstadt",
};

function draft(taxCategory: TaxCategory, note: string | null) {
  return {
    seller,
    buyer,
    issueDate: "2026-09-03",
    smallBusiness: { active: taxCategory === "E", note },
    lines: [
      {
        description: "Webseite Relaunch",
        quantity: "10",
        unitPrice: "85.00",
        taxRate: "0",
        taxCategory,
        unitCode: "C62",
      },
    ],
  };
}

function pruefen(taxCategory: TaxCategory, note: string | null) {
  const d = draft(taxCategory, note);
  const totals = calculateTotals(d as unknown as TaxRelevantDraft);
  return {
    totals,
    probleme: checkMandatoryFields(d, totals, "RE-2026-0001"),
    zeigtSteuer: showsTaxAmounts(totals.groups),
  };
}

const NOTE = "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.";

describe("§ 14 Abs. 4 Nr. 8 — Steuerbetrag oder Hinweis", () => {
  test("Z ist besteuert und braucht keinen Hinweis (Befund S1)", () => {
    const { probleme, totals } = pruefen("Z", null);

    // Die Engine liefert fuer Z bewusst keinen Grund (BR-Z-10 verbietet ihn) —
    // der Check darf ihn deshalb nicht verlangen, sonst ist der Beleg in einer
    // Sackgasse.
    expect(totals.groups[0]?.exemptionReason).toBeNull();
    expect(probleme).toEqual([]);
  });

  test("§ 19 ohne Hinweistext bleibt blockiert und zeigt in die Stammdaten", () => {
    const { probleme } = pruefen("E", null);

    expect(probleme).toHaveLength(1);
    expect(probleme[0].source).toBe("seller");
    expect(probleme[0].rule).toBe("§ 14 Abs. 4 Nr. 8 UStG");
  });

  test("Leerraum zaehlt nicht als Hinweis", () => {
    expect(pruefen("E", "   ").probleme).toHaveLength(1);
  });

  test("§ 19 mit Hinweistext passiert", () => {
    expect(pruefen("E", NOTE).probleme).toEqual([]);
  });

  test.each(["AE", "K", "G"] as TaxCategory[])(
    "%s bleibt blockiert, benennt aber die fehlende Unterstuetzung statt der Stammdaten",
    (kategorie) => {
      const { probleme } = pruefen(kategorie, null);

      // Blockieren ist richtig — ein Beleg ohne den vorgeschriebenen Hinweis
      // waere unvollstaendig. Falsch war die Auskunft: Sie schickte in
      // Stammdaten, die dieses Feld gar nicht haben (Spec 13, Out of Scope).
      expect(probleme).toHaveLength(1);
      expect(probleme[0].source).toBe("invoice");
      expect(probleme[0].field).toMatch(/noch nicht unterstützt/);
    },
  );
});

describe("showsTaxAmounts — was auf dem Blatt steht (Befund S2)", () => {
  test("Z traegt Spalte und Betrag: 0 % ist eine Aussage", () => {
    expect(pruefen("Z", null).zeigtSteuer).toBe(true);
  });

  test("§ 19 mit Hinweis laesst Spalte und Steuerzeile entfallen", () => {
    // Das ist Befund B1 vom 26.08.2026, und er bleibt so: „Umsatzsteuer
    // (steuerfrei) 0,00 €" liest sich wie „mit 0 % besteuert", und das ist
    // § 19 gerade nicht.
    expect(pruefen("E", NOTE).zeigtSteuer).toBe(false);
  });

  test("ohne Hinweis bleibt die Spalte stehen", () => {
    // Lieber „0,00 €" als ein Blatt, das die Umsatzsteuer weder beziffert noch
    // erklaert.
    expect(pruefen("E", null).zeigtSteuer).toBe(true);
  });

  test("gemischte Saetze behalten die Spalte", () => {
    const gemischt = {
      seller,
      buyer,
      issueDate: "2026-09-03",
      smallBusiness: { active: false, note: null },
      lines: [
        { description: "A", quantity: "1", unitPrice: "100.00", taxRate: "19", taxCategory: "S" as TaxCategory, unitCode: "C62" },
        { description: "B", quantity: "1", unitPrice: "50.00", taxRate: "0", taxCategory: "Z" as TaxCategory, unitCode: "C62" },
      ],
    };
    const totals = calculateTotals(gemischt as unknown as TaxRelevantDraft);

    expect(showsTaxAmounts(totals.groups)).toBe(true);
  });

  test("ohne Gruppen bleibt die Spalte stehen", () => {
    expect(showsTaxAmounts([])).toBe(true);
  });
});
