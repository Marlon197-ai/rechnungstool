import type { SupabaseClient } from "@supabase/supabase-js";

import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { GateSecretMissingError, incomingChecksGateToken } from "@/lib/invoice/gate";
import { logImportEvent } from "@/lib/import/log";
import { isExpectedSourcePath } from "@/lib/import/source";
import { extractIncomingXml } from "@/lib/incoming/adapters/zugferd";
import { applyIncomingChecks } from "@/lib/incoming/checks/apply";
import { toPersistPayload } from "@/lib/incoming/persist";
import { readIncomingFile, type IncomingFileType } from "@/lib/incoming/read";
import { invoiceFromRows } from "@/lib/incoming/rows";
import type { IncomingInvoice } from "@/lib/incoming/schema";
import { sha256Hex } from "@/lib/incoming/upload";
import {
  kositFindings,
  llmSourceFinding,
  noticeFindings,
  unavailableFinding,
  type ValidationFinding,
} from "@/lib/incoming/validation";
import { getValidator } from "@/lib/validation";
import { ValidatorUnavailableError } from "@/lib/validation/types";
import type { Database, Tables } from "@/lib/supabase/types";

/**
 * Die Stufen der Eingangs-Pipeline (Spec 18, guidelines 003: eine Stufe pro
 * Request, das Frontend stoesst an).
 *
 *   uploaded  →  parsing → extracted        Stufe 1: lesen, Adapter, speichern
 *   extracted (validated_at = null)          Stufe 2: KoSIT + Pruefstufe (Spec 20)
 *                                            → checked | needs_review
 *
 * Jede Stufe ist idempotent: Ein zweiter Aufruf von Stufe 1 liefert ueber
 * `persist_incoming_invoice` denselben Beleg, ein zweiter Aufruf von Stufe 2
 * ersetzt dieselben Befunde durch dieselben.
 *
 * **Logs** enthalten Job-ID, Fehlercode und Dauer — nie Dokumentinhalt,
 * Lieferantendaten oder Betraege (Spec 18, `rules/security.md`).
 */

/**
 * Der Client kommt vom Aufrufer (Spec 25): die Route uebergibt den
 * Sitzungs-Client, der Worker seinen Service-Client. Weil der Service-Client
 * RLS umgeht, filtert jede Abfrage in diesem Modul ausdruecklich auf
 * `organization_id`.
 */
type Supabase = SupabaseClient<Database>;
export type IncomingJob = Tables<"import_jobs">;

export type IncomingAdvanceOutcome = {
  status: IncomingJob["status"];
  /** Der entstandene (oder bei gleicher Datei der vorhandene) Beleg. */
  invoiceId: string | null;
  /** Ob noch eine Stufe aussteht — das Frontend ruft dann erneut auf. */
  next: "validate" | null;
  code: string | null;
  error: string | null;
};

