import { checkCalculation } from "@/lib/incoming/checks/calc";
import { checkDuplicates } from "@/lib/incoming/checks/duplicates";
import { checkMandatory, isSmallAmountInvoice } from "@/lib/incoming/checks/mandatory";
import { checkSupplierIdentity, checkSupplierMaster } from "@/lib/incoming/checks/supplier";
import type { CheckContext, CheckFinding } from "@/lib/incoming/checks/types";
import {
  normalizeExternalNumber,
  supplierKey,
  type IncomingInvoice,
} from "@/lib/incoming/schema";

/**
 * Die Pruefstufe der Eingangsseite (Spec 20) — eine reine Funktion.
 *
 * `IncomingInvoice` + Kontext (eigene Firmierung, Duplikatkandidaten) →
 * Befunde. Kein DB-Zugriff, keine Uhr, kein Zufall: Gleiche Eingabe ergibt
 * gleiche Befunde in gleicher Reihenfolge. Das ist die Voraussetzung dafuer,
 * dass die Persistenz (`apply_incoming_checks`) idempotent ersetzen kann —
 * ein zweiter Lauf ohne Aenderung am Beleg aendert nichts, auch keine
 * Quittierung.
 *
 * Den Status leitet **die Datenbank** ab, nicht diese Funktion: Er haengt auch
 * an Befunden, die andere Stufen geschrieben haben (`validation` aus 18,
 * `po_mismatch` aus 21), und die kennt nur sie vollstaendig.
 */

export type CheckRunResult = {
  findings: CheckFinding[];
  /** Wird als `incoming_invoices.duplicate_of_id` geschrieben. */
  duplicateOfId: string | null;
  supplierKey: string | null;
  externalNumberNormalized: string | null;
  /** Ob die Erleichterungen des § 33 UStDV angewendet wurden — fuer die Anzeige. */
  smallAmount: boolean;
};

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 } as const;

/** Stabile Reihenfolge: nach Schwere, dann Art, Code, Feld, Bezug. */
function compareFindings(a: CheckFinding, b: CheckFinding): number {
  return (
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
    a.type.localeCompare(b.type) ||
    a.code.localeCompare(b.code) ||
    (a.fieldPath ?? "").localeCompare(b.fieldPath ?? "") ||
    (a.relatedInvoiceId ?? "").localeCompare(b.relatedInvoiceId ?? "")
  );
}

export function runIncomingChecks(invoice: IncomingInvoice, context: CheckContext): CheckRunResult {
  const calc = checkCalculation(invoice);
  const smallAmount = isSmallAmountInvoice(invoice, calc.grossForThreshold);

  const mandatory = checkMandatory(invoice, {
    ownCompanyName: context.ownCompanyName,
    smallAmount,
  });

  const key = supplierKey(invoice.supplier) || null;
  const number = invoice.externalNumber ? normalizeExternalNumber(invoice.externalNumber) || null : null;

  const duplicates = checkDuplicates(
    {
      supplierKey: key,
      externalNumberNormalized: number,
      issueDate: invoice.issueDate,
      grandTotal: invoice.documentTotals.grandTotal,
    },
    context.candidates,
  );

  return {
    findings: [
      ...calc.findings,
      ...mandatory,
      ...duplicates.findings,
      ...checkSupplierMaster(invoice, context.supplierMasterIban),
      ...checkSupplierIdentity(invoice, {
        supplierKey: key,
        masterIban: context.supplierMasterIban,
        confirmedIbans: context.confirmedIbans,
        otherSuppliers: context.otherSuppliers,
      }),
    ].sort(compareFindings),
    duplicateOfId: duplicates.duplicateOfId,
    supplierKey: key,
    externalNumberNormalized: number,
    smallAmount,
  };
}
