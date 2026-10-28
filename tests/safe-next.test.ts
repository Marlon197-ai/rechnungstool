import { describe, expect, it } from "vitest";

import { safeNext } from "../src/lib/auth/safe-next";

/**
 * Review 02.10.2026, N1: Open Redirect über `next=/%09/…` in `/auth/confirm`.
 * Jeder durchgelassene Wert wird hier zusätzlich so aufgelöst, wie der Browser
 * den `Location`-Header auflöst — das Ziel muss auf dem eigenen Origin bleiben.
 */

const ORIGIN = "https://app.example";

function landsOnOwnOrigin(next: string): boolean {
  return new URL(next, ORIGIN).origin === ORIGIN;
}

describe("safeNext", () => {
  it.each([
    "/\t/evil.example",
    "/\n/evil.example",
    "/\r/evil.example",
    "/\u0000/evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\\/evil.example",
    "/.//evil.example",
    "https://evil.example",
    "evil.example",
    "javascript:alert(1)",
    "",
  ])("weist %j ab", (raw) => {
    expect(safeNext(raw, ORIGIN)).toBe("/");
  });

  it("weist ein fehlendes Ziel ab", () => {
    expect(safeNext(null, ORIGIN)).toBe("/");
  });

  it.each([
    ["/", "/"],
    ["/rechnungen", "/rechnungen"],
    ["/rechnungen?status=draft#oben", "/rechnungen?status=draft#oben"],
    ["/a/../einstellungen", "/einstellungen"],
  ])("lässt das interne Ziel %j durch", (raw, expected) => {
    expect(safeNext(raw, ORIGIN)).toBe(expected);
  });

  it("liefert nie ein Ziel außerhalb des eigenen Origins", () => {
    const candidates = ["/\t/x.example", "/%09/x.example", "/.//x.example", "/%2F%2Fx.example", "/@x.example"];
    for (const raw of candidates) {
      expect(landsOnOwnOrigin(safeNext(raw, ORIGIN))).toBe(true);
    }
  });
});
