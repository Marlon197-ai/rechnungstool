/**
 * Live-Probe zu Befund A-M1 (Folgepruefung Artefakte, 22.11.2026) gegen die
 * LAUFENDE App und einen LOKALEN Supabase-Stack (Testkopie).
 *
 *   node run-rt.mjs npx.cmd tsx scripts/e2e-artefakte-a-m1.ts
 *
 * Erwartet als Prozessvariablen: NEXT_PUBLIC_SUPABASE_URL (nur 127.0.0.1/
 * localhost), NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_ROLE_KEY,
 * FINALIZE_GATE_SECRET (dasselbe wie die App), E2E_DB_CONTAINER (Docker-Name
 * der Datenbank), optional E2E_BASE_URL.
 *
 * Das Skript legt zwei frische Konten mit Zufallspasswort an (je Lauf neue
 * Adressen) und braucht deshalb kein E2E_PASSWORD. Es ist wiederholbar: Jeder
 * Lauf erzeugt eigene Rechnungen.
 *
 * Nachgestellt wird der Angriff aus dem Bericht (Probe P2): Ein Mitglied legt
 * im Reservierungsfenster mit dem **eigenen JWT** eine gefaelschte
 * `zugferd.pdf` ab. Die Ausgangslage „Server-Upload gescheitert" bzw.
 * „Altbestand vor der Pruefsummen-Bestaetigung" wird mit Superuser-Rechten
 * in der Testdatenbank hergestellt — nie gegen eine echte Instanz.
 *
 *   1  Festschreiben bestaetigt beide Artefakte (Pruefsumme = Archiv)
 *   2  Faelschung im Fenster: ZIP ueberspringt sie, der Download repariert,
 *      liefert die echten Bytes, markiert die Faelschung in der Quarantaene
 *   3  Nach der Bestaetigung: weder loeschen noch markieren
 *   4  Fremder Mandant: nichts
 *   5  Altbestand mit Abweichung: gesperrt (Download, Vorschau, Mail, ZIP),
 *      das Objekt bleibt liegen
 *   6  Altbestand byte-gleich: wird nachtraeglich bestaetigt und ausgeliefert
 */

import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import JSZip from "jszip";

import { loadEnv } from "./load-env";

loadEnv();

