import type { CheckFinding, OtherSupplier } from "@/lib/incoming/checks/types";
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

  return [supplierWarning("supplier_iban_changed", "supplier.iban")];
}

/**
 * Zahlungsumleitung ueber einen **neuen** Lieferanten (Security-Review
 * 06.11.2026, M4).
 *
 * `checkSupplierMaster` greift nur gegen einen bestehenden Stammsatz. Eine
 * gefaelschte Rechnung mit leicht abweichender USt-IdNr. oder einem
 * Namenszusatz erzeugt aber einen neuen `supplier_key` — und damit einen
 * frischen Stammsatz mit genau der IBAN des Belegs. Drei Warnungen schliessen
 * das, alle quittierpflichtig (die Freigabe-Sperre steht in der Datenbank):
 *
 *  - `supplier_bank_unconfirmed` — mit dieser IBAN wurde fuer diesen
 *    Lieferanten noch **kein** Beleg freigegeben (Entscheidung 07.11.2026:
 *    bestaetigt ist eine IBAN erst nach der ersten Freigabe; zwei gleichzeitig
 *    hochgeladene Belege bestaetigen sich nicht gegenseitig). Entfaellt, wenn
 *    schon `supplier_iban_changed` dasselbe sagt.
 *  - `supplier_iban_other_supplier` — dieselbe IBAN steht bei einem Lieferanten
 *    mit anderem Schluessel.
 *  - `supplier_name_similar` — ein anderer Lieferant traegt denselben
 *    Kernnamen (ohne Rechtsform, Satzzeichen, Leerraum). Bewusst ohne
 *    Unscharf-Suche: deterministisch und ohne Fehlalarm-Rauschen.
 *
 * Kein Befund nennt den anderen Lieferanten — Befunde tragen keinen
 * Dokumentinhalt (`types.ts`).
 */
export function checkSupplierIdentity(
  invoice: IncomingInvoice,
  context: {
    supplierKey: string | null;
    masterIban: string | null;
    confirmedIbans: readonly string[];
    otherSuppliers: readonly OtherSupplier[];
  },
): CheckFinding[] {
  const findings: CheckFinding[] = [];
  const documentIban = normalizeIban(invoice.supplier.iban);

  if (documentIban) {
    const changed = checkSupplierMaster(invoice, context.masterIban).length > 0;
    const confirmed = context.confirmedIbans.some((iban) => normalizeIban(iban) === documentIban);
    if (!changed && !confirmed) findings.push(supplierWarning("supplier_bank_unconfirmed", "supplier.iban"));

    const shared = context.otherSuppliers.some(
      (other) => other.supplierKey !== context.supplierKey && normalizeIban(other.iban) === documentIban,
    );
    if (shared) findings.push(supplierWarning("supplier_iban_other_supplier", "supplier.iban"));
  }

  const core = supplierCoreName(invoice.supplier.name);
  if (core) {
    const similar = context.otherSuppliers.some(
      (other) => other.supplierKey !== context.supplierKey && supplierCoreName(other.name) === core,
    );
    if (similar) findings.push(supplierWarning("supplier_name_similar", "supplier.name"));
  }

  return findings;
}

/**
 * Rechtsformen und Zusaetze, die eine Firmierung nicht unterscheiden. Laengere
 * zuerst, damit „GmbH & Co. KG“ nicht als „GmbH“ plus Rest endet. Verglichen
 * wird nach dem Entfernen von Satzzeichen, daher ohne Punkte geschrieben.
 */
const LEGAL_FORMS = [
  "GMBH CO KGAA",
  "GMBH CO KG",
  "GMBH CO OHG",
  "UG HAFTUNGSBESCHRAENKT",
  "UG HAFTUNGSBESCHRÄNKT",
  "AG CO KG",
  "SE CO KG",
  // Mit Punkten geschrieben („e.K.“, „S.p.A.“) zerfallen sie in Einzelbuchstaben.
  "S P A",
  "S R L",
  "S A S",
  "E KFR",
  "E KFM",
  "E K",
  "E V",
  "E G",
  "B V",
  "N V",
  "S A",
  "GMBH",
  "MBH",
  "KGAA",
  "AG",
  "SE",
  "KG",
  "OHG",
  "GBR",
  "UG",
  "EK",
  "EKFR",
  "EKFM",
  "EV",
  "EG",
  "LTD",
  "LLC",
  "INC",
  "BV",
  "NV",
  "SARL",
  "SAS",
  "SA",
  "SRL",
  "SPA",
] as const;

/**
 * Kernname einer Firmierung: Grossbuchstaben, „&“/„und“ und Satzzeichen
 * entfernt, Rechtsformen am Ende abgetrennt, Leerraum gefaltet. Leer, wenn
 * nichts Unterscheidendes uebrig bleibt — dann wird nicht verglichen.
 */
export function supplierCoreName(name: string | null): string {
  let words = (name ?? "")
    .toUpperCase()
    .normalize("NFC")
    .replace(/[&+]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter((w) => w !== "" && w !== "UND");

  // Rechtsformen nur am Ende abschneiden — „AG“ mitten im Namen bleibt.
  let stripped = true;
  while (stripped && words.length > 1) {
    stripped = false;
    for (const form of LEGAL_FORMS) {
      const parts = form.split(" ");
      if (parts.length < words.length && parts.every((p, i) => words[words.length - parts.length + i] === p)) {
        words = words.slice(0, words.length - parts.length);
        stripped = true;
        break;
      }
    }
  }

  return words.join(" ");
}

function supplierWarning(code: string, fieldPath: string): CheckFinding {
  return {
    type: "supplier_mismatch",
    severity: "warning",
    code,
    fieldPath,
    legalBasis: null,
    relatedInvoiceId: null,
  };
}

function normalizeIban(value: string | null): string {
  return value?.replace(/\s+/g, "").toUpperCase() ?? "";
}
