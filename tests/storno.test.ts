import { describe, expect, test } from "vitest";

import { FIXTURES } from "@/lib/invoice/generate/fixtures";
import {
  buildStornoDraft,
  parseStornoReason,
  StornoBuildError,
  STORNO_REASON_MAX,
} from "@/lib/invoice/storno";
import { stornoGuard } from "@/lib/invoice/storno-flow";
import { invoiceRow, itemRows } from "@/lib/invoice/rows";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { toDecimal } from "@/lib/invoice/money";
import { numeric } from "@/lib/supabase/numeric";
import type { InvoiceDraft } from "@/lib/invoice/draft/schema";
import type { Tables } from "@/lib/supabase/types";

/**
 * Der Storno-Builder (Spec 08, Review 27.08.2026, Befund R3).
 *
 * Das erste Akzeptanzkriterium von Spec 08 verlangt Betraege „als exakte
 * Negation des Originals … auf den Cent". Belegt war das bisher durch ein
 * Argument im Kommentar von `storno.ts` (`ROUND_HALF_UP` rundet von der Null
 * weg, ist also vorzeichensymmetrisch) und durch `scripts/check-storno.ts` —
 * ein Skript, das niemand automatisch faehrt. `npm test` beruehrte Spec 08 mit
 * keiner Zeile.
 *
 * Diese Datei schliesst genau diese Luecke und nichts darueber hinaus: Der
 * Ablauf (Guards -> Preflight -> Nummer -> Artefakte -> Flip) braucht KoSIT,
 * veraPDF und eine Datenbank und gehoert in `08-storno.test.sql` und
 * `scripts/e2e-storno.ts`. Hier stehen die reinen Funktionen.
 *
 * Die Zeile entsteht ueber `invoiceRow`/`itemRows` — dieselbe Projektion, mit
 * der die Anwendung schreibt. Eine hier von Hand gepflegte zweite Abbildung
 * waere genau die Sorte Testaufbau, die noch besteht, wenn die Aussage laengst
 * verschwunden ist.
 */

const ORG = "00000000-0000-0000-0000-0000000000aa";
const ORIGINAL_ID = "00000000-0000-0000-0000-000000000001";

function alsFestgeschrieben(
  draft: InvoiceDraft,
  ueberschreiben: Partial<Tables<"invoices">> = {},
): Tables<"invoices"> {
  return {
    ...invoiceRow(draft, calculateTotals(draft)),
    id: ORIGINAL_ID,
    organization_id: ORG,
    status: "finalized",
    number: "RE-2026-0001",
    seller_snapshot: draft.seller,
    cancels_invoice_id: null,
    ...ueberschreiben,
  } as unknown as Tables<"invoices">;
}

function alsPositionen(draft: InvoiceDraft): Tables<"invoice_items">[] {
  return itemRows(ORIGINAL_ID, draft, calculateTotals(draft)) as unknown as Tables<"invoice_items">[];
}

function stornoZu(draft: InvoiceDraft, reason: string | null = null): InvoiceDraft {
  return buildStornoDraft({
    original: alsFestgeschrieben(draft),
    items: alsPositionen(draft),
    issueDate: "2026-08-27",
    reason,
  });
}

/** Zwei Betraege heben einander auf — ohne den Sonderfall `-0`. */
function hebtAuf(a: string, b: string): boolean {
  return toDecimal(a).plus(toDecimal(b)).isZero();
}

