/**
 * Spec 25 — Eingangsrechnungen aus einem ueberwachten Ordner, am Stueck und
 * gegen echte Dienste (lokaler Stack, echter Worker, Ollama).
 *
 *   npx tsx scripts/e2e-folder-import.ts
 *
 *   1  XRechnung (CII), ZUGFeRD-PDF und reines PDF landen im Ordner; die
 *      ZUGFeRD-Datei wird dabei in Stuecken geschrieben und darf erst nach
 *      dem Schreiben gelesen werden
 *   2  Alle drei: Beleg mit Herkunft „folder", Status checked/needs_review,
 *      Dateien in importiert/, Ordner leer — ohne Browserfenster
 *   3  Dieselbe Datei erneut: kein zweiter Beleg, Datei in duplikat/
 *   4  Falscher Typ und Groessenlimit: abgelehnt/ mit Grund, kein Job
 *   5  Unterordner, versteckte und temporaere Dateien bleiben unberuehrt
 *   6  Neustart zwischen Anlegen und Verschieben: importiert/, kein Doppel
 *   7  Mandantentrennung: Mandant B sieht nichts; die Worker-Logs nennen
 *      weder Dateinamen noch Pfade
 *
 * Voraussetzungen — **nur gegen den lokalen Stack**: Prozessvariablen
 * `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
 * `SUPABASE_SERVICE_ROLE_KEY`, `INCOMING_CHECKS_GATE_SECRET` (derselbe Wert in
 * `private.gate_secrets`) und `E2E_PASSWORD`; `ollama serve` mit dem
 * Extraktionsmodell fuer das reine PDF. Kein Schluessel wird ausgegeben.
 *
 * Nicht wiederholbar ohne Neuaufsetzen der Fixtures ist es nicht: Jeder Lauf
 * traegt eine neue Rechnungsnummer, sonst schluege die Duplikatpruefung zu.
 */

