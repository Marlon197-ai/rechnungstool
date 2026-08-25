/**
 * End-to-end-Verifikation von Dashboard und Umsatz-Ansicht (Spec 12) gegen die
 * LAUFENDE App.
 *
 *   npx tsx scripts/e2e-umsatz.ts
 *
 * Kein Unit-Test: Es rendern die echten Server Components mit der Session
 * zweier echter Nutzer, also unter scharfer RLS. Geprueft wird das **gelieferte
 * HTML** — was der Browser daraus malt, ist Sache des Visual Verification Loop.
 *
 * Voraussetzung: `npm run dev` laeuft auf Port 3000, die Testnutzer
 * `import-a@example.test` / `import-b@example.test` existieren und der
 * Testbestand aus der Spec-12-Verifikation liegt in der Datenbank
 * (9 ausgestellte Rechnungen 2026 mit 8.290,00 € netto, 3 aus 2025 mit
 * 6.000,00 €, zwei Entwuerfe, zwei Storno-Paare).
 *
 * **Was hier NICHT geprueft wird:** die Balken selbst. Recharts misst seinen
 * Container im Browser; server-seitig steht an dieser Stelle ein leerer
 * Rahmen. Das Chart wird deshalb im Browser geprueft — die **Zahlen** darunter
 * stehen im HTML und werden hier gegen die Datenbank gestellt.
 */

import { createServerClient } from "@supabase/ssr";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";

loadEnv();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const PASSWORD = requireE2EPassword();

/**
 * Der Legendeneintrag des Vergleichs.
 *
 * Die Toleranz gegenueber Leerzeichen ist noetig, weil `visibleText` fuer jedes
 * entfernte Tag ein Leerzeichen einsetzt — aus `Vorzeitraum<span>(01.01.2025…`
 * wird `Vorzeitraum ( 01.01.2025…`. Nach dem Wort allein darf hier nicht
 * gesucht werden: So heisst auch der Schalter, der den Vergleich abschaltet.
 */
