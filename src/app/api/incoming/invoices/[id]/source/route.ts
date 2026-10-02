import { requireActiveOrgForApi } from "@/lib/tenant/active-org";
import { createClient } from "@/lib/supabase/server";
import { signedArtifactUrl } from "@/lib/invoice/archive";
import { isExpectedSourcePath } from "@/lib/import/source";

/**
 * Quelldatei eines Eingangsbelegs (Spec 18) — als kurzlebige Signed URL.
 *
 * Immer als **Download** (`download`-Name gesetzt): Eine fremde XML oder PDF
 * wird nie inline aus einer Origin gerendert, der der Nutzer vertraut
 * (`rules/security.md`, Datei-Upload). Die Signatur entsteht aus der Session;
 * Storage stellt sie nur aus, wenn die Select-Policy fuer den Pfad greift.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SIGNED_URL_TTL_SECONDS = 60;

export async function GET(_request: Request, ctx: RouteContext<"/api/incoming/invoices/[id]/source">) {
  const { id } = await ctx.params;

  const org = await requireActiveOrgForApi();
  if (org.response) return org.response;
  const activeOrg = org.org;

  const supabase = await createClient();
  const { data: job } = await supabase
    .from("import_jobs")
    .select("id, organization_id, file_type, source_path")
    .eq("incoming_invoice_id", id)
    .eq("organization_id", activeOrg.id)
    .eq("kind", "incoming_invoice")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  // Der Pfad wird nachgerechnet, nicht geglaubt (Spec 10, Review 29.08.2026).
  if (!job?.source_path || !isExpectedSourcePath(job)) {
    return Response.json({ error: "Zu diesem Beleg gibt es keine Quelldatei." }, { status: 404 });
  }

  const extension = job.file_type === "pdf" ? "pdf" : "xml";
  const url = await signedArtifactUrl(job.source_path, SIGNED_URL_TTL_SECONDS, `eingangsbeleg.${extension}`);

  if (!url) {
    return Response.json({ error: "Die Quelldatei ist nicht abrufbar." }, { status: 404 });
  }

  return Response.redirect(url, 307);
}
