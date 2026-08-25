"use client";

import { useEffect, useRef, useState } from "react";
import { FileWarning, Loader2 } from "lucide-react";

/**
 * Die Quelle links im Split-View.
 *
 * **Warum Canvas und kein `<embed>`/`<iframe>`.** `rules/security.md`:
 * Hochgeladene Dateien werden „**nie ausgeführt** und nie inline aus einer
 * vertrauenswürdigen Origin gerendert". Ein eingebettetes PDF liefe im
 * PDF-Viewer des Browsers — mit dessen JavaScript-Unterstützung, in einem
 * Dokument, das unsere Origin trägt. pdf.js rendert stattdessen in ein
 * Canvas: Was ankommt, sind Pixel. Aktive Inhalte im PDF haben keinen Ort, an
 * dem sie laufen könnten.
 *
 * Der Wert dieser Ansicht ist nicht Schönheit, sondern Nachprüfbarkeit — der
 * Nutzer muss jeden Betrag rechts gegen das Bild links halten können, ohne den
 * Kontext zu wechseln (`rules/design-system.md`).
 */

/** Der Worker liegt als statisches Asset unter dieser URL (siehe `scripts/sync-pdf-worker.ts`). */
const WORKER_SRC = "/pdf.worker.min.mjs";

/**
 * Renderbreite in Geräte-Pixeln.
 *
 * Fest statt an der Containerbreite: Ein PDF neu zu rendern kostet spürbar
 * Zeit, und an ein `resize` gekoppelt würde bei jedem Ziehen am Fenster neu
 * gerastert. 1400 px ist auf einem HiDPI-Schirm scharf genug und skaliert per
 * CSS sauber herunter.
 */
const RENDER_WIDTH = 1400;

type Props = {
  url: string;
  fileType: "pdf" | "markdown";
  filename: string;
};

export function SourceViewer({ url, fileType, filename }: Props) {
  return (
    <div className="border-border bg-surface-1 ring-elevated flex min-h-0 flex-col overflow-hidden rounded-xl border">
      <div className="border-border bg-surface-2 flex items-center justify-between gap-3 border-b px-4 py-2.5">
        <span className="truncate text-sm font-medium" title={filename}>
          {filename}
        </span>
        <span className="text-muted-foreground shrink-0 text-xs">
          {fileType === "pdf" ? "PDF" : "Markdown"}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-4">
        {fileType === "pdf" ? <PdfPages url={url} /> : <MarkdownSource url={url} />}
      </div>
    </div>
  );
}

function Hint({ children, error }: { children: React.ReactNode; error?: boolean }) {
  return (
    <p
      className={`flex items-center gap-2 py-8 text-sm ${error ? "text-destructive" : "text-muted-foreground"}`}
      role={error ? "alert" : "status"}
    >
      {error ? (
        <FileWarning className="size-4 shrink-0" aria-hidden />
      ) : (
        <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
      )}
      {children}
    </p>
  );
}

function PdfPages({ url }: { url: string }) {
  const container = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [pages, setPages] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const host = container.current;
    if (!host) return;

    async function render(): Promise<void> {
      try {
        // Dynamisch importiert: pdf.js ist gross und läuft ausschliesslich im
        // Browser. Ein statischer Import zöge die Bibliothek in jedes Bundle,
        // das diese Datei berührt — auch dorthin, wo nie ein PDF gezeigt wird.
        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = WORKER_SRC;

        const document = await pdfjs.getDocument({ url, useSystemFonts: false }).promise;
        if (cancelled) return;

        setPages(document.numPages);
        host!.replaceChildren();

        for (let number = 1; number <= document.numPages; number += 1) {
          const page = await document.getPage(number);
          if (cancelled) return;

          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: RENDER_WIDTH / base.width });

          const canvas = window.document.createElement("canvas");
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          // Das Blatt aus dem Design-System: helles Dokument auf dunkler App
          // (`document-sheet.tsx` benutzt dieselben Tokens).
          canvas.className = "mb-4 w-full rounded-lg bg-sheet shadow-sheet last:mb-0";

          const context = canvas.getContext("2d");
          if (!context) throw new Error("kein 2D-Kontext");

          host!.append(canvas);
          await page.render({ canvasContext: context, viewport, canvas }).promise;
        }

        if (!cancelled) setState("ready");
      } catch {
        // Die Meldung bleibt bewusst allgemein: Ein pdf.js-Fehlertext kann
        // Inhalt aus dem Dokument tragen, und der gehört nicht in die
        // Oberfläche einer fremden Datei.
        if (!cancelled) setState("error");
      }
    }

    void render();

    return () => {
      cancelled = true;
    };
  }, [url]);

  return (
    <>
      {state === "loading" && <Hint>Dokument wird gelesen …</Hint>}
      {state === "error" && (
        <Hint error>
          Das Dokument ließ sich nicht anzeigen. Die extrahierten Daten rechts sind davon
          unberührt — prüfen Sie sie gegen die Originaldatei.
        </Hint>
      )}
      <div ref={container} aria-label={pages > 0 ? `${pages} Seiten` : undefined} />
    </>
  );
}

/**
 * Markdown wird als **Text** gezeigt, nicht als gerendertes HTML.
 *
 * Das ist hier die richtige Darstellung und nicht die bequemere: Der Nutzer
 * prüft gegen die Datei, die der Parser gelesen hat — mit ihren Zeilen, so wie
 * die Fehlermeldung sie zählt. Gerendertes Markdown würde genau die Struktur
 * verstecken, um die es geht. Nebenbei entfällt jede Frage nach HTML aus einer
 * fremden Datei: `textContent` interpretiert nichts.
 */
function MarkdownSource({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let cancelled = false;

    fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.text();
      })
      .then((content) => {
        if (cancelled) return;
        setText(content);
        setState("ready");
      })
      .catch(() => {
        if (!cancelled) setState("error");
      });

    return () => {
      cancelled = true;
    };
  }, [url]);

  if (state === "loading") return <Hint>Datei wird geladen …</Hint>;
  if (state === "error") return <Hint error>Die Datei ließ sich nicht laden.</Hint>;

  return (
    <ol className="text-foreground/90 font-mono text-xs leading-relaxed">
      {(text ?? "").split("\n").map((line, index) => (
        <li key={index} className="flex gap-3">
          <span className="text-muted-foreground/60 w-8 shrink-0 select-none text-right tabular-nums">
            {index + 1}
          </span>
          {/* Als Text-Knoten, nie als HTML: der Inhalt ist untrusted. */}
          <span className="whitespace-pre-wrap break-all">{line || " "}</span>
        </li>
      ))}
    </ol>
  );
}
