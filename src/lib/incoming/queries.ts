import { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/supabase/types";
import { WAITING_STATUSES, type IncomingListFilter } from "@/lib/incoming/filter";

/**
 * Lesende Abfragen der Eingangsseite (Spec 18). Jede filtert zusaetzlich zur
 * RLS explizit auf den Mandanten (Defense in Depth, wie `active-org.ts`).
 * Ein Fehler der Abfrage wird geworfen und landet in der Fehlergrenze — eine
 * leere Liste wuerde „nichts eingegangen" behaupten.
 */

export type IncomingListRow = {
  id: string;
  status: Tables<"incoming_invoices">["status"];
  supplierName: string | null;
  externalNumber: string | null;
  issueDate: string | null;
  grandTotal: number | null;
  findingCount: number;
  errorCount: number;
  /** Aus dem überwachten Ordner des Workers eingegangen (Spec 25). */
  fromFolder: boolean;
};

export async function listIncomingInvoices(
  organizationId: string,
  filter: IncomingListFilter = { status: null, withErrors: false, waiting: false },
): Promise<IncomingListRow[]> {
  const supabase = await createClient();

  // „Hat Fehlerbefunde" ueber ein zweites Embed derselben Beziehung unter
  // eigenem Namen (`errors`, `!inner`): Es filtert die Zeilen, ohne die
  // eingebettete Befundliste fuer die Zaehlung zu beschneiden. Ein `!inner`
  // auf dem ersten Embed zaehlte nur noch die Fehler.
  const findings = "incoming_invoice_findings!incoming_invoice_findings_incoming_invoice_id_organization_fkey";
  const columns = `id, status, external_number, issue_date, document_grand_total, received_at, supplier_name, suppliers(name), findings:${findings}(severity)`;

  let query = filter.withErrors
    ? supabase
        .from("incoming_invoices")
        .select(`${columns}, errors:${findings}!inner(severity)`)
        .eq("errors.severity", "error")
    : supabase.from("incoming_invoices").select(columns);

  query = query.eq("organization_id", organizationId);
  if (filter.status) query = query.eq("status", filter.status);
  if (filter.waiting) query = query.in("status", [...WAITING_STATUSES]);

  const { data, error } = await query.order("received_at", { ascending: false }).limit(100);

  if (error) throw new Error("Eingangsbelege konnten nicht geladen werden.");

  // Herkunft aus dem Job des Belegs (Spec 25); eine eigene Abfrage statt Embed.
  const ids = (data ?? []).map((row) => row.id);
  const { data: folderJobs, error: folderError } =
    ids.length === 0
      ? { data: [], error: null }
      : await supabase
          .from("import_jobs")
          .select("incoming_invoice_id")
          .eq("organization_id", organizationId)
          .eq("kind", "incoming_invoice")
          .eq("origin", "folder")
          .in("incoming_invoice_id", ids);
  if (folderError) throw new Error("Eingangsbelege konnten nicht geladen werden.");
  const fromFolder = new Set((folderJobs ?? []).map((job) => job.incoming_invoice_id));

  return (data ?? []).map((row) => ({
    id: row.id,
    status: row.status,
    supplierName: row.supplier_name ?? row.suppliers?.name ?? null,
    externalNumber: row.external_number,
    issueDate: row.issue_date,
    grandTotal: row.document_grand_total,
    findingCount: row.findings.length,
    errorCount: row.findings.filter((finding) => finding.severity === "error").length,
    fromFolder: fromFolder.has(row.id),
  }));
}

/** Belege, die auf die Prüfung durch den Menschen warten (Dashboard-Zähler, Spec 25). */
export async function countIncomingWaiting(organizationId: string): Promise<number> {
  const supabase = await createClient();
  const { count, error } = await supabase
    .from("incoming_invoices")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .in("status", [...WAITING_STATUSES]);
  if (error) throw new Error("Eingangsbelege konnten nicht gezählt werden.");
  return count ?? 0;
}

/** Uploads, aus denen (noch) kein Beleg geworden ist — laufend oder gescheitert. */
export async function listOpenIncomingUploads(organizationId: string) {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("import_jobs")
    .select("id, status, original_filename, error_text, error_code, created_at, worker_route")
    .eq("organization_id", organizationId)
    .eq("kind", "incoming_invoice")
    .is("incoming_invoice_id", null)
    .order("created_at", { ascending: false })
    .limit(20);

  if (error) throw new Error("Uploads konnten nicht geladen werden.");
  return data ?? [];
}

export type IncomingDetail = Tables<"incoming_invoices"> & {
  supplier: Tables<"suppliers"> | null;
  lines: Tables<"incoming_invoice_lines">[];
  findings: Tables<"incoming_invoice_findings">[];
};

export async function getIncomingInvoice(
  id: string,
  organizationId: string,
): Promise<IncomingDetail | null> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("incoming_invoices")
    .select("*, suppliers(*), incoming_invoice_lines(*), incoming_invoice_findings!incoming_invoice_findings_incoming_invoice_id_organization_fkey(*)")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (error) throw new Error("Der Eingangsbeleg konnte nicht geladen werden.");
  if (!data) return null;

  const { suppliers, incoming_invoice_lines, incoming_invoice_findings, ...invoice } = data;

  return {
    ...invoice,
    supplier: suppliers,
    lines: [...incoming_invoice_lines].sort((a, b) => a.position - b.position),
    findings: incoming_invoice_findings,
  };
}
