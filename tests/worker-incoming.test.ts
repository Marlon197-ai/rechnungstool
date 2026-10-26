import { describe, expect, it } from "vitest";

import { FIXTURES } from "@/lib/invoice/generate/fixtures";
import { generateInvoicePdf } from "@/lib/invoice/generate/pdf/build";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { sha256Hex } from "@/lib/incoming/upload";
import { persistErrorReason } from "../worker/process";
import { renderPdfPages } from "../worker/render";

/**
 * Worker-Zweig der Eingangsseite (Spec 19, Teil 2) — die beiden Befunde aus
 * dem ersten E2E-Lauf am 25.10.2026.
 */

describe("renderPdfPages", () => {
  it("leert den hereingegebenen Puffer — der Hash muss vorher entstehen", async () => {
    // Haelt die Falle fest, an der das Speichern scheiterte: pdf.js uebertraegt
    // den Puffer an seinen Worker. Aendert pdf.js das je, wird dieser Test rot
    // und die Reihenfolge in `process.ts` darf neu bedacht werden — nicht
    // vorher.
    // Im Test erzeugt statt aus `out/` gelesen — `out/` ist gitignored und
    // existiert in der CI nicht.
    const draft = { ...FIXTURES[0].draft, outputMode: "pdf_only" as const };
    const bytes = await generateInvoicePdf(
      { draft, totals: calculateTotals(draft), invoiceNumber: "RE-TEST-1", profile: "zugferd_en16931" },
      null,
    );
    const before = sha256Hex(bytes);
    await renderPdfPages(bytes);
    expect(bytes.byteLength).toBe(0);
    expect(sha256Hex(bytes)).not.toBe(before);
  }, 60_000);
});

describe("persistErrorReason", () => {
  it("unterscheidet nach der Meldung, nicht nach dem Code", () => {
    expect(persistErrorReason("persist_incoming_extraction: Lease gehoert nicht diesem Worker")).toBe("lease_lost");
    expect(persistErrorReason("persist_incoming_invoice: Datei weicht vom Upload ab")).toBe("file_mismatch");
    expect(persistErrorReason("persist_incoming_extraction: nur pdf_llm")).toBe("persist_failed");
    expect(persistErrorReason(undefined)).toBe("persist_failed");
  });
});
