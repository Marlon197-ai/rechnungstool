/**
 * Der Storno bei nicht erreichbarem Validierungs-Container (Spec 08, Review
 * 06.08.2026, Befund B4).
 *
 *   npx tsx scripts/e2e-storno-validator-down.ts
 *
 * Voraussetzung ist ein Dev-Server, der **absichtlich** ins Leere validiert:
 *
 *   VALIDATOR_URL=http://127.0.0.1:9 FINALIZE_GATE_SECRET=<wert> npm run dev
 *
 * Warum ein eigenes Skript und kein Abschnitt in `e2e-storno.ts`: Der Zustand
 * ist eine Eigenschaft des **Prozesses**, nicht des Aufrufs. Ein Server, der
 * nicht validieren kann, kann auch sonst nichts pruefen — die uebrigen
 * Abschnitte waeren in diesem Lauf sinnlos.
 *
 * Geprueft wird das, was vorher schiefging: Der Storno-Entwurf entsteht, bevor
 * irgendetwas geprueft ist. Wirft der Ablauf danach — und `assertValidatorReady`
 * wirft hier —, blieb er als 384-Zeile stehen. `existingStorno` filtert
 * Entwuerfe heraus und fand ihn nie wieder; jeder weitere Versuch legte einen
 * neuen an, sichtbar in der Rechnungsliste unter dem Filter „Storno".
 */

import { createServerClient } from "@supabase/ssr";

import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { loadEnv, requireE2EPassword } from "./load-env";

// Wie `e2e-storno.ts` (Befund vom 22.08.2026) fehlte auch hier der Aufruf:
// `tsx` laedt keine Umgebungsdatei, der Lauf waere an `SUPABASE_URL undefined`
// gestorben. Er faellt erst jetzt auf, weil das Passwort keinen Vorgabewert
// mehr hat und ein fehlendes Laden dadurch sofort sichtbar wird.
loadEnv();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const PASSWORD = requireE2EPassword();

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "OK  " : "FEHL"} ${label}${detail ? `  — ${detail}` : ""}`);
}

async function main(): Promise<void> {
  const invoiceId = process.env.E2E_INVOICE_ID;
  const email = process.env.E2E_EMAIL_A ?? "storno-a@rechnungstool.test";
  if (!invoiceId) throw new Error("E2E_INVOICE_ID fehlt (eine finalisierte, nicht stornierte Rechnung).");

  // Ein Client mit derselben Session, die auch die Route sieht — die Abfrage
  // unten laeuft damit unter scharfer RLS und nicht am Mandanten vorbei.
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
  const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

  const before = await supabase
    .from("invoices")
    .select("id", { count: "exact", head: true })
    .eq("cancels_invoice_id", invoiceId)
    .eq("status", "draft");

  console.log("Storno bei nicht erreichbarem Validierungs-Container\n");
  console.log(`  Storno-Entwuerfe vorher: ${before.count ?? 0}`);

  // Zweimal, weil sich die Leichen genau dadurch anhaeuften: Der zweite Versuch
  // fand den ersten Entwurf nicht wieder und legte einen weiteren an.
  for (const versuch of [1, 2]) {
    const response = await fetch(`${BASE}/api/invoices/${invoiceId}/storno`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const json = (await response.json()) as { problems?: Array<{ message?: string }> };
    check(
      `Versuch ${versuch}: HTTP 503 statt Storno`,
      response.status === 503,
      `HTTP ${response.status}: ${json?.problems?.[0]?.message?.slice(0, 90) ?? ""}`,
    );
  }

  const after = await supabase
    .from("invoices")
    .select("id", { count: "exact", head: true })
    .eq("cancels_invoice_id", invoiceId)
    .eq("status", "draft");

  check(
    "Kein Storno-Entwurf zurueckgeblieben",
    (after.count ?? 0) === (before.count ?? 0),
    `vorher ${before.count ?? 0}, nachher ${after.count ?? 0}`,
  );

  // Und die Rechnung ist unveraendert: kein halber Vorgang, keine Nummer weg.
  const invoice = await supabase
    .from("invoices")
    .select("status, cancelled_by_invoice_id")
    .eq("id", invoiceId)
    .maybeSingle();

  check(
    "Original unveraendert finalisiert",
    invoice.data?.status === "finalized" && invoice.data?.cancelled_by_invoice_id === null,
    `${invoice.data?.status}`,
  );

  console.log(`\nB4-CHECK ${failures === 0 ? "GRÜN" : `ROT: ${failures} Abweichung(en)`}`);
  if (failures > 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
