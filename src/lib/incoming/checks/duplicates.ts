import type { CheckFinding, DuplicateCandidate } from "@/lib/incoming/checks/types";
import type { IncomingStatus } from "@/lib/incoming/schema";
import { toDecimal } from "@/lib/invoice/money";

/**
 * Duplikatpruefung, Ebenen 2 und 3 (Spec 20). Ebene 1 — dieselbe Datei — haelt
 * der Unique-Index auf `file_sha256` aus Spec 17 schon beim Upload ab.
 *
 * ## Ebene 2: derselbe Beleg (`error`)
 *
 * Gleicher `supplier_key` und gleiche `external_number_normalized`. Als
 * **Erstbeleg** gilt der Kandidat, der den Platz im Unique-Partial-Index
 * schon haelt: nicht abgelehnt, selbst kein Duplikat und bereits geprueft.
 * Genau dieselbe Bedingung steht im Index-Praedikat
 * (`incoming_invoices_business_key_uq`) — die Funktion sagt voraus, was die
 * Datenbank ohnehin erzwingt. Verliert der Beleg trotzdem einen Wettlauf,
 * faengt `apply_incoming_checks` den Konflikt und markiert ihn nachtraeglich.
 *
 * ## Ebene 3: Verdacht (`warning`)
 *
 * Gleicher Lieferant, gleicher ausgewiesener Bruttobetrag, Rechnungsdatum
 * innerhalb von ±30 Tagen, aber eine andere Nummer — typisch eine
 * Zahlungserinnerung, die als neue Rechnung erfasst wurde. Keine Sperre,
 * aber quittierungspflichtig.
 *
 * ## Ebene 3b: Verdacht ueber Lieferantengrenzen (`warning`, Review Spec 20, G2)
 *
 * Gleiche Nummer und gleicher Bruttobetrag, aber ein anderer
 * `supplier_key` — derselbe Beleg, dessen Lieferant einmal ueber die
 * USt-IdNr. und einmal ueber ein schwaecheres Merkmal erkannt wurde.
 */

/** Statuswerte, mit denen ein Beleg den fachlichen Schluessel belegt. */
export const BUSINESS_KEY_HOLDING_STATUSES: ReadonlySet<IncomingStatus> = new Set<IncomingStatus>([
  "checked",
  "needs_review",
  "approved",
  "exported",
]);

/** Spec 20: „Rechnungsdatum ± 30 Tage". */
export const SUSPICION_WINDOW_DAYS = 30;

/**
 * ISO-Datum um `days` Tage verschieben (UTC, ohne Uhrzeit) — fuer die
 * Eingrenzung der Kandidaten auf das Zeitfenster (Review Spec 20, G3).
 */
export function shiftIsoDate(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Abstand zweier ISO-Daten in Tagen. UTC, damit keine Zeitumstellung mitzaehlt. */
function daysBetween(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS;
}

export type DuplicateSubject = {
  supplierKey: string | null;
  externalNumberNormalized: string | null;
  issueDate: string | null;
  grandTotal: string | null;
};

export type DuplicateResult = {
  findings: CheckFinding[];
  /** Der Erstbeleg, wenn dieser Beleg ein fachliches Duplikat ist. */
  duplicateOfId: string | null;
};

export function checkDuplicates(
  subject: DuplicateSubject,
  candidates: readonly DuplicateCandidate[],
): DuplicateResult {
  const findings: CheckFinding[] = [];

  if (!subject.supplierKey || !subject.externalNumberNormalized) {
    // Spec 20: nicht still ueberspringen, sondern sagen, dass es nicht ging.
    // Die fehlende Angabe selbst meldet die Pflichtangabenpruefung.
    findings.push({
      type: "duplicate",
      severity: "info",
      code: "duplicate_check_not_possible",
      fieldPath: subject.supplierKey ? "externalNumber" : "supplier",
      legalBasis: null,
      relatedInvoiceId: null,
    });
    return { findings, duplicateOfId: null };
  }

  const sameSupplier = candidates.filter(
    (candidate) => candidate.status !== "rejected" && candidate.supplierKey === subject.supplierKey,
  );

  // --- Ebene 2 --------------------------------------------------------------
  // Sortiert nach id, damit die Antwort bei (theoretisch) mehreren Haltern
  // nicht von der Reihenfolge der Abfrage abhaengt.
  const original = sameSupplier
    .filter(
      (candidate) =>
        candidate.externalNumberNormalized === subject.externalNumberNormalized &&
        candidate.duplicateOfId === null &&
        BUSINESS_KEY_HOLDING_STATUSES.has(candidate.status),
    )
    .sort((a, b) => a.id.localeCompare(b.id))[0];

  if (original) {
    findings.push({
      type: "duplicate",
      severity: "error",
      code: "duplicate_external_number",
      fieldPath: "externalNumber",
      legalBasis: null,
      relatedInvoiceId: original.id,
    });
  }

  // --- Ebene 3 --------------------------------------------------------------
  if (subject.issueDate !== null && subject.grandTotal !== null) {
    const gross = toDecimal(subject.grandTotal);
    const issueDate = subject.issueDate;

    const suspects = sameSupplier
      .filter(
        (candidate) =>
          candidate.externalNumberNormalized !== subject.externalNumberNormalized &&
          candidate.issueDate !== null &&
          candidate.grandTotal !== null &&
          toDecimal(candidate.grandTotal).equals(gross) &&
          daysBetween(candidate.issueDate, issueDate) <= SUSPICION_WINDOW_DAYS,
      )
      .sort((a, b) => a.id.localeCompare(b.id));

    for (const suspect of suspects) {
      findings.push({
        type: "duplicate",
        severity: "warning",
        code: "duplicate_suspected",
        fieldPath: null,
        legalBasis: null,
        relatedInvoiceId: suspect.id,
      });
    }
  }

  // --- Ebene 3b (Review Spec 20, G2) ----------------------------------------
  // Derselbe Beleg kann mit verschiedenen Lieferantenschluesseln ankommen:
  // einmal als XRechnung mit USt-IdNr., einmal als PDF, aus dem nur die
  // Steuernummer gelesen wurde. Dann greifen Ebene 2 und 3 nicht. Gleiche
  // Nummer **und** gleicher Bruttobetrag bei anderem Schluessel ist deshalb
  // ein Verdacht — kein Fehler, weil zwei Lieferanten dieselbe Nummer
  // vergeben koennen.
  if (subject.grandTotal !== null) {
    const gross = toDecimal(subject.grandTotal);

    const crossSupplier = candidates
      .filter(
        (candidate) =>
          candidate.status !== "rejected" &&
          candidate.supplierKey !== subject.supplierKey &&
          candidate.externalNumberNormalized === subject.externalNumberNormalized &&
          candidate.grandTotal !== null &&
          toDecimal(candidate.grandTotal).equals(gross),
      )
      .sort((a, b) => a.id.localeCompare(b.id));

    for (const suspect of crossSupplier) {
      findings.push({
        type: "duplicate",
        severity: "warning",
        code: "duplicate_suspected_cross_supplier",
        fieldPath: "supplier",
        legalBasis: null,
        relatedInvoiceId: suspect.id,
      });
    }
  }

  return { findings, duplicateOfId: original?.id ?? null };
}
