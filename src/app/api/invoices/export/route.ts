import { z } from "zod";

import { getActiveOrg } from "@/lib/tenant/active-org";
import { listExportTargets } from "@/lib/invoice/queries";
import { zipFileName } from "@/lib/invoice/artifacts";
import { buildInvoiceZip, MAX_EXPORT_ROWS } from "@/lib/invoice/export";
import { todayIso } from "@/lib/invoice/format";

/**
 * Sammel-Download als ZIP (Spec 09, guidelines 017 — die eine Bulk-Aktion).
 *
 * Anders als der Einzel-Download laeuft dieser durch den Prozess: Ein Archiv
 * aus mehreren Storage-Objekten muss irgendwo zusammengesetzt werden, und eine
 * Signed URL kann das nicht. Die Objekte werden dabei ueber die **Session des
 * Nutzers** gelesen — die RLS auf `storage.objects` gilt also unveraendert, und
 * ein Pfad aus einem fremden Mandanten kaeme hier gar nicht erst an.
 *
 * `POST` und nicht `GET`, weil die Auswahl eine Liste ist: Dutzende ids in
 * einer Query-Zeile waeren an der Laengengrenze und stuenden in jedem
 * Zwischenspeicher.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Der Request-Body ist externe Eingabe und wird validiert, bevor ein Feld
 * gelesen wird (`rules/code-conventions.md`). `uuid()` ist dabei mehr als
 * Formalie: `ids` geht in ein `in`-Praedikat, und ein Nicht-UUID wuerde die
 * Abfrage mit `22P02` abbrechen lassen, statt nichts zu treffen.
 */
const requestSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(MAX_EXPORT_ROWS),
});

export async function POST(request: Request) {
  const activeOrg = await getActiveOrg();
  if (!activeOrg) {
    return Response.json({ error: "Nicht angemeldet." }, { status: 401 });
  }

  const parsed = requestSchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return Response.json(
      {
        error: `Ungültige Auswahl. Es lassen sich 1 bis ${MAX_EXPORT_ROWS} Rechnungen auf einmal herunterladen.`,
      },
      { status: 422 },
    );
  }

  const targets = await listExportTargets(activeOrg.id, parsed.data.ids);

  if (targets.length === 0) {
    return Response.json(
      {
        error:
          "Zu dieser Auswahl gibt es keine archivierten Dokumente. Entwürfe lassen sich nicht herunterladen — sie entstehen erst beim Finalisieren.",
      },
      { status: 404 },
    );
  }

  const zip = await buildInvoiceZip(targets);

  if (zip.fileCount === 0) {
    return Response.json(
      { error: "Die archivierten Dokumente sind derzeit nicht abrufbar." },
      { status: 502 },
    );
  }

  return new Response(zip.bytes as unknown as BodyInit, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${zipFileName(todayIso())}"`,
      "content-length": String(zip.bytes.byteLength),
      // Ein Archiv ueber eine Auswahl ist nie wiederverwendbar — und es
      // enthaelt Belege. Es gehoert in keinen Zwischenspeicher.
      "cache-control": "no-store",
      // Meldet dem Aufrufer, was nicht im Archiv liegt. Ein stillschweigend
      // unvollstaendiges ZIP waere die schlechtere Antwort.
      "x-export-skipped": String(zip.skipped.length),
    },
  });
}
