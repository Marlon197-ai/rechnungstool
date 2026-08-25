import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, FileWarning } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { ReviewForm } from "@/components/import/review-form";
import { SourceViewer } from "@/components/import/source-viewer";
import { ImportProgress } from "@/components/import/import-progress";
import { JobUpdates } from "@/components/import/job-updates";
import { RetryButton } from "@/components/import/retry-button";
import { loadImportJob } from "@/lib/import/job";
import { TEMPLATE_PATH } from "@/lib/import/markdown/template";
import { extractionToFormInput } from "@/lib/invoice/adapters/file";
import { getRealtimeAccessToken } from "@/lib/supabase/access-token";
import { createClient } from "@/lib/supabase/server";
import { requireActiveOrg } from "@/lib/tenant/active-org";

/**
 * Import-Review (Spec 11).
 *
 * Die Seite verzweigt über den Job-Status, und jeder Zweig ist ein eigener,
 * gestalteter Zustand — nicht ein Sonderfall des Hauptfalls:
 *
 *   `confirmed`                       → die Rechnung existiert, dorthin
 *   `extracted`                       → Split-View, der eigentliche Zweck
 *   `failed`                          → Fehler im Klartext + zwei Auswege
 *   `uploaded`/`parsing`/`extracting` → Fortschritt, live
 *
 * `rules/design-system.md` verlangt für „Import in Arbeit" und
 * „fehlgeschlagener Import" je einen eigenen Zustand mit Text und nächster
 * Aktion. Eine leere Fläche mit Spinner wäre keiner.
 */
export const dynamic = "force-dynamic";

