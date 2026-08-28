import { z } from "zod";

import { FinalizeContextError, loadContext, ValidatorUnavailableError } from "@/lib/invoice/finalize";
import { cancelInvoice } from "@/lib/invoice/storno-flow";
import { stornoReasonSchema } from "@/lib/invoice/storno";
import { checkRateLimit, FINALIZE_LIMIT } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/auth/session";

/**
 * Der Storno-Vorgang (Spec 08).
 *
 * Wie beim Finalisieren steht der Ablauf in der Bibliothek
 * (`src/lib/invoice/storno-flow.ts`); hier wird uebersetzt: Eingabe pruefen,
 * Kontext laden, Vorgang starten, Ergebnis in eine Antwort giessen.
 *
 * Keine Betraege, keine Kaeuferdaten, kein Grundtext im Log
 * (`rules/security.md`).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Der Grund ist Freitext des Nutzers und landet als BT-22 im Dokument. Die
 * Regel dafuer steht in `storno.ts` und gilt fuer alle drei Einstiege —
 * Vorgang, Vorschau-Route und Vorschau-Seite (Review 06.08.2026, Befund B5).
 */
const bodySchema = z.object({ reason: stornoReasonSchema });

export async function POST(request: Request, ctx: RouteContext<"/api/invoices/[id]/storno">) {
  const { id } = await ctx.params;

  // Rate-Limit vor dem Kontext: Der Storno laeuft durch dieselbe Maschinerie
  // wie das Festschreiben und startet dabei drei JVM-Prozesse. Er teilt sich
  // deshalb auch denselben Zaehler — geschuetzt wird die Pipeline, nicht das
  // einzelne Feature (`rules/security.md`, „Betrieb"). Befund S6 aus dem
  // Spec-07-Review hatte diesen Pfad ausgelassen.
  // 401, nicht 403: Die Sitzung fehlt, sie reicht nicht etwa nicht aus — und
  // `StornoPanel` haengt an genau diesem Code die einzige Meldung auf, die dem
  // Nutzer sagt, dass nichts storniert und keine Nummer vergeben wurde. Bis zum
  // Review am 27.08.2026 (Befund R5) stand hier 403, womit dieser Zweig tot war
  // und stattdessen das nackte „Nicht angemeldet." erschien. 403 bleibt dem
  // `FinalizeContextError` unten vorbehalten: angemeldet, aber fremder Mandant.
  const user = await getSessionUser();
  if (!user) {
    return Response.json(
      { status: "blocked", validations: [], problems: [{ source: "invoice", message: "Nicht angemeldet." }] },
      { status: 401 },
    );
  }

  const limit = checkRateLimit(`finalize:${user.id}`, FINALIZE_LIMIT);
  if (!limit.allowed) {
    return Response.json(
      {
        status: "blocked",
        validations: [],
        problems: [
          {
            source: "invoice",
            message: `Zu viele Versuche in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.`,
          },
        ],
      },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }

  let reason: string | null = null;

  // Ein leerer Body ist zulaessig: Der Grund ist optional.
  try {
    const raw: unknown = await request.json();
    const parsed = bodySchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return Response.json(
        {
          status: "blocked",
          validations: [],
          problems: [{ source: "invoice", message: parsed.error.issues[0]?.message ?? "Ungültige Eingabe." }],
        },
        { status: 422 },
      );
    }
    reason = parsed.data.reason ?? null;
  } catch {
    reason = null;
  }

  try {
    const context = await loadContext(id);
    const result = await cancelInvoice(context, reason);

    // "blocked" ist ein Ergebnis, kein Serverfehler: Der Storno war so nicht
    // moeglich, und die Rechnung steht unveraendert da.
    return Response.json(result, { status: result.status === "blocked" ? 422 : 200 });
  } catch (error: unknown) {
    if (error instanceof FinalizeContextError) {
      return Response.json(
        { status: "blocked", validations: [], problems: [{ source: "invoice", message: error.message }] },
        { status: 403 },
      );
    }

    if (error instanceof ValidatorUnavailableError) {
      return Response.json(
        {
          status: "blocked",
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
