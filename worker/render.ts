import { createRequire } from "node:module";
import path from "node:path";

import { createCanvas } from "@napi-rs/canvas";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

import {
  documentTextFromPages,
  backgroundLuma,
  hasVisibleInk,
  isUsableDocumentText,
  takeInvisibleText,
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
 * Die 14 PDF-Standardschriften (Helvetica, Times, Courier …) als Dateien aus
 * `pdfjs-dist/standard_fonts/`.
 *
 * Ein PDF darf diese Schriften verwenden, ohne sie einzubetten. Ohne diesen
 * Pfad kann pdf.js sie in Node nicht laden („Ensure that the
 * `standardFontDataUrl` API parameter is provided") und zeichnet mit einer
 * Ersatzschrift — je nach Rechner verschieden. Auf dem CI-Runner fehlte so
 * weisse Schrift auf dunklem Kasten ganz, schwarze erschien grau
 * (Review PR38 M1, 25.11.2026): Die Sichtbarkeitspruefung haette auf jeder
 * Installation anders entschieden. Mit den mitgelieferten Schriften rendert
 * jede Maschine gleich.
 *
 * Node liest den Pfad per `fs.readFile`; pdf.js verlangt einen Schraegstrich
 * am Ende, auch unter Windows.
 */
const STANDARD_FONT_DATA_URL = (() => {
  const packageJson = createRequire(import.meta.url).resolve("pdfjs-dist/package.json");
  return path.join(path.dirname(packageJson), "standard_fonts").replaceAll("\\", "/") + "/";
})();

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
      standardFontDataUrl: STANDARD_FONT_DATA_URL,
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
 * Skala des Pruefbilds fuer die Sichtbarkeit (Review PR38 M1). Kleiner als
 * `RENDER_SCALE`: Es geht nur darum, ob an der Stelle eines Textstuecks
 * ueberhaupt Schrift erscheint, nicht um Lesbarkeit.
 */
const VISIBILITY_SCALE = 1.5;

export type PdfTextLayer = {
  text: string;
  /** Textstuecke, die im Seitenbild keine sichtbare Schrift hinterlassen (Review PR38 M1). */
  hiddenPieces: number;
};

/**
 * Die Textebene des PDF, wenn sie als Ersatz fuers Bild taugt — sonst `null`
 * (guidelines 034).
 *
 * **Nur, was ein Mensch sieht** (Review PR38 M1, 24.11.2026). Die Textebene
 * enthaelt auch Text, der nie gezeichnet wird (Render-Modus 3, weiss auf
 * weiss, ausserhalb der Seite). Auf dem Bildweg sah das Modell ihn nicht, auf
 * dem Textweg schon — eine versteckte zweite IBAN erreichte das Modell, waehrend
 * das Review links nur die sichtbare zeigte. Jede Seite wird deshalb einmal
 * gerendert, und jedes Textstueck muss an seiner Stelle sichtbare Schrift
 * hinterlassen. Was das nicht tut, geht nicht ans Modell; gezaehlt wird es,
 * damit der Worker die Angriffsziele markiert.
 *
 * Gedrehte Stuecke werden nicht geprueft (ihr Rahmen ist hier nicht
 * achsenparallel) und bleiben stehen — eine bekannte Grenze dieser Huerde.
 *
 * Jeder Fehler hier endet in `null`, nie in einem Fehlschlag: Die Textebene
 * ist ein Zusatzweg. Kann sie nicht gelesen werden, rendert der Worker die
 * Seiten wie seit Spec 10, und es geht nichts verloren.
 */
export async function readPdfText(bytes: Uint8Array): Promise<PdfTextLayer | null> {
  // pdf.js uebernimmt den Puffer (transfer) — eine Kopie, damit das
  // anschliessende Rendern noch dieselben Bytes hat. Aufgeraeumt wird ueber
  // den Lade-Task: In pdf.js 6 traegt nur er `destroy()`.
  const loadingTask = pdfjs.getDocument({
    data: bytes.slice(),
    useSystemFonts: false,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
  });
  try {
    const document = await loadingTask.promise;
    const pageCount = Math.min(document.numPages, MAX_PAGES);
    const pages: PdfTextPiece[][] = [];
    let hiddenPieces = 0;

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const { visible, background } = await visibilityCheck(page);
      const { invisible, whiteFill } = await shownTextByVisibility(page);
      const pieces: PdfTextPiece[] = [];
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const piece: PdfTextPiece = {
          str: item.str,
          x: Number(item.transform[4]) || 0,
          y: Number(item.transform[5]) || 0,
          width: item.width,
          height: item.height,
        };
        const rotated = Number(item.transform[1]) !== 0 || Number(item.transform[2]) !== 0;
        // Drei Wege zu „unsichtbar": die Ausgabe selbst ist unsichtbar
        // (Render-Modus 3/7), sie ist weiss auf hellem Untergrund (auch ueber
        // sichtbarer Schrift), oder an der Stelle erscheint keine Schrift
        // (ausserhalb der Seite, winzig, weiss auf weiss ohne Nachbarn).
        const whiteOnPaper =
          !rotated && takeInvisibleText(whiteFill, piece.str) && (background(piece) ?? 255) >= LIGHT_BACKGROUND;
        if (
          takeInvisibleText(invisible, piece.str) ||
          whiteOnPaper ||
          (piece.str.trim() !== "" && !rotated && !visible(piece))
        ) {
          hiddenPieces += 1;
          continue;
        }
        pieces.push(piece);
      }
      pages.push(pieces);
    }

    const text = documentTextFromPages(pages);
    return isUsableDocumentText(text) ? { text, hiddenPieces } : null;
  } catch {
    return null;
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}

/** Render-Modi ohne Fuellung und ohne Kontur: 3 (unsichtbar), 7 (nur Clip). */
const INVISIBLE_RENDER_MODES: ReadonlySet<number> = new Set([3, 7]);

/** Ab dieser Fuellhelligkeit (0–255) gilt Text als weiss. */
const WHITE_FILL = 235;

/** Ab dieser Untergrundhelligkeit ist weisser Text unsichtbar (Papier, heller Grund). */
const LIGHT_BACKGROUND = 200;

function lumaOfHex(color: unknown): number | null {
  if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return null;
  const [r, g, b] = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Die Texte, die die Seite **unsichtbar** ausgibt — aus der Operatorliste,
 * mit Inhalt (Review PR38 M1). Der Render-Modus gehoert zum Grafikzustand und
 * wird deshalb mit `save`/`restore` mitgefuehrt.
 */
async function shownTextByVisibility(page: PdfPage): Promise<{ invisible: string[]; whiteFill: string[] }> {
  const list = await page.getOperatorList();
  const { OPS } = pdfjs;
  const shows = new Set<number>([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
  const stack: Array<{ mode: number; fill: number }> = [];
  let mode = 0;
  // Startwert der Fuellfarbe ist Schwarz (PDF 32000, 8.4.1).
  let fill = 0;
  const invisible: string[] = [];
  const whiteFill: string[] = [];

  list.fnArray.forEach((fn, index) => {
    const args = list.argsArray[index] as unknown[] | null;
    if (fn === OPS.save) stack.push({ mode, fill });
    else if (fn === OPS.restore) ({ mode, fill } = stack.pop() ?? { mode: 0, fill: 0 });
    else if (fn === OPS.setTextRenderingMode) mode = Number(args?.[0]) || 0;
    else if (fn === OPS.setFillRGBColor) fill = lumaOfHex(args?.[0]) ?? fill;
    else if (shows.has(fn)) {
      const glyphs = args?.find(Array.isArray) as Array<{ unicode?: string } | number | null> | undefined;
      const text = (glyphs ?? []).map((glyph) => (glyph && typeof glyph === "object" ? (glyph.unicode ?? "") : "")).join("");
      if (text.trim() === "") return;
      if (INVISIBLE_RENDER_MODES.has(mode)) invisible.push(text);
      // Nur Modi mit Fuellung (0, 2, 4, 6) zeigen die Fuellfarbe.
      else if (mode % 2 === 0 && fill >= WHITE_FILL) whiteFill.push(text);
    }
  });
  return { invisible, whiteFill };
}

/**
 * Rendert die Seite einmal und liefert die Frage „hinterlaesst dieses
 * Textstueck sichtbare Schrift?" (Review PR38 M1).
 */
async function visibilityCheck(page: PdfPage): Promise<{
  visible: (piece: PdfTextPiece) => boolean;
  background: (piece: PdfTextPiece) => number | null;
}> {
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({
    scale: Math.min(VISIBILITY_SCALE, renderScaleFor(base.width, base.height)),
  });
  const width = Math.max(1, Math.floor(viewport.width));
  const height = Math.max(1, Math.floor(viewport.height));
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  await page.render({
    canvasContext: context as unknown as CanvasRenderingContext2D,
    viewport,
    canvas: canvas as unknown as HTMLCanvasElement,
  }).promise;

  const regionOf = (piece: PdfTextPiece) => {
    // Rahmen von knapp unter der Grundlinie (Unterlaengen) bis zur Oberkante.
    // pdf.js 6 kennt nur noch `convertToViewportPoint` — je Ecke einmal.
    const [x1, y1] = viewport.convertToViewportPoint(piece.x, piece.y - piece.height * 0.25);
    const [x2, y2] = viewport.convertToViewportPoint(piece.x + piece.width, piece.y + piece.height);
    const left = Math.max(0, Math.floor(Math.min(x1, x2)));
    const top = Math.max(0, Math.floor(Math.min(y1, y2)));
    const right = Math.min(width, Math.ceil(Math.max(x1, x2)));
    const bottom = Math.min(height, Math.ceil(Math.max(y1, y2)));
    if (right - left < 1 || bottom - top < 1) return null;

    const image = context.getImageData(left, top, right - left, bottom - top);
    return { data: image.data, width: image.width, height: image.height };
  };

  return {
    visible: (piece) => {
      const region = regionOf(piece);
      return region !== null && hasVisibleInk(region);
    },
    background: (piece) => {
      const region = regionOf(piece);
      return region === null ? null : backgroundLuma(region);
    },
  };
}
