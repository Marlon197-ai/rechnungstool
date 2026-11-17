/**
 * Generator-Eigenschaften, die kein externes Prueftool zeigt (Spec 06, Validation).
 *
 *   npx tsx scripts/check-generator.ts
 *
 * KoSIT und veraPDF beantworten "ist das Dokument konform". Hier stehen die
 * Fragen, die sie *nicht* beantworten: Stimmen die Betraege mit der Engine
 * ueberein? Unterscheiden sich die Profile nur dort, wo sie sollen? Wirft der
 * Generator bei fehlenden Pflichtfeldern, statt stumm etwas Unvollstaendiges
 * zu liefern? Ist die Ausgabe byte-stabil?
 */

import { XMLParser } from "fast-xml-parser";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

import { FIXTURES, fixtureInput } from "@/lib/invoice/generate/fixtures";
import { serializeCii } from "@/lib/invoice/generate/cii/serialize";
import { generateInvoicePdf } from "@/lib/invoice/generate/pdf/build";
import { extractEmbeddedXml } from "@/lib/invoice/generate/pdf/pdfa";
import {
  PROFILE_CONFIG,
  ZUGFERD_ATTACHMENT_NAME,
} from "@/lib/invoice/generate/profiles";
import { MissingProfileFieldError } from "@/lib/invoice/generate/types";
import { invoiceDraftSchema } from "@/lib/invoice/draft/schema";
import { calculateTotals } from "@/lib/invoice/tax/engine";

