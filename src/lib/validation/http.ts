import type { InvoiceProfile } from "@/lib/invoice/generate/profiles";
import {
  EXPECTED_SCENARIO,
  ValidatorUnavailableError,
  type ValidationResult,
  type Validator,
} from "@/lib/validation/types";

/**
 * Prueft ueber den Validierungs-Container (`validator/`).
 *
 * Der Weg fuer die Produktion: Dort liegt kein JDK neben der App, und
 * KoSIT/veraPDF/Mustang sind Java-Werkzeuge (Discovery, Finding 2). Der
 * Container ist ein **interner** Dienst — die URL steht ausschliesslich in
 * server-seitigen Env-Variablen (kein `NEXT_PUBLIC_`), und weder URL noch Token
 * werden geloggt (`rules/security.md`).
 *
 * Die Netz-Isolation (kein oeffentlicher Ingress) gehoert zum Deployment und
 * ist damit Spec 16.
 */

const TIMEOUT_MS = 120_000;

type ContainerResponse = {
  valid: boolean;
  report: string;
  errors?: string[];
  scenario?: string;
};

export class HttpContainerValidator implements Validator {
  readonly kind = "http" as const;

  constructor(
    private readonly baseUrl: string,
    private readonly token: string | undefined,
  ) {}

  private headers(contentType: string): Record<string, string> {
    const headers: Record<string, string> = { "content-type": contentType };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    return headers;
  }

  private async post(path: string, body: BodyInit, contentType: string): Promise<ContainerResponse> {
    let response: Response;

    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: this.headers(contentType),
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error: unknown) {
      // Die URL bleibt aus der Meldung heraus — sie ist ein internes Detail und
      // landet sonst ueber die Fehleranzeige beim Nutzer.
      throw new ValidatorUnavailableError(
        `Validierungs-Dienst nicht erreichbar: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (!response.ok) {
      throw new ValidatorUnavailableError(
        `Validierungs-Dienst antwortete mit HTTP ${response.status}.`,
      );
    }

    return (await response.json()) as ContainerResponse;
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      const response = await fetch(`${this.baseUrl}/health`, {
        headers: this.token ? { authorization: `Bearer ${this.token}` } : undefined,
        signal: AbortSignal.timeout(10_000),
      });
      return response.ok
        ? { ok: true, detail: "Validierungs-Container erreichbar" }
        : { ok: false, detail: `Validierungs-Container antwortete mit HTTP ${response.status}` };
    } catch (error: unknown) {
      return {
        ok: false,
        detail: `Validierungs-Container nicht erreichbar: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  async validateXml(xml: string, profile: InvoiceProfile): Promise<ValidationResult> {
    const data = await this.post(
      `/validate/xml?profile=${encodeURIComponent(profile)}`,
      xml,
      "application/xml",
    );

    const expected = EXPECTED_SCENARIO[profile];
    if (data.valid && data.scenario && data.scenario !== expected) {
      return {
        valid: false,
        engine: "kosit",
        report: data.report,
        scenario: data.scenario,
        errors: [
          `Geprüft wurde das Szenario „${data.scenario}", erwartet war „${expected}".`,
        ],
      };
    }

    return {
      valid: data.valid,
      engine: "kosit",
      report: data.report,
      errors: data.errors ?? [],
      scenario: data.scenario,
    };
  }

  async validateIncomingXml(xml: string): Promise<ValidationResult> {
    // Ohne `profile`: Der Container setzt dann keine Szenario-Erwartung
    // (`expectedScenarioFor(undefined)` in `validator/server.mjs`).
    const data = await this.post("/validate/xml", xml, "application/xml");

    return {
      valid: data.valid,
      engine: "kosit",
      report: data.report,
      errors: data.errors ?? [],
      scenario: data.scenario,
    };
  }

  async validatePdfA(pdf: Uint8Array): Promise<ValidationResult> {
    const data = await this.post(
      "/validate/pdf",
      pdf as unknown as BodyInit,
      "application/pdf",
    );

    return {
      valid: data.valid,
      engine: "verapdf",
      report: data.report,
      errors: data.errors ?? [],
    };
  }
}
