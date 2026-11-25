import {
  buildPreviewPdf,
  ensureArtifact,
  FinalizeContextError,
  loadContext,
} from "@/lib/invoice/finalize";
import { signedArtifactUrl } from "@/lib/invoice/archive";
import { checkRateLimit } from "@/lib/rate-limit";

/**
 * Liefert das PDF, das die Vorschau anzeigt (WYSIWYG, Spec 07).
 *
 * Zwei Faelle, ein Endpunkt:
 *
 *  - **Entwurf**: das Dokument wird frisch erzeugt — dasselbe, das der
 *    Preflight geprueft hat. Neu erzeugen statt zwischenspeichern ist hier
 *    richtig: Die Erzeugung ist deterministisch und byte-stabil (Spec 06), ein
 *    Cache koennte dagegen veralten und dem Nutzer ein Dokument zeigen, das
 *    nicht mehr zu seinem Entwurf passt.
 *  - **Finalisiert**: das archivierte Artefakt aus dem Storage. Ab hier gilt
 *    ausschliesslich, was archiviert wurde — nicht, was der Generator heute
 *    erzeugen wuerde.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: RouteContext<"/api/invoices/[id]/preview">) {
  const { id } = await ctx.params;

  try {
    const context = await loadContext(id);

    if (context.invoice.status !== "draft" && context.invoice.artifact_pdf_path) {
      // Review A-M1: nur das bestaetigte Archiv-Objekt.
      const check = await ensureArtifact(context, "zugferd_pdf");
      if (!check.ok) {
        return Response.json(
          { error: `Das archivierte Dokument wird nicht angezeigt: ${check.message}` },
          { status: 409 },
        );
      }
      const url = await signedArtifactUrl(context.invoice.artifact_pdf_path);
      if (!url) {
        return Response.json({ error: "Das archivierte Dokument ist nicht abrufbar." }, { status: 404 });
      }
      return Response.redirect(url, 307);
    }

    // Das Limit sitzt **hier** und nicht am Anfang der Funktion: Der Zweig
    // darueber liefert nur eine signierte URL auf ein laengst archiviertes
    // Objekt und ist damit derselbe billige Vorgang wie jeder andere
    // Listenaufruf — ihn zu drosseln wuerde das Ansehen festgeschriebener
    // Belege begrenzen, ohne etwas zu schuetzen. Gezaehlt wird die Erzeugung
    // (Review 23.08.2026, Befund N1 — dieselbe Luecke wie in der
    // Storno-Vorschau, deshalb derselbe Zaehler).
    const limit = await checkRateLimit("preview");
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

    const pdf = await buildPreviewPdf(context);

    if (Array.isArray(pdf)) {
      return Response.json({ problems: pdf }, { status: 422 });
    }

    return new Response(pdf as unknown as BodyInit, {
      headers: {
        "content-type": "application/pdf",
        // Inline: Das PDF ist die Vorschau-Buehne, kein Download.
        "content-disposition": "inline; filename=\"vorschau.pdf\"",
        // Eine Vorschau eines Entwurfs darf nie aus dem Cache kommen — der
        // Entwurf aendert sich, das Dokument muss mitziehen.
        "cache-control": "no-store",
      },
    });
  } catch (error: unknown) {
    if (error instanceof FinalizeContextError) {
      return Response.json({ error: error.message }, { status: 403 });
    }
    throw error;
  }
}
