/**
 * End-to-end-Verifikation der Finalisierung (Spec 07) gegen die LAUFENDE App.
 *
 *   npx tsx scripts/e2e-finalisierung.ts
 *
 * Kein Unit-Test: Es laufen die echten Route Handler, der echte Preflight mit
 * KoSIT und veraPDF, die echte Nummernvergabe und die echte Archivierung im
 * Storage — mit der Session eines echten Nutzers, also unter scharfer RLS.
 *
 * Der Lauf deckt genau das ab, was am 04.08.2026 offen geblieben ist: Bis
 * dahin fehlte `FINALIZE_GATE_SECRET` in `.env`, und ohne das Geheimnis laesst
 * sich weder festschreiben noch stornieren (fail closed, Befund S1).
 *
 * Voraussetzung:
 *  - `npm run dev` laeuft auf Port 3000,
 *  - die Testnutzer `import-a@example.test` / `import-b@example.test`
 *    existieren (Passwort in `E2E_PASSWORD`, Profile rechnungsbereit),
 *  - zwei Entwuerfe im Mandanten A liegen bereit: ein gueltiger und einer ohne
 *    Kaeufer-E-Mail (BT-49). Ihre ids kommen ueber E2E_OK_ID / E2E_BROKEN_ID.
 *
 * Das Skript legt weder Nutzer noch Entwuerfe an und raeumt nichts auf — die
 * Testdaten gehoeren dem Verifikationslauf, nicht dem Skript.
 *
 * **Reihenfolge ist Teil der Aussage:** Der kaputte Entwurf laeuft zuerst.
 * Bekommt der gueltige danach `-0001`, ist bewiesen, dass der gescheiterte
 * Preflight keine Nummer verbrannt hat (Akzeptanzkriterium „Gap-Sicherheit").
 */

import { mkdir, writeFile } from "node:fs/promises";

import { createServerClient } from "@supabase/ssr";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";

