/**
 * Runbook-Werkzeug: ein DATEV-Paket fuer die Import-Probe erzeugen
 * (Spec 22, guidelines 030).
 *
 *   npx tsx tools/datev-probepaket.ts --org <uuid> --actor "Vorname Nachname" \
 *     --purpose "DATEV-Importprobe" [--berater <nr> --mandant <nr>] [--out <datei.zip>]
 *
 * **Warum es das gibt:** Der Export bleibt gesperrt, bis eine Import-Probe in
 * DATEV ohne Nacharbeit durchgelaufen ist (`importVerified`) und die
 * Steuerschluessel mit dem Steuerberater abgestimmt sind (`reconciled`). Fuer
 * die Probe braucht es aber eine Datei — und die soll **genau** die sein, die
 * der Export schreiben wuerde. Deshalb baut dieses Werkzeug das Paket ueber
 * `assembleDatevPackage`, dieselbe Funktion wie `runDatevExport`.
 *
 * **Was es nicht tut:** keinen Lauf anlegen, keinen Beleg auf `exported`
 * setzen, nichts im Storage ablegen, nichts freigeben. Es liest und schreibt
 * das ZIP auf die lokale Platte. Einzige Schreibung in der Datenbank ist die
 * Protokollzeile.
 *
 * **Kein App-Code:** Es liest Belege eines Mandanten mit dem Service-Role-Key,
 * ohne Nutzersitzung — derselbe Grund wie bei `tools/purge-storage.ts`. Ein
 * Mensch startet es bewusst, mit Name und Anlass.
 *
 * `--berater`/`--mandant` ueberschreiben die Nummern aus den Einstellungen,
 * damit die Probe in einen **Test-Mandanten** der Kanzlei geht. Eine Probe in
 * den echten Mandanten wuerde dort echte Buchungen anlegen.
 */

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { createClient } from "@supabase/supabase-js";

import { loadEnv } from "../scripts/load-env";
import { EXTF_WRITER } from "@/lib/incoming/datev/extf";
import { previewExport } from "@/lib/incoming/datev/preview";
import { getDatevSettings, loadExportCandidates, MAX_EXPORT_INVOICES } from "@/lib/incoming/datev/queries";
import { assembleDatevPackage } from "@/lib/incoming/datev/run";
import { TAX_KEY_TABLE } from "@/lib/incoming/datev/tax-keys";
import { datevSettingsSchema } from "@/lib/incoming/datev/types";
import type { Database } from "@/lib/supabase/types";

loadEnv();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function arg(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? null : (process.argv[index + 1] ?? null);
}

