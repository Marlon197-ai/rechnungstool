"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type DragEvent } from "react";
import { CircleAlert, Info, Upload } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { MAX_UPLOAD_BYTES } from "@/lib/import/source";
import { TEMPLATE_PATH } from "@/lib/import/markdown/template";

/**
 * Upload-Einstieg mit Dropzone (Spec 11), seit Spec 18 fuer beide Richtungen.
 *
 * Der `accept`-Filter und die Endungsprüfung hier sind **Bequemlichkeit, keine
 * Sicherheit**: Sie ersparen dem Nutzer einen Upload, der ohnehin abgelehnt
 * würde. Verbindlich ist allein die Allowlist am Dateiinhalt in der Route
 * (`rules/security.md`, Spec 10/18) — sie prüft Magic Bytes bzw. das
 * XML-Wurzelelement, nicht den Namen.
 *
 * - `outgoing`: Ausgangs-Import (PDF/Markdown → Entwurf, Spec 10/11).
 * - `incoming`: Rechnungseingang (XRechnung/ZUGFeRD → Eingangsbeleg, Spec 18;
 *   PDF ohne E-Rechnung → lokaler Worker, Spec 19).
 *   Nach dem Upload stößt die Komponente die Stufen an, bis keine mehr
 *   aussteht (guidelines 003), und öffnet dann den Beleg.
 */

type Variant = "outgoing" | "incoming";

const CONFIG: Record<
  Variant,
  { endpoint: string; accept: string; plausible: RegExp; plausibleError: string; hint: string }
> = {
  outgoing: {
    endpoint: "/api/imports",
    accept: ".pdf,.md,application/pdf,text/markdown,text/plain",
    plausible: /\.(pdf|md|markdown|txt)$/i,
    plausibleError: "Erlaubt sind nur PDF- und Markdown-Dateien.",
    hint: "PDF oder ausgefüllte Markdown-Vorlage",
  },
  incoming: {
    endpoint: "/api/incoming",
    accept: ".xml,.pdf,application/xml,text/xml,application/pdf",
    plausible: /\.(xml|pdf)$/i,
    plausibleError: "Erlaubt sind nur XRechnung (XML) und PDF-Rechnungen.",
    hint: "XRechnung (XML), ZUGFeRD-/Factur-X-PDF oder PDF-Rechnung",
  },
};

/** Mehr Stufen gibt es nicht; die Grenze schuetzt nur vor einer Schleife. */
const MAX_INCOMING_STAGES = 3;

type UploadPayload = {
  error?: string;
  id?: string;
  fileType?: string;
  invoiceId?: string | null;
};

type AdvancePayload = {
  status?: string;
  invoiceId?: string | null;
  next?: string | null;
  code?: string | null;
  error?: string | null;
};

export function Dropzone({ variant = "outgoing" }: { variant?: Variant }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const config = CONFIG[variant];

  async function upload(file: File): Promise<void> {
    setError(null);
    setExisting(null);
    setNotice(null);

    if (file.size > MAX_UPLOAD_BYTES) {
      setError(
        `Die Datei ist größer als ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
      );
      return;
    }

    if (!config.plausible.test(file.name)) {
      setError(config.plausibleError);
      return;
    }

    setPending("Wird hochgeladen …");

    try {
      const body = new FormData();
      body.append("file", file);

      const response = await fetch(config.endpoint, { method: "POST", body });
      const payload = (await response.json().catch(() => null)) as UploadPayload | null;

      if (!response.ok) {
        setError(payload?.error ?? "Der Upload ist fehlgeschlagen.");
        // 409: dieselbe Datei gibt es schon — der Weg dorthin statt eines zweiten Belegs.
        if (response.status === 409 && payload?.invoiceId) setExisting(payload.invoiceId);
        return;
      }

      if (variant === "incoming") {
        await advanceIncoming(payload?.id ?? null);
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
      setPending(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function advanceIncoming(jobId: string | null): Promise<void> {
    if (!jobId) {
      router.refresh();
      return;
    }

    let last: AdvancePayload | null = null;

    for (let stage = 0; stage < MAX_INCOMING_STAGES; stage += 1) {
      setPending(stage === 0 ? "Wird eingelesen …" : "Wird geprüft (KoSIT) …");

      const response = await fetch(`/api/incoming/${jobId}/advance`, { method: "POST" });
      last = (await response.json().catch(() => null)) as AdvancePayload | null;

      if (!response.ok || last?.status === "failed") {
        setError(last?.error ?? "Der Beleg konnte nicht eingelesen werden.");
        if (last?.invoiceId) setExisting(last.invoiceId);
        router.refresh();
        return;
      }

      if (!last?.next) break;
    }

    // Spec 19: Keine E-Rechnung in der PDF — der lokale Worker liest sie. Das
    // dauert Minuten, nicht Sekunden; die Liste unten zeigt den Fortschritt.
    if (last?.code === "awaiting_worker") {
      setNotice("Keine E-Rechnung eingebettet. Das lokale Modell liest die PDF; der Beleg erscheint unten, sobald er bereit ist.");
      router.refresh();
      return;
    }

    if (last?.invoiceId) router.push(`/eingang/${last.invoiceId}`);
    else router.refresh();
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
            {config.hint}, bis {Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB
          </p>
        </div>

        <input
          ref={inputRef}
          type="file"
          accept={config.accept}
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
          }}
        />

        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button type="button" disabled={pending !== null} onClick={() => inputRef.current?.click()}>
            {pending ?? "Datei auswählen"}
          </Button>
          {variant === "outgoing" && (
            <a
              href={TEMPLATE_PATH}
              className="text-muted-foreground hover:text-foreground text-sm underline underline-offset-2 transition-colors duration-100 hover:no-underline"
            >
              Markdown-Vorlage
            </a>
          )}
        </div>
      </div>

      {notice && (
        <p role="status" className="text-muted-foreground flex items-start gap-1.5 text-sm">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          {notice}
        </p>
      )}

      {error && (
        <p role="alert" className="text-destructive flex flex-wrap items-start gap-1.5 text-sm">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {error}
          {existing && (
            <Link
              href={`/eingang/${existing}`}
              className="text-foreground underline underline-offset-2 transition-colors duration-100 hover:no-underline focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Zum vorhandenen Beleg
            </Link>
          )}
        </p>
      )}
    </div>
  );
}
