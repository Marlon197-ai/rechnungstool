/**
 * Runbook-Werkzeug: die vorgemerkten Storage-Objekte physisch entfernen
 * (Spec 14, guidelines 020).
 *
 *   npx tsx tools/purge-storage.ts --actor "Vorname Nachname" --purpose "DSGVO-Loeschung <org>" [--apply]
 *
 * **Kein App-Code.** Dieses Werkzeug liegt in `tools/` und nicht in `src/`,
 * weil es den Service-Role-Key braucht: Der Bucket kennt seit Spec 07 bewusst
 * kein `delete` fuer Nutzersessions, und ein `delete` auf `storage.objects`
 * wuerde nur die Zeile entfernen — die Datei bliebe im Objektspeicher liegen.
 * Der Key darf nach `rules/security.md` nie im Anwendungspfad stehen; hier
 * laeuft er in einem Prozess, den ein Mensch bewusst startet.
 *
 * Ohne `--apply` laeuft alles bis zur Loeschung und meldet, was passieren
 * wuerde. Das ist der Default: Ein Werkzeug, das beim Vertippen loescht, ist
 * das falsche Werkzeug fuer diesen Schritt.
 */

import { createClient } from "@supabase/supabase-js";

import { loadEnv } from "../scripts/load-env";
import type { Database } from "@/lib/supabase/types";

loadEnv();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY;

function arg(name: string): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? null : (process.argv[index + 1] ?? null);
}

const APPLY = process.argv.includes("--apply");
const ACTOR = arg("actor");
const PURPOSE = arg("purpose");

function abbruch(grund: string): never {
  console.error(`ABBRUCH: ${grund}`);
  process.exit(1);
}