let passed = 0;
let failed = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  OK    ${label}: ${JSON.stringify(actual)}`);
  } else {
    failed += 1;
    console.log(
      `  FEHLT ${label}: erwartet ${JSON.stringify(expected)}, war ${JSON.stringify(actual)}`,
    );
  }
}

/** Sichtbarer Text der ersten PDF-Seite, Whitespace normalisiert. */
async function pdfText(pdf: Uint8Array): Promise<string> {
  const doc = await pdfjs.getDocument({ data: pdf, useSystemFonts: true }).promise;
  const content = await (await doc.getPage(1)).getTextContent();

  return content.items
    .map((item) => ("str" in item ? item.str : ""))
    .join(" ")
    .replace(/\s+/g, " ");
}

/** Alle Textwerte zu einem Tag, egal wie tief. */
function values(xml: string, tag: string): string[] {
  const found: string[] = [];
  const re = new RegExp(`<ram:${tag}[^>]*>([^<]*)</ram:${tag}>`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) found.push(m[1]);
  return found;
}

async function main(): Promise<void> {
  // -------------------------------------------------------------------------
  console.log("\n=== Beträge im XML == Steuer-Engine (kein Drift, keine Neuberechnung) ===");
  for (const fixture of FIXTURES) {
    const input = fixtureInput(fixture, "xrechnung_cii");
    const xml = serializeCii(input);
    const t = input.totals;

    // BG-22 steht genau einmal im Dokument.
    check(`${fixture.name} BT-106 Netto`, values(xml, "LineTotalAmount").at(-1), t.lineTotal);
    check(`${fixture.name} BT-109 Basis`, values(xml, "TaxBasisTotalAmount"), [t.taxBasisTotal]);
    check(`${fixture.name} BT-110 Steuer`, values(xml, "TaxTotalAmount"), [t.taxTotal]);
    check(`${fixture.name} BT-112 Brutto`, values(xml, "GrandTotalAmount"), [t.grandTotal]);
    check(`${fixture.name} BT-115 Zahlbetrag`, values(xml, "DuePayableAmount"), [t.duePayable]);

    // BT-131 je Position, in derselben Reihenfolge wie die Positionen.
    const lineNets = values(xml, "LineTotalAmount").slice(0, t.lineNets.length);
    check(`${fixture.name} BT-131 Positionen`, lineNets, t.lineNets);

    // BG-23 je Gruppe
    check(
      `${fixture.name} BT-117 Gruppensteuern`,
      values(xml, "CalculatedAmount"),
      t.groups.map((g) => g.taxAmount),
    );
    check(
      `${fixture.name} BT-116 Gruppenbasen`,
      values(xml, "BasisAmount"),
      t.groups.map((g) => g.taxableAmount),
    );
  }

  // -------------------------------------------------------------------------
  console.log("\n=== Unabhängige Referenz: Summe der BT-117 == BT-110, BT-109+BT-110 == BT-112 ===");
  for (const fixture of FIXTURES) {
    const input = fixtureInput(fixture, "xrechnung_cii");
    const xml = serializeCii(input);

    // Bewusst hier mit `number` gerechnet und nicht mit der Decimal-Engine:
    // Eine Gegenrechnung mit demselben Werkzeug wie der Prüfling würde
    // denselben Fehler zweimal machen. Bei zwei Nachkommastellen und diesen
    // Größenordnungen ist die Cent-Kontrolle über gerundete Ganzzahl-Cents exakt.
    const cents = (v: string) => Math.round(Number(v) * 100);
    const taxSum = values(xml, "CalculatedAmount").reduce((a, v) => a + cents(v), 0);
    const basis = cents(values(xml, "TaxBasisTotalAmount")[0]);
    const tax = cents(values(xml, "TaxTotalAmount")[0]);
    const gross = cents(values(xml, "GrandTotalAmount")[0]);
    const lineNetSum = values(xml, "LineTotalAmount")
      .slice(0, fixture.draft.lines.length)
      .reduce((a, v) => a + cents(v), 0);

    check(`${fixture.name} Σ BT-117 == BT-110`, taxSum, tax);
    check(`${fixture.name} BT-109 + BT-110 == BT-112`, basis + tax, gross);
    check(`${fixture.name} Σ BT-131 == BT-106`, lineNetSum, cents(values(xml, "LineTotalAmount").at(-1)!));
  }

  // -------------------------------------------------------------------------
  console.log("\n=== Profil-Diff: gleicher Draft, Unterschied nur URN + XRechnung-Zusatzfelder ===");
  {
    const fixture = FIXTURES[1]; // gemischt 19/7
    const xr = serializeCii(fixtureInput(fixture, "xrechnung_cii"));
    const zf = serializeCii(fixtureInput(fixture, "zugferd_en16931"));

    // Gezielt den Guideline-Parameter lesen, nicht "das erste ram:ID" — seit
    // BT-23 dazugekommen ist, waere das der Geschaeftsprozess.
    const guidelineOf = (xml: string) =>
      /<ram:GuidelineSpecifiedDocumentContextParameter>\s*<ram:ID>([^<]*)<\/ram:ID>/.exec(
        xml,
      )?.[1];

    check("URN XRechnung", guidelineOf(xr), PROFILE_CONFIG.xrechnung_cii.guidelineId);
    check("URN ZUGFeRD", guidelineOf(zf), PROFILE_CONFIG.zugferd_en16931.guidelineId);

    // Die fachlichen Werte sind in beiden identisch.
    for (const tag of [
      "LineTotalAmount",
      "TaxBasisTotalAmount",
      "TaxTotalAmount",
      "GrandTotalAmount",
      "CalculatedAmount",
      "BasisAmount",
      "RateApplicablePercent",
      "CategoryCode",
      "BilledQuantity",
      "ChargeAmount",
    ]) {
      check(`fachlich gleich: ${tag}`, values(xr, tag), values(zf, tag));
    }

    // BT-10 steht in beiden, wenn der Nutzer sie eingegeben hat — EN 16931
    // *erlaubt* die Leitweg-ID, XRechnung *verlangt* sie. Der Profilunterschied
    // ist die Pflicht, nicht das Vorkommen; dass ZUGFeRD ohne sie auskommt und
    // XRechnung nicht, prueft der Fehlerfall weiter unten.
    check("BT-10 in beiden, wenn vorhanden", [
      values(xr, "BuyerReference"),
      values(zf, "BuyerReference"),
    ], [
      [fixture.draft.buyerReference],
      [fixture.draft.buyerReference],
    ]);

    check("BG-16 nur in XRechnung", [
      xr.includes("SpecifiedTradeSettlementPaymentMeans"),
      zf.includes("SpecifiedTradeSettlementPaymentMeans"),
    ], [true, false]);

    check("BT-23 nur in XRechnung", [
      xr.includes("BusinessProcessSpecifiedDocumentContextParameter"),
      zf.includes("BusinessProcessSpecifiedDocumentContextParameter"),
    ], [true, false]);

    // Der Verkäufer-Kontakt (BG-6) steht in beiden — er kommt aus dem Profil,
    // nicht aus dem Format.
    check("BG-6 in beiden", [
      xr.includes("DefinedTradeContact"),
      zf.includes("DefinedTradeContact"),
    ], [true, true]);
  }

  // -------------------------------------------------------------------------
  console.log("\n=== Fehlerfall: Pflichtfeld fehlt -> klarer Fehler, kein XML ===");
  {
    // XRechnung ohne Leitweg-ID (BR-DE-15)
    const base = FIXTURES[0];
    const withoutRef = invoiceDraftSchema.parse({ ...base.draft, buyerReference: null });
    const input = {
      draft: withoutRef,
      totals: calculateTotals(withoutRef),
      invoiceNumber: "RE-2026-0001",
      profile: "xrechnung_cii" as const,
    };

    let thrown: unknown = null;
    try {
      serializeCii(input);
    } catch (error) {
      thrown = error;
    }

    check("wirft", thrown instanceof MissingProfileFieldError, true);
    check(
      "nennt das fehlende Feld",
      thrown instanceof MissingProfileFieldError
        ? thrown.missing.some((m) => m.includes("BT-10"))
        : false,
      true,
    );

    // Derselbe Draft ist als ZUGFeRD gültig — die Leitweg-ID ist eine
    // XRechnung-Pflicht, keine allgemeine.
    const asZugferd = serializeCii({ ...input, profile: "zugferd_en16931" });
    check("als ZUGFeRD trotzdem erzeugbar", asZugferd.length > 0, true);

    // XRechnung ohne E-Mail des Erwerbers (BT-49, PEPPOL-EN16931-R010):
    // vorher meldete das erst KoSIT, englisch und nach dem Generatorlauf.
    const withoutBuyerMail = invoiceDraftSchema.parse({
      ...base.draft,
      buyer: { ...base.draft.buyer, email: null },
    });
    const mailInput = {
      ...input,
      draft: withoutBuyerMail,
      totals: calculateTotals(withoutBuyerMail),
    };
    let thrownMail: unknown = null;
    try {
      serializeCii(mailInput);
    } catch (error) {
      thrownMail = error;
    }
    check(
      "XRechnung ohne BT-49 nennt das fehlende Feld",
      thrownMail instanceof MissingProfileFieldError
        ? thrownMail.missing.some((m) => m.includes("BT-49"))
        : false,
      true,
    );
    check(
      "ohne BT-49 als ZUGFeRD trotzdem erzeugbar",
      serializeCii({ ...mailInput, profile: "zugferd_en16931" }).length > 0,
      true,
    );

    // Kleinunternehmer ohne § 19-Hinweis (BR-E-10)
    const noNote = invoiceDraftSchema.parse({
      ...FIXTURES[2].draft,
      smallBusiness: { active: true, note: null },
    });
    let thrown2: unknown = null;
    try {
      serializeCii({
        draft: noNote,
        totals: calculateTotals(noNote),
        invoiceNumber: "RE-2026-0002",
        profile: "zugferd_en16931",
      });
    } catch (error) {
      thrown2 = error;
    }
    check(
      "BR-E-10 vorab geprüft (fehlender § 19-Hinweis)",
      thrown2 instanceof MissingProfileFieldError &&
        thrown2.missing.some((m) => m.includes("BT-120")),
      true,
    );
  }

  // -------------------------------------------------------------------------
  console.log("\n=== Byte-Stabilität: gleiche Eingabe -> gleiche Ausgabe ===");
  for (const fixture of FIXTURES) {
    const a = serializeCii(fixtureInput(fixture, "xrechnung_cii"));
    const b = serializeCii(fixtureInput(fixture, "xrechnung_cii"));
    check(`${fixture.name} XML identisch`, a === b, true);

    const input = fixtureInput(fixture, "zugferd_en16931");
    const xml = serializeCii(input);
    const p1 = await generateInvoicePdf(input, xml);
    const p2 = await generateInvoicePdf(input, xml);
    check(
      `${fixture.name} PDF identisch (${p1.length} B)`,
      Buffer.from(p1).equals(Buffer.from(p2)),
      true,
    );
  }

  // -------------------------------------------------------------------------
  console.log("\n=== Eingebettetes XML lässt sich wieder herausholen ===");
  for (const fixture of FIXTURES) {
    const input = fixtureInput(fixture, "zugferd_en16931");
    const xml = serializeCii(input);
    const pdf = await generateInvoicePdf(input, xml);
    const extracted = await extractEmbeddedXml(pdf, ZUGFERD_ATTACHMENT_NAME);

    check(`${fixture.name} XML gefunden`, extracted !== null, true);
    check(`${fixture.name} XML unverändert`, extracted === xml, true);
  }

  // -------------------------------------------------------------------------
  console.log("\n=== XML ist wohlgeformt und trägt die erwartete Struktur ===");
  {
    const parser = new XMLParser({ ignoreAttributes: false });
    const xml = serializeCii(fixtureInput(FIXTURES[1], "xrechnung_cii"));
    const parsed = parser.parse(xml) as Record<string, unknown>;
    check("Wurzelelement", Object.keys(parsed).includes("rsm:CrossIndustryInvoice"), true);
  }

  // -------------------------------------------------------------------------
  // Das PDF ist der Teil, den der Empfaenger liest — und der einzige, den weder
  // KoSIT noch veraPDF inhaltlich beurteilen. Die Steuerzeile stand fuer jeden
  // Kleinunternehmer als "Umsatzsteuer 0 % auf 850,00 €" im Beleg, weil der
  // Vergleich im Builder noch auf der alten Kategorie `Z` stand (guidelines
  // 019a hatte auf `E` umgestellt). Byte-Stabilitaet zeigt so etwas nicht: Die
  // Ausgabe war stabil, nur eben stabil falsch.
  console.log("\n=== PDF-Text: befreite Gruppen tragen kein Prozent-Label ===");
  {
    const fixture = FIXTURES.find((f) => f.name === "kleinunternehmer-e");
    if (!fixture) throw new Error("Fixture kleinunternehmer-e fehlt");

    const input = fixtureInput(fixture, "zugferd_en16931");
    const pdf = await generateInvoicePdf(input, serializeCii(input));
    const text = await pdfText(pdf);

    // Diese Pruefung stand seit dem 26.08.2026 auf rot, ohne dass es jemandem
    // auffiel — das Skript laeuft nirgends automatisch (Review 03.09.2026).
    //
    // Sie forderte die Zeile „Umsatzsteuer (steuerfrei) 0,00 €" auf dem
    // § 19-Beleg. Genau die hat Befund B1 an jenem Tag **abgeschafft**: Sie
    // liest sich wie „mit 0 % besteuert", und das ist § 19 gerade nicht. Der
    // Beleg traegt seitdem gar keine Steuerzeile mehr, sondern den
    // Befreiungsgrund unter den Summen. Geprueft wird ab jetzt der Zustand, den
    // die Entscheidung verlangt — die alte Fassung prueft ein Verhalten, das
    // das Produkt bewusst nicht mehr hat.
    check("§19-Beleg zeigt gar keine Steuerzeile",
      /Umsatzsteuer \(steuerfrei\)|Umsatzsteuer \d/.test(text), false);
    check("§19-Beleg zeigt keinen 0-%-Steuersatz",
      /Umsatzsteuer 0\s*% auf/.test(text), false);
    check("§19-Hinweis steht trotzdem im Beleg",
      text.includes("§ 19"), true);

    const regularInput = fixtureInput(FIXTURES[0], "zugferd_en16931");
    const regular = await pdfText(
      await generateInvoicePdf(regularInput, serializeCii(regularInput)),
    );
    check("Regelbesteuerte Rechnung zeigt weiterhin den Satz",
      /Umsatzsteuer 19\s*% auf/.test(regular), true);
  }

  console.log(`\n=== Ergebnis: ${passed} grün, ${failed} rot ===\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
