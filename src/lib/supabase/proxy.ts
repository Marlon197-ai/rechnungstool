import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import {
  DELETION_STATUS_PATH,
  isAllowedDuringGrace,
} from "@/lib/account/grace";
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
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // WICHTIG: kein Code zwischen createServerClient und getUser() — sonst drohen
  // schwer auffindbare Random-Logouts.
  const {
    data: { user },
  } = await supabase.auth.getUser();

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
    const { data: pendingDeletion } = await supabase
      .from("deletion_requests")
      .select("id")
      .eq("user_id", user.id)
      .eq("status", "pending")
      .maybeSingle();

    if (pendingDeletion) {
      // API-Routen antworten mit einem Statuscode, nicht mit HTML — sonst
      // liest der aufrufende `fetch` eine Seite und meldet dem Nutzer einen
      // Parse-Fehler statt der Sperre. 423: die Ressource ist gesperrt, aber
      // die Sitzung ist gueltig (im Unterschied zu 401 weiter oben).
      if (isApi(path)) {
        return NextResponse.json(
          {
            error:
              "Das Konto ist wegen eines Löschantrags gesperrt. Der Antrag lässt sich unter /konto/loeschung widerrufen.",
          },
          { status: 423 },
        );
      }

      if (!isAllowedDuringGrace(path)) {
        const url = request.nextUrl.clone();
        url.pathname = DELETION_STATUS_PATH;
        url.search = "";
        return withRefreshedCookies(
          NextResponse.redirect(url),
          supabaseResponse,
        );
      }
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
