import {
  extractionSchema,
  type ExtractionResult,
  type FieldConfidenceMap,
} from "@/lib/import/extraction";
import { mergeConfidence, ruleConfidence } from "@/lib/import/confidence";
import {
  chat,
  extractionJsonSchema,
  OllamaUnreachableError,
  type OllamaConfig,
} from "@/lib/llm/ollama-client";
import {
  correctionPrompt,
  EXTRACTION_SYSTEM_PROMPT,
  EXTRACTION_USER_PROMPT,
} from "@/lib/prompts/extraction";

/**
 * Die LLM-Extraktion: zwei Paesse, harte Validierung, begrenzter Retry.
 *
 * guidelines 016: „Die LLM-Extraktion laeuft als **Zweitpass**: dieselbe Seite
 * zweimal (temperature 0 und 0.3), abweichende Felder werden im Review-UI
 * markiert." Der Zweitpass ist die einzige Confidence-Quelle, die ohne
 * Logprobs erreichbar ist — Ollamas Endpoint liefert keine.
 *
 * **Welcher Pass gewinnt.** Der erste (temperature 0). Er ist der
 * reproduzierbare; der zweite existiert nur, um Uneinigkeit sichtbar zu
 * machen. Ein „Mehrheitsentscheid" waere bei zwei Stimmen ohnehin keiner.
 */

export const MAX_CORRECTION_ATTEMPTS = 2;

export type ExtractionMetrics = {
  passes: number;
  promptTokens: number;
  responseTokens: number;
  durationMs: number;
};

export type ExtractionOutcome =
  | {
      ok: true;
      result: ExtractionResult;
      confidence: FieldConfidenceMap;
      metrics: ExtractionMetrics;
    }
  | {
      ok: false;
      reason: "schema_invalid" | "retries_exhausted";
      metrics: ExtractionMetrics;
    };

export type ExtractOptions = {
  /** Nur ein Pass — fuer schwache Hardware oder Entwicklung (Env-Flag). */
  singlePass: boolean;
};

export function extractOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): ExtractOptions {
  // Default ist der Zwei-Pass (016). Nur ein ausdrueckliches "1"/"true"
  // schaltet ihn ab — ein leerer oder unbekannter Wert darf die
  // Confidence-Quelle nicht stillschweigend abschalten.
  const flag = env.IMPORT_SINGLE_PASS?.trim().toLowerCase();
  return { singlePass: flag === "1" || flag === "true" };
}

/**
 * Ein Pass mit Retry.
 *
 * Der Retry ist auf Strukturfehler beschraenkt (`rules/security.md`: „Bei
 * Parse- oder Validierungsfehler: Retry mit Korrektur-Hinweis, max. 2"). Ein
 * nicht erreichbares Ollama wird **nicht** wiederholt — es waere derselbe
 * Fehler, nur spaeter, und der Aufrufer muss ihn anders behandeln als einen
 * inhaltlichen Fehlschlag.
 */
async function runPass(
  config: OllamaConfig,
  images: string[],
  temperature: number,
  onAttempt?: (attempt: number) => void,
): Promise<{ result: ExtractionResult | null; metrics: ExtractionMetrics }> {
  const format = extractionJsonSchema();
  const metrics: ExtractionMetrics = {
    passes: 0,
    promptTokens: 0,
    responseTokens: 0,
    durationMs: 0,
  };

  let correction: string | null = null;

  for (let attempt = 0; attempt <= MAX_CORRECTION_ATTEMPTS; attempt += 1) {
    onAttempt?.(attempt);

    const messages = [
      { role: "system" as const, content: EXTRACTION_SYSTEM_PROMPT },
      {
        role: "user" as const,
        content: correction
          ? `${EXTRACTION_USER_PROMPT}\n\n${correction}`
          : EXTRACTION_USER_PROMPT,
        images,
      },
    ];

    const response = await chat(config, messages, { temperature, format });

    metrics.passes += 1;
    metrics.promptTokens += response.promptTokens;
    metrics.responseTokens += response.responseTokens;
    metrics.durationMs += response.durationMs;

    let parsed: unknown;

    try {
      parsed = JSON.parse(response.content);
    } catch {
      correction = correctionPrompt("die Antwort war kein gueltiges JSON");
      continue;
    }

    const validated = extractionSchema.safeParse(parsed);

    if (validated.success) {
      return { result: validated.data, metrics };
    }

    // Nur die *Form* des Fehlers geht in den naechsten Prompt, nie der Wert,
    // der ihn ausgeloest hat (siehe `correctionPrompt`).
    const first = validated.error.issues[0];
    correction = correctionPrompt(
      first ? `Feld ${first.path.join(".") || "(Wurzel)"}: ${first.code}` : "Struktur passte nicht",
    );
  }

  return { result: null, metrics };
}

/**
 * Extrahiert aus den gerenderten Seiten eines Dokuments.
 *
 * `images` sind base64-kodierte Seiten. Mehrseitige Dokumente gehen als
 * mehrere Bilder in **einen** Aufruf — ein Dokument ist eine Rechnung
 * (Spec 10, Out of Scope), also gibt es genau ein Ergebnis.
 */
