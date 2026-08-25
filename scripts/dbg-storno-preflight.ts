/**
 * Diagnose (temporaer, 23.08.2026): Warum scheitert Abschnitt 1 der
 * Storno-E2E am Preflight?
 *
 *   npx tsx scripts/dbg-storno-preflight.ts <invoice-id>
 *
 * Meldet sich wie `e2e-storno.ts` als Nutzer A an und ruft die **lesende**
 * Preflight-Route. Schreibt nichts, zieht keine Nummer.
 */
import { createServerClient } from "@supabase/ssr";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";

loadEnv();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const PASSWORD = requireE2EPassword();

async function main(): Promise<void> {
  const id = process.argv[2];
  if (!id) throw new Error("Aufruf: npx tsx scripts/dbg-storno-preflight.ts <invoice-id>");

  const jar = new Map<string, string>();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookieOptions: AUTH_COOKIE_OPTIONS,
      cookies: {
        getAll: () => [...jar].map(([name, value]) => ({ name, value })),
        setAll: (list) => list.forEach(({ name, value }) => jar.set(name, value)),
      },
    },
  );

  const { error } = await supabase.auth.signInWithPassword({
    email: "storno-a@rechnungstool.test",
    password: PASSWORD,
  });
  if (error) throw new Error(`Anmeldung fehlgeschlagen: ${error.message}`);

  const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

  const route = process.argv[3] ?? "preflight";
  const response = await fetch(`${BASE}/api/invoices/${id}/${route}`, {
    method: "POST",
    headers: { cookie },
  });

  console.log("HTTP", response.status);
  const body = (await response.json()) as { problems?: unknown; status?: string; number?: string };
  console.log("status:", body.status ?? "-", "| number:", body.number ?? "-");
  console.log("problems:", JSON.stringify(body.problems ?? [], null, 2).slice(0, 2000));
}

void main();
