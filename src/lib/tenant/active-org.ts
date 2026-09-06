import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";

/** Cookie-Name fuer den Mandanten-Override. Der Umschalter, der ihn setzt,
 *  kommt spaeter (guidelines 012) — gelesen wird er ab jetzt. */
export const ACTIVE_ORG_COOKIE = "active_org";

export type ActiveOrg = {
  id: string;
  name: string;
};

/**
 * Warum vier Zustaende und nicht `ActiveOrg | null`.
 *
 * „Kein aktiver Mandant" hat drei voellig verschiedene Ursachen, die drei
 * verschiedene Antworten verlangen: keine Sitzung (→ anmelden), eine Sitzung
 * ohne Mitgliedschaft (→ der Shell-Fallback erklaert die Lage) und eine
 * Abfrage, die nicht geantwortet hat (→ Fehlergrenze). Solange alle drei auf
 * `null` fielen, hat die aufrufende Seite sie zwangslaeufig verwechselt — und
 * die naheliegende Wahl `redirect("/login")` schliesst mit dem Proxy einen
 * Kreis: `/login` mit gueltiger Sitzung leitet auf `/`, `/` auf `/dashboard`,
 * und dort faellt dieselbe Entscheidung erneut.
 */
export type OrgResolution =
  | { state: "ok"; org: ActiveOrg }
  | { state: "no-session" }
  | { state: "no-org" }
  | { state: "unavailable" };

/**
 * Kanonische Aufloesung des aktiven Mandanten. Jede Server Component, die
 * mandantenbezogene Daten braucht, geht ueber diese Funktion — nicht ueber
 * eine eigene Membership-Abfrage.
 *
 * Reihenfolge: gueltige Cookie-Wahl → sonst aelteste Membership → sonst
 * `no-org`. Ein Cookie-Wert, der zu keiner Membership des Users gehoert, wird
 * ignoriert; er kann also keinen fremden Mandanten aktivieren (die
 * RLS-Policies wuerden ihn ohnehin abweisen, aber die Auswahl soll gar nicht
 * erst entstehen).
 *
 * `cache()`: Layout und Seite loesen denselben Mandanten auf und sollen sich
 * dabei weder widersprechen noch die Abfrage doppelt stellen.
 */
export const resolveActiveOrg = cache(async (): Promise<OrgResolution> => {
  const user = await getSessionUser();
  if (!user) return { state: "no-session" };

  const supabase = await createClient();

  // Zusaetzlich zur RLS explizit auf den User filtern (Defense in Depth,
  // Next.js Data-Security-Guide).
  const { data, error } = await supabase
    .from("memberships")
    .select("organization_id, organizations(id, name, deleted_at)")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true });

  // Eine gescheiterte Abfrage ist nicht dasselbe wie „keine Mitgliedschaft":
  // Das eine ist ein Betriebsfehler, das andere ein gueltiger Zustand.
  if (error || !data) return { state: "unavailable" };

  const cookieStore = await cookies();
  const preferredId = cookieStore.get(ACTIVE_ORG_COOKIE)?.value;

  const org = selectActiveOrg(selectableOrgs(data), preferredId);
  return org ? { state: "ok", org } : { state: "no-org" };
});

/** Eine Membership-Zeile, so wie die Abfrage oben sie liefert. */
export type MembershipRow = {
  organizations: { id: string; name: string; deleted_at: string | null } | null;
};

/**
 * Welche Mandanten stehen ueberhaupt zur Wahl?
 *
 * Stillgelegte fallen heraus (`deleted_at`), und eine Membership ohne
 * Organisation ebenfalls — die entsteht nicht, aber die Abfrage laesst den Fall
 * typseitig zu, und ein `!` waere hier eine Behauptung statt einer Pruefung.
 *
 * Rein und getestet (`tests/active-org.test.ts`, Review 06.09.2026, S5). Die
 * Datenbank haelt dieselbe Regel seit S1 selbst — dies ist die zweite Schicht,
 * nicht die einzige.
 */
export function selectableOrgs(rows: MembershipRow[]): ActiveOrg[] {
  return rows
    .map((membership) => membership.organizations)
    .filter(
      (org): org is NonNullable<MembershipRow["organizations"]> =>
        org !== null && org.deleted_at === null,
    )
    .map((org) => ({ id: org.id, name: org.name }));
}

/**
 * Die Wahl selbst: gueltige Cookie-Wahl, sonst die aelteste Mitgliedschaft.
 *
 * Der Cookie-Wert wird **nicht** geprueft, sondern gesucht — ein Wert, der zu
 * keiner eigenen Mitgliedschaft gehoert, faellt damit auf die Vorgabe zurueck
 * und kann keinen fremden Mandanten aktivieren. Muellwerte und leere Strings
 * verhalten sich genauso; es gibt keinen Pfad, auf dem ein Cookie eine Org
 * erzeugt, die nicht schon in `orgs` steht.
 */
