import { describe, expect, it } from "vitest";

import { advanceIncomingJob, type IncomingJob } from "@/lib/incoming/stage";

/**
 * Spec 25: `advanceIncomingJob` nimmt den Client vom Aufrufer. Der Worker
 * uebergibt seinen Service-Client, der RLS umgeht — deshalb muss **jede**
 * Abfrage in der Stufe ausdruecklich auf `organization_id` filtern. Dieser
 * Test haelt das fest: Er zeichnet alle Abfragen auf und verlangt den Filter.
 */

const ORG = "11111111-1111-4111-8111-111111111111";

type Query = { table: string; calls: Array<[string, unknown[]]> };

function recorder(rows: Record<string, unknown>) {
  const queries: Query[] = [];
  const client = {
    from(table: string) {
      const query: Query = { table, calls: [] };
      queries.push(query);
      const chain: unknown = new Proxy(
        {},
        {
          get(_t, method: string) {
            if (method === "then") return undefined;
            if (method === "maybeSingle" || method === "single") {
              return async () => ({ data: rows[table] ?? null, error: null });
            }
            return (...args: unknown[]) => {
              query.calls.push([method, args]);
              return chain;
            };
          },
        },
      );
      return chain;
    },
  };
  return { client: client as unknown as Parameters<typeof advanceIncomingJob>[0], queries };
}

function job(over: Partial<IncomingJob>): IncomingJob {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    organization_id: ORG,
    kind: "incoming_invoice",
    status: "uploaded",
    file_type: "pdf",
    source_path: null,
    incoming_invoice_id: null,
    worker_route: null,
    origin: "folder",
    error_code: null,
    error_text: null,
    ...over,
  } as IncomingJob;
}

function filtersOrg(query: Query): boolean {
  return query.calls.some(([m, a]) => m === "eq" && a[0] === "organization_id" && a[1] === ORG);
}

describe("advanceIncomingJob: Mandantenfilter bei fremdem Client", () => {
  it("fragt den Beleg eines extrahierten Jobs nur im eigenen Mandanten ab", async () => {
    const { client, queries } = recorder({ incoming_invoices: { id: "i", validated_at: "2026-11-21", source: "zugferd" } });

    const out = await advanceIncomingJob(
      client,
      job({ status: "extracted", incoming_invoice_id: "33333333-3333-4333-8333-333333333333" }),
      ORG,
    );

    expect(out.status).toBe("extracted");
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) expect(filtersOrg(q), q.table).toBe(true);
  });

  it("schreibt einen Fehlschlag nur im eigenen Mandanten", async () => {
    // Pfad fehlt → `fail` setzt den Job auf parsing und dann failed.
    const { client, queries } = recorder({});

    const out = await advanceIncomingJob(client, job({ source_path: null }), ORG);

    expect(out.status).toBe("failed");
    const writes = queries.filter((q) => q.calls.some(([m]) => m === "update"));
    expect(writes.length).toBeGreaterThan(0);
    for (const q of writes) expect(filtersOrg(q), q.table).toBe(true);
  });

  it("ruehrt keinen Job anderer Art an", async () => {
    const { client, queries } = recorder({});
    const out = await advanceIncomingJob(client, job({ kind: "outgoing_draft" }), ORG);
    expect(out.code).toBe("wrong_kind");
    expect(queries).toHaveLength(0);
  });
});
