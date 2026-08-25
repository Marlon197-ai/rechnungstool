import { createCanvas } from "@napi-rs/canvas";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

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

  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const viewport = page.getViewport({ scale: RENDER_SCALE });

    const canvas = createCanvas(viewport.width, viewport.height);
    const context = canvas.getContext("2d");

    // Weisser Grund: Ein PDF ohne eigenen Hintergrund landet sonst auf
    // transparentem Schwarz, und das Modell liest schwarze Schrift darauf nicht.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, viewport.width, viewport.height);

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

    images.push(canvas.toBuffer("image/png").toString("base64"));
  }

  if (images.length === 0) {
    throw new RenderError("Das PDF enthaelt keine Seite.");
  }

  return images;
}