const LEGEND_ENTRY = /Vorzeitraum \(\s*\d{2}\.\d{2}\.\d{4}/;

/** Geschuetztes Leerzeichen — `Intl` setzt es zwischen Betrag und Waehrung. */
const NBSP = " ";
const euro = (text: string) => `${text}${NBSP}€`;

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "OK  " : "ROT "} ${label}${detail ? `  — ${detail}` : ""}`);
}

async function signIn(email: string): Promise<string> {
  const jar = new Map<string, string>();

  const supabase = createServerClient(SUPABASE_URL, SUPABASE_KEY, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => jar.set(name, value)),
    },
  });

  const { error } = await supabase.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`Anmeldung ${email} fehlgeschlagen: ${error.message}`);

  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

async function page(cookie: string, path: string): Promise<{ status: number; html: string }> {
  const response = await fetch(`${BASE}${path}`, { headers: { cookie }, redirect: "manual" });
  return { status: response.status, html: await response.text() };
}

/**
 * Der sichtbare Text einer Seite.
 *
 * Tags, `<script>`-Inhalte und Attribute fliegen raus — **bevor** irgendetwas
 * gesucht wird. Sonst faende eine Suche nach einem Zustand die
 * Utility-Klasse, die ihn im Namen fuehrt, und waere immer gruen
 * (`learning.md`, Spec 11). Aus demselben Grund steht die RSC-Nutzlast am Ende
 * des Dokuments hier nicht mehr zur Verfuegung.
 */
function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s*\n\s*/g, " ")
    .replace(/[ \t]+/g, " ");
}

async function main(): Promise<void> {
  const a = await signIn("import-a@example.test");
  const b = await signIn("import-b@example.test");

  // -------------------------------------------------------------------------
  console.log("\n=== 1 — Dashboard: Kennzahlen im laufenden Jahr ===");
  {
    const { status, html } = await page(a, "/dashboard");
    const text = visibleText(html);

    check("Seite antwortet", status === 200, `HTTP ${status}`);
    check("Nettoumsatz 8.290,00 €", text.includes(euro("8.290,00")));
    check("Enthaltene USt 1.575,10 €", text.includes(euro("1.575,10")));
    check("Ausgestellte Rechnungen: 9", /Ausgestellte Rechnungen\s*9\b/.test(text));

    // (8290 - 6000) / 6000 = 38,1666… -> auf eine Nachkommastelle 38,2
    check("Delta zum Vorjahr +38,2 %", text.includes("+38,2 %"), "Vorjahr 6.000,00 €");
    check("Vorzeitraum benannt", text.includes("01.01.2025 – 31.12.2025"));

    // Die beiden Entwuerfe tragen 50.000,00 € und 12.345,67 €. Taeuchten sie in
    // einer Kennzahl auf, stuende hier ein ganz anderer Betrag.
    check("Entwuerfe zaehlen nicht", !text.includes(euro("62.345,67")) && !text.includes(euro("58.290,00")));
    check("Entwurf ist trotzdem in der Liste", text.includes("Entwurf von heute"));

    check("Primaeraktion vorhanden", /href="\/rechnungen\/neu"/.test(html) && text.includes("Neue Rechnung"));
    check("Link in die Umsatz-Ansicht", /href="\/umsatz"/.test(html));
    check("Kurzliste verlinkt Rechnungen", /href="\/rechnungen"/.test(html));

    const rows = [...html.matchAll(/href="\/rechnungen\/[0-9a-f-]{36}"/g)];
    check("acht Zeilen in der Kurzliste", rows.length === 8, `${rows.length} Zeilen`);

    check("kein NaN/Infinity im Dokument", !/NaN|Infinity/.test(text));
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 2 — Dashboard: Zeitfilter wird mitgenommen ===");
  {
    const { html } = await page(a, "/dashboard?range=month");
    check(
      "Link traegt den aktiven Zeitraum",
      /href="\/umsatz\?range=month"/.test(html),
      "aus dem Dashboard heraus",
    );

    const off = await page(a, "/dashboard?range=month&compare=off");
    check(
      "abgeschalteter Vergleich wandert mit",
      /href="\/umsatz\?range=month&(amp;)?compare=off"/.test(off.html),
    );
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 3 — /umsatz: Tabelle, Summenzeile, Perioden ===");
  {
    const { status, html } = await page(a, "/umsatz");
    const text = visibleText(html);

    check("Seite antwortet", status === 200, `HTTP ${status}`);
    check("Koernung Monat", text.includes("je Monat"), "365 Tage -> Monatsbuckets");

    // Zwoelf Monatszeilen plus Summenzeile. Ein fehlender Monat waere hier eine
    // fehlende Zeile — genau das darf `generate_series` nicht zulassen.
    for (const month of [
      "Januar 2026",
      "Februar 2026",
      "März 2026",
      "April 2026",
      "Mai 2026",
      "Juni 2026",
      "Juli 2026",
      "August 2026",
      "September 2026",
      "Oktober 2026",
      "November 2026",
      "Dezember 2026",
    ]) {
      check(`Periode ${month}`, text.includes(month));
    }

    check("Summenzeile 8.290,00 €", /Summe\s*8\.290,00/.test(text.replace(/ /g, " ")));
    check("Storno-Monat Juni auf 0,00 €", text.includes(euro("0,00")), "Paar hebt sich auf");
    check("Oktober negativ (-900,00 €)", text.includes(euro("-900,00")), "Storno-Ueberhang");
    check("Legende nennt den Vorzeitraum", LEGEND_ENTRY.test(text));
    check("kein NaN/Infinity im Dokument", !/NaN|Infinity/.test(text));
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 4 — /umsatz: Koernung folgt der Zeitraumlaenge ===");
  {
    const august = await page(a, "/umsatz?range=month");
    const augustText = visibleText(august.html);
    check("August (31 Tage) -> je Tag", augustText.includes("je Tag"));
    check("Tagesperiode 01.08.2026", augustText.includes("01.08.2026"));
    check("Tagesbetrag 640,00 €", augustText.includes(euro("640,00")));

    // 61 Tage -> Wochen (Grenze 31/32 in scripts/check-revenue.ts belegt)
    const zweiMonate = await page(a, "/umsatz?range=custom&from=2026-06-01&to=2026-07-31");
    const wochenText = visibleText(zweiMonate.html);
    check("61 Tage -> je Kalenderwoche", wochenText.includes("je Kalenderwoche"));
    check("Wochenperiode mit Anfangsdatum", /KW \d+ · ab \d{2}\.\d{2}\.2026/.test(wochenText));
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 5 — Vergleich abschaltbar, Zustand in der URL ===");
  {
    const an = visibleText((await page(a, "/umsatz")).html);
    const aus = visibleText((await page(a, "/umsatz?compare=off")).html);

    check("mit Vergleich: Delta sichtbar", an.includes("+38,2 %"));
    check("ohne Vergleich: kein Delta", !aus.includes("+38,2 %"));

    check("mit Vergleich: Legende mit Zeitraum", LEGEND_ENTRY.test(an));
    check("ohne Vergleich: keine Legende dafuer", !LEGEND_ENTRY.test(aus));
    check("ohne Vergleich: kein Bezugswert an der Kachel", !aus.includes("ggü."));
    check("Schalter bleibt in beiden Zustaenden sichtbar", an.includes("Vorzeitraum vergleichen") && aus.includes("Vorzeitraum vergleichen"));

    check("Kennzahl bleibt gleich", aus.includes(euro("8.290,00")), "nur der Bezug faellt weg");
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 6 — Nullfall: kein Vorzeitraum, kein NaN ===");
  {
    // 2025-01 hat keinen Vorlaeufer im Bestand (Dezember 2024 ist leer).
    const { html } = await page(a, "/umsatz?range=custom&from=2025-03-01&to=2025-03-31");
    const text = visibleText(html);

    check("Delta als Gedankenstrich", text.includes("—"));
    check("Hinweis 'kein Vorzeitraum'", text.includes("kein Vorzeitraum"));
    check("kein Infinity", !/Infinity/.test(text));
    check("kein NaN", !/NaN/.test(text));
    check("Kennzahl trotzdem da", text.includes(euro("2.000,00")));
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 7 — Leerer Zeitraum: eigener Zustand statt leerem Rahmen ===");
  {
    const { html } = await page(a, "/umsatz?range=custom&from=2026-11-01&to=2026-11-30");
    const text = visibleText(html);

    check("Empty State benannt", text.includes("Keine Rechnungen in diesem Zeitraum"));
    check("Zeitraum im Text", text.includes("01.11.2026") && text.includes("30.11.2026"));
    check("Weg nach vorn", /href="\/rechnungen"/.test(html));
    // Kein Kachel-Rauschen: Die KPI-Zeile bleibt in diesem Zustand aus.
    check("keine Null-Kacheln", !text.includes("Enthaltene USt"));
    check("Toolbar bleibt bedienbar", text.includes("Vorzeitraum vergleichen"));
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 8 — Deep-Link und Reload stellen denselben Zustand her ===");
  {
    const url = "/umsatz?range=custom&from=2026-06-01&to=2026-07-31&compare=off";
    const first = visibleText((await page(a, url)).html);
    const second = visibleText((await page(a, url)).html);

    check("zwei Abrufe, gleiche Zahlen", first === second);
    check("Zeitraum aus der URL", first.includes("01.06.2026") && first.includes("31.07.2026"));
    check("Vergleich bleibt aus", !first.includes("ggü."));
  }

  // -------------------------------------------------------------------------
  console.log("\n=== 9 — RLS: der zweite Mandant sieht ausschliesslich sich selbst ===");
  {
    const dashboard = visibleText((await page(b, "/dashboard")).html);
    const umsatz = visibleText((await page(b, "/umsatz")).html);

    check("B sieht seine eigene Zahl", dashboard.includes(euro("777,00")));
    check("B sieht A's Umsatz nicht", !dashboard.includes(euro("8.290,00")));
    check("B sieht A's Kunden nicht", !dashboard.includes("Nordwind"));
    check("B: Umsatz-Ansicht ohne fremde Zahlen", !umsatz.includes(euro("8.290,00")));
    check("B: eigene Periode vorhanden", umsatz.includes("Februar 2026"));

    // Ohne Session fuehrt der Weg auf die Anmeldung, nicht auf Zahlen.
    const anonym = await fetch(`${BASE}/umsatz`, { redirect: "manual" });
    const ziel = anonym.headers.get("location") ?? "";
    check(
      "ohne Session: Umleitung auf /login",
      anonym.status >= 300 && anonym.status < 400 && ziel.includes("/login"),
      `HTTP ${anonym.status} -> ${ziel || "(kein Location-Kopf)"}`,
    );
  }

  // -------------------------------------------------------------------------
  console.log(`\n${failures === 0 ? "ALLES GRUEN" : `ROT: ${failures} Pruefung(en) fehlgeschlagen`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
