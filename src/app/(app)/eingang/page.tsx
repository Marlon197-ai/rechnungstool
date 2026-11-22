import Link from "next/link";
import { Inbox } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { Dropzone } from "@/components/import/dropzone";
import { JobUpdates } from "@/components/import/job-updates";
import { RetryButton } from "@/components/import/retry-button";
import { IncomingStatus } from "@/components/incoming/incoming-status";
import { formatDate, formatDateTime, formatEuro } from "@/lib/invoice/format";
import { parseIncomingFilter } from "@/lib/incoming/filter";
import { listIncomingInvoices, listOpenIncomingUploads } from "@/lib/incoming/queries";
import { INCOMING_STATUS_LABEL } from "@/lib/incoming/labels";
import { INCOMING_STATUSES } from "@/lib/incoming/schema";
import { getRealtimeAccessToken } from "@/lib/supabase/access-token";
import { requireActiveOrg } from "@/lib/tenant/active-org";

/**
 * Rechnungseingang (Spec 18/20): Upload, offene Uploads und die Liste der
 * Belege mit Filter nach Status und „hat Fehlerbefunde". Freigabe und
 * Ablehnung stehen auf der Detailseite.
 *
 * Der Betrag ist der **gelieferte** (BT-112), nicht ein nachgerechneter: Kein
 * Code dieser Seite rechnet. Die Rechenprobe ist Sache der Pruefstufe (20).
 */
export const dynamic = "force-dynamic";

