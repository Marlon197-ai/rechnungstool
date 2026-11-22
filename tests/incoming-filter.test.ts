import { describe, expect, test } from "vitest";

import { parseIncomingFilter, WAITING_STATUSES } from "@/lib/incoming/filter";
import { findingText, INCOMING_STATUS_LABEL, REJECTION_REASONS } from "@/lib/incoming/labels";
import { INCOMING_STATUSES } from "@/lib/incoming/schema";
import { Constants } from "@/lib/supabase/types";

/**
 * Listenfilter und Anzeige-Texte der Eingangsseite (Spec 20).
 *
 * Der Filter kommt aus der URL und ist damit Nutzereingabe: Unbekanntes faellt
 * auf „alle" zurueck, statt zu werfen oder ungeprueft in eine Abfrage zu laufen.
 */
describe("parseIncomingFilter", () => {
  test("leer → alle", () => {
    expect(parseIncomingFilter({})).toEqual({ status: null, withErrors: false, waiting: false });
  });

  test("bekannter Status und Fehlerfilter", () => {
    expect(parseIncomingFilter({ status: "needs_review", fehler: "1" })).toEqual({
      status: "needs_review",
      withErrors: true,
      waiting: false,
    });
  });

  test("wartet=1 → Filter „wartet auf Prüfung“", () => {
    expect(parseIncomingFilter({ wartet: "1" }).waiting).toBe(true);
    expect(parseIncomingFilter({ wartet: "0" }).waiting).toBe(false);
    expect(WAITING_STATUSES).toEqual(["checked", "needs_review"]);
  });

  test.each([["approved,rejected"], ["status.eq.approved"], ["DROP"], [""]])("unbekannter Status %s → alle", (status) => {
    expect(parseIncomingFilter({ status }).status).toBeNull();
  });

  test("mehrfacher Parameter: der erste zaehlt", () => {
    expect(parseIncomingFilter({ status: ["checked", "approved"] }).status).toBe("checked");
  });
});

describe("Befund-Texte", () => {
  test("bekannter Code → Klartext", () => {
    expect(findingText("duplicate_external_number")).toContain("Nummer");
  });

  test("KoSIT-Regel → Regel-ID", () => {
    expect(findingText("kosit_br_de_15")).toBe("Regel BR-DE-15 der E-Rechnungs-Norm verletzt.");
  });

  test("unbekannter Code → der Code selbst", () => {
    expect(findingText("irgendwas_neues")).toBe("irgendwas_neues");
  });

  test("Ablehnungsgruende = DB-Enum incoming_rejection_reason (generierte Typen)", () => {
    expect([...REJECTION_REASONS]).toEqual([...Constants.public.Enums.incoming_rejection_reason]);
  });

  test("Status-Liste = DB-Enum, jeder Status hat einen Text", () => {
    expect([...INCOMING_STATUSES]).toEqual([...Constants.public.Enums.incoming_invoice_status]);
    expect(Object.keys(INCOMING_STATUS_LABEL).sort()).toEqual([...INCOMING_STATUSES].sort());
  });
});
