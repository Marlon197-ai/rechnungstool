import Link from "next/link";
import { FileUp } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { Dropzone } from "@/components/import/dropzone";
import { JobUpdates } from "@/components/import/job-updates";
import { ImportStatus, isImportRunning } from "@/components/import/import-status";
import { FILE_TYPE_LABEL } from "@/lib/import/source";
import { formatDateTime } from "@/lib/invoice/format";
import { getRealtimeAccessToken } from "@/lib/supabase/access-token";
import { createClient } from "@/lib/supabase/server";
import { requireActiveOrg } from "@/lib/tenant/active-org";

/**
 * Import-Uebersicht (Spec 11): Dropzone plus Liste mit Live-Status.
 *
 * Die Liste ist eine Server Component und holt ihre Daten unter RLS. Aktuell
 * gehalten wird sie von `JobUpdates` — Realtime meldet nur, *dass* sich etwas
 * bewegt hat, nachgeladen wird server-seitig (siehe `use-job-updates.ts`).
 */
export const dynamic = "force-dynamic";

export default async function ImportPage() {
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const supabase = await createClient();

  // Zusaetzlich zur RLS explizit auf den Mandanten filtern (Defense in Depth).
  const { data: jobs } = await supabase
    .from("import_jobs")
    .select("id, status, file_type, original_filename, error_text, created_at, invoice_id")
    .eq("organization_id", activeOrg.id)
    // Eingangsbelege stehen unter `/eingang` (guidelines 027).
    .eq("kind", "outgoing_draft")
    .order("created_at", { ascending: false })
    .limit(25);

  const rows = jobs ?? [];
  const running = rows.some((job) => isImportRunning(job.status));

  // Nur laden, wenn es etwas zu beobachten gibt: Ohne Jobs braucht niemand
  // einen WebSocket, und das Token soll nicht ohne Anlass in der Seite stehen.
  const accessToken = rows.length > 0 ? await getRealtimeAccessToken() : null;

  return (
    <div className="flex flex-col gap-6">
      <JobUpdates accessToken={accessToken} organizationId={activeOrg.id} active={running} />

      <PageHeader
        title="Import"
        description="Aus einer PDF- oder Markdown-Datei Rechnungsdaten auslesen. Eine Rechnung entsteht daraus erst nach Ihrer Prüfung."
      />

      <Dropzone />

      {rows.length === 0 ? (
        <EmptyState
          icon={FileUp}
          title="Noch nichts importiert"
          description="Laden Sie eine PDF-Rechnung oder eine ausgefüllte Markdown-Vorlage hoch. Die ausgelesenen Daten werden Ihnen zur Prüfung vorgelegt."
          action={null}
        />
      ) : (
        <div className="border-border bg-surface-1 ring-elevated overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[40rem] text-sm">
            <thead className="text-muted-foreground border-border border-b text-left">
              <tr>
                <th className="px-4 py-2.5 font-medium">Datei</th>
                <th className="px-4 py-2.5 font-medium">Typ</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Hochgeladen</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {rows.map((job) => (
                <tr key={job.id} className="border-border/60 border-b last:border-0">
                  <td className="px-4 py-2.5">
                    <span className="font-medium">{job.original_filename ?? "Quelldatei"}</span>
                    {job.error_text && (
                      <p className="text-destructive mt-1 text-xs">{job.error_text}</p>
                    )}
                  </td>
                  <td className="text-muted-foreground px-4 py-2.5">
                    {job.file_type ? FILE_TYPE_LABEL[job.file_type] : "—"}
                  </td>
                  <td className="px-4 py-2.5">
                    <ImportStatus status={job.status} />
                  </td>
                  <td className="text-muted-foreground px-4 py-2.5 tabular-nums">
                    {formatDateTime(job.created_at)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {/* Ein uebernommener Job fuehrt zur Rechnung, alles andere
                        ins Review — dort steht je nach Status Fortschritt,
                        Fehler oder die Split-View. */}
                    <Link
                      href={
                        job.status === "confirmed" && job.invoice_id
                          ? `/rechnungen/${job.invoice_id}`
                          : `/import/${job.id}`
                      }
                      className="text-muted-foreground hover:text-foreground text-sm underline-offset-2 transition-colors duration-100 hover:underline"
                    >
                      {job.status === "confirmed"
                        ? "Zur Rechnung"
                        : job.status === "extracted"
                          ? "Prüfen"
                          : "Öffnen"}
                    </Link>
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
