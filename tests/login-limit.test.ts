import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * Drosselung von Login und Registrierung (Security-Review 06.11.2026, M1).
 *
 * Die Grenzen selbst prueft `supabase/tests/24-login-drosselung.test.sql`.
 * Hier geht es um die Server-Seite: welcher Schluessel die Datenbank erreicht
 * und dass ein Ausfall des Zaehlers ablehnt statt durchzulassen.
 */

const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ rpc }),
}));

const { authAttemptKey, checkAuthAttempt, tooManyAttemptsMessage } = await import(
  "@/lib/auth/login-limit"
);

describe("authAttemptKey", () => {
  test("SHA-256 hex der normalisierten Adresse", () => {
    // echo -n "max@example.test" | sha256sum
    expect(authAttemptKey("max@example.test")).toBe(
      "978e8dfbb6cafa24888ffe5a0006deb1cd7d0007424c0c00473f476b306222c1",
    );
  });

  test("Schreibweise und Leerraum oeffnen keinen zweiten Topf", () => {
    const k = authAttemptKey("max@example.test");
    expect(authAttemptKey("  MAX@Example.TEST ")).toBe(k);
    expect(authAttemptKey("max2@example.test")).not.toBe(k);
  });

  test("die Adresse selbst steckt nicht im Schluessel", () => {
    expect(authAttemptKey("max@example.test")).not.toContain("max");
  });
});

describe("checkAuthAttempt", () => {
  beforeEach(() => rpc.mockReset());

  test("schickt Zweck und Hash, nie die Adresse", async () => {
    rpc.mockResolvedValue({ data: { allowed: true, retryAfterSeconds: 0 }, error: null });
    await expect(checkAuthAttempt("login", "Max@Example.test")).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
    expect(rpc).toHaveBeenCalledWith("consume_auth_attempt", {
      p_scope: "login",
      p_key_hash: authAttemptKey("max@example.test"),
    });
    expect(JSON.stringify(rpc.mock.calls)).not.toContain("@");
  });

  test("abgelehnt: Wartezeit aus der Datenbank", async () => {
    rpc.mockResolvedValue({ data: { allowed: false, retryAfterSeconds: 123 }, error: null });
    await expect(checkAuthAttempt("signup", "a@b.test")).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 123,
    });
  });

  test("Fehler oder kaputte Antwort lehnen ab", async () => {
    for (const answer of [
      { data: null, error: { message: "down" } },
      { data: null, error: null },
      { data: [true], error: null },
      { data: "ja", error: null },
    ]) {
      rpc.mockResolvedValueOnce(answer);
      const r = await checkAuthAttempt("login", "a@b.test");
      expect(r.allowed).toBe(false);
      expect(r.retryAfterSeconds).toBeGreaterThan(0);
    }
  });
});

describe("tooManyAttemptsMessage", () => {
  test("rundet auf ganze Minuten auf", () => {
    expect(tooManyAttemptsMessage(1)).toBe("Zu viele Versuche. Bitte in 1 Minute erneut versuchen.");
    expect(tooManyAttemptsMessage(61)).toBe("Zu viele Versuche. Bitte in 2 Minuten erneut versuchen.");
  });
});
