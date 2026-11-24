import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import { archiveArtifacts, ArtifactMismatchError, decideArtifact } from "@/lib/invoice/archive";

const sha = (bytes: Uint8Array | string) =>
  createHash("sha256").update(typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes).digest("hex");

const ORG = "11111111-1111-4111-8111-111111111111";
const INV = "22222222-2222-4222-8222-222222222222";
const PDF_PATH = `${ORG}/${INV}/zugferd.pdf`;

// Review A-M1: Was wird mit einem Archiv-Objekt gemacht?
describe("A-M1: decideArtifact", () => {
  const server = sha("server");
  const forged = sha("gefaelscht");

  it("Objekt passt zu einer Reservierung → bestaetigen, ohne neu zu erzeugen", () => {
    expect(decideArtifact({ storedHash: server, refs: [forged.replace(/./, "0"), server] })).toEqual({
      action: "confirm",
      sha256: server,
    });
  });

  it("alles andere braucht die Neuerzeugung", () => {
    expect(decideArtifact({ storedHash: forged, refs: [server] })).toEqual({ action: "regenerate" });
    expect(decideArtifact({ storedHash: null, refs: [server] })).toEqual({ action: "regenerate" });
    expect(decideArtifact({ storedHash: server, refs: [] })).toEqual({ action: "regenerate" });
  });

  it("nach der Neuerzeugung: fremdes Objekt mit Referenz → reparieren", () => {
    expect(decideArtifact({ storedHash: forged, refs: [server], regeneratedHash: server })).toEqual({ action: "archive" });
  });

  it("fehlendes Objekt → ablegen, auch im Altbestand", () => {
    expect(decideArtifact({ storedHash: null, refs: [], regeneratedHash: server })).toEqual({ action: "archive" });
  });

  it("Altbestand gleich der Neuerzeugung → ablegen/bestaetigen", () => {
    expect(decideArtifact({ storedHash: server, refs: [], regeneratedHash: server })).toEqual({ action: "archive" });
  });

  it("Altbestand weicht ab → sperren, nie loeschen", () => {
    expect(decideArtifact({ storedHash: forged, refs: [], regeneratedHash: server })).toEqual({
      action: "block_legacy",
    });
  });
});

/** Storage und RPC wie Supabase, im Speicher. */
function fakeSupabase(initial: Record<string, Uint8Array> = {}) {
  const objects = new Map(Object.entries(initial));
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const removed: string[] = [];
  // Ein Innentaeter, der nach jedem Loeschen sofort wieder unterschiebt.
  let reForge: Uint8Array | null = null;

  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      return { data: null, error: null };
    },
    storage: {
      from: () => ({
        upload: async (path: string, body: Uint8Array) => {
          if (objects.has(path)) return { data: null, error: { message: "The resource already exists" } };
          objects.set(path, body);
          return { data: { path }, error: null };
        },
        download: async (path: string) => {
          const bytes = objects.get(path);
          if (!bytes) return { data: null, error: { message: "not found" } };
          return { data: new Blob([bytes as BlobPart]), error: null };
        },
        remove: async (paths: string[]) => {
          for (const p of paths) {
            objects.delete(p);
            removed.push(p);
            if (reForge) objects.set(p, reForge);
          }
          return { data: [], error: null };
        },
      }),
    },
  };
  return {
    client: client as never,
    objects,
    rpcCalls,
    removed,
    setReForge: (bytes: Uint8Array) => {
      reForge = bytes;
    },
  };
}

