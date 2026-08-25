/**
 * End-to-end-Verifikation der Mandanten-Aufloesung (Spec 03) gegen die
 * LAUFENDE App.
 *
 *   npx tsx scripts/e2e-mandant.ts
 *
 * Geprueft wird die Redirect-Matrix und der Cookie-Override — also genau das,
 * was die Validation-Sektion von Spec 03 verlangt und was bisher nur visuell
 * bestaetigt war.
 *
 * Voraussetzung: `npm run dev` laeuft auf Port 3000, die Testnutzer
 * `import-a@example.test`, `import-b@example.test` und `leer@example.test`
 * existieren.
 *
 * **Das Skript schreibt nichts.** Beide Organisationen heissen „Meine
 * Organisation"; unterschieden werden sie ueber die Firmierung aus ihren
 * Stammdaten, und die wird gelesen, nicht gesetzt. Fehlen zwei verschiedene
 * Firmierungen, wird Abschnitt 4 benannt uebersprungen — ein „bestanden" waere
 * dort sonst keine Aussage.
 *
 * **Grenzfall „eingeloggt ohne Mandant":** Den Zustand stellt das Skript
 * bewusst **nicht** selbst her. `authenticated` hat auf `organizations` kein
 * UPDATE-Recht — es gibt nur eine RLS-Policy, aber kein GRANT — und das soll so
 * bleiben. Das Soft-Delete ist der Admin-Pfad aus Spec 14. Das Skript erkennt
 * den Zustand und prueft ihn, wenn er vorliegt; sonst nennt es das SQL, mit dem
 * er gesetzt und zurueckgenommen wird.
 */

import { createServerClient } from "@supabase/ssr";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import type { Database } from "@/lib/supabase/types";

loadEnv();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const PASSWORD = requireE2EPassword();

/** Konto fuer den Grenzfall — seine Organisation muss `deleted_at` tragen. */
const NO_ORG_EMAIL = process.env.E2E_NO_ORG_EMAIL ?? "leer@example.test";

