import type { IncomingInvoice } from "@/lib/incoming/schema";
import type { CheckFinding } from "@/lib/incoming/checks/types";
import {
  checkMandatoryFields,
  type MandatoryFieldCode,
  type MandatoryFieldProblem,
  type MandatoryFieldsDraft,
} from "@/lib/invoice/mandatory-fields";
import { decimal, toDecimal } from "@/lib/invoice/money";

/**
 * Pflichtangaben einer Eingangsrechnung (Spec 20).
 *
 * Der Kern ist `checkMandatoryFields` aus Spec 13 — dieselben Regeln, die das
 * `pdf_only`-Gate der Ausgangsseite durchsetzen, ueber einen Mapper
 * (Lieferant → `seller`, Empfaenger → `buyer`). Ergaenzt wird, was jene
 * Funktion bewusst nicht prueft, weil es dort eine Entscheidung waere: der
 * Leistungszeitpunkt (Nr. 6), Menge und Steuersatz je Position und der
 * Reverse-Charge-Hinweis (§ 14a Abs. 5 UStG).
 *
 * ## Schwere: `warning`, nicht `error`
 *
 * Die App meldet fehlende Angaben und entscheidet nicht (Spec 20, Out of
 * Scope: keine Beratung zum Vorsteuerabzug). Eine fehlende Pflichtangabe
 * blockiert die Freigabe trotzdem — aber nur so lange, bis ein Mensch sie
 * **ausdruecklich quittiert** (`acknowledged_by`). Das ist die Entscheidung,
 * die das Gesetz dem Unternehmer laesst, mit einer Spur, wer sie getroffen hat.
 * Ein `error` dagegen liesse nur Ablehnen zu, und das waere die Beratung, die
 * die App nicht leisten soll (guidelines 029).
 *
 * Quellen, abgerufen am 02.10.2026 von gesetze-im-internet.de:
 * § 14 Abs. 4 Satz 1 Nr. 1–10 UStG, § 14a Abs. 5 UStG, § 33 UStDV.
 */

/**
 * § 33 Satz 1 UStDV: „Eine Rechnung, deren Gesamtbetrag 250 Euro nicht
 * uebersteigt" — also **einschliesslich** 250,00 €.
 */
export const SMALL_AMOUNT_LIMIT = "250.00";

/**
 * § 33 Satz 3 UStDV: Die Erleichterung gilt nicht fuer Leistungen nach
 * §§ 3c, 6a und 13b UStG. Erkennbar sind davon zwei an der Steuerkategorie:
 * `AE` (Steuerschuldnerschaft des Leistungsempfaengers, § 13b) und `K`
 * (innergemeinschaftliche Lieferung, § 6a). § 3c (Fernverkauf) hat keine
 * eigene Kategorie und ist am Beleg nicht erkennbar — fuer einen
 * Unternehmer-Empfaenger auch nicht einschlaegig.
 */
const NOT_SMALL_AMOUNT_CATEGORIES: ReadonlySet<string> = new Set(["AE", "K"]);

const REVERSE_CHARGE_CATEGORY = "AE";

type ProblemMapping = {
  fieldPath: (problem: MandatoryFieldProblem, invoice: IncomingInvoice) => string | null;
  /** Rechtsgrundlage bei einer Kleinbetragsrechnung, `null` = dort nicht verlangt. */
  smallAmountBasis: string | null;
};

const PROBLEM_MAPPING: Record<MandatoryFieldCode, ProblemMapping> = {
  seller_name: { fieldPath: () => "supplier.name", smallAmountBasis: "§ 33 Satz 1 Nr. 1 UStDV" },
  seller_address_line1: {
    fieldPath: () => "supplier.addressLine1",
    smallAmountBasis: "§ 33 Satz 1 Nr. 1 UStDV",
  },
  seller_postal_code: {
    fieldPath: () => "supplier.postalCode",
    smallAmountBasis: "§ 33 Satz 1 Nr. 1 UStDV",
  },
  seller_city: { fieldPath: () => "supplier.city", smallAmountBasis: "§ 33 Satz 1 Nr. 1 UStDV" },
  buyer_name: { fieldPath: () => "buyer.name", smallAmountBasis: null },
  buyer_address_line1: { fieldPath: () => "buyer.addressLine1", smallAmountBasis: null },
  buyer_postal_code: { fieldPath: () => "buyer.postalCode", smallAmountBasis: null },
  buyer_city: { fieldPath: () => "buyer.city", smallAmountBasis: null },
  seller_tax_id: { fieldPath: () => "supplier.vatId", smallAmountBasis: null },
  issue_date: { fieldPath: () => "issueDate", smallAmountBasis: "§ 33 Satz 1 Nr. 2 UStDV" },
  invoice_number: { fieldPath: () => "externalNumber", smallAmountBasis: null },
  line_description: {
    fieldPath: (problem) => `lines.${problem.lineIndex ?? 0}.description`,
    smallAmountBasis: "§ 33 Satz 1 Nr. 3 UStDV",
  },
  tax_breakdown: { fieldPath: () => "taxBreakdown", smallAmountBasis: null },
  exemption_note: {
    fieldPath: (problem, invoice) => {
      const index = invoice.taxBreakdown.findIndex(
        (group) => group.category === problem.taxCategory,
      );
      return index >= 0 ? `taxBreakdown.${index}.exemptionReason` : "taxBreakdown";
    },
    smallAmountBasis: "§ 33 Satz 1 Nr. 4 UStDV",
  },
};

