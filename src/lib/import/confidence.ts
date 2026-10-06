import { Decimal } from "decimal.js";

import type {
  ConfidenceReason,
  ExtractionResult,
  FieldConfidenceEntry,
  FieldConfidenceMap,
} from "@/lib/import/extraction";

/**
 * Wie sicher ein extrahierter Wert ist (guidelines 016).
 *
 * Zwei unabhaengige Quellen, die hier zusammenlaufen:
 *
 *  1. **Deterministische Regeln** — gilt fuer *beide* Pfade. Ein nicht
 *     parsebares Datum ist auch dann unsicher, wenn es aus dem strengen
 *     Markdown-Parser kommt: Der Parser prueft die *Struktur* der Datei, nicht
 *     die Plausibilitaet eines Werts darin.
 *  2. **Abweichung zwischen den beiden LLM-Paessen** — gilt nur fuer den
 *     PDF-Pfad und kommt in `mergePasses` dazu.
 *
 * `rules/invoicing.md`: „Nicht eindeutig extrahierbare Werte werden markiert,
 * nicht geraten." Dieses Modul markiert. Es aendert **keinen** Wert.
 */

/** Deutsche Schreibweise: `1.234,50` — Punkt gruppiert, Komma trennt. */
const GERMAN_NUMBER = /^-?\d{1,3}(\.\d{3})*(,\d+)?$|^-?\d+(,\d+)?$/;
/** Englische Schreibweise kommt in PDFs ebenso vor. */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * Zahl aus einem rohen Feld, oder `null`.
 *
 * Waehrungszeichen, Prozentzeichen und Einheiten werden vorher entfernt —
 * „100,00 €" und „19 %" sollen als Zahl durchgehen, „ca. 100" nicht. Die
 * Grenze verlaeuft bewusst dort: Ein Zusatz, der nur Notation ist, darf
 * verschwinden; ein Zusatz, der eine Aussage macht, darf es nicht.
 */
export function readNumber(raw: string | null): Decimal | null {
  if (raw === null) return null;

  const cleaned = raw
    // Nur das Euro-Zeichen ist Notation (EUR-only, rules/invoicing.md). Ein
    // `$` oder `£` ist eine Aussage ueber die Waehrung und bleibt stehen — der
    // Wert ist dann keine Zahl (Review Spec 19, E1: „£99.00" wurde 99 €).
    .replace(/€/g, "")
    .replace(/%/g, "")
    .replace(/\b(EUR|eur)\b/g, "")
    .replace(/\s/g, "")
    .trim();

  if (cleaned === "") return null;

  if (GERMAN_NUMBER.test(cleaned)) {
    const normalized = cleaned.replace(/\./g, "").replace(",", ".");
    return new Decimal(normalized);
  }

  if (PLAIN_NUMBER.test(cleaned)) {
    return new Decimal(cleaned);
  }

  return null;
}

/**
 * Datum aus einem rohen Feld -> ISO, oder `null`.
 *
 * Zugelassen sind die beiden Schreibweisen, die auf deutschen Rechnungen
 * tatsaechlich vorkommen: `30.07.2026` und `2026-07-30`. Alles andere wird
 * **nicht** geraten — ein „07/08/2026" ist je nach Herkunft der 7. August oder
 * der 8. Juli, und diese Frage darf keine Heuristik beantworten.
 */
export function readDate(raw: string | null): string | null {
  if (raw === null) return null;

  const value = raw.trim();

  const german = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  if (german) {
    const [, day, month, year] = german;
    return isRealDate(year, month, day)
      ? `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`
      : null;
  }

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (iso) {
    const [, year, month, day] = iso;
    return isRealDate(year, month, day) ? value : null;
  }

  return null;
}

/** `31.02.` ist ein Datum, das es nicht gibt — `Date` wuerde daraus den 3. Maerz machen. */
function isRealDate(year: string, month: string, day: string): boolean {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);

  if (m < 1 || m > 12 || d < 1) return false;

  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= daysInMonth;
}

function mark(
  map: FieldConfidenceMap,
  field: string,
  reason: ConfidenceReason,
): void {
  const existing: FieldConfidenceEntry = map[field] ?? { level: "certain", reasons: [] };

  if (!existing.reasons.includes(reason)) {
    existing.reasons.push(reason);
  }

  existing.level = "unsure";
  map[field] = existing;
}

