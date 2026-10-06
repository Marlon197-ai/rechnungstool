import { requireActiveOrgForApi } from "@/lib/tenant/active-org";
import { getSessionUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { advanceIncomingJob } from "@/lib/incoming/stage";
import { checkRateLimit, INCOMING_ADVANCE_LIMIT } from "@/lib/rate-limit";

/**
 * Eine Stufe der Eingangs-Pipeline weiter (Spec 18, guidelines 003).
 *
 * `id` ist der Upload-Job. Die Antwort sagt mit `next`, ob noch eine Stufe
 * aussteht; das Frontend ruft dann erneut auf. Fehler kommen als Code und
 * Meldung — nie als Stacktrace oder Dokumentinhalt.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_request: Request, ctx: RouteContext<"/api/incoming/[id]/advance">) {
  const { id } = await ctx.params;

  const org = await requireActiveOrgForApi();
  if (org.response) return org.response;
  const activeOrg = org.org;

  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Nicht angemeldet." }, { status: 401 });

  const limit = checkRateLimit(`incoming-advance:${user.id}`, INCOMING_ADVANCE_LIMIT);
  if (!limit.allowed) {
    return Response.json(
      { error: "Zu viele Anfragen in kurzer Zeit. Bitte kurz warten." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  const supabase = await createClient();

  // Defense in Depth wie in `/api/imports/[id]/advance`: Mandant und Richtung
  // explizit, ein fremder oder ausgehender Job ist schlicht nicht vorhanden.
  const { data: job } = await supabase
    .from("import_jobs")
    .select("*")
    .eq("id", id)
    .eq("organization_id", activeOrg.id)
    .eq("kind", "incoming_invoice")
    .maybeSingle();

  if (!job) {
    return Response.json({ error: "Dieser Upload existiert nicht." }, { status: 404 });
  }

  const outcome = await advanceIncomingJob(job, activeOrg.id);
  return Response.json(outcome, { status: outcome.status === "failed" ? 422 : 200 });
}