import { spawn, type ChildProcessByStdio } from "node:child_process";
import { mkdir, mkdtemp, open, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";

import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { FIXTURES } from "@/lib/invoice/generate/fixtures";
import { generateXRechnung, generateZugferd } from "@/lib/invoice/generate";
import { generateInvoicePdf } from "@/lib/invoice/generate/pdf/build";
import { invoiceDraftSchema } from "@/lib/invoice/draft/schema";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { intakeIncomingFile } from "@/lib/incoming/intake";
import { sha256Hex } from "@/lib/incoming/upload";
import type { Database } from "@/lib/supabase/types";

loadEnv();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
const PASSWORD = requireE2EPassword();

const WORKER_ID = `e2e-folder-${process.pid}`;
const PIPELINE_TIMEOUT_MS = 20 * 60 * 1000;

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "OK  " : "FEHL"} ${label}${detail ? `  — ${detail}` : ""}`);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, probe: () => Promise<T | null | false>, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await sleep(1500);
  }
  console.log(`      (Zeitablauf: ${what})`);
  return null;
}

// --- Worker als Kindprozess ---------------------------------------------------

type Worker = { child: ChildProcessByStdio<null, Readable, Readable>; lines: string[] };

function startWorker(folders: string): Worker {
  const child = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "worker/index.ts"], {
    env: { ...process.env, WORKER_ID, WORKER_SWEEP_MS: "8000", INCOMING_FOLDERS: folders },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines: string[] = [];
  const collect = (chunk: Buffer): void => {
    for (const line of chunk.toString("utf8").split(/\r?\n/)) {
      if (line.trim() === "") continue;
      lines.push(line);
    }
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  return { child, lines };
}

async function stopWorker(worker: Worker): Promise<void> {
  const exited = new Promise<void>((resolve) => worker.child.once("exit", () => resolve()));
  worker.child.kill();
  await Promise.race([exited, sleep(10_000)]);
}

// --- Fixtures ---------------------------------------------------------------

function input(number: string, profile: "xrechnung_cii" | "zugferd_en16931") {
  const draft = invoiceDraftSchema.parse({ ...FIXTURES[0].draft });
  return { draft, totals: calculateTotals(draft), invoiceNumber: number, profile };
}

async function plainPdf(number: string): Promise<Uint8Array> {
  const draft = invoiceDraftSchema.parse({ ...FIXTURES[0].draft, outputMode: "pdf_only" });
  return generateInvoicePdf({ draft, totals: calculateTotals(draft), invoiceNumber: number, profile: "zugferd_en16931" }, null);
}

async function main(): Promise<void> {
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(SUPABASE_URL)) {
    throw new Error("Dieses Skript laeuft nur gegen den lokalen Stack.");
  }
  if (!SERVICE_ROLE_KEY || !process.env.INCOMING_CHECKS_GATE_SECRET?.trim()) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY und INCOMING_CHECKS_GATE_SECRET muessen gesetzt sein.");
  }

  const admin = createClient<Database>(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const run = Date.now().toString(36);

  const { data: userA } = await admin.from("memberships").select("organization_id, user_id").limit(100);
  const { data: users } = await admin.auth.admin.listUsers({ perPage: 200 });
  const idOf = (email: string) => users?.users.find((u) => u.email === email)?.id;
  const orgOf = (email: string) => userA?.find((m) => m.user_id === idOf(email))?.organization_id;
  const orgA = orgOf("import-a@example.test");
  const orgB = orgOf("import-b@example.test");
  if (!orgA || !orgB) throw new Error("Konten import-a/-b fehlen (scripts/setup-local-e2e.ts).");

  const root = await mkdtemp(join(tmpdir(), "folder-e2e-"));
  const folder = join(root, "eingang");
  await mkdir(folder);
  const secretName = `lieferant-mueller-${run}`; // darf in keinem Log auftauchen

  // ---------------------------------------------------------------- 1 — Fixtures
  console.log("\n=== 1 — Fixtures und Start ===");
  const xml = new TextEncoder().encode(generateXRechnung(input(`F25-${run}-X`, "xrechnung_cii")).xml);
  const zugferd = (await generateZugferd(input(`F25-${run}-Z`, "zugferd_en16931"))).pdf;
  const plain = await plainPdf(`F25-${run}-P`);
  const hashes = { xml: sha256Hex(xml), zugferd: sha256Hex(zugferd), plain: sha256Hex(plain) };
  check("drei verschiedene Dateien", new Set(Object.values(hashes)).size === 3);

  let worker = startWorker(`${orgA}=${folder}`);
  const active = await until("Ordner-Import aktiv", async () => worker.lines.some((l) => l.includes("Ordner-Import aktiv")), 120_000);
  check("Worker meldet den Ordner-Import als aktiv", Boolean(active));

  const jobOf = async (sha: string) =>
    (await admin.from("import_jobs").select("id, status, origin, organization_id, incoming_invoice_id, worker_route").eq("file_sha256", sha).eq("kind", "incoming_invoice")).data ?? [];

  // ------------------------------------------- 1b — halb geschriebene Datei
  console.log("\n=== 1b — Datei in Stuecken schreiben ===");
  await writeFile(join(folder, `${secretName}-x.xml`), xml);
  await writeFile(join(folder, `${secretName}-p.pdf`), plain);

  const handle = await open(join(folder, `${secretName}-z.pdf`), "w");
  const half = Math.floor(zugferd.length / 6);
  let early = false;
  for (let i = 0; i < 6; i += 1) {
    await handle.write(zugferd.subarray(i * half, i === 5 ? undefined : (i + 1) * half));
    await sleep(2500);
    if ((await jobOf(hashes.zugferd)).length > 0) early = true;
  }
  const stillThere = (await readdir(folder)).includes(`${secretName}-z.pdf`);
  check("waehrend des Schreibens kein Job und Datei am Platz", !early && stillThere);
  await handle.close();

  // ------------------------------------------------------ 2 — Pipeline
  console.log("\n=== 2 — Pipeline ohne Browserfenster ===");
  const done = (status: string) => status === "checked" || status === "needs_review";
  const results: Record<string, string | null> = {};
  for (const [name, sha] of Object.entries(hashes)) {
    const invoice = await until(
      `Beleg ${name}`,
      async () => {
        const [job] = await jobOf(sha);
        if (!job?.incoming_invoice_id) return null;
        const { data } = await admin.from("incoming_invoices").select("id, status, source, organization_id").eq("id", job.incoming_invoice_id).maybeSingle();
        return data && done(data.status) ? data : null;
      },
      name === "plain" ? PIPELINE_TIMEOUT_MS : 3 * 60 * 1000,
    );
    results[name] = invoice?.status ?? null;
    check(`${name}: Beleg checked/needs_review`, Boolean(invoice), `${invoice?.status ?? "—"} (${invoice?.source ?? "—"})`);
    const [job] = await jobOf(sha);
    check(`${name}: Herkunft folder im Mandanten A`, job?.origin === "folder" && job.organization_id === orgA);
    check(`${name}: Beleg im Mandanten A`, invoice?.organization_id === orgA);
  }

  await until("Ordner leer", async () => (await readdir(folder)).filter((n) => n !== "importiert").length === 0, 60_000);
  const rootNow = await readdir(folder);
  check("Ordner enthaelt nur noch importiert/", rootNow.length === 1 && rootNow[0] === "importiert", rootNow.join(","));
  const imported = await readdir(join(folder, "importiert")).catch(() => []);
  check("drei Dateien in importiert/", imported.length === 3, `${imported.length}`);

  // ------------------------------------------------------ 3 — Duplikat
  console.log("\n=== 3 — Duplikat ===");
  await writeFile(join(folder, `${secretName}-x.xml`), xml);
  const dup = await until("duplikat/", async () => (await readdir(join(folder, "duplikat")).catch(() => [])).length > 0, 90_000);
  check("Datei in duplikat/", Boolean(dup));
  check("weiterhin genau ein Job", (await jobOf(hashes.xml)).length === 1);

  // ------------------------------------------------------ 4 — Abgelehnt
  console.log("\n=== 4 — Abgelehnt ===");
  const jobsBefore = (await admin.from("import_jobs").select("id", { count: "exact", head: true }).eq("organization_id", orgA)).count ?? 0;
  await writeFile(join(folder, "falsch.docx"), new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3, 4]));
  await writeFile(join(folder, "gross.pdf"), new Uint8Array(10 * 1024 * 1024 + 1024).fill(0x25));
  const rejected = await until("abgelehnt/", async () => ((await readdir(join(folder, "abgelehnt")).catch(() => [])).length >= 2 ? true : null), 120_000);
  const names = (await readdir(join(folder, "abgelehnt")).catch(() => [])).sort();
  check("zwei Dateien in abgelehnt/", Boolean(rejected));
  check("Grund im Namen", names.includes("falsch.abgelehnt-typ.docx") && names.includes("gross.abgelehnt-groesse.pdf"), names.join(","));
  const jobsAfter = (await admin.from("import_jobs").select("id", { count: "exact", head: true }).eq("organization_id", orgA)).count ?? 0;
  check("kein Job fuer abgelehnte Dateien", jobsAfter === jobsBefore, `${jobsBefore} → ${jobsAfter}`);

  // ------------------------------------------------------ 5 — nicht anfassen
  console.log("\n=== 5 — Unterordner, versteckt, temporaer ===");
  await mkdir(join(folder, "unter"));
  await writeFile(join(folder, "unter", "x.pdf"), plain);
  await writeFile(join(folder, ".versteckt.pdf"), plain);
  await writeFile(join(folder, "halb.tmp"), plain);
  await writeFile(join(folder, "~$wort.pdf"), plain);

  // ------------------------------------------------------ 6 — Neustart
  console.log("\n=== 6 — Neustart zwischen Anlegen und Verschieben ===");
  await stopWorker(worker);
  const restartXml = new TextEncoder().encode(generateXRechnung(input(`F25-${run}-R`, "xrechnung_cii")).xml);
  const restartSha = sha256Hex(restartXml);
  const created = await intakeIncomingFile({
    supabase: admin,
    organizationId: orgA,
    bytes: restartXml,
    filename: "neustart.xml",
    origin: "folder",
  });
  check("Job wie nach einem Abbruch angelegt", created.ok);
  await writeFile(join(folder, "neustart.xml"), restartXml); // die Datei wurde nie verschoben
  worker = startWorker(`${orgA}=${folder}`);
  const moved = await until("neustart.xml in importiert/", async () => (await readdir(join(folder, "importiert"))).includes("neustart.xml"), 120_000);
  check("Datei landet in importiert/", Boolean(moved));
  check("kein zweiter Job", (await jobOf(restartSha)).length === 1);

  await sleep(12_000);
  const left = (await readdir(folder)).sort();
  check(
    "Unterordner, versteckte und temporaere Dateien unberuehrt",
    [".versteckt.pdf", "halb.tmp", "unter", "~$wort.pdf"].every((n) => left.includes(n)) &&
      (await readdir(join(folder, "unter"))).length === 1,
    left.join(","),
  );

  // ------------------------------------------------------ 7 — Mandanten, Logs
  console.log("\n=== 7 — Mandantentrennung und Logs ===");
  const jar = new Map<string, string>();
  const b = createServerClient<Database>(SUPABASE_URL, SUPABASE_KEY, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (l) => l.forEach(({ name, value }) => jar.set(name, value)) },
  });
  const { error: signInError } = await b.auth.signInWithPassword({ email: "import-b@example.test", password: PASSWORD });
  check("Anmeldung Mandant B", !signInError);
  const seenByB = (await b.from("import_jobs").select("id").eq("origin", "folder")).data ?? [];
  check("Mandant B sieht keinen Ordner-Job", seenByB.length === 0, `${seenByB.length}`);
  const { count: foreign } = await admin.from("import_jobs").select("id", { count: "exact", head: true }).eq("organization_id", orgB).eq("origin", "folder");
  check("kein Ordner-Job im Mandanten B", (foreign ?? 0) === 0);

  const log = worker.lines.join("\n");
  check("Logs ohne Dateinamen", !log.includes(secretName) && !log.includes("neustart.xml") && !log.includes("falsch.docx"));
  check("Logs ohne Pfade", !log.includes(root) && !log.includes(folder));

  await stopWorker(worker);
  await rm(root, { recursive: true, force: true });

  console.log(failures === 0 ? "\nSpec 25 E2E: alle Pruefungen bestanden" : `\nSpec 25 E2E: ${failures} Pruefung(en) fehlgeschlagen`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(`E2E abgebrochen: ${(error as Error).message}`);
  process.exit(1);
});
