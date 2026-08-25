"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircleIcon,
  BanIcon,
  CheckCircle2Icon,
  FileWarningIcon,
  LoaderIcon,
  RefreshCwIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DocumentSheet } from "@/components/document-sheet";
import type { GateProblem, ValidationSummary } from "@/lib/invoice/finalize";
import { STORNO_REASON_MAX } from "@/lib/invoice/storno";
import { cn } from "@/lib/utils";

/**
 * Vorschau + Storno (Spec 08).
 *
 * Aufbau bewusst identisch zum `FinalizePanel`: links der Beleg als helles
 * Blatt, rechts der Pruefstreifen, unten die ausdrueckliche Bestaetigung. Der
 * Storno ist kein anderer Vorgang als das Finalisieren — er *ist* einer, nur
 * mit einem anderen Dokument.
 *
 * Der Grund (BT-22) steht im Dokument. Deshalb aktualisiert er die Vorschau
 * ueber die URL und nicht nur den Zustand dieser Komponente: Der Server baut
 * den Beleg neu und prueft ihn neu. Ein Grundtext, der nur im Browser existiert
 * und erst beim Bestaetigen ins Dokument rutscht, waere kein WYSIWYG.
 */

type StornoResponse = {
  status: "cancelled" | "already_cancelled" | "blocked";
  storno?: { id: string; number: string | null };
  problems?: GateProblem[];
  validations?: ValidationSummary[];
};

const SOURCE_LABEL: Record<GateProblem["source"], string> = {
  profile: "Stammdaten",
  invoice: "Rechnung",
  format: "Format",
};