/**
 * Die deterministischen Regeln aus guidelines 016.
 *
 * Bewusst **keine** Regel fuer „Feld sieht ungewoehnlich aus" oder aehnliche
 * Heuristiken: Jede Markierung hier muss sich einem Nutzer in einem Satz
 * erklaeren lassen, sonst ist sie Rauschen und er hoert auf hinzusehen.
 */
export function ruleConfidence(result: ExtractionResult): FieldConfidenceMap {
  const map: FieldConfidenceMap = {};

  // --- Pflichtangaben, die eine Rechnung braucht ---------------------------
  if (result.buyer.name === null) mark(map, "buyer.name", "missing");

  // BR-DE-16 verlangt beim Verkaeufer USt-IdNr. **oder** Steuernummer; beim
  // Kaeufer ist die USt-IdNr. nicht immer Pflicht. Markiert wird sie trotzdem,
  // weil ihr Fehlen im Review eine bewusste Entscheidung sein soll und kein
  // Uebersehen (016 nennt sie ausdruecklich).
  if (result.buyer.vatId === null) mark(map, "buyer.vatId", "missing");

  // --- Datumsfelder --------------------------------------------------------
  if (result.issueDate === null) {
    mark(map, "issueDate", "missing");
  } else if (readDate(result.issueDate) === null) {
    mark(map, "issueDate", "not_a_date");
  }

  if (result.serviceDate !== null && readDate(result.serviceDate) === null) {
    mark(map, "serviceDate", "not_a_date");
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

    if (quantity !== null && unitPrice !== null) {
      lineSum = lineSum.plus(quantity.times(unitPrice));
    } else {
      // Eine unlesbare Zeile macht die Summe unvollstaendig — die
      // Gegenprobe unten waere dann eine Aussage ueber eine Zahl, die es
      // nicht gibt.
      sumIsComplete = false;
    }
  });

  // --- Gegenprobe gegen die im Dokument gefundene Summe (016) --------------
  //
  // Verglichen wird gegen das **Netto**, weil die Positionen netto sind. Die
  // gefundene Bruttosumme taugt dafuer nicht: Sie enthaelt Steuer, die hier
  // niemand nachrechnet — Steuer entsteht ausschliesslich in der Steuer-Engine
  // (Spec 05), und dieses Modul rechnet nichts nach, was in eine Rechnung
  // fliesst. Es vergleicht nur zwei bereits vorhandene Zahlen.
  const documentNet = readNumber(result.documentTotals?.net ?? null);

  if (sumIsComplete && documentNet !== null) {
    const deviation = lineSum.minus(documentNet).abs();

    if (deviation.greaterThan(new Decimal("0.01"))) {
      result.lines.forEach((_, index) => {
        mark(map, `lines.${index}.quantity`, "totals_mismatch");
        mark(map, `lines.${index}.unitPrice`, "totals_mismatch");
      });
    }
  }

  return map;
}

/**
 * Vereinigt zwei Bewertungen — die schlechtere gewinnt.
 *
 * Der Zweitpass-Kandidat (`alternative`) wird dabei **durchgereicht**. Ohne das
 * ginge er genau hier verloren: Die Regel-Confidence kennt ihn nicht, und ein
 * naives Zusammenfuehren wuerde den Eintrag ohne ihn neu bauen. Das Review
 * (Spec 11) haette dann zwar die Markierung „beide Paesse uneinig", aber nur
 * noch einen der beiden Werte zum Anbieten.
 */
export function mergeConfidence(
  a: FieldConfidenceMap,
  b: FieldConfidenceMap,
): FieldConfidenceMap {
  const merged: FieldConfidenceMap = {};

  for (const [field, entry] of [...Object.entries(a), ...Object.entries(b)]) {
    const existing = merged[field];

    if (!existing) {
      merged[field] = {
        level: entry.level,
        reasons: [...entry.reasons],
        ...(entry.alternative !== undefined ? { alternative: entry.alternative } : {}),
      };
      continue;
    }

    // Der zuerst gesehene Kandidat gewinnt: Nur einer der beiden Beitraege
    // kann ueberhaupt einen tragen (der Pass-Vergleich), die Regel-Confidence
    // hat keinen. `?? existing.alternative` statt Ueberschreiben, damit ein
    // spaeterer Eintrag ohne Kandidat den vorhandenen nicht ausloescht.
    const alternative = existing.alternative ?? entry.alternative;

    merged[field] = {
      level: existing.level === "unsure" || entry.level === "unsure" ? "unsure" : "certain",
      reasons: [...new Set([...existing.reasons, ...entry.reasons])],
      ...(alternative !== undefined ? { alternative } : {}),
    };
  }

  return merged;
}
