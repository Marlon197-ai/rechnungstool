import { createClient } from "@/lib/supabase/server";
import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { ruleConfidence } from "@/lib/import/confidence";
import { logImportEvent } from "@/lib/import/log";
import { parseMarkdownInvoice } from "@/lib/import/markdown/parse";
import { isExpectedSourcePath } from "@/lib/import/source";
import type { Tables } from "@/lib/supabase/types";

/**
 * Die Vercel-Stufe der Pipeline (guidelines 003: **eine Stufe pro Request**).
 *
 * Zustaendig ist sie nur fuer Markdown. Der PDF-Pfad laeuft ueber den lokalen
 * Worker (008) und wird hier ausdruecklich **nicht** angestossen — eine
 * Vercel-Function kann `localhost:11434` beim Nutzer nicht erreichen. Was sie
 * fuer ein PDF tun kann, ist den Job wieder freizugeben, damit der Worker ihn
 * erneut zieht; mehr waere eine Illusion von Fortschritt.
 */

export type ImportJob = Tables<"import_jobs">;

export type AdvanceOutcome = {
  status: ImportJob["status"];
  /** Klartext fuer die Oberflaeche. Bei Erfolg leer. */
  error: string | null;
  /** Zeile der Template-Abweichung, falls es eine gab. */
  errorLine?: number | null;
  templatePath?: string;
};

/**
 * Zustaende, aus denen die Markdown-Stufe (erneut) starten darf.
 *
 * `parsing` steht bewusst dabei: Bricht die Stufe zwischen dem Statuswechsel
 * und dem Ergebnis ab, bliebe der Job sonst fuer immer in `parsing` stehen.
 * Ein erneuter Aufruf soll ihn zu Ende bringen, nicht abweisen.
 */
const RESTARTABLE: ReadonlyArray<ImportJob["status"]> = ["uploaded", "parsing", "failed"];

/**
 * Fuehrt den Job eine Stufe weiter.
 *
 * **Idempotent** (`rules/security.md`): Ein zweiter Aufruf auf einem bereits
 * fertigen Job arbeitet nicht erneut, sondern meldet denselben Endzustand. Ein
 * zweiter Aufruf auf einem haengengebliebenen Job wiederholt die Stufe und
 * **ueberschreibt** ihr Ergebnis — es entsteht in keinem Fall ein zweiter
 * Datensatz.
 */
export async function advanceImportJob(
  job: ImportJob,
  organizationId: string,
): Promise<AdvanceOutcome> {
  if (job.status === "extracted" || job.status === "confirmed") {
    return { status: job.status, error: null };
  }

  if (job.file_type === "pdf") {
    return advancePdf(job, organizationId);
  }

  if (job.file_type !== "markdown") {
    return { status: job.status, error: "Zu diesem Import ist kein Dateityp hinterlegt." };
  }

  if (!RESTARTABLE.includes(job.status)) {
    return { status: job.status, error: null };
  }

  return advanceMarkdown(job, organizationId);
}

/**
 * PDF: Der Worker ist zustaendig, hier wird nur aufgeraeumt.
 *
 * Ein gescheiterter Job faellt auf `uploaded` zurueck und ist damit fuer den
 * Worker wieder sichtbar. `extracting` bleibt unangetastet — dort haelt gerade
 * jemand die Lease, und die laeuft von selbst ab (008).
 */
async function advancePdf(job: ImportJob, organizationId: string): Promise<AdvanceOutcome> {
  if (job.status !== "failed") {
    return { status: job.status, error: null };
  }

  const supabase = await createClient();

  // Seit Review B3 der einzige Weg zurueck nach `uploaded`: Die RPC zaehlt den
  // Neustart und laesst hoechstens drei zu. Ein direktes UPDATE weist die
  // Datenbank fuer Nutzer ab — sonst liesse sich die Pipeline per PostgREST an
  // das Rate-Limit (`advance`) vorbei beliebig oft anstossen.
  const { data: result, error } = await supabase.rpc("restart_import_job", { p_job_id: job.id });

  if (error) {
    return { status: job.status, error: "Der Import konnte nicht neu gestartet werden." };
  }

  if (result === "limit") {
    return {
      status: job.status,
      error: "Dieser Import ist mehrfach gescheitert. Bitte die Datei prüfen und neu hochladen.",
    };
  }

  if (result !== "restarted") {
    return { status: job.status, error: null };
  }

  logImportEvent({ event: "stage_started", organizationId, jobId: job.id, fileType: "pdf" });
  return { status: "uploaded", error: null };
}