loadEnv();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const PASSWORD = requireE2EPassword();
const REPORT_DIR = process.env.E2E_REPORT_DIR ?? "out/spec07";

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "OK  " : "ROT "} ${label}${detail ? `  — ${detail}` : ""}`);
}

type Session = {
  cookie: string;
  supabase: ReturnType<typeof createServerClient>;
};

/**
 * Anmelden und den Cookie-Kopf bauen, den die App erwartet.
 *
 * Bewusst ueber `createServerClient` mit eigenem Cookie-Jar statt ueber ein
 * nachgebautes Cookie-Format: So schreibt exakt dieselbe Bibliothek in
 * derselben Version die Session, die der Server spaeter liest. Derselbe Client
 * dient danach als **PostgREST-Oberflaeche des Nutzers** — der Weg, auf dem
 * die Befunde S1 und S5 gefunden wurden.
 */
async function signIn(email: string): Promise<Session> {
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

  return { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "), supabase };
}

type Json = Record<string, unknown>;

async function post(path: string, cookie: string, body?: Json) {
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
    redirect: "manual",
  });

  const text = await response.text();
  let json: Json | null = null;
  try {
    json = JSON.parse(text) as Json;
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

async function get(path: string, cookie: string, follow = false) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { cookie },
    redirect: follow ? "follow" : "manual",
  });
  const buffer = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "",
    bytes: buffer,
    body: new TextDecoder().decode(buffer),
  };
}

const isPdf = (bytes: Uint8Array) =>
  new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-";

type GateProblem = { source?: string; message?: string };
type ValidationSummary = { label?: string; valid?: boolean; engine?: string; report?: string };

type FinalizeResponse = {
  status?: string;
  number?: string;
  pdfPath?: string;
  xmlPath?: string;
  repaired?: string[];
  problems?: GateProblem[];
  validations?: ValidationSummary[];
};

type StornoResponse = {
  status?: string;
  storno?: { id?: string; number?: string };
  problems?: GateProblem[];
  validations?: ValidationSummary[];
};

/** Rohberichte in Dateien, damit sie vollstaendig gezeigt werden koennen. */
async function dumpReports(prefix: string, validations: ValidationSummary[]): Promise<void> {
  await mkdir(REPORT_DIR, { recursive: true });
  for (const [index, validation] of validations.entries()) {
    await writeFile(
      `${REPORT_DIR}/${prefix}-${index}-${validation.engine}.txt`,
      validation.report ?? "",
      "utf8",
    );
  }
}

async function main(): Promise<void> {
  const okId = process.env.E2E_OK_ID;
  const brokenId = process.env.E2E_BROKEN_ID;
  if (!okId || !brokenId) throw new Error("E2E_OK_ID und E2E_BROKEN_ID muessen gesetzt sein.");

  const emailA = process.env.E2E_EMAIL_A ?? "import-a@example.test";
  const emailB = process.env.E2E_EMAIL_B ?? "import-b@example.test";

  const a = await signIn(emailA);
  const b = await signIn(emailB);
  console.log(`Angemeldet: ${emailA} / ${emailB}\n`);

  // ==========================================================================
  // 1 — Vorschau: WYSIWYG vor dem Point of no Return
  // ==========================================================================
  console.log("1 — Vorschau und Preflight");
  const page = await get(`/rechnungen/${okId}/finalisieren`, a.cookie);
  // Der Statuscode allein taugt nicht: Die Route streamt, und Nexts eingebaute
  // 404-Seite kommt deshalb ebenfalls mit 200 an. Geprueft wird die Ueberschrift
  // der echten Seite.
  const pageOk = page.status === 200 && page.body.includes("Prüfen und finalisieren");
  check("Seite rendert", pageOk, `HTTP ${page.status}${pageOk ? "" : " — Ueberschrift fehlt"}`);
  check("Pruefstreifen gerendert", /Normative Prüfung/.test(page.body));
  check("Unveraenderbarkeit benannt", /Nummer wird erst beim Festschreiben vergeben/.test(page.body));

  const draftPdf = await get(`/api/invoices/${okId}/preview`, a.cookie);
  check(
    "Vorschau-PDF des Entwurfs",
    draftPdf.status === 200 && draftPdf.contentType.includes("pdf") && isPdf(draftPdf.bytes),
    `HTTP ${draftPdf.status} ${draftPdf.contentType} ${draftPdf.bytes.byteLength} B`,
  );

  // ==========================================================================
  // 2 — Gap-Sicherheit: der Entwurf ohne BT-49 scheitert im Preflight
  // ==========================================================================
  console.log("\n2 — Gap-Sicherheit (Entwurf ohne Kaeufer-E-Mail)");

  // `invoice_counters` ist fuer `authenticated` gesperrt (Spec 01) — der Stand
  // des Nummernkreises wird deshalb aus den vergebenen Nummern abgeleitet. Das
  // ist ohnehin die Groesse, um die es geht: Eine Luecke waere hier sichtbar.
  const { data: existing } = await a.supabase
    .from("invoices")
    .select("number")
    .not("number", "is", null);
  // Der Client hier kennt die `Database`-Typen nicht (er wird ohne Generic
  // erzeugt, wie in den anderen e2e-Skripten) — die Zeilen kommen deshalb
  // untypisiert an und werden hier auf das eine gelesene Feld festgelegt.
  const numbered = (existing ?? []) as Array<{ number: string | null }>;
  const lastCounter = numbered.reduce((max: number, row) => {
    const match = /-(\d{4})$/.exec(row.number ?? "");
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  const nextNumber = (offset: number) => String(lastCounter + offset).padStart(4, "0");
  console.log(`  (Nummernkreis steht bei ${String(lastCounter).padStart(4, "0")})`);
  const broken = await post(`/api/invoices/${brokenId}/finalize`, a.cookie);
  const brokenJson = broken.json as FinalizeResponse;
  check("HTTP 422", broken.status === 422, `HTTP ${broken.status}`);
  check("status blocked", brokenJson?.status === "blocked", String(brokenJson?.status));
  const named = brokenJson?.problems?.map((p) => p.message ?? "").join(" | ") ?? "";
  check("Regelverstoss benannt", named.length > 0, named.slice(0, 300));
  if (brokenJson?.validations?.length) await dumpReports("blocked", brokenJson.validations);

  // ==========================================================================
  // 3 — Der Point of no Return
  // ==========================================================================
  console.log("\n3 — Festschreiben");
  const finalized = await post(`/api/invoices/${okId}/finalize`, a.cookie);
  const finalizedJson = finalized.json as FinalizeResponse;
  check("HTTP 200", finalized.status === 200, `HTTP ${finalized.status}`);
  check("status finalized", finalizedJson?.status === "finalized",
    `${finalizedJson?.status} ${finalizedJson?.problems?.map((p) => p.message).join(" | ") ?? ""}`);
  // Die unmittelbar naechste Nummer ist zugleich der Beweis, dass der
  // gescheiterte Preflight aus Abschnitt 2 keine verbrannt hat.
  check(
    "Nummer ohne Luecke",
    (finalizedJson?.number ?? "").endsWith(`-${nextNumber(1)}`),
    `${finalizedJson?.number} (erwartet …-${nextNumber(1)})`,
  );
  check("Archivpfade gesetzt",
    Boolean(finalizedJson?.pdfPath && finalizedJson?.xmlPath),
    `${finalizedJson?.pdfPath} / ${finalizedJson?.xmlPath}`);

  // Ohne Festschreibung pruefen die folgenden Abschnitte etwas anderes, als ihr
  // Name sagt: Ein Entwurf laesst sich aendern und loeschen, es gibt kein
  // Archiv und keinen Storno. Sie wuerden dann rot leuchten, ohne dass an ihrer
  // Stelle etwas kaputt waere — und „Nichts zu reparieren: []" waere sogar
  // falsch gruen. Deshalb hier abbrechen statt weiterlaufen.
  if (finalizedJson?.status !== "finalized") {
    console.log(
      "\nABBRUCH: Ohne festgeschriebene Rechnung sind die Abschnitte 4, 6, 7 und 8" +
        "\nnicht aussagekraeftig. Grund oben — bei fehlendem FINALIZE_GATE_SECRET" +
        "\nist das kein Befund, sondern der beabsichtigte Fail-closed-Zustand.",
    );
    process.exit(1);
  }

  console.log("\n  Normative Pruefung des finalen Belegs:");
  for (const validation of finalizedJson?.validations ?? []) {
    console.log(
      `    ${validation.valid ? "GÜLTIG" : "FEHLER"} ${String(validation.label).padEnd(34)} ${validation.engine}`,
    );
    if (!validation.valid) failures += 1;
  }
  await dumpReports("final", finalizedJson?.validations ?? []);

  // ==========================================================================
  // 4 — Unveraenderbarkeit (ueber PostgREST, also den Weg des Nutzers)
  // ==========================================================================
  console.log("\n4 — Unveraenderbarkeit");
  // Eine **Fehlermeldung** ist hier nicht das erwartete Ergebnis — daran ist die
  // erste Fassung dieser Pruefung gescheitert. `invoice_update` und
  // `invoice_delete` tragen `USING (… status = 'draft')`: Eine festgeschriebene
  // Zeile passt auf keine der beiden Policies, PostgREST aendert also **null
  // Zeilen** und meldet nichts. Der Immutability-Trigger kommt auf diesem Weg
  // gar nicht zum Zug; er sichert die Wege ab, die RLS nicht sieht (Owner,
  // service_role), und wird dort in `supabase/tests/07-finalisierung.test.sql`
  // geprueft.
  //
  // Belegt wird deshalb die Wirkung, nicht die Fehlermeldung: keine betroffene
  // Zeile — und der Inhalt danach unveraendert.
  const before = await a.supabase
    .from("invoices")
    .select("notes, status, number")
    .eq("id", okId)
    .single();

  const { data: updated, error: updateError } = await a.supabase
    .from("invoices")
    .update({ notes: "nachtraeglich geaendert" })
    .eq("id", okId)
    .select("id");
  check(
    "UPDATE aendert keine Zeile",
    (updated ?? []).length === 0,
    updateError?.message ?? `${(updated ?? []).length} Zeile(n) betroffen`,
  );

  const { data: deleted, error: deleteError } = await a.supabase
    .from("invoices")
    .delete()
    .eq("id", okId)
    .select("id");
  check(
    "DELETE loescht keine Zeile",
    (deleted ?? []).length === 0,
    deleteError?.message ?? `${(deleted ?? []).length} Zeile(n) betroffen`,
  );

  const after = await a.supabase
    .from("invoices")
    .select("notes, status, number")
    .eq("id", okId)
    .single();
  check(
    "Zeile unveraendert",
    after.data !== null &&
      after.data.notes === before.data?.notes &&
      after.data.status === "finalized" &&
      after.data.number === finalizedJson?.number,
    `${after.data?.status} ${after.data?.number}`,
  );

  // ==========================================================================
  // 5 — Kein Weg am Gate vorbei (Befund S1 und S5)
  // ==========================================================================
  console.log("\n5 — Gate-Token und Fingerabdruck");
  const { data: secretPeek, error: secretError } = await a.supabase
    .schema("private")
    .from("gate_secrets")
    .select("secret");
  check(
    "gate_secrets fuer authenticated nicht lesbar",
    secretError !== null || (secretPeek ?? []).length === 0,
    secretError?.message ?? `${(secretPeek ?? []).length} Zeilen`,
  );

  const { error: rpcError } = await a.supabase.rpc("finalize_invoice", {
    p_invoice_id: brokenId,
    p_gate_token: "geraten",
    p_fingerprint: "egal",
  });
  check(
    "finalize_invoice ueber PostgREST abgewiesen",
    rpcError !== null,
    rpcError?.message ?? "kein Fehler — Bypass offen!",
  );

  const { error: cancelError } = await a.supabase.rpc("cancel_invoice", {
    p_invoice_id: okId,
    p_storno_invoice_id: okId,
  });
  check(
    "cancel_invoice ohne Token abgewiesen",
    cancelError !== null,
    cancelError?.message ?? "kein Fehler — Bypass offen!",
  );

  // ==========================================================================
  // 6 — Idempotenz und Reparatur
  // ==========================================================================
  console.log("\n6 — Idempotenz");
  const again = await post(`/api/invoices/${okId}/finalize`, a.cookie);
  const againJson = again.json as FinalizeResponse;
  check("HTTP 200", again.status === 200, `HTTP ${again.status}`);
  check("already_finalized", againJson?.status === "already_finalized", String(againJson?.status));
  check("Dieselbe Nummer", againJson?.number === finalizedJson?.number,
    `${againJson?.number} == ${finalizedJson?.number}`);
  check("Nichts zu reparieren", (againJson?.repaired ?? []).length === 0,
    JSON.stringify(againJson?.repaired ?? []));

  // ==========================================================================
  // 7 — Archiv und Mandantentrennung
  // ==========================================================================
  console.log("\n7 — Archiv");
  const redirectToArchive = await get(`/api/invoices/${okId}/preview`, a.cookie);
  check("Verweist auf das Archiv", redirectToArchive.status === 307, `HTTP ${redirectToArchive.status}`);

  const archived = await get(`/api/invoices/${okId}/preview`, a.cookie, true);
  check("Eigentuemer bekommt das archivierte PDF",
    archived.status === 200 && isPdf(archived.bytes),
    `HTTP ${archived.status} ${archived.bytes.byteLength} B`);

  const foreignPreview = await get(`/api/invoices/${okId}/preview`, b.cookie);
  check("Fremder Mandant bekommt es nicht", foreignPreview.status !== 200, `HTTP ${foreignPreview.status}`);

  const xml = await get(`/api/invoices/${okId}/download?format=xrechnung`, a.cookie, true);
  check("XRechnung-XML abrufbar",
    xml.status === 200 && xml.body.includes("CrossIndustryInvoice"),
    `HTTP ${xml.status} ${xml.bytes.byteLength} B`);
  check("Nummer steht im XML", xml.body.includes(finalizedJson?.number ?? "\0"),
    String(finalizedJson?.number));

  // Der zweite Mandant sieht die Objekte auch direkt im Storage nicht.
  //
  // Der Praefix muss der **fremde** Mandantenordner sein. Mit leerem Praefix
  // listet die Abfrage die Wurzel, und dort sieht B die eigenen Ordner — der
  // Pruefpunkt waere rot, ohne dass etwas ausgetreten ist.
  const ownerFolder = finalizedJson?.pdfPath?.split("/")[0] ?? "";
  check("Mandantenordner bekannt", ownerFolder.length > 0, ownerFolder);
  const { data: foreignObjects, error: foreignError } = await b.supabase.storage
    .from(ARTIFACT_BUCKET)
    .list(ownerFolder);
  check(
    "Fremder Mandant listet 0 Artefakte",
    ownerFolder.length > 0 && (foreignObjects ?? []).length === 0,
    foreignError?.message ?? `${(foreignObjects ?? []).length} Objekte`,
  );

  // ==========================================================================
  // 8 — Storno (Spec 08 auf der Spec-07-Maschinerie, braucht dasselbe Gate)
  // ==========================================================================
  console.log("\n8 — Storno");
  const storno = await post(`/api/invoices/${okId}/storno`, a.cookie, {
    reason: "Verifikationslauf Spec 07 — Leistung nicht erbracht.",
  });
  const stornoJson = storno.json as StornoResponse;
  check("HTTP 200", storno.status === 200, `HTTP ${storno.status}`);
  check("status cancelled", stornoJson?.status === "cancelled",
    `${stornoJson?.status} ${stornoJson?.problems?.map((p) => p.message).join(" | ") ?? ""}`);
  check(
    "Storno-Nummer folgt luckenlos",
    (stornoJson?.storno?.number ?? "").endsWith(`-${nextNumber(2)}`),
    `${stornoJson?.storno?.number} (erwartet …-${nextNumber(2)})`,
  );

  console.log("\n  Normative Pruefung des Gegenbelegs:");
  for (const validation of stornoJson?.validations ?? []) {
    console.log(
      `    ${validation.valid ? "GÜLTIG" : "FEHLER"} ${String(validation.label).padEnd(34)} ${validation.engine}`,
    );
    if (!validation.valid) failures += 1;
  }
  await dumpReports("storno", stornoJson?.validations ?? []);

  console.log(
    `\nSPEC-07-E2E ${failures === 0 ? "GRÜN" : `ROT: ${failures} Abweichung(en)`}` +
      `\nRechnung: ${finalizedJson?.number} (${okId})` +
      `\nStorno:   ${stornoJson?.storno?.number} (${stornoJson?.storno?.id})` +
      `\nBerichte: ${REPORT_DIR}`,
  );
  if (failures > 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