export function StornoPanel({
  invoiceId,
  invoiceNumber,
  ready,
  documentAvailable,
  initialReason,
  initialProblems,
  initialValidations,
}: {
  invoiceId: string;
  invoiceNumber: string;
  ready: boolean;
  documentAvailable: boolean;
  initialReason: string;
  initialProblems: GateProblem[];
  initialValidations: ValidationSummary[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const [reason, setReason] = useState(initialReason);
  const [problems, setProblems] = useState(initialProblems);
  const [validations, setValidations] = useState(initialValidations);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<{ id: string; number: string | null } | null>(null);
  const [openReport, setOpenReport] = useState<string | null>(null);

  // Der Grund im Feld weicht von dem ab, mit dem Vorschau und Pruefung gelaufen
  // sind. Solange das so ist, zeigt die Buehne nicht das Dokument, das
  // entstehen wuerde — und dann darf nicht bestaetigt werden.
  const reasonStale = reason.trim() !== initialReason.trim();
  const canCancel = ready && problems.length === 0 && !done && !reasonStale;

  const previewSrc = `/api/invoices/${invoiceId}/storno/preview${
    initialReason ? `?grund=${encodeURIComponent(initialReason)}` : ""
  }`;

  function applyReason() {
    const next = reason.trim();
    startTransition(() => {
      router.replace(
        `/rechnungen/${invoiceId}/stornieren${next ? `?grund=${encodeURIComponent(next)}` : ""}`,
      );
    });
  }

  async function runStorno() {
    setConfirmOpen(false);
    setRunning(true);

    try {
      const response = await fetch(`/api/invoices/${invoiceId}/storno`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() || null }),
      });

      if (response.status === 401) {
        setProblems([
          {
            source: "invoice",
            message:
              "Die Sitzung ist abgelaufen. Bitte neu anmelden — es wurde nichts storniert und keine Nummer vergeben.",
          },
        ]);
        return;
      }

      const data = (await response.json()) as StornoResponse;

      if (data.status === "cancelled" || data.status === "already_cancelled") {
        setDone(data.storno ?? { id: "", number: null });
        if (data.validations) setValidations(data.validations);
        // Befunde bleiben stehen: Ein Gegenbeleg kann festgeschrieben sein und
        // trotzdem einen offenen Punkt bei Nachpruefung oder Archivierung haben
        // (Spec 07, Zustand `incomplete`). Sie hier zu leeren waere dieselbe
        // Verwechslung, die der Review am 04.08.2026 aufgedeckt hat.
        setProblems(data.problems ?? []);
        return;
      }

      setProblems(data.problems ?? []);
      if (data.validations) setValidations(data.validations);
    } catch {
      setProblems([
        { source: "invoice", message: "Der Storno ist fehlgeschlagen. Bitte erneut versuchen." },
      ]);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
      {/* --- Die Buehne: der Gegenbeleg, wie er entstehen wird -------------- */}
      {documentAvailable ? (
        <DocumentSheet className="max-w-none p-0">
          <object
            // Die Viewer-Optionen gehoeren ins Fragment, nicht in den Query —
            // sonst landet `toolbar` als Parameter beim Route Handler.
            data={`${previewSrc}#toolbar=0&navpanes=0`}
            type="application/pdf"
            className="h-[42rem] w-full rounded-lg"
            aria-label="Vorschau der Stornorechnung"
          >
            <p className="p-8 text-sm">
              Die PDF-Vorschau lässt sich in diesem Browser nicht einbetten.{" "}
              <a className="underline" href={previewSrc} target="_blank" rel="noreferrer">
                Dokument in neuem Tab öffnen
              </a>
            </p>
          </object>
        </DocumentSheet>
      ) : (
        <div className="border-border bg-surface-1 ring-elevated flex h-[42rem] flex-col items-center justify-center gap-2 rounded-xl border p-8 text-center">
          <FileWarningIcon className="text-muted-foreground size-8" aria-hidden />
          <p className="text-sm font-medium">Kein Gegenbeleg möglich</p>
          <p className="text-muted-foreground max-w-sm text-xs">
            Zu dieser Rechnung lässt sich kein Storno erzeugen. Die Gründe stehen rechts.
          </p>
        </div>
      )}

      <aside className="flex flex-col gap-4">
        {/* --- Grund (BT-22) ---------------------------------------------- */}
        <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-4">
          <Label htmlFor="storno-reason" className="text-sm font-medium">
            Grund (optional)
          </Label>
          <p className="text-muted-foreground mt-1 text-xs">
            Steht als Bemerkung auf dem Gegenbeleg. Der Verweis auf die
            Originalrechnung {invoiceNumber} steht ohnehin darauf.
          </p>
          <Textarea
            id="storno-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={STORNO_REASON_MAX}
            rows={3}
            disabled={done !== null || running}
            className="mt-2 text-sm"
            placeholder="z. B. Leistung wurde nicht erbracht."
          />
          {reasonStale ? (
            <Button
              type="button"
              variant="outline"
              onClick={applyReason}
              disabled={pending}
              className="mt-2 w-full"
            >
              {pending ? (
                <>
                  <LoaderIcon className="size-4 animate-spin" aria-hidden />
                  Wird neu geprüft …
                </>
              ) : (
                <>
                  <RefreshCwIcon className="size-4" aria-hidden />
                  Vorschau aktualisieren
                </>
              )}
            </Button>
          ) : null}
        </section>

        {/* --- Der Pruefstreifen ------------------------------------------ */}
        <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-4">
          <h2 className="text-sm font-medium">Normative Prüfung</h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Der Gegenbeleg ist selbst eine E-Rechnung und läuft durch dasselbe Gate.
          </p>

          <ul className="mt-3 flex flex-col gap-2">
            {validations.length === 0 ? (
              <li className="text-muted-foreground text-xs">
                Es wurde nichts geprüft — siehe Hinweise unten.
              </li>
            ) : null}

            {validations.map((validation) => (
              <li key={validation.label} className="text-xs">
                <button
                  type="button"
                  onClick={() =>
                    setOpenReport(openReport === validation.label ? null : validation.label)
                  }
                  className="flex w-full items-start gap-2 text-left"
                >
                  <span
                    aria-hidden
                    className={cn(
                      "mt-1.5 size-1.5 shrink-0 rounded-full",
                      validation.valid ? "bg-final" : "bg-destructive",
                    )}
                  />
                  <span className="flex-1">{validation.label}</span>
                  <span
                    className={cn(validation.valid ? "text-muted-foreground" : "text-destructive")}
                  >
                    {validation.valid ? "gültig" : "Fehler"}
                  </span>
                </button>

                {openReport === validation.label ? (
                  <pre className="bg-surface-2 text-muted-foreground mt-2 max-h-56 overflow-auto rounded-md p-2 text-[10px] leading-relaxed whitespace-pre-wrap">
                    {validation.errors.length > 0
                      ? validation.errors.join("\n\n")
                      : validation.report}
                  </pre>
                ) : null}
              </li>
            ))}
          </ul>
        </section>

        {problems.length > 0 ? (
          <section className="border-destructive/40 bg-destructive/5 rounded-xl border p-4">
            <h2 className="text-destructive flex items-center gap-2 text-sm font-medium">
              <AlertCircleIcon className="size-4" aria-hidden />
              {/* Nach dem Vollzug ist „nicht möglich" die falsche Aussage. */}
              {done ? "Storniert, mit Befund" : "Storno nicht möglich"}
            </h2>
            <ul className="mt-2 flex flex-col gap-1.5">
              {problems.map((problem, index) => (
                <li key={`${problem.source}-${index}`} className="text-xs">
                  <span className="text-muted-foreground">{SOURCE_LABEL[problem.source]}: </span>
                  {problem.message}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {done ? (
          <section className="border-final/40 bg-final/5 rounded-xl border p-4">
            <h2 className="flex items-center gap-2 text-sm font-medium">
              <CheckCircle2Icon className="text-final size-4" aria-hidden />
              Storniert
            </h2>
            <p className="text-muted-foreground mt-1 text-xs">
              Der Gegenbeleg{" "}
              <span className="text-foreground tabular-nums">{done.number ?? ""}</span> ist
              festgeschrieben
              {problems.length === 0 ? " und archiviert" : ""}. Rechnung {invoiceNumber} steht
              jetzt auf „storniert“ — beide Belege sind unveränderbar.
            </p>
            <div className="mt-3 flex flex-col gap-2">
              {done.id ? (
                <Button asChild variant="outline" className="w-full">
                  <Link href={`/rechnungen/${done.id}`}>Zum Storno-Beleg</Link>
                </Button>
              ) : null}
              <Button asChild variant="outline" className="w-full">
                <Link href={`/rechnungen/${invoiceId}`}>Zur Originalrechnung</Link>
              </Button>
            </div>
          </section>
        ) : (
          <Button
            type="button"
            onClick={() => setConfirmOpen(true)}
            disabled={!canCancel || running || pending}
            className="w-full"
          >
            {running ? (
              <>
                <LoaderIcon className="size-4 animate-spin" aria-hidden />
                Wird storniert …
              </>
            ) : (
              <>
                <BanIcon className="size-4" aria-hidden />
                Rechnung stornieren
              </>
            )}
          </Button>
        )}

        {!done && problems.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => startTransition(() => router.refresh())}
            className="w-full"
          >
            Erneut prüfen
          </Button>
        ) : null}
      </aside>

      {/* --- Die ausdrueckliche Bestaetigung -------------------------------- */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rechnung {invoiceNumber} stornieren?</DialogTitle>
            <DialogDescription asChild>
              <div className="flex flex-col gap-3 text-sm">
                <p>
                  Es entsteht eine{" "}
                  <strong className="text-foreground">
                    eigene Stornorechnung mit eigener Nummer
                  </strong>{" "}
                  aus demselben Nummernkreis — mit den Beträgen des Originals, nur
                  negativ. Dieser Gegenbeleg ist selbst eine Rechnung und damit
                  ebenfalls unveränderbar.
                </p>
                <p>
                  Rechnung {invoiceNumber} geht dabei auf „storniert“. Weder sie noch
                  der Gegenbeleg lassen sich danach ändern oder löschen; die Sperre gilt
                  auf Datenbankebene. Eine Korrektur ist eine neue Rechnung.
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Abbrechen
              </Button>
            </DialogClose>
            <Button type="button" onClick={() => void runStorno()}>
              <BanIcon className="size-4" aria-hidden />
              Endgültig stornieren
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
