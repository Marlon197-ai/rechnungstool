/**
 * Holt das eingebettete CII-XML aus jedem erzeugten ZUGFeRD-PDF wieder heraus
 * und legt es als `*.extracted.xml` neben dem PDF ab.
 *
 *   npx tsx scripts/extract-embedded.ts
 *
 * Der Sinn: Spec 06 verlangt, dass **das extrahierte** XML gegen KoSIT
 * validiert — nicht nur das, was der Generator vorher in der Hand hatte. Erst
 * damit ist belegt, dass die Einbettung selbst nichts kaputt macht (Encoding,
 * Kompression, abgeschnittene Streams).
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { extractEmbeddedXml } from "@/lib/invoice/generate/pdf/pdfa";
import { ZUGFERD_ATTACHMENT_NAME } from "@/lib/invoice/generate/profiles";

const OUT = "out";

async function main(): Promise<void> {
  const pdfs = readdirSync(OUT).filter((f) => f.endsWith(".pdf"));
  let failures = 0;

  for (const file of pdfs) {
    const bytes = readFileSync(join(OUT, file));
    const xml = await extractEmbeddedXml(bytes, ZUGFERD_ATTACHMENT_NAME);

    if (!xml) {
      console.error(`FEHLER  ${file}: kein ${ZUGFERD_ATTACHMENT_NAME} eingebettet`);
      failures += 1;
      continue;
    }

    const target = join(OUT, file.replace(/\.pdf$/, ".extracted.xml"));
    writeFileSync(target, xml, "utf-8");
    console.log(`  ${file} -> ${target} (${xml.length} B)`);
  }

  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
