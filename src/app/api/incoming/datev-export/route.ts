import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { checkRateLimit, DATEV_EXPORT_LIMIT } from "@/lib/rate-limit";
import { requireActiveOrgForApi } from "@/lib/tenant/active-org";
import { MAX_EXPORT_INVOICES } from "@/lib/incoming/datev/queries";
import { runDatevExport } from "@/lib/incoming/datev/run";

/**
 * DATEV-Exportlauf starten (Spec 22). `POST` mit der bestaetigten Auswahl aus
 * der Vorschau. Die Datenbank prueft in `export_incoming_invoices` alles noch
 * einmal — dieser Handler ist nicht die Grenze, nur der Weg dorthin.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const requestSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(MAX_EXPORT_INVOICES),
});

export async function POST(request: Request) {
  const org = await requireActiveOrgForApi();
  if (org.response) return org.response;
  const activeOrg = org.org;

  // Vor dem Body (Muster Spec 09): Der Zaehler zieht sein Token ohnehin.
  const user = await getSessionUser();
  const limit = checkRateLimit(`datev-export:${user?.id ?? activeOrg.id}`, DATEV_EXPORT_LIMIT);
  if (!limit.allowed) {
    return Response.json(
      { error: `Zu viele Exportläufe in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.` },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }

  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json(
      { error: `Ungültige Auswahl. Ein Lauf umfasst 1 bis ${MAX_EXPORT_INVOICES} Belege.` },
      { status: 422 },
    );
  }

  const supabase = await createClient();
  const result = await runDatevExport(supabase, activeOrg.id, parsed.data.ids);

  if (!result.ok) {
    return Response.json(
      { error: result.error, code: result.code, excluded: result.excluded ?? [] },
      { status: result.status },
    );
  }
  return Response.json({ exportId: result.exportId, itemCount: result.itemCount }, { status: 201 });
}
