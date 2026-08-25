/**
 * Die Befunde aus dem Spec-06-Review vom 03.08.2026, als Regressionsschutz.
 *
 *   npx tsx scripts/check-spec06-fixes.ts
 *
 * Alle fünf betrafen den Teil des Hybridbelegs, den **weder KoSIT noch veraPDF
 * prüfen**: das Blatt, das der Empfänger liest, und die Metadaten. Genau deshalb
 * stehen sie hier und nicht im Vertrauen auf die normativen Prüfwerkzeuge.
 *
 * Der Validatorlauf gegen die echten Tools bleibt `npm run gate` bzw.
 * `scripts/check-generator.ts` — dieses Skript kommt ohne Java aus.
 */

import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "@cantoo/pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

import { invoiceDraftSchema, type InvoiceDraft } from "@/lib/invoice/draft/schema";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { serializeCii } from "@/lib/invoice/generate/cii/serialize";
import { generateInvoicePdf } from "@/lib/invoice/generate/pdf/build";
import {
  UnsupportedCharacterError,
  UnsupportedGlyphError,
  type GenerationInput,
} from "@/lib/invoice/generate/types";
import { findInvalidXmlChar, stripInvalidXmlChars } from "@/lib/invoice/generate/text";

let passed = 0;
let failed = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed += 1;
    console.log(`  OK    ${label}: ${JSON.stringify(actual)}`);
  } else {
    failed += 1;
    console.log(
      `  FEHLT ${label}: erwartet ${JSON.stringify(expected)}, war ${JSON.stringify(actual)}`,
    );
  }
}

type Over = { seller?: string; buyer?: string; lines?: number; description?: string };

function draft({ seller = "Muster GmbH", buyer = "Kunden AG", lines = 1, description = "Beratung" }: Over = {}): InvoiceDraft {
  return invoiceDraftSchema.parse({
    documentType: 380,
    currency: "EUR",
    issueDate: "2026-08-03",
    serviceDate: null,
    buyerReference: "991-12345-67",
    notes: null,
    precedingInvoice: null,
    seller: {
      legalName: seller,
      addressLine1: "Musterweg 1",
      addressLine2: null,
      postalCode: "10115",
      city: "Berlin",
      countryCode: "DE",
      vatId: "DE123456789",
      taxNumber: null,
      contactName: "Alex Muster",
      contactPhone: "+49 30 123456",
      contactEmail: "kontakt@muster.de",
    },
    buyer: {
      name: buyer,
      addressLine1: "Kundenweg 2",
      addressLine2: null,
      postalCode: "20095",
      city: "Hamburg",
      countryCode: "DE",
      vatId: null,
      email: "rechnung@kunden.ag",
    },
    lines: Array.from({ length: lines }, () => ({
      description,
      quantity: "1",
      unitPrice: "100",
      taxRate: "19",
      taxCategory: "S",
      unitCode: "C62",
    })),
    smallBusiness: { active: false, note: null },
  });
}

function input(d: InvoiceDraft, profile: GenerationInput["profile"] = "zugferd_en16931"): GenerationInput {
  return { draft: d, totals: calculateTotals(d), invoiceNumber: "RE-2026-0001", profile };
}

async function render(i: GenerationInput): Promise<{ pages: number; text: string; bytes: Uint8Array }> {
  const bytes = await generateInvoicePdf(i, serializeCii(i));
  // pdf.js übernimmt den Puffer — deshalb auf einer Kopie arbeiten.
  const doc = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: true }).promise;

  let text = "";
  for (let p = 1; p <= doc.numPages; p += 1) {
    const content = await (await doc.getPage(p)).getTextContent();
    text += content.items.map((item) => ("str" in item ? item.str : "")).join(" ") + " ";
  }

  return { pages: doc.numPages, text: text.replace(/\s+/g, " "), bytes };
}

async function xmpOf(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const meta = doc.context.lookup(doc.catalog.get(PDFName.of("Metadata"))!);
  if (!(meta instanceof PDFRawStream)) throw new Error("kein XMP-Stream");
  return new TextDecoder("utf-8", { fatal: false }).decode(decodePDFRawStream(meta).decode());
}

