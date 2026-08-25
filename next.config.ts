import type { NextConfig } from "next";

const nextConfig: NextConfig = {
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
  },
};

export default nextConfig;
