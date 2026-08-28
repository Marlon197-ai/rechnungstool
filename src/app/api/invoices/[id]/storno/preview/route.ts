import {
  buildDraftPdf,
  FinalizeContextError,
  loadContext,
  placeholderNumber,
} from "@/lib/invoice/finalize";
import { parseStornoReason, StornoBuildError } from "@/lib/invoice/storno";
import { stornoDraftFor, stornoGuard } from "@/lib/invoice/storno-flow";
import { checkRateLimit, PREVIEW_LIMIT } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/auth/session";

/**
 * Das Vorschau-PDF des Gegenbelegs (Spec 08).
 *
 * Erzeugt aus demselben Draft, den der Vorgang spaeter festschreibt — nur mit
 * der Platzhalter-Nummer aus Spec 07 statt einer echten. Es gibt dafuer
 * bewusst **keine** Zeile in der Datenbank: Eine Vorschau, die schon etwas
 * anlegt, hinterlaesst bei jedem Abbruch eine Leiche in der Rechnungsliste.
 *
 * Der Grund (BT-22) kommt als Query-Parameter, weil er im Dokument steht: Ohne
 * ihn zeigte die Vorschau einen anderen Beleg als den, der entsteht.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: RouteContext<"/api/invoices/[id]/storno/preview">) {
  const { id } = await ctx.params;

  // Vor der Erzeugung, nicht danach: Jeder Aufruf baut ein vollstaendiges
  // PDF/A, die Antwort ist `no-store`, und der Grund steht im Query — ein
  // Nachladen in Schleife braucht nicht einmal dieselbe Adresse. Die
  // Vorschau-*Seite* zaehlt seit B3 mit, diese Route bis zum Review am
  // 23.08.2026 nicht (Befund N1); geschuetzt war damit die Haelfte des Wegs.
  // 401 wie im Vorgang selbst und wie in `export`, `download` und den
  // Import-Routen (Review 27.08.2026, R5): Eine fehlende Sitzung ist kein
  // verweigerter Zugriff. 403 bleibt dem `FinalizeContextError` unten.
  const user = await getSessionUser();
  if (!user) {
    return Response.json(
      { problems: [{ source: "invoice", message: "Nicht angemeldet." }] },
      { status: 401 },
    );
  }

  const limit = checkRateLimit(`preview:${user.id}`, PREVIEW_LIMIT);
  if (!limit.allowed) {
    return Response.json(
      {
        problems: [
          {
            source: "invoice",
            message: `Zu viele Vorschauen in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.`,
          },
        ],
      },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }

  // Derselbe Massstab wie im Vorgang selbst: Was hier noch eine Vorschau
  // ergaebe, sich anschliessend aber nicht festschreiben liesse, waere kein
  // WYSIWYG (Review 06.08.2026, Befund B5).
  const parsedReason = parseStornoReason(new URL(request.url).searchParams.get("grund"));
  if (!parsedReason.ok) {
    return Response.json(
      { problems: [{ source: "invoice", message: parsedReason.message }] },
      { status: 422 },
    );
  }
  const reason = parsedReason.reason;

  try {
    const context = await loadContext(id);

    const guard = stornoGuard(context.invoice);
    if (!guard.ok) {
      return Response.json({ problems: [{ source: "invoice", message: guard.message }] }, { status: 422 });
    }

    const draft = stornoDraftFor(context, reason);
    const pdf = await buildDraftPdf(draft, placeholderNumber(context.profile, draft.issueDate));

    if (Array.isArray(pdf)) {
      return Response.json({ problems: pdf }, { status: 422 });
    }

    return new Response(pdf as unknown as BodyInit, {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": 'inline; filename="storno-vorschau.pdf"',
        // Der Grund kann sich aendern, das Dokument zieht mit — nie aus dem Cache.
        "cache-control": "no-store",
      },
    });
  } catch (error: unknown) {
    if (error instanceof FinalizeContextError) {
      return Response.json({ error: error.message }, { status: 403 });
    }
    if (error instanceof StornoBuildError) {
      return Response.json({ problems: [{ source: "invoice", message: error.message }] }, { status: 422 });
    }
    throw error;
  }
}
