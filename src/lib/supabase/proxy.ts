import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { DELETION_STATUS_PATH, graceGateFor } from "@/lib/account/grace";
import type { Database } from "@/lib/supabase/types";

// Pfade, die ohne Session erreichbar sein muessen.
//
// `/vorlagen` liefert die Markdown-Vorlage aus (Spec 10). Sie enthaelt nur
// Beispielwerte und keine Daten eines Mandanten — wer sie herunterlaedt,
// erfaehrt nichts ueber irgendjemanden.
const PUBLIC_PREFIXES = ["/login", "/signup", "/auth", "/vorlagen"];

function isPublic(pathname: string): boolean {
  return PUBLIC_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(p + "/"),
  );
}

/** API-Routen antworten mit Statuscodes, nicht mit Weiterleitungen. */
function isApi(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

// Refresht die Supabase-Session (Cookie-Handling) und erzwingt die
// Redirect-Matrix. Aufgerufen aus src/proxy.ts fuer jeden gematchten Request.
export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookieOptions: AUTH_COOKIE_OPTIONS,
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
          // Cache-Header der Bibliothek: Eine Antwort, die ein frisches
          // Session-Cookie setzt, darf kein CDN fuer andere ausliefern.
          Object.entries(headers ?? {}).forEach(([key, value]) =>
            supabaseResponse.headers.set(key, value),
          );
        },
      },
    },
  );

  // WICHTIG: kein Code zwischen createServerClient und getClaims() — sonst
  // drohen schwer auffindbare Random-Logouts.
  //
  // `getClaims()` statt `getUser()` (27.10.2026): Es prueft die Signatur des
  // Tokens bei asymmetrischen Schluesseln lokal statt per Roundtrip zum
  // Auth-Server — das lief bei jedem Klick. Siehe `lib/auth/session.ts`.
  const { data: claimsData } = await supabase.auth.getClaims();
  const user = claimsData?.claims?.sub ? { id: claimsData.claims.sub } : null;

  const path = request.nextUrl.pathname;

  // Nicht eingeloggt auf einer API-Route → 401, **kein** Redirect.
  //
  // Ein 307 auf /login liefert dem aufrufenden `fetch` eine HTML-Seite; das
  // anschliessende `response.json()` wirft, und der Nutzer liest eine
  // Fehlermeldung ueber die fachliche Aktion statt ueber seine abgelaufene
  // Sitzung. Die Redirect-Matrix stammt aus Spec 02, als es noch keine
  // API-Routen gab.
  if (!user && isApi(path)) {
    return NextResponse.json(
      { error: "Nicht angemeldet. Bitte neu anmelden und erneut versuchen." },
      { status: 401 },
    );
  }

  // Nicht eingeloggt auf geschuetzter Route → /login
  if (!user && !isPublic(path)) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return withRefreshedCookies(NextResponse.redirect(url), supabaseResponse);
  }

  // Eingeloggt auf Auth-Seite → /
  if (user && (path === "/login" || path === "/signup")) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    return withRefreshedCookies(NextResponse.redirect(url), supabaseResponse);
  }

  // Karenz: ein offener Loeschantrag sperrt das Konto sofort (Spec 14,
  // guidelines 020). Ab hier geht nur noch die Statusseite — kein Datenzugriff,
  // keine neue Rechnung, kein Finalisieren.
  //
  // Die Abfrage laeuft ueber die Sitzung des Nutzers, die RLS entscheidet; ein
  // fremder Antrag kaeme hier gar nicht an. Sie kostet einen Roundtrip pro
  // Anfrage — hier bewusst in Kauf genommen: Die Sperre gehoert an die
  // aeusserste Kante, sonst haengt sie an jeder einzelnen Seite und Route und
  // faellt beim naechsten neuen Endpunkt lautlos aus.
  if (user && !isPublic(path)) {
    const { data: pendingDeletion, error: deletionError } = await supabase
      .from("deletion_requests")
      .select("id")
      .eq("user_id", user.id)
      .eq("status", "pending")
      .maybeSingle();

    // Eine gescheiterte Abfrage ist kein "kein Antrag offen" (Review
    // 05.09.2026, S2).
    //
    // Vorher wurde `error` verworfen: Jeder Timeout, jeder Netzhaenger, jede
    // geaenderte Policy machte `pendingDeletion` zu `undefined` — und das
    // gesperrte Konto war wieder offen, lautlos. Das ist die Glaettung, die
    // `lib/revenue/queries.ts` fuer Betraege ausdruecklich verwirft; an einem
    // Sicherheitsgate wiegt sie schwerer, weil ihr Ausfall wie Normalbetrieb
    // aussieht.
    //
    // Die Entscheidung selbst liegt in `graceGateFor` — einer reinen Funktion,
    // damit genau dieser Zweig pruefbar ist (`tests/deletion-grace.test.ts`).
    const gate = graceGateFor(
      deletionError ? "unknown" : pendingDeletion ? "open" : "none",
      path,
      isApi(path),
    );

    if (gate !== "pass") {
      // API-Routen antworten mit einem Statuscode, nicht mit HTML — sonst
      // liest der aufrufende `fetch` eine Seite und meldet dem Nutzer einen
      // Parse-Fehler statt der Sperre. 423: gesperrt, Sitzung aber gueltig
      // (im Unterschied zu 401 weiter oben). 503: die Sperre laesst sich
      // gerade nicht pruefen — das ist etwas anderes und darf sich nicht als
      // Sperre ausgeben.
      if (isApi(path)) {
        return NextResponse.json(
          {
            error:
              gate === "locked"
                ? "Das Konto ist wegen eines Löschantrags gesperrt. Der Antrag lässt sich unter /konto/loeschung widerrufen."
                : "Der Kontostatus lässt sich gerade nicht prüfen. Bitte später erneut versuchen.",
          },
          { status: gate === "locked" ? 423 : 503 },
        );
      }

      // Seiten gehen auf die Statusseite. Im Fall `unknown` entscheidet sie
      // nicht selbst, sondern wirft ebenfalls (`getPendingDeletion`) — so sagt
      // `(app)/error.tsx`, dass gerade etwas nicht geht, statt "kein Antrag
      // offen" zu behaupten.
      const url = request.nextUrl.clone();
      url.pathname = DELETION_STATUS_PATH;
      url.search = "";
      return withRefreshedCookies(NextResponse.redirect(url), supabaseResponse);
    }
  }

  return supabaseResponse;
}

// Die vom Session-Refresh gesetzten Cookies muessen auf die Redirect-Antwort
// uebernommen werden, sonst laufen Browser und Server auseinander.
function withRefreshedCookies(
  redirect: NextResponse,
  source: NextResponse,
): NextResponse {
  source.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  return redirect;
}
