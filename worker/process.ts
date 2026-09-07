import type { SupabaseClient } from "@supabase/supabase-js";

import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { logImportEvent } from "@/lib/import/log";
import { isExpectedSourcePath } from "@/lib/import/source";
import { extractInvoice, extractOptionsFromEnv } from "@/lib/llm/extract";
import { OllamaUnreachableError, type OllamaConfig } from "@/lib/llm/ollama-client";
import type { Database, Tables } from "@/lib/supabase/types";

import { renderPdfPages, RenderError } from "./render";
import type { WorkerEnv } from "./env";

/**
 * Ein Job, von der Lease bis zum Ergebnis.
 *
 * Die Mandantentrennung ist hier **Code und nicht RLS** — der Worker faehrt mit
 * dem Service-Role-Key und wird von keiner Policy gebremst (siehe `env.ts`).
 * Deshalb traegt jeder Schreibzugriff in dieser Datei zusaetzlich zum
 * Primaerschluessel einen `organization_id`-Filter: Wenn irgendwo eine falsche
 * id durchrutscht, trifft das Update **null** Zeilen statt einer fremden.
 */

type Job = Tables<"import_jobs">;

export type ProcessOutcome = "extracted" | "failed" | "deferred" | "skipped";

/**
 * Versucht den Job zu holen und zu verarbeiten.
 *
 * `skipped` heisst: Ein anderer Worker war schneller, oder der Job ist nicht
 * (mehr) claimbar. Das ist der Normalfall im Wettlauf und kein Fehler.
 */
export async function claimAndProcess(
  supabase: SupabaseClient<Database>,
  env: WorkerEnv,
  ollama: OllamaConfig,
  jobId: string,
): Promise<ProcessOutcome> {
  const { data: claimed, error } = await supabase.rpc("claim_import_job", {
    p_job_id: jobId,
    p_worker: env.workerId,
    p_lease_seconds: env.leaseSeconds,
  });

  if (error) {
    logImportEvent({ event: "claim_missed", jobId });
    return "skipped";
  }

  // Die Funktion liefert eine leere Zeile, wenn nichts zu holen war.
  const job = claimed as Job | null;

  if (!job?.id) {
    logImportEvent({ event: "claim_missed", jobId });
    return "skipped";
  }

  logImportEvent({
    event: "claimed",
    organizationId: job.organization_id,
    jobId: job.id,
    fileType: "pdf",
  });

  return processJob(supabase, ollama, job);
}