describe("buildStornoDraft — der Betragsspiegel", () => {
  // Ueber alle Fixtures, nicht nur den Regelfall: `gemischt-19-7` haelt zwei
  // Steuergruppen auseinander und `kleinunternehmer-e` eine befreite — die
  // Gruppenebene ist genau die, auf der R1 eine Umschichtung gefunden hat.
  test.each(FIXTURES.map((fixture) => [fixture.name, fixture.draft] as const))(
    "%s: Summen, Gruppen und Positionen sind auf den Cent die Negation",
    (_name, draft) => {
      const original = calculateTotals(draft);
      const storno = calculateTotals(stornoZu(draft));

      expect(hebtAuf(original.taxBasisTotal, storno.taxBasisTotal)).toBe(true);
      expect(hebtAuf(original.taxTotal, storno.taxTotal)).toBe(true);
      expect(hebtAuf(original.grandTotal, storno.grandTotal)).toBe(true);

      expect(storno.lineNets).toHaveLength(original.lineNets.length);
      original.lineNets.forEach((net, index) => {
        expect(hebtAuf(net, storno.lineNets[index])).toBe(true);
      });

      expect(storno.groups).toHaveLength(original.groups.length);
      for (const gruppe of original.groups) {
        const gegenstueck = storno.groups.find(
          (kandidat) =>
            kandidat.taxCategory === gruppe.taxCategory &&
            toDecimal(kandidat.taxRate).equals(toDecimal(gruppe.taxRate)),
        );

        expect(gegenstueck, `Gruppe ${gruppe.taxCategory}/${gruppe.taxRate} fehlt im Storno`).toBeDefined();
        expect(hebtAuf(gruppe.taxableAmount, gegenstueck!.taxableAmount)).toBe(true);
        expect(hebtAuf(gruppe.taxAmount, gegenstueck!.taxAmount)).toBe(true);
        // Der Befreiungsgrund (BT-120) wandert unveraendert mit — er ist eine
        // Aussage ueber die Leistung, nicht ueber die Richtung.
        expect(gegenstueck!.exemptionReason).toBe(gruppe.exemptionReason);
      }
    },
  );

  test("negiert die Menge und laesst den Einzelpreis unberuehrt (BR-27)", () => {
    const draft = FIXTURES[0].draft;
    const storno = stornoZu(draft);

    storno.lines.forEach((line, index) => {
      expect(hebtAuf(draft.lines[index].quantity, line.quantity)).toBe(true);
      expect(line.unitPrice).toBe(draft.lines[index].unitPrice);
      expect(toDecimal(line.unitPrice).isNegative()).toBe(false);
      expect(line.taxRate).toBe(draft.lines[index].taxRate);
      expect(line.taxCategory).toBe(draft.lines[index].taxCategory);
    });
  });

  // Ehrlich gesagt, was dieser Test leistet: Er pinnt die *Zusage* fest — im
  // Dokument steht nie "-0" —, nicht den Zweig in `negate`, der sie einloest.
  // Die Gegenprobe am 27.08.2026 hat gezeigt, dass dieser Zweig unerreichbar
  // ist: decimal.js fuehrt das Vorzeichen der Null zwar intern weiter
  // (`isNegative()` bleibt true), serialisiert es ueber `toString()` aber nie.
  // Der Test bleibt trotzdem stehen — er greift, wenn die Geldschicht einmal
  // ausgetauscht wird, und genau dann faellt es sonst niemandem auf.
  test("schreibt bei der Menge null keine negative Null", () => {
    const draft = FIXTURES[0].draft;

    const storno = buildStornoDraft({
      original: alsFestgeschrieben(draft),
      items: alsPositionen(draft).map((item) => ({ ...item, quantity: numeric("0") })),
      issueDate: "2026-08-27",
      reason: null,
    });

    for (const line of storno.lines) {
      expect(line.quantity).toBe("0");
    }
  });

  test("ist involutorisch: der Storno des Storno traegt wieder die Ausgangsmengen", () => {
    const draft = FIXTURES[0].draft;
    const storno = stornoZu(draft);
    const zurueck = stornoZu(storno);

    zurueck.lines.forEach((line, index) => {
      expect(toDecimal(line.quantity).equals(toDecimal(draft.lines[index].quantity))).toBe(true);
    });
  });
});

