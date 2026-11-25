import type { SupabaseClient } from "@supabase/supabase-js";

import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { convertGrossOutgoing } from "@/lib/import/gross-lines";
import { logImportEvent } from "@/lib/import/log";
import { removeInstructionLines } from "@/lib/import/pdf-text";
import { isExpectedSourcePath } from "@/lib/import/source";
import { adaptLlmExtraction } from "@/lib/incoming/adapters/llm";
import { extractIncomingXml } from "@/lib/incoming/adapters/zugferd";
import { INCOMING_PROFILE } from "@/lib/incoming/extraction-profile";
import { toPersistPayload } from "@/lib/incoming/persist";
import { sha256Hex } from "@/lib/incoming/upload";
import {
  extractInvoice,
  extractOptionsFromEnv,
  extractWithProfile,
  markInjectionTargets,
  markInstructionRemoval,
  modelFor,
  OUTGOING_PROFILE,
  type DocumentInput,
} from "@/lib/llm/extract";
import {
  OllamaAnswerError,
  OllamaUnreachableError,
  ping,
  type OllamaConfig,
} from "@/lib/llm/ollama-client";
import type { Database, Json, Tables } from "@/lib/supabase/types";

import { readPdfText, renderPdfPages, RenderError } from "./render";
import type { WorkerEnv } from "./env";

/**
 * Ein Job, von der Lease bis zum Ergebnis.
 *
 * Die Mandantentrennung ist hier **Code und nicht RLS** — der Worker faehrt mit
 * dem Service-Role-Key und wird von keiner Policy gebremst (siehe `env.ts`).
 * Deshalb traegt jeder Schreibzugriff in dieser Datei zusaetzlich zum
 * Primaerschluessel einen `organization_id`-Filter: Wenn irgendwo eine falsche
 * id durchrutscht, trifft das Update **null** Zeilen statt einer fremden.
 *
 * **Zwei Arten, ein Ablauf** (Spec 19, guidelines 027). Lease, Pfadpruefung,
 * Download, Rendering und der Umgang mit einem fehlenden Ollama sind fuer
 * beide Richtungen dieselben und stehen deshalb nur einmal hier. Verzweigt
 * wird erst bei der Extraktion: eigenes Profil, eigener Adapter, eigener Weg
 * in die Datenbank. Die Ausgangsseite ist dabei unveraendert geblieben.
 */

type Job = Tables<"import_jobs">;

export type ProcessOutcome = "extracted" | "failed" | "deferred" | "skipped";

/**
 * Was ein Betriebsfehler des Modells fuer den Job heisst (Review PR38 M2,
 * Nutzerentscheidung 24.11.2026: Grenze 1).
 *
 * Vorher wurde **jeder** solche Fehler zurueckgestellt — auch der Abbruch
 * mitten in der Antwort bei laufendem Dienst. Ein Dokument, das das
 * zuverlaessig ausloest, kreiste damit ohne Ende (`retry_count` zaehlt nur
 * abgelaufene Leases) und band die GPU fuer alle Mandanten.
 *
 * - Antwort begonnen und abgebrochen, Dienst laeuft weiter → am Dokument:
 *   `failed`, mit Code; der Nutzer kann neu hochladen oder neu starten.
 * - Dienst nicht erreichbar (vorher oder nachher) → Betriebszustand:
 *   `deferred`, wie bisher und ohne Zaehler.
 */
export function modelFailureOutcome(error: OllamaUnreachableError, serviceUp: boolean): "failed" | "deferred" {
  return error instanceof OllamaAnswerError && serviceUp ? "failed" : "deferred";
}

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

  return processJob(supabase, ollama, job, env.workerId);
}

