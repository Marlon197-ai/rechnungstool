import { requireActiveOrgForApi } from "@/lib/tenant/active-org";
import { getSessionUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { MAX_UPLOAD_BYTES } from "@/lib/import/source";
import { intakeIncomingFile, type IntakeExisting } from "@/lib/incoming/intake";
import { checkRateLimit } from "@/lib/rate-limit";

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
  const limit = await checkRateLimit("incoming-upload");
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

  const result = await intakeIncomingFile({
    supabase: await createClient(),
    organizationId: activeOrg.id,
    bytes: new Uint8Array(await file.arrayBuffer()),
    filename: file.name,
    origin: "upload",
  });

  if (result.ok) {
    return Response.json({ id: result.jobId, fileType: result.fileType, status: "uploaded" }, { status: 201 });
  }

  switch (result.reason) {
    case "rejected":
      return Response.json({ code: result.code, error: result.message }, { status: 415 });
    case "duplicate":
      return duplicateResponse(result);
    case "failed":
      return result.code === "storage_failed"
        ? Response.json({ error: "Die Datei konnte nicht abgelegt werden." }, { status: 502 })
        : Response.json({ error: "Der Upload konnte nicht angelegt werden." }, { status: 500 });
  }
}

function duplicateResponse(existing: IntakeExisting): Response {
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
