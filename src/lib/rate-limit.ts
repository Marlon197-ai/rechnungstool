import { createClient } from "@/lib/supabase/server";

/**
 * Rate-Limit fuer teure Endpunkte (`rules/security.md`, „Betrieb").
 *
 * Lag bis zum 04.08.2026 unter `src/lib/import/`, weil es dort entstanden ist.
 * Seit der Finalisierungs-Flow denselben Zaehler braucht, waere das eine
 * fachliche Grenze, die es nicht gibt: Der Token-Bucket weiss nichts von
 * Importen.
 *
 * **Der Zaehler steht in Postgres** (Review 02.10.2026, Befund B3a;
 * Migration `20261027130000_review_b3a_rate_limit.sql`). Bis dahin war er eine
 * `Map` im Prozessspeicher: Auf mehreren Serverless-Instanzen galt jedes Limit
 * pro Instanz, nach einem Neustart war es zurueckgesetzt. Ein gemeinsamer
 * Speicher wie Redis haette einen weiteren Auftragsverarbeiter bedeutet
 * (guidelines 003); die Datenbank trifft jede dieser Anfragen ohnehin.
 *
 * **Schluessel und Grenzen bestimmt die Datenbank.** Der Aufrufer nennt nur
 * den Zweck. Gezaehlt wird je `auth.uid()` — nie je Mandant: Ein Zaehler am
 * Mandanten haette einen Nutzer seine Kollegen aussperren lassen (Befund S5
 * aus dem Spec-11-Review). Die Zahlen stehen in `private.rate_limit_scopes`,
 * weil die RPC fuer `authenticated` erreichbar ist: Kaeme die Grenze als
 * Parameter, liesse sich der eigene Topf per direktem Aufruf wieder fuellen.
 *
 * Die Zwecke und ihre Grenzen (je fuenf Minuten):
 *
 *  - `upload`, `incoming-upload` — 20. Der Upload ist eine bewusste
 *    Nutzerhandlung; grosszuegig fuer die Absicht, eng fuer eine Schleife.
 *  - `advance`, `incoming-advance` — 60. Das Frontend stoesst die naechste
 *    Stufe selbst an (guidelines 003), ein Retry gehoert dazu. Auf der
 *    Eingangsseite startet die zweite Stufe einen KoSIT-Lauf.
 *  - `incoming-validate` — 30. Eine KoSIT-Pruefung, wie der Preflight.
 *  - `preflight` — 30, `finalize` — 10 (Review 04.08.2026, S6). Beide starten
 *    drei JVM-Prozesse und bauen ein PDF. Pruefen ist der gewollte,
 *    wiederholbare Vorgang; Festschreiben passiert einmal pro Beleg.
 *  - `preview` — 60 (Review 23.08.2026, N1). Baut ein PDF/A, prueft aber
 *    nicht; ein eigener Zaehler, damit Seite und eingebettetes PDF nicht
 *    zwei Preflight-Tokens kosten.
 *  - `export` — 20 (Review 28.08.2026, S1). Der Sammel-Download puffert jedes
 *    Objekt; der Zaehler begrenzt das, ersetzt aber kein gestreamtes Archiv
 *    (`backlog.md`).
 *  - `po-import` — 10. Jeder Lauf schreibt bis zu 5000 Zeilen.
 *  - `datev-export` — 5. Laedt bis zu 200 Belegdateien und packt sie.
 *  - `mail-draft` — 30 (Review Spec 24, M1). Laedt den Beleg aus dem Archiv
 *    und schreibt ins Versandprotokoll; das Protokoll hat dieselbe Grenze
 *    zusaetzlich in der Datenbank, weil PostgREST die Route umgeht.
 */

export type RateLimitScope =
  | "upload"
  | "incoming-upload"
  | "advance"
  | "incoming-advance"
  | "incoming-validate"
  | "preflight"
  | "finalize"
  | "preview"
  | "export"
  | "po-import"
  | "datev-export"
  | "mail-draft";

export type RateLimitResult = {
  allowed: boolean;
  /** Sekunden bis zum naechsten freien Versuch. Nur gesetzt, wenn abgelehnt. */
  retryAfterSeconds: number;
};

/**
 * Wartezeit, wenn der Zaehler selbst nicht erreichbar ist. Dann wird
 * abgelehnt, nicht durchgelassen: Ein Ausfall soll nicht genau die Schleife
 * oeffnen, gegen die der Zaehler da ist — und jede der geschuetzten Anfragen
 * braucht die Datenbank ohnehin.
 */
const UNAVAILABLE_RETRY_SECONDS = 5;

/**
 * Bucht ein Token fuer `scope` ab und sagt, ob die Anfrage durchgeht.
 *
 * Nachfuellen laeuft kontinuierlich statt in Spruengen: Nach der Haelfte des
 * Fensters ist die Haelfte der Tokens zurueck. Ein festes Fenster wuerde an
 * seiner Kante das Doppelte zulassen. Ohne Sitzung gibt es keinen Schluessel
 * und damit kein Token.
 */
export async function checkRateLimit(scope: RateLimitScope): Promise<RateLimitResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("consume_rate_limit", { p_scope: scope });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    return { allowed: false, retryAfterSeconds: UNAVAILABLE_RETRY_SECONDS };
  }

  const allowed = data.allowed === true;
  const retry = Number(data.retryAfterSeconds);
  return {
    allowed,
    retryAfterSeconds: allowed ? 0 : Number.isFinite(retry) && retry > 0 ? retry : UNAVAILABLE_RETRY_SECONDS,
  };
}
