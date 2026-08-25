import { redirect } from "next/navigation";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { createClient } from "@/lib/supabase/server";

/**
 * E-Mail-Bestaetigung.
 *
 * Die Route beherrscht **beide** Vorlagen, die Supabase anbietet — bewusst,
 * damit die Anwendung nicht an einer manuellen Dashboard-Einstellung haengt:
 *
 *   `?token_hash=…&type=…`  Vorlage mit `{{ .TokenHash }}` → `verifyOtp`
 *   `?code=…`               Default-Vorlage `{{ .ConfirmationURL }}` (PKCE)
 *                           → `exchangeCodeForSession`
 *
 * Vorher verarbeitete die Route nur `token_hash`. Stand im Dashboard noch die
 * Default-Vorlage, landete der Nutzer mit einem `code` in der URL, den niemand
 * einloeste: bestaetigt, aber ohne Session — und ohne jede Fehlermeldung.
 */

/** Die von `EmailOtpType` (supabase-js) zugelassenen Werte. */
const emailOtpTypeSchema = z.enum([
  "signup",
  "invite",
  "magiclink",
  "recovery",
  "email_change",
  "email",
]);

/**
 * Nur app-interne Ziele zulassen.
 *
 * `startsWith("/")` allein genuegt **nicht**: `//example.com` und `/\example.com`
 * beginnen ebenfalls mit `/`, sind aber protokollrelative URLs und schicken den
 * Nutzer auf eine fremde Domain. Dieselbe Luecke steckt im offiziellen
 * Supabase-Beispiel — deshalb hier ausdruecklich anders.
 */
function safeNext(raw: string | null): string {
  const value = raw ?? "/";

  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.startsWith("/\\")
  ) {
    return "/";
  }

  return value;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const next = safeNext(searchParams.get("next"));

  const tokenHash = searchParams.get("token_hash");
  // Externe Eingabe wird geprueft, nicht gecastet (rules/code-conventions.md).
  const type = emailOtpTypeSchema.safeParse(searchParams.get("type"));
  const code = searchParams.get("code");

  const supabase = await createClient();

  if (tokenHash && type.success) {
    const { error } = await supabase.auth.verifyOtp({
      type: type.data,
      token_hash: tokenHash,
    });
    if (!error) redirect(next);
  } else if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) redirect(next);
  }

  redirect("/auth/auth-code-error");
}
