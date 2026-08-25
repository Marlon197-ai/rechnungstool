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
      url.replace(/\/+$/, ""),
      process.env.VALIDATOR_TOKEN?.trim() || undefined,
    );
  }

  return new LocalProcessValidator();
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
