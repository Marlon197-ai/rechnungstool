import type { CheckFinding } from "@/lib/incoming/checks/types";
import type { IncomingInvoice } from "@/lib/incoming/schema";

/**
 * Abgleich Beleg ↔ Lieferanten-Stammsatz (Review Spec 17, S1).
 *
 * Der Stammsatz entsteht beim ersten Beleg eines Lieferanten und wird danach
 * nicht ueberschrieben. Weicht die Bankverbindung einer spaeteren Rechnung
 * davon ab, ist das das klassische Muster einer Zahlungsumleitung — kein
 * Fehler der Rechnung, aber ein Grund hinzusehen: eine **Warnung**, die vor
 * der Freigabe quittiert werden muss.
 *
 * Verglichen wird die IBAN ohne Leerzeichen und ohne Gross-/Kleinschreibung.
 * Fehlt sie auf einer Seite, gibt es nichts zu vergleichen.
 */
export function checkSupplierMaster(invoice: IncomingInvoice, masterIban: string | null): CheckFinding[] {
  const documentIban = normalizeIban(invoice.supplier.iban);
  const knownIban = normalizeIban(masterIban);
  if (!documentIban || !knownIban || documentIban === knownIban) return [];

  return [
    {
      type: "supplier_mismatch",
      severity: "warning",
      code: "supplier_iban_changed",
      fieldPath: "supplier.iban",
      legalBasis: null,
      relatedInvoiceId: null,
    },
  ];
}

function normalizeIban(value: string | null): string {
  return value?.replace(/\s+/g, "").toUpperCase() ?? "";
}
