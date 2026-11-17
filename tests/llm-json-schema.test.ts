import { describe, expect, it } from "vitest";

import {
  extractionJsonSchema,
  GRAMMAR_MAX_LENGTH,
  jsonSchemaOf,
} from "@/lib/llm/ollama-client";
import { INCOMING_PROFILE } from "@/lib/incoming/extraction-profile";
import { extractionSchema, MAX_FIELD_LENGTH } from "@/lib/import/extraction";
import { incomingExtractionSchema } from "@/lib/incoming/extraction";

/**
 * Das Schema fuer Ollamas `format` (Befund 24.10.2026).
 *
 * Seit Ollama 0.34 wird `format` in eine llama.cpp-Grammatik uebersetzt, und
 * `maxLength: 2000` wird dort zu `char{0,2000}` — zu viele Wiederholungen, die
 * Grammatik scheitert, jede Anfrage endet mit HTTP 400.
 *
 * Ganz ohne Grenze schliesst das Modell einen String manchmal nicht mehr
 * (Befund 08.11.2026: `vatId` mit endlos angehaengten Zeichen, bis zum
 * Abbruch). Deshalb wird `maxLength` fuer die Grammatik gedeckelt statt
 * entfernt — kurze Grenzen nimmt Ollama 0.34 an (gemessen bis 500). Die
 * eigentliche Grenze bleibt die zod-Pruefung danach.
 */

function maxLengthsOf(node: unknown, found: number[] = []): number[] {
  if (Array.isArray(node)) node.forEach((child) => maxLengthsOf(child, found));
  else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "maxLength" && typeof value === "number") found.push(value);
      else maxLengthsOf(value, found);
    }
  }
  return found;
}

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
  it("deckelt maxLength auf die Grammatik-Grenze — Ausgang und Eingang", () => {
    for (const schema of [extractionJsonSchema(), jsonSchemaOf(INCOMING_PROFILE.schema)]) {
      const limits = maxLengthsOf(schema);
      expect(limits.length).toBeGreaterThan(0);
      expect(Math.max(...limits)).toBeLessThanOrEqual(GRAMMAR_MAX_LENGTH);
    }
  });

  it("die Grammatik-Grenze liegt unter dem, was Ollama 0.34 ablehnt", () => {
    expect(GRAMMAR_MAX_LENGTH).toBeLessThanOrEqual(500);
    expect(GRAMMAR_MAX_LENGTH).toBeLessThan(MAX_FIELD_LENGTH);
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