function abbruch(grund: string): never {
  console.error(`ABBRUCH: ${grund}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const org = arg("org");
  const actor = arg("actor");
  const purpose = arg("purpose");
  const berater = arg("berater");
  const mandant = arg("mandant");

  if (!SUPABASE_URL) abbruch("NEXT_PUBLIC_SUPABASE_URL fehlt.");
  if (!SERVICE_KEY) abbruch("SUPABASE_SERVICE_ROLE_KEY fehlt (nur in der Betriebsumgebung).");
  if (!org || !UUID.test(org)) abbruch("--org <uuid> fehlt oder ist keine UUID.");
  if (!actor) abbruch("--actor fehlt. Wer den Schritt ausfuehrt, gehoert ins Protokoll.");
  if (!purpose) abbruch("--purpose fehlt. Ohne Anlass kein Zugriff.");
  if ((berater === null) !== (mandant === null)) {
    abbruch("--berater und --mandant nur zusammen angeben — eine halbe Umleitung trifft den falschen Mandanten.");
  }

  const out = arg("out") ?? `out/datev-probe/probe-${org}-${new Date().toISOString().replace(/[:.]/g, "-")}.zip`;
  // Eine vorhandene Probe wird nicht ueberschrieben: Sie koennte die Datei
  // sein, die gerade bei der Kanzlei liegt.
  if (existsSync(out)) abbruch(`${out} gibt es schon. Bitte einen anderen --out-Pfad waehlen.`);

  const supabase = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // Die Abfragen sind fuer den Server-Client typisiert; der Service-Client hat
  // dieselbe Datenbank-Signatur, nur eine andere Herkunft.
  const client = supabase as unknown as Parameters<typeof loadExportCandidates>[0];

  // 1 — Protokoll ZUERST (wie purge-storage.ts).
  const { error: logError } = await supabase.from("admin_access_log").insert({
    actor,
    organization_id: org,
    purpose,
    script: "tools/datev-probepaket.ts",
  });
  if (logError) abbruch(`Protokollzeile konnte nicht geschrieben werden: ${logError.message}`);
  console.log("1 — Protokollzeile geschrieben.");

  // 2 — Einstellungen, ggf. auf einen Test-Mandanten umgeleitet.
  const stored = await getDatevSettings(client, org);
  if (!stored) abbruch("Fuer diesen Mandanten sind keine DATEV-Einstellungen hinterlegt.");
  const parsed = datevSettingsSchema.safeParse({
    ...stored,
    ...(berater !== null ? { consultantNumber: berater, clientNumber: mandant } : {}),
  });
  if (!parsed.success) abbruch(`Einstellungen ungueltig: ${parsed.error.issues[0]?.message}`);
  const settings = parsed.data;
  console.log(
    `2 — Einstellungen: Berater ${settings.consultantNumber}, Mandant ${settings.clientNumber}, ` +
      `${settings.chartOfAccounts}${berater !== null ? " (umgeleitet per --berater/--mandant)" : " (aus den Einstellungen)"}.`,
  );

  // 3 — Auswahl: alles, was die Vorschau heute exportieren wuerde.
  const candidates = await loadExportCandidates(client, org);
  if (!candidates) abbruch("Die freigegebenen Belege liessen sich nicht laden.");
  const preview = previewExport(
    candidates.map((c) => c.input),
    { chart: settings.chartOfAccounts, taxKeys: TAX_KEY_TABLE },
  );
  const ids = preview.exportable.slice(0, MAX_EXPORT_INVOICES).map((e) => e.input.invoiceId);

  const gruende = new Map<string, number>();
  for (const e of preview.excluded) gruende.set(e.reason, (gruende.get(e.reason) ?? 0) + 1);
  console.log(
    `3 — ${candidates.length} freigegebene(r) Beleg(e): ${ids.length} kommen in die Probe` +
      (gruende.size > 0 ? `, ausgeschlossen: ${[...gruende].map(([g, n]) => `${g} ${n}`).join(", ")}` : "") +
      ".",
  );
  if (ids.length === 0) abbruch("Kein exportierbarer Beleg — fuer eine Probe braucht es mindestens einen.");

  // 4 — Das Paket, mit demselben Code wie der Export.
  const assembled = await assembleDatevPackage(client, org, ids, settings, {
    writer: EXTF_WRITER,
    taxKeys: TAX_KEY_TABLE,
    createdAt: new Date().toISOString(),
  });
  if (!assembled.ok) {
    const codes = (assembled.excluded ?? []).map((e) => e.reason).join(", ");
    abbruch(`${assembled.code}: ${assembled.error}${codes ? ` (${codes})` : ""}`);
  }

  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, assembled.pkg.bytes, { flag: "wx" });

  console.log(
    `4 — Paket geschrieben: ${out}\n` +
      `    ${assembled.pkg.fileCount} Datei(en), ${assembled.preview.exportable.length} Beleg(e), SHA-256 ${assembled.pkg.sha256}\n` +
      `    Format ${EXTF_WRITER.formatVersion}, Steuerschluessel ${TAX_KEY_TABLE.version}` +
      ` (abgestimmt: ${TAX_KEY_TABLE.reconciled ? "ja" : "nein"}, Import-Probe bestanden: ${EXTF_WRITER.importVerified ? "ja" : "nein"})\n\n` +
      "Nur in einen TEST-Mandanten einspielen. Im Datenbestand hat sich nichts geaendert: kein Lauf, kein Beleg exportiert.",
  );
}

main().catch((error: unknown) => {
  abbruch(error instanceof Error ? error.message : String(error));
});
