import type { ZodType } from "zod";

import {
  extractionSchema,
  type ExtractionResult,
  type FieldConfidenceMap,
} from "@/lib/import/extraction";
import { mergeConfidence, ruleConfidence } from "@/lib/import/confidence";
import {
  chat,
  jsonSchemaOf,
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
 *
 * **Warum das Modul ein Profil bekommt** (Spec 19, Task 3). Die Eingangsseite
 * liest dieselben Bilder mit derselben Mechanik, aber aus einer anderen
 * Perspektive: Absender ist der **Lieferant**, und die fremde Rechnungsnummer
 * wird behalten statt verworfen. Was sich unterscheidet, ist ausschliesslich
 * das **Was** — Schema, Prompt, Bewertungsregeln, Feldpfade. Was gleich
 * bleibt, ist das **Wie**: zwei Paesse, Retry-Grenze, Metrik, der Umgang mit
 * einem ausgefallenen zweiten Pass. Ein zweites `extractIncomingInvoice` waere
 * eine Kopie genau dieser Mechanik — und damit die Stelle, an der die
 * Haertung eines Tages nur noch auf einer Seite nachgezogen wird.
 */

export const MAX_CORRECTION_ATTEMPTS = 2;

export type ExtractionMetrics = {
  passes: number;
  promptTokens: number;
  responseTokens: number;
  durationMs: number;
};

export type ExtractionOutcome<T = ExtractionResult> =
  | {
      ok: true;
      result: T;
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

/**
 * Was eine Extraktionsrichtung ausmacht.
 *
 * Alles hier ist **datenabhaengig**, nichts davon ist Ablauf. Wer eine dritte
 * Richtung braucht (Spec 21: Bestellungen), schreibt ein Profil und keine
 * zweite Schleife.
 */
export type ExtractionProfile<T> = {
  /** Fuer Logs und Metriken — nie Dokumentinhalt, nur diese Kennung. */
  readonly name: "outgoing_draft" | "incoming_invoice";
  readonly schema: ZodType<T>;
  readonly systemPrompt: string;
  readonly userPrompt: string;
  /** Regel-Confidence der jeweiligen Richtung. */
  readonly ruleConfidence: (result: T) => FieldConfidenceMap;
  /**
   * Flacht das Ergebnis in `pfad -> wert` auf.
   *
   * Der Vergleich der beiden Paesse laeuft ausschliesslich ueber diese Liste.
   * Ein Feld, das hier fehlt, wird nie auf Abweichung geprueft — deshalb
   * gehoert es in **einen** Test je Profil, dass die Liste vollstaendig ist.
   */
  readonly scalarFields: (result: T) => Array<{ path: string; value: string | null }>;
  /** Anzahl der Positionen — fuer den Fall ungleicher Zeilenzahl. */
  readonly lineCount: (result: T) => number;
  /** Feldnamen einer Position, fuer die Markierung bei ungleicher Zeilenzahl. */
  readonly lineFieldKeys: readonly string[];
};

/** Die Ausgangsseite (Spec 10) — unveraendert, nur jetzt benannt. */
export const OUTGOING_PROFILE: ExtractionProfile<ExtractionResult> = {
  name: "outgoing_draft",
  schema: extractionSchema,
  systemPrompt: EXTRACTION_SYSTEM_PROMPT,
  userPrompt: EXTRACTION_USER_PROMPT,
  ruleConfidence,
  scalarFields: outgoingScalarFields,
  lineCount: (result) => result.lines.length,
  lineFieldKeys: ["description", "quantity", "unitPrice", "taxRate", "unitCode"],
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
async function runPass<T>(
  config: OllamaConfig,
  profile: ExtractionProfile<T>,
  images: string[],
  temperature: number,
  onAttempt?: (attempt: number) => void,
): Promise<{ result: T | null; metrics: ExtractionMetrics }> {
  const format = jsonSchemaOf(profile.schema);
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
      { role: "system" as const, content: profile.systemPrompt },
      {
        role: "user" as const,
        content: correction ? `${profile.userPrompt}\n\n${correction}` : profile.userPrompt,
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

    const validated = profile.schema.safeParse(parsed);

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
export async function extractWithProfile<T>(
  config: OllamaConfig,
  profile: ExtractionProfile<T>,
  images: string[],
  options: ExtractOptions,
  onEvent?: (event: { pass: number; attempt: number }) => void,
): Promise<ExtractionOutcome<T>> {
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

  const first = await runPass(config, profile, images, 0, (attempt) =>
    onEvent?.({ pass: 1, attempt }),
  );
  add(first.metrics);

  if (!first.result) {
    return { ok: false, reason: "retries_exhausted", metrics: total };
  }

  const confidence = profile.ruleConfidence(first.result);

  if (options.singlePass) {
    return { ok: true, result: first.result, confidence, metrics: total };
  }

  // Der zweite Pass darf den ersten nicht mitreissen: Scheitert er, ist das
  // Ergebnis des ersten immer noch gueltig — es fehlt dann nur die
  // Abweichungspruefung, und genau das wird markiert statt verschwiegen.
  let second: T | null = null;

  try {
    const run = await runPass(config, profile, images, 0.3, (attempt) =>
      onEvent?.({ pass: 2, attempt }),
    );
    add(run.metrics);
    second = run.result;
  } catch (error) {
    if (!(error instanceof OllamaUnreachableError)) throw error;
  }

  const mismatch = second
    ? passMismatch(profile, first.result, second)
    : allFieldsUnsure(profile, first.result);

  return {
    ok: true,
    result: first.result,
    confidence: mergeConfidence(confidence, mismatch),
    metrics: total,
  };
}

/**
 * Die Ausgangsseite, unveraendert aufrufbar.
 *
 * Bestehende Aufrufer (`worker/`, Tests aus Spec 10) sehen von der
 * Verallgemeinerung nichts — das ist der Punkt: Spec 19 darf die geprueft
 * gehaertete Ausgangsseite nicht anfassen muessen.
 */
export function extractInvoice(
  config: OllamaConfig,
  images: string[],
  options: ExtractOptions,
  onEvent?: (event: { pass: number; attempt: number }) => void,
): Promise<ExtractionOutcome<ExtractionResult>> {
  return extractWithProfile(config, OUTGOING_PROFILE, images, options, onEvent);
}

/** Alle Felder markieren — wenn der Vergleich gar nicht stattfinden konnte. */
function allFieldsUnsure<T>(profile: ExtractionProfile<T>, result: T): FieldConfidenceMap {
  const map: FieldConfidenceMap = {};

  for (const field of profile.scalarFields(result)) {
    map[field.path] = { level: "unsure", reasons: ["pass_mismatch"] };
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
function passMismatch<T>(profile: ExtractionProfile<T>, a: T, b: T): FieldConfidenceMap {
  const map: FieldConfidenceMap = {};

  // Unterschiedlich viele Positionen heisst: Die Zeilen sind nicht paarweise
  // vergleichbar. Dann ist die gesamte Tabelle unsicher und nicht etwa nur die
  // ueberzaehlige Zeile.
  const right = new Map(profile.scalarFields(b).map((field) => [field.path, field.value]));

  if (profile.lineCount(a) !== profile.lineCount(b)) {
    for (let index = 0; index < profile.lineCount(a); index += 1) {
      for (const key of profile.lineFieldKeys) {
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
    }
  }

  const left = new Map(profile.scalarFields(a).map((field) => [field.path, field.value]));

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

/** Flacht das Ergebnis der Ausgangsseite in `pfad -> wert` auf. */
function outgoingScalarFields(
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
