import { Decimal } from "decimal.js";

import { readDate, readNumber } from "@/lib/import/confidence";
import type {
  ConfidenceReason,
  FieldConfidenceMap,
} from "@/lib/import/extraction";
import type { IncomingExtraction } from "@/lib/incoming/extraction";

/**
 * Regel-Confidence der **Eingangsseite** (Spec 19).
 *
 * Dieselbe Aufgabe wie `src/lib/import/confidence.ts`, andere Regeln — weil
 * eine eingehende Rechnung andere Pflichtangaben hat und andere Felder
 * ueberhaupt erst existieren (externe Nummer, Steuermerkmale des Lieferanten,
 * ausgewiesene Zeilenbetraege).
 *
 * `readNumber` und `readDate` kommen **von drueben** und werden nicht
 * nachgebaut: Wie „1.234,50" oder „30.07.2026" zu lesen ist, ist keine Frage
 * der Richtung. Wuerde es hier ein zweites Mal stehen, waere die naechste
 * Korrektur an einem Zahlenformat eine Korrektur an zwei Stellen — und die
 * zweite bliebe irgendwann aus.
 *
 * **`certain` heisst nicht „richtig", sondern „ohne Hinweis auf ein Problem".**
 * Diese Funktion bewertet, was das Modell gelesen hat; ob der Beleg fachlich
 * in Ordnung ist, entscheidet Spec 20 deterministisch und mit Befunden am
 * Beleg — nicht mit einer Markierung im Formular.
 */

/** Ein Cent. Die Toleranz der Gegenprobe (guidelines 016). */
const TOLERANCE = new Decimal("0.01");

function mark(map: FieldConfidenceMap, path: string, reason: ConfidenceReason): void {
  const existing = map[path];

  if (existing) {
    if (!existing.reasons.includes(reason)) existing.reasons.push(reason);
    return;
  }

  map[path] = { level: "unsure", reasons: [reason] };
}

export function incomingRuleConfidence(result: IncomingExtraction): FieldConfidenceMap {
  const map: FieldConfidenceMap = {};

  // --- Der Lieferant -------------------------------------------------------
  if (result.supplier.name === null) mark(map, "supplier.name", "missing");

  /**
   * USt-IdNr. **oder** Steuernummer — § 14 Abs. 4 Nr. 2 UStG verlangt eines
   * von beiden, nicht beides. Markiert werden deshalb erst dann beide Felder,
   * wenn **keines** da ist: Ein Lieferant, der nur seine Steuernummer angibt,
   * ist vollstaendig, und ihn zu markieren wuerde das Review mit Rauschen
   * fuellen, das niemand aufloesen kann.
   *
   * Zugleich ist das der Fall, den der Nutzer sehen **muss**: Ohne eines der
   * beiden Merkmale ist der Vorsteuerabzug gefaehrdet, und der Beleg faellt
   * in Spec 20 ohnehin als `missing_field` auf.
   */
  if (result.supplier.vatId === null && result.supplier.taxNumber === null) {
    mark(map, "supplier.vatId", "missing");
    mark(map, "supplier.taxNumber", "missing");
  }

  // --- Die Nummer des Lieferanten -----------------------------------------
  //
  // Anders als auf der Ausgangsseite ist sie hier **Pflicht**: Sie bildet mit
  // dem Lieferanten den Duplikatschluessel (Spec 20). Fehlt sie, laesst sich
  // derselbe Beleg zweimal erfassen, ohne dass es auffaellt.
  if (result.externalNumber === null) mark(map, "externalNumber", "missing");

  // --- Datumsfelder --------------------------------------------------------
  if (result.issueDate === null) {
    mark(map, "issueDate", "missing");
  } else if (readDate(result.issueDate) === null) {
    mark(map, "issueDate", "not_a_date");
  }

  for (const field of ["serviceDate", "servicePeriodStart", "servicePeriodEnd"] as const) {
    const value = result[field];
    if (value !== null && readDate(value) === null) mark(map, field, "not_a_date");
  }

  // --- Positionen ----------------------------------------------------------
  let lineSum = new Decimal(0);
  let sumIsComplete = result.lines.length > 0;

  result.lines.forEach((line, index) => {
    const quantity = readNumber(line.quantity);
    const unitPrice = readNumber(line.unitPrice);
    const taxRate = readNumber(line.taxRate);

    if (line.quantity === null) {
      mark(map, `lines.${index}.quantity`, "missing");
    } else if (quantity === null) {
      mark(map, `lines.${index}.quantity`, "not_a_number");
    }

    if (line.unitPrice === null) {
      mark(map, `lines.${index}.unitPrice`, "missing");
    } else if (unitPrice === null) {
      mark(map, `lines.${index}.unitPrice`, "not_a_number");
    }

    if (line.taxRate === null) {
      mark(map, `lines.${index}.taxRate`, "missing");
    } else if (taxRate === null) {
      mark(map, `lines.${index}.taxRate`, "not_a_number");
    }

    // Der ausgewiesene Zeilenbetrag wird nur auf Lesbarkeit geprueft. Ob er zu
    // `quantity x unitPrice` passt, entscheidet Spec 20 mit einem Befund am
    // Beleg — hier waere es eine Markierung an einem Feld, das der Nutzer gar
    // nicht korrigieren soll: Was auf dem Papier steht, steht dort.
    if (line.lineNet !== null && readNumber(line.lineNet) === null) {
      mark(map, `lines.${index}.lineNet`, "not_a_number");
    }

    if (quantity !== null && unitPrice !== null) {
      lineSum = lineSum.plus(quantity.times(unitPrice));
    } else {
      // Eine unlesbare Zeile macht die Summe unvollstaendig — die Gegenprobe
      // unten waere dann eine Aussage ueber eine Zahl, die es nicht gibt.
      sumIsComplete = false;
    }
  });

  // --- Steueraufschluesselung ---------------------------------------------
  result.taxBreakdown.forEach((group, index) => {
    if (group.rate !== null && readNumber(group.rate) === null) {
      mark(map, `taxBreakdown.${index}.rate`, "not_a_number");
    }
    if (group.basisAmount !== null && readNumber(group.basisAmount) === null) {
      mark(map, `taxBreakdown.${index}.basisAmount`, "not_a_number");
    }
    if (group.taxAmount !== null && readNumber(group.taxAmount) === null) {
      mark(map, `taxBreakdown.${index}.taxAmount`, "not_a_number");
    }
  });

  // --- Gegenprobe gegen die gelieferte Nettosumme (016) --------------------
  //
  // Verglichen wird gegen `lineTotal` (BT-106), weil die Positionen netto
  // sind. Der Bruttobetrag taugt dafuer nicht: Er enthaelt Steuer, und dieses
  // Modul rechnet keine Steuer — es vergleicht zwei bereits vorhandene Zahlen.
  //
  // Markiert werden die **Positionen**, nicht die gelieferte Summe. Die Summe
  // ist Belegbestandteil und wird aufbewahrt, wie sie ist (Spec 17); was der
  // Nutzer im Review korrigieren kann und soll, sind die gelesenen Positionen.
  const documentNet = readNumber(result.documentTotals?.lineTotal ?? null);

  if (sumIsComplete && documentNet !== null) {
    const deviation = lineSum.minus(documentNet).abs();

    if (deviation.greaterThan(TOLERANCE)) {
      result.lines.forEach((_, index) => {
        mark(map, `lines.${index}.quantity`, "totals_mismatch");
        mark(map, `lines.${index}.unitPrice`, "totals_mismatch");
      });
    }
  }

  return map;
}

