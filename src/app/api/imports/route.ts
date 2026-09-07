import { requireActiveOrgForApi } from "@/lib/tenant/active-org";
import { getSessionUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import {
  detectFileType,
  sanitizeFilename,
  sourcePath,
  MAX_UPLOAD_BYTES,
  SOURCE_CONTENT_TYPE,
} from "@/lib/import/source";
import { checkRateLimit, UPLOAD_LIMIT } from "@/lib/rate-limit";
import { logImportEvent } from "@/lib/import/log";

/**
 * Upload einer Quelldatei (Spec 10, Stufe 0 der Pipeline).
 *
 * Die Reihenfolge in diesem Handler ist die eigentliche Aussage:
 *
 *   Session → Rate-Limit → Bytes lesen → **Inhalt pruefen** → Job anlegen
 *   → Datei ablegen → Job mit Pfad versehen
 *
 * Geprueft wird, bevor irgendetwas entsteht. Der Job wird vor der Datei
 * angelegt, weil sein `id` im Pfad steht; bleibt der Upload danach stecken,
 * steht ein Job ohne `source_path` da — sichtbar, wiederholbar und ohne
 * verwaiste Datei. Andersherum laege eine Datei im Bucket, die niemand mehr
 * findet, und der Bucket kennt kein `delete` (Spec 07).
 *
 * Der Upload laeuft ueber die **Session des Nutzers** — die Storage-RLS
 * entscheidet, nicht dieser Handler (`rules/security.md`).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Zuschlag fuer den Multipart-Umschlag (Boundary, Feld-Header, Dateiname).
 *
 * Der Body ist immer etwas groesser als die Datei darin — bei einem Feld sind
 * das ein paar hundert Bytes. Ohne diesen Zuschlag wuerde eine Datei, die das
 * Limit exakt ausschoepft, am Vorfilter scheitern, und zwar mit der Begruendung
 * „zu gross", obwohl sie es nicht ist. Knapp bemessen: Je groesser der
 * Zuschlag, desto breiter das Fenster, in dem eine zu grosse Datei am
 * Vorfilter vorbeikommt und erst beim Parsen auffaellt.
 */
const MULTIPART_OVERHEAD = 8 * 1024;

function tooLargeMessage(): string {
  return `Die Datei ist groesser als ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`;
}

export async function POST(request: Request) {
  // 401 (keine Sitzung), 409 (kein Mandant) oder 503 (nicht pruefbar) — die
  // drei Faelle liefen bis zum Review 06.09.2026 gemeinsam als 401 heraus (S2).
  const org = await requireActiveOrgForApi();
  if (org.response) return org.response;
  const activeOrg = org.org;

  // Der Zaehler haengt am Nutzer und nicht am Mandanten (Befund S5 aus dem
  // Spec-11-Review). `rate-limit.ts` nennt als Zweck, „dass ein einzelner
  // Nutzer die Pipeline nicht in einer Schleife flutet" — genau so schluesseln
  // die sechs uebrigen Endpunkte, hier lief es als einziges anders. Der Nutzer
  // steht nach `requireActiveOrgForApi()` fest (ohne Sitzung waere oben schon
  // 401 herausgegangen) und kommt aus demselben `cache()`, kostet also keinen
  // zweiten Roundtrip.
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Nicht angemeldet." }, { status: 401 });

  const limit = checkRateLimit(`upload:${user.id}`, UPLOAD_LIMIT);
  if (!limit.allowed) {
    return Response.json(
      { error: "Zu viele Uploads in kurzer Zeit. Bitte kurz warten." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  // Zuerst der Umschlag, dann der Inhalt: `Content-Length` steht im Header und
  // ist lesbar, **bevor** der Body angefasst wird. Das ist nicht nur billiger,
  // es ist der einzige Punkt, an dem eine zu grosse Datei ueberhaupt noch mit
  // einer verstaendlichen Meldung abgewiesen werden kann — `formData()` wirft
  // oberhalb von rund 10 MB selbst, und aus diesem Wurf laesst sich hinterher
  // nicht mehr ablesen, ob der Body zu gross oder kaputt war.
  //
  // Eine Umgehung ist das nicht: Ein gefaelschter Header kommt nur bis hier,
  // die verbindliche Pruefung steht unten an den tatsaechlichen Bytes.
  const declaredLength = Number(request.headers.get("content-length") ?? 0);

  if (declaredLength > MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD) {
    return Response.json({ error: tooLargeMessage() }, { status: 413 });
  }

  const form = await request.formData().catch(() => null);

  if (!form) {
    return Response.json(
      { error: "Die Uebertragung war unvollstaendig. Bitte erneut versuchen." },
      { status: 422 },
    );
  }

  const file = form.get("file");

  if (!(file instanceof File)) {
    return Response.json({ error: "Es wurde keine Datei uebermittelt." }, { status: 422 });
  }

  // `size` kommt aus dem Multipart-Header und ist eine Behauptung. Die
  // verbindliche Pruefung passiert unten an den echten Bytes.
  if (file.size > MAX_UPLOAD_BYTES) {
    return Response.json({ error: tooLargeMessage() }, { status: 413 });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const detection = detectFileType(bytes);

  if (!detection.ok) {
    logImportEvent({ event: "upload_rejected", organizationId: activeOrg.id, bytes: bytes.length });
    return Response.json({ error: detection.reason }, { status: 415 });
  }

  const { fileType } = detection;
  const originalFilename = sanitizeFilename(file.name);
  const supabase = await createClient();

  const { data: job, error: jobError } = await supabase
    .from("import_jobs")
    .insert({
      organization_id: activeOrg.id,
      file_type: fileType,
      original_filename: originalFilename,
    })
    .select("id")
    .single();

  if (jobError || !job) {
    return Response.json({ error: "Der Import konnte nicht angelegt werden." }, { status: 500 });
  }

  const path = sourcePath(activeOrg.id, job.id, fileType);

  const { error: uploadError } = await supabase.storage
    .from(ARTIFACT_BUCKET)
    .upload(path, bytes, { contentType: SOURCE_CONTENT_TYPE[fileType], upsert: false });

  if (uploadError) {
    // Der Job bleibt bewusst stehen — mit `source_path = null` ist er als
    // unvollstaendig erkennbar. Ihn hier zu loeschen wuerde die Spur
    // verwischen, die man beim Nachsehen braucht.
    logImportEvent({ event: "upload_failed", organizationId: activeOrg.id, jobId: job.id });
    return Response.json({ error: "Die Datei konnte nicht abgelegt werden." }, { status: 502 });
  }

  const { error: pathError } = await supabase
    .from("import_jobs")
    .update({ source_path: path })
    .eq("id", job.id)
    .eq("organization_id", activeOrg.id);

  if (pathError) {
    return Response.json({ error: "Der Import konnte nicht angelegt werden." }, { status: 500 });
  }

  logImportEvent({
    event: "uploaded",
    organizationId: activeOrg.id,
    jobId: job.id,
    fileType,
    bytes: bytes.length,
  });

  return Response.json({ id: job.id, fileType, status: "uploaded" }, { status: 201 });
}
