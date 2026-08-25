/**
 * Diagnose fuer den Finalize-Gate-Nachweis (Spec 07/08).
 *
 *   npx tsx scripts/dbg-gate-env.ts
 *
 * Beantwortet genau eine Frage: **Sieht der Serverpfad `FINALIZE_GATE_SECRET`,
 * und wenn nein — wo genau bricht die Kette?** Ausgegeben werden ausschliesslich
 * Schluessel-Namen, Laengen und Hygiene-Flags. Kein Wert verlaesst dieses
 * Skript — weder ganz noch als Ausschnitt oder Hash (rules/security.md,
 * `.env` ist fuer den Agenten gesperrt).
 *
 * Wegwerf-Diagnose: Nach geklaertem Befund wieder loeschen.
 */

import { existsSync, readFileSync } from "node:fs";

import { loadEnv, requireE2EPassword } from "./load-env";

/** Die Dateien, die `next dev` laedt — in genau dieser Rangfolge. */
const NEXT_ENV_FILES = [".env.development.local", ".env.local", ".env.development", ".env"];

const REQUIRED = [
  "FINALIZE_GATE_SECRET",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
];

const OPTIONAL = [
  "E2E_INVOICE_ID",
  "E2E_DRAFT_ID",
  "E2E_BROKEN_ID",
  "E2E_B2_INVOICE_ID",
  "E2E_B2_STORNO_ID",
  "E2E_PASSWORD",
  "E2E_BASE_URL",
  "VALIDATOR_URL",
];

function report(key: string): string {
  const raw = process.env[key];

  if (raw === undefined) return `UNGESETZT`;

  const flags: string[] = [];
  if (raw !== raw.trim()) flags.push("Leerzeichen aussen");
  if (/^["']|["']$/.test(raw)) flags.push("Anfuehrungszeichen im Wert");
  if (/[\r\n]/.test(raw)) flags.push("Zeilenumbruch im Wert");
  if (raw.trim() === "") flags.push("LEER");

  return `gesetzt, Laenge ${raw.length}${flags.length ? `  [!] ${flags.join(", ")}` : ""}`;
}

/** Schluessel-Namen einer Env-Datei — ohne jeden Wert. */
function keyNames(file: string): string[] {
  const names: string[] = [];

  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;
    names.push(trimmed.slice(0, separator).trim());
  }

  return names;
}

const preexisting = new Set(Object.keys(process.env));

console.log("1 — Env-Dateien im Projektwurzelverzeichnis");
for (const file of NEXT_ENV_FILES) {
  console.log(`  ${existsSync(file) ? "vorhanden " : "fehlt     "} ${file}`);
}

console.log("\n2 — Schluessel-Namen in den vorhandenen Dateien (keine Werte)");
for (const file of NEXT_ENV_FILES) {
  if (!existsSync(file)) continue;
  const names = keyNames(file);
  console.log(`  ${file}: ${names.length} Eintrag/Eintraege`);
  for (const name of names) console.log(`      ${name}`);
}

console.log("\n3 — Bereits im Prozess gesetzt (vor dem Laden der Datei)");
for (const key of [...REQUIRED, ...OPTIONAL]) {
  if (preexisting.has(key)) console.log(`  ${key}`);
}
if (![...REQUIRED, ...OPTIONAL].some((key) => preexisting.has(key))) {
  console.log("  (keine)");
}

loadEnv();

console.log("\n4 — Nach loadEnv() — so sieht es ein tsx-Skript");
for (const key of REQUIRED) console.log(`  ${key.padEnd(38)} ${report(key)}`);
console.log("");
for (const key of OPTIONAL) console.log(`  ${key.padEnd(38)} ${report(key)}`);

const token = process.env.FINALIZE_GATE_SECRET?.trim();
console.log(
  `\n5 — Befund: ${
    token
      ? "FINALIZE_GATE_SECRET ist vorhanden. Ein Fehlschlag liegt dann nicht am Fehlen, sondern am Wert (Gate-Token stimmt nicht) oder am Serverprozess, der ohne die Variable gestartet wurde."
      : "FINALIZE_GATE_SECRET fehlt im Serverpfad — Festschreiben und Storno sind fail-closed gesperrt."
  }`,
);

/**
 * 6 — Stimmt der Wert mit `private.gate_secrets` ueberein?
 *
 * Nebenwirkungsfrei pruefbar, weil `finalize_invoice` das Gate **vor** dem
 * Lookup prueft: Mit einer Zufalls-UUID gibt es keine Zeile, keine Sperre und
 * keine gezogene Nummer — nur die Fehlermeldung verraet, welche der beiden
 * Huerden gegriffen hat.
 *
 *   „kein direkt aufrufbarer Endpunkt"  -> Token falsch (Gate hat abgewiesen)
 *   „invoice not found or not draft"    -> Token RICHTIG, Gate passiert
 */
async function probeGate(): Promise<void> {
  if (!token) return;

  const email = process.env.E2E_EMAIL ?? "storno-a@rechnungstool.test";
  const password = requireE2EPassword();

  const { createClient } = await import("@supabase/supabase-js");
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false } },
  );

  const auth = await supabase.auth.signInWithPassword({ email, password });
  if (auth.error) {
    console.log(`\n6 — Gate-Abgleich nicht moeglich: Anmeldung fehlgeschlagen (${auth.error.message})`);
    return;
  }

  const { error } = await supabase.rpc("finalize_invoice", {
    p_invoice_id: crypto.randomUUID(),
    p_gate_token: token,
    p_fingerprint: "diagnose",
  });

  const message = error?.message ?? "(kein Fehler — unerwartet)";
  const passed = /not found or not draft/i.test(message);
  const rejected = /direkt aufrufbarer Endpunkt/i.test(message);

  console.log(
    `\n6 — Gate-Abgleich gegen private.gate_secrets ('finalize')\n` +
      `  Antwort der Datenbank: ${message}\n` +
      `  ${
        passed
          ? "-> Das Gate wurde PASSIERT. Der Wert in .env stimmt mit dem DB-Geheimnis ueberein."
          : rejected
            ? "-> Das Gate hat ABGEWIESEN. Der Wert in .env ist ein ANDERER als der in private.gate_secrets."
            : "-> Unerwartete Antwort, bitte oben lesen."
      }`,
  );

  await supabase.auth.signOut();
}

probeGate().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
