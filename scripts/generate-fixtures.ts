/**
 * Erzeugt aus den Fixtures beide Formate nach `out/` (Spec 06, Task 6).
 *
 *   npx tsx scripts/generate-fixtures.ts
 *
 * `out/` ist gitignored — die Artefakte sind Prueffutter, kein Quellcode.
 */

import { mkdirSync, writeFileSync } from "node:fs";

import { FIXTURES, fixtureInput } from "@/lib/invoice/generate/fixtures";
import { serializeCii } from "@/lib/invoice/generate/cii/serialize";
import { generateInvoicePdf } from "@/lib/invoice/generate/pdf/build";
import { formatEuro } from "@/lib/invoice/format";

const OUT = "out";

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });

  for (const fixture of FIXTURES) {
    // --- XRechnung (reines CII-XML) ---------------------------------------
    const xr = fixtureInput(fixture, "xrechnung_cii");
    const xrXml = serializeCii(xr);
    writeFileSync(`${OUT}/${fixture.name}.xrechnung.xml`, xrXml, "utf-8");

    // --- ZUGFeRD (CII-XML + PDF/A-3b) -------------------------------------
    const zf = fixtureInput(fixture, "zugferd_en16931");
    const zfXml = serializeCii(zf);
    writeFileSync(`${OUT}/${fixture.name}.zugferd.xml`, zfXml, "utf-8");

    const pdf = await generateInvoicePdf(zf, zfXml);
    writeFileSync(`${OUT}/${fixture.name}.zugferd.pdf`, pdf);

    console.log(
      `${fixture.name.padEnd(22)} Netto ${formatEuro(zf.totals.lineTotal).padStart(12)} ` +
        `USt ${formatEuro(zf.totals.taxTotal).padStart(10)} ` +
        `Brutto ${formatEuro(zf.totals.grandTotal).padStart(12)} ` +
        `· XML ${xrXml.length} B · PDF ${pdf.length} B`,
    );
  }

  console.log(`\nGeschrieben nach ${OUT}/`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
