"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type DragEvent } from "react";
import { CircleAlert, Upload } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { MAX_UPLOAD_BYTES } from "@/lib/import/source";
import { TEMPLATE_PATH } from "@/lib/import/markdown/template";

/**
 * Upload-Einstieg mit Dropzone (Spec 11).
 *
 * Der `accept`-Filter und die Endungsprüfung hier sind **Bequemlichkeit, keine
 * Sicherheit**: Sie ersparen dem Nutzer einen Upload, der ohnehin abgelehnt
 * würde. Verbindlich ist allein die Allowlist am Dateiinhalt in der Route
 * (`rules/security.md`, Spec 10) — sie prüft Magic Bytes, nicht den Namen. Ein
 * als `.pdf` benanntes Programm kommt hier durch und wird dort abgewiesen, und
 * genau so ist die Aufteilung gemeint.
 */

const ACCEPT = ".pdf,.md,application/pdf,text/markdown,text/plain";

/** Nur für die Vorab-Meldung — der Inhalt entscheidet, nicht die Endung. */
const PLAUSIBLE_NAME = /\.(pdf|md|markdown|txt)$/i;

export function Dropzone() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File): Promise<void> {
    setError(null);

    if (file.size > MAX_UPLOAD_BYTES) {
      setError(
        `Die Datei ist größer als ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
      );
      return;
    }

    if (!PLAUSIBLE_NAME.test(file.name)) {
      setError("Erlaubt sind nur PDF- und Markdown-Dateien.");
      return;
    }

    setPending(true);

    try {
      const body = new FormData();
      body.append("file", file);

      const response = await fetch("/api/imports", { method: "POST", body });
      const payload = (await response.json().catch(() => null)) as {
        error?: string;
        id?: string;
        fileType?: "pdf" | "markdown";
      } | null;

      if (!response.ok) {
        setError(payload?.error ?? "Der Upload ist fehlgeschlagen.");
        return;
      }

      // guidelines 003: Das Frontend stößt die nächste Stufe an. Für ein PDF
      // gibt es hier nichts anzustoßen — den Job zieht der Worker (008).
      if (payload?.id && payload.fileType === "markdown") {
        await fetch(`/api/imports/${payload.id}/advance`, { method: "POST" }).catch(
          () => null,
        );
      }

      // Direkt ins Review: Bei Markdown steht das Ergebnis schon, bei PDF
      // zeigt die Seite den Fortschritt. Der Nutzer landet in beiden Fällen
      // dort, wo es weitergeht, statt in einer Liste.
      if (payload?.id) router.push(`/import/${payload.id}`);
      else router.refresh();
    } catch {
      setError("Der Upload ist fehlgeschlagen. Besteht noch eine Verbindung?");
    } finally {
      setPending(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function onDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    setOver(false);

    const file = event.dataTransfer.files?.[0];
    if (file) void upload(file);
  }

  return (
    <div className="flex flex-col gap-3">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn(
          "flex flex-col items-center gap-3 rounded-xl border border-dashed p-8 text-center",
          "transition-colors duration-100 ease-[cubic-bezier(0.25,0.46,0.45,0.94)]",
          over
            ? "border-primary bg-primary/[0.06]"
            : "border-border bg-surface-1 hover:border-border-hover",
        )}
      >
        <Upload
          className={cn("size-6", over ? "text-primary" : "text-muted-foreground")}
          aria-hidden
        />

        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">
            Datei hierher ziehen oder auswählen
          </p>
          <p className="text-muted-foreground text-sm">
            PDF oder ausgefüllte Markdown-Vorlage, bis{" "}
            {Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB
          </p>
        </div>

        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
          }}
        />

        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button type="button" disabled={pending} onClick={() => inputRef.current?.click()}>
            {pending ? "Wird hochgeladen …" : "Datei auswählen"}
          </Button>
          <a
            href={TEMPLATE_PATH}
            className="text-muted-foreground hover:text-foreground text-sm underline underline-offset-2 transition-colors duration-100 hover:no-underline"
          >
            Markdown-Vorlage
          </a>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-destructive flex items-start gap-1.5 text-sm">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {error}
        </p>
      )}
    </div>
  );
}