export default async function EingangPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const filter = parseIncomingFilter(await searchParams);
  const filtered = filter.status !== null || filter.withErrors || filter.waiting;

  const [invoices, uploads] = await Promise.all([
    listIncomingInvoices(activeOrg.id, filter),
    listOpenIncomingUploads(activeOrg.id),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Eingang"
        description="Eingehende Rechnungen einlesen und prüfen. E-Rechnungen (XRechnung, ZUGFeRD) werden ohne KI gelesen und gegen den KoSIT-Prüfdienst validiert; eine PDF ohne eingebettete E-Rechnung liest ein lokales Modell, und Sie bestätigen die Werte im Review."
        action={
          <div className="flex flex-wrap gap-2">
            <Link
              href="/eingang/bestellungen"
              className="border-border hover:border-border-hover bg-surface-1 inline-flex items-center rounded-lg border px-3 py-1.5 text-sm transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Bestellungen
            </Link>
            <Link
              href="/eingang/export"
              className="border-border hover:border-border-hover bg-surface-1 inline-flex items-center rounded-lg border px-3 py-1.5 text-sm transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              DATEV-Export
            </Link>
          </div>
        }
      />

      <Dropzone variant="incoming" />

      {/* Spec 19: Der Worker arbeitet ausserhalb dieses Requests — die Liste
          aktualisiert sich, sobald sich ein Job bewegt (Realtime, mit ruhigem
          Fallback-Takt solange einer laeuft). */}
      <JobUpdates
        accessToken={await getRealtimeAccessToken()}
        organizationId={activeOrg.id}
        active={uploads.some((upload) => upload.status === "uploaded" || upload.status === "extracting" || upload.status === "parsing")}
      />

      {uploads.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="uploads-heading">
          <h2 id="uploads-heading" className="text-sm font-medium">
            Uploads ohne Beleg
          </h2>
          <ul className="border-border bg-surface-1 ring-elevated divide-border/60 flex flex-col divide-y rounded-xl border">
            {uploads.map((upload) => (
              <li key={upload.id} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5 text-sm">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium">{upload.original_filename ?? "Quelldatei"}</span>
                  {upload.error_text ? (
                    <span className="text-destructive text-xs">
                      {upload.error_text}
                      {upload.error_code ? (
                        <code className="text-muted-foreground ml-1.5 font-mono">{upload.error_code}</code>
                      ) : null}
                    </span>
                  ) : upload.worker_route === "full" ? (
                    <span className="text-muted-foreground text-xs">
                      {upload.status === "extracting"
                        ? "Das lokale Modell liest die PDF …"
                        : "Keine E-Rechnung eingebettet — wartet auf das lokale Modell …"}
                    </span>
                  ) : (
                    <span className="text-muted-foreground text-xs">Wird verarbeitet …</span>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  {upload.status === "failed" && upload.worker_route === "full" && (
                    <RetryButton jobId={upload.id} endpoint="/api/incoming" />
                  )}
                  <span className="text-muted-foreground tabular-nums">{formatDateTime(upload.created_at)}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* GET-Formular statt Client-Zustand: Der Filter steht in der URL und ist
          teilbar, und die Seite bleibt eine Server Component. */}
      <form method="get" className="flex flex-wrap items-end gap-3 text-sm" aria-label="Filter">
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs">Status</span>
          <select
            name="status"
            defaultValue={filter.status ?? ""}
            className="border-border bg-surface-1 hover:border-border-hover h-8 rounded-lg border px-2 transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <option value="">Alle</option>
            {INCOMING_STATUSES.map((status) => (
              <option key={status} value={status}>
                {INCOMING_STATUS_LABEL[status]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex h-8 items-center gap-2">
          <input type="checkbox" name="wartet" value="1" defaultChecked={filter.waiting} className="accent-primary" />
          wartet auf Prüfung
        </label>
        <label className="flex h-8 items-center gap-2">
          <input type="checkbox" name="fehler" value="1" defaultChecked={filter.withErrors} className="accent-primary" />
          nur mit Fehlerbefunden
        </label>
        <button
          type="submit"
          className="border-border bg-surface-1 hover:border-border-hover h-8 rounded-lg border px-3 transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          Anwenden
        </button>
        {filtered && (
          <Link href="/eingang" className="text-muted-foreground hover:text-foreground h-8 leading-8 underline-offset-2 hover:underline">
            Zurücksetzen
          </Link>
        )}
      </form>

      {invoices.length === 0 && filtered ? (
        <EmptyState
          icon={Inbox}
          title="Keine Belege zu diesem Filter"
          description="Mit den gewählten Filtern gibt es keinen Eingangsbeleg."
          action={
            <Link href="/eingang" className="text-sm underline underline-offset-2 hover:no-underline">
              Filter zurücksetzen
            </Link>
          }
        />
      ) : invoices.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title="Noch keine Eingangsrechnung"
          description="Laden Sie eine XRechnung (XML) oder eine ZUGFeRD-/Factur-X-PDF hoch. Lieferant, Positionen und Beträge werden ausgelesen und geprüft."
          action={null}
        />
      ) : (
        <div className="border-border bg-surface-1 ring-elevated overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[44rem] text-sm">
            <thead className="text-muted-foreground border-border border-b text-left">
              <tr>
                <th className="px-4 py-2.5 font-medium">Lieferant</th>
                <th className="px-4 py-2.5 font-medium">Rechnungsnr.</th>
                <th className="px-4 py-2.5 font-medium">Datum</th>
                <th className="px-4 py-2.5 text-right font-medium">Brutto (geliefert)</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 text-right font-medium">Befunde</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((invoice) => (
                <tr
                  key={invoice.id}
                  className="border-border/60 hover:bg-surface-2 border-b transition-colors duration-100 last:border-0"
                >
                  <td className="px-4 py-2.5">
                    <Link
                      href={`/eingang/${invoice.id}`}
                      className="font-medium underline-offset-2 hover:underline focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
                    >
                      {invoice.supplierName ?? "Unbekannter Lieferant"}
                    </Link>
                    {invoice.fromFolder && (
                      <span
                        className="border-border text-muted-foreground ml-2 inline-flex items-center rounded-md border px-1.5 py-0.5 align-middle text-xs"
                        title="Aus dem überwachten Ordner eingegangen"
                      >
                        Ordner
                      </span>
                    )}
                  </td>
                  <td className="text-muted-foreground px-4 py-2.5">{invoice.externalNumber ?? "—"}</td>
                  <td className="text-muted-foreground px-4 py-2.5 tabular-nums">
                    {invoice.issueDate ? formatDate(invoice.issueDate) : "—"}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {invoice.grandTotal === null ? "—" : formatEuro(String(invoice.grandTotal))}
                  </td>
                  <td className="px-4 py-2.5">
                    <IncomingStatus status={invoice.status} />
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {invoice.findingCount === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <span className={invoice.errorCount > 0 ? "text-destructive" : undefined}>
                        {invoice.findingCount}
                        {invoice.errorCount > 0 ? ` (${invoice.errorCount} Fehler)` : ""}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
