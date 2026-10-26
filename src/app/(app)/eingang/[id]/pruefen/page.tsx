import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, History } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { SourceViewer } from "@/components/import/source-viewer";
import { IncomingReviewForm } from "@/components/incoming/incoming-review-form";
import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { isExpectedSourcePath } from "@/lib/import/source";
import { getIncomingInvoice } from "@/lib/incoming/queries";
import { reviewValuesFromRows, snapshotDiff, type SnapshotChange } from "@/lib/incoming/review";
import { createClient } from "@/lib/supabase/server";
import { requireActiveOrg } from "@/lib/tenant/active-org";

/**
 * Review eines aus PDF gelesenen Eingangsbelegs (Spec 19, Task 7).
 *
 * Split-View wie in Spec 11: links das Original (pdf.js in ein Canvas, nie
 * inline im Browser-Viewer — `rules/security.md`), rechts die gelesenen
 * Felder. Darueber, sobald gespeichert wurde, der Unterschied zum
 * Schnappschuss der Extraktion.
 *
 *   nicht `pdf_llm`                     → Detailseite (XML ist das Original)
 *   `approved`/`rejected`/`exported`    → nur noch lesbar, mit Unterschied
 *   sonst                               → Split-View
 */
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Kurz: Die URL steht im HTML und gibt die Datei frei, solange sie gilt. */
const SOURCE_URL_TTL_SECONDS = 300;

const EDITABLE_STATUSES = ["extracted", "checked", "needs_review"];

export default async function EingangPruefenPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();

  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const invoice = await getIncomingInvoice(id, activeOrg.id);
  // Fremder Beleg: nicht vorhanden, nicht verboten — 404 verraet nicht, dass es ihn gibt.
  if (!invoice) notFound();
  if (invoice.source !== "pdf_llm") redirect(`/eingang/${invoice.id}`);

  const supabase = await createClient();
  const { data: job } = await supabase
    .from("import_jobs")
    .select("id, organization_id, file_type, source_path, original_filename")
    .eq("incoming_invoice_id", invoice.id)
    .eq("organization_id", activeOrg.id)
    .eq("kind", "incoming_invoice")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  let sourceUrl: string | null = null;
  if (job?.source_path && isExpectedSourcePath(job)) {
    const { data } = await supabase.storage
      .from(ARTIFACT_BUCKET)
      .createSignedUrl(job.source_path, SOURCE_URL_TTL_SECONDS);
    sourceUrl = data?.signedUrl ?? null;
  }

  const changes = snapshotDiff(invoice.source_snapshot, invoice, invoice.lines);
  const editable = EDITABLE_STATUSES.includes(invoice.status);
  const filename = job?.original_filename ?? "Quelldatei";

  return (
    // Hoehe am aeusseren Container gebunden, damit beide Panels selbst scrollen
    // und die Quelle im Bild bleibt (siehe `/import/[jobId]`).
    <div className="flex min-h-0 flex-col gap-5 lg:h-[calc(100vh-7.5rem)]">
      <div className="flex flex-col gap-4">
        <Link
          href={`/eingang/${invoice.id}`}
          className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1.5 text-sm transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <ArrowLeft className="size-4" aria-hidden />
          Zum Beleg
        </Link>
        <PageHeader
          title="Beleg prüfen"
          description={
            editable
              ? "Links das Dokument, rechts die vom lokalen Modell gelesenen Daten. Markierte Werte bitte gegen das Dokument prüfen."
              : "Der Beleg ist nicht mehr korrigierbar. Angezeigt wird, was gegenüber dem Einlesen geändert wurde."
          }
        />
      </div>

      <div className="grid min-h-0 flex-1 gap-5 lg:grid-cols-2">
        {sourceUrl ? (
          <SourceViewer url={sourceUrl} fileType="pdf" filename={filename} />
        ) : (
          <div className="border-border bg-surface-1 ring-elevated flex items-center justify-center rounded-xl border p-8">
            <p className="text-muted-foreground text-sm">Zu diesem Beleg ist keine Quelldatei abrufbar.</p>
          </div>
        )}

        <div className="flex min-h-0 flex-col gap-5">
          <Changes changes={changes} />
          {editable ? (
            <IncomingReviewForm
              invoiceId={invoice.id}
              initialValues={reviewValuesFromRows(invoice, invoice.lines)}
              confidence={invoice.field_confidence}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Der Unterschied zum Schnappschuss — Spec 19: „nach dem Speichern sichtbar". */
function Changes({ changes }: { changes: SnapshotChange[] | null }) {
  if (changes === null) {
    return (
      <p className="text-muted-foreground text-sm">
        Zu diesem Beleg gibt es keinen Schnappschuss der Extraktion — Änderungen lassen sich nicht anzeigen.
      </p>
    );
  }
  if (changes.length === 0) return null;

  return (
    <section
      aria-labelledby="changes-heading"
      className="border-border bg-surface-1 ring-elevated shrink-0 rounded-xl border p-4"
    >
      <h2 id="changes-heading" className="flex items-center gap-2 text-sm font-medium">
        <History className="text-muted-foreground size-4" aria-hidden />
        Geändert gegenüber dem Einlesen ({changes.length})
      </h2>
      <dl className="mt-3 grid max-h-48 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-x-4 gap-y-1.5 overflow-y-auto text-sm">
        <dt className="text-muted-foreground text-xs">Feld</dt>
        <dd className="text-muted-foreground text-xs">gelesen</dd>
        <dd className="text-muted-foreground text-xs">jetzt</dd>
        {changes.map((change, index) => (
          <div key={`${change.label}-${index}`} className="contents">
            <dt className="truncate" title={change.label}>{change.label}</dt>
            <dd className="text-muted-foreground truncate tabular-nums line-through decoration-1" title={change.before}>
              {change.before}
            </dd>
            <dd className="truncate tabular-nums" title={change.after}>{change.after}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
