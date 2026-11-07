import { createHash } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import type { RateLimitResult } from "@/lib/rate-limit";

/**
 * Drosselung von Login und Registrierung (Security-Review 06.11.2026, M1;
 * Migration `20261106130000_review_m1_login_drosselung.sql`).
 *
 * Supabase Auth drosselt pro IP — bei einer Server Action ist das die IP des
 * Next-Servers, ein Topf fuer alle. Dieser Zaehler steht davor und zaehlt je
 * **Zweck und E-Mail-Adresse**. Die Adresse verlaesst den Server nur als
 * SHA-256 der normalisierten Form; Grenzen und Fenster bestimmt die Datenbank
 * (`private.auth_attempt_scopes`), nicht der Aufrufer.
 *
 * Faellt der Zaehler aus, wird abgelehnt (wie `checkRateLimit`): Der Login
 * braucht die Datenbank ohnehin, und ein Ausfall soll nicht genau das
 * Durchprobieren oeffnen, gegen das der Zaehler da ist.
 */

export type AuthAttemptScope = "login" | "signup";

const UNAVAILABLE_RETRY_SECONDS = 5;

/**
 * Schluessel einer E-Mail-Adresse: SHA-256 (hex) von `trim().toLowerCase()`.
 * Gross-/Kleinschreibung und Leerraum duerfen keinen zweiten Topf oeffnen.
 */
export function authAttemptKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase(), "utf8").digest("hex");
}

export async function checkAuthAttempt(
  scope: AuthAttemptScope,
  email: string,
): Promise<RateLimitResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("consume_auth_attempt", {
    p_scope: scope,
    p_key_hash: authAttemptKey(email),
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    return { allowed: false, retryAfterSeconds: UNAVAILABLE_RETRY_SECONDS };
  }

  const allowed = data.allowed === true;
  const retry = Number(data.retryAfterSeconds);
  return {
    allowed,
    retryAfterSeconds: allowed
      ? 0
      : Number.isFinite(retry) && retry > 0
        ? retry
        : UNAVAILABLE_RETRY_SECONDS,
  };
}

/** Meldung fuer das Formular — nennt die Wartezeit in ganzen Minuten. */
export function tooManyAttemptsMessage(retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Zu viele Versuche. Bitte in ${minutes} ${minutes === 1 ? "Minute" : "Minuten"} erneut versuchen.`;
}
