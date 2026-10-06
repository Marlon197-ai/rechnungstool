import { Decimal } from "decimal.js";

/**
 * Feste Regeln fuer die LLM-Extraktion der Eingangsseite (Spec 19,
 * Review 04.10.2026, E1–E5).
 *
 * Alles hier ist rein und deterministisch. Das Modell liefert **woertliche**
 * Strings; diese Tabellen entscheiden, was daraus folgt — und wenn sie es nicht
 * eindeutig koennen, liefern sie `null` statt eines geratenen Werts
 * (`rules/invoicing.md`: „Nicht eindeutig extrahierbare Werte werden markiert,
 * nicht geraten.").
 */

// ---------------------------------------------------------------------------
// E1 — Waehrung
// ---------------------------------------------------------------------------

/** Schreibweisen, die EUR meinen. Alles andere ist keine EUR-Rechnung. */
const EUR_SPELLINGS = new Set(["eur", "€", "euro", "euros"]);

/**
 * Zeichen und ISO-Codes fremder Waehrungen, wie sie in Betraegen stehen.
 * Bewusst eine **Erkennungs**-, keine Erlaubnisliste: Sie entscheidet nur, ob
 * ein Betrag erkennbar *nicht* in EUR steht. Ein unbekanntes Zeichen faellt
 * ohnehin beim Zahlenlesen durch.
 */
const FOREIGN_CURRENCY = /[$£¥₣₤₹₽₺₩]|\b(USD|GBP|CHF|JPY|CNY|PLN|CZK|SEK|NOK|DKK|HUF|RON|BGN|TRY|CAD|AUD)\b/i;

export type CurrencyVerdict = "eur" | "foreign" | "unknown";

/** Woertliche Waehrungsangabe → EUR, fremd oder nicht erkennbar. */
export function mapCurrency(raw: string | null): CurrencyVerdict {
  if (raw === null) return "unknown";
  const value = raw.trim().toLowerCase();
  if (value === "") return "unknown";
  if (EUR_SPELLINGS.has(value)) return "eur";
  if (FOREIGN_CURRENCY.test(raw) || /^[a-z]{3}$/.test(value)) return "foreign";
  return "unknown";
}

/** Steht in einem Betrag eine fremde Waehrung? */
export function hasForeignCurrency(raw: string | null): boolean {
  return raw !== null && FOREIGN_CURRENCY.test(raw);
}

// ---------------------------------------------------------------------------
// E2 — Belegart
// ---------------------------------------------------------------------------

/**
 * Ueberschrift → Belegart (BT-3, UNTDID 1001). Nur die drei Codes, die das
 * Modell aus Spec 17 kennt (380/381/384). Verglichen wird die normalisierte
 * Ueberschrift **als Ganzes**: „Rechnung" ist 380, „Abschlagsrechnung" oder
 * „Stornorechnung" sind es nicht ohne Weiteres und bleiben deshalb `null` — der
 * Nutzer entscheidet im Review.
 */
const DOCUMENT_KINDS: ReadonlyArray<[RegExp, 380 | 381 | 384]> = [
  [/^(rechnung|invoice|faktura|commercial invoice)$/, 380],
  [/^(gutschrift|credit note|gutschriftsanzeige|rechnungsgutschrift)$/, 381],
  [/^(korrekturrechnung|rechnungskorrektur|korrigierte rechnung|corrected invoice)$/, 384],
];

