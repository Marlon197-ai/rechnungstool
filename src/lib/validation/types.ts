import type { InvoiceProfile } from "@/lib/invoice/generate/profiles";

/**
 * Das normative Pflicht-Gate (guidelines 009).
 *
 * `rules/invoicing.md` verbietet jeden Bypass — auch im Dev. Deshalb hat dieses
 * Modul bewusst **keinen** "skip"-Pfad und keinen Fallback, der bei fehlendem
 * Werkzeug `valid: true` zurueckgibt. Steht kein Validator zur Verfuegung,
 * wirft die Fabrik (`getValidator`), und der Finalisierungs-Flow bricht ab.
 * Eine Rechnung, die nicht geprueft werden konnte, gilt als nicht geprueft.
 *
 * Zwei Implementierungen, eine Schnittstelle:
 *
 *  - `LocalProcessValidator` ruft KoSIT und veraPDF direkt als JVM-Prozess auf
 *    (`tools/bin/`). Das ist derselbe Werkzeugsatz, mit dem Spec 06 verifiziert
 *    wurde, und er laeuft auf diesem Rechner heute.
 *  - `HttpContainerValidator` spricht den Container aus `validator/` an. Das ist
 *    der Weg fuer die Produktion, wo kein JDK neben der App liegt.
 *
 * Welcher gilt, entscheidet die Umgebung — nicht der Aufrufer.
 */

export type ValidationEngine = "kosit" | "verapdf";

export type ValidationResult = {
  valid: boolean;
  engine: ValidationEngine;
  /**
   * Der Rohbericht des Werkzeugs (KoSIT: XML, veraPDF: Text).
   *
   * Bewusst ungekuerzt: `rules/verification.md` verlangt, die Ausgabe zu
   * **zeigen** statt sie zusammenzufassen, und im Fehlerfall ist der Bericht das
   * Einzige, was die Ursache benennt.
   */
  report: string;
  /** Aus dem Bericht extrahierte Fehlermeldungen — das, was die UI anzeigt. */
  errors: string[];
  /**
   * Welches Pruefszenario KoSIT gewaehlt hat. Der Validator waehlt es aus dem
   * Dokumentinhalt; weicht es vom erwarteten Profil ab, wurde faktisch etwas
   * anderes geprueft als gemeint.
   */
  scenario?: string;
};

export interface Validator {
  /** KoSIT gegen das CII-XML. `profile` bestimmt das erwartete Szenario. */
  validateXml(xml: string, profile: InvoiceProfile): Promise<ValidationResult>;
  /**
   * Eingangsbeleg (Spec 18): kein erwartetes Szenario — KoSIT waehlt selbst
   * (CII oder UBL, XRechnung oder EN 16931). Ob ueberhaupt eines passte, steht
   * im Bericht (`noScenarioMatched`).
   */
  validateIncomingXml(xml: string): Promise<ValidationResult>;
  /** veraPDF gegen das ZUGFeRD-PDF (PDF/A-3b). */
  validatePdfA(pdf: Uint8Array): Promise<ValidationResult>;
  /** Ist das Werkzeug einsatzbereit? Fuer Healthcheck und klare Fehlermeldung. */
  health(): Promise<{ ok: boolean; detail: string }>;
  /** Fuer Logs und Reports — welcher Weg hat geprueft. */
  readonly kind: "local" | "http";
}

/**
 * Wird geworfen, wenn gar nicht geprueft werden konnte (Werkzeug fehlt,
 * Container nicht erreichbar, Zeitueberschreitung).
 *
 * Ausdruecklich **kein** `ValidationResult` mit `valid: false`: Das waere die
 * Aussage "geprueft und durchgefallen". Hier ist die Aussage "nicht geprueft",
 * und die muss der Aufrufer anders behandeln duerfen — auch wenn beide Wege
 * dasselbe Ergebnis haben: keine Finalisierung.
 */
export class ValidatorUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidatorUnavailableError";
  }
}

/** Das Szenario, das KoSIT je Profil ausgewaehlt haben muss. */
export const EXPECTED_SCENARIO: Record<InvoiceProfile, string> = {
  xrechnung_cii: "EN16931 XRechnung (CII)",
  zugferd_en16931: "EN16931 (CII)",
};
