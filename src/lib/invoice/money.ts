import Decimal from "decimal.js";

/**
 * Die einzige Quelle fuer Geldarithmetik in diesem Projekt.
 *
 * rules/code-conventions.md: "Geldbetraege ausschliesslich mit einer
 * Decimal-Library. Nie `number`-Arithmetik, nie `parseFloat` auf Betraegen."
 * Deshalb reisen Betraege durch `InvoiceDraft` und die Engine als *String* und
 * werden nur hier zu Decimal — ein `number` haette den Wert schon beim
 * Einlesen verfaelscht.
 *
 * ## Rundungsmodus
 *
 * `ROUND_HALF_UP` (von der Null weg), Skala 2. Das ist nicht geraten, sondern
 * aus dem EN-16931-Schematron der KoSIT-Konfiguration abgelesen, gegen die
 * spaeter validiert wird (`references/format-research.md` §1). Dort steht
 * durchgaengig das Idiom
 *
 *     round(x * 10 * 10) div 100
 *
 * XPath-`round()` rundet bei exakt `.5` zur naechsthoeheren Zahl. Fuer
 * *negative* Halbwerte weicht das von `ROUND_HALF_UP` ab (XPath: -0.5 -> 0,
 * hier: -0.5 -> -1). Das ist bewusst so gewaehlt:
 *
 *  - Die Regeln, bei denen ein Halbwert ueberhaupt entstehen kann (BR-CO-17,
 *    BR-S-09 — Basis x Satz), vergleichen beide Seiten ueber `abs()`. Ein
 *    symmetrischer Modus ist dort genau der richtige.
 *  - Bei BR-CO-10/13/14 wird ueber bereits auf 2 NK gerundete Werte summiert;
 *    dort ist `round()` ein No-op und der Modus irrelevant.
 *
 * Damit ist der Modus auch fuer den Storno mit negativen Betraegen (Spec 08)
 * konsistent: Betrag und Gegenbetrag runden spiegelbildlich.
 */

/** Skala aller Geldbetraege im Beleg. EN 16931 fuehrt Betraege mit 2 NK. */
export const AMOUNT_SCALE = 2;

/** Skala fuer Mengen. ZUGFeRD-Default ist ebenfalls 2 (`getQuantityDecimals`). */
export const QUANTITY_SCALE = 2;

/**
 * Obergrenze fuer jeden Geldbetrag — Position **und** Summe.
 *
 * Der Wert ist keine fachliche Aussage, sondern der Rand der Datenbank:
 * `total_net/tax/gross` sind `numeric(14,2)`, fassen also zwoelf Vorkommastellen.
 * Ohne diese Grenze endet ein Tippfehler (oder ein praeparierter POST) nicht in
 * einer Feldmeldung, sondern in einem `numeric field overflow` aus Postgres —
 * und der kommt beim Nutzer als "Der Entwurf konnte nicht angelegt werden" an,
 * ohne zu sagen, welches Feld gemeint ist.
 *
 * Knapp zehn Milliarden liegt weit ueber jedem realen Beleg dieser App und
 * zugleich sicher unter der Spaltengrenze, auch nachdem die Steuer aufgeschlagen
 * wurde.
 */
export const MAX_AMOUNT = "9999999999.99";

/**
 * Obergrenze fuer Mengen (BT-129), Betrag ohne Vorzeichen.
 *
 * Zusammen mit `MAX_AMOUNT` auf dem Einzelpreis begrenzt das auch das
 * Positions-Netto: Beide Faktoren sind einzeln gedeckelt, das Produkt wird
 * anschliessend gegen `MAX_AMOUNT` geprueft (`isAmountInRange`).
 */
export const MAX_QUANTITY = "1000000";

/**
 * Eigene Decimal-Instanz statt der globalen Konfiguration — sonst wuerde ein
 * `Decimal.set(...)` an anderer Stelle im Prozess still die Rundung dieses
 * Moduls veraendern.
 */
const Money = Decimal.clone({
  precision: 34,
  rounding: Decimal.ROUND_HALF_UP,
  // Nie in Exponentialschreibweise serialisieren — das XML braucht "1234.56",
  // nicht "1.23456e+3".
  toExpNeg: -9e15,
  toExpPos: 9e15,
});

export type { Decimal };

/**
 * Erlaubte Schreibweise eines Betrags im normalisierten Zustand: optionales
 * Minus, Ziffern, optional bis zu vier Nachkommastellen mit Punkt.
 *
 * Vier statt zwei, weil *Einzelpreise* und *Mengen* feiner sein duerfen als der
 * Beleg (BT-146 erlaubt mehr Stellen); gerundet wird erst am Positions-Netto.
 * Die deutsche Eingabeschreibweise ("1.234,56") wird im Adapter normalisiert,
 * nicht hier — dieses Modul rechnet, es interpretiert keine Nutzereingaben.
 */
export const DECIMAL_STRING = /^-?\d{1,13}(\.\d{1,4})?$/;

export function isDecimalString(value: string): boolean {
  return DECIMAL_STRING.test(value);
}

/** Wirft, statt still `NaN` weiterzureichen — ein unlesbarer Betrag ist ein Fehler. */
export function toDecimal(value: string): Decimal {
  if (!isDecimalString(value)) {
    throw new Error(`Kein gueltiger Dezimalwert: ${JSON.stringify(value)}`);
  }
  return new Money(value);
}

/** Kaufmaennisch auf 2 NK, immer mit zwei Nachkommastellen ausgegeben. */
export function roundAmount(value: Decimal): string {
  return value.toDecimalPlaces(AMOUNT_SCALE, Money.ROUND_HALF_UP).toFixed(AMOUNT_SCALE);
}

/** Menge auf ihre Skala, ohne erzwungene Nachkommastellen (BT-129). */
export function roundQuantity(value: Decimal): string {
  return value.toDecimalPlaces(QUANTITY_SCALE, Money.ROUND_HALF_UP).toString();
}

/**
 * Steuersatz als Prozentwert fuer BT-119. Zwei Nachkommastellen, damit "19"
 * und "19.00" nie als zwei verschiedene Steuergruppen gelten.
 */
export function normalizeRate(value: string): string {
  return toDecimal(value).toDecimalPlaces(AMOUNT_SCALE, Money.ROUND_HALF_UP).toFixed(AMOUNT_SCALE);
}

/**
 * Liegt der Betrag im darstellbaren Bereich (`MAX_AMOUNT`)? Vorzeichenunabhaengig
 * — ein Storno traegt dieselben Betraege mit umgekehrtem Vorzeichen.
 */
export function isAmountInRange(value: Decimal): boolean {
  return value.abs().lessThanOrEqualTo(new Money(MAX_AMOUNT));
}

/** Wie `isAmountInRange`, aber fuer Mengen (`MAX_QUANTITY`). */
export function isQuantityInRange(value: Decimal): boolean {
  return value.abs().lessThanOrEqualTo(new Money(MAX_QUANTITY));
}

export function sum(values: readonly string[]): Decimal {
  return values.reduce<Decimal>((acc, v) => acc.plus(toDecimal(v)), new Money(0));
}

export function decimal(value: string | number): Decimal {
  return new Money(value);
}
