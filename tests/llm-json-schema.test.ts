import { describe, expect, it } from "vitest";

import { extractionJsonSchema, jsonSchemaOf } from "@/lib/llm/ollama-client";
import { INCOMING_PROFILE } from "@/lib/incoming/extraction-profile";
import { extractionSchema, MAX_FIELD_LENGTH } from "@/lib/import/extraction";
import { incomingExtractionSchema } from "@/lib/incoming/extraction";

/**
 * Das Schema fuer Ollamas `format` (Befund 24.10.2026).
 *
 * Seit Ollama 0.34 wird `format` in eine llama.cpp-Grammatik uebersetzt, und
 * `maxLength: 2000` wird dort zu `char{0,2000}` — zu viele Wiederholungen, die
 * Grammatik scheitert, jede Anfrage endet mit HTTP 400. Die Grenze gehoert in
 * die zod-Pruefung danach, nicht in die Grammatik.
 */

function keysOf(node: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(node)) node.forEach((child) => keysOf(child, found));
  else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      found.add(key);
      keysOf(value, found);
    }
  }
  return found;
}

describe("jsonSchemaOf", () => {
  it("enthaelt kein maxLength — weder Ausgang noch Eingang", () => {
    expect(keysOf(extractionJsonSchema()).has("maxLength")).toBe(false);
    expect(keysOf(jsonSchemaOf(INCOMING_PROFILE.schema)).has("maxLength")).toBe(false);
  });

  it("laesst die uebrige Struktur stehen (Typen, Pflichtfelder, maxItems)", () => {
    const keys = keysOf(extractionJsonSchema());
    expect(keys.has("properties")).toBe(true);
    expect(keys.has("required")).toBe(true);
    expect(keys.has("maxItems")).toBe(true);
  });

  it("die Laengengrenze bleibt in zod wirksam", () => {
    const tooLong = "x".repeat(MAX_FIELD_LENGTH + 1);
    expect(extractionSchema.shape.invoiceNumber.safeParse(tooLong).success).toBe(false);
    expect(incomingExtractionSchema.shape.externalNumber.safeParse(tooLong).success).toBe(false);
  });
});
