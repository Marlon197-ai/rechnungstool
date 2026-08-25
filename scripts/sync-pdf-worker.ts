/**
 * Kopiert den pdf.js-Worker nach `public/`.
 *
 *   npx tsx scripts/sync-pdf-worker.ts
 *
 * **Warum eine Kopie und kein Import.** pdf.js startet seinen Worker nicht
 * ueber eine `new Worker(new URL(...))`-Expression, die ein Bundler sehen
 * koennte, sondern ueber einen URL-**String** in `GlobalWorkerOptions.workerSrc`.
 * Turbopack loest Magic Comments und `new Worker()` auf (siehe
 * `08-turbopack.md`), an einen zur Laufzeit gebildeten String kommt es aber
 * nicht heran. Der Worker muss deshalb als statisches Asset unter einer festen
 * URL liegen.
 *
 * **Warum ein Skript und keine eingecheckte Datei.** Die Worker-Datei muss
 * exakt zur installierten `pdfjs-dist`-Version passen — laufen beide
 * auseinander, bricht das Rendern zur Laufzeit mit einer Versionsmeldung ab.
 * Eine eingecheckte Kopie wuerde beim naechsten `npm update` still veralten.
 * Als `postinstall` laeuft der Abgleich immer dann, wenn sich die Version
 * aendern kann.
 */

import { copyFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

/** Die Datei, die im Browser laufen soll — minifiziert, als ES-Modul. */
const WORKER_FILE = "pdf.worker.min.mjs";
const TARGET = join("public", WORKER_FILE);

function main(): void {
  // Ueber `require.resolve` statt ueber einen relativen Pfad: So findet das
  // Skript das Paket auch dann, wenn npm es woanders hinhebt (Hoisting).
  const packageJson = require.resolve("pdfjs-dist/package.json");
  const root = dirname(packageJson);
  const source = join(root, "build", WORKER_FILE);

  if (!existsSync(source)) {
    console.error(`pdf.js-Worker nicht gefunden: ${source}`);
    process.exitCode = 1;
    return;
  }

  const version = (JSON.parse(readFileSync(packageJson, "utf8")) as { version: string }).version;

  mkdirSync("public", { recursive: true });
  copyFileSync(source, TARGET);

  console.log(`pdf.js-Worker ${version} -> ${TARGET}`);
}

main();
