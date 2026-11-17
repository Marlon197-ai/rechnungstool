import { incomingRuleConfidence, incomingScalarFields } from "@/lib/incoming/confidence";
import {
  incomingExtractionSchema,
  type IncomingExtraction,
} from "@/lib/incoming/extraction";
import type { ExtractionProfile } from "@/lib/llm/extract";
import {
  INCOMING_EXTRACTION_SYSTEM_PROMPT,
  INCOMING_EXTRACTION_USER_PROMPT,
} from "@/lib/prompts/incoming-extraction";

/**
 * Das Extraktionsprofil der Eingangsseite (Spec 19, Task 3/4).
 *
 * Steht in einer eigenen Datei und nicht in `extraction.ts`: Das Schema soll
 * ohne den LLM-Pfad importierbar bleiben — Adapter und Persistenz brauchen es,
 * der Prompt und die Mechanik gehen sie nichts an. So haengt auch keine
 * Server-Komponente ueber einen Schema-Import am Ollama-Client.
 *
 * Alles, was diese Datei tut, ist **Zusammenstecken**. Gaebe es hier Logik,
 * waere sie an der falschen Stelle.
 */
export const INCOMING_PROFILE: ExtractionProfile<IncomingExtraction> = {
  name: "incoming_invoice",
  schema: incomingExtractionSchema,
  systemPrompt: INCOMING_EXTRACTION_SYSTEM_PROMPT,
  userPrompt: INCOMING_EXTRACTION_USER_PROMPT,
  textPromptHint: "Der Absender des Dokuments ist der Lieferant, nicht der Empfaenger.",
  ruleConfidence: incomingRuleConfidence,
  scalarFields: incomingScalarFields,
  lineCount: (result) => result.lines.length,
  /**
   * Eine Position mehr als auf der Ausgangsseite: `lineNet` gibt es dort
   * nicht, weil dort niemand einen ausgewiesenen Zeilenbetrag liefert.
   */
  lineFieldKeys: ["description", "quantity", "unitCode", "unitPrice", "taxRate", "lineNet"],
  injectionTargets: ["supplier.name", "supplier.iban"],
};