export async function advanceIncomingJob(
  supabase: Supabase,
  job: IncomingJob,
  organizationId: string,
): Promise<IncomingAdvanceOutcome> {
  if (job.kind !== "incoming_invoice") {
    return outcome(job.status, null, null, "wrong_kind", "Dieser Job gehört nicht zum Rechnungseingang.");
  }

  if (job.status === "failed") {
    // Spec 19: Ein gescheiterter Worker-Job darf erneut angestossen werden —
    // ein zweiter Modelllauf kann gelingen, wo der erste am JSON scheiterte.
    // Nicht bei Gruenden, die an der Datei liegen und beim naechsten Lauf
    // dieselben waeren.
    if (job.worker_route === "full" && !job.incoming_invoice_id && !FINAL_WORKER_CODES.has(job.error_code ?? "")) {
      return retryWorkerJob(supabase, job);
    }
    return outcome("failed", job.incoming_invoice_id, null, job.error_code, job.error_text);
  }

  if (job.status === "extracted" && job.incoming_invoice_id) {
    const { data: invoice } = await supabase
      .from("incoming_invoices")
      .select("id, validated_at, source")
      .eq("id", job.incoming_invoice_id)
      .eq("organization_id", organizationId)
      .maybeSingle();

    if (!invoice) {
      return outcome("extracted", null, null, "invoice_missing", "Der eingelesene Beleg ist nicht mehr vorhanden.");
    }
    if (invoice.validated_at) return outcome("extracted", invoice.id, null, null, null);
    // Spec 19: Ein geschaetzter Beleg wird erst geprueft, wenn ein Mensch ihn
    // im Review gesehen hat — sonst pruefte Spec 20 die Lesefehler des Modells
    // und legte sie als Befunde am Beleg ab. Den Anstoss gibt das Speichern im
    // Review (`saveIncomingReview`).
    if (invoice.source === "pdf_llm") return outcome("extracted", invoice.id, null, "awaiting_review", null);

    const validated = await validateIncomingInvoice(supabase, invoice.id, organizationId);
    return outcome("extracted", invoice.id, null, validated.code, validated.error);
  }

  // Spec 19: Der Job liegt beim Worker (oder gerade in dessen Arbeit). Die
  // Web-Stufe fasst ihn nicht mehr an — sie wuerde dieselbe Datei ein zweites
  // Mal lesen und am Ende an `no_embedded_xml` scheitern lassen.
  if (job.worker_route === "full" && !job.incoming_invoice_id) {
    return outcome(job.status, null, null, "awaiting_worker", null);
  }

  if (job.status !== "uploaded" && job.status !== "parsing") {
    return outcome(job.status, job.incoming_invoice_id, null, null, null);
  }

  return readAndPersist(supabase, job, organizationId);
}

async function readAndPersist(
  supabase: Supabase,
  job: IncomingJob,
  organizationId: string,
): Promise<IncomingAdvanceOutcome> {
  const startedAt = Date.now();

  if (!job.source_path || !isExpectedSourcePath(job) || (job.file_type !== "pdf" && job.file_type !== "xml")) {
    return fail(supabase, job, organizationId, "path_unexpected", "Zu diesem Beleg fehlt die Quelldatei.");
  }

  // Spec 19: Eine PDF ohne eingebettete XML geht an den Worker, statt hier zu
  // scheitern. Entschieden wird **vor** `parsing` — aus `parsing` fuehrt kein
  // Weg zurueck nach `uploaded`, und nur von dort claimt der Worker.
  if (job.file_type === "pdf" && job.status === "uploaded") {
    const routed = await routeToWorkerIfPlainPdf(supabase, job, organizationId);
    if (routed) return routed;
  }

  if (job.status === "uploaded") {
    const { error } = await supabase
      .from("import_jobs")
      .update({ status: "parsing", error_text: null, error_code: null })
      .eq("id", job.id)
      .eq("organization_id", organizationId);
    if (error) {
      return outcome(job.status, null, null, "stage_start_failed", "Der Beleg konnte nicht eingelesen werden.");
    }
  }

  logImportEvent({ event: "stage_started", kind: "incoming_invoice", organizationId, jobId: job.id, fileType: job.file_type });

  const bytes = await download(supabase, job.source_path);
  if (!bytes) {
    return fail(supabase, job, organizationId, "storage_unreadable", "Die Quelldatei ist nicht lesbar.");
  }

  const read = await readIncomingFile(bytes, job.file_type as IncomingFileType);
  if (!read.ok) {
    return fail(supabase, job, organizationId, read.code, read.reason, Date.now() - startedAt);
  }

  const payload = toPersistPayload(read.invoice, read.profileId);

  // Seit Review Spec 18 (D2) nur mit Gate: Der Inhalt eines Belegs kommt
  // ausschliesslich aus einer Datei, die dieser Serverpfad gelesen hat.
  let token: string;
  try {
    token = incomingChecksGateToken();
  } catch (error: unknown) {
    if (error instanceof GateSecretMissingError) {
      return fail(supabase, job, organizationId, "gate_secret_missing", "Der Beleg kann derzeit nicht eingelesen werden.");
    }
    throw error;
  }

  const { data, error } = await supabase.rpc("persist_incoming_invoice", {
    p_job_id: job.id,
    // Der Hash wird an den gespeicherten Bytes gebildet, nicht aus der Zeile
    // uebernommen: `import_jobs.file_sha256` ist eine Spalte, die der Nutzer
    // schreiben kann.
    p_file_sha256: sha256Hex(bytes),
    p_supplier: payload.supplier,
    p_invoice: payload.invoice,
    p_lines: payload.lines,
    p_gate_token: token,
  });

  const result = data as { status?: string; invoiceId?: string } | null;

  if (error || !result?.invoiceId) {
    return fail(supabase, job, organizationId, "persist_failed", "Der Beleg konnte nicht gespeichert werden.", Date.now() - startedAt);
  }

  if (result.status === "duplicate") {
    const failed = await fail(
      supabase,
      job,
      organizationId,
      "duplicate_file",
      "Diese Datei ist bereits als Beleg erfasst.",
      Date.now() - startedAt,
    );
    return { ...failed, invoiceId: result.invoiceId };
  }

  logImportEvent({
    event: "stage_succeeded",
    kind: "incoming_invoice",
    organizationId,
    jobId: job.id,
    fileType: job.file_type,
    durationMs: Date.now() - startedAt,
  });

  return outcome("extracted", result.invoiceId, "validate", null, null);
}

