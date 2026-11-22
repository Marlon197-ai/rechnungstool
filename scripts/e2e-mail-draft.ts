/**
 * End-to-end-Verifikation von Spec 24 (Versand als Mail-Entwurf) gegen die
 * LAUFENDE App.
 *
 *   FINALIZE_GATE_SECRET=<wert> npm run dev      (in einem zweiten Terminal)
 *   npx tsx scripts/e2e-mail-draft.ts
 *
 * Braucht im Mandanten von A: eine festgeschriebene Rechnung mit XML, ein
 * storniertes Original samt Stornobeleg und ein Angebot mit abgelegtem PDF —
 * die hinterlassen `e2e-quote-b.ts` und `e2e-finalisierung.ts`.
 *
 * Mit `E2E_EML_OUT=<ordner>` legt das Skript die erzeugten Entwuerfe dort ab —
 * zum Oeffnen in einem echten Mailprogramm (Validation der Spec).
 *
 * Geprueft: `.eml` ueber die echten Routen, Entwurfskennzeichen, Anhang
 * byte-identisch zum Archiv, Vorlage mit Platzhaltern, kein Header aus
 * Belegdaten, Protokoll, Hinweis in der Liste, fremder Mandant.
 */

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createServerClient } from "@supabase/ssr";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";

loadEnv();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const PASSWORD = requireE2EPassword();

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "OK  " : "ROT "} ${label}${detail ? `  — ${detail}` : ""}`);
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

type Session = { cookie: string; supabase: ReturnType<typeof createServerClient> };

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

async function get(path: string, cookie: string) {
  const response = await fetch(`${BASE}${path}`, { headers: { cookie }, redirect: "manual" });
  return {
    status: response.status,
    type: response.headers.get("content-type") ?? "",
    disposition: response.headers.get("content-disposition") ?? "",
    body: await response.text(),
  };
}

/** Minimaler MIME-Leser: Header (entfaltet), Teile mit Base64-Inhalt. */
function parseEml(eml: string) {
  const [head, ...rest] = eml.split("\r\n\r\n");
  const body = rest.join("\r\n\r\n");
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const index = line.indexOf(":");
    headers.set(line.slice(0, index).toLowerCase(), line.slice(index + 1).trim());
  }
  const boundary = /boundary="([^"]+)"/.exec(headers.get("content-type") ?? "")?.[1] ?? "";
  const parts = body
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((part) => {
      const [partHead, ...partBody] = part.replace(/^\r\n/, "").split("\r\n\r\n");
      return {
        head: partHead.replace(/\r\n[ \t]+/g, " "),
        content: new Uint8Array(Buffer.from(partBody.join("").replace(/\r\n/g, ""), "base64")),
      };
    });
  return { headers, parts };
}

function decodeWords(value: string): string {
  return value.replace(/=\?UTF-8\?B\?([^?]+)\?=\s*/g, (_, b64: string) =>
    Buffer.from(b64, "base64").toString("utf8"),
  );
}

async function archived(session: Session, path: string): Promise<Uint8Array> {
  const { data } = await session.supabase.storage.from(ARTIFACT_BUCKET).download(path);
  return data ? new Uint8Array(await data.arrayBuffer()) : new Uint8Array();
}

async function countLog(session: Session, column: "invoice_id" | "quote_id", id: string) {
  const { count } = await session.supabase
    .from("document_dispatch_log")
    .select("id", { count: "exact", head: true })
    .eq(column, id);
  return count ?? 0;
}

async function main(): Promise<void> {
  const a = await signIn(process.env.E2E_EMAIL_A ?? "import-a@example.test");
  const b = await signIn(process.env.E2E_EMAIL_B ?? "import-b@example.test");

  const { data: membership } = await a.supabase.from("memberships").select("organization_id").limit(1).single();
  const organizationId = (membership as { organization_id: string }).organization_id;

  type InvoiceRow = {
    id: string; number: string | null; status: string; document_type: number; buyer_email: string | null;
    artifact_pdf_path: string | null; artifact_xml_path: string | null; output_mode: string;
  };
  const { data: invoiceRows } = await a.supabase
    .from("invoices")
    .select("id, number, status, document_type, buyer_email, artifact_pdf_path, artifact_xml_path, output_mode")
    .eq("organization_id", organizationId)
    .neq("status", "draft")
    .order("finalized_at", { ascending: false });
  const invoices = (invoiceRows ?? []) as InvoiceRow[];

  const final = invoices.find((i) => i.status === "finalized" && i.document_type === 380 && i.artifact_xml_path);
  const cancelled = invoices.find((i) => i.status === "cancelled");
  const storno = invoices.find((i) => i.status === "finalized" && i.document_type === 384);
  const { data: quoteRows } = await a.supabase
    .from("quotes")
    .select("id, number, pdf_path, pdf_sha256")
    .eq("organization_id", organizationId)
    .not("pdf_sha256", "is", null)
    .limit(1);
  const quote = (quoteRows ?? [])[0] as { id: string; number: string; pdf_path: string; pdf_sha256: string } | undefined;
  if (!final || !cancelled || !storno || !quote) {
    throw new Error("Testdaten fehlen (festgeschriebene Rechnung mit XML, Storno-Paar, Angebot mit PDF).");
  }

  // ==========================================================================
  console.log("\n1 — Vorlage mit Platzhaltern");
  // ==========================================================================
  const { error: settingsError } = await a.supabase.from("mail_settings").upsert(
    {
      organization_id: organizationId,
      invoice_subject: "Rechnung {nummer} über {betrag}",
      invoice_body: "Hallo {empfaenger},\nanbei Rechnung {nummer} vom {datum}.\n{firma}",
      quote_subject: null,
      quote_body: null,
      default_way: "mailto",
    },
    { onConflict: "organization_id" },
  );
  check("Vorlage gespeichert", !settingsError, settingsError?.message ?? "");

  const { error: injectError } = await a.supabase
    .from("mail_settings")
    .update({ invoice_subject: "Rechnung\r\nBcc: angreifer@example.test" })
    .eq("organization_id", organizationId);
  check("mehrzeiliger Betreff abgewiesen (DB)", injectError !== null);

  // ==========================================================================
  console.log("\n2 — .eml zur Rechnung (ZUGFeRD und XRechnung)");
  // ==========================================================================
  const before = await countLog(a, "invoice_id", final.id);

  const zugferd = await get(`/api/invoices/${final.id}/mail-draft?format=zugferd`, a.cookie);
  check("HTTP 200, message/rfc822, als Download", zugferd.status === 200 &&
    zugferd.type.startsWith("message/rfc822") && zugferd.disposition.includes(".eml"),
    `${zugferd.status} ${zugferd.type}`);
  const zf = parseEml(zugferd.body);
  check("X-Unsent, Message-ID, Apple-Kennung", zf.headers.get("x-unsent") === "1" &&
    /^<[^>]+@erechnung\.local>$/.test(zf.headers.get("message-id") ?? "") &&
    zf.headers.get("x-uniform-type-identifier") === "com.apple.mail-draft");
  const subject = decodeWords(zf.headers.get("subject") ?? "");
  check("Betreff aus der Vorlage, Platzhalter ersetzt",
    subject.startsWith(`Rechnung ${final.number} über `) && subject.endsWith("€") && !subject.includes("{"), subject);
  check("Empfaenger = E-Mail am Beleg (oder leer)",
    (zf.headers.get("to") ?? null) === (final.buyer_email?.trim() || null), zf.headers.get("to") ?? "—");
  const text = Buffer.from(zf.parts[0]?.content ?? []).toString("utf8");
  check("Text mit ersetzten Platzhaltern", text.includes(`Rechnung ${final.number} vom `) && !text.includes("{"));
  const pdf = await archived(a, final.artifact_pdf_path ?? "");
  check("Anhang PDF byte-identisch zum Archiv", pdf.length > 0 && sha(zf.parts[1]?.content ?? new Uint8Array()) === sha(pdf));
  check("nur ASCII in der Datei", /^[\x00-\x7F]*$/.test(zugferd.body));

  const xrechnung = await get(`/api/invoices/${final.id}/mail-draft?format=xrechnung`, a.cookie);
  const xr = parseEml(xrechnung.body);
  const xml = await archived(a, final.artifact_xml_path ?? "");
  check("Anhang XML byte-identisch zum Archiv", xrechnung.status === 200 &&
    xml.length > 0 && sha(xr.parts[1]?.content ?? new Uint8Array()) === sha(xml) &&
    (xr.parts[1]?.head ?? "").includes("application/xml"));

  const after = await countLog(a, "invoice_id", final.id);
  check("zwei Eintraege draft_created im Protokoll", after - before === 2, `${before} → ${after}`);

  // ==========================================================================
  console.log("\n3 — Storno-Paar (Entscheidung C), Entwurf");
  // ==========================================================================
  const cancelledDraft = await get(`/api/invoices/${cancelled.id}/mail-draft`, a.cookie);
  check("storniertes Original: 404", cancelledDraft.status === 404, `HTTP ${cancelledDraft.status}`);
  const stornoDraft = await get(`/api/invoices/${storno.id}/mail-draft`, a.cookie);
  check("Stornobeleg: 200", stornoDraft.status === 200, `HTTP ${stornoDraft.status}`);

  const { data: draftRow } = await a.supabase
    .from("invoices").select("id").eq("organization_id", organizationId).eq("status", "draft").limit(1);
  if ((draftRow ?? []).length > 0) {
    const draftResponse = await get(`/api/invoices/${(draftRow as Array<{ id: string }>)[0].id}/mail-draft`, a.cookie);
    check("Rechnungsentwurf: 404", draftResponse.status === 404, `HTTP ${draftResponse.status}`);
  }

  // ==========================================================================
  console.log("\n4 — .eml zum Angebot (Standardtext)");
  // ==========================================================================
  const quoteDraft = await get(`/api/quotes/${quote.id}/mail-draft`, a.cookie);
  const qd = parseEml(quoteDraft.body);
  check("HTTP 200", quoteDraft.status === 200, `HTTP ${quoteDraft.status}`);
  check("Standardbetreff „Angebot …“", decodeWords(qd.headers.get("subject") ?? "") === `Angebot ${quote.number}`);
  check("Anhang = abgelegtes PDF (Pruefsumme)", sha(qd.parts[1]?.content ?? new Uint8Array()) === quote.pdf_sha256);
  check("Text nennt die Bindefrist", Buffer.from(qd.parts[0]?.content ?? []).toString("utf8").includes("gültig bis"));

  const out = process.env.E2E_EML_OUT;
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "rechnung-zugferd.eml"), zugferd.body);
    writeFileSync(join(out, "rechnung-xrechnung.eml"), xrechnung.body);
    writeFileSync(join(out, "angebot.eml"), quoteDraft.body);
    console.log(`  Entwuerfe abgelegt in ${out}`);
  }

  // ==========================================================================
  console.log("\n5 — Als versendet markieren, Hinweis in der Liste");
  // ==========================================================================
  const { error: confirmError } = await a.supabase
    .from("document_dispatch_log")
    .insert({ organization_id: organizationId, invoice_id: final.id, event: "sent_confirmed" });
  check("Bestaetigung protokolliert", !confirmError, confirmError?.message ?? "");
  const { error: cancelledConfirm } = await a.supabase
    .from("document_dispatch_log")
    .insert({ organization_id: organizationId, invoice_id: cancelled.id, event: "sent_confirmed" });
  check("Bestaetigung am stornierten Original abgewiesen", cancelledConfirm !== null);

  const detail = await get(`/rechnungen/${final.id}`, a.cookie);
  check("Detail zeigt Dialog-Knopf und Protokoll",
    detail.status === 200 && detail.body.includes("Per E-Mail senden") && detail.body.includes("Als versendet markiert"),
    `HTTP ${detail.status}`);
  const list = await get(`/rechnungen?range=year`, a.cookie);
  check("Rechnungsliste traegt den Hinweis „versendet“", list.status === 200 && list.body.includes(">versendet<"),
    `HTTP ${list.status}`);
  const settingsPage = await get("/stammdaten/versand", a.cookie);
  check("/stammdaten/versand 200 mit gespeicherter Vorlage",
    settingsPage.status === 200 && settingsPage.body.includes("Rechnung {nummer} über {betrag}"), `HTTP ${settingsPage.status}`);

  // ==========================================================================
  console.log("\n6 — Fremder Mandant");
  // ==========================================================================
  const foreignInvoice = await get(`/api/invoices/${final.id}/mail-draft`, b.cookie);
  check("B: 404 auf die Rechnung", foreignInvoice.status === 404, `HTTP ${foreignInvoice.status}`);
  const foreignQuote = await get(`/api/quotes/${quote.id}/mail-draft`, b.cookie);
  check("B: 404 auf das Angebot", foreignQuote.status === 404, `HTTP ${foreignQuote.status}`);
  const { data: foreignLog } = await b.supabase.from("document_dispatch_log").select("id").eq("invoice_id", final.id);
  check("B sieht kein Protokoll", (foreignLog ?? []).length === 0);
  const { data: foreignSettings } = await b.supabase.from("mail_settings").select("organization_id").eq("organization_id", organizationId);
  check("B sieht keine Vorlagen", (foreignSettings ?? []).length === 0);

  // ==========================================================================
  console.log("\n7 — Review Spec 24: fremde Herkunft (N2), Massen-Insert (M1)");
  // ==========================================================================
  const logBefore = await countLog(a, "invoice_id", final.id);

  const crossSite = await fetch(`${BASE}/api/invoices/${final.id}/mail-draft`, {
    headers: { cookie: a.cookie, "sec-fetch-site": "cross-site" },
    redirect: "manual",
  });
  check("N2: Aufruf von fremder Seite → 403", crossSite.status === 403, `HTTP ${crossSite.status}`);
  check("N2: dabei kein Protokolleintrag", (await countLog(a, "invoice_id", final.id)) === logBefore);

  const flood = await a.supabase.from("document_dispatch_log").insert(
    Array.from({ length: 100 }, () => ({
      organization_id: organizationId,
      invoice_id: final.id,
      event: "draft_created",
      way: "eml",
      format: "zugferd",
    })),
  );
  check("M1: Massen-Insert per PostgREST abgewiesen (54000)", flood.error?.code === "54000", flood.error?.code ?? "angenommen");
  check("M1: dabei nichts geschrieben", (await countLog(a, "invoice_id", final.id)) === logBefore);

  console.log(failures === 0 ? "\nAlles gruen." : `\n${failures} Pruefung(en) rot.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