async function processJob(
  supabase: SupabaseClient<Database>,
  ollama: OllamaConfig,
  job: Job,
  workerId: string,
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

  const bytes = new Uint8Array(await file.arrayBuffer());
  // **Vor** dem Rendering: pdf.js uebertraegt den Puffer an seinen Worker und
  // laesst ihn leer zurueck (gemessen 25.10.2026: 32 638 → 0 Byte). Ein Hash
  // danach waere der Hash von nichts — und die Datenbank wiese das Speichern
  // als „Datei weicht vom Upload ab" ab.
  const fileSha256 = sha256Hex(bytes);

  // Spec 19: Die Route setzt der Serverpfad erst, nachdem er keine XML
  // gefunden hat. Hier wird das trotzdem noch einmal angesehen — es kostet
  // nichts gegen einen Modelllauf, und eine XML-Rechnung, die als `pdf_llm`
  // geschaetzt wird, waere im Review bearbeitbar statt gelesen.
  if (job.kind === "incoming_invoice" && (await extractIncomingXml(bytes)).ok) {
    return fail(
      supabase,
      job,
      "Diese Datei enthält eine strukturierte Rechnung und wird nicht geschätzt.",
      "path_unexpected",
      "embedded_xml_present",
    );
  }

  // guidelines 034: Traegt das PDF eine brauchbare Textebene, liest das Modell
  // den Text statt der Pixel — genauer in Positionstabellen und auf schwacher
  // Hardware um ein Vielfaches schneller. Gerendert wird nur ohne Textebene
  // (Scan, Bild-PDF). `readPdfText` arbeitet auf einer Kopie der Bytes und
  // endet bei jedem Fehler in `null`, nie in einem Fehlschlag.
  // Punkt 9: Zeilen, die sich an ein Modell richten, gehen nicht ins Modell.
  // Gezaehlt wird nur ihre Anzahl, nie ihr Inhalt.
  // Review PR38 M1: `readPdfText` liefert nur sichtbaren Text und zaehlt, was
  // es unsichtbar vorfand.
  const layer = await readPdfText(bytes);
  const cleaned = layer === null ? null : removeInstructionLines(layer.text);
  const text = cleaned?.text ?? null;
  const instructionLinesRemoved = cleaned?.removed ?? 0;
  const hiddenTextRemoved = (layer?.hiddenPieces ?? 0) > 0;
  let input: DocumentInput;

  if (text) {
    input = { text };
  } else {
    try {
      input = await renderPdfPages(bytes);
    } catch (error) {
      if (!(error instanceof RenderError)) throw error;
      return fail(
        supabase,
        job,
        "Das PDF liess sich nicht in Seiten umwandeln. Ist die Datei vollstaendig?",
        "render_failed",
      );
    }
  }

  // Das Modell, das diese Eingabe tatsaechlich liest — Text oder Bild.
  const model = modelFor(ollama, input);

  logImportEvent({
    event: "stage_started",
    organizationId: job.organization_id,
    jobId: job.id,
    fileType: "pdf",
    model,
    source: text ? "text" : "image",
    ...(instructionLinesRemoved > 0 ? { instructionLinesRemoved } : {}),
    ...(hiddenTextRemoved && text ? { hiddenPiecesRemoved: layer?.hiddenPieces } : {}),
  });

  try {
    if (job.kind === "incoming_invoice") {
      return await extractIncoming(
        supabase,
        ollama,
        job,
        workerId,
        fileSha256,
        input,
        startedAt,
        instructionLinesRemoved > 0,
        hiddenTextRemoved && text !== null,
      );
    }

    const outcome = await extractInvoice(
      ollama,
      input,
      extractOptionsFromEnv(),
      ({ pass, attempt }) =>
        logImportEvent({
          event: attempt === 0 ? "extraction_pass" : "extraction_retry",
          organizationId: job.organization_id,
          jobId: job.id,
          model,
          attempt: pass,
        }),
    );

    if (!outcome.ok) {
      logImportEvent({
        event: "stage_failed",
        organizationId: job.organization_id,
        jobId: job.id,
        model,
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

    // Punkt 9 (Anweisungszeilen) und Punkt 10 (Bruttopositionen), beides
    // deterministisch und vor dem Speichern — das Review sieht nur das Ergebnis.
    const withInstructions =
      instructionLinesRemoved > 0
        ? markInstructionRemoval(OUTGOING_PROFILE, outcome.confidence)
        : outcome.confidence;
    const marked =
      hiddenTextRemoved && text !== null
        ? markInjectionTargets(OUTGOING_PROFILE, withInstructions, "hidden_text_removed")
        : withInstructions;
    const stored = convertGrossOutgoing(outcome.result, marked) ?? {
      result: outcome.result,
      confidence: marked,
    };

    const { error: writeError } = await supabase
      .from("import_jobs")
      .update({
        status: "extracted",
        extraction_result: stored.result,
        field_confidence: stored.confidence,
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
      model,
      durationMs: Date.now() - startedAt,
      promptTokens: outcome.metrics.promptTokens,
      responseTokens: outcome.metrics.responseTokens,
    });

    return "extracted";
  } catch (error) {
    if (!(error instanceof OllamaUnreachableError)) throw error;

    // Review PR38 M2: Brach das Modell mitten in der Antwort ab und laeuft der
    // Dienst weiter, lag es an diesem Dokument — Endzustand statt Schleife.
    const serviceUp = error instanceof OllamaAnswerError ? await ping(ollama) : false;
    if (modelFailureOutcome(error, serviceUp) === "failed") {
      logImportEvent({
        event: "stage_failed",
        organizationId: job.organization_id,
        jobId: job.id,
        model,
        reason: "model_failed",
        durationMs: Date.now() - startedAt,
      });
      return fail(
        supabase,
        job,
        "Das Lesemodell brach bei diesem Dokument ab (Zeitgrenze oder Absturz). Bitte die Datei prüfen und neu hochladen.",
        "model_failed",
        "model_answer_failed",
      );
    }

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
 * Abweisung von `persist_incoming_extraction` → Grund. Die Meldungen sind die
 * festen Saetze der Migration `20261025090000`; eine unbekannte wird
 * `persist_failed`. Exportiert fuer den Test.
 */
export function persistErrorReason(message: string | undefined): "lease_lost" | "file_mismatch" | "persist_failed" {
  if (!message) return "persist_failed";
  if (message.includes("Lease gehoert nicht diesem Worker")) return "lease_lost";
  if (message.includes("Datei weicht vom Upload ab")) return "file_mismatch";
  return "persist_failed";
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
  errorCode?: string,
): Promise<ProcessOutcome> {
  const incoming = job.kind === "incoming_invoice";

  logImportEvent({
    event: "stage_failed",
    ...(incoming ? { kind: "incoming_invoice" as const } : {}),
    organizationId: job.organization_id,
    jobId: job.id,
    fileType: "pdf",
    reason,
    errorCode,
  });

  // Die Eingangsseite zeigt den Grund ueber `error_code` (Spec 18,
  // `labels.ts`); die Ausgangsseite liest die Spalte nicht und bleibt, wie
  // sie war.
  await supabase
    .from("import_jobs")
    .update(
      incoming
        ? { status: "failed", error_text: text, error_code: errorCode ?? reason ?? "worker_failed" }
        : { status: "failed", error_text: text },
    )
    .eq("id", job.id)
    .eq("organization_id", job.organization_id);

  return "failed";
}

/**
 * Der Zweig der Eingangsseite (Spec 19): Profil → Adapter → Persistenz.
 *
 * Gespeichert wird ueber `persist_incoming_extraction` — nur `service_role`,
 * nur mit der eigenen Lease, nur `pdf_llm`. Die RPC ist idempotent: Ein Lauf
 * nach Lease-Ablauf findet den Beleg des ersten, statt einen zweiten
 * anzulegen. Der Hash wird an den geladenen Bytes gebildet und nicht aus der
 * Zeile uebernommen (`file_sha256` kann der Nutzer schreiben, Spec 18).
 */
async function extractIncoming(
  supabase: SupabaseClient<Database>,
  ollama: OllamaConfig,
  job: Job,
  workerId: string,
  fileSha256: string,
  input: DocumentInput,
  startedAt: number,
  instructionsRemoved: boolean,
  hiddenRemoved: boolean,
): Promise<ProcessOutcome> {
  const model = modelFor(ollama, input);
  const outcome = await extractWithProfile(
    ollama,
    INCOMING_PROFILE,
    input,
    extractOptionsFromEnv(),
    ({ pass, attempt }) =>
      logImportEvent({
        event: attempt === 0 ? "extraction_pass" : "extraction_retry",
        kind: "incoming_invoice",
        organizationId: job.organization_id,
        jobId: job.id,
        model,
        attempt: pass,
      }),
  );

  if (!outcome.ok) {
    logImportEvent({
      event: "stage_failed",
      kind: "incoming_invoice",
      organizationId: job.organization_id,
      jobId: job.id,
      model,
      reason: outcome.reason === "schema_invalid" ? "schema_invalid" : "retries_exhausted",
      durationMs: Date.now() - startedAt,
      promptTokens: outcome.metrics.promptTokens,
      responseTokens: outcome.metrics.responseTokens,
    });
    return fail(
      supabase,
      job,
      "Aus diesem Dokument ließen sich keine verwertbaren Rechnungsdaten lesen.",
      "retries_exhausted",
    );
  }

  const withInstructions = instructionsRemoved
    ? markInstructionRemoval(INCOMING_PROFILE, outcome.confidence)
    : outcome.confidence;
  const adapted = adaptLlmExtraction(
    outcome.result,
    hiddenRemoved ? markInjectionTargets(INCOMING_PROFILE, withInstructions, "hidden_text_removed") : withInstructions,
  );
  if (!adapted.ok) {
    // `reason` ist ein fester Satz des Adapters bzw. eine zod-Meldung mit
    // Pfad — er zitiert das Dokument nicht.
    return fail(supabase, job, adapted.reason, "schema_invalid", adapted.code);
  }

  const payload = toPersistPayload(adapted.invoice, null);
  const { data, error } = await supabase.rpc("persist_incoming_extraction", {
    p_job_id: job.id,
    p_worker: workerId,
    p_file_sha256: fileSha256,
    p_supplier: payload.supplier,
    p_invoice: { ...payload.invoice, field_confidence: adapted.confidence as unknown as Json },
    p_lines: payload.lines,
  });

  if (error) {
    // Nach der Meldung unterschieden, nicht nach dem Code: Die RPC wirft fuer
    // mehrere Gruende 42501 (Befund 25.10.2026 — eine abweichende Datei lief
    // als „Lease verloren" in eine Schleife aus Claim und Modelllauf).
    const reason = persistErrorReason(error.message);
    logImportEvent({
      event: "stage_failed",
      kind: "incoming_invoice",
      organizationId: job.organization_id,
      jobId: job.id,
      errorCode: reason,
    });
    // Ein anderer Worker hat den Job nach Ablauf uebernommen: der Wettlauf,
    // kein Mangel am Dokument.
    if (reason === "lease_lost") return "skipped";
    // Die gespeicherte Datei ist nicht die hochgeladene: Ein zweiter Lauf
    // traefe dieselbe Datei. Endzustand, mit Code.
    if (reason === "file_mismatch") {
      return fail(supabase, job, "Die gespeicherte Datei weicht vom Upload ab.", undefined, reason);
    }
    // Alles andere (Verbindung, unbekannt): Die Lease laeuft ab, ein spaeterer
    // Lauf versucht es erneut.
    return "deferred";
  }

  const result = data as { status?: string; invoiceId?: string } | null;

  if (result?.status === "duplicate") {
    return fail(supabase, job, "Diese Datei ist bereits als Beleg erfasst.", undefined, "duplicate_file");
  }

  logImportEvent({
    event: "stage_succeeded",
    kind: "incoming_invoice",
    organizationId: job.organization_id,
    jobId: job.id,
    fileType: "pdf",
    model,
    durationMs: Date.now() - startedAt,
    promptTokens: outcome.metrics.promptTokens,
    responseTokens: outcome.metrics.responseTokens,
  });

  return "extracted";
}

/** Lease sofort zurueckgeben, statt sie ablaufen zu lassen. */
async function release(supabase: SupabaseClient<Database>, job: Job): Promise<void> {
  await supabase
    .from("import_jobs")
    .update({ status: "uploaded", claimed_by: null, claimed_at: null })
    .eq("id", job.id)
    .eq("organization_id", job.organization_id);
}
