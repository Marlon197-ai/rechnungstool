import type { SupabaseClient } from "@supabase/supabase-js";

import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { logImportEvent } from "@/lib/import/log";
import { SOURCE_CONTENT_TYPE, sanitizeFilename, sourcePath } from "@/lib/import/source";
import {
  detectIncomingUpload,
  sha256Hex,
  type IncomingUploadCode,
} from "@/lib/incoming/upload";
import type { Database } from "@/lib/supabase/types";

/**
 * Der gemeinsame Eingang fuer Eingangsrechnungen (Spec 25, guidelines 037).
 *
 * Alles nach der Sitzungs- bzw. Konfigurationspruefung — Inhalt pruefen →
 * Fingerabdruck → Duplikat → Job → Storage → Pfad — steht hier und nur hier.
 * Die Upload-Route (Sitzungs-Client) und der Ordner-Import des Workers
 * (Service-Client) rufen dieselbe Funktion; ein zweiter, abweichender Weg
 * waere die Stelle, an der beide auseinanderlaufen.
 *
 * Weil der Service-Client RLS umgeht, filtert jede Abfrage ausdruecklich auf
 * `organization_id`.
 *
 * **Logs** nennen Job-ID, Mandant, Code und Bytes — nie Dateinamen.
 */

type Supabase = SupabaseClient<Database>;

export type IntakeOrigin = "upload" | "folder";

export type IntakeExisting = { invoiceId: string | null; jobId: string | null };

export type IntakeResult =
  | { ok: true; jobId: string; fileType: "pdf" | "xml"; bytes: number; fileSha256: string }
  | { ok: false; reason: "rejected"; code: IncomingUploadCode; message: string }
  | ({ ok: false; reason: "duplicate"; fileSha256: string } & IntakeExisting)
  | { ok: false; reason: "failed"; code: "job_not_created" | "storage_failed" | "path_not_saved" };

export async function intakeIncomingFile(args: {
  supabase: Supabase;
  organizationId: string;
  bytes: Uint8Array;
  filename: string | null | undefined;
  origin: IntakeOrigin;
}): Promise<IntakeResult> {
  const { supabase, organizationId, bytes, origin } = args;

  const detection = detectIncomingUpload(bytes);
  if (!detection.ok) {
    logImportEvent({
      event: "upload_rejected",
      kind: "incoming_invoice",
      organizationId,
      bytes: bytes.length,
      errorCode: detection.code,
    });
    return { ok: false, reason: "rejected", code: detection.code, message: detection.reason };
  }

  const { fileType } = detection;
  const fileSha256 = sha256Hex(bytes);

  const duplicate = await existingForHash(supabase, organizationId, fileSha256);
  if (duplicate) return { ok: false, reason: "duplicate", fileSha256, ...duplicate };

  const { data: job, error: jobError } = await supabase
    .from("import_jobs")
    .insert({
      organization_id: organizationId,
      kind: "incoming_invoice",
      file_type: fileType,
      file_sha256: fileSha256,
      original_filename: sanitizeFilename(args.filename),
      origin,
    })
    .select("id")
    .single();

  if (jobError || !job) {
    // Zwei gleichzeitige Eingaenge derselben Datei: Der Unique-Index am Job
    // entscheidet, der Verlierer bekommt denselben Verweis wie oben.
    if (jobError?.code === "23505") {
      const winner = await existingForHash(supabase, organizationId, fileSha256);
      if (winner) return { ok: false, reason: "duplicate", fileSha256, ...winner };
    }
    return { ok: false, reason: "failed", code: "job_not_created" };
  }

  const path = sourcePath(organizationId, job.id, fileType);
  const { error: uploadError } = await supabase.storage
    .from(ARTIFACT_BUCKET)
    .upload(path, bytes, { contentType: SOURCE_CONTENT_TYPE[fileType], upsert: false });

  if (uploadError) {
    // Anders als im Ausgangs-Import (Spec 10) bleibt der Job hier nicht
    // stehen: Er traegt den Fingerabdruck, und der Unique-Index wuerde jeden
    // erneuten Versuch mit derselben Datei als Duplikat abweisen. `uploaded →
    // failed` kennt die Statusmaschine nicht; der Job hat ohnehin keine Datei,
    // es gibt keine Spur zu bewahren.
    await supabase.from("import_jobs").delete().eq("id", job.id).eq("organization_id", organizationId);
    logImportEvent({ event: "upload_failed", kind: "incoming_invoice", organizationId, jobId: job.id });
    return { ok: false, reason: "failed", code: "storage_failed" };
  }

  const { error: pathError } = await supabase
    .from("import_jobs")
    .update({ source_path: path })
    .eq("id", job.id)
    .eq("organization_id", organizationId);

  if (pathError) return { ok: false, reason: "failed", code: "path_not_saved" };

  logImportEvent({
    event: "uploaded",
    kind: "incoming_invoice",
    organizationId,
    jobId: job.id,
    fileType,
    bytes: bytes.length,
  });

  return { ok: true, jobId: job.id, fileType, bytes: bytes.length, fileSha256 };
}

/** Gibt es diese Datei im Mandanten schon — als Beleg oder als laufender Job? */
export async function existingForHash(
  supabase: Supabase,
  organizationId: string,
  fileSha256: string,
): Promise<IntakeExisting | null> {
  const { data: invoice } = await supabase
    .from("incoming_invoices")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("file_sha256", fileSha256)
    .maybeSingle();

  if (invoice) return { invoiceId: invoice.id, jobId: null };

  const { data: running } = await supabase
    .from("import_jobs")
    .select("id, incoming_invoice_id")
    .eq("organization_id", organizationId)
    .eq("kind", "incoming_invoice")
    .eq("file_sha256", fileSha256)
    .neq("status", "failed")
    .maybeSingle();

  return running ? { invoiceId: running.incoming_invoice_id, jobId: running.id } : null;
}
