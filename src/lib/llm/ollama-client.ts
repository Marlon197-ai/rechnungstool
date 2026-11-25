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
 *     stream: true, format: <JSON-Schema>,
 *     options: { temperature, num_predict } }
 *
 *   -> NDJSON, je Zeile { message: { content: "<Stueck>" }, done }; die
 *      letzte Zeile (done: true) traegt prompt_eval_count, eval_count.
 *
 * Gestreamt wird seit 08.11.2026: Bei `stream: false` kommen die Header erst
 * mit der fertigen Antwort, und Node `fetch` (undici) bricht nach 300 s ohne
 * Header ab — eine laengere `timeoutMs` war damit wirkungslos.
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

/**
 * Das Modell fuer die **Textebene** eines PDF (guidelines 034).
 *
 * Reines Textmodell, liest keine Bilder — Scans gehen weiter an
 * `DEFAULT_MODEL`. Gemessen 08.11.2026 an der Lobomy-Rechnung (Textweg, ein
 * Pass): 13 von 13 Positionen und alle Summen exakt in 162 s; qwen2.5vl:3b
 * brauchte fuer denselben Text 16 min und verlor eine Rabattzeile. Lizenz:
 * NVIDIA Open Model License — kein Copyleft. Ein denkendes Modell; `chat()`
 * schaltet das Denken ab (`think: false`).
 */
export const DEFAULT_TEXT_MODEL = "nemotron-3-nano:4b";

/**
 * Hoechstzahl erzeugter Token je Antwort (`num_predict`, Befund 08.11.2026).
 *
 * Ohne Deckel kann ein String, den das Modell nicht schliesst, unbegrenzt
 * weiterlaufen — der llama-server verschiebt den Kontext und erzeugt weiter.
 * 4096 entspricht dem Standardkontext von Ollama: Eine Antwort, die mehr
 * braucht, passte schon heute nicht hinein. Was abgeschnitten ankommt, ist
 * kein gueltiges JSON und geht in den normalen Korrektur-Retry.
 */
export const MAX_RESPONSE_TOKENS = 4096;

/**
 * Hoechste `maxLength`, die in die Grammatik geht (Befund 08.11.2026).
 *
 * `maxLength: 2000` sprengt die Grammatik von Ollama 0.34 (HTTP 400); Werte
 * bis 500 nimmt sie an (gemessen 08.11.2026 mit 16 bis 500). Kein Feld einer
 * Rechnung braucht in der Grammatik mehr — die verbindliche Grenze prueft zod.
 */
export const GRAMMAR_MAX_LENGTH = 500;

export type OllamaConfig = {
  baseUrl: string;
  /** Bildmodell: gerenderte Seiten, und Text, wenn kein Textmodell gesetzt ist. */
  model: string;
  /** Textmodell fuer die Textebene (guidelines 034); ohne Angabe `model`. */
  textModel?: string;
  /** Grosszuegig: eine Seite kostet auf schwacher Hardware ~45 s je Pass. */
  timeoutMs: number;
};

