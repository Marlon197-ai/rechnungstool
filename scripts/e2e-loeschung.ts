/**
 * End-to-end-Verifikation der Konto-Sperre waehrend der Karenz (Spec 14)
 * gegen die LAUFENDE App.
 *
 *   npx tsx scripts/e2e-loeschung.ts
 *
 * Geprueft wird, was nur eine laufende App zeigen kann: die Redirect-Matrix
 * aus `proxy.ts`, der Statuscode auf API-Routen und die vollstaendige
 * Wiederherstellung nach dem Widerruf. Was die Datenbank allein zusichert —
 * Vollzug, Aufbewahrung, Idempotenz, Mandantentrennung — steht in
 * `supabase/tests/14-dsgvo-soft-delete.test.sql`.
 *
 * Voraussetzung: `npm run dev` laeuft auf Port 3000 und das Testkonto
 * existiert.
 *
 * **Das Skript fuehrt keine Loeschung aus.** Es stellt einen Antrag, prueft die
 * Sperre und widerruft ihn wieder — das Konto bleibt unveraendert. Die
 * widerrufene Antragszeile bleibt liegen: Aus einer Nutzersitzung ist sie
 * nicht loeschbar (sie ist der Nachweis), und genau das gehoert zur Zusage.
 * Das Skript nennt am Ende das SQL, mit dem sie ueber den Backend-Pfad
 * entfernt wird.
 */

import { createServerClient } from "@supabase/ssr";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { DELETION_STATUS_PATH, GRACE_DAYS } from "@/lib/account/grace";
import type { Database } from "@/lib/supabase/types";

loadEnv();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const PASSWORD = requireE2EPassword();
const EMAIL = process.env.E2E_DELETION_EMAIL ?? "import-b@example.test";

