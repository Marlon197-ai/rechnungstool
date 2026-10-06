import { z } from "zod";

import { createClient } from "@/lib/supabase/server";
import { isExpectedSourcePath } from "@/lib/import/source";
import {
  incomingDocumentAllowanceChargeSchema,
  incomingTaxBreakdownEntrySchema,
} from "@/lib/incoming/schema";
import type { BookingInput, ChartOfAccounts, DatevSettings } from "@/lib/incoming/datev/types";

/**
 * Lesen fuer den DATEV-Export (Spec 22). **Server-only.** Alles ueber die
 * Session des Nutzers (RLS) und zusaetzlich auf den aktiven Mandanten
 * gefiltert. Betraege kommen als **Text** (`::text`) — der Export rechnet mit
 * Decimal, ein JS-`number` dazwischen waere die Float-Strecke.
 */

type Supabase = Awaited<ReturnType<typeof createClient>>;

export async function getDatevSettings(supabase: Supabase, organizationId: string): Promise<DatevSettings | null> {
  const { data } = await supabase
    .from("datev_settings")
    .select("consultant_number, client_number, fiscal_year_start, gl_account_length, chart_of_accounts")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!data) return null;
  return {
    consultantNumber: data.consultant_number,
    clientNumber: data.client_number,
    fiscalYearStart: data.fiscal_year_start,
    glAccountLength: data.gl_account_length,
    chartOfAccounts: data.chart_of_accounts as ChartOfAccounts,
  };
}

/** Obergrenze je Lauf — dieselbe wie in der RPC. */
export const MAX_EXPORT_INVOICES = 200;

/**
 * Wie viele freigegebene Belege die Vorschau durchsieht (Review Spec 22, L4).
 * Bisher war das dieselbe Zahl wie die Laufgrenze: Hingen 200 dauerhaft
 * ausgeschlossene Belege (z. B. „bitte manuell buchen“), erschien kein neuer
 * mehr, und ein Lauf mit einem neueren Beleg scheiterte an `not_found`.
 */
export const MAX_CANDIDATE_SCAN = 2000;

const EXPORT_COLUMNS = [
  "id",
  "datev_document_id",
  "document_type",
  "issue_date",
  "external_number",
  "grand_total:document_grand_total::text",
  "tax_breakdown",
  "document_allowance_charges",
  "file_sha256",
  "supplier_name",
  "suppliers(name, supplier_accounts(creditor_account, expense_account))",
  "incoming_invoice_accounts(creditor_account, expense_account)",
  "incoming_invoice_lines(position, tax_rate::text, line_net::text, quantity::text, unit_price::text, price_base_quantity::text, allowance_total::text, charge_total::text)",
  "import_jobs!import_jobs_incoming_invoice_id_fkey(id, organization_id, kind, file_type, source_path, file_sha256)",
  // Review Spec 22 (L4): Belege, die ausserhalb des Exports gebucht wurden,
  // fallen per Anti-Join schon in der Abfrage heraus — sie sollen weder die
  // Vorschau noch die Durchsichtsgrenze belegen.
  "incoming_invoice_manual_bookings!left(incoming_invoice_id)",
].join(", ");

type ExportRow = {
  id: string;
  datev_document_id: string;
  document_type: number;
  issue_date: string | null;
  external_number: string | null;
  grand_total: string | null;
  tax_breakdown: unknown;
  document_allowance_charges: unknown;
  file_sha256: string | null;
  supplier_name: string | null;
  suppliers: {
    name: string;
    supplier_accounts: { creditor_account: string; expense_account: string } | Array<{ creditor_account: string; expense_account: string }> | null;
  } | null;
  incoming_invoice_accounts: Array<{ creditor_account: string | null; expense_account: string | null }> | null;
  incoming_invoice_lines: Array<{
    position: number;
    tax_rate: string | null;
    line_net: string | null;
    quantity: string | null;
    unit_price: string | null;
    price_base_quantity: string | null;
    allowance_total: string | null;
    charge_total: string | null;
  }>;
  import_jobs: Array<{
    id: string;
    organization_id: string;
    kind: string;
    file_type: "pdf" | "markdown" | "xml" | null;
    source_path: string | null;
    file_sha256: string | null;
  }>;
};

const breakdownSchema = z.array(incomingTaxBreakdownEntrySchema);
const allowanceChargesSchema = z.array(incomingDocumentAllowanceChargeSchema);

function one<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/**
 * Die Quelldatei eines Belegs: der Eingangs-Job mit nachgerechnetem Pfad **und
 * demselben Fingerabdruck wie der Beleg** (Review Spec 22, L1). Ein Job, dessen
 * Datei nicht die geprueft-gespeicherte ist, ist keine Quelle — auch wenn er
 * am Beleg haengt. Der Lauf hasht die geladenen Bytes zusaetzlich nach.
 */
export function sourceOf(row: Pick<ExportRow, "import_jobs" | "file_sha256">) {
  if (!row.file_sha256) return null;
  const job = row.import_jobs.find(
    (j) =>
      j.kind === "incoming_invoice" &&
      (j.file_type === "xml" || j.file_type === "pdf") &&
      j.file_sha256 === row.file_sha256 &&
      isExpectedSourcePath(j),
  );
  return job
    ? { path: job.source_path as string, extension: job.file_type as "xml" | "pdf", sha256: row.file_sha256 }
    : null;
}

