import { HttpContainerValidator } from "@/lib/validation/http";
import { LocalProcessValidator } from "@/lib/validation/local";
import { ValidatorUnavailableError, type Validator } from "@/lib/validation/types";

/**
 * Welcher Validator gilt, entscheidet die Umgebung — nicht der Aufrufer.
 *
 *   VALIDATOR_URL gesetzt  -> Container (Produktion, Spec 16)
 *   sonst                  -> lokale Werkzeuge aus tools/bin
 *
 * Es gibt bewusst **keinen** dritten Fall. `rules/invoicing.md`: "KOSIT-
 * Validierung ist Pflicht, kein Bypass — auch nicht im Dev." Fehlt beides,
 * wirft `assertValidatorReady` und die Finalisierung bricht ab, statt eine
 * ungepruefte Rechnung durchzulassen.
 */
export function getValidator(): Validator {
  const url = process.env.VALIDATOR_URL?.trim();

  if (url) {
    return new HttpContainerValidator(
      assertSecureValidatorUrl(url).replace(/\/+$/, ""),
      process.env.VALIDATOR_TOKEN?.trim() || undefined,
    );
  }

  return new LocalProcessValidator();
}

/** Loopback — nur dort ist Klartext unbedenklich, weil er das Geraet nie verlaesst. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * `https` erzwingen, ausser gegen Loopback (Review Spec 16, S4).
 *
 * `HttpContainerValidator` haengt das Container-Token an **jeden** Request. Ein
 * versehentliches `http://…` in der Produktionsumgebung schickt damit das
 * einzige Geheimnis des Dienstes im Klartext durchs Netz — und nichts faellt
 * auf, weil die Pruefung ja funktioniert. Die Entscheidung faellt deshalb hier,
 * an der einzigen Stelle, die die URL liest, und sie faellt **geschlossen**:
 * Ein `ValidatorUnavailableError` blockiert das Finalisieren, statt es
 * ungeschuetzt laufen zu lassen (`rules/invoicing.md`, kein Bypass).
 *
 * Ausgenommen ist allein Loopback — der Weg, auf dem der Container lokal
 * geprueft wird (`validator/README.md`, `scripts/check-validator.ts`).
 */
export function assertSecureValidatorUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    // Die URL bleibt aus der Meldung heraus — sie ist ein internes Detail und
    // wandert sonst ueber die Fehleranzeige bis zum Nutzer (`rules/security.md`).
    throw new ValidatorUnavailableError("VALIDATOR_URL ist keine gueltige URL.");
  }

  if (parsed.protocol === "https:") return raw;
  if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname)) return raw;

  throw new ValidatorUnavailableError(
    "VALIDATOR_URL muss https sein — Klartext ist nur gegen localhost zulaessig.",
  );
}

/**
 * Stellt sicher, dass ueberhaupt geprueft werden kann — bevor der Flow
 * anfaengt, Artefakte zu bauen.
 *
 * Der frueher Abbruch ist Absicht: Ein Preflight, der erst nach der
 * PDF-Erzeugung an einem fehlenden JAR scheitert, kostet Zeit und erzeugt eine
 * Fehlermeldung, die nach einem Datenproblem aussieht.
 */
export async function assertValidatorReady(validator: Validator): Promise<void> {
  const { ok, detail } = await validator.health();
  if (!ok) throw new ValidatorUnavailableError(detail);
}

export { ValidatorUnavailableError } from "@/lib/validation/types";
export type { ValidationResult, Validator } from "@/lib/validation/types";
