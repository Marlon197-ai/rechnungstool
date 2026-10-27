import { redirect } from "next/navigation";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { safeNext } from "@/lib/auth/safe-next";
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

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const next = safeNext(searchParams.get("next"), origin);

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
