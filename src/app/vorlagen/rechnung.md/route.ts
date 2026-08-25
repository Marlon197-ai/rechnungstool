import { MARKDOWN_TEMPLATE } from "@/lib/import/markdown/template";

/**
 * Ausliefern der Markdown-Vorlage unter `/vorlagen/rechnung.md`.
 *
 * Als Route Handler und nicht als Datei in `public/`, damit es die Vorlage
 * genau **einmal** gibt: Der Parser prueft gegen `MARKDOWN_TEMPLATE`, und der
 * Nutzer bekommt denselben String. Zwei Kopien wuerden auseinanderlaufen, und
 * die Fehlermeldung „weicht von der Vorlage ab" zeigte auf eine Vorlage, gegen
 * die gar nicht geprueft wird.
 *
 * Oeffentlich erreichbar: Die Vorlage enthaelt Beispielwerte und keine Daten
 * eines Mandanten. Sie steht deshalb auch in der Proxy-Matrix nicht hinter der
 * Anmeldung — wer sie herunterlaedt, erfaehrt nichts ueber irgendjemanden.
 */
export const runtime = "nodejs";

export function GET() {
  return new Response(MARKDOWN_TEMPLATE, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": 'attachment; filename="rechnung.md"',
      "Cache-Control": "public, max-age=3600",
    },
  });
}
