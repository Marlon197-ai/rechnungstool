import type { IncomingInvoice } from "@/lib/incoming/schema";
import type { CheckFinding } from "@/lib/incoming/checks/types";
import { decimal, normalizeRate, roundAmount, toDecimal, type Decimal } from "@/lib/invoice/money";

/**
 * Rechenprobe einer Eingangsrechnung (Spec 20).
 *
 * ## Was geprueft wird
 *
 * Jede Stufe der EN-16931-Rechenkette **einzeln**, jeweils gegen den Wert, den
 * der Lieferant auf der Stufe darunter ausgewiesen hat. Das lokalisiert den
 * Fehler: Ein falscher Zwischenwert verletzt genau die zwei Gleichungen, in
 * denen er vorkommt — die, die ihn ergibt, und die, die mit ihm weiterrechnet
 * (falsches BT-112: BR-CO-15 und BR-CO-16). So meldet es auch KoSIT, und der
 * Wert, der in beiden Befunden steht, ist der falsche. Fehlt ein ausgewiesener
 * Zwischenwert, rechnet die Kette mit dem eigenen weiter, damit eine Luecke die
 * Pruefung darueber nicht abschaltet.
 *
 * Regeln und Wortlaut aus der lokalen KoSIT-Konfiguration
 * (`tools/bin/kosit/config/EN16931-CII-validation.xsl`), nicht aus dem
 * Gedaechtnis:
 *
 *   BT-131  = Menge x (Preis / Basismenge) + Zuschlaege - Nachlaesse (Position)
 *   BR-CO-10  BT-106 = Σ BT-131
 *   BR-CO-11  BT-107 = Σ BT-92          BR-CO-12  BT-108 = Σ BT-99
 *   BR-CO-13  BT-109 = BT-106 - BT-107 + BT-108
 *   BR-x-08   BT-116 = Σ BT-131 der Gruppe - Nachlaesse + Zuschlaege der Gruppe
 *   BR-CO-17  BT-117 = BT-116 x BT-119 / 100, auf 2 NK
 *   BR-CO-14  BT-110 = Σ BT-117
 *   BR-CO-15  BT-112 = BT-109 + BT-110
 *   BR-CO-16  BT-115 = BT-112 - BT-113 + BT-114
 *
 * ## Warum nicht die Steuer-Engine
 *
 * `calculateTotals` rechnet einen Beleg **von Grund auf** aus vollstaendigen
 * Positionen — ohne Basismenge, ohne Positions- und Belegnachlaesse, und sie
 * verlangt eine Kategorie je Position. Diese Pruefung tut etwas anderes: Sie
 * prueft fremde Zwischenwerte, von denen jeder fehlen darf. Gemeinsam ist
 * beiden die **Rundung**, und die kommt hier wie dort aus `money.ts`
 * (`roundAmount`, half-up, 2 NK; `references/format-research.md` §1). Die
 * Begruendung steht in guidelines 029.
 *
 * ## Toleranz und Schwere
 *
 * Verglichen wird **exakt**, nach Rundung beider Seiten auf 2 NK. BR-CO-10 bis
 * BR-CO-16 sind im Schematron Gleichungen ohne Toleranz; eine Cent-Toleranz
 * machte genau die Rundungsfehler unsichtbar, um die es geht (x,xx5 ergibt
 * einen Cent Unterschied). Der Spec-Text nennt „> 0,01 €" — die Abweichung
 * davon ist in guidelines 029 begruendet.
 *
 * Jede Abweichung ist ein `error` — mit einer Ausnahme:
 * BR-CO-17 laesst fuer die Gruppensteuer ausdruecklich ±1,00 zu. Eine
 * Abweichung innerhalb dieser Toleranz ist normkonform (typisch: Steuer je
 * Position gerundet und summiert) und wird als `warning` gemeldet, nicht als
 * Fehler, der eine korrekte E-Rechnung unfreigebbar machte.
 */

export type CalcResult = {
  findings: CheckFinding[];
  /**
   * Der Bruttobetrag, nach dem die Kleinbetragsgrenze (§ 33 UStDV) beurteilt
   * wird: der ausgewiesene, sonst der nachgerechnete. `null`, wenn keiner da ist.
   */
  grossForThreshold: string | null;
};