export function ollamaConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OllamaConfig {
  return {
    baseUrl: env.OLLAMA_URL?.trim() || DEFAULT_OLLAMA_URL,
    model: env.OLLAMA_MODEL?.trim() || DEFAULT_MODEL,
    textModel: env.OLLAMA_TEXT_MODEL?.trim() || DEFAULT_TEXT_MODEL,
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
 * `maxLength` wird auf `GRAMMAR_MAX_LENGTH` gedeckelt. Befund 24.10.2026: Seit
 * Ollama 0.34 wird `maxLength: 2000` in der llama.cpp-Grammatik zu
 * `char{0,2000}`, das ueberschreitet deren Wiederholungsgrenze, und **jede**
 * Anfrage endet mit HTTP 400. Befund 08.11.2026: Ganz ohne Grenze schliesst
 * das Modell einen String manchmal nicht mehr (eine fehlende USt-IdNr. wurde
 * zu einer endlosen Zeichenfolge). Die Grenze in zod bleibt unberuehrt —
 * `MAX_FIELD_LENGTH` prueft die Antwort, und nur diese Pruefung ist die
 * Grenze (CLAUDE.md, Kernprinzip 3). Die Grammatik ist Formhilfe fuer das
 * Modell, keine Sicherheitsgrenze.
 */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const json = withGrammarMaxLength(z.toJSONSchema(schema, { io: "output" })) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

function withGrammarMaxLength(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withGrammarMaxLength);
  if (node === null || typeof node !== "object") return node;

  return Object.fromEntries(
    Object.entries(node).map(([key, value]) =>
      key === "maxLength" && typeof value === "number"
        ? [key, Math.min(value, GRAMMAR_MAX_LENGTH)]
        : [key, withGrammarMaxLength(value)],
    ),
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
 * Der Dienst hat geantwortet und ist **dann** gescheitert: Fehlerzeile des
 * llama-servers, unlesbare Zeile, Zeitgrenze oder Abbruch mitten im Strom
 * (Review PR38 M2, 24.11.2026).
 *
 * Unterklasse, weil die Folge fuer die Extraktion dieselbe ist (kein Ergebnis,
 * kein Retry). Der Worker behandelt sie aber anders: Laeuft Ollama danach noch,
 * lag es an diesem Dokument — der Job endet, statt endlos zu kreisen.
 */
export class OllamaAnswerError extends OllamaUnreachableError {}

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
  // Die Zeitgrenze umfasst den ganzen Strom, nicht nur den Verbindungsaufbau.
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    let response: Response;

    try {
      response = await fetch(`${config.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model: config.model,
          messages,
          stream: true,
          // Denkende Modelle (Nemotron) schrieben ihre Ueberlegungen sonst vor
          // das JSON; Modelle ohne Denkmodus ignorieren den Schalter.
          think: false,
          format: options.format,
          options: { temperature: options.temperature, num_predict: MAX_RESPONSE_TOKENS },
        }),
      });
    } catch (cause) {
      throw new OllamaUnreachableError(
        `Ollama unter ${config.baseUrl} nicht erreichbar.`,
        { cause },
      );
    }

    if (!response.ok || !response.body) {
      // Der Antworttext kann eine Modellfehlermeldung enthalten, aber keinen
      // Dokumentinhalt — er wird deshalb gar nicht erst gelesen.
      await response.body?.cancel().catch(() => undefined);
      throw new OllamaUnreachableError(
        `Ollama antwortete mit HTTP ${response.status}.`,
      );
    }

    const stream = await readChatStream(response.body);

    return {
      content: stream.content,
      promptTokens: stream.promptTokens,
      responseTokens: stream.responseTokens,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

type ChatChunk = {
  message?: { content?: string };
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
};

/**
 * Liest die NDJSON-Antwort von `/api/chat` (`stream: true`).
 *
 * Jede Zeile traegt ein Stueck von `message.content`; die letzte (`done:
 * true`) traegt die Zaehler. Eine Zeile mit `error` — etwa wenn der
 * llama-server mitten in der Antwort abstuerzt — ist ein Betriebsfehler. Ein
 * einzelnes, nicht gestreamtes Objekt ohne Zeilenende liest dieselbe Schleife.
 *
 * Abbruch (Zeitgrenze) und Verbindungsfehler waehrend des Lesens werden zu
 * `OllamaUnreachableError`, wie ein Fehler vor der Antwort.
 */
async function readChatStream(
  body: ReadableStream<Uint8Array>,
): Promise<{ content: string; promptTokens: number; responseTokens: number }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let promptTokens = 0;
  let responseTokens = 0;

  const take = (line: string) => {
    if (!line.trim()) return;
    let chunk: ChatChunk;
    try {
      chunk = JSON.parse(line) as ChatChunk;
    } catch (cause) {
      throw new OllamaAnswerError("Ollama lieferte eine unlesbare Antwortzeile.", { cause });
    }
    if (chunk.error !== undefined) {
      // Die Meldung stammt vom Dienst, nicht aus dem Dokument — sie wird
      // trotzdem nicht weitergereicht, nur klassifiziert.
      throw new OllamaAnswerError("Ollama brach die Antwort mit einem Fehler ab.");
    }
    content += chunk.message?.content ?? "";
    promptTokens = chunk.prompt_eval_count ?? promptTokens;
    responseTokens = chunk.eval_count ?? responseTokens;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        take(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
      }
    }
    take(buffer + decoder.decode());
  } catch (cause) {
    if (cause instanceof OllamaUnreachableError) throw cause;
    // Zeitgrenze oder Verbindungsabbruch **nach** den Headern (Review PR38 M2).
    throw new OllamaAnswerError("Die Antwort von Ollama brach ab.", { cause });
  } finally {
    reader.releaseLock();
  }

  return { content, promptTokens, responseTokens };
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