import { formToDraft, type FormInvoiceInput } from "@/lib/invoice/adapters/form";
import { invoiceDraftSchema } from "@/lib/invoice/draft/schema";
import { invoiceRow, itemRows } from "@/lib/invoice/rows";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import type { Database, Tables } from "@/lib/supabase/types";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3007";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
const GATE = process.env.FINALIZE_GATE_SECRET?.trim() ?? "";
const CONTAINER = process.env.E2E_DB_CONTAINER?.trim() ?? "";
const BUCKET = "invoices";

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "OK  " : "FEHL"} ${label}${detail ? `  — ${detail}` : ""}`);
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const short = (hash: string | null | undefined) => (hash ? hash.slice(0, 12) : String(hash));

function assertLocal(): void {
  const host = new URL(SUPABASE_URL).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(`Abbruch: ${host} ist kein lokaler Stack. Diese Probe veraendert Daten mit Superuser-Rechten.`);
  }
  for (const [name, value] of [
    ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", SUPABASE_KEY],
    ["SUPABASE_SERVICE_ROLE_KEY", SERVICE_ROLE_KEY],
    ["FINALIZE_GATE_SECRET", GATE],
    ["E2E_DB_CONTAINER", CONTAINER],
  ] as const) {
    if (!value) throw new Error(`${name} fehlt (als Prozessvariable setzen).`);
  }
}

/** SQL als Superuser in der Testdatenbank; Trigger aus (Ausgangslage herstellen). */
function sql(statement: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", CONTAINER, "psql", "-U", "supabase_admin", "-d", "postgres", "-tA", "-q", "-v", "ON_ERROR_STOP=1"],
    { input: `set session_replication_role = replica;\n${statement}`, encoding: "utf8" },
  ).trim();
}

type Session = { cookie: string; supabase: SupabaseClient<Database>; userId: string; orgId: string };

async function account(admin: SupabaseClient<Database>, label: string): Promise<Session> {
  const email = `a-m1-${label}-${Date.now()}@example.test`;
  const password = randomBytes(18).toString("base64url");

  const { data: created, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !created.user) throw new Error(`Konto ${label}: ${error?.message}`);

  const { data: membership } = await admin
    .from("memberships")
    .select("organization_id")
    .eq("user_id", created.user.id)
    .single();
  if (!membership) throw new Error(`Konto ${label}: kein Mandant`);

  const { error: profileError } = await admin
    .from("profiles")
    .update({
      legal_name: `Probe ${label.toUpperCase()} GmbH`,
      address_line1: "Musterstrasse 1",
      postal_code: "10115",
      city: "Berlin",
      country_code: "DE",
      vat_id: label === "a" ? "DE123456789" : "DE987654321",
      seller_contact_name: "Erika Muster",
      seller_contact_email: `kontakt-${label}@example.test`,
      seller_contact_phone: "+49 30 000000",
    })
    .eq("organization_id", membership.organization_id);
  if (profileError) throw new Error(`Konto ${label}: Profil: ${profileError.message}`);

  const jar = new Map<string, string>();
  const supabase = createServerClient<Database>(SUPABASE_URL, SUPABASE_KEY, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => jar.set(name, value)),
    },
  });
  const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
  if (signInError) throw new Error(`Anmeldung ${label}: ${signInError.message}`);

  return {
    cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    supabase,
    userId: created.user.id,
    orgId: membership.organization_id,
  };
}

/** Entwurf wie `createDraft` (Server Action), mit der Sitzung des Mitglieds. */
async function draft(session: Session, label: string): Promise<string> {
  const { data: profile } = await session.supabase
    .from("profiles")
    .select("*")
    .eq("organization_id", session.orgId)
    .single();
  const input: FormInvoiceInput = {
    issueDate: "2026-11-20",
    serviceDate: "2026-11-19",
    buyerReference: `A-M1-${label}`,
    notes: "",
    buyerName: "Kunde Beispiel AG",
    buyerAddressLine1: "Kundenweg 5",
    buyerAddressLine2: "",
    buyerPostalCode: "20095",
    buyerCity: "Hamburg",
    buyerCountryCode: "DE",
    buyerVatId: "DE111111111",
    buyerEmail: "einkauf@kunde.example.test",
    lines: [{ description: `Beratung ${label}`, quantity: "2", unitPrice: "150,00", taxRate: "19", unitCode: "HUR" }],
    outputMode: "erechnung",
  };
  const parsed = invoiceDraftSchema.parse(formToDraft(input, profile as Tables<"profiles">));
  const totals = calculateTotals(parsed);

  const { data: invoice, error } = await session.supabase
    .from("invoices")
    .insert({ organization_id: session.orgId, status: "draft", ...invoiceRow(parsed, totals) })
    .select("id")
    .single();
  if (error || !invoice) throw new Error(`Entwurf ${label}: ${error?.message}`);

  const { error: itemsError } = await session.supabase.rpc("replace_invoice_items", {
    p_invoice_id: invoice.id,
    p_items: itemRows(invoice.id, parsed, totals),
  });
  if (itemsError) throw new Error(`Positionen ${label}: ${itemsError.message}`);
  return invoice.id;
}

async function http(path: string, cookie: string, init: RequestInit = {}) {
  const response = await fetch(`${BASE}${path}`, { ...init, headers: { cookie, ...init.headers }, redirect: "manual" });
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, bytes, text: new TextDecoder().decode(bytes) };
}

async function finalize(session: Session, id: string): Promise<{ pdfPath: string; xmlPath: string }> {
  const result = await http(`/api/invoices/${id}/finalize`, session.cookie, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  const json = JSON.parse(result.text) as { status?: string; pdfPath?: string; xmlPath?: string; problems?: Array<{ message?: string }> };
  if (result.status !== 200 || json.status !== "finalized" || !json.pdfPath || !json.xmlPath) {
    throw new Error(
      `Festschreiben ${id}: HTTP ${result.status} ${json.status} ${json.problems?.map((p) => p.message).join(" | ") ?? ""}`,
    );
  }
  return { pdfPath: json.pdfPath, xmlPath: json.xmlPath };
}

async function stored(admin: SupabaseClient<Database>, path: string): Promise<string | null> {
  const { data } = await admin.storage.from(BUCKET).download(path);
  return data ? sha(new Uint8Array(await data.arrayBuffer())) : null;
}

function confirmedHash(invoiceId: string, kind: "zugferd_pdf" | "xrechnung_xml"): string {
  return sql(
    `select sha256 from public.invoice_artifact_confirmations where invoice_id = '${invoiceId}' and kind = '${kind}';`,
  );
}

async function download(session: Session, id: string) {
  const result = await http(`/api/invoices/${id}/download?format=zugferd`, session.cookie);
  const location = result.headers.get("location");
  if (!location || result.status < 300 || result.status >= 400) return { status: result.status, hash: null, text: result.text };
  const file = await fetch(location);
  return { status: result.status, hash: sha(new Uint8Array(await file.arrayBuffer())), text: "" };
}

async function zip(session: Session, ids: string[]) {
  const result = await http(`/api/invoices/export`, session.cookie, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  if (result.status !== 200) return { status: result.status, skipped: null, files: [] as Array<{ name: string; hash: string }> };
  const archive = await JSZip.loadAsync(result.bytes);
  const files = await Promise.all(
    Object.values(archive.files).map(async (entry) => ({ name: entry.name, hash: sha(await entry.async("uint8array")) })),
  );
  return { status: result.status, skipped: result.headers.get("x-export-skipped"), files };
}

async function main(): Promise<void> {
  assertLocal();
  const admin = createClient<Database>(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const a = await account(admin, "a");
  const b = await account(admin, "b");
  console.log(`Konten angelegt (Mandant A ${a.orgId.slice(0, 8)}, Mandant B ${b.orgId.slice(0, 8)})\n`);

  const forged = new TextEncoder().encode("%PDF-1.7\n% Gefaelscht: IBAN DE00 0000 0000 0000 0000 00\n%%EOF\n");
  const forgedHash = sha(forged);

  // ==========================================================================
  console.log("1 — Festschreiben bestaetigt die Artefakte");
  const x = await draft(a, "X");
  const xPaths = await finalize(a, x);
  const xPdf = await stored(admin, xPaths.pdfPath);
  const xXml = await stored(admin, xPaths.xmlPath);
  check("PDF bestaetigt = Archiv", !!xPdf && confirmedHash(x, "zugferd_pdf") === xPdf, short(xPdf));
  check("XML bestaetigt = Archiv", !!xXml && confirmedHash(x, "xrechnung_xml") === xXml, short(xXml));

  // ==========================================================================
  console.log("\n2 — Faelschung im Reservierungsfenster (Probe P2)");
  // Ausgangslage: Der Server-Upload des PDFs ist gescheitert — keine
  // Bestaetigung, kein Objekt, die Reservierung des Servers besteht.
  sql(`delete from public.invoice_artifact_confirmations where invoice_id = '${x}' and kind = 'zugferd_pdf';`);
  await admin.storage.from(BUCKET).remove([xPaths.pdfPath]);

  // Das Mitglied reserviert (wie der Server, mit dessen Pruefsumme) und legt
  // mit dem EIGENEN JWT eine eigene Datei ab.
  const { error: reserveError } = await a.supabase.rpc("reserve_invoice_artifact_upload", {
    p_invoice_id: x,
    p_kind: "zugferd_pdf",
    p_sha256: xPdf!,
    p_gate_token: GATE,
  });
  const { error: forgeError } = await a.supabase.storage
    .from(BUCKET)
    .upload(xPaths.pdfPath, forged, { contentType: "application/pdf", upsert: false });
  check(
    "Faelschung liegt im Archiv (Fenster existiert weiterhin)",
    !reserveError && !forgeError && (await stored(admin, xPaths.pdfPath)) === forgedHash,
    reserveError?.message ?? forgeError?.message ?? "",
  );

  const zipBefore = await zip(a, [x]);
  check(
    "ZIP: Faelschung uebersprungen, XML enthalten",
    zipBefore.status === 200 &&
      zipBefore.skipped === "1" &&
      zipBefore.files.length === 1 &&
      zipBefore.files[0]?.name.endsWith(".xml") === true &&
      zipBefore.files.every((file) => file.hash !== forgedHash),
    `HTTP ${zipBefore.status}, skipped ${zipBefore.skipped}, ${zipBefore.files.map((f) => f.name).join(", ")}`,
  );

  const repaired = await download(a, x);
  check("Download liefert die echten Bytes", repaired.hash === xPdf, `HTTP ${repaired.status}, ${short(repaired.hash)} ${repaired.text}`);
  check("Archiv repariert", (await stored(admin, xPaths.pdfPath)) === xPdf);
  check("Bestaetigt mit der echten Pruefsumme", confirmedHash(x, "zugferd_pdf") === xPdf);
  check(
    "Quarantaene protokolliert die Faelschung",
    sql(`select observed_sha256 from public.invoice_artifact_quarantine where invoice_id = '${x}';`) === forgedHash,
  );

  const zipAfter = await zip(a, [x]);
  check(
    "ZIP danach vollstaendig und echt",
    zipAfter.status === 200 && zipAfter.skipped === "0" && zipAfter.files.some((file) => file.hash === xPdf),
    `skipped ${zipAfter.skipped}, ${zipAfter.files.length} Dateien`,
  );
  const mailX = await http(`/api/invoices/${x}/mail-draft?format=zugferd`, a.cookie);
  check("Mail-Entwurf wird erzeugt", mailX.status === 200, `HTTP ${mailX.status}`);

  // ==========================================================================
  console.log("\n3 — Nach der Bestaetigung");
  const { data: removed } = await a.supabase.storage.from(BUCKET).remove([xPaths.pdfPath]);
  check("Loeschen mit eigenem JWT wirkungslos", (removed ?? []).length === 0 && (await stored(admin, xPaths.pdfPath)) === xPdf);
  const { error: flagError } = await a.supabase.rpc("quarantine_invoice_artifact", {
    p_invoice_id: x,
    p_kind: "zugferd_pdf",
    p_observed_sha256: forgedHash,
    p_gate_token: GATE,
  });
  check("Markieren abgewiesen (selbst mit Gate)", !!flagError, flagError?.message ?? "angenommen");

  // ==========================================================================
  console.log("\n4 — Fremder Mandant");
  const foreignDownload = await http(`/api/invoices/${x}/download?format=zugferd`, b.cookie);
  check("Download 404", foreignDownload.status === 404, `HTTP ${foreignDownload.status}`);
  const foreignZip = await zip(b, [x]);
  check("ZIP 404", foreignZip.status === 404, `HTTP ${foreignZip.status}`);
  const { data: foreignRefs, error: foreignRefsError } = await b.supabase.rpc("invoice_artifact_reference_hashes", {
    p_invoice_id: x,
    p_kind: "zugferd_pdf",
  });
  check("Referenz nicht lesbar", !!foreignRefsError && !foreignRefs, foreignRefsError?.message ?? "gelesen");

  // ==========================================================================
  console.log("\n5 — Altbestand mit Abweichung");
  const y = await draft(a, "Y");
  const yPaths = await finalize(a, y);
  // Ausgangslage: Beleg aus der Zeit vor Reservierung und Bestaetigung, im
  // Archiv liegt etwas anderes als die Neuerzeugung.
  sql(
    `delete from public.invoice_artifact_confirmations where invoice_id = '${y}' and kind = 'zugferd_pdf';\n` +
      `delete from public.invoice_artifact_uploads where invoice_id = '${y}' and kind = 'zugferd_pdf';`,
  );
  await admin.storage.from(BUCKET).remove([yPaths.pdfPath]);
  await admin.storage.from(BUCKET).upload(yPaths.pdfPath, forged, { contentType: "application/pdf" });

  const yDownload = await download(a, y);
  check("Download 409", yDownload.status === 409, `HTTP ${yDownload.status} ${yDownload.text.slice(0, 90)}`);
  const yPreview = await http(`/api/invoices/${y}/preview`, a.cookie);
  check("Vorschau 409", yPreview.status === 409, `HTTP ${yPreview.status}`);
  const yMail = await http(`/api/invoices/${y}/mail-draft?format=zugferd`, a.cookie);
  check("Mail-Entwurf 409", yMail.status === 409, `HTTP ${yMail.status}`);
  const yZip = await zip(a, [y]);
  check("ZIP ueberspringt das PDF", yZip.skipped === "1" && yZip.files.every((f) => f.hash !== forgedHash), `skipped ${yZip.skipped}`);
  check("Objekt bleibt liegen (GoBD)", (await stored(admin, yPaths.pdfPath)) === forgedHash);
  check("Nicht bestaetigt", confirmedHash(y, "zugferd_pdf") === "");
  check(
    "Keine Quarantaene",
    sql(`select count(*) from public.invoice_artifact_quarantine where invoice_id = '${y}';`) === "0",
  );

  // ==========================================================================
  console.log("\n6 — Altbestand byte-gleich");
  const z = await draft(a, "Z");
  const zPaths = await finalize(a, z);
  const zPdf = await stored(admin, zPaths.pdfPath);
  sql(
    `delete from public.invoice_artifact_confirmations where invoice_id = '${z}' and kind = 'zugferd_pdf';\n` +
      `delete from public.invoice_artifact_uploads where invoice_id = '${z}' and kind = 'zugferd_pdf';`,
  );
  const zZipBefore = await zip(a, [z]);
  check("ZIP ohne Neuerzeugung: uebersprungen", zZipBefore.skipped === "1", `skipped ${zZipBefore.skipped}`);
  const zDownload = await download(a, z);
  check("Download nach Neuerzeugung: echte Bytes", zDownload.hash === zPdf, `HTTP ${zDownload.status} ${zDownload.text.slice(0, 90)}`);
  check("Nachtraeglich bestaetigt", confirmedHash(z, "zugferd_pdf") === zPdf);

  console.log(`\n${failures === 0 ? "Alle Pruefungen bestanden." : `${failures} Pruefung(en) fehlgeschlagen.`}`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((error: unknown) => {
  console.error(`\nAbbruch: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
