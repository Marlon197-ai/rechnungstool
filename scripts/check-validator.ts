/**
 * Prueft die Validator-Abstraktion aus Spec 07 (`src/lib/validation/`).
 *
 *   npx tsx scripts/check-validator.ts
 *
 * Der Punkt ist nicht, KoSIT zu testen — das tut `tools/validate.sh`. Hier geht
 * es darum, dass der **Weg aus der App heraus** denselben Massstab anlegt:
 * gleiche Werkzeuge, gleiches Szenario, und vor allem kein stiller Durchlass,
 * wenn etwas fehlt.
 */

import { readFile } from "node:fs/promises";

import { getValidator } from "@/lib/validation";
import { HttpContainerValidator } from "@/lib/validation/http";
import { LocalProcessValidator } from "@/lib/validation/local";
import { ValidatorUnavailableError } from "@/lib/validation/types";

let green = 0;
let red = 0;

function check(label: string, condition: boolean, shown: unknown): void {
  if (condition) {
    green += 1;
    console.log(`  OK    ${label}: ${JSON.stringify(shown)}`);
  } else {
    red += 1;
    console.log(`  ROT   ${label}: ${JSON.stringify(shown)}`);
  }
}

async function main(): Promise<void> {
  // Der erste Block prueft immer den lokalen Adapter — auch wenn VALIDATOR_URL
  // gesetzt ist, denn dann laeuft der HTTP-Block zusaetzlich und beide
  // Ergebnisse werden gegeneinander gehalten.
  const validator = new LocalProcessValidator();

  console.log("=== Fabrik und Bereitschaft ===");
  check(
    "Fabrik ohne VALIDATOR_URL: lokaler Adapter",
    process.env.VALIDATOR_URL?.trim() ? true : getValidator().kind === "local",
    process.env.VALIDATOR_URL?.trim() ? "(VALIDATOR_URL gesetzt — im HTTP-Block geprüft)" : getValidator().kind,
  );
  const health = await validator.health();
  check("Werkzeuge einsatzbereit", health.ok, health.detail);

  console.log("\n=== Gültige XRechnung (KoSIT) ===");
  const xrechnung = await readFile("out/gemischt-19-7.xrechnung.xml", "utf-8");
  const xrResult = await validator.validateXml(xrechnung, "xrechnung_cii");
  check("valid", xrResult.valid, xrResult.valid);
  check("Szenario XRechnung erkannt", xrResult.scenario === "EN16931 XRechnung (CII)", xrResult.scenario);
  check("keine Fehler gemeldet", xrResult.errors.length === 0, xrResult.errors);
  check("Rohbericht vorhanden", xrResult.report.length > 1000, `${xrResult.report.length} B`);

  console.log("\n=== Gültiges ZUGFeRD-XML (KoSIT, anderes Szenario) ===");
  const zugferdXml = await readFile("out/gemischt-19-7.zugferd.xml", "utf-8");
  const zfResult = await validator.validateXml(zugferdXml, "zugferd_en16931");
  check("valid", zfResult.valid, zfResult.valid);
  check("Szenario EN16931 erkannt", zfResult.scenario === "EN16931 (CII)", zfResult.scenario);

  console.log("\n=== Falsches Profil wird als ungültig gemeldet ===");
  // Ein ZUGFeRD-Dokument als XRechnung anfragen: KoSIT waehlt das
  // EN16931-Szenario, die BR-DE-Regeln kommen also gar nicht zum Zug. Formal
  // "valid", fachlich nicht das Verlangte.
  const mismatched = await validator.validateXml(zugferdXml, "xrechnung_cii");
  check("Profil-Verwechslung faellt auf", mismatched.valid === false, mismatched.valid);
  check("Meldung benennt beide Szenarien", mismatched.errors[0]?.includes("EN16931 XRechnung (CII)") === true, mismatched.errors[0]);

  console.log("\n=== Kaputtes XML (KoSIT meldet Schematron-Fehler) ===");
  // BT-10 Leitweg-ID entfernen: BR-DE-15 verlangt sie fuer XRechnung.
  const broken = xrechnung.replace(/<ram:BuyerReference>[\s\S]*?<\/ram:BuyerReference>/, "");
  check("Manipulation griff", broken !== xrechnung, broken.length !== xrechnung.length);
  const brokenResult = await validator.validateXml(broken, "xrechnung_cii");
  check("valid = false", brokenResult.valid === false, brokenResult.valid);
  check("Fehler benannt", brokenResult.errors.length > 0, brokenResult.errors.slice(0, 2));
  check(
    "BR-DE-15 in der Begründung",
    brokenResult.errors.some((e) => e.includes("BR-DE-15")),
    brokenResult.errors.find((e) => e.includes("BR-DE-15")) ?? brokenResult.errors[0],
  );

  console.log("\n=== Gültiges ZUGFeRD-PDF (veraPDF) ===");
  const pdf = await readFile("out/gemischt-19-7.zugferd.pdf");
  const pdfResult = await validator.validatePdfA(pdf);
  check("valid", pdfResult.valid, pdfResult.valid);
  check("Bericht meldet PASS", pdfResult.report.includes("PASS"), pdfResult.report.slice(0, 120));

  console.log("\n=== Kaputtes PDF (veraPDF meldet nicht-konform) ===");
  // Kein PDF/A: ein gewoehnliches, minimales PDF ohne OutputIntent und XMP.
  const notPdfA = Buffer.from(
    "%PDF-1.7\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
      "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\n" +
      "trailer<</Root 1 0 R>>\n%%EOF\n",
    "latin1",
  );
  const brokenPdf = await validator.validatePdfA(notPdfA);
  check("valid = false", brokenPdf.valid === false, brokenPdf.valid);
  check("Bericht vorhanden", brokenPdf.report.length > 0, brokenPdf.report.slice(0, 120));

  console.log("\n=== Kein stiller Durchlass, wenn das Werkzeug fehlt ===");
  const previous = process.env.VALIDATOR_LOCAL_DIR;
  process.env.VALIDATOR_LOCAL_DIR = "tools/bin-gibt-es-nicht";
  // Der Pfad wird beim Modulladen aufgeloest; deshalb hier direkt eine Instanz
  // mit dem kaputten Pfad ueber einen frischen Import.
  const fresh = await import(`@/lib/validation/local?cachebust=${Date.now()}`).catch(() => null);
  process.env.VALIDATOR_LOCAL_DIR = previous;

  if (fresh) {
    const Broken = (fresh as { LocalProcessValidator: typeof LocalProcessValidator }).LocalProcessValidator;
    const brokenValidator = new Broken();
    const brokenHealth = await brokenValidator.health();
    check("health meldet nicht bereit", brokenHealth.ok === false, brokenHealth.detail.slice(0, 90));

    let threw = false;
    let returnedValid = false;
    try {
      const result = await brokenValidator.validateXml(xrechnung, "xrechnung_cii");
      returnedValid = result.valid;
    } catch (error: unknown) {
      threw = error instanceof ValidatorUnavailableError;
    }
    check("wirft statt durchzulassen", threw, threw);
    check("gibt niemals valid = true zurueck", returnedValid === false, returnedValid);
  } else {
    console.log("  (Neuimport nicht moeglich — uebersprungen)");
  }

  // ---------------------------------------------------------------------------
  // Der HTTP-Adapter wird gegen den echten Dienst aus validator/server.mjs
  // geprueft — nicht gegen einen Mock. Das Image ist mangels Docker-Daemon
  // unverifiziert, der **Vertrag** zwischen Adapter und Dienst damit aber nicht.
  //
  //   PORT=8099 JAVA_BIN=... KOSIT_JAR=... node validator/server.mjs
  //   VALIDATOR_URL=http://127.0.0.1:8099 npx tsx scripts/check-validator.ts
  // ---------------------------------------------------------------------------
  const httpUrl = process.env.VALIDATOR_URL?.trim();

  if (!httpUrl) {
    console.log("\n=== HTTP-Adapter: übersprungen (VALIDATOR_URL nicht gesetzt) ===");
  } else {
    console.log("\n=== HTTP-Adapter gegen den echten Dienst ===");
    const http = new HttpContainerValidator(
      httpUrl.replace(/\/+$/, ""),
      process.env.VALIDATOR_TOKEN?.trim() || undefined,
    );

    check("Fabrik liefert bei gesetzter URL den HTTP-Adapter", getValidator().kind === "http", getValidator().kind);

    const httpHealth = await http.health();
    check("Dienst erreichbar", httpHealth.ok, httpHealth.detail);

    const httpXr = await http.validateXml(xrechnung, "xrechnung_cii");
    check("gültige XRechnung: valid", httpXr.valid, httpXr.valid);
    check("gleiches Szenario wie lokal", httpXr.scenario === xrResult.scenario, httpXr.scenario);
    check("gleicher Bericht wie lokal", httpXr.report.length === xrResult.report.length, {
      http: httpXr.report.length,
      lokal: xrResult.report.length,
    });

    const httpBroken = await http.validateXml(broken, "xrechnung_cii");
    check("kaputtes XML: valid = false", httpBroken.valid === false, httpBroken.valid);
    check(
      "gleiche Fehlermeldung wie lokal",
      httpBroken.errors[0] === brokenResult.errors[0],
      httpBroken.errors[0],
    );

    const httpPdf = await http.validatePdfA(pdf);
    check("gültiges PDF: valid", httpPdf.valid, httpPdf.valid);

    const httpBrokenPdf = await http.validatePdfA(notPdfA);
    check("kaputtes PDF: valid = false", httpBrokenPdf.valid === false, httpBrokenPdf.valid);

    const wrongToken = new HttpContainerValidator(httpUrl.replace(/\/+$/, ""), "falsches-token");
    let unauthorized = false;
    try {
      await wrongToken.validateXml(xrechnung, "xrechnung_cii");
    } catch (error: unknown) {
      unauthorized = error instanceof ValidatorUnavailableError;
    }
    check("falsches Token wird abgewiesen", unauthorized, unauthorized);
  }

  console.log(`\n=== Ergebnis: ${green} grün, ${red} rot ===`);
  if (red > 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
