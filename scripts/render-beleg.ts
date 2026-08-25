/**
 * Belegseiten als PNG — die Visual Verification für ein PDF.
 *
 *   npx tsx scripts/render-beleg.ts
 *
 * `rules/verification.md` verlangt für UI-Arbeit den Blick auf das Ergebnis,
 * nicht nur auf grüne Prüfungen. Für ein PDF ist der Browser der falsche Weg:
 * Was zählt, ist das gesetzte Blatt, und das entsteht hier. Gerendert wird mit
 * demselben Werkzeug wie im Import-Worker (`worker/render.ts`), also mit
 * pdf.js — was hier zu sehen ist, sieht ein Empfänger genauso.
 *
 * Die Fälle decken die Achsen ab, auf denen der Spec-06-Review am 03.08.2026
 * seine Befunde hatte: Länge des Belegs und Zeichenvorrat.
 */

import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { createCanvas } from "@napi-rs/canvas";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

import { invoiceDraftSchema, type InvoiceDraft } from "@/lib/invoice/draft/schema";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { serializeCii } from "@/lib/invoice/generate/cii/serialize";
import { generateInvoicePdf } from "@/lib/invoice/generate/pdf/build";
import type { GenerationInput } from "@/lib/invoice/generate/types";

const OUT = join(process.cwd(), "shots", "beleg");

type Case = {
  slug: string;
  label: string;
  lines: { description: string; quantity: string; unitPrice: string; taxRate: string }[];
  smallBusiness?: boolean;
  notes?: string;
};

function makeDraft(kase: Case): InvoiceDraft {
  const klein = kase.smallBusiness === true;

  return invoiceDraftSchema.parse({
    documentType: 380,
    currency: "EUR",
    issueDate: "2026-08-03",
    serviceDate: "2026-07-31",
    buyerReference: "991-12345-67",
    notes: kase.notes ?? null,
    precedingInvoice: null,
    seller: {
      legalName: "Müller & Söhne Ingenieurbüro KG",
      addressLine1: "Königsallee 47",
      addressLine2: "Aufgang B, 3. OG",
      postalCode: "40212",
      city: "Düsseldorf",
      countryCode: "DE",
      vatId: "DE123456789",
      taxNumber: null,
      contactName: "Dr. Änne Groß",
      contactPhone: "+49 211 5544-0",
      contactEmail: "rechnung@mueller-soehne.de",
    },
    buyer: {
      name: "Nordwind Handelsgesellschaft mbH",
      addressLine1: "Große Elbstraße 128",
      addressLine2: null,
      postalCode: "22767",
      city: "Hamburg",
      countryCode: "DE",
      vatId: "DE987654321",
      email: "kreditoren@nordwind-handel.de",
    },
    lines: kase.lines.map((line) => ({
      ...line,
      taxRate: klein ? "0" : line.taxRate,
      taxCategory: klein ? "E" : "S",
      unitCode: "C62",
    })),
    smallBusiness: klein
      ? {
          active: true,
          note: "Gemäß § 19 Abs. 1 UStG wird keine Umsatzsteuer berechnet (Kleinunternehmerregelung).",
        }
      : { active: false, note: null },
  });
}

function positions(n: number) {
  const leistungen = [
    "Technische Beratung, Konzeptphase",
    "Statische Berechnung Tragwerk",
    "Aufmaß vor Ort inkl. Anfahrt",
    "Prüfung der Ausführungsplanung",
    "Baubegleitung, Abschnitt Rohbau",
  ];

  return Array.from({ length: n }, (_, i) => ({
    description: `${leistungen[i % leistungen.length]} — Vorgang ${2026000 + i}`,
    quantity: String((i % 7) + 1),
    unitPrice: (95 + (i % 11) * 12.5).toFixed(2),
    taxRate: i % 4 === 0 ? "7" : "19",
  }));
}

const CASES: Case[] = [
  {
    slug: "01-kurz",
    label: "Regelfall, 4 Positionen — passt auf ein Blatt",
    lines: positions(4),
    notes: "Vielen Dank für Ihren Auftrag. Die Leistung wurde am 31.07.2026 abgenommen.",
  },
  {
    slug: "02-umbruchkante",
    label: "22 Positionen — genau an der Kante, an der früher der Gesamtbetrag verschwand",
    lines: positions(22),
  },
  {
    slug: "03-mehrseitig",
    label: "60 Positionen — mehrseitig mit wiederholtem Tabellenkopf",
    lines: positions(60),
    notes: "Abrechnung gemäß Rahmenvertrag RV-2026-014, Leistungszeitraum Juli 2026.",
  },
  {
    slug: "04-lange-texte",
    label: "Lange Beschreibungen und ein Wort ohne Leerzeichen",
    lines: [
      {
        description:
          "Umfassende technische Beratung zur Ertüchtigung des Bestandstragwerks einschließlich Voruntersuchung, Bewertung der vorhandenen Bausubstanz und Abstimmung mit der Genehmigungsbehörde",
        quantity: "12",
        unitPrice: "145.00",
        taxRate: "19",
      },
      {
        description: "Vorgangsnummer-DE-2026-NORDWIND-HANDELSGESELLSCHAFT-RAHMENVERTRAG-0000147",
        quantity: "1",
        unitPrice: "890.00",
        taxRate: "19",
      },
      { description: "Anfahrt", quantity: "3", unitPrice: "45.00", taxRate: "7" },
    ],
  },
  {
    slug: "05-kleinunternehmer",
    label: "Kleinunternehmer (§ 19) — steuerfrei-Zeile und Pflichthinweis",
    lines: positions(3),
    smallBusiness: true,
  },
];

async function renderPages(bytes: Uint8Array, slug: string): Promise<number> {
  const document = await pdfjs.getDocument({ data: bytes, useSystemFonts: false }).promise;

  for (let n = 1; n <= document.numPages; n += 1) {
    const page = await document.getPage(n);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = createCanvas(viewport.width, viewport.height);

    await page.render({
      // Der Typ von @napi-rs/canvas deckt sich funktional mit dem
      // Browser-Context, den pdf.js erwartet — dieselbe Brücke wie im Worker
      // (`worker/render.ts`), inklusive `canvas`: pdf.js 6 verlangt es.
      canvasContext: canvas.getContext("2d") as unknown as CanvasRenderingContext2D,
      viewport,
      canvas: canvas as unknown as HTMLCanvasElement,
    }).promise;

    writeFileSync(join(OUT, `${slug}-seite-${n}.png`), canvas.toBuffer("image/png"));
  }

  return document.numPages;
}

async function main(): Promise<void> {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });

  for (const kase of CASES) {
    const draft = makeDraft(kase);
    const input: GenerationInput = {
      draft,
      totals: calculateTotals(draft),
      invoiceNumber: "RE-2026-0042",
      profile: "zugferd_en16931",
    };

    const pdf = await generateInvoicePdf(input, serializeCii(input));
    writeFileSync(join(OUT, `${kase.slug}.pdf`), pdf);
    const pages = await renderPages(pdf.slice(), kase.slug);

    console.log(
      `  ${kase.slug.padEnd(20)} ${String(pages).padStart(2)} Seite(n)  ` +
        `brutto ${input.totals.grandTotal.padStart(10)}  ${kase.label}`,
    );
  }

  console.log(`\nBilder und PDFs unter ${OUT}`);
}

void main();
