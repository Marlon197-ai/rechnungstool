import { describe, expect, test } from "vitest";

import {
  QUOTE_STATUSES,
  canDecide,
  canInvoice,
  canIssue,
  canSupersede,
  isExpired,
  isQuoteStatus,
} from "@/lib/quote/status";

/**
 * Spec 23 B — Statusregeln (guidelines 035 P. 10, Entscheidungen A und C).
 * Die Datenbank erzwingt dieselben Regeln (SQL-Test 26); hier wird nur
 * geprueft, dass die Oberflaeche nichts anbietet, was dort scheitert.
 */
describe("Statusregeln", () => {
  const table = {
    draft: { issue: true, invoice: true, decide: false, supersede: false },
    sent: { issue: false, invoice: true, decide: true, supersede: true },
    accepted: { issue: false, invoice: true, decide: true, supersede: true },
    declined: { issue: false, invoice: false, decide: true, supersede: true },
    invoiced: { issue: false, invoice: false, decide: false, supersede: false },
  } as const;

  test.each(QUOTE_STATUSES)("%s", (status) => {
    expect({
      issue: canIssue(status),
      invoice: canInvoice(status),
      decide: canDecide(status),
      supersede: canSupersede(status),
    }).toEqual(table[status]);
  });

  test("isQuoteStatus lehnt Fremdwerte ab", () => {
    expect(isQuoteStatus("sent")).toBe(true);
    expect(isQuoteStatus("cancelled")).toBe(false);
    expect(isQuoteStatus(["sent"])).toBe(false);
    expect(isQuoteStatus(undefined)).toBe(false);
  });

  test("abgelaufen nur bei versendet und ueberschrittener Frist", () => {
    expect(isExpired("sent", "2026-11-19", "2026-11-20")).toBe(true);
    expect(isExpired("sent", "2026-11-20", "2026-11-20")).toBe(false);
    expect(isExpired("accepted", "2026-11-01", "2026-11-20")).toBe(false);
    expect(isExpired("draft", "2026-11-01", "2026-11-20")).toBe(false);
  });
});
