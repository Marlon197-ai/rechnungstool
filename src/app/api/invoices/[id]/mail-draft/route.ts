import { isArtifactFormat, type ArtifactFormat } from "@/lib/invoice/artifacts";
import { isUuid } from "@/lib/invoice/selection";
import { guardMailDraftRequest, mailDraftResponse } from "@/lib/mail/response";
import { isForeignOrigin } from "@/lib/mail/guards";
import { loadInvoiceMailDraft } from "@/lib/mail/document";
import { requireActiveOrgForApi } from "@/lib/tenant/active-org";

/**
 * Mail-Entwurf (`.eml`) zu einer festgeschriebenen Rechnung oder einem
 * Stornobeleg (Spec 24, guidelines 036). `?format=zugferd|xrechnung` wie beim
 * Download. Entwuerfe, stornierte Originale und fremde Belege: 404.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: RouteContext<"/api/invoices/[id]/mail-draft">) {
  const { id } = await ctx.params;

  const org = await requireActiveOrgForApi();
  if (org.response) return org.response;

  const blocked = await guardMailDraftRequest(isForeignOrigin(request));
  if (blocked) return blocked;

  if (!isUuid(id)) {
    return Response.json({ error: "Diese Rechnung existiert nicht." }, { status: 404 });
  }

  const raw = new URL(request.url).searchParams.get("format");
  const format: ArtifactFormat = isArtifactFormat(raw) ? raw : "zugferd";

  const draft = await loadInvoiceMailDraft(id, org.org.id, format);
  if (!draft) {
    return Response.json(
      { error: "Zu dieser Rechnung lässt sich kein Mail-Entwurf erzeugen." },
      { status: 404 },
    );
  }

  return mailDraftResponse(draft, org.org.id);
}
