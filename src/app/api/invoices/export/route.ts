import { z } from "zod";

import { requireActiveOrgForApi } from "@/lib/tenant/active-org";
import { checkRateLimit, EXPORT_LIMIT } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/auth/session";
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
  // 401 (keine Sitzung), 409 (kein Mandant) oder 503 (nicht pruefbar) — die
  // drei Faelle liefen bis zum Review 06.09.2026 gemeinsam als 401 heraus (S2).
  const org = await requireActiveOrgForApi();
  if (org.response) return org.response;
  const activeOrg = org.org;

  // Vor dem Body und vor jedem Storage-Zugriff (Review 28.08.2026, Befund S1).
  // Dieser Pfad war der einzige schwere ohne Zaehler: Er laedt bis zu
  // `MAX_EXPORT_ROWS` mal zwei Objekte, puffert jedes vollstaendig und legt das
  // fertige Archiv noch einmal daneben. Der Schluessel haengt am Nutzer und
  // nicht am Mandanten — sonst teilten sich Kollegen ein Budget, und ein
  // Wechsel des aktiven Mandanten waere der Weg daran vorbei.
  //
  // Die Reihenfolge ist die Lehre aus Befund R6: `checkRateLimit` zieht sein
  // Token ohnehin, also muss seine Meldung vor jeder anderen stehen — sonst
  // laeuft der Zaehler und sagt es niemandem.
  const user = await getSessionUser();
  const limit = checkRateLimit(`export:${user?.id ?? activeOrg.id}`, EXPORT_LIMIT);
  if (!limit.allowed) {
    return Response.json(
      {
        error: `Zu viele Sammel-Downloads in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.`,
      },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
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
