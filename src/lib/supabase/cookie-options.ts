import type { CookieOptions } from "@supabase/ssr";

/**
 * Haerteres Cookie-Profil als der `@supabase/ssr`-Default.
 *
 * Die Bibliothek setzt das Auth-Cookie bewusst mit `httpOnly: false`, weil
 * `createBrowserClient` die Session aus `document.cookie` liest. Diese App hat
 * keinen Browser-Client im Einsatz — jeder Supabase-Zugriff laeuft ueber Server
 * Components, Server Actions oder Route Handler. Damit kostet `httpOnly`
 * nichts, nimmt einem XSS aber den Zugriff auf Access- **und** Refresh-Token.
 *
 * `secure` nur in der Produktion: lokal laeuft der Dev-Server ueber http, ein
 * `Secure`-Cookie wuerde dort nie gesetzt.
 *
 * Nicht steuerbar ist `maxAge` — `@supabase/ssr` ueberschreibt es nach dem
 * Merge fest mit seinem Default (400 Tage). Die tatsaechliche Sitzungsdauer
 * haengt ohnehin am Refresh-Token, nicht am Cookie-Ablauf.
 *
 * **Wenn spaeter ein Client-Component-Supabase-Zugriff dazukommt** (z. B.
 * Realtime), faellt diese Annahme — dann muss der Zugriff serverseitig
 * gespiegelt oder diese Haertung zurueckgenommen werden.
 */
export const AUTH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
} as const satisfies CookieOptions;