/** Die Shell-Routen, die alle ueber denselben Mandanten-Kontext gehen. */
const SHELL_ROUTES = [
  "/dashboard",
  "/rechnungen",
  "/rechnungen/neu",
  "/umsatz",
  "/stammdaten",
  "/import",
];

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "OK  " : "ROT "} ${label}${detail ? `  — ${detail}` : ""}`);
}

type Client = ReturnType<typeof createServerClient<Database>>;
type Session = {
  cookie: string;
  /** `null`, wenn das Konto keine aktive (nicht soft-geloeschte) Org hat. */
  org: { id: string; name: string } | null;
  supabase: Client;
};

/** Wie `signIn`, aber fuer Konten, die eine aktive Organisation haben muessen. */
async function signInWithOrg(email: string): Promise<Session & { orgId: string; orgName: string }> {
  const session = await signIn(email);
  if (!session.org) throw new Error(`${email} hat keine aktive Organisation.`);
  return { ...session, orgId: session.org.id, orgName: session.org.name };
}

async function signIn(email: string): Promise<Session> {
  const jar = new Map<string, string>();

  const supabase = createServerClient<Database>(SUPABASE_URL, SUPABASE_KEY, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => jar.set(name, value)),
    },
  });

  const { error } = await supabase.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`Anmeldung ${email} fehlgeschlagen: ${error.message}`);

  // Unter der eigenen Session, also unter scharfer RLS — dieselbe Reihenfolge
  // wie in getActiveOrg(), damit "erste Membership" hier dasselbe heisst.
  const { data } = await supabase
    .from("memberships")
    .select("organizations(id, name, deleted_at)")
    .order("created_at", { ascending: true });

  const org = (data ?? [])
    .map((row) => row.organizations)
    .find((candidate) => candidate !== null && candidate.deleted_at === null);

  return {
    cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    org: org ? { id: org.id, name: org.name } : null,
    supabase,
  };
}

/**
 * Die Firmierung des Mandanten — der Unterscheider fuer den Cookie-Test.
 *
 * Bewusst **lesend**: Das Skript legt keine Stammdaten an und ueberschreibt
 * keine. Gesucht wird der Wert spaeter im **rohen** HTML, weil er in einem
 * `value`-Attribut des Formulars steht und `visibleText` ihn mit dem Tag
 * wegwerfen wuerde (`learning.md`, Spec 11).
 */
async function legalName(session: { supabase: Client; orgId: string }): Promise<string | null> {
  const { data } = await session.supabase
    .from("profiles")
    .select("legal_name")
    .eq("organization_id", session.orgId)
    .maybeSingle();

  return data?.legal_name ?? null;
}

async function page(
  cookie: string | null,
  path: string,
): Promise<{ status: number; location: string | null; html: string }> {
  const response = await fetch(`${BASE}${path}`, {
    headers: cookie ? { cookie } : {},
    redirect: "manual",
  });

  return {
    status: response.status,
    location: response.headers.get("location"),
    html: response.status === 200 ? await response.text() : "",
  };
}

/** Wie in den uebrigen e2e-Skripten: erst Tags raus, dann suchen. Sonst faende
 *  eine Suche nach einem Zustand die Utility-Klasse, die ihn im Namen fuehrt. */
function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

/**
 * Folgt Weiterleitungen von Hand und meldet den Pfad. Genau hier zeigte sich
 * der Befund: `/dashboard` → `/login` → `/` → `/dashboard` → …
 */
async function followPath(cookie: string, start: string, max = 8): Promise<string[]> {
  const trail = [start];
  let current = start;

  for (let hop = 0; hop < max; hop += 1) {
    const { status, location } = await page(cookie, current);
    if (status !== 307 && status !== 308 && status !== 302) return trail;

    current = new URL(location ?? "/", BASE).pathname;
    trail.push(current);
  }

  return trail;
}

async function main(): Promise<void> {
  const a = await signInWithOrg("import-a@example.test");
  const b = await signInWithOrg("import-b@example.test");

  const nameA = await legalName(a);
  const nameB = await legalName(b);

  console.log(`\nMandant A: ${a.orgName} — Firmierung „${nameA}"`);
  console.log(`Mandant B: ${b.orgName} — Firmierung „${nameB}"`);

  // Beide Organisationen heissen „Meine Organisation"; unterscheidbar sind sie
  // allein ueber ihre Stammdaten. Ohne zwei verschiedene Firmierungen ist die
  // Frage „hat der Cookie den Mandanten gewechselt?" nicht beantwortbar — dann
  // wird Abschnitt 4 benannt uebersprungen statt falsch gruen gemeldet.
  const distinguishable = Boolean(nameA && nameB && nameA !== nameB);

  // -------------------------------------------------------------------------
  console.log("\n=== 1 — Ohne Session bleibt die Shell unerreichbar (AK Zeile 41) ===");
  for (const route of SHELL_ROUTES) {
    const { status, location } = await page(null, route);
    const target = location ? new URL(location, BASE).pathname : null;
    check(`${route} → /login`, status === 307 && target === "/login", `HTTP ${status} → ${target}`);
  }
  {
    const { status } = await page(null, "/login");
    check("/login ohne Session antwortet", status === 200, `HTTP ${status}`);
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 2 — Mit Session rendert die Shell den aktiven Mandanten ===");
  for (const route of SHELL_ROUTES) {
    const { status, html } = await page(a.cookie, route);
    const text = visibleText(html);
    check(
      `${route} antwortet und zeigt „${a.orgName}"`,
      status === 200 && text.includes(a.orgName),
      `HTTP ${status}`,
    );
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 3 — Kein Weiterleitungskreis (Befund B1) ===");
  for (const route of SHELL_ROUTES) {
    const trail = await followPath(a.cookie, route);
    check(`${route} ohne Kreis`, trail.length === 1, trail.join(" → "));
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 4 — Cookie-Override (Spec 03, Validation Mandanten-Kontext) ===");
  if (!distinguishable) {
    console.log(
      "  --  uebersprungen: A und B haben keine zwei verschiedenen Firmierungen." +
        "\n      Ohne sie waere jedes Ergebnis hier bedeutungslos.",
    );
  } else {
    // Beide Testmandanten heissen „Meine Organisation" — am Namen laesst sich
    // ein Wechsel nicht erkennen. Die Stammdaten unterscheiden sie: die Seite
    // laedt genau die Profilzeile des aufgeloesten Mandanten.
    const ROUTE = "/stammdaten";

    const aBase = await page(a.cookie, ROUTE);
    const bBase = await page(b.cookie, ROUTE);

    check(
      "Voraussetzung: A sieht seine eigenen Stammdaten",
      aBase.status === 200 && aBase.html.includes(nameA!) && !aBase.html.includes(nameB!),
      `HTTP ${aBase.status}`,
    );
    check(
      "Voraussetzung: B sieht seine eigenen Stammdaten",
      bBase.status === 200 && bBase.html.includes(nameB!) && !bBase.html.includes(nameA!),
      `HTTP ${bBase.status}`,
    );

    // Der eigentliche Punkt: fremde, real existierende Organisation im Cookie.
    const fremd = await page(`${a.cookie}; active_org=${b.orgId}`, ROUTE);
    check(
      "fremde Org-ID im Cookie wechselt den Mandanten NICHT",
      fremd.status === 200 && fremd.html.includes(nameA!) && !fremd.html.includes(nameB!),
      `HTTP ${fremd.status}`,
    );

    // Muell: Fallback auf die erste Membership, kein Absturz.
    const muell = await page(`${a.cookie}; active_org=nicht-mal-eine-uuid`, ROUTE);
    check(
      "ungueltiger Cookie-Wert → Fallback, kein Absturz",
      muell.status === 200 && muell.html.includes(nameA!) && !muell.html.includes(nameB!),
      `HTTP ${muell.status}`,
    );

    // Eine Org-ID, die es gar nicht gibt.
    const geister = await page(
      `${a.cookie}; active_org=00000000-0000-0000-0000-000000000000`,
      ROUTE,
    );
    check(
      "unbekannte Org-ID → Fallback, kein Absturz",
      geister.status === 200 && geister.html.includes(nameA!),
      `HTTP ${geister.status}`,
    );

    // Die eigene Org explizit gewaehlt: unveraendert.
    const eigen = await page(`${a.cookie}; active_org=${a.orgId}`, ROUTE);
    check(
      "eigene Org-ID im Cookie bleibt aktiv",
      eigen.status === 200 && eigen.html.includes(nameA!),
      `HTTP ${eigen.status}`,
    );
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 5 — Grenzfall: eingeloggt ohne Mandant (AK Zeile 40) ===");
  {
    const leer = await signIn(NO_ORG_EMAIL);

    // Der Zustand wird hier bewusst nicht selbst hergestellt: `authenticated`
    // hat auf `organizations` kein UPDATE-Recht (nur eine RLS-Policy, kein
    // GRANT) — und das soll so bleiben. Das Soft-Delete ist der Admin-Pfad aus
    // Spec 14; dieses Skript prueft nur, was es vorfindet.
    if (leer.org) {
      console.log(
        `  --  uebersprungen: ${NO_ORG_EMAIL} hat eine aktive Organisation.` +
          `\n      Fixture setzen:  update public.organizations set deleted_at = now()` +
          ` where id = '${leer.org.id}';` +
          `\n      danach zuruecknehmen mit  set deleted_at = null.`,
      );
    } else {
      console.log(`  Zustand erkannt: ${NO_ORG_EMAIL} hat keine aktive Organisation.`);

      for (const route of SHELL_ROUTES) {
        const trail = await followPath(leer.cookie, route);
        check(`${route} ohne Weiterleitungskreis`, trail.length === 1, trail.join(" → "));

        const { status, html } = await page(leer.cookie, route);
        check(
          `${route} zeigt den Shell-Fallback`,
          status === 200 && visibleText(html).includes("Kein Mandant zugeordnet"),
          `HTTP ${status}`,
        );
      }
    }
  }

  console.log(
    failures === 0 ? "\nAlle Pruefungen gruen.\n" : `\n${failures} Pruefung(en) ROT.\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
