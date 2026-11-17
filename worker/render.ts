import { createCanvas } from "@napi-rs/canvas";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

import {
  documentTextFromPages,
  isUsableDocumentText,
  type PdfTextPiece,
} from "@/lib/import/pdf-text";

/**
 * PDF -> Bildseiten.
 *
 * Das Vision-Modell liest Bilder, nicht PDFs — dazwischen fehlt genau dieser
 * Schritt. Er lebt **nur im Worker** (guidelines 008): Der Renderer bringt
 * eine native Bibliothek mit, und die hat in einer Vercel-Function nichts
 * verloren.
 *
 * `pdfjs-dist` im **legacy build**, weil der moderne Build Browser-APIs
 * voraussetzt, die in Node nicht existieren. `@napi-rs/canvas` statt `canvas`,
 * weil es vorgebaute Binaries liefert und damit ohne node-gyp auskommt — auf
 * dieser Windows-Maschine der Unterschied zwischen „laeuft" und „laeuft nicht".
 */

/**
 * Auflösung der Seitenbilder.
 *
 * `scale: 2` ergibt bei A4 rund 1191x1684 px. Empirisch auf dieser Hardware:
 * Kopfdaten werden bei dieser Groesse zuverlaessig gelesen, und ein Pass kostet
 * ~45 s. Hoeher aufloesen kostet vor allem Prompt-Tokens (das Bild wird in
 * Kacheln zerlegt) und damit Zeit, ohne dass die Positionstabelle dadurch
 * sicherer erkannt wuerde — die Schwaeche des kleinen Modells liegt nicht in
 * der Auflösung.
 */
const RENDER_SCALE = 2;

/**
 * Obergrenze der gerenderten Seiten.
 *
 * Ein Dokument ist eine Rechnung (Spec 10, Out of Scope). Ein 200-seitiger
 * Sammelscan wuerde den Worker fuer Stunden binden und am Ende ein Ergebnis
 * liefern, das fachlich ohnehin nicht vorgesehen ist.
 */
export const MAX_PAGES = 5;

/**
 * Obergrenzen je Seitenbild (Review 02.10.2026, Befund B2).
 *
 * Die Seitengroesse steht im PDF und ist damit Eingabe des Absenders. Ohne
 * Grenze trieb eine 1-KB-Datei mit fuenf 8000-pt-Seiten den Worker ueber 5 GB
 * Speicher — fuer alle Mandanten, weil er einen Job zur Zeit verarbeitet.
 * 8 MP sind rund das Vierfache einer A4-Seite bei `RENDER_SCALE` (~2 MP) und
 * belegen als RGBA-Canvas ~32 MB. Die Seitenlaenge zaehlt eigens: Ein schmaler,
 * extrem langer Streifen bliebe unter der Pixelgrenze und sprengte trotzdem
 * die Canvas (Skia: „Create skia surface failed").
 */
export const MAX_RENDER_PIXELS = 8_000_000;
export const MAX_RENDER_SIDE = 8192;

/**
 * Skalierung fuer eine Seite der Groesse `width` x `height` (in pt):
 * `RENDER_SCALE`, solange beide Grenzen halten, sonst so weit verkleinert,
 * dass sie halten. Ein riesiges Blatt wird damit unscharf statt gefaehrlich.
 */
export function renderScaleFor(width: number, height: number): number {
  const byPixels = Math.sqrt(MAX_RENDER_PIXELS / (width * height));
  const bySide = MAX_RENDER_SIDE / Math.max(width, height);
  return Math.min(RENDER_SCALE, byPixels, bySide);
}

export class RenderError extends Error {}

/**
 * Rendert die ersten Seiten eines PDF als base64-PNG.
 *
 * Ein PDF ist hier untrusted input (`rules/security.md`) — es soll gelesen und
 * nicht ausgefuehrt werden. Die frueher noetige Option `isEvalSupported: false`
 * gibt es in pdf.js 6 nicht mehr: Der eval-gestuetzte Pfad wurde entfernt, die
 * Absicherung ist jetzt der Default. `useSystemFonts: false` bleibt — es haelt
 * das Ergebnis unabhaengig davon, welche Schriften auf dem Rechner liegen.
 */
