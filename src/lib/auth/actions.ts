"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { credentialsSchema } from "@/lib/auth/schemas";
import { checkAuthAttempt, tooManyAttemptsMessage } from "@/lib/auth/login-limit";

// State fuer useActionState in den Formularen. `success` markiert bei der
// Registrierung den "Bitte E-Mail bestaetigen"-Zustand.
export type AuthState = { error?: string; success?: boolean } | null;

function firstIssue(
  result: ReturnType<typeof credentialsSchema.safeParse>,
): string {
  return result.success
    ? "Ungültige Eingabe."
    : (result.error.issues[0]?.message ?? "Ungültige Eingabe.");
}

export async function signIn(
  _prev: AuthState,
  formData: FormData,
): Promise<AuthState> {
  const parsed = credentialsSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: firstIssue(parsed) };

  // Review M1: eigener Zaehler je E-Mail, bevor Supabase gefragt wird.
  const limit = await checkAuthAttempt("login", parsed.data.email);
  if (!limit.allowed) return { error: tooManyAttemptsMessage(limit.retryAfterSeconds) };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);

  if (error) {
    if (error.code === "email_not_confirmed") {
      return {
        error:
          "Diese E-Mail ist noch nicht bestätigt. Bitte zuerst den Link in der Bestätigungs-Mail öffnen.",
      };
    }
    return { error: "E-Mail oder Passwort ist falsch." };
  }

  redirect("/");
}

/**
 * GoTrue-Fehlercodes → deutsche Meldungen.
 *
 * Die rohe `error.message` darf **nicht** an die Oberflaeche: Sie ist englisch,
 * technisch und spiegelt die Eingabe zurueck (real gemessen:
 * `Email address "…@example.com" is invalid`). `signIn` mappt seine Codes seit
 * jeher; hier fehlte das.
 */
function signUpErrorMessage(code: string | undefined): string {
  switch (code) {
    case "email_address_invalid":
      return "Diese E-Mail-Adresse akzeptiert der Anbieter nicht. Bitte eine andere verwenden.";
    case "user_already_exists":
    case "email_exists":
      return "Zu dieser E-Mail existiert bereits ein Konto. Bitte anmelden oder eine andere Adresse verwenden.";
    case "weak_password":
      return "Das Passwort ist zu schwach. Bitte ein längeres oder komplexeres wählen.";
    case "over_email_send_rate_limit":
    case "over_request_rate_limit":
      return "Zu viele Versuche in kurzer Zeit. Bitte einige Minuten warten und es erneut versuchen.";
    case "signup_disabled":
      return "Die Registrierung ist derzeit deaktiviert.";
    default:
      return "Die Registrierung ist fehlgeschlagen. Bitte später erneut versuchen.";
  }
}

/**
 * Ziel des Bestaetigungslinks.
 *
 * Zeigt auf die Bestaetigungs-Route, nicht auf „/": Nutzt das Projekt die
 * Default-Vorlage (`{{ .ConfirmationURL }}`), landet der `code` damit dort, wo
 * er auch eingeloest wird.
 *
 * Die Basis kommt aus `SITE_URL` und **nicht** aus dem `Host`-Header: Der
 * Header ist vom Aufrufer frei setzbar, und ein gefaelschter Host schickt den
 * Link in die Mail eines echten Nutzers auf eine fremde Domain, sobald die
 * Redirect-Allowlist im Supabase-Dashboard grosszuegiger steht als noetig. Der
 * Header-Fallback bleibt deshalb der lokalen Entwicklung vorbehalten; fehlt die
 * Variable in der Produktion, wird gar kein Ziel mitgegeben und Supabase faellt
 * auf die dort konfigurierte Site URL zurueck — unbequem, aber nie fremd.
 */
async function confirmRedirectTo(): Promise<string | undefined> {
  const configured = process.env.SITE_URL?.trim().replace(/\/+$/, "");
  if (configured) return `${configured}/auth/confirm`;

  if (process.env.NODE_ENV === "production") return undefined;

  const h = await headers();
  // `x-forwarded-proto` statt hart „https": lokal laeuft die App ueber http,
  // und ein falsches Schema im Bestaetigungslink fuehrt ins Leere.
  const host = h.get("host");
  const proto = h.get("x-forwarded-proto") ?? "http";
  const origin = h.get("origin") ?? (host ? `${proto}://${host}` : "");

  return origin ? `${origin}/auth/confirm` : undefined;
}

export async function signUp(
  _prev: AuthState,
  formData: FormData,
): Promise<AuthState> {
  const parsed = credentialsSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: firstIssue(parsed) };

  // Review M1: jeder Versuch kann eine Mail ausloesen — eigener, engerer Topf.
  const limit = await checkAuthAttempt("signup", parsed.data.email);
  if (!limit.allowed) return { error: tooManyAttemptsMessage(limit.retryAfterSeconds) };

  const supabase = await createClient();
  const emailRedirectTo = await confirmRedirectTo();

  const { error } = await supabase.auth.signUp({
    ...parsed.data,
    options: emailRedirectTo ? { emailRedirectTo } : undefined,
  });

  if (error) return { error: signUpErrorMessage(error.code) };

  return { success: true };
}

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
