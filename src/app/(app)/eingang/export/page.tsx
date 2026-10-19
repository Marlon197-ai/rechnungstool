import Link from "next/link";
import { ArrowLeft, FileArchive } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { DatevExportForm, type ExportRow } from "@/components/datev/datev-export-form";
import { ManualBookingForm } from "@/components/datev/manual-booking-form";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatDateTime, formatEuro, formatRate } from "@/lib/invoice/format";
import { DATEV_EXCLUSION_TEXT } from "@/lib/incoming/labels";
import { EXTF_WRITER } from "@/lib/incoming/datev/extf";
import { previewExport } from "@/lib/incoming/datev/preview";
import { getDatevSettings, listDatevExports, loadExportCandidates, MAX_EXPORT_INVOICES } from "@/lib/incoming/datev/queries";
import { exportReleased, FORMAT_UNAVAILABLE_MESSAGE } from "@/lib/incoming/datev/run";
import { TAX_KEY_TABLE } from "@/lib/incoming/datev/tax-keys";
import { requireActiveOrg } from "@/lib/tenant/active-org";

/**
 * DATEV-Export (Spec 22): Vorschau der exportierbaren Belege mit Summen je
 * Steuersatz, ausgeschlossene Belege mit Grund, Bestaetigung und die Liste
 * vergangener Laeufe mit Download.
 */
export const dynamic = "force-dynamic";

const linkClass =
  "underline underline-offset-2 hover:text-foreground focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2";

