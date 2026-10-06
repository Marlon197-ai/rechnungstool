import { createClient } from "@/lib/supabase/server";
import { signedArtifactUrl } from "@/lib/invoice/archive";
import { requireActiveOrgForApi } from "@/lib/tenant/active-org";

/**
 * Gespeichertes Paket eines DATEV-Laufs erneut herunterladen (Spec 22) — der
 * Weg fuer eine erneute Uebertragung. Ein zweiter Export derselben Belege ist
 * ausgeschlossen; es gibt nur dieses eine Paket.
 *
 * Als kurzlebige Signed URL aus der Session: Storage stellt sie nur aus, wenn
 * die Select-Policy fuer den Pfad greift.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SIGNED_URL_TTL_SECONDS = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_request: Request, ctx: RouteContext<"/api/incoming/datev-export/[id]">) {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return Response.json({ error: "Unbekannter Exportlauf." }, { status: 404 });

  const org = await requireActiveOrgForApi();
  if (org.response) return org.response;

  const supabase = await createClient();
  const { data: run } = await supabase
    .from("datev_exports")
    .select("storage_path, created_at")
    .eq("id", id)
    .eq("organization_id", org.org.id)
    .maybeSingle();

  // Der Pfad wird nachgerechnet, nicht geglaubt (Muster Spec 10).
  if (!run || run.storage_path !== `${org.org.id}/datev-exports/${id}.zip`) {
    return Response.json({ error: "Unbekannter Exportlauf." }, { status: 404 });
  }

  const day = run.created_at.slice(0, 10);
  const url = await signedArtifactUrl(run.storage_path, SIGNED_URL_TTL_SECONDS, `datev-export-${day}.zip`);
  if (!url) return Response.json({ error: "Das Paket ist derzeit nicht abrufbar." }, { status: 404 });

  return Response.redirect(url, 307);
}
