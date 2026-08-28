import {
  FinalizeContextError,
  loadContext,
  runPreflight,
  ValidatorUnavailableError,
} from "@/lib/invoice/finalize";
import { checkRateLimit, PREFLIGHT_LIMIT } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/auth/session";

/**
 * Preflight ohne Finalisierung — die Grundlage der Vorschau.
 *
 * Ruft exakt denselben Code auf, den `POST .../finalize` in Schritt 1 und 2
 * durchlaeuft. Was hier gruen ist, ist auch dort gruen; was hier scheitert,
 * haette dort keine Nummer verbrannt.
 *
 * Node-Runtime, nicht Edge: Der lokale Validator startet Kindprozesse und der
 * PDF-Bau braucht das Dateisystem.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_request: Request, ctx: RouteContext<"/api/invoices/[id]/preflight">) {
  const { id } = await ctx.params;

  // Drei JVM-Prozesse und ein PDF-Bau pro Aufruf (`rules/security.md`,
  // „Betrieb"). Der Schluessel haengt am Nutzer, nicht an der Rechnung — sonst
  // waere die Grenze durch Wechseln der id zu umgehen.
  // 401 wie im Proxy, in `finalize`, im Storno und in `export`/`download`: Eine
  // fehlende Sitzung ist kein verweigerter Zugriff (Befund R5, nachgezogen am
  // 28.08.2026). 403 bleibt dem `FinalizeContextError` unten.
  const user = await getSessionUser();
  if (!user) {
    return Response.json(
      { ok: false, validations: [], problems: [{ source: "invoice", message: "Nicht angemeldet." }] },
      { status: 401 },
    );
  }

  const limit = checkRateLimit(`preflight:${user.id}`, PREFLIGHT_LIMIT);
  if (!limit.allowed) {
    return Response.json(
      {
        ok: false,
        validations: [],
        problems: [
          {
            source: "invoice",
            message: `Zu viele Prüfungen in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.`,
          },
        ],
      },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }

  try {
    const context = await loadContext(id);

    if (context.invoice.status !== "draft") {
      return Response.json(
        {
          ok: false,
          alreadyFinalized: context.invoice.status === "finalized",
          problems: [
            {
              source: "invoice",
              message:
                context.invoice.status === "finalized"
                  ? "Diese Rechnung ist bereits finalisiert."
                  : "Diese Rechnung ist storniert.",
            },
          ],
          validations: [],
        },
        { status: 200 },
      );
    }

    return Response.json(await runPreflight(context), { status: 200 });
  } catch (error: unknown) {
    if (error instanceof FinalizeContextError) {
      return Response.json({ ok: false, problems: [{ source: "invoice", message: error.message }], validations: [] }, { status: 403 });
    }

    // Ein nicht verfuegbarer Validator ist ausdruecklich **kein** "ungueltig":
    // Es wurde nicht geprueft. Das Gate faellt deshalb zu, nicht auf.
    if (error instanceof ValidatorUnavailableError) {
      return Response.json(
        {
          ok: false,
          validations: [],
          problems: [
            {
              source: "format",
              message: `Die normative Prüfung konnte nicht durchgeführt werden: ${error.message}`,
            },
          ],
        },
        { status: 503 },
      );
    }

    throw error;
  }
}
