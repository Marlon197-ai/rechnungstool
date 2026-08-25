import { createClient } from "@/lib/supabase/server";

/**
 * Das Access-Token der laufenden Sitzung — für den Realtime-Kanal im Browser.
 *
 * **Warum `getSession()` und nicht `getUser()`.** `getUser()` fragt den
 * Auth-Server und liefert einen verifizierten Nutzer, aber kein Token;
 * `getSession()` liest das Cookie und liefert das Token, ohne es zu
 * verifizieren. Für eine Autorisierungsentscheidung wäre das der falsche Weg —
 * hier wird aber nichts entschieden: Das Token wird nur weitergereicht, und
 * geprüft wird es dort, wo es ankommt (Realtime prüft Signatur und RLS selbst).
 * Ein gefälschtes Cookie ergäbe hier ein Token, das der Realtime-Server sofort
 * ablehnt.
 *
 * Weitergegeben wird ausschließlich das **Access**-Token, nie das
 * Refresh-Token: Das Auth-Cookie bleibt `httpOnly` (Spec 02), und ein XSS
 * bekäme damit eine ablaufende Sitzung statt einer erneuerbaren. Die
 * Abwägung steht in `lib/supabase/realtime.ts`.
 */
export async function getRealtimeAccessToken(): Promise<string | null> {
  const supabase = await createClient();

  const {
    data: { session },
  } = await supabase.auth.getSession();

  return session?.access_token ?? null;
}
