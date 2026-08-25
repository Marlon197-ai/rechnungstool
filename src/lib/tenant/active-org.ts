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

  const orgs: ActiveOrg[] = data
    .map((membership) => membership.organizations)
    .filter((org) => org !== null && org.deleted_at === null)
    .map((org) => ({ id: org.id, name: org.name }));

  if (orgs.length === 0) return { state: "no-org" };

  const cookieStore = await cookies();
  const preferredId = cookieStore.get(ACTIVE_ORG_COOKIE)?.value;

  return { state: "ok", org: orgs.find((org) => org.id === preferredId) ?? orgs[0] };
});

/**
 * Aufloesung fuer Aufrufer, die selbst entscheiden, was ein fehlender Mandant
 * bedeutet — Server Actions und Route Handler. Sie duerfen nicht umleiten:
 * eine Action gibt einen Fehlerzustand ins Formular zurueck, ein Route Handler
 * einen Statuscode.
 */
export async function getActiveOrg(): Promise<ActiveOrg | null> {
  const resolution = await resolveActiveOrg();
  return resolution.state === "ok" ? resolution.org : null;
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