describe("A-M1: archiveArtifacts bestaetigt und repariert", () => {
  const pdf = new TextEncoder().encode("%PDF echt");
  const forged = new TextEncoder().encode("%PDF gefaelscht");

  beforeEach(() => {
    vi.stubEnv("FINALIZE_GATE_SECRET", "test-gate");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const fns = (calls: Array<{ fn: string }>) => calls.map((c) => c.fn);

  it("frisch abgelegt → bestaetigt mit der Pruefsumme des Erzeugten", async () => {
    const sb = fakeSupabase();
    const result = await archiveArtifacts({ supabase: sb.client, organizationId: ORG, invoiceId: INV, pdf, xml: null });

    expect(result[0]?.state).toBe("uploaded");
    expect(fns(sb.rpcCalls)).toEqual(["reserve_invoice_artifact_upload", "confirm_invoice_artifact"]);
    expect(sb.rpcCalls[1]?.args).toMatchObject({ p_kind: "zugferd_pdf", p_sha256: sha(pdf) });
  });

  it("byte-gleich vorhanden → bestaetigt, nichts geloescht", async () => {
    const sb = fakeSupabase({ [PDF_PATH]: pdf });
    const result = await archiveArtifacts({ supabase: sb.client, organizationId: ORG, invoiceId: INV, pdf, xml: null });

    expect(result[0]?.state).toBe("verified");
    expect(sb.removed).toEqual([]);
    expect(fns(sb.rpcCalls)).toContain("confirm_invoice_artifact");
  });

  it("untergeschoben → markiert, entfernt, neu abgelegt, bestaetigt", async () => {
    const sb = fakeSupabase({ [PDF_PATH]: forged });
    const result = await archiveArtifacts({ supabase: sb.client, organizationId: ORG, invoiceId: INV, pdf, xml: null });

    expect(result[0]?.state).toBe("repaired");
    expect(sb.removed).toEqual([PDF_PATH]);
    expect(sha(sb.objects.get(PDF_PATH)!)).toBe(sha(pdf));
    expect(fns(sb.rpcCalls)).toEqual([
      "reserve_invoice_artifact_upload",
      "quarantine_invoice_artifact",
      "reserve_invoice_artifact_upload",
      "confirm_invoice_artifact",
    ]);
    expect(sb.rpcCalls[1]?.args).toMatchObject({ p_observed_sha256: sha(forged) });
  });

  it("schiebt jemand sofort wieder unter → Abbruch ohne Bestaetigung", async () => {
    const sb = fakeSupabase({ [PDF_PATH]: forged });
    sb.setReForge(forged);

    await expect(
      archiveArtifacts({ supabase: sb.client, organizationId: ORG, invoiceId: INV, pdf, xml: null }),
    ).rejects.toBeInstanceOf(ArtifactMismatchError);
    expect(fns(sb.rpcCalls)).not.toContain("confirm_invoice_artifact");
  });

  it("Markierung abgewiesen (z. B. Altbestand) → Abbruch, nichts geloescht", async () => {
    const sb = fakeSupabase({ [PDF_PATH]: forged });
    const rpc = sb.client as unknown as { rpc: (fn: string, args: Record<string, unknown>) => Promise<unknown> };
    const original = rpc.rpc;
    rpc.rpc = async (fn, args) =>
      fn === "quarantine_invoice_artifact"
        ? { data: null, error: { message: "das Objekt lag vor jeder Reservierung (Altbestand)" } }
        : original(fn, args);

    await expect(
      archiveArtifacts({ supabase: sb.client, organizationId: ORG, invoiceId: INV, pdf, xml: null }),
    ).rejects.toBeInstanceOf(ArtifactMismatchError);
    expect(sb.removed).toEqual([]);
  });

  it("nur die verlangten Artefakte", async () => {
    const sb = fakeSupabase();
    const result = await archiveArtifacts({
      supabase: sb.client,
      organizationId: ORG,
      invoiceId: INV,
      pdf,
      xml: "<x/>",
      kinds: ["xrechnung_xml"],
    });
    expect(result.map((r) => r.kind)).toEqual(["xrechnung_xml"]);
  });

  it("loggt Code und Kennungen, keine Pruefsummen-Inhalte des Dokuments", async () => {
    const sb = fakeSupabase({ [PDF_PATH]: forged });
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    await archiveArtifacts({ supabase: sb.client, organizationId: ORG, invoiceId: INV, pdf, xml: null });
    const out = spy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out).toContain("artifact_quarantined");
    expect(out).not.toContain("gefaelscht");
    spy.mockRestore();
  });
});

// Review A-M1: Der ZIP-Export liefert nur, was nachweislich die Rechnung ist.
// Neu erzeugt wird hier nicht (bis zu 200 Belege je Anfrage) — ein nicht
// bestaetigbares Objekt wird uebersprungen und einzeln geprueft.
describe("A-M1: buildInvoiceZip prueft gegen die bestaetigte Pruefsumme", () => {
  const INV2 = "33333333-3333-4333-8333-333333333333";
  const INV3 = "44444444-4444-4444-8444-444444444444";
  const echt = new TextEncoder().encode("%PDF echt");
  const echt2 = new TextEncoder().encode("%PDF echt 2");
  const forged = new TextEncoder().encode("%PDF gefaelscht");
  const target = (id: string, number: string) => ({
    id,
    number,
    issueDate: "2026-11-01",
    pdfPath: `${ORG}/${id}/zugferd.pdf`,
    xmlPath: null,
    outputMode: "pdf_only",
  });

  beforeEach(() => {
    vi.stubEnv("FINALIZE_GATE_SECRET", "test-gate");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("bestaetigt+gleich → im ZIP; bestaetigt+abweichend → uebersprungen; reservierungsgleich → bestaetigt und im ZIP", async () => {
    const sb = fakeSupabase({
      [`${ORG}/${INV}/zugferd.pdf`]: echt,
      [`${ORG}/${INV2}/zugferd.pdf`]: forged,
      [`${ORG}/${INV3}/zugferd.pdf`]: echt2,
    });
    const confirmations = [
      { invoice_id: INV, kind: "zugferd_pdf", sha256: sha(echt) },
      { invoice_id: INV2, kind: "zugferd_pdf", sha256: sha(echt) },
    ];
    const client = sb.client as unknown as Record<string, unknown>;
    client.from = () => ({
      select: () => ({ in: async () => ({ data: confirmations, error: null }) }),
    });
    const baseRpc = client.rpc as (fn: string, args: Record<string, unknown>) => Promise<unknown>;
    client.rpc = async (fn: string, args: Record<string, unknown>) =>
      fn === "invoice_artifact_reference_hashes"
        ? (sb.rpcCalls.push({ fn, args }), { data: args.p_invoice_id === INV3 ? [sha(echt2)] : [], error: null })
        : baseRpc(fn, args);

    const { createClient } = await import("@/lib/supabase/server");
    vi.mocked(createClient).mockResolvedValue(sb.client);
    const { buildInvoiceZip } = await import("@/lib/invoice/export");

    const zip = await buildInvoiceZip([target(INV, "R-1"), target(INV2, "R-2"), target(INV3, "R-3")], ORG);

    expect(zip.fileCount).toBe(2);
    expect(zip.skipped).toEqual(["R-2 (ZUGFeRD-PDF)"]);
    const confirm = sb.rpcCalls.filter((c) => c.fn === "confirm_invoice_artifact");
    expect(confirm.map((c) => c.args.p_invoice_id)).toEqual([INV3]);
  });
});
