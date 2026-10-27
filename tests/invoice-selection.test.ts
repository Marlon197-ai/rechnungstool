import { describe, expect, it } from "vitest";

import { MAX_SELECTION, selectedIds } from "../src/lib/invoice/selection";

/**
 * Review 02.10.2026, N3: `deleteDrafts` ist eine Server Action und damit ein
 * öffentlicher Endpunkt. Ihr Argument ist, was der Aufrufer schickt.
 */

const A = "6f0c1b9e-2a34-4c7d-9e51-0a1b2c3d4e5f";
const B = "7a1d2c0f-3b45-4d8e-8f62-1b2c3d4e5f60";

describe("selectedIds", () => {
  it.each([null, undefined, "abc", 42, { 0: A, length: 1 }])("weist %j ab, ohne zu werfen", (value) => {
    expect(selectedIds(value)).toEqual([]);
  });

  it("behält nur gültige Ids und entfernt Dubletten", () => {
    expect(selectedIds([A, "kein-uuid", 7, A.toUpperCase(), B])).toEqual([A, B]);
  });

  it("weist eine Auswahl über der Obergrenze ganz ab", () => {
    expect(selectedIds(Array.from({ length: MAX_SELECTION + 1 }, () => A))).toEqual([]);
  });
});