async function advanceMarkdown(
  job: ImportJob,
  organizationId: string,
): Promise<AdvanceOutcome> {
  const supabase = await createClient();
  const startedAt = Date.now();

  if (!job.source_path) {
    return failJob(job.id, organizationId, "Zu diesem Import fehlt die Quelldatei.");
  }

  // Befund S1 (Review 29.08.2026): dieselbe Nachrechnung wie im Worker. Hier
  // haelt zwar die Storage-RLS die Mandantengrenze — dieser Client faehrt mit
  // der Session des Nutzers —, aber ein umgebogener Pfad koennte auf ein
  // beliebiges *eigenes* Artefakt zeigen und den Job zum Umweg um die
  // Upload-Pruefung machen. Der Pfad ist eine Ableitung, keine Eingabe.
  if (!isExpectedSourcePath(job)) {
    logImportEvent({
      event: "stage_failed",
      organizationId,
      jobId: job.id,
      fileType: "markdown",
      reason: "path_unexpected",
    });
    return failJob(
      job.id,
      organizationId,
      "Der hinterlegte Pfad der Quelldatei gehoert nicht zu diesem Import.",
    );
  }

  // Der Statuswechsel steht **vor** der Arbeit: Ein Job in `parsing` ist von
  // aussen als laufend erkennbar, und die Realtime-Anzeige (003) zeigt es an,
  // ohne dass jemand pollt.
  if (job.status !== "parsing") {
    const { error } = await supabase
      .from("import_jobs")
      .update({ status: "parsing", error_text: null })
      .eq("id", job.id)
      .eq("organization_id", organizationId);

    if (error) {
      return { status: job.status, error: "Der Import konnte nicht gestartet werden." };
    }
  }

  logImportEvent({ event: "stage_started", organizationId, jobId: job.id, fileType: "markdown" });

  const { data: file, error: downloadError } = await supabase.storage
    .from(ARTIFACT_BUCKET)
    .download(job.source_path);

  if (downloadError || !file) {
    logImportEvent({
      event: "stage_failed",
      organizationId,
      jobId: job.id,
      reason: "storage_unreadable",
    });
    return failJob(job.id, organizationId, "Die Quelldatei ist nicht lesbar.");
  }

  const outcome = parseMarkdownInvoice(await file.text());

  if (!outcome.ok) {
    // guidelines 016: Zeilennummer und Verweis auf die Vorlage — und kein
    // Ausweichen in den LLM-Pfad. Der Nutzer soll wissen, *wo* seine Datei
    // abweicht, und nicht ein geratenes Ergebnis bekommen.
    const text =
      outcome.line === null
        ? outcome.message
        : `Zeile ${outcome.line}: ${outcome.message}`;

    logImportEvent({
      event: "stage_failed",
      organizationId,
      jobId: job.id,
      fileType: "markdown",
      reason: "template_mismatch",
      durationMs: Date.now() - startedAt,
    });

    const failed = await failJob(job.id, organizationId, text);
    return { ...failed, errorLine: outcome.line, templatePath: outcome.templatePath };
  }

  const confidence = ruleConfidence(outcome.result);

  const { error: writeError } = await supabase
    .from("import_jobs")
    .update({
      status: "extracted",
      extraction_result: outcome.result,
      field_confidence: confidence,
      error_text: null,
    })
    .eq("id", job.id)
    .eq("organization_id", organizationId);

  if (writeError) {
    return failJob(job.id, organizationId, "Das Ergebnis konnte nicht gespeichert werden.");
  }

  logImportEvent({
    event: "stage_succeeded",
    organizationId,
    jobId: job.id,
    fileType: "markdown",
    durationMs: Date.now() - startedAt,
  });

  return { status: "extracted", error: null };
}

/**
 * Job als gescheitert festhalten.
 *
 * `text` landet unveraendert in `error_text` und ist bei einer
 * Template-Abweichung **kein** reiner Klartext: `parseMarkdownInvoice` nennt die
 * Fundstelle und zitiert dafuer bis zu 60 Zeichen der Quellzeile (`truncate` in
 * `markdown/parse.ts`). Das ist gewollt — ohne die Fundstelle ist eine
 * Zeilennummer fuer den Nutzer wertlos — aber es macht `error_text` zu einer
 * Spalte, die Dateiinhalt tragen kann. Das PII-Inventar aus Spec 14 fuehrt sie
 * genau so; wer den Kommentar an `fail()` im Worker liest, koennte sonst das
 * Gegenteil annehmen (Befund S6 aus dem Spec-11-Review).
 */
async function failJob(
  jobId: string,
  organizationId: string,
  text: string,
): Promise<AdvanceOutcome> {
  const supabase = await createClient();

  await supabase
    .from("import_jobs")
    .update({ status: "failed", error_text: text })
    .eq("id", jobId)
    .eq("organization_id", organizationId);

  return { status: "failed", error: text };
}
