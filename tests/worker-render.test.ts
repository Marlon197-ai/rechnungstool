import { PDFDocument } from "@cantoo/pdf-lib";
import { describe, expect, it } from "vitest";

import { MAX_RENDER_PIXELS, MAX_RENDER_SIDE, RenderError, renderPdfPages, renderScaleFor } from "../worker/render";

/**
 * Review 02.10.2026, Befund B2: Ein präpariertes PDF von 1 KB trieb den Worker
 * über 5 GB (Seitengröße aus dem PDF, keine Obergrenze), und ein Fehler beim
 * Rendern, der keine `RenderError` war, ließ den Job ewig wiederkehren.
 */

/** Breite und Höhe aus dem IHDR-Block eines PNG (Bytes 16–23). */
function pngSize(base64: string): { width: number; height: number } {
  const bytes = Buffer.from(base64, "base64");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

async function pdfWithPages(sizes: Array<[number, number]>): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  for (const size of sizes) document.addPage(size);
  return document.save();
}

describe("renderScaleFor", () => {
  it("lässt A4 bei der gewohnten Auflösung", () => {
    expect(renderScaleFor(595, 842)).toBe(2);
  });

  // Gerendert wird in ganzen Pixeln (abgerundet) — die zählen für den Speicher.
  it("begrenzt die Pixelzahl einer riesigen Seite", () => {
    const side = Math.floor(8000 * renderScaleFor(8000, 8000));
    expect(side * side).toBeLessThanOrEqual(MAX_RENDER_PIXELS);
  });

  it("begrenzt die längste Seite eines schmalen, langen Formats", () => {
    expect(Math.floor(100_000 * renderScaleFor(10, 100_000))).toBeLessThanOrEqual(MAX_RENDER_SIDE);
  });
});

describe("renderPdfPages — präparierte Seitengrößen", () => {
  it("rendert eine 8000-pt-Seite höchstens bis zur Obergrenze", async () => {
    const [image] = await renderPdfPages(await pdfWithPages([[8000, 8000]]));
    const { width, height } = pngSize(image);
    expect(width * height).toBeLessThanOrEqual(MAX_RENDER_PIXELS);
    expect(Math.max(width, height)).toBeLessThanOrEqual(MAX_RENDER_SIDE);
  }, 60_000);

  it("wirft bei einer Seite, die sich nicht laden lässt, eine RenderError", async () => {
    // Öffnen gelingt (eine Seite angekündigt), die Seite selbst fehlt.
    const pdf = [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [] /Count 1 >> endobj",
      "trailer << /Root 1 0 R >>",
      "%%EOF",
    ].join("\n");
    await expect(renderPdfPages(new TextEncoder().encode(pdf))).rejects.toBeInstanceOf(RenderError);
  }, 60_000);
});