function blank(value: string | null): boolean {
  return value === null || value.trim() === "";
}

function warning(code: string, fieldPath: string | null, legalBasis: string): CheckFinding {
  return {
    type: "missing_field",
    severity: "warning",
    code,
    fieldPath,
    legalBasis,
    relatedInvoiceId: null,
  };
}

/** Alle Steuerkategorien, die irgendwo am Beleg vorkommen. */
function categoriesOf(invoice: IncomingInvoice): Set<string> {
  const categories = new Set<string>();
  for (const line of invoice.lines) if (line.taxCategory) categories.add(line.taxCategory);
  for (const group of invoice.taxBreakdown) categories.add(group.category);
  for (const ac of invoice.documentAllowanceCharges) if (ac.category) categories.add(ac.category);
  return categories;
}

/**
 * Kleinbetragsrechnung nach § 33 UStDV?
 *
 * `gross` ist der ausgewiesene Bruttobetrag, sonst der nachgerechnete
 * (`checkCalculation`). Ohne Bruttobetrag gilt die volle Pflicht — die
 * Erleichterung ist eine Ausnahme und wird nicht unterstellt.
 */
export function isSmallAmountInvoice(invoice: IncomingInvoice, gross: string | null): boolean {
  if (gross === null) return false;
  if (toDecimal(gross).abs().greaterThan(decimal(SMALL_AMOUNT_LIMIT))) return false;

  const categories = categoriesOf(invoice);
  return ![...NOT_SMALL_AMOUNT_CATEGORIES].some((category) => categories.has(category));
}

/** Mapper `IncomingInvoice` → `MandatoryFieldsDraft` (Spec 20, Task 2). */
export function toMandatoryFieldsDraft(invoice: IncomingInvoice): MandatoryFieldsDraft {
  return {
    seller: {
      legalName: invoice.supplier.name,
      addressLine1: invoice.supplier.addressLine1,
      postalCode: invoice.supplier.postalCode,
      city: invoice.supplier.city,
      taxNumber: invoice.supplier.taxNumber,
      vatId: invoice.supplier.vatId,
    },
    buyer: {
      // `DraftBuyer.name` ist nicht nullable — leer heisst fuer die Pruefung
      // dasselbe wie fehlend (`blank`).
      name: invoice.buyer.name ?? "",
      addressLine1: invoice.buyer.addressLine1,
      postalCode: invoice.buyer.postalCode,
      city: invoice.buyer.city,
    },
    issueDate: invoice.issueDate ?? "",
    lines: invoice.lines.map((line) => ({ description: line.description })),
  };
}

/**
 * Rechtsformzusaetze am **Ende** einer Firmierung, laengste zuerst. Entfernt
 * wird wiederholt, damit auch „… GmbH & Co. KG" vollstaendig faellt.
 */
const LEGAL_FORM_SUFFIX =
  /[\s,]*(gmbh\s*&\s*co\.?\s*kgaa|gmbh\s*&\s*co\.?\s*kg|ug\s*\(haftungsbeschr(?:ä|ae)nkt\)|partg\s*mbb|partg|gmbh|mbh|kgaa|kg|ohg|gbr|ag|se|ug|e\.\s*k\.?|e\.\s*v\.?|ltd\.?|inc\.?)\s*$/u;

/**
 * Normalisierter Firmenname fuer den Empfaengervergleich.
 *
 * Spec 20: keine unscharfe Logik ausser Gross/Klein, Leerraum und
 * Rechtsformzusatz. Kein Aehnlichkeitsmass, keine Tippfehlertoleranz — ein
 * „fast gleicher" Name ist eine Frage, die ein Mensch beantworten soll, nicht
 * eine Schwelle.
 */
export function normalizeCompanyName(name: string): string {
  let value = name.toLowerCase().replace(/\s+/g, " ").trim();
  let previous: string;

  do {
    previous = value;
    value = value.replace(LEGAL_FORM_SUFFIX, "").trim();
  } while (value !== previous && value !== "");

  return value.replace(/\s+/g, "");
}

