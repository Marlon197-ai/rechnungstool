import { describe, expect, it } from "vitest";

import {
  acknowledgedCount,
  canConfirm,
  fieldLabel,
  formFieldName,
  pendingFields,
  reasonText,
  resolvePending,
  REASON_TEXT,
} from "@/lib/import/review";
import type { FieldConfidenceMap } from "@/lib/import/extraction";

/**
 * Das Confirm-Gate des Import-Reviews (Spec 11, Review 01.09.2026, S1 + S4).
 *
 * **Warum diese Datei existiert, obwohl `scripts/check-review.ts` dieselben
 * Module prueft.** Dieselbe Begruendung wie bei `tests/import.test.ts`: Das
 * Skript ist gruen, laeuft aber nur von Hand. Die CI faehrt `npm test`, und
 * dort stand von Spec 11 bisher nichts — dieselbe Klasse wie B6 (08),
 * `parseInvoiceFilter` (09) und `check-import` (10).
 *
 * **Was das Skript nicht sehen konnte.** `check-review.ts` prueft die
 * Markierungen gegen ein Formular mit *fester* Positionsliste. Im Browser ist
 * sie es nicht: Positionen sind loeschbar und ergaenzbar. Eine Markierung
 * haengt aber am Zeilenindex des Dokuments (`lines.1.unitPrice`). Wird die
 * markierte Position geloescht, verschwindet ihr Eingabefeld — und mit ihm die
 * Moeglichkeit, sie zu bestaetigen. Das Gate blieb zu, ohne Ausweg (S1).
 *
 * Der Abschnitt „Positionsliste veraendert sich" ist deshalb der Kern dieser
 * Datei; alles davor haelt die Grundlagen fest, auf denen er steht.
 */

/** Baut eine Markierung, wie sie der Zwei-Pass-Vergleich erzeugt. */
function unsure(...paths: string[]): FieldConfidenceMap {
  return Object.fromEntries(
    paths.map((path) => [path, { level: "unsure" as const, reasons: ["pass_mismatch" as const] }]),
  );
}

describe("formFieldName — Extraktionspfad zu Formularfeld", () => {
  it("laesst ein Kopffeld unveraendert", () => {
    expect(formFieldName("issueDate")).toBe("issueDate");
  });

  it("flacht den Empfaenger ab", () => {
    expect(formFieldName("buyer.addressLine1")).toBe("buyerAddressLine1");
  });

  it("schreibt eine Position in Klammern", () => {
    expect(formFieldName("lines.12.unitPrice")).toBe("lines[12].unitPrice");
  });
});

describe("pendingFields — was ueberhaupt zur Aufgabe wird", () => {
  it("macht aus einem unsicheren Feld eine Aufgabe", () => {
    const pending = pendingFields(unsure("buyer.vatId"));
    expect(pending.map((field) => field.path)).toEqual(["buyer.vatId"]);
    expect(pending[0]?.field).toBe("buyerVatId");
  });

  it("laesst sichere Felder in Ruhe", () => {
    expect(pendingFields({ "buyer.name": { level: "certain", reasons: [] } })).toEqual([]);
  });

  it("erzeugt keine Aufgabe fuer Felder ohne Eingabefeld", () => {
    // Die Rechnungsnummer vergibt der Nummernkreis, die Summen die Engine.
    // Eine Aufgabe daraus waere unerfuellbar — der Nutzer saehe kein Feld.
    const pending = pendingFields(unsure("invoiceNumber", "documentTotals.gross"));
    expect(pending).toEqual([]);
  });

  it("ordnet stabil, unabhaengig von der Einfuegereihenfolge", () => {
    const forward = pendingFields(unsure("buyer.vatId", "issueDate"));
    const backward = pendingFields(unsure("issueDate", "buyer.vatId"));
    expect(backward.map((f) => f.path)).toEqual(forward.map((f) => f.path));
  });
});

describe("canConfirm — das Gate selbst", () => {
  const pending = pendingFields(unsure("issueDate", "lines.0.unitPrice"));

  it("bleibt zu, solange etwas offen ist", () => {
    expect(canConfirm(pending, new Set(["issueDate"]))).toBe(false);
  });

  it("oeffnet, wenn jede Markierung bestaetigt ist", () => {
    expect(canConfirm(pending, new Set(["issueDate", "lines.0.unitPrice"]))).toBe(true);
  });

  it("laesst sich nicht durch die richtige Anzahl falscher Felder oeffnen", () => {
    expect(canConfirm(pending, new Set(["issueDate", "buyer.name"]))).toBe(false);
    expect(acknowledgedCount(pending, new Set(["issueDate", "buyer.name"]))).toBe(1);
  });

  it("ist ohne Markierung sofort offen", () => {
    expect(canConfirm([], new Set())).toBe(true);
  });
});

