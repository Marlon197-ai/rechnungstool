import { Decimal } from "decimal.js";

import { readDate } from "@/lib/import/confidence";
import {
  detectNumberFormat,
  isValidIban,
  isValidVatId,
  mapCurrency,
  mapDocumentKind,
  mapTaxCategory,
  readAmount,
} from "@/lib/incoming/extraction-rules";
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

  // --- Belegart und Waehrung (Review 04.10.2026, E1/E2) ---------------------
  //
  // Beides entscheidet ueber Vorzeichen und Gueltigkeit **jedes** Betrags: Eine
  // Gutschrift, die als Rechnung gilt, bucht in die falsche Richtung (Spec 22);
  // ein Pfund-Betrag, der als Euro gilt, ist schlicht ein anderer Betrag.
  if (result.documentKind === null) {
    mark(map, "documentKind", "missing");
  } else if (mapDocumentKind(result.documentKind) === null) {
    mark(map, "documentKind", "unknown_document_kind");
  }

  const currency = mapCurrency(result.currency);
  if (result.currency === null) mark(map, "currency", "missing");
  else if (currency === "foreign") mark(map, "currency", "foreign_currency");
  else if (currency === "unknown") mark(map, "currency", "foreign_currency");

  // --- Der Lieferant -------------------------------------------------------
  if (result.supplier.name === null) mark(map, "supplier.name", "missing");

  /**
   * USt-IdNr. **oder** Steuernummer — § 14 Abs. 4 Nr. 2 UStG verlangt eines
   * von beiden, nicht beides. Markiert werden deshalb erst dann beide Felder,
   * wenn **keines** da ist.
   */
  if (result.supplier.vatId === null && result.supplier.taxNumber === null) {
    mark(map, "supplier.vatId", "missing");
    mark(map, "supplier.taxNumber", "missing");
  }

  // Review E5: Form und Pruefziffer. Gerade die IBAN ist das Feld, das ein
  // praepariertes Dokument (unsichtbarer Text) verfaelschen will — sie darf
  // nicht nur am Zwei-Pass-Vergleich haengen.
  if (result.supplier.iban !== null && !isValidIban(result.supplier.iban)) {
    mark(map, "supplier.iban", "invalid_iban");
  }
  if (result.supplier.vatId !== null && !isValidVatId(result.supplier.vatId)) {
    mark(map, "supplier.vatId", "invalid_vat_id");
  }
  if (result.buyer.vatId !== null && !isValidVatId(result.buyer.vatId)) {
    mark(map, "buyer.vatId", "invalid_vat_id");
  }

  // --- Die Nummer des Lieferanten -----------------------------------------
  // Pflicht: Sie bildet mit dem Lieferanten den Duplikatschluessel (Spec 20).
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

  // --- Zahlen im Format des Belegs (Review E4) ----------------------------
  //
  // Das Format wird **einmal je Beleg** aus seinen eindeutigen Zahlen bestimmt.
  // Ohne das liest `1,500` sich als 1,5 — und weil Positionen und Summen
  // desselben Belegs gleich falsch waeren, schluege keine Gegenprobe an.
  const format = detectNumberFormat([
    ...result.lines.flatMap((line) => [line.quantity, line.unitPrice, line.taxRate, line.lineNet]),
    ...result.taxBreakdown.flatMap((group) => [group.rate, group.basisAmount, group.taxAmount]),
    ...Object.values(result.documentTotals ?? {}),
  ]);

  /** Liest einen Wert und markiert, was ihn unlesbar macht. */
  const read = (raw: string | null, path: string, required: boolean): Decimal | null => {
    if (raw === null) {
      if (required) mark(map, path, "missing");
      return null;
    }
    const reading = readAmount(raw, format);
    if (reading.kind === "number") return reading.value;
    mark(
      map,
      path,
      reading.kind === "ambiguous"
        ? "ambiguous_number"
        : reading.kind === "foreign_currency"
          ? "foreign_currency"
          : "not_a_number",
    );
    return null;
  };

  // --- Positionen ----------------------------------------------------------
  let lineSum = new Decimal(0);
  let sumIsComplete = result.lines.length > 0;

  result.lines.forEach((line, index) => {
    const quantity = read(line.quantity, `lines.${index}.quantity`, true);
    const unitPrice = read(line.unitPrice, `lines.${index}.unitPrice`, true);
    read(line.taxRate, `lines.${index}.taxRate`, true);
    // Der ausgewiesene Zeilenbetrag wird nur auf Lesbarkeit geprueft; ob er zu
    // `quantity x unitPrice` passt, entscheidet Spec 20 mit einem Befund.
    const lineNet = read(line.lineNet, `lines.${index}.lineNet`, false);

    // Review E6: Fuer die Summe zaehlt der **ausgewiesene** Zeilenbetrag. Er
    // enthaelt Positionsrabatte und Basismengen, die das Schema nicht kennt;
    // `Menge x Preis` ist nur der Ersatz, wenn er fehlt.
    if (lineNet !== null) {
      lineSum = lineSum.plus(lineNet);
    } else if (quantity !== null && unitPrice !== null) {
      lineSum = lineSum.plus(quantity.times(unitPrice));
    } else {
      sumIsComplete = false;
    }
  });

  // --- Steueraufschluesselung ---------------------------------------------
  result.taxBreakdown.forEach((group, index) => {
    const rate = read(group.rate, `taxBreakdown.${index}.rate`, false);
    read(group.basisAmount, `taxBreakdown.${index}.basisAmount`, false);
    read(group.taxAmount, `taxBreakdown.${index}.taxAmount`, false);

    // Review E3: Die Kategorie bildet eine feste Tabelle aus Satz und
    // Vermerk. Laesst sie sich nicht eindeutig bilden, wird der Satz markiert
    // — geraten wird sie nicht (davon haengt der Steuerschluessel ab, Spec 22).
    if (rate !== null && mapTaxCategory(rate, [group.exemptionReason, result.taxNotes]) === null) {
      mark(map, `taxBreakdown.${index}.rate`, "unknown_tax_category");
    }
  });

  // --- Ausgewiesene Summen -------------------------------------------------
  for (const [key, value] of Object.entries(result.documentTotals ?? {})) {
    read(value, `documentTotals.${key}`, false);
  }

  // --- Gegenprobe gegen die gelieferte Nettosumme (016) --------------------
  //
  // Markiert werden die **Positionen**, nicht die gelieferte Summe: Die Summe
  // ist Belegbestandteil und wird aufbewahrt, wie sie ist (Spec 17).
  const documentNetRaw = result.documentTotals?.lineTotal ?? null;
  const documentNet = documentNetRaw === null ? null : readAmount(documentNetRaw, format);

  if (sumIsComplete && documentNet?.kind === "number") {
    const deviation = lineSum.minus(documentNet.value).abs();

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
    { path: "documentKind", value: result.documentKind },
    { path: "currency", value: result.currency },
    { path: "taxNotes", value: result.taxNotes },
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
