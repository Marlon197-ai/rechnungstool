import { requireActiveOrgForApi } from "@/lib/tenant/active-org";
import { getSessionUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { CsvPurchaseOrderSource, MAX_CSV_BYTES, readPurchaseOrderCsv } from "@/lib/incoming/po-source/csv";
import { syncPurchaseOrders } from "@/lib/incoming/po-source/sync";
import { checkRateLimit, PO_IMPORT_LIMIT } from "@/lib/rate-limit";

/**
 * Bestellimport per CSV (Spec 21).
 *
 * Session → Rate-Limit → Groesse → **Inhalt pruefen** (UTF-8, Kopfzeile wie
 * die Vorlage) → Sync. Die Datei wird nicht gespeichert: Sie ist ein
 * Transportformat, die Bestellungen stehen danach in der Datenbank.
 * Geschrieben wird ueber die Session des Nutzers, die RLS entscheidet.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const org = await requireActiveOrgForApi();
  if (org.response) return org.response;
  const activeOrg = org.org;

  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Nicht angemeldet." }, { status: 401 });

  const limit = checkRateLimit(`po-import:${user.id}`, PO_IMPORT_LIMIT);
  if (!limit.allowed) {
    return Response.json(
      { error: "Zu viele Importe in kurzer Zeit. Bitte kurz warten." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  if (Number(request.headers.get("content-length") ?? 0) > MAX_CSV_BYTES + 8 * 1024) {
    return Response.json({ code: "file_too_large", error: "Die Datei ist zu groß." }, { status: 413 });
  }

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return Response.json({ error: "Es wurde keine Datei übermittelt." }, { status: 422 });
  }

  const read = readPurchaseOrderCsv(new Uint8Array(await file.arrayBuffer()));
  if (!read.ok) {
    return Response.json({ code: read.code, error: read.reason }, { status: read.code === "file_too_large" ? 413 : 415 });
  }

  const supabase = await createClient();
  const result = await syncPurchaseOrders(supabase, activeOrg.id, new CsvPurchaseOrderSource(read), {
    rowsTotal: read.rowsTotal,
    rejectedBySource: read.rejectedOrders,
  });

  return Response.json(result, { status: 200 });
}
