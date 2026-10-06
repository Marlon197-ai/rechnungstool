import { requireActiveOrgForApi } from "@/lib/tenant/active-org";
import { getSessionUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import {
  MAX_UPLOAD_BYTES,
  SOURCE_CONTENT_TYPE,
  sanitizeFilename,
  sourcePath,
} from "@/lib/import/source";
import { detectIncomingUpload, sha256Hex } from "@/lib/incoming/upload";
import { checkRateLimit, UPLOAD_LIMIT } from "@/lib/rate-limit";
import { logImportEvent } from "@/lib/import/log";

/**
 * Upload einer Eingangsrechnung (Spec 18, Stufe 0).
 *
 * Dieselbe Reihenfolge wie `/api/imports` (Spec 10) — Session → Rate-Limit →
 * Groesse → **Inhalt pruefen** → Job → Datei → Pfad —, ergaenzt um den
 * Fingerabdruck: Eine Datei, die im Mandanten schon als Beleg oder als
 * laufender Job existiert, erzeugt weder Zeile noch Storage-Objekt, sondern
 * ein `409` mit Verweis.
 *
 * Der Upload laeuft ueber die Session des Nutzers; die Storage-Policy
 * `invoice_import_sources_insert` laesst nur den Pfad des eigenen, noch
 * dateilosen Jobs zu.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MULTIPART_OVERHEAD = 8 * 1024;

function tooLarge(): Response {
  return Response.json(
    {
      code: "file_too_large",
      error: `Die Datei ist größer als ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
    },
    { status: 413 },
  );
}

export async function POST(request: Request) {
  const org = await requireActiveOrgForApi();
  if (org.response) return org.response;
  const activeOrg = org.org;

  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Nicht angemeldet." }, { status: 401 });

  // Eigener Zaehler neben dem Ausgangs-Import: Wer hier viel hochlaedt, soll
  // nicht zugleich den Ausgangs-Import sperren — und umgekehrt.
  const limit = checkRateLimit(`incoming-upload:${user.id}`, UPLOAD_LIMIT);
  if (!limit.allowed) {
    return Response.json(
      { error: "Zu viele Uploads in kurzer Zeit. Bitte kurz warten." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD) {
    return tooLarge();
  }

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");

  if (!(file instanceof File)) {
    return Response.json({ error: "Es wurde keine Datei übermittelt." }, { status: 422 });
  }
  if (file.size > MAX_UPLOAD_BYTES) return tooLarge();

  const bytes = new Uint8Array(await file.arrayBuffer());
  const detection = detectIncomingUpload(bytes);

  if (!detection.ok) {
    logImportEvent({
      event: "upload_rejected",
      kind: "incoming_invoice",
      organizationId: activeOrg.id,
      bytes: bytes.length,
      errorCode: detection.code,
    });
    return Response.json({ code: detection.code, error: detection.reason }, { status: 415 });
  }

  const { fileType } = detection;
  const fileSha256 = sha256Hex(bytes);
  const supabase = await createClient();

  const duplicate = await existingForHash(supabase, activeOrg.id, fileSha256);
  if (duplicate) return duplicateResponse(duplicate);

  const { data: job, error: jobError } = await supabase
    .from("import_jobs")
    .insert({
      organization_id: activeOrg.id,
      kind: "incoming_invoice",
      file_type: fileType,
      file_sha256: fileSha256,
      original_filename: sanitizeFilename(file.name),
    })
    .select("id")
    .single();

  if (jobError || !job) {
    // Zwei gleichzeitige Uploads derselben Datei: Der Unique-Index am Job
    // entscheidet, der Verlierer bekommt denselben Verweis wie oben.
    if (jobError?.code === "23505") {
      const winner = await existingForHash(supabase, activeOrg.id, fileSha256);
      if (winner) return duplicateResponse(winner);
    }
    return Response.json({ error: "Der Upload konnte nicht angelegt werden." }, { status: 500 });
  }

  const path = sourcePath(activeOrg.id, job.id, fileType);
  const { error: uploadError } = await supabase.storage
    .from(ARTIFACT_BUCKET)
    .upload(path, bytes, { contentType: SOURCE_CONTENT_TYPE[fileType], upsert: false });

  if (uploadError) {
    // Anders als im Ausgangs-Import (Spec 10) bleibt der Job hier nicht
    // stehen: Er traegt den Fingerabdruck, und der Unique-Index wuerde jeden
    // erneuten Versuch mit derselben Datei als Duplikat abweisen. `uploaded →
    // failed` kennt die Statusmaschine nicht; der Job hat ohnehin keine Datei,
    // es gibt keine Spur zu bewahren.
    await supabase
      .from("import_jobs")
      .delete()
      .eq("id", job.id)
      .eq("organization_id", activeOrg.id);
    logImportEvent({ event: "upload_failed", kind: "incoming_invoice", organizationId: activeOrg.id, jobId: job.id });
    return Response.json({ error: "Die Datei konnte nicht abgelegt werden." }, { status: 502 });
  }

  const { error: pathError } = await supabase
    .from("import_jobs")
    .update({ source_path: path })
    .eq("id", job.id)
    .eq("organization_id", activeOrg.id);

  if (pathError) {
    return Response.json({ error: "Der Upload konnte nicht angelegt werden." }, { status: 500 });
  }

  logImportEvent({
    event: "uploaded",
    kind: "incoming_invoice",
    organizationId: activeOrg.id,
    jobId: job.id,
    fileType,
    bytes: bytes.length,
  });

  return Response.json({ id: job.id, fileType, status: "uploaded" }, { status: 201 });
}

type Existing = { invoiceId: string | null; jobId: string | null };

/** Gibt es diese Datei im Mandanten schon — als Beleg oder als laufender Job? */
async function existingForHash(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  fileSha256: string,
): Promise<Existing | null> {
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

function duplicateResponse(existing: Existing): Response {
  return Response.json(
    {
      code: "duplicate_file",
      error: "Diese Datei wurde bereits hochgeladen.",
      invoiceId: existing.invoiceId,
      jobId: existing.jobId,
    },
    { status: 409 },
  );
}