/** Gruende, an denen ein zweiter Lauf nichts aendert. */
const FINAL_WORKER_CODES: ReadonlySet<string> = new Set([
  "duplicate_file",
  "embedded_xml_present",
  "unsupported_currency",
  "path_unexpected",
]);

/**
 * `failed → uploaded` ueber `restart_import_job` (Review B3): Die RPC zaehlt
 * den Neustart, laesst hoechstens drei zu und gibt die Lease frei. Die Route
 * bleibt gesetzt, und das UPDATE erreicht den Worker ueber Realtime.
 */
async function retryWorkerJob(supabase: Supabase, job: IncomingJob): Promise<IncomingAdvanceOutcome> {
  const { data: result, error } = await supabase.rpc("restart_import_job", { p_job_id: job.id });

  if (error) return outcome("failed", null, null, job.error_code, job.error_text);
  if (result === "limit") {
    return outcome(
      "failed",
      null,
      null,
      "restart_limit",
      "Dieser Beleg ist mehrfach gescheitert. Bitte die Datei prüfen und neu hochladen.",
    );
  }
  if (result !== "restarted") return outcome("failed", null, null, job.error_code, job.error_text);
  return outcome("uploaded", null, null, "awaiting_worker", null);
}

/**
 * PDF ohne eingebettete XML → Route zum Worker (Spec 19).
 *
 * Liefert `null`, wenn die Datei doch eine XML traegt (oder sich nicht lesen
 * laesst) — dann geht es auf dem deterministischen Weg weiter, und dort
 * scheitert eine kaputte Datei mit ihrem eigenen Code. Nur genau
 * `no_embedded_xml` ist ein Fall fuer das Modell: Eine PDF mit unlesbarer
 * oder fremder XML ist ein Mangel des Belegs, kein Anlass zum Schaetzen.
 */
async function routeToWorkerIfPlainPdf(
  supabase: Supabase,
  job: IncomingJob,
  organizationId: string,
): Promise<IncomingAdvanceOutcome | null> {
  const bytes = await download(supabase, job.source_path ?? "");
  if (!bytes) return null;

  let plain: boolean;
  try {
    const embedded = await extractIncomingXml(bytes);
    plain = !embedded.ok && embedded.code === "no_embedded_xml";
  } catch {
    // Lesen wirft nie nach aussen (Review Spec 18, D3); der regulaere Weg
    // liest erneut und vergibt den Code.
    return null;
  }
  if (!plain) return null;

  let token: string;
  try {
    token = incomingChecksGateToken();
  } catch (error: unknown) {
    if (error instanceof GateSecretMissingError) {
      return fail(supabase, job, organizationId, "gate_secret_missing", "Der Beleg kann derzeit nicht eingelesen werden.");
    }
    throw error;
  }

  const { error } = await supabase.rpc("route_incoming_job_to_worker", {
    p_job_id: job.id,
    p_gate_token: token,
  });
  if (error) {
    return outcome(job.status, null, null, "route_failed", "Der Beleg konnte nicht zur Auswertung übergeben werden.");
  }

  logImportEvent({
    event: "stage_succeeded",
    kind: "incoming_invoice",
    organizationId,
    jobId: job.id,
    fileType: "pdf",
    errorCode: "routed_to_worker",
  });

  return outcome("uploaded", null, null, "awaiting_worker", null);
}

