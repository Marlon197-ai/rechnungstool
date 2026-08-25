import { createBrowserClient } from "@supabase/ssr";

import type { Database } from "@/lib/supabase/types";

/**
 * Realtime im Browser — der eine Supabase-Zugriff, der nicht server-seitig
 * laeuft (guidelines 003, Spec 11).
 *
 * **Warum das hier steht und nicht in `client.ts`.** Das Auth-Cookie ist
 * `httpOnly` (Spec 02, `cookie-options.ts`): Der normale Browser-Client kann
 * die Session gar nicht lesen. Diese Haertung bleibt — sie nimmt einem XSS das
 * **Refresh**-Token, also die verlaengerbare Sitzung.
 *
 * Der Weg hier ist der andere, den `cookie-options.ts` ausdruecklich offen
 * laesst: „der Zugriff [wird] serverseitig gespiegelt". Die Server Component
 * reicht das **Access**-Token durch, und es wird ausschliesslich fuer den
 * WebSocket gesetzt. Was daraus folgt, gehoert zur Entscheidung dazu:
 *
 *  - Exponiert ist ein kurzlebiges Access-Token (~1 h), **kein** Refresh-Token.
 *    Ein XSS bekaeme damit eine ablaufende Sitzung statt einer erneuerbaren.
 *  - Der Client hat **keinen** Cookie-Zugriff (`getAll`/`setAll` leer), er kann
 *    also auch keine Session anlegen oder ueberschreiben.
 *  - **Die RLS gilt unveraendert.** Realtime prueft jede Aenderung gegen den
 *    Nutzer im Token; ein fremder Job erreicht diesen Kanal nicht.
 *  - Laeuft das Token ab, endet der Kanal. Das ist der Grund, warum die
 *    aufrufende Komponente zusaetzlich einen Fallback braucht und sich nicht
 *    allein auf Realtime verlassen darf.
 */
export function createRealtimeClient(accessToken: string) {
  const client = createBrowserClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      // Kein Cookie-Zugriff: Dieser Client hat keine eigene Session und soll
      // auch keine bekommen. Er kennt genau das Token, das ihm gegeben wurde.
      cookies: { getAll: () => [], setAll: () => {} },
      auth: { persistSession: false, autoRefreshToken: false },
    },
  );

  // Der dokumentierte Weg fuer ein selbst mitgebrachtes Token: nach dem
  // Erzeugen des Clients und **vor** dem Beitritt zu einem Kanal setzen.
  client.realtime.setAuth(accessToken);

  return client;
}
