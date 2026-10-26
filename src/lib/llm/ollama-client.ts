import { z } from "zod";

import { extractionSchema } from "@/lib/import/extraction";

/**
 * Der Ollama-Client — **server-side only** (guidelines 005, `rules/security.md`).
 *
 * Der Vertrag ist an der laufenden Instanz verifiziert, nicht aus dem
 * Gedaechtnis abgeleitet:
 *
 *   POST /api/chat
 *   { model, messages: [{ role, content, images?: [base64] }],
 *     stream: false, format: <JSON-Schema>, options: { temperature } }
 *
 *   -> { message: { content: "<JSON als String>" },
 *        prompt_eval_count, eval_count, total_duration }
 *
 * Zwei Eigenheiten, die man kennen muss:
 *
 *  - `images` sind **base64-Strings ohne Data-URI-Praefix**. Die Ollama-Doku
 *    zeigt an dieser Stelle Dateipfade — das gilt fuer die Bibliotheken, nicht
 *    fuer die HTTP-API.
 *  - `message.content` ist ein String, der JSON *enthaelt*. Das Schema
 *    erzwingt die Form, nicht den Typ der Huelle; geparst werden muss trotzdem.
 */

/** Ollama laeuft dort, wo auch der Worker laeuft (008) — nie oeffentlich. */
export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";

/**
 * Auf der Dev-Hardware (4 GB VRAM) das Modell aus Spec 10.
 *
 * guidelines 014 nennt als Erstwahl ein groesseres Modell unter der Annahme
 * von >= 12 GB VRAM — die trifft hier nicht zu. Die endgueltige Wahl faellt
 * ueber das Golden Set und nicht hier; deshalb ist der Name eine Variable und
 * keine Konstante im Code.
 */
export const DEFAULT_MODEL = "qwen2.5vl:3b";

export type OllamaConfig = {
  baseUrl: string;
  model: string;
  /** Grosszuegig: eine Seite kostet auf schwacher Hardware ~45 s je Pass. */
  timeoutMs: number;
};

export function ollamaConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OllamaConfig {
  return {
    baseUrl: env.OLLAMA_URL?.trim() || DEFAULT_OLLAMA_URL,
    model: env.OLLAMA_MODEL?.trim() || DEFAULT_MODEL,
    timeoutMs: Number(env.OLLAMA_TIMEOUT_MS ?? 0) || 300_000,
  };
}

/**
 * Das JSON-Schema der Extraktion, aus dem zod-Schema erzeugt.
 *
 * Eine Quelle fuer beide Seiten: Was das Modell liefern darf, ist genau das,
 * was anschliessend validiert wird. Ein handgeschriebenes zweites Schema waere
 * die klassische Stelle, an der beide auseinanderlaufen und die Validierung
 * Felder ablehnt, um die man selbst gebeten hat.
 *
 * `$schema` wird entfernt: Ollama uebersetzt das Schema in eine Grammatik und
 * hat fuer das Meta-Feld keine Verwendung.
 *
 * `maxLength` ebenso (Befund 24.10.2026): Seit Ollama 0.34 wird daraus in der
 * llama.cpp-Grammatik `char{0,2000}`, die Grammatik ueberschreitet deren
 * Wiederholungsgrenze und **jede** Anfrage endet mit HTTP 400. Die Grenze
 * entfaellt damit nicht — `MAX_FIELD_LENGTH` prueft zod an der Antwort, und
 * nur diese Pruefung ist die Grenze (CLAUDE.md, Kernprinzip 3). Die Grammatik
 * ist Formhilfe fuer das Modell, keine Sicherheitsgrenze.
 */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const json = withoutMaxLength(z.toJSONSchema(schema, { io: "output" })) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

function withoutMaxLength(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutMaxLength);
  if (node === null || typeof node !== "object") return node;

  return Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => key !== "maxLength")
      .map(([key, value]) => [key, withoutMaxLength(value)]),
  );
}

/**
 * Das JSON-Schema der **Ausgangsseite**.
 *
 * Seit Spec 19 nur noch ein benannter Aufruf von `jsonSchemaOf` — die
 * Eingangsseite bringt ihr eigenes Schema mit (`ExtractionProfile`), und die
 * Erzeugung ist fuer beide dieselbe.
 */
export function extractionJsonSchema(): Record<string, unknown> {
  return jsonSchemaOf(extractionSchema);
}

export type ChatMessage = {
  role: "system" | "user";
  content: string;
  /** Base64, ohne `data:`-Praefix. */
  images?: string[];
};

export type OllamaResult = {
  /** Der rohe Antworttext. Ungeparst — Parsen ist Sache des Aufrufers. */
  content: string;
  promptTokens: number;
  responseTokens: number;
  durationMs: number;
};

export class OllamaUnreachableError extends Error {}

/**
 * Ein Aufruf gegen `/api/chat`.
 *
 * Wirft `OllamaUnreachableError`, wenn der Dienst nicht antwortet — das ist ein
 * Betriebszustand und kein Extraktionsfehler. Der Worker unterscheidet beides:
 * Ein nicht erreichbares Modell darf den Job **nicht** auf `failed` setzen,
 * sonst waere ein vergessener `ollama serve` ein inhaltlicher Fehlschlag am
 * Dokument des Nutzers.
 */
export async function chat(
  config: OllamaConfig,
  messages: ChatMessage[],
  options: { temperature: number; format?: Record<string, unknown> },
): Promise<OllamaResult> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  let response: Response;

  try {
    response = await fetch(`${config.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model: config.model,
        messages,
        stream: false,
        format: options.format,
        options: { temperature: options.temperature },
      }),
    });
  } catch (cause) {
    throw new OllamaUnreachableError(
      `Ollama unter ${config.baseUrl} nicht erreichbar.`,
      { cause },
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    // Der Antworttext kann eine Modellfehlermeldung enthalten, aber keinen
    // Dokumentinhalt — das Dokument ging als Bild hinein, nicht als Text.
    throw new OllamaUnreachableError(
      `Ollama antwortete mit HTTP ${response.status}.`,
    );
  }

  const payload = (await response.json()) as {
    message?: { content?: string };
    prompt_eval_count?: number;
    eval_count?: number;
  };

  return {
    content: payload.message?.content ?? "",
    promptTokens: payload.prompt_eval_count ?? 0,
    responseTokens: payload.eval_count ?? 0,
    durationMs: Date.now() - startedAt,
  };
}

/** Ist der Dienst da? Fuer den Startcheck des Workers. */
export async function ping(config: OllamaConfig): Promise<boolean> {
  try {
    const response = await fetch(`${config.baseUrl}/api/tags`, {
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