/**
 * Flacht die Eingangs-Extraktion in `pfad -> wert` auf.
 *
 * Grundlage des Pass-Vergleichs in `extractWithProfile`. **Vollstaendigkeit
 * ist hier die Zusage**: Ein Feld, das fehlt, wird nie auf Abweichung zwischen
 * den beiden Paessen geprueft — es saehe im Review sicher aus, ohne es zu
 * sein. Genau das prueft `tests/incoming-extraction.test.ts` gegen das Schema,
 * statt es der Sorgfalt beim Nachtragen zu ueberlassen.
 */
export function incomingScalarFields(
  result: IncomingExtraction,
): Array<{ path: string; value: string | null }> {
  const fields: Array<{ path: string; value: string | null }> = [
    { path: "externalNumber", value: result.externalNumber },
    { path: "issueDate", value: result.issueDate },
    { path: "serviceDate", value: result.serviceDate },
    { path: "servicePeriodStart", value: result.servicePeriodStart },
    { path: "servicePeriodEnd", value: result.servicePeriodEnd },
    { path: "purchaseOrderReference", value: result.purchaseOrderReference },
    { path: "buyerReference", value: result.buyerReference },
  ];

  for (const [key, value] of Object.entries(result.supplier)) {
    fields.push({ path: `supplier.${key}`, value });
  }

  for (const [key, value] of Object.entries(result.buyer)) {
    fields.push({ path: `buyer.${key}`, value });
  }

  result.lines.forEach((line, index) => {
    for (const [key, value] of Object.entries(line)) {
      fields.push({ path: `lines.${index}.${key}`, value });
    }
  });

  result.taxBreakdown.forEach((group, index) => {
    for (const [key, value] of Object.entries(group)) {
      fields.push({ path: `taxBreakdown.${index}.${key}`, value });
    }
  });

  if (result.documentTotals) {
    for (const [key, value] of Object.entries(result.documentTotals)) {
      fields.push({ path: `documentTotals.${key}`, value });
    }
  }

  return fields;
}