/** BR-CO-17: „± 1" in der Assertion des Schematrons. */
const GROUP_TAX_TOLERANCE = decimal("1.00");

function opt(value: string | null): Decimal | null {
  return value === null ? null : toDecimal(value);
}

/** Exakter Vergleich auf Belegskala (2 NK), optional mit Toleranz. */
function deviates(expected: Decimal, actual: Decimal, tolerance: Decimal = decimal(0)): boolean {
  return toDecimal(roundAmount(expected))
    .minus(toDecimal(roundAmount(actual)))
    .abs()
    .greaterThan(tolerance);
}

function calcFinding(code: string, fieldPath: string | null, legalBasis: string): CheckFinding {
  return {
    type: "calc_mismatch",
    severity: "error",
    code,
    fieldPath,
    legalBasis,
    relatedInvoiceId: null,
  };
}

function sumAll(values: readonly Decimal[]): Decimal {
  return values.reduce<Decimal>((acc, value) => acc.plus(value), decimal(0));
}

export function checkCalculation(invoice: IncomingInvoice): CalcResult {
  const findings: CheckFinding[] = [];
  const totals = invoice.documentTotals;

  // --- Positionen (BT-131) --------------------------------------------------
  // `lineNets[i]` ist der Wert, mit dem die Kette weiterrechnet: der
  // ausgewiesene, sonst der nachgerechnete, sonst `null` (nicht bestimmbar).
  const lineNets: Array<Decimal | null> = invoice.lines.map((line, index) => {
    const delivered = opt(line.lineNet);
    const quantity = opt(line.quantity);
    const price = opt(line.unitPrice);
    const base = opt(line.priceBaseQuantity) ?? decimal(1);

    if (quantity === null || price === null || base.isZero()) return delivered;

    const expected = toDecimal(roundAmount(quantity.times(price).dividedBy(base)))
      .minus(opt(line.allowanceTotal) ?? 0)
      .plus(opt(line.chargeTotal) ?? 0);

    if (delivered !== null && deviates(expected, delivered)) {
      findings.push(
        calcFinding("calc_line_net", `lines.${index}.lineNet`, "EN 16931 BT-131"),
      );
    }

    return delivered ?? expected;
  });

  const allLineNets =
    invoice.lines.length > 0 && lineNets.every((net) => net !== null)
      ? (lineNets as Decimal[])
      : null;

  // --- BT-106 (BR-CO-10) ----------------------------------------------------
  const expectedLineTotal = allLineNets ? sumAll(allLineNets) : null;
  const deliveredLineTotal = opt(totals.lineTotal);

  if (
    expectedLineTotal !== null &&
    deliveredLineTotal !== null &&
    deviates(expectedLineTotal, deliveredLineTotal)
  ) {
    findings.push(
      calcFinding("calc_line_total", "documentTotals.lineTotal", "EN 16931 BR-CO-10"),
    );
  }
  const lineTotal = deliveredLineTotal ?? expectedLineTotal;

  // --- BT-107/BT-108 (BR-CO-11/12) -----------------------------------------
  const allowances = invoice.documentAllowanceCharges.filter((ac) => ac.kind === "allowance");
  const charges = invoice.documentAllowanceCharges.filter((ac) => ac.kind === "charge");
  const allowanceSum = sumAll(allowances.map((ac) => toDecimal(ac.amount)));
  const chargeSum = sumAll(charges.map((ac) => toDecimal(ac.amount)));

  const deliveredAllowanceTotal = opt(totals.allowanceTotal);
  const deliveredChargeTotal = opt(totals.chargeTotal);

  // Ohne Einzelposten gibt es nichts nachzurechnen: Ein ausgewiesenes BT-107
  // ohne BG-20 ist eine Formatfrage (KoSIT, Spec 18), keine Rechenfrage.
  if (
    allowances.length > 0 &&
    deliveredAllowanceTotal !== null &&
    deviates(allowanceSum, deliveredAllowanceTotal)
  ) {
    findings.push(
      calcFinding("calc_allowance_total", "documentTotals.allowanceTotal", "EN 16931 BR-CO-11"),
    );
  }
  if (
    charges.length > 0 &&
    deliveredChargeTotal !== null &&
    deviates(chargeSum, deliveredChargeTotal)
  ) {
    findings.push(
      calcFinding("calc_charge_total", "documentTotals.chargeTotal", "EN 16931 BR-CO-12"),
    );
  }
  const allowanceTotal = deliveredAllowanceTotal ?? allowanceSum;
  const chargeTotal = deliveredChargeTotal ?? chargeSum;

  // --- BT-109 (BR-CO-13) ----------------------------------------------------
  const expectedTaxBasis =
    lineTotal !== null ? lineTotal.minus(allowanceTotal).plus(chargeTotal) : null;
  const deliveredTaxBasis = opt(totals.taxBasisTotal);

  if (
    expectedTaxBasis !== null &&
    deliveredTaxBasis !== null &&
    deviates(expectedTaxBasis, deliveredTaxBasis)
  ) {
    findings.push(
      calcFinding("calc_tax_basis_total", "documentTotals.taxBasisTotal", "EN 16931 BR-CO-13"),
    );
  }
  const taxBasisTotal = deliveredTaxBasis ?? expectedTaxBasis;

  // --- Steuergruppen (BT-116, BT-117) ---------------------------------------
  findings.push(...checkTaxGroups(invoice, lineNets));

  // --- BT-110 (BR-CO-14) ----------------------------------------------------
  const groupTaxes = invoice.taxBreakdown.map((group) => opt(group.taxAmount));
  const expectedTaxTotal =
    groupTaxes.length > 0 && groupTaxes.every((tax) => tax !== null)
      ? sumAll(groupTaxes as Decimal[])
      : null;
  const deliveredTaxTotal = opt(totals.taxTotal);

  if (
    expectedTaxTotal !== null &&
    deliveredTaxTotal !== null &&
    deviates(expectedTaxTotal, deliveredTaxTotal)
  ) {
    findings.push(calcFinding("calc_tax_total", "documentTotals.taxTotal", "EN 16931 BR-CO-14"));
  }
  const taxTotal = deliveredTaxTotal ?? expectedTaxTotal;

  // --- BT-112 (BR-CO-15) ----------------------------------------------------
  const expectedGrandTotal =
    taxBasisTotal !== null && taxTotal !== null ? taxBasisTotal.plus(taxTotal) : null;
  const deliveredGrandTotal = opt(totals.grandTotal);

  if (
    expectedGrandTotal !== null &&
    deliveredGrandTotal !== null &&
    deviates(expectedGrandTotal, deliveredGrandTotal)
  ) {
    findings.push(
      calcFinding("calc_grand_total", "documentTotals.grandTotal", "EN 16931 BR-CO-15"),
    );
  }
  const grandTotal = deliveredGrandTotal ?? expectedGrandTotal;

  // --- BT-115 (BR-CO-16) ----------------------------------------------------
  const deliveredDuePayable = opt(totals.duePayable);

  if (grandTotal !== null && deliveredDuePayable !== null) {
    const expectedDuePayable = grandTotal
      .minus(opt(totals.prepaidAmount) ?? 0)
      .plus(opt(totals.roundingAmount) ?? 0);

    if (deviates(expectedDuePayable, deliveredDuePayable)) {
      findings.push(
        calcFinding("calc_due_payable", "documentTotals.duePayable", "EN 16931 BR-CO-16"),
      );
    }
  }

  return {
    findings,
    grossForThreshold: grandTotal === null ? null : roundAmount(grandTotal),
  };
}