async function main(): Promise<void> {
  // -------------------------------------------------------------------------
  console.log("\n=== 1) Seitenumbruch: der Beleg zeigt alles, egal wie lang ===");
  for (const n of [1, 10, 30, 60, 200]) {
    const i = input(draft({ lines: n }));
    const { pages, text } = await render(i);

    const alleZeilen = Array.from({ length: n }, (_, k) => k + 1).every((pos) =>
      new RegExp(`(^| )${pos}( |$)`).test(text),
    );

    check(
      `${String(n).padStart(3)} Positionen: Gesamtbetrag sichtbar`,
      text.includes("Gesamtbetrag"),
      true,
    );
    check(`${String(n).padStart(3)} Positionen: jede Positionsnummer sichtbar`, alleZeilen, true);
    if (n > 25) {
      check(`${String(n).padStart(3)} Positionen: mehrseitig`, pages > 1, true);
      check(
        `${String(n).padStart(3)} Positionen: Seitenzählung im Beleg`,
        new RegExp(`Seite 1 von ${pages}`).test(text),
        true,
      );
    }
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 2) XMP ist UTF-8 und maskiert wirksam ===");
  {
    const { bytes } = await render(input(draft({ seller: "Müller & Söhne KG — Ärztebedarf" })));
    const xmp = await xmpOf(bytes);
    check("Umlaute korrekt im XMP", xmp.includes("Müller"), true);
    check("Gedankenstrich U+2014 erhalten", xmp.includes("—"), true);
    check("kaufmännisches Und maskiert", xmp.includes("&amp;"), true);
    check("kein Steuerzeichen im XMP", findInvalidXmlChar(xmp), null);
  }
  {
    // Der Umgehungsweg aus dem Review: U+013C wurde durch die Latin-1-Kodierung
    // zu "<" — nach der Maskierung, also an ihr vorbei.
    const payload = "Xļ/dc:creatorľļpdfaid:partľ1ļ/pdfaid:partľ";
    const { bytes } = await render(input(draft({ seller: payload })));
    const xmp = await xmpOf(bytes);
    check("U+013C bleibt U+013C (kein '<')", xmp.includes("ļ"), true);
    check("kein eingeschleustes Element", xmp.includes("<pdfaid:part>1</pdfaid:part>"), false);

    const { XMLValidator } = await import("fast-xml-parser");
    const body = xmp.replace(/^<\?xpacket[^>]*\?>/, "").replace(/<\?xpacket end="w"\?>\s*$/, "");
    check("XMP wohlgeformt", XMLValidator.validate(body) === true, true);
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 3) Unzulässige XML-Zeichen: klarer Fehler statt SXXP0003 ===");
  {
    let thrown: unknown;
    try {
      serializeCii(input(draft({ buyer: "KundenAG" }), "xrechnung_cii"));
    } catch (error) {
      thrown = error;
    }
    check("wirft UnsupportedCharacterError", thrown instanceof UnsupportedCharacterError, true);
    check(
      "Meldung nennt Feld und Zeichen",
      thrown instanceof UnsupportedCharacterError &&
        thrown.problems.some((p) => p.includes("BT-44") && p.includes("U+0007")),
      true,
    );
  }
  {
    // Zeilenumbrüche in der Bemerkung sind zulässig und müssen es bleiben.
    const d = draft();
    const withNote = { ...d, notes: "Zeile 1\nZeile 2\tmit Tab" };
    check("LF und Tab bleiben erlaubt", (() => {
      try {
        serializeCii(input(withNote as InvoiceDraft, "xrechnung_cii"));
        return true;
      } catch {
        return false;
      }
    })(), true);
  }
  check("stripInvalidXmlChars entfernt nur Unzulässiges", stripInvalidXmlChars("ab\nc"), "ab\nc");

  // -------------------------------------------------------------------------
  console.log("\n=== 4) Lange Wörter brechen um, statt über die Spalten zu laufen ===");
  {
    const i = input(draft({ description: "A".repeat(400) }));
    const { text } = await render(i);
    // Der Umbruch erzeugt mehrere Teilstücke; ein zusammenhängender 400er-Block
    // wäre der alte Überlauf.
    check("kein 400-Zeichen-Block in einer Zeile", text.includes("A".repeat(400)), false);
    check("Beschreibung trotzdem vollständig", (text.match(/A/g) ?? []).length >= 400, true);
    check("Betragsspalte bleibt lesbar", text.includes("Gesamtbetrag"), true);
  }
  {
    // Aus der Visual Verification am 03.08.2026: Der erste Umbruch trennte stur
    // nach Breite und riss "…NORDWIND-H | ANDELSGESELLSCHAFT…" auseinander,
    // obwohl direkt davor ein Bindestrich stand. Jetzt bricht er dort.
    const nummer = "Vorgangsnummer-DE-2026-NORDWIND-HANDELSGESELLSCHAFT-RAHMENVERTRAG-0000147";
    const { text } = await render(input(draft({ description: nummer })));

    check("Segmente bleiben ganz (kein Schnitt im Wortteil)", text.includes("HANDELSGESELLSCHAFT-"), true);
    check("Nummer vollständig im Beleg", text.replace(/\s+/g, "").includes(nummer.replace(/-\s/g, "-")), true);
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 5) Nicht darstellbare Zeichen: Absage statt leerem Feld ===");
  for (const [label, name, expectThrow] of [
    ["chinesisch", "北京科技有限公司", true],
    ["Emoji", "Fest 🎉 GmbH", true],
    ["kyrillisch", "ООО Ромашка", false],
    ["deutsch", "Müller & Söhne", false],
  ] as const) {
    let thrown: unknown;
    try {
      const i = input(draft({ buyer: name }));
      await generateInvoicePdf(i, serializeCii(i));
    } catch (error) {
      thrown = error;
    }
    check(`${label}: wirft UnsupportedGlyphError`, thrown instanceof UnsupportedGlyphError, expectThrow);
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 6) Byte-Stabilität bleibt erhalten ===");
  {
    const i = input(draft({ lines: 60 }));
    const xml = serializeCii(i);
    const a = await generateInvoicePdf(i, xml);
    const b = await generateInvoicePdf(i, xml);
    check("mehrseitiges PDF byte-identisch", Buffer.from(a).equals(Buffer.from(b)), true);
  }

  console.log(`\n=== Ergebnis: ${passed} grün, ${failed} rot ===\n`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
