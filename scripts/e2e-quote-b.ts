/**
 * End-to-end-Verifikation von Spec 23 B (Angebote: PDF und Statusablauf)
 * gegen die LAUFENDE App.
 *
 *   FINALIZE_GATE_SECRET=<wert> npm run dev      (in einem zweiten Terminal)
 *   FINALIZE_GATE_SECRET=<wert> npx tsx scripts/e2e-quote-b.ts
 *
 * Ablauf: anlegen → versenden (Doppelklick) → PDF ablegen (zweimal) → PDF
 * pruefen (Bytes, veraPDF, Route) → ablehnen → keine Rechnung → annehmen →
 * Rechnung → finalisieren (KoSIT) → Storno → Rueckfall auf „Angenommen“ →
 * neue Version → fremder Mandant.
 *
 * Wie `e2e-quote-a.ts`: Angebot, Versenden und Rechnung laufen ueber
 * PostgREST mit der Session des Nutzers (scharfe RLS) und ueber **dieselben
 * Bausteine** wie die Server Actions (`issue_quote`, `storeQuotePdf`,
 * `quoteToInvoiceFormInput` → `formToDraft` → `invoiceRow`). Die Server
 * Actions selbst laufen hier nicht; Finalisieren und Storno dagegen ueber die
 * echten Route Handler mit Gate.
 *
 * `FINALIZE_GATE_SECRET` braucht auch dieses Skript: Die PDF-Reservierung
 * laeuft ueber dasselbe Gate wie die Archivierung der Rechnungen.
 */

import { createHash } from "node:crypto";

import { createServerClient } from "@supabase/ssr";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { formToDraft } from "@/lib/invoice/adapters/form";
import { quoteToInvoiceFormInput } from "@/lib/invoice/adapters/quote";
import { invoiceDraftSchema } from "@/lib/invoice/draft/schema";
import { todayIso } from "@/lib/invoice/format";
import { gateToken } from "@/lib/invoice/gate";
import { generateQuotePdf } from "@/lib/invoice/generate/pdf/build";
import { invoiceRow, itemRows } from "@/lib/invoice/rows";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { storeQuotePdf } from "@/lib/quote/archive";
import { addDaysIso, quoteFormToDraft, type FormQuoteInput } from "@/lib/quote/form";
import { quotePdfInput } from "@/lib/quote/pdf";
import { quoteItemRows, quoteRow } from "@/lib/quote/rows";
import { quoteDraftSchema } from "@/lib/quote/schema";
import type { Tables } from "@/lib/supabase/types";
import { assertValidatorReady, getValidator } from "@/lib/validation";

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
    location: response.headers.get("location") ?? "",
    body: await response.text(),
  };
}

async function post(path: string, cookie: string, body: unknown) {
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json().catch(() => null)) as unknown };
}

type FinalizeResponse = {
  status?: string;
  number?: string;
  problems?: Array<{ message?: string }>;
  validations?: Array<{ label?: string; valid?: boolean; engine?: string }>;
};

async function loadQuote(session: Session, quoteId: string) {
  const { data: quote } = await session.supabase.from("quotes").select("*").eq("id", quoteId).single();
  const { data: items } = await session.supabase
    .from("quote_items")
    .select("*")
    .eq("quote_id", quoteId)
    .order("position");
  return { quote: quote as Tables<"quotes">, items: (items ?? []) as Tables<"quote_items">[] };
}

