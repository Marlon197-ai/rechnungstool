import { requireActiveOrgForApi } from "@/lib/tenant/active-org";
import { getSessionUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { advanceImportJob } from "@/lib/import/stage";
import { ADVANCE_LIMIT, checkRateLimit } from "@/lib/rate-limit";

/**
 * Eine Stufe weiter (guidelines 003).
 *
 * Das Frontend stoesst diese Route an und beobachtet den Status ueber Realtime
 * — es gibt keinen Scheduler und keine Queue. Was die Stufe tut, haengt am
 * Dateityp und steht in `lib/import/stage.ts`; dieser Handler macht nur die
 * drei Dinge, die zu einem Handler gehoeren: anmelden, begrenzen, zuordnen.
 *
 * `POST` und nicht `GET`, weil der Aufruf Zustand aendert.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_request: Request, ctx: RouteContext<"/api/imports/[id]/advance">) {
  const { id } = await ctx.params;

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

  const limit = checkRateLimit(`advance:${user.id}`, ADVANCE_LIMIT);
  if (!limit.allowed) {
    return Response.json(
      { error: "Zu viele Anfragen in kurzer Zeit. Bitte kurz warten." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  const supabase = await createClient();

  // Zusaetzlich zur RLS explizit auf den Mandanten filtern (Defense in Depth,
  // wie in `active-org.ts`). Ein fremder Job ist damit nicht „verboten",
  // sondern schlicht nicht vorhanden — 404 statt 403 verraet auch nicht, dass
  // es ihn gibt.
  const { data: job } = await supabase
    .from("import_jobs")
    .select("*")
    .eq("id", id)
    .eq("organization_id", activeOrg.id)
    // Ein Eingangs-Job laeuft ueber `/api/incoming/[id]/advance` — hier
    // koennte ihn die Ausgangs-Stufe sonst auf `uploaded` zuruecksetzen.
    .eq("kind", "outgoing_draft")
    .maybeSingle();

  if (!job) {
    return Response.json({ error: "Dieser Import existiert nicht." }, { status: 404 });
  }

  const outcome = await advanceImportJob(job, activeOrg.id);

  return Response.json(outcome, { status: outcome.error === null ? 200 : 422 });
}
