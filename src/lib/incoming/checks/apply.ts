import type { createClient } from "@/lib/supabase/server";
import { GateSecretMissingError, incomingChecksGateToken } from "@/lib/invoice/gate";
import { applyPurchaseOrderMatch } from "@/lib/incoming/checks/po";
import { runIncomingChecks } from "@/lib/incoming/checks/run";
import type { DuplicateCandidate } from "@/lib/incoming/checks/types";
import { normalizeExternalNumber, supplierKey, type IncomingInvoice, type IncomingStatus } from "@/lib/incoming/schema";
import { shiftIsoDate, SUSPICION_WINDOW_DAYS } from "@/lib/incoming/checks/duplicates";

/**
 * Die Pruefstufe ausfuehren und speichern (Spec 20).
 *
 * `runIncomingChecks` ist rein; hier wird der Kontext geladen (eigene
 * Firmierung, Duplikat-Kandidaten) und das Ergebnis ueber
 * `apply_incoming_checks` geschrieben. Den Status leitet die Datenbank ab —
 * aus **allen** Befunden, auch denen der KoSIT-Pruefung (Spec 18) und des
 * Bestellabgleichs (Spec 21).
 *
 * **Welcher Beleg geprueft wird.** Der Aufrufer reicht das `IncomingInvoice`
 * herein. Fuer die deterministischen Quellen (XRechnung, ZUGFeRD) ist das der
 * frisch aus der Quelldatei gelesene Beleg: Die Lieferanten-Stammsaetze werden
 * beim ersten Beleg angelegt und danach nicht ueberschrieben (Spec 18) — eine
 * Pruefung gegen die DB-Zeilen saehe die Anschrift des Stammsatzes, nicht die
 * des Dokuments. Spec 19 reicht fuer korrigierte LLM-Belege dann das
 * korrigierte Objekt herein.
 */

type Supabase = Awaited<ReturnType<typeof createClient>>;

/**
 * Obergrenze nach der fachlichen Eingrenzung (gleiche Nummer oder ± 30 Tage
 * desselben Lieferanten). Sie greift nur bei einem Lieferanten mit mehr als
 * 500 Belegen in zwei Monaten — und dann sind die neuesten die relevanten.
 */
const MAX_DUPLICATE_CANDIDATES = 500;

/**
 * Obergrenze fuer den Lieferanten-Abgleich (M4). Der Mandant vergleicht gegen
 * alle anderen Stammsaetze; 5000 Lieferanten sind fuer die Zielgruppe weit
 * mehr als real — darueber faellt der Verdacht „gleiche IBAN / gleicher
 * Name“ fuer die aeltesten Stammsaetze still aus (siehe backlog).
 */
const MAX_OTHER_SUPPLIERS = 5000;


export type ApplyChecksOutcome =
  | { ok: true; status: IncomingStatus }
  | { ok: false; code: string; error: string };