async function main(): Promise<void> {
  const validator = getValidator();
  await assertValidatorReady(validator);

  const a = await signIn(process.env.E2E_EMAIL_A ?? "import-a@example.test");
  const b = await signIn(process.env.E2E_EMAIL_B ?? "import-b@example.test");

  const { data: membership } = await a.supabase
    .from("memberships")
    .select("organization_id")
    .limit(1)
    .single();
  const organizationId = (membership as { organization_id?: string } | null)?.organization_id;
  if (!organizationId) throw new Error("Kein Mandant fuer den Testnutzer gefunden.");

  const { data: profileRow } = await a.supabase
    .from("profiles")
    .select("*")
    .eq("organization_id", organizationId)
    .single();
  if (!profileRow) throw new Error("Kein Profil.");
  const profile = profileRow as Tables<"profiles">;

  const stamp = Date.now().toString(36);
  const today = todayIso();
  const input: FormQuoteInput = {
    issueDate: today,
    validUntil: addDaysIso(today, 30),
    buyerReference: `PO-${stamp}`,
    intro: "Gerne bieten wir Ihnen folgende Leistungen an:",
    notes: "Zahlbar in 14 Tagen.",
    buyerName: `E2E Angebot B ${stamp} GmbH`,
    buyerAddressLine1: "Ringstraße 7",
    buyerAddressLine2: "",
    buyerPostalCode: "34117",
    buyerCity: "Kassel",
    buyerCountryCode: "DE",
    buyerVatId: "",
    buyerEmail: "einkauf@example.test",
    lines: [
      { description: "Konzeption", quantity: "3", unitPrice: "120,50", taxRate: "19", unitCode: "HUR" },
      { description: "Handbuch", quantity: "2", unitPrice: "19,99", taxRate: "7" },
    ],
  };

  // ==========================================================================
  console.log("\n1 — Angebot anlegen");
  // ==========================================================================
  const draft = quoteDraftSchema.parse(quoteFormToDraft(input, profile));
  const totals = calculateTotals(draft);

  const { data: created, error: createError } = await a.supabase
    .from("quotes")
    .insert({ organization_id: organizationId, ...quoteRow(draft, totals) })
    .select("id")
    .single();
  check("Angebot angelegt", !createError, createError?.message ?? "");
  const quoteId = (created as { id: string }).id;

  const { error: itemsError } = await a.supabase.rpc("replace_quote_items", {
    p_quote_id: quoteId,
    p_items: quoteItemRows(quoteId, draft, totals),
  });
  check("Positionen gespeichert", !itemsError, itemsError?.message ?? "");

  const draftPage = await get(`/angebote/${quoteId}`, a.cookie);
  check("Entwurf zeigt „Versenden“ und „Rechnung erstellen“",
    draftPage.status === 200 && draftPage.body.includes("Versenden") && draftPage.body.includes("Rechnung erstellen"),
    `HTTP ${draftPage.status}`);

  // ==========================================================================
  console.log("\n2 — Versenden (Doppelklick) und PDF");
  // ==========================================================================
  const first = await a.supabase.rpc("issue_quote", { p_quote_id: quoteId });
  const second = await a.supabase.rpc("issue_quote", { p_quote_id: quoteId });
  const number = (first.data as string | null) ?? "";
  check("Nummer vergeben (AN-JJJJ-NNNN)", !first.error && /^AN-\d{4}-\d{4,}$/.test(number),
    first.error?.message ?? number);
  check("Doppelklick: dieselbe Nummer", second.data === number, String(second.data));

  // Zweimal ablegen: der zweite Lauf ist ein No-op (bestaetigt).
  const client = a.supabase as unknown as Parameters<typeof storeQuotePdf>[0]["supabase"];
  for (const round of [1, 2]) {
    const loaded = await loadQuote(a, quoteId);
    try {
      await storeQuotePdf({ supabase: client, profile, ...loaded });
      check(`PDF ablegen, Lauf ${round}`, true);
    } catch (error) {
      check(`PDF ablegen, Lauf ${round}`, false, error instanceof Error ? error.message : String(error));
    }
  }

  const sent = await loadQuote(a, quoteId);
  check("Status sent, sent_at, PDF bestaetigt",
    sent.quote.status === "sent" && sent.quote.sent_at !== null && sent.quote.pdf_sha256 !== null,
    `${sent.quote.status} / ${sent.quote.pdf_sha256?.slice(0, 12)}`);

  const { data: blob } = await a.supabase.storage.from(ARTIFACT_BUCKET).download(sent.quote.pdf_path ?? "");
  const stored = blob ? new Uint8Array(await blob.arrayBuffer()) : new Uint8Array();
  check("abgelegte Bytes = bestaetigte Pruefsumme", sha(stored) === sent.quote.pdf_sha256);

  const regenerated = await generateQuotePdf(quotePdfInput(sent.quote, sent.items, profile));
  check("Neu-Erzeugung byte-identisch", sha(regenerated) === sent.quote.pdf_sha256);

  const latin = Buffer.from(stored).toString("latin1");
  check("kein Anhang, kein XML", !latin.includes("/EmbeddedFiles") && !latin.includes("factur-x"));

  const verdict = await validator.validatePdfA(stored);
  check(`veraPDF PDF/A-3b (${verdict.engine})`, verdict.valid, verdict.errors.slice(0, 3).join(" | "));

  const route = await get(`/api/quotes/${quoteId}/pdf?download=1`, a.cookie);
  check("PDF-Route leitet auf Signed URL", route.status === 307 && route.location.includes("/storage/v1/"),
    `${route.status}`);

  const { data: frozen } = await a.supabase.rpc("update_quote_draft", {
    p_quote_id: quoteId,
    p_organization_id: organizationId,
    p_head: quoteRow(draft, totals),
    p_items: quoteItemRows(quoteId, draft, totals),
  });
  check("versendet = nicht mehr bearbeitbar", frozen === false);

  const sentPage = await get(`/angebote/${quoteId}`, a.cookie);
  check("Detail zeigt PDF, Annahme/Ablehnung, neue Version",
    sentPage.status === 200 &&
      sentPage.body.includes("PDF ansehen") &&
      sentPage.body.includes("Angenommen") &&
      sentPage.body.includes("Abgelehnt") &&
      sentPage.body.includes("Neue Version anlegen"),
    `HTTP ${sentPage.status}`);

  const filtered = await get("/angebote?status=sent", a.cookie);
  check("Liste gefiltert nach „Versendet“ enthaelt das Angebot",
    filtered.status === 200 && filtered.body.includes(input.buyerName), `HTTP ${filtered.status}`);
  const otherFilter = await get("/angebote?status=declined", a.cookie);
  check("Filter „Abgelehnt“ enthaelt es nicht", otherFilter.status === 200 && !otherFilter.body.includes(input.buyerName));

  // ==========================================================================
  console.log("\n3 — Ablehnen, dann annehmen");
  // ==========================================================================
  const declined = await a.supabase.rpc("set_quote_decision", { p_quote_id: quoteId, p_decision: "declined" });
  check("abgelehnt", !declined.error, declined.error?.message ?? "");

  const blockedPrefill = await get(`/rechnungen/neu?angebot=${quoteId}`, a.cookie);
  check("aus „Abgelehnt“ kein Rechnungsformular",
    blockedPrefill.status === 307 && blockedPrefill.location.endsWith(`/angebote/${quoteId}`),
    `${blockedPrefill.status} ${blockedPrefill.location}`);

  const blockedInsert = await a.supabase
    .from("invoices")
    .insert({ organization_id: organizationId, status: "draft", quote_id: quoteId })
    .select("id")
    .single();
  check("aus „Abgelehnt“ keine Rechnung (42501)", blockedInsert.error?.code === "42501",
    blockedInsert.error?.code ?? "kein Fehler");

  const accepted = await a.supabase.rpc("set_quote_decision", { p_quote_id: quoteId, p_decision: "accepted" });
  check("umgestellt auf angenommen", !accepted.error, accepted.error?.message ?? "");

  // ==========================================================================
  console.log("\n4 — Rechnung, Finalisieren, Storno");
  // ==========================================================================
  const prefill = await get(`/rechnungen/neu?angebot=${quoteId}`, a.cookie);
  check("Rechnungsformular aus „Angenommen“ vorbefuellt",
    prefill.status === 200 && prefill.body.includes(input.buyerName), `HTTP ${prefill.status}`);

  const accQuote = await loadQuote(a, quoteId);
  const form = quoteToInvoiceFormInput(accQuote.quote, accQuote.items, today);
  const invoiceDraft = invoiceDraftSchema.parse(formToDraft(form, profile));
  const invoiceTotals = calculateTotals(invoiceDraft);
  check("Summen Angebot = Rechnung", invoiceTotals.grandTotal === totals.grandTotal,
    `${totals.grandTotal} / ${invoiceTotals.grandTotal}`);

  const { data: invoice, error: invoiceError } = await a.supabase
    .from("invoices")
    .insert({
      organization_id: organizationId,
      status: "draft",
      ...invoiceRow(invoiceDraft, invoiceTotals),
      quote_id: quoteId,
    })
    .select("id, notes")
    .single();
  check("Rechnungsentwurf angelegt", !invoiceError, invoiceError?.message ?? "");
  const invoiceId = (invoice as { id: string }).id;
  await a.supabase.rpc("replace_invoice_items", {
    p_invoice_id: invoiceId,
    p_items: itemRows(invoiceId, invoiceDraft, invoiceTotals),
  });

  const invoiced = await loadQuote(a, quoteId);
  check("Angebot invoiced, Nummer unveraendert",
    invoiced.quote.status === "invoiced" && invoiced.quote.number === number, invoiced.quote.status);
  check("BT-22 verweist auf die Versandnummer",
    ((invoice as { notes: string | null }).notes ?? "").startsWith(`Bezug: Angebot ${number} vom `));

  const backlink = await get(`/rechnungen/${invoiceId}`, a.cookie);
  check("Rechnungsentwurf zeigt Rueckverweis aufs Angebot",
    backlink.status === 200 && backlink.body.includes(`Angebot ${number}`), `HTTP ${backlink.status}`);

  const finalize = await post(`/api/invoices/${invoiceId}/finalize`, a.cookie, {});
  const finalized = finalize.json as FinalizeResponse | null;
  check("Rechnung finalisiert", finalized?.status === "finalized",
    `${finalize.status} ${finalized?.problems?.map((p) => p.message).join(" | ") ?? ""}`);
  for (const validation of finalized?.validations ?? []) {
    check(`Validierung ${validation.label ?? validation.engine}`, validation.valid === true);
  }

  const storno = await post(`/api/invoices/${invoiceId}/storno`, a.cookie, {
    reason: "Verifikationslauf Spec 23 B — Rueckfall des Angebots.",
  });
  const stornoJson = storno.json as { status?: string } | null;
  check("Storno durchgefuehrt", storno.status === 200 && stornoJson?.status === "cancelled",
    `HTTP ${storno.status} ${stornoJson?.status}`);

  const fallback = await loadQuote(a, quoteId);
  check("Rueckfall auf „Angenommen“, Nummer bleibt",
    fallback.quote.status === "accepted" && fallback.quote.number === number,
    `${fallback.quote.status} ${fallback.quote.number}`);

  // ==========================================================================
  console.log("\n5 — Neue Version");
  // ==========================================================================
  const versionPage = await get(`/angebote/neu?von=${quoteId}`, a.cookie);
  check("/angebote/neu?von= vorbefuellt als neue Version",
    versionPage.status === 200 && versionPage.body.includes("Neue Version") &&
      versionPage.body.includes(input.buyerName) && versionPage.body.includes("supersedesQuoteId"),
    `HTTP ${versionPage.status}`);

  const { data: version, error: versionError } = await a.supabase
    .from("quotes")
    .insert({ organization_id: organizationId, ...quoteRow(draft, totals), supersedes_quote_id: quoteId })
    .select("id, number, status")
    .single();
  check("neue Version: nummernloser Entwurf mit Bezug",
    !versionError && (version as { number: string | null })?.number === null &&
      (version as { status: string })?.status === "draft",
    versionError?.message ?? "");

  const oldPage = await get(`/angebote/${quoteId}`, a.cookie);
  check("altes Angebot zeigt „Ersetzt durch“", oldPage.status === 200 && oldPage.body.includes("Ersetzt durch"));

  // ==========================================================================
  console.log("\n6 — Fremder Mandant");
  // ==========================================================================
  const { data: foreign } = await b.supabase.from("quotes").select("id").eq("id", quoteId);
  check("B sieht das Angebot nicht", (foreign ?? []).length === 0);
  const foreignPdf = await get(`/api/quotes/${quoteId}/pdf`, b.cookie);
  check("B bekommt 404 auf die PDF-Route", foreignPdf.status === 404, `HTTP ${foreignPdf.status}`);
  const { data: foreignBlob } = await b.supabase.storage.from(ARTIFACT_BUCKET).download(sent.quote.pdf_path ?? "");
  check("B kann das PDF nicht aus dem Storage laden", !foreignBlob);
  const foreignDecision = await b.supabase.rpc("set_quote_decision", { p_quote_id: quoteId, p_decision: "declined" });
  check("B kann den Status nicht setzen", foreignDecision.error !== null);
  const foreignVersion = await get(`/angebote/neu?von=${quoteId}`, b.cookie);
  check("B wird von „Neue Version“ weggeleitet",
    foreignVersion.status === 307 && foreignVersion.location.endsWith("/angebote"),
    `${foreignVersion.status} ${foreignVersion.location}`);

  // ==========================================================================
  console.log("\n7 — Untergeschobene Datei im Reservierungsfenster (Review N2)");
  // ==========================================================================
  // Ein Mitglied legt zwischen Reservierung und Server-Upload mit dem eigenen
  // JWT eine fremde Datei an den Pfad. Vorher blieb das PDF dann fuer immer
  // blockiert; jetzt raeumt der Server das unbestaetigte Objekt und legt neu ab.
  const { data: n2Row } = await a.supabase
    .from("quotes")
    .insert({ organization_id: organizationId, ...quoteRow(draft, totals) })
    .select("id")
    .single();
  const n2Id = (n2Row as { id: string }).id;
  await a.supabase.rpc("replace_quote_items", { p_quote_id: n2Id, p_items: quoteItemRows(n2Id, draft, totals) });
  const n2Issue = await a.supabase.rpc("issue_quote", { p_quote_id: n2Id });
  check("N2: Angebot versendet", !n2Issue.error, n2Issue.error?.message ?? "");

  const n2 = await loadQuote(a, n2Id);
  const genuine = await generateQuotePdf(quotePdfInput(n2.quote, n2.items, profile));
  const reserve = await a.supabase.rpc("reserve_quote_pdf_upload", {
    p_quote_id: n2Id,
    p_sha256: sha(genuine),
    p_gate_token: gateToken(),
  });
  check("N2: Reservierung (wie der Server)", !reserve.error, reserve.error?.message ?? "");

  const forged = new TextEncoder().encode("%PDF-1.7\n% untergeschoben\n");
  const { error: forgeError } = await a.supabase.storage
    .from(ARTIFACT_BUCKET)
    .upload(n2.quote.pdf_path ?? "", forged, { contentType: "application/pdf", upsert: false });
  check("N2: Mitglied legt im Fenster eine fremde Datei ab", !forgeError, forgeError?.message ?? "");

  try {
    await storeQuotePdf({ supabase: client, profile, ...(await loadQuote(a, n2Id)) });
    check("N2: Server legt trotzdem das echte PDF ab", true);
  } catch (error) {
    check("N2: Server legt trotzdem das echte PDF ab", false, error instanceof Error ? error.message : String(error));
  }

  const n2After = await loadQuote(a, n2Id);
  const { data: n2Blob } = await a.supabase.storage.from(ARTIFACT_BUCKET).download(n2After.quote.pdf_path ?? "");
  const n2Stored = n2Blob ? new Uint8Array(await n2Blob.arrayBuffer()) : new Uint8Array();
  check("N2: abgelegt = erzeugt = bestaetigt",
    n2After.quote.pdf_sha256 === sha(genuine) && sha(n2Stored) === sha(genuine),
    n2After.quote.pdf_sha256?.slice(0, 12) ?? "kein PDF");

  const { data: removed } = await a.supabase.storage.from(ARTIFACT_BUCKET).remove([n2After.quote.pdf_path ?? ""]);
  check("N2: bestaetigtes PDF bleibt unloeschbar", (removed ?? []).length === 0);

  console.log(failures === 0 ? "\nAlles gruen." : `\n${failures} Pruefung(en) rot.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