export function checkMandatory(
  invoice: IncomingInvoice,
  options: { ownCompanyName: string | null; smallAmount: boolean },
): CheckFinding[] {
  const findings: CheckFinding[] = [];
  const { smallAmount } = options;

  const problems = checkMandatoryFields(
    toMandatoryFieldsDraft(invoice),
    {
      groups: invoice.taxBreakdown.map((group) => ({
        taxCategory: group.category,
        exemptionReason: group.exemptionReason,
      })),
    },
    invoice.externalNumber,
  );

  for (const problem of problems) {
    // Reverse Charge hat einen eigenen, woertlich vorgeschriebenen Hinweis und
    // wird unten gesondert geprueft — sonst stuende er doppelt da, einmal mit
    // dem Satz der Ausgangsseite („wird noch nicht unterstuetzt"), der fuer
    // einen empfangenen Beleg nicht stimmt.
    if (problem.code === "exemption_note" && problem.taxCategory === REVERSE_CHARGE_CATEGORY) {
      continue;
    }

    const mapping = PROBLEM_MAPPING[problem.code];
    const basis = smallAmount ? mapping.smallAmountBasis : problem.rule;
    if (basis === null) continue;

    findings.push(
      warning(`missing_${problem.code}`, mapping.fieldPath(problem, invoice), basis),
    );
  }

  // --- Positionen: Menge und Steuersatz ------------------------------------
  if (invoice.lines.length === 0) {
    findings.push(
      warning(
        "missing_lines",
        "lines",
        smallAmount ? "§ 33 Satz 1 Nr. 3 UStDV" : "§ 14 Abs. 4 Nr. 5 UStG",
      ),
    );
  }

  invoice.lines.forEach((line, index) => {
    if (line.quantity === null) {
      findings.push(
        warning(
          "missing_line_quantity",
          `lines.${index}.quantity`,
          smallAmount ? "§ 33 Satz 1 Nr. 3 UStDV" : "§ 14 Abs. 4 Nr. 5 UStG",
        ),
      );
    }
    if (line.taxRate === null) {
      findings.push(
        warning(
          "missing_line_tax_rate",
          `lines.${index}.taxRate`,
          smallAmount ? "§ 33 Satz 1 Nr. 4 UStDV" : "§ 14 Abs. 4 Nr. 8 UStG",
        ),
      );
    }
  });

  if (!smallAmount) {
    // --- Nr. 6: Zeitpunkt der Leistung -------------------------------------
    if (invoice.serviceDate === null && invoice.servicePeriod === null) {
      findings.push(warning("missing_service_date", "serviceDate", "§ 14 Abs. 4 Nr. 6 UStG"));
    }

    // --- § 14a Abs. 5: „Steuerschuldnerschaft des Leistungsempfaengers" -----
    // Verlangt ist der Hinweis, nicht ein bestimmter Ort im XML; BT-120 der
    // AE-Gruppe ist der Platz, an dem EN 16931 ihn fuehrt (BR-AE-10).
    // BR-AE-10 laesst statt des Textes auch den Code BT-121 zu; den fuehrt
    // `IncomingInvoice` nicht. Ein Beleg, der nur den Code traegt, bekommt
    // deshalb diese Warnung — quittierbar, und § 14a Abs. 5 verlangt die
    // Angabe ohnehin als Text.
    if (categoriesOf(invoice).has(REVERSE_CHARGE_CATEGORY)) {
      const index = invoice.taxBreakdown.findIndex(
        (group) => group.category === REVERSE_CHARGE_CATEGORY && !blank(group.exemptionReason),
      );
      if (index < 0) {
        const groupIndex = invoice.taxBreakdown.findIndex(
          (group) => group.category === REVERSE_CHARGE_CATEGORY,
        );
        findings.push(
          warning(
            "missing_reverse_charge_note",
            groupIndex >= 0 ? `taxBreakdown.${groupIndex}.exemptionReason` : "taxBreakdown",
            "§ 14a Abs. 5 UStG",
          ),
        );
      }
    }
  }

  // --- Empfaenger ist der eigene Betrieb? ------------------------------------
  // Nur, wenn beide Namen da sind: Ein fehlender Empfaenger ist schon oben ein
  // Befund, eine fehlende eigene Firmierung ist ein Stammdatenproblem.
  if (!blank(invoice.buyer.name) && !blank(options.ownCompanyName)) {
    const buyer = normalizeCompanyName(invoice.buyer.name ?? "");
    const own = normalizeCompanyName(options.ownCompanyName ?? "");
    if (buyer !== own) {
      findings.push(warning("buyer_not_own_company", "buyer.name", "§ 14 Abs. 4 Nr. 1 UStG"));
    }
  }

  return findings;
}