export async function applyIncomingChecks(
  supabase: Supabase,
  invoiceId: string,
  organizationId: string,
  invoice: IncomingInvoice,
): Promise<ApplyChecksOutcome> {
  let token: string;
  try {
    token = incomingChecksGateToken();
  } catch (error: unknown) {
    if (error instanceof GateSecretMissingError) return { ok: false, code: "gate_secret_missing", error: error.message };
    throw error;
  }

  // Spec 21: Bestellabgleich zuerst — seine `po_mismatch`-Befunde muessen
  // stehen, wenn `apply_incoming_checks` den Status aus allen Befunden ableitet.
  const po = await applyPurchaseOrderMatch(supabase, invoiceId, organizationId, invoice, token);
  if (!po.ok) return po;

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("legal_name")
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (profileError) {
    return { ok: false, code: "profile_unavailable", error: "Die Stammdaten ließen sich nicht laden." };
  }

  const key = supplierKey(invoice.supplier);
  const normalized = invoice.externalNumber ? normalizeExternalNumber(invoice.externalNumber) : "";

  // Review Spec 20 (G3): Kandidaten **fachlich** eingrenzen statt pauschal 500
  // Belege des Lieferanten in beliebiger Reihenfolge — dabei konnte ein echter
  // Verdacht herausfallen. Gebraucht werden genau die Belege mit derselben
  // Nummer (Ebene 2) und die im Zeitfenster der Ebene 3. Beide Werte sind
  // fuer den Filter unbedenklich: die Nummer ist `[0-9A-Z]*`, das Datum ISO.
  const filters: string[] = [];
  if (normalized !== "") filters.push(`external_number_normalized.eq.${normalized}`);
  if (invoice.issueDate) {
    filters.push(
      `and(issue_date.gte.${shiftIsoDate(invoice.issueDate, -SUSPICION_WINDOW_DAYS)},issue_date.lte.${shiftIsoDate(invoice.issueDate, SUSPICION_WINDOW_DAYS)})`,
    );
  }

  const { data: others, error: candidatesError } =
    filters.length === 0
      ? { data: [], error: null }
      : await supabase
          .from("incoming_invoices")
          // Betraege als Text: Der Duplikat-Verdacht vergleicht Bruttobetraege, und
          // ein JS-`number` dazwischen waere ein Float-Vergleich (rules/invoicing.md).
          .select("id, status, supplier_key, external_number_normalized, issue_date, grand_total:document_grand_total::text, duplicate_of_id")
          .eq("organization_id", organizationId)
          .eq("supplier_key", key)
          .neq("id", invoiceId)
          .or(filters.join(","))
          .order("issue_date", { ascending: false })
          .limit(MAX_DUPLICATE_CANDIDATES);

  if (candidatesError) {
    return { ok: false, code: "candidates_unavailable", error: "Die Duplikatprüfung ließ sich nicht vorbereiten." };
  }

  // Review Spec 20 (G2), Ebene 3b: dieselbe Nummer bei **anderen**
  // Lieferantenschluesseln. Eng gefasst — nur die Nummer, kein Zeitfenster —,
  // damit die Abfrage auch bei vielen Lieferanten klein bleibt.
  const { data: crossSupplier, error: crossError } =
    normalized === ""
      ? { data: [], error: null }
      : await supabase
          .from("incoming_invoices")
          .select("id, status, supplier_key, external_number_normalized, issue_date, grand_total:document_grand_total::text, duplicate_of_id")
          .eq("organization_id", organizationId)
          .eq("external_number_normalized", normalized)
          .neq("supplier_key", key)
          .neq("id", invoiceId)
          .order("id", { ascending: true })
          .limit(MAX_DUPLICATE_CANDIDATES);

  if (crossError) {
    return { ok: false, code: "candidates_unavailable", error: "Die Duplikatprüfung ließ sich nicht vorbereiten." };
  }

  const candidates: DuplicateCandidate[] = [...(others ?? []), ...(crossSupplier ?? [])].map((row) => ({
    id: row.id,
    status: row.status,
    supplierKey: row.supplier_key,
    externalNumberNormalized: row.external_number_normalized,
    issueDate: row.issue_date,
    grandTotal: row.grand_total,
    duplicateOfId: row.duplicate_of_id,
  }));

  // Review Spec 17 (S1): Bankverbindung des Stammsatzes fuer den Abgleich.
  const { data: master, error: masterError } = await supabase
    .from("suppliers")
    .select("iban")
    .eq("organization_id", organizationId)
    .eq("supplier_key", key)
    .maybeSingle();

  if (masterError) {
    return { ok: false, code: "supplier_unavailable", error: "Der Lieferanten-Stammsatz ließ sich nicht laden." };
  }

  // Security-Review M4: Ist diese IBAN fuer diesen Lieferanten schon einmal
  // freigegeben worden? Nur `approved`/`exported` zaehlen — ein offener oder
  // abgelehnter Beleg bestaetigt nichts, auch kein gleichzeitig hochgeladener.
  const { data: confirmed, error: confirmedError } = await supabase
    .from("incoming_invoices")
    .select("supplier_iban")
    .eq("organization_id", organizationId)
    .eq("supplier_key", key)
    .neq("id", invoiceId)
    .in("status", ["approved", "exported"])
    .not("supplier_iban", "is", null)
    .limit(MAX_DUPLICATE_CANDIDATES);

  // Security-Review M4: die anderen Stammsaetze — gleiche IBAN oder gleicher
  // Kernname unter anderem Schluessel ist ein Verdacht auf Zahlungsumleitung.
  const { data: otherSuppliers, error: otherError } = await supabase
    .from("suppliers")
    .select("supplier_key, name, iban")
    .eq("organization_id", organizationId)
    .neq("supplier_key", key)
    .order("created_at", { ascending: false })
    .limit(MAX_OTHER_SUPPLIERS);

  if (confirmedError || otherError) {
    return { ok: false, code: "supplier_unavailable", error: "Der Lieferanten-Abgleich ließ sich nicht vorbereiten." };
  }

  const result = runIncomingChecks(invoice, {
    ownCompanyName: profile?.legal_name ?? null,
    candidates,
    supplierMasterIban: master?.iban ?? null,
    confirmedIbans: (confirmed ?? []).flatMap((row) => (row.supplier_iban ? [row.supplier_iban] : [])),
    otherSuppliers: (otherSuppliers ?? []).map((row) => ({
      supplierKey: row.supplier_key,
      name: row.name,
      iban: row.iban,
    })),
  });

  const { data: status, error } = await supabase.rpc("apply_incoming_checks", {
    p_invoice_id: invoiceId,
    p_findings: result.findings,
    // `null` heisst „kein Duplikat" und muss als SQL-NULL ankommen. Der
    // Typgenerator fuehrt Funktionsargumente nie als nullable; `undefined`
    // liesse den Parameter weg, und die Funktion hat keinen Default.
    p_duplicate_of_id: result.duplicateOfId as string,
    p_gate_token: token,
  });

  if (error || !status) {
    return { ok: false, code: "checks_not_saved", error: "Das Prüfergebnis konnte nicht gespeichert werden." };
  }

  return { ok: true, status };
}