/**
 * Stufe 2: KoSIT-Validierung und Pruefstufe (Spec 20) des gespeicherten
 * Belegs — auch zum erneuten Anstossen, ohne neu zu speichern.
 *
 * Die Datei wird dafuer erneut **gelesen** (nicht neu gespeichert): Die
 * Adapter-Hinweise (`zugferd_profile_without_lines`, …) sind ebenfalls
 * `validation`-Befunde und wuerden beim Ersetzen sonst verloren gehen. Das
 * Lesen ist deterministisch und billig gegen den KoSIT-Lauf.
 */
export async function validateIncomingInvoice(
  supabase: Supabase,
  invoiceId: string,
  organizationId: string,
): Promise<{ code: string | null; error: string | null }> {
  const startedAt = Date.now();

  const stored = await readStoredLlmInvoice(supabase, invoiceId, organizationId);
  if (stored) return validateStoredLlmInvoice(supabase, invoiceId, organizationId, stored);

  const source = await readSourceOf(supabase, invoiceId, organizationId);
  if (!source.ok) return { code: source.code, error: source.error };
  const { job, read } = source;

  let findings: ValidationFinding[];
  try {
    const result = await getValidator().validateIncomingXml(read.xml);
    findings = [...noticeFindings(read.notices), ...kositFindings(result)];
  } catch (error: unknown) {
    if (!(error instanceof ValidatorUnavailableError)) throw error;
    findings = [...noticeFindings(read.notices), unavailableFinding()];
  }

  let token: string;
  try {
    token = incomingChecksGateToken();
  } catch (error: unknown) {
    if (error instanceof GateSecretMissingError) return { code: "gate_secret_missing", error: error.message };
    throw error;
  }

  // Review Spec 18 (D1): Die Datenbank haelt die gespeicherten Zeilen gegen
  // genau diese Datei. Weichen sie ab, entsteht ein Fehlerbefund — die Pruefung
  // unten prueft die Datei, freigegeben und exportiert werden die Zeilen.
  const payload = toPersistPayload(read.invoice, read.profileId);
  const { error } = await supabase.rpc("apply_incoming_validation", {
    p_invoice_id: invoiceId,
    p_findings: findings,
    p_invoice: payload.invoice,
    p_lines: payload.lines,
    p_gate_token: token,
  });

  if (error) {
    logImportEvent({ event: "stage_failed", kind: "incoming_invoice", organizationId, jobId: job.id, errorCode: "validation_not_saved" });
    return { code: "validation_not_saved", error: "Das Prüfergebnis konnte nicht gespeichert werden." };
  }

  // Spec 20: Pflichtangaben, Rechenprobe, Duplikate — **nach** den
  // KoSIT-Befunden, weil der Status aus allen Befunden abgeleitet wird.
  const checks = await applyIncomingChecks(supabase, invoiceId, organizationId, read.invoice);
  if (!checks.ok) {
    logImportEvent({ event: "stage_failed", kind: "incoming_invoice", organizationId, jobId: job.id, errorCode: checks.code });
    return { code: checks.code, error: checks.error };
  }

  logImportEvent({
    event: "stage_succeeded",
    kind: "incoming_invoice",
    organizationId,
    jobId: job.id,
    durationMs: Date.now() - startedAt,
  });

  return { code: null, error: null };
}

