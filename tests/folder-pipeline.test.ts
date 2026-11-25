import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/incoming/stage", () => ({
  advanceIncomingJob: vi.fn(),
  validateIncomingInvoice: vi.fn(),
}));

import { resumeFolderJobs } from "../worker/folder-pipeline";

type Call = { method: string; args: unknown[] };

/** Zeichnet jede Abfrage-Kette auf; liefert je Kette die vorgegebenen Zeilen. */
function recordingSupabase(rowsPerQuery: unknown[][]) {
  const queries: Call[][] = [];
  let index = 0;
  const from = (table: string) => {
    const calls: Call[] = [{ method: "from", args: [table] }];
    queries.push(calls);
    const rows = rowsPerQuery[index++] ?? [];
    const chain: unknown = new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === "then") {
            return (resolve: (v: unknown) => void) => resolve({ data: rows, error: null });
          }
          if (prop === "maybeSingle") return async () => ({ data: null, error: null });
          return (...args: unknown[]) => {
            calls.push({ method: prop, args });
            return chain;
          };
        },
      },
    );
    return chain;
  };
  return { client: { from } as never, queries };
}

// Nebenbefund Review Spec 25: Das Fenster des Wiederanlaufs bestand ab 20
// Ordner-Belegen nur noch aus erledigten Jobs (fertige Jobs bleiben auf
// `extracted`). Erledigt heisst: Beleg geprueft (`validated_at`).
describe("resumeFolderJobs", () => {
  it("nimmt erledigte Jobs (Beleg geprueft) nicht ins Fenster", async () => {
    const { client, queries } = recordingSupabase([[], []]);

    await resumeFolderJobs(client, ["org-1"]);

    const extracted = queries.find((q) =>
      q.some((c) => c.method === "eq" && c.args[0] === "status" && c.args[1] === "extracted"),
    );
    expect(extracted, "eigene Abfrage fuer extracted").toBeDefined();
    expect(extracted).toContainEqual({ method: "is", args: ["incoming_invoices.validated_at", null] });

    const early = queries.find((q) => q.some((c) => c.method === "in" && c.args[0] === "status"));
    expect(early?.find((c) => c.method === "in" && c.args[0] === "status")?.args[1]).toEqual(["uploaded", "parsing"]);
  });

  it("ohne Mandanten keine Abfrage", async () => {
    const { client, queries } = recordingSupabase([]);
    expect(await resumeFolderJobs(client, [])).toBe(0);
    expect(queries).toHaveLength(0);
  });
});
