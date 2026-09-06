import { describe, expect, it } from "vitest";

import {
  apiOrgFailureFor,
  selectActiveOrg,
  selectableOrgs,
  type MembershipRow,
} from "@/lib/tenant/active-org";

/**
 * Spec 03, Review 06.09.2026 — Befunde S5 und S2.
 *
 * Die Mandanten-Aufloesung ist die eine Stelle, gegen die jedes Feature
 * arbeitet, und war bis hierher nur durch `scripts/e2e-mandant.ts` gedeckt —
 * ein Skript, das die laufende App und `E2E_PASSWORD` braucht und deshalb in
 * keiner Pipeline laeuft. Dieselbe Lage wie der Drift-Test in Spec 14 vor S1.
 *
 * Was hier steht, ist die Entscheidung ohne Cookie-Jar und ohne Datenbank; die
 * DB-Haelfte steht in `supabase/tests/03-mandanten-kontext.test.sql`, die
 * HTTP-Haelfte weiterhin im E2E-Skript.
 */

const ORG_A = { id: "11111111-1111-1111-1111-111111111111", name: "Alpha GmbH" };
const ORG_B = { id: "22222222-2222-2222-2222-222222222222", name: "Beta GmbH" };

function row(
  org: { id: string; name: string },
  deletedAt: string | null = null,
): MembershipRow {
  return { organizations: { ...org, deleted_at: deletedAt } };
}

describe("selectableOrgs", () => {
  it("nimmt aktive Mandanten in der Reihenfolge der Abfrage", () => {
    expect(selectableOrgs([row(ORG_A), row(ORG_B)])).toEqual([ORG_A, ORG_B]);
  });

  it("laesst stillgelegte Mandanten weg", () => {
    expect(selectableOrgs([row(ORG_A, "2026-09-01T03:15:00Z"), row(ORG_B)])).toEqual([
      ORG_B,
    ]);
  });

  it("uebersteht eine Mitgliedschaft ohne Organisation", () => {
    expect(selectableOrgs([{ organizations: null }, row(ORG_B)])).toEqual([ORG_B]);
  });

  it("gibt fuer einen ausschliesslich stillgelegten Bestand nichts zurueck", () => {
    expect(selectableOrgs([row(ORG_A, "2026-09-01T03:15:00Z")])).toEqual([]);
  });
});

describe("selectActiveOrg", () => {
  it("folgt einer gueltigen Cookie-Wahl", () => {
    expect(selectActiveOrg([ORG_A, ORG_B], ORG_B.id)).toEqual(ORG_B);
  });

  it("faellt ohne Cookie auf die aelteste Mitgliedschaft zurueck", () => {
    expect(selectActiveOrg([ORG_A, ORG_B], undefined)).toEqual(ORG_A);
  });

  it("ignoriert einen Cookie-Wert, der zu keiner eigenen Mitgliedschaft gehoert", () => {
    // Der Kern der Mandantentrennung auf Anwendungsseite: Ein fremder oder
    // erfundener Wert aktiviert nichts, er faellt auf die Vorgabe zurueck.
    const fremd = "99999999-9999-9999-9999-999999999999";
    expect(selectActiveOrg([ORG_A, ORG_B], fremd)).toEqual(ORG_A);
  });

  it("ignoriert Muellwerte und leere Strings", () => {
    expect(selectActiveOrg([ORG_A], "nicht-mal-eine-uuid")).toEqual(ORG_A);
    expect(selectActiveOrg([ORG_A], "")).toEqual(ORG_A);
  });

  it("waehlt aus einem leeren Bestand nichts", () => {
    expect(selectActiveOrg([], ORG_A.id)).toBeNull();
  });
});

describe("apiOrgFailureFor", () => {
  it("trennt „nicht angemeldet“ von „kein Mandant“ von „nicht pruefbar“", () => {
    expect(apiOrgFailureFor("no-session").status).toBe(401);
    expect(apiOrgFailureFor("no-org").status).toBe(409);
    expect(apiOrgFailureFor("unavailable").status).toBe(503);
  });

  it("meldet einen Ausfall nicht als abgelaufene Sitzung", () => {
    // Der Befund selbst: Vorher lief dieser Fall als 401 „Nicht angemeldet."
    // heraus, und der Client schickte einen angemeldeten Nutzer zum Login.
    const failure = apiOrgFailureFor("unavailable");
    expect(failure.status).not.toBe(401);
    expect(failure.error).not.toMatch(/angemeldet/i);
  });

  it("traegt zu jedem Zustand einen Text, der die naechste Handlung nennt", () => {
    for (const state of ["no-session", "no-org", "unavailable"] as const) {
      expect(apiOrgFailureFor(state).error.length).toBeGreaterThan(20);
    }
  });
});
