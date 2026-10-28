import type { NextConfig } from "next";

/**
 * Security-Header (Spec 03, Review 06.09.2026, Befund S3).
 *
 * Sie standen bisher nirgends. Die Shell traegt zwei nicht rueckholbare
 * Aktionen — Abmelden und den Loeschantrag — und war ohne `frame-ancestors`
 * einbettbar. Zugeordnet war der Punkt Spec 16 (S5), die auf unbestimmte Zeit
 * zurueckgestellt ist; die Header kosten aber eine Repo-Aenderung und kein
 * Deployment, also stehen sie hier statt in einer Anbieter-Einstellung.
 *
 * Die CSP gilt **nur in der Produktion**: `next dev` braucht `eval` und eine
 * Websocket-Verbindung fuer HMR, und eine Richtlinie, die lokal jeden Tag
 * stoert, wird abgeschaltet statt gepflegt. Gleiche Ueberlegung wie beim
 * `secure`-Flag in `src/lib/supabase/cookie-options.ts`.
 *
 * Zu den einzelnen Direktiven:
 *   script-src   `'unsafe-inline'` ist unvermeidbar — Next.js legt seinen
 *                Bootstrap inline ab, und next-themes setzt die Theme-Klasse
 *                per Inline-Script vor dem ersten Paint (genau das verhindert
 *                den Theme-Flash aus Kriterium 32). Ein Nonce dafuer muesste
 *                durch `proxy.ts` gereicht werden und macht jede Antwort
 *                unbedingt dynamisch — das gehoert in eine eigene Runde.
 *   object-src   `'self'`, nicht `'none'`: Die PDF-Vorschau bettet das eigene
 *                `/api/invoices/[id]/preview` als `<object>` ein.
 *   worker-src   pdf.js laedt seinen Worker als statisches Asset und faellt in
 *                manchen Browsern auf einen Blob-Worker zurueck.
 *   connect-src  `'self'` **plus der Storage-Ursprung** — siehe unten. Ein
 *                Browser-Client, der mit der Datenbank spricht, existiert
 *                weiterhin nicht (cookie-options.ts).
 */

/**
 * Der Storage-Ursprung von Supabase gehoert in die CSP.
 *
 * Gefunden im Visual Loop am 06.09.2026 auf dem Produktionsserver: Die
 * PDF-Vorschau einer festgeschriebenen Rechnung zeigte statt des Belegs den
 * Fallback „Die PDF-Vorschau laesst sich in diesem Browser nicht einbetten."
 * `/api/invoices/[id]/preview` und `/api/invoices/[id]/download` liefern das
 * Dokument naemlich nicht selbst aus, sondern leiten mit `307` auf eine
 * **signierte Storage-URL** weiter — also auf einen fremden Ursprung.
 * `object-src 'self'` und `connect-src 'self'` weisen den ab: den
 * `<object>`-Beleg genauso wie den `fetch` hinter „Herunterladen".
 *
 * Der Ursprung wird aus der oeffentlichen Supabase-URL abgeleitet (sie liegt
 * ohnehin im Client-Bundle) und auf Schema und Host reduziert. Fehlt sie,
 * bleibt die Richtlinie eng — dann laeuft die Anwendung ohnehin nicht.
 */
function storageOrigin(): string | null {
  const raw = process.env["NEXT_PUBLIC_SUPABASE_URL"];
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

function buildCsp(): string {
  const storage = storageOrigin();
  const withStorage = (directive: string) =>
    storage ? `${directive} ${storage}` : directive;

  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    // Der `fetch` hinter „Herunterladen" folgt der Weiterleitung auf Storage.
    withStorage("connect-src 'self'"),
    // Die eingebettete Belegvorschau (`<object data="/api/…/preview">`).
    withStorage("object-src 'self'"),
    // Chrome zeigt ein eingebettetes PDF in einem eigenen Rahmen.
    withStorage("frame-src 'self'"),
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Belege tragen ihre ID im Pfad; die soll auch dann nicht abfliessen, wenn
  // spaeter einmal ein externer Link in der App landet.
  { key: "Referrer-Policy", value: "same-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
  ...(process.env.NODE_ENV === "production"
    ? [
        { key: "Content-Security-Policy", value: buildCsp() },
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains",
        },
      ]
    : []),
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },

  experimental: {
    /**
     * Der Puffer, den Next.js fuer jeden Request anlegt, weil diese App einen
     * Proxy hat (`src/proxy.ts` haelt die Supabase-Session frisch).
     *
     * Warum das hier stehen muss, obwohl es nach einem Detail aussieht: Der
     * Default liegt bei 10 MB, und ein groesserer Body wird **stillschweigend
     * abgeschnitten** — die Anfrage laeuft laut Doku normal weiter, nur mit
     * 
     * unvollstaendigem Body (`proxyClientMaxBodySize.md`). Fuer einen
     * Datei-Upload ist das der gefaehrlichste denkbare Default: Das Limit des
     * Frameworks laege unter dem eigenen (`MAX_UPLOAD_BYTES`, 10 MiB), und die
     * Ablehnung einer zu grossen Datei entstuende zufaellig beim Parsen des
     * abgeschnittenen Multipart-Bodies statt bewusst im eigenen Code.
     * 
     *
     * Der Wert liegt deshalb bewusst **ueber** dem Upload-Limit: Die Grenze
     * zieht `MAX_UPLOAD_BYTES` mit einer verstaendlichen Meldung, nicht ein
     * Puffer mit einer Warnung im Serverlog. Verlaesst sich der Upload nicht
     * darauf — der Content-Length-Vorfilter und der Multipart-Parser fangen
     * den Fall unabhaengig davon ab (`src/app/api/imports/route.ts`).
     */
    proxyClientMaxBodySize: "12mb",

    /**
     * Turbopack legt kompilierte Routen in `.next` ab und nimmt sie beim
     * naechsten `next dev` wieder auf (27.10.2026). Ohne den Cache kompilierte
     * jeder Neustart jede Route beim ersten Aufruf neu — gemessen 4–15 s je
     * Seite. Laut Doku dieser Version stabil fuer `next dev`; fuer
     * `next build` ist er experimentell und bleibt deshalb aus.
     */
    turbopackFileSystemCacheForDev: true,
  },
};

export default nextConfig;