export async function renderPdfPages(bytes: Uint8Array): Promise<string[]> {
  let document: Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;

  try {
    document = await pdfjs.getDocument({
      data: bytes,
      useSystemFonts: false,
    }).promise;
  } catch (cause) {
    throw new RenderError("Das PDF liess sich nicht oeffnen.", { cause });
  }

  const pageCount = Math.min(document.numPages, MAX_PAGES);
  const images: string[] = [];

  // Jeder Fehler ab hier ist einer des Dokuments, nicht des Workers: Er endet
  // als `RenderError` und damit als `failed`. Vorher lief z. B. der Skia-Fehler
  // als unerwarteter Fehler nach oben, der Job blieb auf `extracting` und kam
  // nach jedem Lease-Ablauf wieder (Befund B2b).
  try {
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      images.push(await renderPage(await document.getPage(pageNumber)));
    }
  } catch (cause) {
    throw new RenderError("Eine Seite des PDF liess sich nicht rendern.", { cause });
  }

  if (images.length === 0) {
    throw new RenderError("Das PDF enthaelt keine Seite.");
  }

  return images;
}

type PdfPage = Awaited<
  ReturnType<Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>["getPage"]>
>;

async function renderPage(page: PdfPage): Promise<string> {
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: renderScaleFor(base.width, base.height) });

  // Ganze Pixel, mindestens eins: Die Canvas rundet sonst selbst, und ein
  // auf null geschrumpftes Blatt waere eine Canvas ohne Flaeche.
  const width = Math.max(1, Math.floor(viewport.width));
  const height = Math.max(1, Math.floor(viewport.height));
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");

  // Weisser Grund: Ein PDF ohne eigenen Hintergrund landet sonst auf
  // transparentem Schwarz, und das Modell liest schwarze Schrift darauf nicht.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);

  // pdf.js typisiert gegen die DOM-Canvas, `@napi-rs/canvas` bringt die
  // Node-Variante mit. Zur Laufzeit deckungsgleich fuer das, was der
  // Renderer benutzt (2D-Kontext plus Groesse) — die fehlenden Member sind
  // Browser-Anhaengsel wie `addEventListener`. Der Cast ist deshalb hier an
  // der Grenze richtig aufgehoben und nicht als `any` im Modul verstreut.
  await page.render({
    canvasContext: context as unknown as CanvasRenderingContext2D,
    viewport,
    canvas: canvas as unknown as HTMLCanvasElement,
  }).promise;

  return canvas.toBuffer("image/png").toString("base64");
}

/**
 * Die Textebene des PDF, wenn sie als Ersatz fuers Bild taugt — sonst `null`
 * (guidelines 034).
 *
 * Jeder Fehler hier endet in `null`, nie in einem Fehlschlag: Die Textebene
 * ist ein Zusatzweg. Kann sie nicht gelesen werden, rendert der Worker die
 * Seiten wie seit Spec 10, und es geht nichts verloren.
 */
export async function readPdfText(bytes: Uint8Array): Promise<string | null> {
  // pdf.js uebernimmt den Puffer (transfer) — eine Kopie, damit das
  // anschliessende Rendern noch dieselben Bytes hat. Aufgeraeumt wird ueber
  // den Lade-Task: In pdf.js 6 traegt nur er `destroy()`.
  const loadingTask = pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false });
  try {
    const document = await loadingTask.promise;
    const pageCount = Math.min(document.numPages, MAX_PAGES);
    const pages: PdfTextPiece[][] = [];

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const pieces: PdfTextPiece[] = [];
      for (const item of content.items) {
        if (!("str" in item)) continue;
        pieces.push({
          str: item.str,
          x: Number(item.transform[4]) || 0,
          y: Number(item.transform[5]) || 0,
          width: item.width,
          height: item.height,
        });
      }
      pages.push(pieces);
    }

    const text = documentTextFromPages(pages);
    return isUsableDocumentText(text) ? text : null;
  } catch {
    return null;
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}
