/**
 * Der Transportweg zum Validierungs-Container (Review Spec 16, S4).
 *
 * Geprueft wird die reine Funktion, nicht die Fabrik: `getValidator` liest die
 * Umgebung, und ein Test, der `process.env` umschreibt, prueft am Ende den
 * Testaufbau. Die Entscheidung selbst liegt vollstaendig in
 * `assertSecureValidatorUrl`.
 */
import { describe, expect, it } from "vitest";

import { assertSecureValidatorUrl } from "@/lib/validation";
import { ValidatorUnavailableError } from "@/lib/validation/types";

describe("assertSecureValidatorUrl", () => {
  it("laesst https durch", () => {
    expect(assertSecureValidatorUrl("https://validator.internal")).toBe("https://validator.internal");
    expect(assertSecureValidatorUrl("https://validator.fly.dev:8443/")).toBe(
      "https://validator.fly.dev:8443/",
    );
  });

  it("laesst Klartext gegen Loopback durch — der lokale Pruefweg", () => {
    for (const url of ["http://localhost:8099", "http://127.0.0.1:8099", "http://[::1]:8099"]) {
      expect(assertSecureValidatorUrl(url)).toBe(url);
    }
  });

  it("weist Klartext gegen alles andere ab", () => {
    for (const url of [
      "http://validator.fly.dev",
      "http://10.0.0.7:8099",
      "http://localhost.attacker.example",
    ]) {
      expect(() => assertSecureValidatorUrl(url)).toThrow(ValidatorUnavailableError);
    }
  });

  it("weist fremde Protokolle ab — auch gegen Loopback", () => {
    expect(() => assertSecureValidatorUrl("file:///etc/passwd")).toThrow(ValidatorUnavailableError);
    expect(() => assertSecureValidatorUrl("ftp://localhost/report")).toThrow(
      ValidatorUnavailableError,
    );
  });

  it("weist ab, was gar keine URL ist", () => {
    for (const url of ["validator.internal:8099", "", "   "]) {
      expect(() => assertSecureValidatorUrl(url)).toThrow(ValidatorUnavailableError);
    }
  });

  it("nennt die URL in keiner Meldung", () => {
    const url = "http://validator.fly.dev/secret-path";
    expect(() => assertSecureValidatorUrl(url)).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("validator.fly.dev") }),
    );
  });
});
