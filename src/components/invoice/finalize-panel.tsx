"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  FileWarningIcon,
  LoaderIcon,
  LockIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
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
import { artifactKindLabel, isPdfOnly } from "@/lib/invoice/artifacts";
import type { GateProblem, ValidationSummary } from "@/lib/invoice/finalize";
import { cn } from "@/lib/utils";

/**
 * Vorschau + Finalisieren (Spec 07).
 *
 * Der Preflight ist bereits gelaufen, als diese Komponente rendert — er
 * passiert server-seitig in der Seite. Hier bleibt nur, was tatsaechlich
 * Interaktion ist: das Ergebnis zeigen, die Bestaetigung einholen und den
 * unumkehrbaren Aufruf ausloesen.
 *
 * Der Finalisieren-Knopf ist genau dann bedienbar, wenn die normative Pruefung
 * sauber war. Das Modal benennt die Unveraenderbarkeit ausdruecklich
 * (`rules/design-system.md`, „Finalisieren").
 */

type FinalizeResponse = {
  /**
   * `incomplete` ist der Zustand, den es bis zum Review am 04.08.2026 nicht
   * gab: festgeschrieben — und danach ist etwas schiefgegangen (Nachpruefung
   * oder Archivierung). Frueher kam dafuer `blocked` zurueck, und die
   * Oberflaeche sagte „Finalisieren nicht möglich", waehrend die Nummer laengst
   * vergeben war. Genau diese Verwechslung darf hier nicht wieder entstehen.
   */
  status: "finalized" | "already_finalized" | "incomplete" | "blocked";
  number?: string;
  problems?: GateProblem[];
  validations?: ValidationSummary[];
  /** Artefakte, die dieser Aufruf nachtraeglich wiederhergestellt hat. */
  repaired?: string[];
};

const SOURCE_LABEL: Record<GateProblem["source"], string> = {
  profile: "Stammdaten",
  invoice: "Rechnung",
  format: "Format",
};

