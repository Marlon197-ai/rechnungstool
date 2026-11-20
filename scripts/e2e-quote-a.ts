/**
 * End-to-end-Verifikation von Spec 23 A (Angebote) gegen die LAUFENDE App.
 *
 *   FINALIZE_GATE_SECRET=<wert> npm run dev      (in einem zweiten Terminal)
 *   npx tsx scripts/e2e-quote-a.ts
 *
 * Ablauf: Angebot anlegen → bearbeiten → Seiten rendern → in die Rechnung
 * uebernehmen → Doppelklick → finalisieren (KoSIT) → Angebot schreibgeschuetzt
 * → fremder Mandant sieht nichts.
 *
 * Angebot und Rechnung entstehen ueber PostgREST mit der Session des Nutzers
 * (scharfe RLS) und ueber **dieselben Projektionen** wie die Server Actions
 * (`quoteRow`/`quoteItemRows`, `quoteToInvoiceFormInput` → `formToDraft` →
 * `invoiceRow`). Die Server Action `createDraft` selbst laeuft hier nicht —
 * sie reicht `quote_id` nur durch; Nummer, Status und Verweis setzt der
 * Datenbank-Trigger, und genau den prueft dieses Skript.
 *
 * Voraussetzung wie bei den anderen E2E-Skripten: Testnutzer
 * `import-a@example.test` / `import-b@example.test` mit `E2E_PASSWORD`,
 * Profil von A rechnungsbereit, Dev-Server mit `FINALIZE_GATE_SECRET`.
 */

import { createServerClient } from "@supabase/ssr";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { formToDraft } from "@/lib/invoice/adapters/form";
import { quoteToInvoiceFormInput } from "@/lib/invoice/adapters/quote";
import { invoiceDraftSchema } from "@/lib/invoice/draft/schema";
import { todayIso } from "@/lib/invoice/format";
import { invoiceRow, itemRows } from "@/lib/invoice/rows";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { addDaysIso, quoteFormToDraft, type FormQuoteInput } from "@/lib/quote/form";
import { quoteItemRows, quoteRow } from "@/lib/quote/rows";
import { quoteDraftSchema } from "@/lib/quote/schema";
import type { Tables } from "@/lib/supabase/types";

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

type FinalizeResponse = {
  status?: string;
  number?: string;
  problems?: Array<{ message?: string }>;
  validations?: Array<{ label?: string; valid?: boolean; engine?: string }>;
};