export default async function ImportReviewPage({
  params,
}: {
  params: Promise<{ jobId: string }>;
}) {
  const { jobId } = await params;

  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const loaded = await loadImportJob(jobId, activeOrg.id);
  // Ein fremder Job ist nicht „verboten", sondern nicht vorhanden — 404 verrät
  // nicht, dass es ihn gibt (dieselbe Linie wie in der advance-Route).
  if (!loaded) notFound();

  const { job, extraction, confidence, sourceUrl } = loaded;

  if (job.status === "confirmed" && job.invoice_id) {
    redirect(`/rechnungen/${job.invoice_id}`);
  }

  const filename = job.original_filename ?? "Quelldatei";

  // --- Fehlgeschlagen -------------------------------------------------------
  if (job.status === "failed") {
    return (
      <div className="flex flex-col gap-6">
        <BackLink />
        <PageHeader
          title="Import fehlgeschlagen"
          description={filename}
        />

        <div className="border-destructive/40 bg-destructive/[0.04] flex flex-col gap-4 rounded-xl border p-5">
          <p className="text-destructive flex items-start gap-2 text-sm">
            <FileWarning className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{job.error_text ?? "Die Datei konnte nicht ausgewertet werden."}</span>
          </p>

          {job.file_type === "markdown" && (
            <p className="text-muted-foreground text-sm">
              Die Datei muss der Vorlage genau entsprechen — Überschriften, Feldnamen und
              Tabellenspalten bleiben unverändert, gefüllt werden nur die Werte.{" "}
              <Link
                href={TEMPLATE_PATH}
                className="text-foreground underline underline-offset-2 hover:no-underline"
              >
                Vorlage herunterladen
              </Link>
            </p>
          )}

          <div className="flex flex-wrap gap-3">
            <RetryButton jobId={job.id} />
            {/* Der zweite Ausweg: Wer die Datei nicht anpassen will, erfasst
                von Hand — statt in einer Sackgasse zu stehen. */}
            <Button asChild variant="ghost" size="sm">
              <Link href="/rechnungen/neu">Manuell erfassen</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // --- Noch in Arbeit -------------------------------------------------------
  if (job.status !== "extracted") {
    // Genau hier zahlt sich Realtime aus: Der Nutzer steht vor dieser Seite,
    // waehrend der Worker arbeitet, und soll nicht neu laden muessen, um zu
    // sehen, dass es weitergegangen ist.
    return (
      <div className="flex flex-col gap-6">
        <JobUpdates
          accessToken={await getRealtimeAccessToken()}
          organizationId={activeOrg.id}
          active
        />
        <BackLink />
        <PageHeader title="Import läuft" description={filename} />
        <ImportProgress jobId={job.id} status={job.status} fileType={job.file_type} />
      </div>
    );
  }

  // --- Split-View -----------------------------------------------------------
  if (!extraction) {
    // Der Job ist `extracted`, das Ergebnis passt aber nicht zum Schema. Das
    // ist ein Datenfehler, kein Nutzerfehler — und keine Lage, in der ein
    // halb gefülltes Formular vorgelegt werden darf.
    return (
      <div className="flex flex-col gap-6">
        <BackLink />
        <PageHeader title="Import nicht lesbar" description={filename} />
        <div className="border-destructive/40 bg-destructive/[0.04] flex flex-col gap-4 rounded-xl border p-5">
          <p className="text-destructive text-sm">
            Das gespeicherte Ergebnis dieses Imports hat nicht die erwartete Struktur. Bitte
            den Import erneut ausführen.
          </p>
          <div className="flex flex-wrap gap-3">
            <RetryButton jobId={job.id} />
            <Button asChild variant="ghost" size="sm">
              <Link href="/rechnungen/neu">Manuell erfassen</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const supabase = await createClient();
  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("organization_id", activeOrg.id)
    .maybeSingle();

  if (!profile) notFound();

  return (
    /*
     * **Die Höhe muss hier gebunden werden, und zwar am äußeren Container.**
     * Die App-Shell ist `min-h-screen` und wächst mit dem Inhalt; ein `h-full`
     * läuft dagegen ins Leere. Statt der beiden Panels scrollte dann die ganze
     * Seite, und die Quelle wanderte nach oben aus dem Bild, sobald das
     * Formular lang wurde — genau das schließt die Spec aus („jeden Betrag
     * gegen die Quelle prüfen, ohne den Kontext zu wechseln").
     *
     * Nicht am Grid darunter: der trägt `flex-1`, und in einer Flex-Spalte
     * gewinnt `flex-basis: 0%` gegen ein gesetztes `height` — die Begrenzung
     * wäre dort wirkungslos geblieben (gemessen: 2123 px statt 710 px).
     *
     * Der Abzug sind Kopfzeile (3.5rem) und die Innenabstände des `main`
     * (2rem oben, 2rem unten). Erst ab `lg`, weil darunter gestapelt wird und
     * eine feste Höhe dort nur Platz wegnähme.
     */
    <div className="flex min-h-0 flex-col gap-5 lg:h-[calc(100vh-7.5rem)]">
      <div className="flex flex-col gap-4">
        <BackLink />
        <PageHeader
          title="Import prüfen"
          description="Links das Dokument, rechts die gelesenen Daten. Markierte Werte konnten nicht eindeutig gelesen werden — bitte gegen das Dokument prüfen."
        />
      </div>

      {/* Beide Panels gleichzeitig sichtbar (Spec 11): Der Nutzer prüft jeden
          Betrag gegen die Quelle, ohne den Kontext zu wechseln. Erst unterhalb
          von `lg` wird gestapelt — darunter wäre nebeneinander unlesbar.

          Die Höhe kommt vom äußeren Container (siehe dort) — hier bleibt es
          bei `flex-1`, das den Rest ausfüllt und `min-h-0`, damit die beiden
          Panels selbst scrollen dürfen statt zu wachsen. */}
      <div className="grid min-h-0 flex-1 gap-5 lg:grid-cols-2">
        {sourceUrl ? (
          <SourceViewer
            url={sourceUrl}
            fileType={job.file_type === "pdf" ? "pdf" : "markdown"}
            filename={filename}
          />
        ) : (
          <div className="border-border bg-surface-1 ring-elevated flex items-center justify-center rounded-xl border p-8">
            <p className="text-muted-foreground text-sm">
              Zu diesem Import ist keine Quelldatei hinterlegt.
            </p>
          </div>
        )}

        <ReviewForm
          jobId={job.id}
          initialValues={extractionToFormInput(extraction, profile)}
          confidence={confidence}
          smallBusiness={{
            active: profile.is_small_business,
            note: profile.small_business_note,
          }}
        />
      </div>
    </div>
  );
}

function BackLink() {
  return (
    <Link
      href="/import"
      className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1.5 text-sm transition-colors duration-100"
    >
      <ArrowLeft className="size-4" aria-hidden />
      Alle Importe
    </Link>
  );
}
