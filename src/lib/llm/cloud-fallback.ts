import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

import { extractionSchema, type ExtractionResult } from "@/lib/import/extraction";
import {
  EXTRACTION_SYSTEM_PROMPT,
  EXTRACTION_USER_PROMPT,
} from "@/lib/prompts/extraction";

/**
 * Cloud-Fallback der Extraktion — **standardmaessig aus**.
 *
 * guidelines 005 und `rules/security.md`: „Der **Cloud-Fallback ist
 * standardmaessig deaktiviert**. Seine Aktivierung ist eine bewusste
 * Konfiguration, kein Default — sonst verlaesst Rechnungsinhalt unbemerkt die
 * Infrastruktur."
 *
 * Das ist hier woertlich umgesetzt: `isCloudFallbackEnabled()` verlangt ein
 * ausdrueckliches `IMPORT_CLOUD_FALLBACK=1`. Ein vorhandener API-Key allein
 * schaltet **nichts** frei — sonst genuegte eine geerbte Umgebungsvariable,
 * damit Rechnungen eines Mandanten an einen Dritten gehen. Beide Bedingungen
 * muessen zutreffen, und der Aufrufer muss zusaetzlich selbst entscheiden, den
 * Fallback zu benutzen.
 *
 * Der Key wird gelesen und nie ausgegeben: keine Log-Zeile, keine
 * Fehlermeldung, kein Rueckgabewert enthaelt ihn. Die Fehlermeldungen unten
 * sprechen deshalb ueber *Zustaende* („nicht aktiviert", „kein Schluessel
 * hinterlegt") und nie ueber Werte.
 *
 * **Datenschutz-Konsequenz, die ein Aufrufer kennen muss:** Wird dieser Pfad
 * benutzt, verlaesst der Rechnungsinhalt die eigene Infrastruktur. Das ist
 * kein Implementierungsdetail, sondern eine Frage des
 * Auftragsverarbeitungsvertrags — deshalb steht der Schalter in der Umgebung
 * und nicht in der Oberflaeche.
 */

/**
 * Das Modell fuer den Fallback.
 *
 * Claude Opus 5 kann Bilder lesen und die Antwort per JSON-Schema erzwingen —
 * beides braucht die Extraktion. Ueber die Umgebung ueberschreibbar, damit die
 * Modellwahl nicht bei jeder Aenderung einen Deploy braucht.
 */
export const DEFAULT_CLOUD_MODEL = "claude-opus-5";

export type CloudFallbackConfig = {
  apiKey: string;
  model: string;
};

/** Ist der Fallback ausdruecklich eingeschaltet? */
export function isCloudFallbackEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = env.IMPORT_CLOUD_FALLBACK?.trim().toLowerCase();
  return flag === "1" || flag === "true";
}

export type CloudFallbackStatus =
  | { available: true; config: CloudFallbackConfig }
  | { available: false; reason: string };

/**
 * Prueft beide Bedingungen und liefert entweder eine benutzbare Konfiguration
 * oder den Grund, warum es keine gibt.
 *
 * Bewusst kein `throw`: Der Aufrufer soll den Fallback ueberspringen koennen,
 * ohne dass ein nicht konfigurierter Optionalpfad wie ein Defekt aussieht.
 */
export function cloudFallbackStatus(
  env: NodeJS.ProcessEnv = process.env,
): CloudFallbackStatus {
  if (!isCloudFallbackEnabled(env)) {
    return {
      available: false,
      reason: "Der Cloud-Fallback ist nicht aktiviert (IMPORT_CLOUD_FALLBACK).",
    };
  }

  const apiKey = env.ANTHROPIC_API_KEY?.trim();

  if (!apiKey) {
    return {
      available: false,
      reason: "Fuer den Cloud-Fallback ist kein Schluessel hinterlegt.",
    };
  }

  return {
    available: true,
    config: { apiKey, model: env.CLOUD_MODEL?.trim() || DEFAULT_CLOUD_MODEL },
  };
}

/**
 * Extraktion ueber die Cloud — nur aufrufen, wenn `cloudFallbackStatus()`
 * `available` gemeldet hat.
 *
 * Die Haertung ist **dieselbe** wie im lokalen Pfad, und das ist der Punkt:
 * Es sind exakt dieselben Prompts aus `lib/prompts/extraction.ts` und exakt
 * dasselbe zod-Schema. Ein lokales Modell ist durch boesartigen Dateiinhalt
 * genauso manipulierbar wie ein Cloud-Modell (`rules/security.md`) — der
 * Wechsel des Anbieters aendert an der Injection-Lage nichts und darf deshalb
 * auch keine andere Absicherung haben.
 */
export async function extractViaCloud(
  config: CloudFallbackConfig,
  images: string[],
): Promise<ExtractionResult | null> {
  const client = new Anthropic({ apiKey: config.apiKey });

  const response = await client.messages.parse({
    model: config.model,
    max_tokens: 16000,
    system: EXTRACTION_SYSTEM_PROMPT,
    output_config: { format: zodOutputFormat(extractionSchema) },
    messages: [
      {
        role: "user",
        content: [
          ...images.map((data) => ({
            type: "image" as const,
            source: { type: "base64" as const, media_type: "image/png" as const, data },
          })),
          { type: "text" as const, text: EXTRACTION_USER_PROMPT },
        ],
      },
    ],
  });

  // Eine Ablehnung ist kein Extraktionsergebnis. Sie wird als „nichts
  // gelesen" behandelt, damit der Aufrufer denselben Weg geht wie bei einem
  // gescheiterten lokalen Pass — und nicht etwa einen Erklaertext als
  // Rechnungsdaten weiterreicht.
  if (response.stop_reason === "refusal") {
    return null;
  }

  return response.parsed_output ?? null;
}