async function main(): Promise<void> {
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
    intro: "Gerne bieten wir an:",
    notes: "Zahlbar in 14 Tagen.",
    buyerName: `E2E Angebot ${stamp} GmbH`,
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
      { description: "Einrichtung", quantity: "1", unitPrice: "0,333", taxRate: "19" },
    ],
  };

  // ==========================================================================
  console.log("\n1 — Angebot anlegen und bearbeiten");
  // ==========================================================================
  const draft = quoteDraftSchema.parse(quoteFormToDraft(input, profile));
  const totals = calculateTotals(draft);

  const { data: created, error: createError } = await a.supabase
    .from("quotes")
    .insert({ organization_id: organizationId, ...quoteRow(draft, totals) })
    .select("id, number, status")
    .single();
  check("Angebot angelegt, ohne Nummer, Entwurf",
    !createError && created?.number === null && created?.status === "draft",
    createError?.message ?? "");
  const quoteId = (created as { id: string }).id;

  const { error: itemsError } = await a.supabase.rpc("replace_quote_items", {
    p_quote_id: quoteId,
    p_items: quoteItemRows(quoteId, draft, totals),
  });
  check("Positionen gespeichert", !itemsError, itemsError?.message ?? "");

  const edited = quoteDraftSchema.parse(
    quoteFormToDraft({ ...input, lines: [...input.lines, { description: "Schulung", quantity: "2", unitPrice: "450", taxRate: "19" }] }, profile),
  );
  const editedTotals = calculateTotals(edited);
  const { data: saved } = await a.supabase.rpc("update_quote_draft", {
    p_quote_id: quoteId,
    p_organization_id: organizationId,
    p_head: quoteRow(edited, editedTotals),
    p_items: quoteItemRows(quoteId, edited, editedTotals),
  });
  check("Entwurf bearbeitet (update_quote_draft)", saved === true);

  // ==========================================================================
  console.log("\n2 — Seiten");
  // ==========================================================================
  const list = await get("/angebote", a.cookie);
  check("/angebote 200 mit dem Angebot", list.status === 200 && list.body.includes(input.buyerName),
    `HTTP ${list.status}`);
  const detail = await get(`/angebote/${quoteId}`, a.cookie);
  check("/angebote/[id] zeigt „Rechnung erstellen“",
    detail.status === 200 && detail.body.includes("Rechnung erstellen"), `HTTP ${detail.status}`);
  const prefill = await get(`/rechnungen/neu?angebot=${quoteId}`, a.cookie);
  check("/rechnungen/neu?angebot= vorbefuellt",
    prefill.status === 200 && prefill.body.includes(input.buyerName) && prefill.body.includes("Schulung"),
    `HTTP ${prefill.status}`);

  // ==========================================================================
  console.log("\n3 — Uebernahme in die Rechnung");
  // ==========================================================================
  const { data: storedQuote } = await a.supabase.from("quotes").select("*").eq("id", quoteId).single();
  const { data: storedItems } = await a.supabase
    .from("quote_items").select("*").eq("quote_id", quoteId).order("position");

  const form = quoteToInvoiceFormInput(
    storedQuote as Tables<"quotes">,
    (storedItems ?? []) as Tables<"quote_items">[],
    today,
  );
  const invoiceDraft = invoiceDraftSchema.parse(formToDraft(form, profile));
  const invoiceTotals = calculateTotals(invoiceDraft);

  check("Summen Angebot = Rechnung (netto/USt/brutto)",
    invoiceTotals.taxBasisTotal === editedTotals.taxBasisTotal &&
      invoiceTotals.taxTotal === editedTotals.taxTotal &&
      invoiceTotals.grandTotal === editedTotals.grandTotal,
    `${editedTotals.grandTotal} / ${invoiceTotals.grandTotal}`);

  const insertInvoice = () =>
    a.supabase
      .from("invoices")
      .insert({
        organization_id: organizationId,
        status: "draft",
        ...invoiceRow(invoiceDraft, invoiceTotals),
        quote_id: quoteId,
      })
      .select("id, notes")
      .single();

  const { data: invoice, error: invoiceError } = await insertInvoice();
  check("Rechnungsentwurf mit quote_id angelegt", !invoiceError, invoiceError?.message ?? "");
  const invoiceId = (invoice as { id: string }).id;

  const { error: itemsInvoiceError } = await a.supabase.rpc("replace_invoice_items", {
    p_invoice_id: invoiceId,
    p_items: itemRows(invoiceId, invoiceDraft, invoiceTotals),
  });
  check("Rechnungspositionen gespeichert", !itemsInvoiceError, itemsInvoiceError?.message ?? "");

  const { data: afterTakeover } = await a.supabase
    .from("quotes").select("status, number").eq("id", quoteId).single();
  const quoteNumber = (afterTakeover as { number: string | null }).number ?? "";
  check("Angebot invoiced mit Nummer AN-JJJJ-NNNN",
    (afterTakeover as { status: string }).status === "invoiced" && /^AN-\d{4}-\d{4,}$/.test(quoteNumber),
    quoteNumber);
  check("BT-22 beginnt mit „Bezug: Angebot …“ und behaelt die Bemerkung",
    ((invoice as { notes: string | null }).notes ?? "").startsWith(`Bezug: Angebot ${quoteNumber} vom `) &&
      ((invoice as { notes: string | null }).notes ?? "").endsWith("Zahlbar in 14 Tagen."),
    (invoice as { notes: string | null }).notes ?? "");

  const { error: secondError } = await insertInvoice();
  check("Doppelklick: zweite Rechnung abgewiesen (23505)", secondError?.code === "23505",
    secondError?.code ?? "kein Fehler");
  const { count } = await a.supabase
    .from("invoices").select("id", { count: "exact", head: true }).eq("quote_id", quoteId);
  check("genau eine Rechnung zum Angebot", count === 1, String(count));

  const again = await get(`/rechnungen/neu?angebot=${quoteId}`, a.cookie);
  check("/rechnungen/neu?angebot= fuehrt zur vorhandenen Rechnung",
    again.status === 307 && again.location.endsWith(`/rechnungen/${invoiceId}`),
    `${again.status} ${again.location}`);

  // ==========================================================================
  console.log("\n4 — Finalisieren (KoSIT)");
  // ==========================================================================
  const finalize = await fetch(`${BASE}/api/invoices/${invoiceId}/finalize`, {
    method: "POST",
    headers: { cookie: a.cookie, "content-type": "application/json" },
    body: "{}",
  });
  const finalized = (await finalize.json().catch(() => null)) as FinalizeResponse | null;
  check("Rechnung finalisiert", finalized?.status === "finalized",
    `${finalize.status} ${finalized?.problems?.map((p) => p.message).join(" | ") ?? ""}`);
  for (const validation of finalized?.validations ?? []) {
    check(`Validierung ${validation.label ?? validation.engine}`, validation.valid === true);
  }

  const readonly = await get(`/angebote/${quoteId}`, a.cookie);
  check("Angebot danach schreibgeschuetzt mit Weg zur Rechnung",
    readonly.status === 200 &&
      readonly.body.includes("In Rechnung") &&
      !readonly.body.includes("Rechnung erstellen") &&
      (finalized?.number ? readonly.body.includes(finalized.number) : false),
    `HTTP ${readonly.status}`);

  const { data: frozen } = await a.supabase.rpc("update_quote_draft", {
    p_quote_id: quoteId,
    p_organization_id: organizationId,
    p_head: quoteRow(edited, editedTotals),
    p_items: quoteItemRows(quoteId, edited, editedTotals),
  });
  check("uebernommenes Angebot nicht mehr bearbeitbar", frozen === false);

  // ==========================================================================
  console.log("\n5 — Fremder Mandant");
  // ==========================================================================
  const { data: foreign } = await b.supabase.from("quotes").select("id").eq("id", quoteId);
  check("B sieht das Angebot nicht", (foreign ?? []).length === 0);
  const foreignPage = await get(`/angebote/${quoteId}`, b.cookie);
  check("B bekommt 404 auf der Detailseite", foreignPage.status === 404, `HTTP ${foreignPage.status}`);
  const foreignPrefill = await get(`/rechnungen/neu?angebot=${quoteId}`, b.cookie);
  check("B wird von der Uebernahme weggeleitet",
    foreignPrefill.status === 307 && foreignPrefill.location.endsWith("/angebote"),
    `${foreignPrefill.status} ${foreignPrefill.location}`);

  console.log(failures === 0 ? "\nAlles gruen." : `\n${failures} Pruefung(en) rot.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