async function processJob(
  supabase: SupabaseClient<Database>,
  ollama: OllamaConfig,
  job: Job,
): Promise<ProcessOutcome> {
  const startedAt = Date.now();

  if (!job.source_path) {
    return fail(supabase, job, "Zu diesem Import fehlt die Quelldatei.", "storage_unreadable");
  }

  // Befund S1 (Review 29.08.2026): Der Pfad steht in einer Spalte, die der
  // Nutzer selbst schreiben kann — dieser Client aber faehrt mit dem
  // Service-Role-Key und kennt keine Storage-Policy. Ein umgebogener Pfad waere
  // damit ein Lesezugriff ueber die Mandantengrenze. Der Pfad wird deshalb
  // nachgerechnet, nicht geglaubt.
  if (!isExpectedSourcePath(job)) {
    return fail(
      supabase,
      job,
      "Der hinterlegte Pfad der Quelldatei gehoert nicht zu diesem Import.",
      "path_unexpected",
    );
  }

  const { data: file, error: downloadError } = await supabase.storage
    .from(ARTIFACT_BUCKET)
    .download(job.source_path);

  if (downloadError || !file) {
    return fail(supabase, job, "Die Quelldatei ist nicht lesbar.", "storage_unreadable");
  }

  let images: string[];

  try {
    images = await renderPdfPages(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    return fail(
      supabase,
      job,
      "Das PDF liess sich nicht in Seiten umwandeln. Ist die Datei vollstaendig?",
      "render_failed",
    );
  }

  logImportEvent({
    event: "stage_started",
    organizationId: job.organization_id,
    jobId: job.id,
    fileType: "pdf",
    model: ollama.model,
  });

  try {
    const outcome = await extractInvoice(
      ollama,
      images,
      extractOptionsFromEnv(),
      ({ pass, attempt }) =>
        logImportEvent({
          event: attempt === 0 ? "extraction_pass" : "extraction_retry",
          organizationId: job.organization_id,
          jobId: job.id,
          model: ollama.model,
          attempt: pass,
        }),
    );

    if (!outcome.ok) {
      logImportEvent({
        event: "stage_failed",
        organizationId: job.organization_id,
        jobId: job.id,
        model: ollama.model,
        reason: outcome.reason === "schema_invalid" ? "schema_invalid" : "retries_exhausted",
        durationMs: Date.now() - startedAt,
        promptTokens: outcome.metrics.promptTokens,
        responseTokens: outcome.metrics.responseTokens,
      });

      return fail(
        supabase,
        job,
        "Aus diesem Dokument liessen sich keine verwertbaren Rechnungsdaten lesen.",
        "retries_exhausted",
      );
    }

    const { error: writeError } = await supabase
      .from("import_jobs")
      .update({
        status: "extracted",
        extraction_result: outcome.result,
        field_confidence: outcome.confidence,
        error_text: null,
      })
      .eq("id", job.id)
      .eq("organization_id", job.organization_id);

    if (writeError) {
      // Nicht auf `failed` setzen: Das Ergebnis ist gueltig, nur der Weg in die
      // Datenbank hat gehakt. Die Lease laeuft ab und ein spaeterer Lauf holt
      // den Job erneut — ein Fehlschlag stuende dem im Weg.
      logImportEvent({
        event: "stage_failed",
        organizationId: job.organization_id,
        jobId: job.id,
        reason: "storage_unreadable",
      });
      return "deferred";
    }

    logImportEvent({
      event: "stage_succeeded",
      organizationId: job.organization_id,
      jobId: job.id,
      fileType: "pdf",
      model: ollama.model,
      durationMs: Date.now() - startedAt,
      promptTokens: outcome.metrics.promptTokens,
      responseTokens: outcome.metrics.responseTokens,
    });

    return "extracted";
  } catch (error) {
    if (!(error instanceof OllamaUnreachableError)) throw error;

    // **Kein `failed`.** Ein nicht laufendes Ollama ist ein Betriebszustand,
    // kein Mangel am Dokument des Nutzers. Der Job faellt ueber die ablaufende
    // Lease von selbst zurueck in `uploaded`, sobald wieder jemand aufraeumt.
    logImportEvent({
      event: "stage_failed",
      organizationId: job.organization_id,
      jobId: job.id,
      reason: "model_unreachable",
      durationMs: Date.now() - startedAt,
    });

    await release(supabase, job);
    return "deferred";
  }
}

/**
 * Job als gescheitert festhalten.
 *
 * Alle Texte, die hier ankommen, sind feste Saetze aus diesem Modul — der
 * PDF-Pfad zitiert das Dokument nie. Das ist eine Eigenschaft **dieses
 * Pfades**, nicht der Spalte: Der Markdown-Pfad in `lib/import/stage.ts`
 * schreibt sehr wohl einen Ausschnitt der Quellzeile in `error_text` (Befund S6
 * aus dem Spec-11-Review). Das PII-Inventar aus Spec 14 fuehrt die Spalte
 * deshalb korrekt als „kann Dateiinhalt widerspiegeln, hart loeschen".
 */
async function fail(
  supabase: SupabaseClient<Database>,
  job: Job,
  text: string,
  reason: Parameters<typeof logImportEvent>[0]["reason"],
): Promise<ProcessOutcome> {
  logImportEvent({
    event: "stage_failed",
    organizationId: job.organization_id,
    jobId: job.id,
    fileType: "pdf",
    reason,
  });

  await supabase
    .from("import_jobs")
    .update({ status: "failed", error_text: text })
    .eq("id", job.id)
    .eq("organization_id", job.organization_id);

  return "failed";
}

/** Lease sofort zurueckgeben, statt sie ablaufen zu lassen. */
async function release(supabase: SupabaseClient<Database>, job: Job): Promise<void> {
  await supabase
    .from("import_jobs")
    .update({ status: "uploaded", claimed_by: null, claimed_at: null })
    .eq("id", job.id)
    .eq("organization_id", job.organization_id);
}
