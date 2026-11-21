import { signedArtifactUrl } from "@/lib/invoice/archive";
import { isUuid } from "@/lib/invoice/selection";
import { quotePdfFileName } from "@/lib/quote/pdf";
import { createClient } from "@/lib/supabase/server";
import { requireActiveOrgForApi } from "@/lib/tenant/active-org";

/**
 * Abgelegtes Angebots-PDF (Spec 23 B, guidelines 035 P. 8).
 *
 * Wie `api/invoices/[id]/download`: Weiterleitung auf eine kurzlebige Signed
 * URL aus der Session des Nutzers. Die Mandantentrennung haengt an der
 * `select`-Policy auf `storage.objects`; der Filter auf `organization_id`
 * kommt zusaetzlich obendrauf. `?download=1` liefert die Datei als Download,
 * ohne Parameter oeffnet der Browser sie inline.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SIGNED_URL_TTL_SECONDS = 60;

export async function GET(request: Request, ctx: RouteContext<"/api/quotes/[id]/pdf">) {
  const { id } = await ctx.params;

  const org = await requireActiveOrgForApi();
  if (org.response) return org.response;

  if (!isUuid(id)) {
    return Response.json({ error: "Dieses Angebot existiert nicht." }, { status: 404 });
  }

  const supabase = await createClient();
  const { data: quote } = await supabase
    .from("quotes")
    .select("number, pdf_path, pdf_sha256")
    .eq("id", id)
    .eq("organization_id", org.org.id)
    .maybeSingle();

  if (!quote) {
    return Response.json({ error: "Dieses Angebot existiert nicht." }, { status: 404 });
  }

  // Nur ein bestaetigtes PDF wird ausgeliefert — ein reservierter, aber nicht
  // bestaetigter Upload ist kein Beleg.
  if (!quote.pdf_path || !quote.pdf_sha256 || !quote.number) {
    return Response.json(
      { error: "Zu diesem Angebot ist noch kein PDF abgelegt." },
      { status: 404 },
    );
  }

  const download = new URL(request.url).searchParams.get("download") === "1";
  const url = await signedArtifactUrl(
    quote.pdf_path,
    SIGNED_URL_TTL_SECONDS,
    download ? quotePdfFileName(quote.number) : undefined,
  );

  if (!url) {
    return Response.json({ error: "Das Angebots-PDF ist nicht abrufbar." }, { status: 404 });
  }

  return Response.redirect(url, 307);
}
