import { createServer, type Server } from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import { modelFor, samePassValue } from "@/lib/llm/extract";
import {
  chat,
  DEFAULT_MODEL,
  DEFAULT_TEXT_MODEL,
  MAX_RESPONSE_TOKENS,
  ollamaConfigFromEnv,
  OllamaUnreachableError,
} from "@/lib/llm/ollama-client";

/**
 * `chat()` gegen einen gestellten Ollama-Endpunkt (Befund 08.11.2026).
 *
 * Gestreamt wird, weil Node `fetch` (undici) ohne Antwort-Header nach 300 s
 * abbricht — bei `stream: false` kommen die Header erst mit der fertigen
 * Antwort, und `OLLAMA_TIMEOUT_MS` ueber 300 s war wirkungslos. Die
 * Antwortlaenge ist gedeckelt, damit ein nicht endender String nicht
 * minutenlang Rechenzeit kostet.
 */

let server: Server | null = null;

afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

type Handler = (body: Record<string, unknown>, write: (line: string) => void, end: () => void) => void;

async function stub(status: number, handler: Handler): Promise<string> {
  server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => {
      response.writeHead(status, { "content-type": "application/x-ndjson" });
      handler(
        JSON.parse(raw) as Record<string, unknown>,
        (line) => response.write(`${line}\n`),
        () => response.end(),
      );
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
}

const config = (baseUrl: string, timeoutMs = 5_000) => ({ baseUrl, model: "stub", timeoutMs });
const messages = [{ role: "user" as const, content: "x" }];

describe("chat", () => {
  it("setzt die gestreamte Antwort zusammen und liest die Zaehler aus der letzten Zeile", async () => {
    let seen: Record<string, unknown> = {};
    const url = await stub(200, (body, write, end) => {
      seen = body;
      write(JSON.stringify({ message: { content: '{"a":' }, done: false }));
      write(JSON.stringify({ message: { content: "1}" }, done: false }));
      write(JSON.stringify({ message: { content: "" }, done: true, prompt_eval_count: 12, eval_count: 7 }));
      end();
    });

    const result = await chat(config(url), messages, { temperature: 0 });

    expect(result.content).toBe('{"a":1}');
    expect(result.promptTokens).toBe(12);
    expect(result.responseTokens).toBe(7);
    expect(seen.stream).toBe(true);
    // Denkende Modelle (Nemotron) schrieben sonst ihre Ueberlegungen vor das JSON.
    expect(seen.think).toBe(false);
    expect((seen.options as Record<string, unknown>).num_predict).toBe(MAX_RESPONSE_TOKENS);
  });

  it("nimmt auch eine einzelne, nicht gestreamte Antwort ohne Zeilenende an", async () => {
    // So antwortet der gestellte Endpunkt in scripts/check-import.ts.
    server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: { content: "{}" }, prompt_eval_count: 3, eval_count: 2 }));
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const result = await chat(config(url), messages, { temperature: 0 });
    expect(result.content).toBe("{}");
    expect(result.responseTokens).toBe(2);
  });

  it("eine Fehlerzeile im Strom ist ein Betriebsfehler, kein Inhalt", async () => {
    const url = await stub(200, (_body, write, end) => {
      write(JSON.stringify({ message: { content: '{"a"' }, done: false }));
      write(JSON.stringify({ error: "llm server error" }));
      end();
    });

    await expect(chat(config(url), messages, { temperature: 0 })).rejects.toBeInstanceOf(
      OllamaUnreachableError,
    );
  });

  it("HTTP-Fehler bleibt ein Betriebsfehler", async () => {
    const url = await stub(400, (_body, write, end) => {
      write(JSON.stringify({ error: "failed to parse grammar" }));
      end();
    });

    await expect(chat(config(url), messages, { temperature: 0 })).rejects.toBeInstanceOf(
      OllamaUnreachableError,
    );
  });

  it("die Zeitgrenze gilt fuer den ganzen Strom, nicht nur bis zu den Headern", async () => {
    const url = await stub(200, (_body, write) => {
      // Header und ein erstes Stueck kommen sofort, dann nichts mehr.
      write(JSON.stringify({ message: { content: "{" }, done: false }));
    });

    await expect(chat(config(url, 300), messages, { temperature: 0 })).rejects.toBeInstanceOf(
      OllamaUnreachableError,
    );
  });
});

describe("Modellwahl (guidelines 034)", () => {
  it("Textebene geht an das Textmodell, Bilder an das Bildmodell", () => {
    const config = ollamaConfigFromEnv({} as NodeJS.ProcessEnv);
    expect(config.model).toBe(DEFAULT_MODEL);
    expect(config.textModel).toBe(DEFAULT_TEXT_MODEL);
    expect(modelFor(config, { text: "Rechnung" })).toBe(DEFAULT_TEXT_MODEL);
    expect(modelFor(config, ["bild"])).toBe(DEFAULT_MODEL);
  });

  it("OLLAMA_TEXT_MODEL und OLLAMA_MODEL sind getrennt einstellbar", () => {
    const config = ollamaConfigFromEnv({
      OLLAMA_MODEL: "bild:1b",
      OLLAMA_TEXT_MODEL: "text:1b",
    } as unknown as NodeJS.ProcessEnv);
    expect(modelFor(config, { text: "x" })).toBe("text:1b");
    expect(modelFor(config, ["x"])).toBe("bild:1b");
  });

  it("ohne Textmodell in der Konfiguration liest das Bildmodell auch Text", () => {
    const config = { baseUrl: "http://127.0.0.1:1", model: "nur:eins", timeoutMs: 1 };
    expect(modelFor(config, { text: "x" })).toBe("nur:eins");
  });
});

describe("Vergleich der Leseversuche (guidelines 034)", () => {
  it("ignoriert bei Betraegen nur das Waehrungszeichen", () => {
    expect(samePassValue("lines.0.unitPrice", "5,35 €", "5,35")).toBe(true);
    expect(samePassValue("documentTotals.grandTotal", "EUR 99,63", "99,63")).toBe(true);
    expect(samePassValue("taxBreakdown.0.basisAmount", "9,00 €", "9,00")).toBe(true);
  });

  it("bleibt bei unterschiedlicher Schreibweise der Zahl streng", () => {
    expect(samePassValue("lines.0.unitPrice", "100,00", "100.00")).toBe(false);
    expect(samePassValue("lines.0.unitPrice", "5,35", "5,53")).toBe(false);
  });

  it("vergleicht Nicht-Betraege unveraendert", () => {
    expect(samePassValue("lines.0.description", "Brot €", "Brot")).toBe(false);
    expect(samePassValue("lines.0.quantity", "2 €", "2")).toBe(false);
  });
});