export function FinalizePanel({
  invoiceId,
  outputMode,
  ready,
  documentAvailable,
  initialProblems,
  initialValidations,
}: {
  invoiceId: string;
  /** Spec 13: bestimmt, was entsteht — und was das Modal ausdruecklich sagen muss. */
  outputMode: string;
  ready: boolean;
  documentAvailable: boolean;
  initialProblems: GateProblem[];
  initialValidations: ValidationSummary[];
}) {
  const pdfOnly = isPdfOnly(outputMode);
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const [problems, setProblems] = useState(initialProblems);
  const [validations, setValidations] = useState(initialValidations);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [number, setNumber] = useState<string | null>(null);
  const [repaired, setRepaired] = useState<string[]>([]);
  const [openReport, setOpenReport] = useState<string | null>(null);

  const done = number !== null;
  const canFinalize = ready && problems.length === 0 && !done;

  async function finalize() {
    setConfirmOpen(false);
    setFinalizing(true);

    try {
      const response = await fetch(`/api/invoices/${invoiceId}/finalize`, { method: "POST" });

      // Eine abgelaufene Sitzung beantwortet der Proxy mit 401 und einem
      // `error`-Feld — nicht mit einem Finalisierungs-Ergebnis. Ohne diesen
      // Zweig bliebe die Oberflaeche stumm, weil weder `status` noch
      // `problems` gesetzt waeren.
      if (response.status === 401) {
        setProblems([
          {
            source: "invoice",
            message:
              "Die Sitzung ist abgelaufen. Bitte neu anmelden — die Rechnung ist unverändert und wurde nicht festgeschrieben.",
          },
        ]);
        return;
      }

      const data = (await response.json()) as FinalizeResponse;

      if (
        data.status === "finalized" ||
        data.status === "already_finalized" ||
        data.status === "incomplete"
      ) {
        setNumber(data.number ?? "");
        setRepaired(data.repaired ?? []);
        if (data.validations) setValidations(data.validations);
        // Befunde bleiben stehen — bei `incomplete` sind sie die eigentliche
        // Nachricht, und sie zu leeren waere die alte Verwechslung in neuer
        // Form.
        setProblems(data.problems ?? []);
        // **Kein** router.refresh() hier. Die Seite leitet finalisierte
        // Rechnungen weiter — ein Refresh wuerde den Nutzer unmittelbar nach
        // der unumkehrbaren Aktion wegspringen lassen, ohne dass er die
        // vergebene Nummer je gesehen haette. Der Weiterweg ist ein Link, den
        // er selbst nimmt.
        return;
      }

      setProblems(data.problems ?? []);
      if (data.validations) setValidations(data.validations);
    } catch {
      setProblems([
        { source: "invoice", message: "Das Finalisieren ist fehlgeschlagen. Bitte erneut versuchen." },
      ]);
    } finally {
      setFinalizing(false);
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
      {/* --- Die Buehne: das echte erzeugte Dokument ------------------------ */}
      {documentAvailable ? (
        <DocumentSheet className="max-w-none p-0">
          <object
            data={`/api/invoices/${invoiceId}/preview#toolbar=0&navpanes=0`}
            type="application/pdf"
            className="h-[42rem] w-full rounded-lg"
            aria-label="Vorschau der Rechnung"
          >
            <p className="p-8 text-sm">
              Die PDF-Vorschau lässt sich in diesem Browser nicht einbetten.{" "}
              <a
                className="underline"
                href={`/api/invoices/${invoiceId}/preview`}
                target="_blank"
                rel="noreferrer"
              >
                Dokument in neuem Tab öffnen
              </a>
            </p>
          </object>
        </DocumentSheet>
      ) : (
        /* Es gibt kein Dokument — dann darf hier auch keine Buehne stehen, die
           so tut, als laege eines vor. Der `<object>`-Fallback haette an dieser
           Stelle „lässt sich in diesem Browser nicht einbetten" gesagt und den
           Fehler damit dem Browser zugeschoben. */
        <div className="border-border bg-surface-1 ring-elevated flex h-[42rem] flex-col items-center justify-center gap-2 rounded-xl border p-8 text-center">
          <FileWarningIcon className="text-muted-foreground size-8" aria-hidden />
          <p className="text-sm font-medium">Noch kein Dokument</p>
          <p className="text-muted-foreground max-w-sm text-xs">
            Solange Pflichtangaben fehlen, lässt sich keine Rechnung erzeugen — es gibt
            deshalb nichts zu prüfen und nichts anzuzeigen. Die fehlenden Angaben stehen
            rechts.
          </p>
        </div>
      )}

      {/* --- Der Status-Streifen ------------------------------------------- */}
      <aside className="flex flex-col gap-4">
        <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-4">
          <h2 className="text-sm font-medium">Normative Prüfung</h2>
          <p className="text-muted-foreground mt-1 text-xs">
            {/* Spec 13: Fuer `pdf_only` gibt es kein XML, das KoSIT lesen
                koennte — an seine Stelle tritt der Pflichtangaben-Check. Hier
                „KoSIT" stehen zu lassen waere die Behauptung einer Pruefung,
                die gar nicht laeuft. */}
            {pdfOnly
              ? "veraPDF und der Pflichtangaben-Check nach § 14 UStG prüfen den Beleg, bevor eine Nummer vergeben wird."
              : "KoSIT und veraPDF prüfen das Dokument, bevor eine Nummer vergeben wird."}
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
                    className={cn(
                      validation.valid ? "text-muted-foreground" : "text-destructive",
                    )}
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
              {/* Nach dem Festschreiben ist „nicht möglich" die falsche Aussage —
                  es ist passiert, und das ist die wichtigere Information. */}
              {done ? "Festgeschrieben, mit Befund" : "Finalisieren nicht möglich"}
            </h2>
            {done ? (
              <p className="text-muted-foreground mt-2 text-xs">
                Die Rechnung trägt ihre Nummer und ist unveränderbar. Der Befund betrifft
                die Nachprüfung oder das Archiv und lässt sich nachträglich beheben — ein
                erneuter Aufruf holt fehlende Dokumente nach. Eine inhaltliche Korrektur
                geht ab jetzt nur noch über eine Stornorechnung.
              </p>
            ) : null}
            <ul className="mt-2 flex flex-col gap-1.5">
              {problems.map((problem, index) => (
                <li key={`${problem.source}-${index}`} className="text-xs">
                  <span className="text-muted-foreground">{SOURCE_LABEL[problem.source]}: </span>
                  {problem.message}
                </li>
              ))}
            </ul>
            {problems.some((p) => p.source === "profile") ? (
              <a href="/stammdaten" className="text-primary mt-3 inline-block text-xs underline">
                Stammdaten vervollständigen
              </a>
            ) : null}
          </section>
        ) : null}

        {done ? (
          <section className="border-final/40 bg-final/5 rounded-xl border p-4">
            <h2 className="flex items-center gap-2 text-sm font-medium">
              <CheckCircle2Icon className="text-final size-4" aria-hidden />
              Festgeschrieben
            </h2>
            <p className="text-muted-foreground mt-1 text-xs">
              Rechnungsnummer <span className="text-foreground tabular-nums">{number}</span>.{" "}
              {/* „Beide Formate sind archiviert" wird nur behauptet, wenn es
                  auch stimmt — bei einem Befund steht die Archivierung gerade
                  in Frage. */}
              {problems.length === 0
                ? pdfOnly
                  ? "Das PDF ist archiviert; ein XML entsteht in diesem Ausgabepfad nicht."
                  : "Beide Formate sind archiviert."
                : "Die Archivierung ist noch nicht bestätigt — siehe Befund."}{" "}
              Änderungen sind ab jetzt ausgeschlossen.
            </p>

            {repaired.length > 0 ? (
              <p className="text-muted-foreground mt-2 text-xs">
                Fehlende Dokumente wurden aus der festgeschriebenen Rechnung wiederhergestellt
                ({repaired.map(artifactKindLabel).join(", ")}).
              </p>
            ) : null}

            {problems.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => void finalize()}
                disabled={finalizing}
                className="mt-3 w-full"
              >
                {finalizing ? (
                  <>
                    <LoaderIcon className="size-4 animate-spin" aria-hidden />
                    Wird nachgeholt …
                  </>
                ) : (
                  "Archivierung nachholen"
                )}
              </Button>
            ) : null}

            <Button asChild variant="outline" className="mt-3 w-full">
              <Link href={`/rechnungen/${invoiceId}`}>Zur Rechnung</Link>
            </Button>
          </section>
        ) : (
          <Button
            type="button"
            onClick={() => setConfirmOpen(true)}
            disabled={!canFinalize || finalizing || pending}
            className="w-full"
          >
            {finalizing || pending ? (
              <>
                <LoaderIcon className="size-4 animate-spin" aria-hidden />
                Wird festgeschrieben …
              </>
            ) : (
              <>
                <LockIcon className="size-4" aria-hidden />
                Rechnung finalisieren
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
            <DialogTitle>Rechnung unwiderruflich festschreiben?</DialogTitle>
            <DialogDescription asChild>
              <div className="flex flex-col gap-3 text-sm">
                <p>
                  Die Rechnung erhält jetzt ihre endgültige Nummer aus dem laufenden
                  Nummernkreis.{" "}
                  <strong className="text-foreground">
                    Danach ist keine Änderung mehr möglich
                  </strong>{" "}
                  — weder an Beträgen noch an Empfänger oder Datum.
                </p>
                <p>
                  Eine Korrektur ist ab diesem Zeitpunkt nur noch über eine Stornorechnung und
                  eine neue Rechnung möglich. Das verlangen die GoBD; die Sperre gilt auf
                  Datenbankebene und lässt sich auch nicht umgehen.
                </p>
                {/* Spec 13, AK: Der PDF-Pfad wird hier ausdruecklich benannt —
                    in einem Satz, ohne Rechtsberatung. Wer den Ausgabepfad im
                    Formular gesetzt und seither vier Bildschirme weiter
                    gearbeitet hat, soll ihn vor dem letzten Klick noch einmal
                    lesen. */}
                {pdfOnly ? (
                  <p>
                    <strong className="text-foreground">
                      Es entsteht keine E-Rechnung
                    </strong>{" "}
                    — dieser Beleg wird als PDF ohne eingebettetes XML ausgestellt und
                    archiviert.
                  </p>
                ) : null}
              </div>
            </DialogDescription>
          </DialogHeader>

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Abbrechen
              </Button>
            </DialogClose>
            <Button type="button" onClick={() => void finalize()}>
              <LockIcon className="size-4" aria-hidden />
              Endgültig festschreiben
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