export function selectActiveOrg(
  orgs: ActiveOrg[],
  preferredId: string | undefined,
): ActiveOrg | null {
  if (orgs.length === 0) return null;
  return orgs.find((org) => org.id === preferredId) ?? orgs[0];
}

/**
 * Aufloesung fuer Aufrufer, die selbst entscheiden, was ein fehlender Mandant
 * bedeutet — Server Actions. Sie duerfen nicht umleiten: eine Action gibt einen
 * Fehlerzustand ins Formular zurueck.
 *
 * **Route Handler nehmen `requireActiveOrgForApi()`**: Hier faellt der
 * Unterschied zwischen „kein Mandant" und „nicht pruefbar" weg, und genau der
 * gehoert in einen Statuscode (Review 06.09.2026, S2).
 */
export async function getActiveOrg(): Promise<ActiveOrg | null> {
  const resolution = await resolveActiveOrg();
  return resolution.state === "ok" ? resolution.org : null;
}

export type ApiOrgFailure = { status: 401 | 409 | 503; error: string };

/**
 * Die Antwort einer API-Route auf jeden Zustand ausser `ok`.
 *
 * Rein und deshalb pruefbar (`tests/active-org.test.ts`) — dasselbe Muster wie
 * `graceGateFor` aus Spec 14. Vorher lief alles drei ueber `getActiveOrg()`
 * nach `null` und von dort in ein pauschales `401 "Nicht angemeldet."`: Ein
 * Ausfall der Membership-Abfrage schickte einen angemeldeten Nutzer zum Login,
 * und niemand konnte an der Antwort erkennen, dass gerade die Datenbank hakte.
 * Fail-closed war das immer, ehrlich nie.
 *
 * `409` statt `403` fuer den mitgliedslosen Fall: Nicht die Berechtigung fehlt,
 * sondern der Kontozustand passt nicht zur Anfrage — dieselbe Unterscheidung,
 * die der Proxy mit `423` gegen `401` trifft.
 */
export function apiOrgFailureFor(
  state: Exclude<OrgResolution["state"], "ok">,
): ApiOrgFailure {
  switch (state) {
    case "no-session":
      return {
        status: 401,
        error: "Nicht angemeldet. Bitte neu anmelden und erneut versuchen.",
      };
    case "no-org":
      return {
        status: 409,
        error:
          "Dieses Konto gehört zu keiner Organisation. Bitte neu anmelden oder den Betreiber ansprechen.",
      };
    case "unavailable":
      return {
        status: 503,
        error:
          "Der Mandant lässt sich gerade nicht auflösen. Bitte später erneut versuchen.",
      };
  }
}

/**
 * Aufloesung fuer Route Handler. Entweder der Mandant — oder die fertige
 * Antwort, die die Route unveraendert zurueckgibt.
 */
export async function requireActiveOrgForApi(): Promise<
  { org: ActiveOrg; response?: undefined } | { org?: undefined; response: Response }
> {
  const resolution = await resolveActiveOrg();

  if (resolution.state === "ok") return { org: resolution.org };

  const failure = apiOrgFailureFor(resolution.state);
  return {
    response: Response.json({ error: failure.error }, { status: failure.status }),
  };
}

/**
 * Aufloesung fuer Seiten innerhalb der `(app)`-Shell.
 *
 * `null` heisst hier ausschliesslich „eingeloggt, aber ohne Mandanten" — die
 * Seite gibt dann `null` zurueck und ueberlaesst die Erklaerung dem Fallback
 * der Shell (`(app)/layout.tsx`, Spec 03). Die beiden anderen Faelle beendet
 * diese Funktion selbst: Anmelden bzw. Fehlergrenze.
 *
 * **Nur aus Server Components der Shell aufrufen** — `redirect()` waere in
 * einem Route Handler die falsche Antwort.
 */
export async function requireActiveOrg(): Promise<ActiveOrg | null> {
  const resolution = await resolveActiveOrg();

  switch (resolution.state) {
    case "ok":
      return resolution.org;
    case "no-org":
      return null;
    case "no-session":
      redirect("/login");
    case "unavailable":
      // Faengt `(app)/error.tsx` ab. Die Meldung traegt keine Daten; der Faden
      // zum Serverlog ist die `digest` (rules/security.md).
      throw new Error("Mandant konnte nicht aufgeloest werden.");
  }
}