export function mapDocumentKind(raw: string | null): 380 | 381 | 384 | null {
  if (raw === null) return null;
  const value = raw
    .toLowerCase()
    .replace(/[^a-zäöüß ]/g, " ")
    .replace(/\b(nr|no|nummer|number)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (const [pattern, code] of DOCUMENT_KINDS) {
    if (pattern.test(value)) return code;
  }
  return null;
}

// ---------------------------------------------------------------------------
// E3 — Steuerkategorie (BT-118)
// ---------------------------------------------------------------------------

export type TaxCategory = "S" | "Z" | "E" | "AE" | "K" | "G";

/**
 * Vermerke, die eine 0-%-Gruppe eindeutig machen. Quelle der Wortlaute:
 * § 14a Abs. 5 UStG („Steuerschuldnerschaft des Leistungsempfaengers"),
 * § 14a Abs. 3 UStG (innergemeinschaftliche Lieferung), § 4 Nr. 1 Buchst. a/b
 * UStG (Ausfuhr / innergemeinschaftliche Lieferung), § 12 Abs. 3 UStG
 * (Nullsatz), § 4 UStG allgemein und § 19 UStG (steuerfrei/Kleinunternehmer,
 * in EN 16931 Kategorie E). Codes nach UNCL 5305 wie in Spec 17.
 */
const ZERO_RATE_NOTES: ReadonlyArray<[RegExp, TaxCategory]> = [
  [/steuerschuldnerschaft des leistungsempf|reverse.?charge|§\s*13\s*b/i, "AE"],
  [/innergemeinschaftliche (lieferung|leistung)|intra.?community|§\s*4\s*nr\.?\s*1\s*b|§\s*6\s*a/i, "K"],
  [/ausfuhrlieferung|export|§\s*4\s*nr\.?\s*1\s*a|§\s*6\s*ustg/i, "G"],
  [/nullsatz|zero.?rated|§\s*12\s*abs\.?\s*3/i, "Z"],
  [/steuerfrei|steuerbefreit|exempt|§\s*4\s*nr|§\s*19\s*ustg|kleinunternehmer/i, "E"],
];

/**
 * Kategorie einer Steuergruppe. Ein positiver Satz ist in EN 16931 immer `S`
 * (die anderen Kategorien tragen 0 %). Bei 0 % entscheidet der Vermerk — aber
 * nur, wenn **genau eine** Kategorie passt. Passen mehrere oder keine: `null`.
 */
export function mapTaxCategory(rate: Decimal | null, notes: ReadonlyArray<string | null>): TaxCategory | null {
  if (rate === null) return null;
  if (rate.greaterThan(0)) return "S";
  if (!rate.isZero()) return null;

  const text = notes.filter((n): n is string => n !== null).join(" ");
  const found = new Set<TaxCategory>();
  for (const [pattern, category] of ZERO_RATE_NOTES) {
    if (pattern.test(text)) found.add(category);
  }
  // „steuerfrei" steht oft neben dem spezifischeren Vermerk (z. B. „steuerfreie
  // innergemeinschaftliche Lieferung") — dann gilt der spezifischere.
  if (found.size > 1) found.delete("E");
  return found.size === 1 ? [...found][0] : null;
}

// ---------------------------------------------------------------------------
// E4 — Zahlenformat je Beleg
// ---------------------------------------------------------------------------

export type NumberFormat = "de" | "en" | "unknown";

/** Genau ein Trenner, gefolgt von genau drei Ziffern: `1.500` / `1,500`. */
const AMBIGUOUS = /^-?\d{1,3}[.,]\d{3}$/;
const DE_EVIDENCE = /\d,\d{1,2}$|\d\.\d{3},\d/;
const EN_EVIDENCE = /\d\.\d{1,2}$|\d,\d{3}\.\d/;
const DE_NUMBER = /^-?\d{1,3}(\.\d{3})*(,\d+)?$|^-?\d+(,\d+)?$/;
const EN_NUMBER = /^-?\d{1,3}(,\d{3})*(\.\d+)?$|^-?\d+(\.\d+)?$/;

function clean(raw: string): string {
  return raw.replace(/€/g, "").replace(/%/g, "").replace(/\bEUR\b/gi, "").replace(/\s/g, "").trim();
}

/**
 * Das Zahlenformat eines Belegs aus seinen **eindeutigen** Zahlen. Ein Beleg
 * mit `1.234,56` ist deutsch, einer mit `1,234.56` englisch. Widersprechen sich
 * die Zahlen oder gibt es keine eindeutige: `unknown`.
 */
export function detectNumberFormat(values: ReadonlyArray<string | null>): NumberFormat {
  let de = false;
  let en = false;
  for (const raw of values) {
    if (raw === null) continue;
    const value = clean(raw);
    if (AMBIGUOUS.test(value)) continue;
    if (DE_EVIDENCE.test(value)) de = true;
    if (EN_EVIDENCE.test(value)) en = true;
  }
  if (de && !en) return "de";
  if (en && !de) return "en";
  return "unknown";
}

export type NumberReading =
  | { kind: "number"; value: Decimal }
  | { kind: "ambiguous" }
  | { kind: "foreign_currency" }
  | { kind: "invalid" };

/**
 * Eine Zahl im Format des Belegs. Ohne bekanntes Format ist `1.500` bzw.
 * `1,500` **mehrdeutig** (1500 oder 1,5) und wird nicht gelesen — der Faktor
 * 1000 waere sonst still im Beleg (Review E4).
 */
export function readAmount(raw: string, format: NumberFormat): NumberReading {
  if (hasForeignCurrency(raw)) return { kind: "foreign_currency" };
  const value = clean(raw);
  if (value === "") return { kind: "invalid" };

  if (format === "unknown" && AMBIGUOUS.test(value)) return { kind: "ambiguous" };

  const asDe = () => new Decimal(value.replace(/\./g, "").replace(",", "."));
  const asEn = () => new Decimal(value.replace(/,/g, ""));

  if (format === "de") return DE_NUMBER.test(value) ? { kind: "number", value: asDe() } : { kind: "invalid" };
  if (format === "en") return EN_NUMBER.test(value) ? { kind: "number", value: asEn() } : { kind: "invalid" };

  // Unbekanntes Format, aber eindeutige Zahl: die Form entscheidet.
  if (DE_EVIDENCE.test(value) && DE_NUMBER.test(value)) return { kind: "number", value: asDe() };
  if (EN_EVIDENCE.test(value) && EN_NUMBER.test(value)) return { kind: "number", value: asEn() };
  if (/^-?\d+$/.test(value)) return { kind: "number", value: new Decimal(value) };
  return { kind: "invalid" };
}

// ---------------------------------------------------------------------------
// E5 — IBAN und USt-IdNr.
// ---------------------------------------------------------------------------

/**
 * IBAN-Laengen je Land (ISO 13616, SWIFT-IBAN-Register) fuer die Laender, die
 * hier realistisch vorkommen. Ein unbekanntes Land wird nur ueber die
 * Pruefziffer und den allgemeinen Rahmen (15–34) geprueft.
 */
const IBAN_LENGTH: Readonly<Record<string, number>> = {
  DE: 22, AT: 20, CH: 21, LI: 21, NL: 18, BE: 16, LU: 20, FR: 27, IT: 27, ES: 24,
  PT: 25, IE: 22, GB: 22, DK: 18, SE: 24, NO: 15, FI: 18, PL: 28, CZ: 24,
};

/** Pruefziffer nach ISO 13616 / ISO 7064 (mod 97 = 1). */
export function isValidIban(raw: string): boolean {
  const iban = raw.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const expected = IBAN_LENGTH[iban.slice(0, 2)];
  if (expected !== undefined && iban.length !== expected) return false;

  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/**
 * USt-IdNr.: Form, nicht Gueltigkeit (die prueft nur das BZSt/VIES, Spec 20
 * Out of Scope). Deutschland exakt `DE` + 9 Ziffern; andere Laender der
 * allgemeine Rahmen (Laendercode + 2–12 Zeichen).
 */
export function isValidVatId(raw: string): boolean {
  const id = raw.replace(/[\s.-]/g, "").toUpperCase();
  if (id.startsWith("DE")) return /^DE\d{9}$/.test(id);
  return /^(AT|BE|BG|CY|CZ|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK|XI|CH|GB|NO)[0-9A-Z+*]{2,12}$/.test(id);
}