/**
 * Gruppenbasis und Gruppensteuer.
 *
 * **Gruppiert wird nach Steuersatz, nicht nach (Kategorie, Satz).** Eine
 * PDF-Extraktion (19) liefert keine Kategorie je Position, und eine Zuordnung
 * per Annahme („19 % heisst S") waere genau das Ergaenzen, das hier niemand
 * tut. Zwei Gruppen mit demselben Satz (z. B. `Z` und `E` mit 0 %) werden
 * deshalb gemeinsam gegen die Positionen dieses Satzes geprueft — die Summe
 * bleibt eine harte Aussage, sie ist nur weniger genau lokalisiert.
 */
function checkTaxGroups(
  invoice: IncomingInvoice,
  lineNets: ReadonlyArray<Decimal | null>,
): CheckFinding[] {
  const findings: CheckFinding[] = [];
  const groups = invoice.taxBreakdown;

  if (groups.length === 0) return findings;

  // --- BT-117 je Gruppe (BR-CO-17) -----------------------------------------
  groups.forEach((group, index) => {
    const rate = opt(group.rate);
    const basis = opt(group.basisAmount);
    const tax = opt(group.taxAmount);
    if (rate === null || basis === null || tax === null) return;

    const expected = toDecimal(roundAmount(basis.times(rate).dividedBy(100)));
    if (!deviates(expected, tax)) return;

    findings.push(
      deviates(expected, tax, GROUP_TAX_TOLERANCE)
        ? calcFinding("calc_tax_amount", `taxBreakdown.${index}.taxAmount`, "EN 16931 BR-CO-17")
        : {
            ...calcFinding(
              "calc_tax_amount_rounding",
              `taxBreakdown.${index}.taxAmount`,
              "EN 16931 BR-CO-17",
            ),
            severity: "warning",
          },
    );
  });

  // --- BT-116 je Satz (BR-S-08 und Geschwister) -----------------------------
  // Nur, wenn alle Eingaben bestimmbar sind: Ein fehlender Satz an einer
  // Position oder einem Belegnachlass macht die Zuordnung unmoeglich, und eine
  // Pruefung ueber eine unvollstaendige Zuordnung waere eine falsche Aussage.
  const lineRates = invoice.lines.map((line) =>
    line.taxRate === null ? null : normalizeRate(line.taxRate),
  );
  const acRates = invoice.documentAllowanceCharges.map((ac) =>
    ac.rate === null ? null : normalizeRate(ac.rate),
  );
  const groupRates = groups.map((group) => (group.rate === null ? null : normalizeRate(group.rate)));

  if (
    lineRates.some((rate) => rate === null) ||
    lineNets.some((net) => net === null) ||
    acRates.some((rate) => rate === null) ||
    groupRates.some((rate) => rate === null)
  ) {
    return findings;
  }

  const groupBases = groups.map((group) => opt(group.basisAmount));
  if (groupBases.some((basis) => basis === null)) return findings;

  const rates = new Set<string>([...(lineRates as string[]), ...(groupRates as string[])]);

  for (const rate of rates) {
    const groupIndexes = groupRates.flatMap((r, index) => (r === rate ? [index] : []));

    const expected = sumAll(
      lineNets.flatMap((net, index) => (lineRates[index] === rate ? [net as Decimal] : [])),
    ).plus(
      sumAll(
        invoice.documentAllowanceCharges.flatMap((ac, index) => {
          if (acRates[index] !== rate) return [];
          const amount = toDecimal(ac.amount);
          return [ac.kind === "charge" ? amount : amount.negated()];
        }),
      ),
    );

    // Positionen mit einem Satz, fuer den der Beleg keine Gruppe ausweist:
    // Ihr Entgelt fehlt in der Aufschluesselung (§ 14 Abs. 4 Nr. 7 UStG).
    if (groupIndexes.length === 0) {
      findings.push(calcFinding("calc_tax_group_missing", "taxBreakdown", "EN 16931 BR-S-01 / BR-AE-01 / BR-E-01"));
      continue;
    }

    const delivered = sumAll(groupIndexes.map((index) => groupBases[index] as Decimal));

    if (deviates(expected, delivered)) {
      findings.push(
        calcFinding(
          "calc_tax_group_basis",
          groupIndexes.length === 1 ? `taxBreakdown.${groupIndexes[0]}.basisAmount` : "taxBreakdown",
          "EN 16931 BR-S-08 / BR-AE-08 / BR-E-08 (BT-116)",
        ),
      );
    }
  }

  return findings;
}
