/**
 * Der Ausgabepfad „sonstige Rechnung" (Spec 13, guidelines 019).
 *
 *   npx tsx scripts/check-pdf-only.ts
 *
 * Prueft die drei Zusicherungen, die diesen Pfad tragen — und ohne die er der
 * Bypass waere, den guidelines 009 ausschliesst:
 *
 *  1. **veraPDF haelt das anhanglose PDF fuer PDF/A-3b-konform.** Das ist die
 *     eigentliche Faktenfrage aus Task 1: Ein PDF/A-3 *darf* Dateien einbetten,
 *     es *muss* aber keine — die Regel lautet, dass vorhandene Anhaenge ueber
 *     `/AF` assoziiert sein muessen. Hier wird sie nicht zitiert, sondern
 *     gemessen.
 *  2. **Es steckt wirklich nichts drin.** Kein `/EmbeddedFiles`, kein
 *     `factur-x.xml`, kein `AFRelationship`, kein Factur-X-Namensraum im XMP.
 *     Mit Gegenprobe an der ZUGFeRD-Variante derselben Fixture: Dort muss jedes
 *     dieser Merkmale vorhanden sein, sonst prueft der Test nichts.
 *  3. **Der Pflichtangaben-Check greift.** Er ersetzt KoSIT fuer diesen Pfad —
 *     eine vollstaendige Rechnung passiert ihn, eine ohne Steuernummer und ohne
 *     USt-IdNr. nicht.
 *
 * Arbeitet auf denselben Fixtures wie `npm run gate` — kein zweiter Satz
 * Wahrheiten.
 */

import { FIXTURES } from "@/lib/invoice/generate/fixtures";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { generateInvoicePdf } from "@/lib/invoice/generate/pdf/build";
import { serializeCii } from "@/lib/invoice/generate/cii/serialize";
import { checkMandatoryFields } from "@/lib/invoice/mandatory-fields";
import { assertValidatorReady, getValidator } from "@/lib/validation";
import type { InvoiceDraft } from "@/lib/invoice/draft/schema";

const NUMBER = "RE-2026-0001";

/** Merkmale, an denen ein eingebettetes CII im PDF erkennbar ist. */
const ATTACHMENT_MARKERS = [
  "/EmbeddedFiles",
  "factur-x.xml",
  "AFRelationship",
  "urn:factur-x:pdfa:CrossIndustryDocument",
] as const;

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`    ${ok ? "OK  " : "FEHL"} ${label.padEnd(48)} ${detail}`);
}

/**
 * PDF-Bytes als Text, um nach Strukturmerkmalen zu suchen.
 *
 * Latin-1 statt UTF-8: Der Bytestrom enthaelt Font- und Bilddaten, die keine
 * gueltige UTF-8-Sequenz sind — ein `TextDecoder("utf-8")` ersetzt sie durch
 * U+FFFD und koennte dabei ein gesuchtes Muster zerstoeren. Die Marker sind
 * ASCII, also ist die byteweise Abbildung hier die verlaessliche.
 *
 * Der Generator schreibt mit `useObjectStreams: false`; die Objektstruktur
 * steht damit im Klartext in der Datei.
 */
function asText(pdf: Uint8Array): string {
  return new TextDecoder("latin1").decode(pdf);
}

async function main(): Promise<void> {
  const validator = getValidator();
  await assertValidatorReady(validator);
  console.log(`Validator: ${validator.kind}\n`);

  for (const fixture of FIXTURES) {
    console.log(`── ${fixture.name} ${"─".repeat(Math.max(0, 40 - fixture.name.length))}`);

    const draft: InvoiceDraft = { ...fixture.draft, outputMode: "pdf_only" };
    const totals = calculateTotals(draft);
    const input = { draft, totals, invoiceNumber: NUMBER, profile: "zugferd_en16931" as const };

    // --- 1) veraPDF ---------------------------------------------------------
    const pdfOnly = await generateInvoicePdf(input, null);
    const verdict = await validator.validatePdfA(pdfOnly);

    console.log(`  PDF/A-3b ohne Anhang (${(pdfOnly.byteLength / 1024).toFixed(1)} KB):`);
    check("veraPDF haelt das Dokument fuer gueltig", verdict.valid, verdict.engine);
    if (!verdict.valid) {
      for (const message of verdict.errors.slice(0, 8)) console.log(`           ${message}`);
    }

    // --- 2) Es steckt nichts drin — und die Gegenprobe zeigt, dass der Test greift
    const text = asText(pdfOnly);
    console.log("  Struktur:");
    for (const marker of ATTACHMENT_MARKERS) {
      check(`ohne ${marker}`, !text.includes(marker));
    }

    const zugferdXml = serializeCii(input);
    const zugferd = asText(await generateInvoicePdf(input, zugferdXml));
    console.log("  Gegenprobe an der ZUGFeRD-Variante derselben Fixture:");
    for (const marker of ATTACHMENT_MARKERS) {
      check(`traegt ${marker}`, zugferd.includes(marker));
    }

    // --- 3) Pflichtangaben-Check --------------------------------------------
    console.log("  Pflichtangaben (§ 14 UStG):");
    const complete = checkMandatoryFields(draft, totals, NUMBER);
    check(
      "vollstaendige Rechnung passiert",
      complete.length === 0,
      complete.map((p) => p.field).join(", "),
    );

    const withoutTaxId = checkMandatoryFields(
      { ...draft, seller: { ...draft.seller, taxNumber: null, vatId: null } },
      totals,
      NUMBER,
    );
    check(
      "ohne Steuernummer und USt-IdNr. abgewiesen",
      withoutTaxId.some((p) => p.rule === "§ 14 Abs. 4 Nr. 2 UStG"),
      withoutTaxId.map((p) => p.field).join(", "),
    );

    // Eines von beiden genuegt — das Gesetz verlangt kein Paar.
    const vatOnly = checkMandatoryFields(
      { ...draft, seller: { ...draft.seller, taxNumber: null } },
      totals,
      NUMBER,
    );
    check("USt-IdNr. allein genuegt", vatOnly.length === 0, vatOnly.map((p) => p.field).join(", "));

    const withoutNumber = checkMandatoryFields(draft, totals, null);
    check(
      "ohne Rechnungsnummer abgewiesen",
      withoutNumber.some((p) => p.rule === "§ 14 Abs. 4 Nr. 4 UStG"),
    );

    console.log("");
  }

  if (failures > 0) {
    console.error(`PDF-ONLY-CHECK ROT: ${failures} Abweichung(en).`);
    process.exit(1);
  }
  console.log("PDF-ONLY-CHECK GRÜN — anhangloses PDF/A-3b gueltig, ohne jede Anhang-Spur.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