/** Die Shell-Routen, die waehrend der Karenz alle auf die Statusseite fallen. */
const SHELL_ROUTES = [
  "/dashboard",
  "/rechnungen",
  "/rechnungen/neu",
  "/umsatz",
  "/stammdaten",
  "/import",
  "/konto",
];

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "OK  " : "ROT "} ${label}${detail ? `  — ${detail}` : ""}`);
}

async function signIn(): Promise<{
  cookie: string;
  supabase: ReturnType<typeof createServerClient<Database>>;
  userId: string;
}> {
  const jar = new Map<string, string>();

  const supabase = createServerClient<Database>(SUPABASE_URL, SUPABASE_KEY, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => jar.set(name, value)),
    },
  });

  const { data, error } = await supabase.auth.signInWithPassword({
    email: EMAIL,
    password: PASSWORD,
  });
  if (error || !data.user) {
    throw new Error(`Anmeldung ${EMAIL} fehlgeschlagen: ${error?.message ?? "kein Nutzer"}`);
  }

  return {
    cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    supabase,
    userId: data.user.id,
  };
}

async function page(
  cookie: string,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; location: string | null; html: string }> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { cookie, ...(init.headers ?? {}) },
    redirect: "manual",
  });

  return {
    status: response.status,
    location: response.headers.get("location"),
    html: response.status === 200 ? await response.text() : "",
  };
}

function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

/** Der Zielpfad einer Weiterleitung, unabhaengig von absolut oder relativ. */
function target(location: string | null): string {
  return location ? new URL(location, BASE).pathname : "";
}

async function main(): Promise<void> {
  const { cookie, supabase, userId } = await signIn();
  console.log(`Angemeldet als ${EMAIL}\n`);

  // Aufraeumen vor dem Lauf waere der falsche Weg — eine Zeile aus einem
  // frueheren Lauf wuerde den ersten Abschnitt still verfaelschen. Stattdessen
  // wird sie erkannt und der Lauf abgebrochen.
  const { data: offen } = await supabase
    .from("deletion_requests")
    .select("id")
    .eq("user_id", userId)
    .eq("status", "pending")
    .maybeSingle();

  if (offen) {
    throw new Error(
      `${EMAIL} hat bereits einen offenen Loeschantrag (${offen.id}). Bitte erst widerrufen.`,
    );
  }

  console.log("1 — Normalzustand vor dem Antrag");
  {
    const dashboard = await page(cookie, "/dashboard");
    check("/dashboard ist erreichbar", dashboard.status === 200, `Status ${dashboard.status}`);

    const konto = await page(cookie, "/konto");
    check(
      "/konto zeigt den Lösch-Einstieg",
      konto.status === 200 && visibleText(konto.html).includes("Konto löschen"),
      `Status ${konto.status}`,
    );
    check(
      "und benennt die Aufbewahrungspflicht",
      visibleText(konto.html).includes("10 Jahre"),
    );
  }

  console.log("\n2 — Antrag stellen");
  const { data: antrag, error: antragError } = await supabase
    .from("deletion_requests")
    .insert({ user_id: userId })
    .select("id, requested_at, scheduled_for, status")
    .single();

  if (antragError || !antrag) {
    throw new Error(`Antrag fehlgeschlagen: ${antragError?.message ?? "keine Zeile"}`);
  }

  {
    const tage =
      (new Date(antrag.scheduled_for).getTime() - new Date(antrag.requested_at).getTime()) /
      (24 * 60 * 60 * 1000);

    check("Status ist pending", antrag.status === "pending", antrag.status);
    check(
      `Fälligkeit liegt ${GRACE_DAYS} Tage später`,
      Math.abs(tage - GRACE_DAYS) < 0.01,
      `${tage.toFixed(3)} Tage`,
    );
  }

  console.log("\n3 — Sperre: jede App-Route fällt auf die Statusseite");
  for (const route of SHELL_ROUTES) {
    const { status, location } = await page(cookie, route);
    check(
      `${route} → ${DELETION_STATUS_PATH}`,
      status === 307 && target(location) === DELETION_STATUS_PATH,
      `Status ${status}, Ziel ${target(location) || "-"}`,
    );
  }

  {
    const statusseite = await page(cookie, DELETION_STATUS_PATH);
    const text = visibleText(statusseite.html);
    check(
      `${DELETION_STATUS_PATH} bleibt erreichbar`,
      statusseite.status === 200,
      `Status ${statusseite.status}`,
    );
    check("zeigt die Restzeit", /Noch \d+ Tage? bis zur Ausführung/.test(text));
    check("bietet den Widerruf an", text.includes("Löschung widerrufen"));
    check("nennt die Aufbewahrungspflicht", text.includes("10 Jahre"));
    check("zeigt keine Hauptnavigation mehr", !text.includes("Hauptnavigation"));
  }

  {
    // API-Routen antworten mit einem Statuscode, nicht mit HTML.
    const api = await page(cookie, "/api/invoices/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    check("/api/invoices/export → 423", api.status === 423, `Status ${api.status}`);
  }

  console.log("\n4 — Ein zweiter Antrag erzeugt keine zweite Zeile");
  {
    const { error } = await supabase.from("deletion_requests").insert({ user_id: userId });
    check("zweiter Antrag wird abgewiesen", error?.code === "23505", error?.code ?? "kein Fehler");

    const { count } = await supabase
      .from("deletion_requests")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("status", "pending");

    check("genau ein offener Antrag", count === 1, `${count ?? 0}`);
  }

  console.log("\n5 — Widerruf stellt den Zugang vollständig wieder her");
  {
    const { data, error } = await supabase
      .from("deletion_requests")
      .update({ status: "cancelled" })
      .eq("id", antrag.id)
      .eq("user_id", userId)
      .eq("status", "pending")
      .select("status, cancelled_at")
      .single();

    check("Status ist cancelled", !error && data?.status === "cancelled", error?.message ?? "");
    check("Zeitpunkt festgehalten", Boolean(data?.cancelled_at));

    for (const route of SHELL_ROUTES) {
      const { status } = await page(cookie, route);
      check(`${route} ist wieder erreichbar`, status === 200, `Status ${status}`);
    }

    const statusseite = await page(cookie, DELETION_STATUS_PATH);
    check(
      "Statusseite meldet: kein Antrag offen",
      statusseite.status === 200 &&
        visibleText(statusseite.html).includes("Kein Löschantrag offen"),
      `Status ${statusseite.status}`,
    );
  }

  console.log("\n6 — Der widerrufene Antrag bleibt als Nachweis liegen");
  {
    const { error } = await supabase.from("deletion_requests").delete().eq("id", antrag.id);
    check(
      "eine Nutzersitzung kann ihn nicht löschen",
      error?.code === "42501",
      error?.code ?? "kein Fehler",
    );
  }

  console.log(
    `\nTestbestand entfernen (Backend-Pfad, z. B. über den Supabase MCP):\n` +
      `  delete from public.deletion_requests where id = '${antrag.id}';\n`,
  );

  console.log(failures === 0 ? "\nAlle Prüfungen bestanden." : `\n${failures} Prüfung(en) rot.`);
  if (failures > 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