describe("resolvePending — die Positionsliste veraendert sich (Befund S1)", () => {
  const confidence = unsure("buyer.vatId", "lines.0.quantity", "lines.1.unitPrice");
  const pending = pendingFields(confidence);

  it("laesst alles stehen, solange nichts bewegt wurde", () => {
    const visible = resolvePending(pending, [0, 1]);
    expect(visible.map((field) => field.path)).toEqual([
      "buyer.vatId",
      "lines.0.quantity",
      "lines.1.unitPrice",
    ]);
    expect(visible.map((field) => field.field)).toEqual([
      "buyerVatId",
      "lines[0].quantity",
      "lines[1].unitPrice",
    ]);
  });

  it("nimmt die Markierung einer geloeschten Position aus dem Gate", () => {
    // Der Kern von S1: Position 2 ist weg, ihr Einzelpreis steht in keiner
    // Rechnung mehr — es gibt nichts zu bestaetigen und nichts zu sperren.
    const visible = resolvePending(pending, [0]);
    expect(visible.map((field) => field.path)).toEqual(["buyer.vatId", "lines.0.quantity"]);
  });

  it("fuehrt aus dem Gate heraus, statt es zur Sackgasse zu machen", () => {
    // Vorher: `canConfirm` blieb `false`, weil `lines.1.unitPrice` gefordert
    // blieb, obwohl kein Feld dafuer mehr existierte.
    const visible = resolvePending(pending, [0]);
    expect(canConfirm(visible, new Set(["buyer.vatId", "lines.0.quantity"]))).toBe(true);
  });

  it("laesst die Markierung mitwandern, wenn eine Position davor faellt", () => {
    // Position 1 geloescht: Was aus Zeile 1 des Dokuments kam, steht jetzt an
    // erster Stelle. Der Pfad bleibt der des Dokuments, das Feld folgt dem
    // Formular — sonst zeigte die Markierung auf einen fremden Wert.
    const visible = resolvePending(pending, [1]);
    expect(visible.map((field) => field.path)).toEqual(["buyer.vatId", "lines.1.unitPrice"]);
    expect(visible.map((field) => field.field)).toEqual(["buyerVatId", "lines[0].unitPrice"]);
  });

  it("beschriftet die verschobene Position mit ihrer neuen Nummer", () => {
    const visible = resolvePending(pending, [1]);
    expect(visible.map((field) => field.label)).toEqual([
      "USt-IdNr.",
      "Position 1: Einzelpreis",
    ]);
  });

  it("markiert eine im Review neu angelegte Position nie", () => {
    // `null` heisst: kommt nicht aus dem Dokument. Die Extraktion hat darueber
    // nichts behauptet, also gibt es auch nichts zu pruefen.
    const visible = resolvePending(pending, [0, 1, null]);
    expect(visible.filter((field) => field.field.startsWith("lines[2]"))).toEqual([]);
  });

  it("laesst Kopf- und Empfaengerfelder von der Positionsliste unberuehrt", () => {
    expect(resolvePending(pending, []).map((field) => field.path)).toEqual(["buyer.vatId"]);
  });

  it("zaehlt eine Bestaetigung nicht mit, deren Position verschwunden ist", () => {
    // Der Nutzer hatte `lines.1.unitPrice` quittiert und die Position danach
    // geloescht. Die alte Quittung bleibt im Set — der Fortschritt darf sie
    // trotzdem nicht als erledigte Aufgabe zeigen.
    const visible = resolvePending(pending, [0]);
    const acknowledged = new Set(["lines.1.unitPrice"]);
    expect(acknowledgedCount(visible, acknowledged)).toBe(0);
    expect(visible.length).toBe(2);
  });
});

describe("Klartext — keine Markierung ohne Erklaerung", () => {
  it("gibt jeder Begruendung einen Satz", () => {
    for (const text of Object.values(REASON_TEXT)) {
      expect(text.length).toBeGreaterThan(10);
    }
  });

  it("verkettet mehrere Begruendungen", () => {
    expect(reasonText({ reasons: ["missing", "not_a_date"] })).toBe(
      `${REASON_TEXT.missing} ${REASON_TEXT.not_a_date}`,
    );
  });

  it("zaehlt Positionen fuer den Nutzer ab 1", () => {
    expect(fieldLabel("lines.2.quantity")).toBe("Position 3: Menge");
  });

  it("laesst keinen rohen Pfad beim Nutzer landen", () => {
    const paths = pendingFields(
      unsure("issueDate", "serviceDate", "buyerReference", "notes", "buyer.name", "buyer.city"),
    );
    for (const field of paths) {
      expect(typeof field.label).toBe("string");
      expect(field.label).not.toBe("");
      expect(field.label).not.toBe(field.path);
    }
  });
});
