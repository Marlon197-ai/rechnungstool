import { isUuid } from "@/lib/invoice/selection";
import { loadQuoteMailDraft } from "@/lib/mail/document";
import { guardMailDraftRequest, mailDraftResponse } from "@/lib/mail/response";
import { isForeignOrigin } from "@/lib/mail/guards";
import { requireActiveOrgForApi } from "@/lib/tenant/active-org";

/**
 * Mail-Entwurf (`.eml`) zu einem Angebot mit abgelegtem PDF (Spec 24,
 * guidelines 036). Ohne PDF und fuer fremde Angebote: 404.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: RouteContext<"/api/quotes/[id]/mail-draft">) {
  const { id } = await ctx.params;

  const org = await requireActiveOrgForApi();
  if (org.response) return org.response;

  const blocked = await guardMailDraftRequest(isForeignOrigin(request));
  if (blocked) return blocked;

  if (!isUuid(id)) {
    return Response.json({ error: "Dieses Angebot existiert nicht." }, { status: 404 });
  }

  const draft = await loadQuoteMailDraft(id, org.org.id);
  if (!draft) {
    return Response.json(
      { error: "Zu diesem Angebot lässt sich kein Mail-Entwurf erzeugen." },
      { status: 404 },
    );
  }

  return mailDraftResponse(draft, org.org.id);
}
