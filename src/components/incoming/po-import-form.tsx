"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { CircleAlert, LoaderIcon, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SYNC_PROBLEM_TEXT } from "@/lib/incoming/labels";

type SyncPayload = {
  error?: string;
  created?: number;
  updated?: number;
  unchanged?: number;
  rejected?: number;
  problems?: Array<{ line: number; field: string | null; code: string }>;
};

/**
 * CSV-Import der Bestellungen (Spec 21). Die Endungspruefung ist
 * Bequemlichkeit — verbindlich prueft die Route den Inhalt (UTF-8, Kopfzeile).
 */
export function PoImportForm() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<SyncPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    setResult(null);
    if (!/\.csv$/i.test(file.name)) {
      setError("Bitte eine CSV-Datei wählen (Vorlage beachten).");
      return;
    }
    setPending(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/purchase-orders/import", { method: "POST", body });
      const payload = (await response.json().catch(() => null)) as SyncPayload | null;
      if (!response.ok) {
        setError(payload?.error ?? "Der Import ist fehlgeschlagen.");
        return;
      }
      setResult(payload);
      router.refresh();
    } catch {
      setError("Der Import ist fehlgeschlagen. Besteht noch eine Verbindung?");
    } finally {
      setPending(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={inputRef}
          type="file"
          accept=".csv,text/csv"
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
          }}
        />
        <Button type="button" disabled={pending} onClick={() => inputRef.current?.click()}>
          {pending ? (
            <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
          ) : (
            <Upload data-icon="inline-start" aria-hidden />
          )}
          {pending ? "Wird importiert …" : "CSV importieren"}
        </Button>
        <a
          href="/vorlagen/bestellungen.csv"
          className="text-muted-foreground hover:text-foreground text-sm underline underline-offset-2 transition-colors duration-100 hover:no-underline"
        >
          Vorlage herunterladen
        </a>
      </div>

      {error && (
        <p role="alert" className="text-destructive flex items-start gap-1.5 text-sm">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {error}
        </p>
      )}

      {result && (
        <div role="status" className="text-sm">
          <p>
            {result.created ?? 0} neu · {result.updated ?? 0} aktualisiert · {result.unchanged ?? 0} unverändert ·{" "}
            <span className={result.rejected ? "text-destructive" : undefined}>{result.rejected ?? 0} abgewiesen</span>
          </p>
          {result.problems && result.problems.length > 0 && (
            <ul className="text-muted-foreground mt-1 flex list-disc flex-col gap-0.5 pl-5">
              {result.problems.slice(0, 20).map((problem) => (
                <li key={`${problem.line}-${problem.field}-${problem.code}`}>
                  Zeile {problem.line}
                  {problem.field ? ` (${problem.field})` : ""}: {SYNC_PROBLEM_TEXT[problem.code] ?? problem.code}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
