import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Fremder, minifizierter Code: der pdf.js-Worker wird aus node_modules
    // kopiert (scripts/sync-pdf-worker.ts) und ist kein Quellcode dieses
    // Projekts. Ihn zu linten ergibt ~1.500 Meldungen ueber eine Datei, an der
    // niemand etwas aendern kann — und verdeckt damit echte Befunde.
    "public/pdf.worker.min.mjs",
    // Arbeitsverzeichnis der Supabase-CLI: `supabase start` legt dort die
    // gebuendelte Edge-Runtime ab. Gitignored, lokal aber vorhanden.
    "supabase/.temp/**",
    "supabase/.branches/**",
  ]),
]);

export default eslintConfig;