describe("buildStornoDraft — was vom Original uebernommen wird", () => {
  const draft = FIXTURES[0].draft;

  test("traegt 384, die Vorgaenger-Referenz und das Leistungsdatum des Originals", () => {
    const storno = stornoZu(draft);

    expect(storno.documentType).toBe(384);
    expect(storno.precedingInvoice).toEqual({
      number: "RE-2026-0001",
      issueDate: draft.issueDate,
    });
    // Storniert wird der Umsatz von damals, ausgestellt wird heute.
    expect(storno.serviceDate).toBe(draft.serviceDate);
    expect(storno.issueDate).toBe("2026-08-27");
    expect(storno.buyerReference).toBe(draft.buyerReference);
    expect(storno.currency).toBe(draft.currency);
    expect(storno.outputMode).toBe(draft.outputMode);
  });

  test("nimmt den Verkaeufer aus dem Snapshot, nicht aus dem heutigen Profil", () => {
    const heute = { ...draft.seller, legalName: "Umbenannt GmbH" };
    const storno = buildStornoDraft({
      original: alsFestgeschrieben(draft, { seller_snapshot: draft.seller }),
      items: alsPositionen(draft),
      issueDate: "2026-08-27",
      reason: null,
    });

    expect(storno.seller.legalName).toBe(draft.seller.legalName);
    expect(storno.seller.legalName).not.toBe(heute.legalName);
  });

  test("uebernimmt den § 19-Zustand aus den Spalten des Belegs (Befund N2)", () => {
    const klein = FIXTURES.find((fixture) => fixture.draft.smallBusiness.active);
    expect(klein, "kein Kleinunternehmer-Fixture vorhanden").toBeDefined();

    const storno = stornoZu(klein!.draft);
    expect(storno.smallBusiness.active).toBe(true);
    expect(storno.smallBusiness.note).toBe(klein!.draft.smallBusiness.note);
  });

  test("nennt die Originalnummer in BT-22, auch ohne Grund", () => {
    expect(stornoZu(draft, null).notes).toContain("RE-2026-0001");

    const mitGrund = stornoZu(draft, "  Leistung nicht erbracht.  ");
    expect(mitGrund.notes).toContain("RE-2026-0001");
    expect(mitGrund.notes).toContain("Leistung nicht erbracht.");
  });
});

describe("buildStornoDraft — die Abbruchbedingungen", () => {
  const draft = FIXTURES[0].draft;

  test("verweigert eine Rechnung ohne Nummer", () => {
    expect(() =>
      buildStornoDraft({
        original: alsFestgeschrieben(draft, { number: null }),
        items: alsPositionen(draft),
        issueDate: "2026-08-27",
        reason: null,
      }),
    ).toThrow(StornoBuildError);
  });

  test("verweigert eine Rechnung ohne verwertbaren Verkaeufer-Snapshot", () => {
    expect(() =>
      buildStornoDraft({
        original: alsFestgeschrieben(draft, { seller_snapshot: null }),
        items: alsPositionen(draft),
        issueDate: "2026-08-27",
        reason: null,
      }),
    ).toThrow(StornoBuildError);
  });

  test("verweigert eine Rechnung ohne Position", () => {
    expect(() =>
      buildStornoDraft({
        original: alsFestgeschrieben(draft),
        items: [],
        issueDate: "2026-08-27",
        reason: null,
      }),
    ).toThrow(StornoBuildError);
  });
});

describe("stornoGuard", () => {
  const draft = FIXTURES[0].draft;

  test("laesst die festgeschriebene 380er Rechnung durch", () => {
    expect(stornoGuard(alsFestgeschrieben(draft)).ok).toBe(true);
  });

  test.each([
    ["Entwurf", { status: "draft" }],
    ["bereits storniert", { status: "cancelled" }],
    ["Storno-Beleg", { document_type: 384, cancels_invoice_id: ORIGINAL_ID }],
  ] as const)("weist %s ab", (_fall, ueberschreiben) => {
    const ergebnis = stornoGuard(alsFestgeschrieben(draft, ueberschreiben));

    expect(ergebnis.ok).toBe(false);
    // Keine leere Ablehnung: Die Detailansicht, die Vorschauseite und der Route
    // Handler zeigen genau diesen Text.
    expect(ergebnis.ok === false && ergebnis.message.length).toBeGreaterThan(0);
  });
});

describe("parseStornoReason", () => {
  test("trimmt und macht aus Leerraum ein fehlendes Feld", () => {
    expect(parseStornoReason("  Grund  ")).toEqual({ ok: true, reason: "Grund" });
    expect(parseStornoReason("   ")).toEqual({ ok: true, reason: null });
    expect(parseStornoReason(null)).toEqual({ ok: true, reason: null });
    expect(parseStornoReason(undefined)).toEqual({ ok: true, reason: null });
  });

  test("laesst die Hoechstlaenge zu und weist erst darueber ab", () => {
    expect(parseStornoReason("x".repeat(STORNO_REASON_MAX)).ok).toBe(true);

    const zuLang = parseStornoReason("x".repeat(STORNO_REASON_MAX + 1));
    expect(zuLang.ok).toBe(false);
    // Die Meldung wird woertlich angezeigt — ein leerer Text waere eine
    // Ablehnung ohne Begruendung (Befund B5).
    expect(zuLang.ok === false && zuLang.message).toContain(String(STORNO_REASON_MAX));
  });
});
