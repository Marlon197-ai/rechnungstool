/**
 * Das Pflicht-Gate als Skript (guidelines 009, Spec 07).
 *
 *   npm run gate                 alle Fixtures erzeugen und normativ pruefen
 *   npm run gate -- --inject-broken   zusaetzlich ein absichtlich kaputtes
 *                                     Dokument einschleusen (Nachweis, dass
 *                                     das Gate wirklich bricht)
 *
 * Exit-Code 0 nur, wenn **jedes** Dokument gueltig ist. Genau dieses Verhalten
 * macht es in der Pipeline zum Gate: `.github/workflows/ci.yml` ruft dasselbe
 * Skript auf, und ein Schematron- oder veraPDF-Fehler bricht den Build.
 *
 * Geprueft wird ueber dieselbe Abstraktion wie im Finalisierungs-Flow
 * (`src/lib/validation`) — ist `VALIDATOR_URL` gesetzt, laeuft das Gate gegen
 * den Container, sonst gegen die Werkzeuge aus `tools/bin`. Damit prueft die
 * Pipeline nachweislich mit demselben Massstab wie die laufende App.
 */

import { FIXTURES, fixtureInput } from "@/lib/invoice/generate/fixtures";
import { serializeCii } from "@/lib/invoice/generate/cii/serialize";
import { generateInvoicePdf } from "@/lib/invoice/generate/pdf/build";
import { assertValidatorReady, getValidator } from "@/lib/validation";
import { ValidatorUnavailableError } from "@/lib/validation/types";
import type { InvoiceProfile } from "@/lib/invoice/generate/profiles";

type Subject =
  | { kind: "xml"; name: string; profile: InvoiceProfile; xml: string }
  | { kind: "pdf"; name: string; pdf: Uint8Array };

async function collectSubjects(injectBroken: boolean): Promise<Subject[]> {
  const subjects: Subject[] = [];

  for (const fixture of FIXTURES) {
    const xr = fixtureInput(fixture, "xrechnung_cii");
    const zf = fixtureInput(fixture, "zugferd_en16931");

    const xrXml = serializeCii(xr);
    const zfXml = serializeCii(zf);
    const pdf = await generateInvoicePdf(zf, zfXml);

    subjects.push({ kind: "xml", name: `${fixture.name}.xrechnung`, profile: "xrechnung_cii", xml: xrXml });
    subjects.push({ kind: "xml", name: `${fixture.name}.zugferd`, profile: "zugferd_en16931", xml: zfXml });
    subjects.push({ kind: "pdf", name: `${fixture.name}.zugferd.pdf`, pdf });

    if (injectBroken) {
      // BT-10 Leitweg-ID entfernen — BR-DE-15 verlangt sie fuer XRechnung.
      // Ein gezielter, benannter Regelverstoss statt einer kaputten Datei:
      // So bleibt der Nachweis reproduzierbar und erklaert sich selbst.
      subjects.push({
        kind: "xml",
        name: `${fixture.name}.xrechnung.KAPUTT`,
        profile: "xrechnung_cii",
        xml: xrXml.replace(/<ram:BuyerReference>[\s\S]*?<\/ram:BuyerReference>/, ""),
      });
    }
  }

  return subjects;
}

async function main(): Promise<void> {
  const injectBroken = process.argv.includes("--inject-broken");

  const validator = getValidator();

  try {
    await assertValidatorReady(validator);
  } catch (error: unknown) {
    console.error(
      `GATE NICHT LAUFFÄHIG: ${error instanceof ValidatorUnavailableError ? error.message : String(error)}`,
    );
    console.error("Ohne Prüfwerkzeug gibt es kein Ergebnis — und damit keinen grünen Build.");
    process.exit(2);
  }

  console.log(`Gate läuft über den ${validator.kind === "http" ? "Container" : "lokalen"} Validator.`);
  if (injectBroken) console.log("Modus: --inject-broken (es MUSS fehlschlagen).\n");
  else console.log("");

  const subjects = await collectSubjects(injectBroken);
  let failed = 0;

  for (const subject of subjects) {
    const result =
      subject.kind === "xml"
        ? await validator.validateXml(subject.xml, subject.profile)
        : await validator.validatePdfA(subject.pdf);

    const mark = result.valid ? "OK   " : "FEHLER";
    console.log(`  ${mark} ${subject.name.padEnd(38)} ${result.engine}`);

    if (!result.valid) {
      failed += 1;
      for (const message of result.errors.slice(0, 5)) {
        console.log(`         ${message}`);
      }
    }
  }

  console.log(`\n${subjects.length - failed} von ${subjects.length} gültig.`);

  if (failed > 0) {
    console.error(`GATE ROT: ${failed} Dokument(e) haben die normative Prüfung nicht bestanden.`);
    process.exit(1);
  }

  console.log("GATE GRÜN.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