/**
 * Ein `pdf_llm`-Beleg, wie er gespeichert ist — oder `null` fuer jede andere
 * Quelle (Spec 19, Nutzerentscheidung 25.10.2026: Pruefung aus den
 * DB-Zeilen). Ein unlesbarer Stand ist ein Ergebnis mit Code, kein `null`:
 * Sonst liefe er in den Dateipfad und scheiterte dort an `no_embedded_xml`.
 */
async function readStoredLlmInvoice(
  supabase: Supabase,
  invoiceId: string,
  organizationId: string,
): Promise<{ ok: true; invoice: IncomingInvoice } | { ok: false; code: string; error: string } | null> {
  const { data } = await supabase
    .from("incoming_invoices")
    .select("*, incoming_invoice_lines(*)")
    .eq("id", invoiceId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (!data || data.source !== "pdf_llm") return null;

  const { incoming_invoice_lines: lines, ...row } = data;
  const read = invoiceFromRows(row, lines);
  return read.ok
    ? { ok: true, invoice: read.invoice }
    : { ok: false, code: "stored_invoice_invalid", error: "Der gespeicherte Beleg ist unvollständig und lässt sich nicht prüfen." };
}

/**
 * Stufe 2 fuer `pdf_llm`: keine KoSIT-Pruefung — es gibt keine XML, die sie
 * pruefen koennte. Statt still zu entfallen, steht das als Hinweis am Beleg:
 * Wer freigibt, soll sehen, dass hier kein Formatvalidator gelaufen ist.
 *
 * Der Abgleich gespeicherte Zeilen ↔ Quelle (D1) bekommt die gespeicherten
 * Zeilen selbst — das Original *ist* hier der bestaetigte Stand. Der Abgleich
 * belegt damit nur, dass der Weg DB → `IncomingInvoice` → DB verlustfrei ist;
 * eine Abweichung waere ein Fehler in `invoiceFromRows` und kein Befund am
 * Dokument, und sie sperrte die Freigabe zu Recht.
 */
async function validateStoredLlmInvoice(
  supabase: Supabase,
  invoiceId: string,
  organizationId: string,
  stored: { ok: true; invoice: IncomingInvoice } | { ok: false; code: string; error: string },
): Promise<{ code: string | null; error: string | null }> {
  if (!stored.ok) return { code: stored.code, error: stored.error };

  let token: string;
  try {
    token = incomingChecksGateToken();
  } catch (error: unknown) {
    if (error instanceof GateSecretMissingError) return { code: "gate_secret_missing", error: error.message };
    throw error;
  }

  const payload = toPersistPayload(stored.invoice, null);
  const { error } = await supabase.rpc("apply_incoming_validation", {
    p_invoice_id: invoiceId,
    p_findings: [llmSourceFinding()],
    p_invoice: payload.invoice,
    p_lines: payload.lines,
    p_gate_token: token,
  });
  if (error) {
    logImportEvent({ event: "stage_failed", kind: "incoming_invoice", organizationId, errorCode: "validation_not_saved" });
    return { code: "validation_not_saved", error: "Das Prüfergebnis konnte nicht gespeichert werden." };
  }

  const checks = await applyIncomingChecks(supabase, invoiceId, organizationId, stored.invoice);
  return checks.ok ? { code: null, error: null } : { code: checks.code, error: checks.error };
}

/** Die Quelldatei eines Belegs laden und lesen (Stufe 2 und Neupruefung). */
async function readSourceOf(supabase: Supabase, invoiceId: string, organizationId: string) {
  const { data: job } = await supabase
    .from("import_jobs")
    .select("id, organization_id, file_type, source_path")
    .eq("incoming_invoice_id", invoiceId)
    .eq("organization_id", organizationId)
    .eq("kind", "incoming_invoice")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!job?.source_path || !isExpectedSourcePath(job) || (job.file_type !== "pdf" && job.file_type !== "xml")) {
    return { ok: false as const, code: "source_missing", error: "Zu diesem Beleg fehlt die Quelldatei." };
  }

  const bytes = await download(supabase, job.source_path);
  if (!bytes) return { ok: false as const, code: "storage_unreadable", error: "Die Quelldatei ist nicht lesbar." };

  const read = await readIncomingFile(bytes, job.file_type);
  if (!read.ok) return { ok: false as const, code: read.code, error: read.reason };

  return { ok: true as const, job, read };
}

