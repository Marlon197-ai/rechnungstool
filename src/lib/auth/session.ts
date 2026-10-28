import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

/** Was die Anwendung vom angemeldeten Nutzer braucht — beides steht im JWT. */
export type SessionUser = {
  id: string;
  email: string | null;
};

/**
 * Der verifizierte Nutzer der laufenden Anfrage.
 *
 * `supabase.auth.getClaims()` prueft die Signatur des Access-Tokens. Bei
 * asymmetrischen Signaturschluesseln (Standard neuer Projekte, lokal ES256)
 * geschieht das lokal gegen den zwischengespeicherten oeffentlichen Schluessel
 * — ohne Roundtrip zum Auth-Server, den `getUser()` bei jedem Aufruf kostete
 * (gemessen 27.10.2026: 300–1000 ms je Klick zusammen mit dem Proxy). Mit
 * symmetrischem Schluessel fragt `getClaims()` weiterhin den Auth-Server; die
 * Pruefung ist in beiden Faellen dieselbe Signaturpruefung, kein Vertrauen in
 * das Cookie wie bei `getSession()`.
 *
 * Gebraucht werden nur `id` und `email`, und beide stehen im Token. Dass ein
 * frisch gesperrtes Konto erst mit Ablauf des Tokens herausfaellt, deckt die
 * Karenzsperre ab: Sie prueft den Loeschantrag im Proxy bei jeder Anfrage
 * gegen die Datenbank.
 *
 * `cache()` aus React haelt das Ergebnis fuer die Dauer **einer** Anfrage fest
 * — kein Caching ueber Anfragen hinweg.
 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const supabase = await createClient();

  const { data, error } = await supabase.auth.getClaims();
  const claims = data?.claims;

  if (error || !claims?.sub) return null;

  return {
    id: claims.sub,
    email: typeof claims.email === "string" ? claims.email : null,
  };
});