async function main(): Promise<void> {
  if (!SUPABASE_URL) abbruch("NEXT_PUBLIC_SUPABASE_URL fehlt.");
  if (!SERVICE_KEY) abbruch("SUPABASE_SERVICE_ROLE_KEY fehlt (nur in der Betriebsumgebung).");
  if (!ACTOR) abbruch('--actor fehlt. Wer den Schritt ausfuehrt, gehoert ins Protokoll.');
  if (!PURPOSE) abbruch("--purpose fehlt. Ohne Anlass kein Zugriff.");

  const supabase = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // ------------------------------------------------------------------------
  // 1 — Protokoll ZUERST
  // ------------------------------------------------------------------------
  // Nicht am Ende: Ein Protokoll, das erst nach getaner Arbeit geschrieben
  // wird, fehlt genau dann, wenn etwas schiefging — also im einzigen Fall, in
  // dem es gebraucht wird.
  const { error: logError } = await supabase.from("admin_access_log").insert({
    actor: ACTOR,
    purpose: PURPOSE,
    script: `tools/purge-storage.ts${APPLY ? " --apply" : " (Probelauf)"}`,
  });

  if (logError) abbruch(`Protokollzeile konnte nicht geschrieben werden: ${logError.message}`);
  console.log("1 — Protokollzeile geschrieben.");

  // ------------------------------------------------------------------------
  // 2 — Arbeitsliste lesen
  // ------------------------------------------------------------------------
  const { data: offen, error: listError } = await supabase
    .from("pending_storage_deletions")
    .select("id, organization_id, bucket_id, object_path, reason")
    .is("deleted_at", null)
    .order("queued_at", { ascending: true });

  if (listError) abbruch(`Arbeitsliste nicht lesbar: ${listError.message}`);
  if (!offen || offen.length === 0) {
    console.log("2 — Nichts offen. Fertig.");
    return;
  }

  console.log(`2 — ${offen.length} offene(r) Pfad(e).`);

  // ------------------------------------------------------------------------
  // 3 — Abbruchbedingung: kein Pfad einer aufbewahrten Rechnung
  // ------------------------------------------------------------------------
  // Der Loeschlauf merkt solche Pfade nicht vor. Diese Pruefung misst das
  // nach, statt es zu glauben — sie ist die letzte Stelle vor einer
  // unumkehrbaren Loeschung, und ein GoBD-Verstoss laesst sich nicht
  // zurueckrollen.
  // Die Gegenprobe vergleicht Mengen im Code, statt einen Filter zu bauen
  // (Review 05.09.2026, S7).
  //
  // Vorher standen die Objektpfade ungequotet in einem
  // `or(...in.(...))`-Filter. Ein *Fehler* darin haette abgebrochen — aber
  // eine Filterform, die still nicht greift, haette die Gegenprobe "bestehen"
  // lassen, und das an der letzten Stelle vor einer unumkehrbaren Loeschung.
  // Deshalb wird jetzt geholt, was aufbewahrt wird, und hier verglichen: Die
  // Pruefung haengt an keiner Filter-Syntax mehr.
  const pfade = new Set(offen.map((row) => row.object_path));
  const orgs = [...new Set(offen.map((row) => row.organization_id))];

  const AUFBEWAHRT_MAX = 10_000;

  const { data: aufbewahrt, error: belegError } = await supabase
    .from("invoices")
    .select("id, artifact_pdf_path, artifact_xml_path")
    .in("organization_id", orgs)
    .neq("status", "draft")
    .limit(AUFBEWAHRT_MAX + 1);

  if (belegError) abbruch(`Gegenprobe fehlgeschlagen: ${belegError.message}`);

  // Eine abgeschnittene Liste waere eine unvollstaendige Gegenprobe — und die
  // ist hier schlimmer als gar keine, weil sie beruhigt.
  if (aufbewahrt && aufbewahrt.length > AUFBEWAHRT_MAX) {
    abbruch(
      `Mehr als ${AUFBEWAHRT_MAX} aufbewahrte Belege in den betroffenen Mandanten — ` +
        `die Gegenprobe waere unvollstaendig. Nichts geloescht.`,
    );
  }

  const betroffen = (aufbewahrt ?? []).filter(
    (i) =>
      (i.artifact_pdf_path && pfade.has(i.artifact_pdf_path)) ||
      (i.artifact_xml_path && pfade.has(i.artifact_xml_path)),
  );

  if (betroffen.length > 0) {
    abbruch(
      `${betroffen.length} vorgemerkte(r) Pfad(e) gehoeren zu einer aufbewahrungspflichtigen Rechnung. ` +
        `Nichts geloescht. Betroffen: ${betroffen.map((i) => i.id).join(", ")}`,
    );
  }

  // Die Quelldateien aufbewahrter Belege — der Ausgangsrechnung, aus der ein
  // Import wurde, und jedes Eingangsbelegs. Beim Eingangsbeleg ist die Datei
  // das Original (§ 147 Abs. 1 Nr. 4 AO). Bis zum 29.10.2026 fehlte diese
  // Haelfte: Der Loeschlauf merkte genau diese Originale vor, und die
  // Gegenprobe sah nur die Artefakte der Ausgangsrechnungen.
  const { data: jobs, error: jobError } = await supabase
    .from("import_jobs")
    .select("id, source_path, invoice_id, incoming_invoice_id")
    .in("organization_id", orgs)
    .not("source_path", "is", null)
    .limit(AUFBEWAHRT_MAX + 1);

  if (jobError) abbruch(`Gegenprobe (Quelldateien) fehlgeschlagen: ${jobError.message}`);
  if (jobs && jobs.length > AUFBEWAHRT_MAX) {
    abbruch(
      `Mehr als ${AUFBEWAHRT_MAX} Import-Jobs in den betroffenen Mandanten — ` +
        `die Gegenprobe waere unvollstaendig. Nichts geloescht.`,
    );
  }

  const aufbewahrteIds = new Set((aufbewahrt ?? []).map((i) => i.id));
  const quellen = (jobs ?? []).filter(
    (j) => j.incoming_invoice_id !== null || (j.invoice_id !== null && aufbewahrteIds.has(j.invoice_id)),
  );
  const betroffeneQuellen = quellen.filter((j) => j.source_path && pfade.has(j.source_path));

  if (betroffeneQuellen.length > 0) {
    abbruch(
      `${betroffeneQuellen.length} vorgemerkte(r) Pfad(e) sind Quelldateien aufbewahrungspflichtiger Belege. ` +
        `Nichts geloescht. Betroffene Import-Jobs: ${betroffeneQuellen.map((j) => j.id).join(", ")}`,
    );
  }

  // Altlast der Fassung vor dem 29.10.2026: Sie loeschte den Job eines
  // Eingangsbelegs und merkte sein Original vor. Ein solcher Pfad ist ueber
  // `import_jobs` nicht mehr zuzuordnen — erkennbar ist er nur daran, dass
  // ein Eingangsbeleg ohne Job dasteht. Dann entscheidet ein Mensch.
  const { data: eingang, error: eingangError } = await supabase
    .from("incoming_invoices")
    .select("id")
    .in("organization_id", orgs)
    .limit(AUFBEWAHRT_MAX + 1);

  if (eingangError) abbruch(`Gegenprobe (Eingangsbelege) fehlgeschlagen: ${eingangError.message}`);
  if (eingang && eingang.length > AUFBEWAHRT_MAX) {
    abbruch(`Mehr als ${AUFBEWAHRT_MAX} Eingangsbelege — die Gegenprobe waere unvollstaendig. Nichts geloescht.`);
  }

  const mitJob = new Set(quellen.map((j) => j.incoming_invoice_id));
  const ohneJob = (eingang ?? []).filter((e) => !mitJob.has(e.id));
  if (ohneJob.length > 0) {
    abbruch(
      `${ohneJob.length} Eingangsbeleg(e) ohne Import-Job — ihr Original koennte in der Arbeitsliste stehen. ` +
        `Nichts geloescht. Betroffen: ${ohneJob.map((e) => e.id).join(", ")}`,
    );
  }

  console.log(
    `3 — Gegenprobe bestanden: ${pfade.size} Pfad(e) gegen ${(aufbewahrt ?? []).length} ` +
      `aufbewahrte(n) Beleg(e) und ${quellen.length} aufbewahrte Quelldatei(en) in ` +
      `${orgs.length} Mandant(en) geprueft, keine Ueberschneidung.`,
  );

  if (!APPLY) {
    console.log("\nProbelauf — es wurde nichts geloescht. Zum Ausfuehren --apply anhaengen:");
    for (const row of offen) console.log(`  ${row.bucket_id}/${row.object_path}  (${row.reason})`);
    return;
  }

  // ------------------------------------------------------------------------
  // 4 — Loeschen, je Bucket
  // ------------------------------------------------------------------------
  const buckets = [...new Set(offen.map((row) => row.bucket_id))];

  for (const bucket of buckets) {
    const rows = offen.filter((row) => row.bucket_id === bucket);
    const { error } = await supabase.storage.from(bucket).remove(rows.map((r) => r.object_path));

    if (error) abbruch(`Loeschen im Bucket ${bucket} fehlgeschlagen: ${error.message}`);

    const { error: markError } = await supabase
      .from("pending_storage_deletions")
      .update({ deleted_at: new Date().toISOString(), deleted_by: ACTOR })
      .in(
        "id",
        rows.map((r) => r.id),
      );

    if (markError) {
      abbruch(
        `Objekte im Bucket ${bucket} sind geloescht, die Arbeitsliste liess sich aber nicht ` +
          `nachfuehren: ${markError.message}. Vor einem erneuten Lauf pruefen.`,
      );
    }

    console.log(`4 — ${rows.length} Objekt(e) aus ${bucket} entfernt und abgehakt.`);
  }

  // ------------------------------------------------------------------------
  // 5 — Nachweis: die Objekte sind wirklich weg
  // ------------------------------------------------------------------------
  let uebrig = 0;

  for (const row of offen) {
    const trennung = row.object_path.lastIndexOf("/");
    const ordner = row.object_path.slice(0, trennung);
    const datei = row.object_path.slice(trennung + 1);

    const { data } = await supabase.storage.from(row.bucket_id).list(ordner, { search: datei });
    if (data?.some((eintrag) => eintrag.name === datei)) {
      uebrig += 1;
      console.error(`  NOCH DA: ${row.bucket_id}/${row.object_path}`);
    }
  }

  if (uebrig > 0) abbruch(`${uebrig} Objekt(e) liegen weiterhin im Speicher.`);
  console.log("5 — Nachweis: kein vorgemerktes Objekt ist mehr auffindbar.");
}

main().catch((error: unknown) => {
  abbruch(error instanceof Error ? error.message : String(error));
});