/**
 * Nur die Pruefstufe (Spec 20/21) erneut — ohne KoSIT. Nach einer manuellen
 * Bestellzuordnung aendert sich am Dokument nichts, also auch nichts an der
 * Formatpruefung; die Pruefungen dagegen muessen neu laufen (Spec 21).
 */
export async function recheckIncomingInvoice(
  supabase: Supabase,
  invoiceId: string,
  organizationId: string,
): Promise<{ code: string | null; error: string | null }> {
  // Review Spec 20 (G1): Ist die Formatpruefung noch nicht gelungen
  // (`validated_at` leer oder Pruefdienst war nicht erreichbar), laeuft sie
  // hier mit — sonst fuehrte dieser Pfad zu `checked` ohne KoSIT und ohne den
  // Abgleich gespeicherter Zeilen gegen die Datei (Review Spec 18, D1b).
  const { data: state } = await supabase
    .from("incoming_invoices")
    .select("validated_at")
    .eq("id", invoiceId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  const { count: unavailable } = await supabase
    .from("incoming_invoice_findings")
    .select("id", { count: "exact", head: true })
    .eq("incoming_invoice_id", invoiceId)
    .eq("organization_id", organizationId)
    .eq("code", "validator_unavailable");
  if (!state?.validated_at || (unavailable ?? 0) > 0) {
    return validateIncomingInvoice(supabase, invoiceId, organizationId);
  }

  // `pdf_llm`: geprueft wird der gespeicherte (ggf. korrigierte) Stand.
  const stored = await readStoredLlmInvoice(supabase, invoiceId, organizationId);
  if (stored) {
    if (!stored.ok) return { code: stored.code, error: stored.error };
    const checks = await applyIncomingChecks(supabase, invoiceId, organizationId, stored.invoice);
    return checks.ok ? { code: null, error: null } : { code: checks.code, error: checks.error };
  }

  const source = await readSourceOf(supabase, invoiceId, organizationId);
  if (!source.ok) return { code: source.code, error: source.error };

  const checks = await applyIncomingChecks(supabase, invoiceId, organizationId, source.read.invoice);
  return checks.ok ? { code: null, error: null } : { code: checks.code, error: checks.error };
}

async function download(supabase: Supabase, path: string): Promise<Uint8Array | null> {
  const { data, error } = await supabase.storage.from(ARTIFACT_BUCKET).download(path);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}

async function fail(
  supabase: Supabase,
  job: IncomingJob,
  organizationId: string,
  code: string,
  text: string,
  durationMs?: number,
): Promise<IncomingAdvanceOutcome> {
  logImportEvent({
    event: "stage_failed",
    kind: "incoming_invoice",
    organizationId,
    jobId: job.id,
    errorCode: code,
    durationMs,
  });

  // `uploaded → failed` kennt die Statusmaschine nicht; gescheitert wird aus
  // `parsing`. Steht der Job noch auf `uploaded` (Pfad fehlt), wird er erst
  // in die Stufe gezogen.
  if (job.status === "uploaded") {
    await supabase.from("import_jobs").update({ status: "parsing" }).eq("id", job.id).eq("organization_id", organizationId);
  }

  await supabase
    .from("import_jobs")
    .update({ status: "failed", error_code: code, error_text: text })
    .eq("id", job.id)
    .eq("organization_id", organizationId);

  return outcome("failed", null, null, code, text);
}

function outcome(
  status: IncomingJob["status"],
  invoiceId: string | null,
  next: IncomingAdvanceOutcome["next"],
  code: string | null,
  error: string | null,
): IncomingAdvanceOutcome {
  return { status, invoiceId, next, code, error };
}
