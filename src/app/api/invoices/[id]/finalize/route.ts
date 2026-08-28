import {
  FinalizeContextError,
  finalizeInvoice,
  loadContext,
  ValidatorUnavailableError,
} from "@/lib/invoice/finalize";
import { checkRateLimit, FINALIZE_LIMIT } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/auth/session";

/**
 * Der Point of no Return.
 *
 * Der gesamte Ablauf steht in `src/lib/invoice/finalize.ts`; hier wird nur
 * uebersetzt: Kontext laden, Flow starten, Ergebnis in eine Antwort giessen.
 *
 * Keine Betraege, keine Kaeuferdaten und keine Berichte im Log
 * (`rules/security.md`) — die Berichte gehen ausschliesslich in die Antwort an
 * den anfragenden Nutzer, der die Rechnung ohnehin sehen darf.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_request: Request, ctx: RouteContext<"/api/invoices/[id]/finalize">) {
  const { id } = await ctx.params;

  // Rate-Limit vor dem Kontext: Der Ablauf startet drei JVM-Prozesse und baut
  // ein PDF (`rules/security.md`, „Betrieb"). Der Schluessel haengt am Nutzer,
  // nicht an der Rechnung — sonst waere die Grenze durch Wechseln der id zu
  // umgehen.
  // 401, nicht 403: Die Sitzung fehlt, sie reicht nicht etwa nicht aus. So
  // antwortet der Proxy (`src/lib/supabase/proxy.ts`) auf jede API-Route ohne
  // Sitzung, und genau darauf haengt `FinalizePanel` seine Meldung „Die Sitzung
  // ist abgelaufen — die Rechnung wurde nicht festgeschrieben" (Befund R5 im
  // Storno nachgezogen am 28.08.2026; hier stand bis dahin 403 und damit ein
  // anderer Code fuer dieselbe Lage). 403 bleibt dem `FinalizeContextError`
  // unten vorbehalten: angemeldet, aber fremder Mandant.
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

  try {
    // `withFingerprint`: Der Zustandsnachweis wird **vor** dem Lesen der Zeile
    // geholt, damit eine Aenderung zwischen Vorschau und Festschreiben auffaellt
    // (Review 04.08.2026, Befund S5).
    const context = await loadContext(id, { withFingerprint: true });
    const result = await finalizeInvoice(context);

    // "blocked" ist kein Serverfehler, sondern ein Ergebnis: Die Rechnung ist
    // noch nicht so weit. 422 sagt genau das.
    //
    // "incomplete" dagegen ist **200**, obwohl es Befunde traegt: Die
    // unumkehrbare Aktion hat stattgefunden. Ein 4xx wuerde behaupten, der
    // Aufruf sei folgenlos geblieben und liesse sich nach einer Korrektur
    // wiederholen — beides ist falsch, und genau diese Verwechslung war der
    // Befund S3.
    const status = result.status === "blocked" ? 422 : 200;
    return Response.json(result, { status });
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