export async function extractInvoice(
  config: OllamaConfig,
  images: string[],
  options: ExtractOptions,
  onEvent?: (event: { pass: number; attempt: number }) => void,
): Promise<ExtractionOutcome> {
  const total: ExtractionMetrics = {
    passes: 0,
    promptTokens: 0,
    responseTokens: 0,
    durationMs: 0,
  };

  const add = (metrics: ExtractionMetrics): void => {
    total.passes += metrics.passes;
    total.promptTokens += metrics.promptTokens;
    total.responseTokens += metrics.responseTokens;
    total.durationMs += metrics.durationMs;
  };

  const first = await runPass(config, images, 0, (attempt) => onEvent?.({ pass: 1, attempt }));
  add(first.metrics);

  if (!first.result) {
    return { ok: false, reason: "retries_exhausted", metrics: total };
  }

  const confidence = ruleConfidence(first.result);

  if (options.singlePass) {
    return { ok: true, result: first.result, confidence, metrics: total };
  }

  // Der zweite Pass darf den ersten nicht mitreissen: Scheitert er, ist das
  // Ergebnis des ersten immer noch gueltig — es fehlt dann nur die
  // Abweichungspruefung, und genau das wird markiert statt verschwiegen.
  let second: ExtractionResult | null = null;

  try {
    const run = await runPass(config, images, 0.3, (attempt) => onEvent?.({ pass: 2, attempt }));
    add(run.metrics);
    second = run.result;
  } catch (error) {
    if (!(error instanceof OllamaUnreachableError)) throw error;
  }

  const mismatch = second
    ? passMismatch(first.result, second)
    : allFieldsUnsure(first.result, "pass_mismatch");

  return {
    ok: true,
    result: first.result,
    confidence: mergeConfidence(confidence, mismatch),
    metrics: total,
  };
}

/** Alle Felder markieren — wenn der Vergleich gar nicht stattfinden konnte. */
function allFieldsUnsure(
  result: ExtractionResult,
  reason: "pass_mismatch",
): FieldConfidenceMap {
  const map: FieldConfidenceMap = {};

  for (const field of scalarFields(result)) {
    map[field.path] = { level: "unsure", reasons: [reason] };
  }

  return map;
}

/**
 * Feldweiser Vergleich der beiden Paesse.
 *
 * Verglichen wird nach `trim()`, aber ohne weitere Normalisierung: „100,00"
 * und „100.00" sind hier **verschieden**, und das ist richtig so. Ein Modell,
 * das dieselbe Zahl zweimal anders liest, hat sie nicht sicher gelesen —
 * genau das soll die Markierung sagen.
 */
function passMismatch(a: ExtractionResult, b: ExtractionResult): FieldConfidenceMap {
  const map: FieldConfidenceMap = {};

  // Unterschiedlich viele Positionen heisst: Die Zeilen sind nicht paarweise
  // vergleichbar. Dann ist die gesamte Tabelle unsicher und nicht etwa nur die
  // ueberzaehlige Zeile.
  const right = new Map(scalarFields(b).map((field) => [field.path, field.value]));

  if (a.lines.length !== b.lines.length) {
    a.lines.forEach((_, index) => {
      for (const key of ["description", "quantity", "unitPrice", "taxRate", "unitCode"]) {
        const path = `lines.${index}.${key}`;

        // Auch hier kommt der Kandidat aus Pass 2 mit, sofern es die Zeile dort
        // ueberhaupt gab. Bei ungleicher Zeilenzahl ist die Zuordnung zwar
        // unsicher — aber „Pass 2 las an dieser Stelle X" ist fuer das Review
        // (Spec 11) immer noch eine Information, und der Nutzer sieht die
        // Quelle daneben.
        map[path] = {
          level: "unsure",
          reasons: ["pass_mismatch"],
          alternative: right.get(path) ?? null,
        };
      }
    });
  }

  const left = new Map(scalarFields(a).map((field) => [field.path, field.value]));

  for (const [path, value] of left) {
    if (map[path]) continue;

    const other = right.get(path) ?? null;
    const same = (value ?? "").trim() === (other ?? "").trim();

    if (!same) {
      // Der Wert aus Pass 2 wird **mitgegeben**, nicht nur die Tatsache der
      // Abweichung: Spec 11 legt dem Nutzer beide Kandidaten vor, und ohne
      // diesen Wert bliebe der zweite fuer immer unsichtbar.
      map[path] = { level: "unsure", reasons: ["pass_mismatch"], alternative: other };
    }
  }

  return map;
}

/** Flacht das Ergebnis in `pfad -> wert` auf. */
function scalarFields(
  result: ExtractionResult,
): Array<{ path: string; value: string | null }> {
  const fields: Array<{ path: string; value: string | null }> = [
    { path: "invoiceNumber", value: result.invoiceNumber },
    { path: "issueDate", value: result.issueDate },
    { path: "serviceDate", value: result.serviceDate },
    { path: "buyerReference", value: result.buyerReference },
    { path: "notes", value: result.notes },
  ];

  for (const [key, value] of Object.entries(result.buyer)) {
    fields.push({ path: `buyer.${key}`, value });
  }

  result.lines.forEach((line, index) => {
    for (const [key, value] of Object.entries(line)) {
      fields.push({ path: `lines.${index}.${key}`, value });
    }
  });

  if (result.documentTotals) {
    for (const [key, value] of Object.entries(result.documentTotals)) {
      fields.push({ path: `documentTotals.${key}`, value });
    }
  }

  return fields;
}
