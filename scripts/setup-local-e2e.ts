/**
 * Legt die E2E-Testkonten auf dem **lokalen** Supabase-Stack an.
 *
 *   npx tsx scripts/setup-local-e2e.ts
 *
 * Ein lokaler Stack startet von Null und kennt keine Konten — die E2E-Skripte
 * brechen dann bei der Anmeldung ab, bevor sie etwas pruefen. Dieses Skript
 * schliesst die Luecke, ohne dass das Passwort oder ein Schluessel durch die
 * Shell laufen muss:
 *
 *   - `E2E_PASSWORD` kommt aus `.env` (via `loadEnv()`), nie von der Kommandozeile.
 *   - `SUPABASE_SERVICE_ROLE_KEY` und `NEXT_PUBLIC_SUPABASE_URL` kommen als
 *     Prozessvariablen aus `npx supabase status -o env` — nie aus einer Datei.
 *
 * Das Skript verweigert jede URL, die nicht auf den lokalen Rechner zeigt. Es
 * setzt Passwoerter neu und waere gegen die Entwicklungsinstanz ein Eingriff in
 * echte Konten.
 *
 * Idempotent: Bestehende Konten bekommen das aktuelle Passwort, Profile werden
 * ueberschrieben. Der Bootstrap-Trigger (`on_auth_user_created`) legt Mandant,
 * Mitgliedschaft und leeres Profil selbst an.
 */

import { createClient } from "@supabase/supabase-js";

import { loadEnv, requireE2EPassword } from "./load-env";
import type { Database, TablesUpdate } from "@/lib/supabase/types";

loadEnv();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";

/** Fiktive Stammdaten — gleiche Form wie auf der Entwicklungsinstanz. */
const ACCOUNTS: Array<{ email: string; profile: TablesUpdate<"profiles"> | null }> = [
  {
    email: "import-a@example.test",
    profile: {
      legal_name: "Testfirma A GmbH",
      address_line1: "Musterstrasse 1",
      postal_code: "10115",
      city: "Berlin",
      country_code: "DE",
      vat_id: "DE123456789",
      seller_contact_name: "Erika Muster",
      seller_contact_email: "kontakt-a@example.test",
      seller_contact_phone: "+49 30 000000",
    },
  },
  {
    email: "import-b@example.test",
    profile: {
      legal_name: "Testfirma B GmbH",
      address_line1: "Beispielweg 2",
      postal_code: "80331",
      city: "Muenchen",
      country_code: "DE",
      vat_id: "DE987654321",
      seller_contact_name: "Max Beispiel",
      seller_contact_email: "kontakt-b@example.test",
      seller_contact_phone: "+49 89 000000",
    },
  },
  // Spec 14: Konto ohne Daten — bleibt bewusst beim leeren Profil.
  { email: "leer@example.test", profile: null },
];

function assertLocal(url: string): void {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL ist keine gueltige URL.");
  }

  if (host !== "127.0.0.1" && host !== "localhost") {
    // Nennt den Host, nie einen Schluessel.
    throw new Error(
      `Abbruch: ${host} ist kein lokaler Stack. Dieses Skript setzt Passwoerter ` +
        "neu und laeuft deshalb nur gegen 127.0.0.1/localhost.",
    );
  }
}

async function main(): Promise<void> {
  assertLocal(SUPABASE_URL);

  if (!SERVICE_ROLE_KEY) {
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY fehlt. Als Prozessvariable aus `npx supabase status -o env` setzen.",
    );
  }

  const password = requireE2EPassword();
  const admin = createClient<Database>(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: list, error: listError } = await admin.auth.admin.listUsers({ perPage: 1000 });
  if (listError) throw new Error(`Konten nicht lesbar: ${listError.message}`);

  for (const account of ACCOUNTS) {
    const existing = list.users.find((user) => user.email === account.email);
    let userId: string;

    if (existing) {
      const { error } = await admin.auth.admin.updateUserById(existing.id, { password });
      if (error) throw new Error(`${account.email}: Passwort nicht gesetzt: ${error.message}`);
      userId = existing.id;
      console.log(`  ${account.email}: vorhanden, Passwort aktualisiert`);
    } else {
      const { data, error } = await admin.auth.admin.createUser({
        email: account.email,
        password,
        email_confirm: true,
      });
      if (error || !data.user) {
        throw new Error(`${account.email}: nicht angelegt: ${error?.message ?? "kein Nutzer"}`);
      }
      userId = data.user.id;
      console.log(`  ${account.email}: angelegt`);
    }

    if (!account.profile) continue;

    const { data: membership, error: membershipError } = await admin
      .from("memberships")
      .select("organization_id")
      .eq("user_id", userId)
      .limit(1)
      .maybeSingle();
    if (membershipError || !membership) {
      throw new Error(`${account.email}: kein Mandant (Bootstrap-Trigger?)`);
    }

    const { error: profileError } = await admin
      .from("profiles")
      .update(account.profile)
      .eq("organization_id", membership.organization_id);
    if (profileError) {
      throw new Error(`${account.email}: Profil nicht gesetzt: ${profileError.message}`);
    }
    console.log(`  ${account.email}: Profil gesetzt`);
  }
}

main()
  .then(() => {
    process.exitCode = 0;
  })
  .catch((error: unknown) => {
    console.error(`\nAbbruch: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