function toInput(row: ExportRow): BookingInput {
  const breakdown = breakdownSchema.safeParse(row.tax_breakdown ?? []);
  const charges = allowanceChargesSchema.safeParse(row.document_allowance_charges ?? []);
  const supplierAccounts = one(row.suppliers?.supplier_accounts);
  const override = one(row.incoming_invoice_accounts);

  return {
    invoiceId: row.id,
    documentId: row.datev_document_id,
    documentType: row.document_type,
    issueDate: row.issue_date,
    externalNumber: row.external_number,
    // Review Spec 17 (S1): der Name, wie er auf dem Beleg steht. Der Stammsatz
    // nur fuer Altbelege ohne Snapshot.
    supplierName: row.supplier_name ?? row.suppliers?.name ?? null,
    grandTotal: row.grand_total,
    // Eine unlesbare Aufschluesselung (oder unlesbare Belegnachlaesse, die die
    // Gruppenbasis veraendern) wird zur leeren — der Beleg faellt dann mit
    // `tax_breakdown_incomplete` heraus, statt geraten zu werden.
    taxBreakdown: breakdown.success && charges.success
      ? breakdown.data.map((g) => ({ category: g.category, rate: g.rate, basisAmount: g.basisAmount }))
      : [],
    lines: [...row.incoming_invoice_lines]
      .sort((a, b) => a.position - b.position)
      .map((line) => ({
        taxRate: line.tax_rate,
        lineNet: line.line_net,
        quantity: line.quantity,
        unitPrice: line.unit_price,
        priceBaseQuantity: line.price_base_quantity,
        allowanceTotal: line.allowance_total,
        chargeTotal: line.charge_total,
      })),
    allowanceCharges: charges.success
      ? charges.data.map((ac) => ({ kind: ac.kind, amount: ac.amount, rate: ac.rate }))
      : [],
    creditorAccount: override?.creditor_account ?? supplierAccounts?.creditor_account ?? null,
    expenseAccount: override?.expense_account ?? supplierAccounts?.expense_account ?? null,
    hasSource: sourceOf(row) !== null,
  };
}

export type ExportCandidate = {
  input: BookingInput;
  source: { path: string; extension: "xml" | "pdf"; sha256: string } | null;
};

/**
 * Alle freigegebenen Belege des Mandanten (oder die Auswahl `ids`), als
 * Eingabe fuer `previewExport`. Die Auswahl wird **nach** dem Laden gefiltert,
 * nicht per `in(id, …)` — viele IDs sprengen die URL (Spec 20).
 */
export async function loadExportCandidates(
  supabase: Supabase,
  organizationId: string,
  ids?: readonly string[],
): Promise<ExportCandidate[] | null> {
  const { data, error } = await supabase
    .from("incoming_invoices")
    .select(EXPORT_COLUMNS)
    .eq("organization_id", organizationId)
    .eq("status", "approved")
    .is("incoming_invoice_manual_bookings", null)
    .order("issue_date", { ascending: true })
    .order("id", { ascending: true })
    .limit(MAX_CANDIDATE_SCAN);
  if (error) return null;

  const wanted = ids ? new Set(ids) : null;
  return (data as unknown as ExportRow[])
    .filter((row) => !wanted || wanted.has(row.id))
    .map((row) => ({ input: toInput(row), source: sourceOf(row) }));
}

export type DatevExportRun = {
  id: string;
  createdAt: string;
  itemCount: number;
  grossTotal: string;
  formatVersion: string;
};

export async function listDatevExports(organizationId: string): Promise<DatevExportRun[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("datev_exports")
    .select("id, created_at, item_count, gross_total::text, format_version")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false })
    .limit(50);
  return (data ?? []).map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    itemCount: row.item_count,
    grossTotal: row.gross_total,
    formatVersion: row.format_version,
  }));
}

/** Kontierung eines Belegs fuer die Detailansicht. */
export async function getInvoiceAccounts(invoiceId: string, organizationId: string) {
  const supabase = await createClient();
  const { data } = await supabase
    .from("incoming_invoices")
    .select(
      "id, status, supplier_id, suppliers(name, supplier_accounts(creditor_account, expense_account)), incoming_invoice_accounts(creditor_account, expense_account)",
    )
    .eq("id", invoiceId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!data) return null;

  const row = data as unknown as {
    id: string;
    status: string;
    supplier_id: string | null;
    suppliers: ExportRow["suppliers"];
    incoming_invoice_accounts: ExportRow["incoming_invoice_accounts"];
  };
  const supplierAccounts = one(row.suppliers?.supplier_accounts);
  const override = one(row.incoming_invoice_accounts);

  // Review Spec 22 (L3): Fuer einen exportierten Beleg gilt die Aufzeichnung
  // des Laufs, nicht der heutige Lieferanten-Standard (der ist absichtlich
  // nicht eingefroren — er gilt fuer kuenftige Belege).
  let exported: { creditorAccount: string; expenseAccount: string; exportId: string } | null = null;
  if (row.status === "exported") {
    const { data: item } = await supabase
      .from("datev_export_items")
      .select("creditor_account, expense_account, export_id")
      .eq("incoming_invoice_id", invoiceId)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (item) {
      exported = { creditorAccount: item.creditor_account, expenseAccount: item.expense_account, exportId: item.export_id };
    }
  }

  const { data: booking } = await supabase
    .from("incoming_invoice_manual_bookings")
    .select("reason, note, booked_at")
    .eq("incoming_invoice_id", invoiceId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  return {
    manualBooking: booking ? { reason: booking.reason, note: booking.note, bookedAt: booking.booked_at } : null,
    exported,
    status: row.status,
    supplierId: row.supplier_id,
    supplierName: row.suppliers?.name ?? null,
    supplierDefault: supplierAccounts
      ? { creditorAccount: supplierAccounts.creditor_account, expenseAccount: supplierAccounts.expense_account }
      : null,
    override: override
      ? { creditorAccount: override.creditor_account, expenseAccount: override.expense_account }
      : null,
  };
}
