import { requireActiveOrgForApi } from "@/lib/tenant/active-org";
import { getExportTarget } from "@/lib/invoice/queries";
import { artifactFileName, isArtifactFormat, type ArtifactFormat } from "@/lib/invoice/artifacts";
import { artifactPathFor, carriesFormat } from "@/lib/invoice/export";
import { signedArtifactUrl } from "@/lib/invoice/archive";
import { ensureArtifact, FinalizeContextError, loadContext } from "@/lib/invoice/finalize";

/**
 * Einzel-Download eines archivierten Artefakts (Spec 09).
 *
 * `?format=zugferd` liefert das PDF/A-3, `?format=xrechnung` das XML — die
 * Wahl pro Rechnung aus guidelines 006, hier als Wahl beim Herunterladen.
 *
 * Die Antwort ist eine **Weiterleitung auf eine kurzlebige Signed URL**, kein
 * durchgereichter Bytestrom. Zwei Gruende:
 *
 *  - Die Bytes laufen nicht durch den Node-Prozess. Ein Beleg ist klein, aber
 *    das gilt fuer jeden einzeln und nicht fuer alle gleichzeitig.
 *  - Die Signatur entsteht aus der Session des Nutzers. Storage stellt sie nur
 *    aus, wenn die `select`-Policy auf `storage.objects` fuer diesen Pfad
 *    greift — die Mandantentrennung haengt damit nicht an diesem Handler,
 *    sondern an der RLS (`rules/security.md`). Der explizite `organization_id`-
 *    Filter in der Abfrage kommt zusaetzlich obendrauf.
 *
 * Die URL laeuft nach 60 Sekunden ab: Sie wird unmittelbar vom Browser
 * eingeloest, der ihn ausloesende Klick ist schon passiert.
 *
 * Review A-M1: Umgeleitet wird erst, wenn das Objekt im Archiv nachweislich
 * die Rechnung ist (`ensureArtifact`, bestaetigte Pruefsumme). Ein
 * bestaetigtes Objekt ist weder ersetz- noch loeschbar — die Umleitung danach
 * zeigt also auf genau das gepruefte Dokument.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SIGNED_URL_TTL_SECONDS = 60;

export async function GET(request: Request, ctx: RouteContext<"/api/invoices/[id]/download">) {
  const { id } = await ctx.params;

  // 401 (keine Sitzung), 409 (kein Mandant) oder 503 (nicht pruefbar) — die
  // drei Faelle liefen bis zum Review 06.09.2026 gemeinsam als 401 heraus (S2).
  const org = await requireActiveOrgForApi();
  if (org.response) return org.response;
  const activeOrg = org.org;

  const rawFormat = new URL(request.url).searchParams.get("format");
  const format: ArtifactFormat = isArtifactFormat(rawFormat) ? rawFormat : "zugferd";

  const target = await getExportTarget(id, activeOrg.id);
  if (!target) {
    return Response.json({ error: "Diese Rechnung existiert nicht." }, { status: 404 });
  }

  // Spec 13: Zu einer „sonstigen Rechnung" gibt es kein XML — und das ist eine
  // andere Aussage als „das Dokument fehlt". Die Oberflaeche bietet den Link
  // gar nicht erst an; wer den Parameter von Hand setzt, bekommt trotzdem den
  // richtigen Grund statt eines generischen 404.
  if (!carriesFormat(target, format)) {
    return Response.json(
      {
        error:
          "Diese Rechnung wurde als sonstige Rechnung ohne XML ausgestellt. Es gibt nur das PDF.",
      },
      { status: 404 },
    );
  }

  const path = artifactPathFor(target, format);
  if (!path) {
    // Ein Entwurf hat keine Artefakte — er wurde nie festgeschrieben. Das ist
    // kein Fehler des Nutzers, sondern ein Zustand, und wird als solcher
    // benannt.
    return Response.json(
      { error: "Zu dieser Rechnung ist kein archiviertes Dokument vorhanden." },
      { status: 404 },
    );
  }

  try {
    const context = await loadContext(id);
    const check = await ensureArtifact(context, format === "zugferd" ? "zugferd_pdf" : "xrechnung_xml");
    if (!check.ok) {
      return Response.json(
        { error: `Das archivierte Dokument wird nicht ausgeliefert: ${check.message}` },
        { status: 409 },
      );
    }
  } catch (error: unknown) {
    if (error instanceof FinalizeContextError) {
      return Response.json({ error: error.message }, { status: 404 });
    }
    throw error;
  }

  const url = await signedArtifactUrl(
    path,
    SIGNED_URL_TTL_SECONDS,
    artifactFileName(target.number, format),
  );

  if (!url) {
    return Response.json(
      { error: "Das archivierte Dokument ist nicht abrufbar." },
      { status: 404 },
    );
  }

  return Response.redirect(url, 307);
}