export default async function DatevExportPage() {
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const supabase = await createClient();
  const [settings, candidates, runs] = await Promise.all([
    getDatevSettings(supabase, activeOrg.id),
    loadExportCandidates(supabase, activeOrg.id),
    listDatevExports(activeOrg.id),
  ]);

  const context = { chart: settings?.chartOfAccounts ?? "SKR03", taxKeys: TAX_KEY_TABLE } as const;
  const all = previewExport((candidates ?? []).map((c) => c.input), context);
  // Ein Lauf umfasst hoechstens MAX_EXPORT_INVOICES Belege. Summen und Auswahl
  // zeigen genau diesen naechsten Lauf; der Rest wird ausdruecklich genannt
  // statt still abgeschnitten (Review Spec 22, L4).
  const preview = {
    ...previewExport(all.exportable.slice(0, MAX_EXPORT_INVOICES).map((e) => e.input), context),
    excluded: all.excluded,
  };
  const deferred = Math.max(0, all.exportable.length - MAX_EXPORT_INVOICES);

  const formatMissing = !exportReleased(EXTF_WRITER, TAX_KEY_TABLE);
  const blocked = !settings
    ? "Gesperrt: DATEV-Einstellungen fehlen."
    : formatMissing
      ? "Gesperrt: DATEV-Format noch nicht freigegeben."
      : null;

  const rows: ExportRow[] = preview.exportable.map((e) => ({
    id: e.input.invoiceId,
    number: e.input.externalNumber ?? "ohne Nummer",
    supplier: e.input.supplierName ?? "—",
    date: e.input.issueDate ? formatDate(e.input.issueDate) : "—",
    gross: formatEuro(e.grossTotal),
  }));

  return (
    <div className="flex flex-col gap-6">
      <Link
        href="/eingang"
        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 self-start text-sm transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <ArrowLeft className="size-4" aria-hidden />
        Eingang
      </Link>

      <PageHeader
        title="DATEV-Export"
        description="Freigegebene Eingangsrechnungen als DATEV-Paket: Buchungsstapel plus Belegdateien. Exportierte Belege sind danach unveränderbar."
      />

      {!settings ? (
        <p role="status" className="border-border bg-surface-1 rounded-xl border p-4 text-sm">
          Der Export ist gesperrt, bis die{" "}
          <Link href="/stammdaten/datev" className={linkClass}>
            DATEV-Einstellungen
          </Link>{" "}
          vollständig hinterlegt sind.
        </p>
      ) : null}
      {formatMissing ? (
        <p role="status" className="border-border bg-surface-1 rounded-xl border p-4 text-sm">
          {FORMAT_UNAVAILABLE_MESSAGE} Die Vorschau zeigt trotzdem, welche Belege bereitstehen und was noch fehlt.
        </p>
      ) : null}
      {candidates === null ? (
        <p role="alert" className="text-destructive text-sm">
          Die freigegebenen Belege ließen sich nicht laden.
        </p>
      ) : null}

      <section className="border-border bg-surface-1 ring-elevated flex flex-col gap-4 rounded-xl border p-5" aria-labelledby="preview-heading">
        <h2 id="preview-heading" className="text-sm font-medium">
          Vorschau
        </h2>

        {preview.exportable.length === 0 && preview.excluded.length === 0 ? (
          <EmptyState
            icon={FileArchive}
            title="Keine freigegebenen Belege"
            description="Sobald Eingangsrechnungen freigegeben sind, erscheinen sie hier zum Export."
            action={null}
          />
        ) : null}

        {preview.totalsByRate.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h3 className="text-muted-foreground text-xs font-medium">Summen je Steuersatz</h3>
            <div className="border-border overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[28rem] text-sm">
                <thead className="text-muted-foreground border-border border-b text-left">
                  <tr>
                    <th className="px-3 py-2 font-medium">Kategorie / Satz</th>
                    <th className="px-3 py-2 text-right font-medium">Netto</th>
                    <th className="px-3 py-2 text-right font-medium">Steuer</th>
                    <th className="px-3 py-2 text-right font-medium">Brutto</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.totalsByRate.map((t) => (
                    <tr key={`${t.category}-${t.rate}`} className="border-border/60 border-b last:border-0">
                      <td className="px-3 py-2">
                        {t.category} · {formatRate(t.rate)}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatEuro(t.basis)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatEuro(t.tax)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatEuro(t.gross)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-muted-foreground text-xs">Gutschriften mindern die Summen.</p>
          </div>
        ) : null}

        {rows.length > 0 ? <DatevExportForm rows={rows} blocked={blocked} /> : null}
        {deferred > 0 ? (
          <p className="text-muted-foreground text-sm">
            {deferred} weitere exportierbare Belege folgen im nächsten Lauf (höchstens {MAX_EXPORT_INVOICES} je Lauf).
          </p>
        ) : null}

        {preview.excluded.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h3 className="text-muted-foreground text-xs font-medium">
              Nicht exportierbar ({preview.excluded.length})
            </h3>
            <ul className="divide-border/60 flex flex-col divide-y text-sm">
              {preview.excluded.map((e) => (
                <li key={e.input.invoiceId} className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
                  <Link href={`/eingang/${e.input.invoiceId}`} className={linkClass}>
                    {e.input.externalNumber ?? "ohne Nummer"} · {e.input.supplierName ?? "—"}
                  </Link>
                  <span className="text-muted-foreground text-xs">{DATEV_EXCLUSION_TEXT[e.reason] ?? e.reason}</span>
                  <div className="w-full">
                    <ManualBookingForm invoiceId={e.input.invoiceId} />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <section className="border-border bg-surface-1 ring-elevated flex flex-col gap-3 rounded-xl border p-5" aria-labelledby="runs-heading">
        <h2 id="runs-heading" className="text-sm font-medium">
          Bisherige Läufe
        </h2>
        {runs.length === 0 ? (
          <p className="text-muted-foreground text-sm">Noch kein Exportlauf.</p>
        ) : (
          <ul className="divide-border/60 flex flex-col divide-y text-sm">
            {runs.map((run) => (
              <li key={run.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 first:pt-0 last:pb-0">
                <span className="tabular-nums">
                  {formatDateTime(run.createdAt)} · {run.itemCount} Belege · {formatEuro(run.grossTotal)}
                </span>
                <a href={`/api/incoming/datev-export/${run.id}`} className={linkClass}>
                  Paket herunterladen
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
