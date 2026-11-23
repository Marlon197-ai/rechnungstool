import type { SupabaseClient } from "@supabase/supabase-js";

import { logImportEvent } from "@/lib/import/log";
import { advanceIncomingJob, validateIncomingInvoice } from "@/lib/incoming/stage";
import type { Database } from "@/lib/supabase/types";

/**
 * Der Worker treibt Ordner-Jobs bis zum Ende (Spec 25, guidelines 037, P. 3).
 *
 * Hochgeladene Jobs treibt das Frontend Stufe fuer Stufe an; ein Ordner-Beleg
 * hat kein offenes Browserfenster. Deshalb faehrt der Worker dieselben Stufen
 * selbst — mit seinem Service-Client, der **RLS umgeht**. Jede Abfrage filtert
 * daher auf `organization_id` (hier und in `stage.ts`).
 *
 *   angelegt → Stufe 1 (lesen, ggf. Route zum Worker)
 *            → [Worker-Extraktion, `process.ts`]
 *            → Stufe 2 (KoSIT + Pruefstufe) → checked | needs_review
 *
 * Freigegeben oder gebucht wird nichts: Der Beleg wartet auf den Menschen.
 *
 * **Review Spec 25, M1:** Fuer geschaetzte Belege (`pdf_llm`) ist die Pruefstufe
 * hier **kein** Review. Die Freigabe verlangt in der Datenbank den Nachweis
 * `reviewed_at`, den allein `save_incoming_review` setzt — also ein Mensch, der
 * die gelesenen Werte mit dem Original verglichen und bestaetigt hat. Die
 * Pruefstufe laeuft trotzdem frueh, damit die Befunde im Review schon da sind.
 *
 * Idempotent und wiederholbar — auch fuer den Aufraeum-Lauf nach einem
 * Neustart. Nur Jobs mit `origin = 'folder'` werden angefasst.
 */

type Supabase = SupabaseClient<Database>;

/** Stufen, die eine Runde hoechstens braucht (Stufe 1, Stufe 2) — plus Luft. */
const MAX_STEPS = 4;

export async function driveFolderJob(supabase: Supabase, jobId: string, organizationId: string): Promise<void> {
  for (let step = 0; step < MAX_STEPS; step++) {
    const { data: job } = await supabase
      .from("import_jobs")
      .select("*")
      .eq("id", jobId)
      .eq("organization_id", organizationId)
      .eq("kind", "incoming_invoice")
      .eq("origin", "folder")
      .maybeSingle();

    if (!job || job.status === "failed") return;

    if (job.status === "extracted" && job.incoming_invoice_id) {
      const { data: invoice } = await supabase
        .from("incoming_invoices")
        .select("id, validated_at")
        .eq("id", job.incoming_invoice_id)
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (!invoice || invoice.validated_at) return;

      // Direkt Stufe 2, auch fuer geschaetzte Belege (`pdf_llm`): Die
      // Pruefstufe legt die Befunde vor dem Review ab. Freigeben laesst sich
      // ein `pdf_llm`-Beleg trotzdem erst nach dem Review (M1, DB-Guard).
      const checked = await validateIncomingInvoice(supabase, invoice.id, organizationId);
      if (checked.code) {
        logImportEvent({
          event: "stage_failed",
          kind: "incoming_invoice",
          organizationId,
          jobId,
          errorCode: checked.code,
        });
      }
      return;
    }

    // Beim Worker (Route gesetzt, Beleg fehlt): Er claimt ueber Realtime bzw.
    // seinen Aufraeum-Lauf und ruft danach diese Funktion erneut.
    if (job.worker_route === "full" && !job.incoming_invoice_id) return;

    const outcome = await advanceIncomingJob(supabase, job, organizationId);
    if (outcome.status === "failed") return;
    // Weiter nur, wenn die Stufe etwas bewegt hat.
    if (outcome.status === job.status && outcome.next === null) return;
  }
}

/** Ordner-Jobs, die ein Neustart oder ein Fehler auf halbem Weg liegen liess. */
export async function resumeFolderJobs(supabase: Supabase, organizationIds: string[]): Promise<number> {
  if (organizationIds.length === 0) return 0;

  const staleBefore = new Date(Date.now() - 60_000).toISOString();

  // Zwei Fenster statt einem (Nebenbefund Review Spec 25): Ein fertiger Job
  // bleibt auf `extracted`. Im gemeinsamen Fenster der 20 aeltesten bestand es
  // ab 20 Ordner-Belegen nur noch aus erledigten Jobs, und ein spaeter
  // liegengebliebener kam nie mehr dran. Erledigt heisst: Beleg geprueft.
  const { data: early } = await supabase
    .from("import_jobs")
    .select("id, organization_id")
    .eq("kind", "incoming_invoice")
    .eq("origin", "folder")
    .in("organization_id", organizationIds)
    .in("status", ["uploaded", "parsing"])
    .not("source_path", "is", null)
    .lt("created_at", staleBefore)
    .order("created_at", { ascending: true })
    .limit(20);

  const { data: unchecked } = await supabase
    .from("import_jobs")
    .select("id, organization_id, incoming_invoices!import_jobs_incoming_invoice_id_fkey!inner(validated_at)")
    .eq("kind", "incoming_invoice")
    .eq("origin", "folder")
    .in("organization_id", organizationIds)
    .eq("status", "extracted")
    .is("incoming_invoices.validated_at", null)
    .lt("created_at", staleBefore)
    .order("created_at", { ascending: true })
    .limit(20);

  const jobs = [...(early ?? []), ...(unchecked ?? [])];
  for (const job of jobs) {
    await driveFolderJob(supabase, job.id, job.organization_id);
  }
  return jobs.length;
}
