import {
  SMALL_BUSINESS_CATEGORY,
  type InvoiceDraft,
  type TaxCategory,
} from "@/lib/invoice/draft/schema";
import {
  decimal,
  normalizeRate,
  roundAmount,
  sum,
  toDecimal,
} from "@/lib/invoice/money";

/**
 * Steuer-Engine — die einzige Stelle, an der Betraege entstehen.
 *
 * Reine Funktionen: kein DB-Zugriff, keine Seiteneffekte, keine Ein-/Ausgabe.
 * Damit kann derselbe Code im Browser die Live-Summen zeigen und auf dem Server
 * die massgeblichen Werte berechnen — ohne dass die beiden auseinanderlaufen
 * koennen (Spec 05, AK "Live-Summen").
 *
 * ## Rundung — drei Stellen, nicht mehr
 *
 * Aus dem EN-16931-Schematron abgeleitet (`references/format-research.md` §1):
 *
 *   1. **Positions-Netto** (BT-131) = `Menge x Einzelpreis`, auf 2 NK.
 *   2. **Gruppensteuer** (BT-117) = `Basis x Satz`, auf 2 NK. Die Basis
 *      (BT-116) ist die Summe der *bereits gerundeten* Positions-Netto — sie
 *      wird nicht erneut gerundet, weil eine Summe zweistelliger Werte selbst
 *      exakt zweistellig ist. Genau hier entstuende sonst die Doppelrundung.
 *   3. **Summen** (BT-106/109/110/112/115) sind Summen bereits gerundeter
 *      Werte; `roundAmount` normalisiert dort nur noch die Darstellung.
 *
 * Zwischen 1 und 2 wird nichts gerundet, zwischen 2 und 3 ebenfalls nicht.
 */

/** Eine Steuergruppe nach BG-23. Schluessel ist (Kategorie, Satz). */
export type TaxGroup = {
  /** BT-118 */
  taxCategory: TaxCategory;
  /** BT-119, immer mit zwei Nachkommastellen ("19.00") */
  taxRate: string;
  /** BT-116 — Summe der Positions-Netto dieser Gruppe */
  taxableAmount: string;
  /** BT-117 — Basis x Satz, auf 2 NK */
  taxAmount: string;
  /** BT-120 — Befreiungsgrund im Klartext, nur bei befreiten Kategorien */
  exemptionReason: string | null;
};

export type InvoiceTotals = {
  /** BT-131 je Position, index-gleich zu `draft.lines` */
  lineNets: string[];
  /** BT-106 Summe aller Positions-Netto */
  lineTotal: string;
  /** BT-109 Gesamtbetrag ohne USt. */
  taxBasisTotal: string;
  /** BT-110 Gesamtbetrag der USt. */
  taxTotal: string;
  /** BT-112 Gesamtbetrag inkl. USt. */
  grandTotal: string;
  /** BT-115 faelliger Zahlbetrag */
  duePayable: string;
  /** BG-23 Aufschluesselung je Gruppe, stabil sortiert */
  groups: TaxGroup[];
};

/**
 * Kategorien, die ohne Steuer auskommen und stattdessen einen Befreiungsgrund
 * (BT-120) tragen muessen. `S` gehoert nicht dazu.
 */
export const EXEMPT_CATEGORIES: ReadonlySet<TaxCategory> = new Set<TaxCategory>([
  "Z",
  "E",
  "AE",
  "K",
  "G",
]);

/**
 * Kategorien, bei denen **keine Steuer erhoben wird** — im Unterschied zu
 * solchen, die mit `0 %` besteuert sind (Review 03.09.2026, Befunde S1/S2).
 *
 * Der Unterschied ist keine Spitzfindigkeit, er entscheidet ueber zwei Dinge:
 *
 *  - **Was auf dem Blatt steht.** Bei `Z` ist „Umsatzsteuer 0 % auf 850,00 €"
 *    die zutreffende Aussage; sie wegzulassen hiesse, den Beleg ueber die
 *    Umsatzsteuer schweigen zu lassen. Bei `E` (§ 19) waere dieselbe Zeile
 *    falsch — die Steuer wird nicht auf null gesetzt, sie wird gar nicht
 *    erhoben, und an ihre Stelle gehoert der Befreiungsgrund.
 *  - **Was § 14 Abs. 4 Nr. 8 UStG verlangt.** „Steuersatz **und** Steuerbetrag
 *    **oder** im Fall einer Steuerbefreiung ein Hinweis darauf": `Z` erfuellt
 *    den ersten Zweig (Satz 0 %, Betrag 0,00 €) und braucht keinen Hinweis.
 *    EN 16931 sieht das genauso — **BR-Z-10 verbietet** ihn dort sogar.
 *
 * Bis zum 03.09.2026 stand an beiden Stellen `EXEMPT_CATEGORIES`. Ein
 * `Z`-Beleg trug deshalb weder Spalte noch Betrag noch Hinweis (S2), und im
 * Ausgabepfad `pdf_only` forderte der Pflichtangaben-Check einen Grund, den
 * `exemptionReasonFor` fuer `Z` bewusst nie liefert — die Rechnung liess sich
 * nie festschreiben (S1).
 *
 * `EXEMPT_CATEGORIES` bleibt daneben bestehen: Sie beantwortet die andere
 * Frage — fuer welche Kategorien ueberhaupt ein Befreiungsgrund *vorgesehen*
 * ist (BG-23/BT-120).
 */
export const UNTAXED_CATEGORIES: ReadonlySet<TaxCategory> = new Set<TaxCategory>([
  "E",
  "AE",
  "K",
  "G",
]);

/**
 * Weist dieser Beleg ueberhaupt Steuerbetraege aus?
 *
 * `false` nur, wenn auf **jeder** Gruppe keine Steuer erhoben wird **und** der
 * Grund dafuer auf dem Beleg steht. Fehlt der Grund, bleibt die Spalte stehen:
 * Ein Blatt, das die Umsatzsteuer weder beziffert noch erklaert, ist die
 * schlechteste der drei Moeglichkeiten — lieber „0,00 €" als gar nichts.
 *
 * Steht hier und nicht im PDF-Builder, weil es eine steuerliche Aussage ist und
 * keine Layoutfrage; der Builder fragt sie ab, statt sie zu treffen
 * (`rules/code-conventions.md`: keine Rechenlogik im Generator).
 */
export function showsTaxAmounts(groups: readonly TaxGroup[]): boolean {
  return !(
    groups.length > 0 &&
    groups.every(
      (group) =>
        UNTAXED_CATEGORIES.has(group.taxCategory) && (group.exemptionReason?.trim() ?? "") !== "",
    )
  );
}

function groupKey(category: TaxCategory, rate: string): string {
  return `${category}|${rate}`;
}

/**
 * Was die Engine tatsaechlich braucht — nicht der ganze Draft.
 *
 * Die enge Signatur ist Absicht: Sie macht sichtbar, dass Betraege
 * ausschliesslich aus Positionen und dem Kleinunternehmer-Status entstehen, und
 * sie erlaubt der Live-Vorschau im Formular, dieselbe Engine mit einem noch
 * unvollstaendigen Stand aufzurufen (ohne Kaeufer, ohne Datum). Damit koennen
 * Anzeige und Server-Ergebnis gar nicht auseinanderlaufen — es ist derselbe
 * Code, nicht eine zweite Implementierung.
 */
export type TaxRelevantDraft = Pick<InvoiceDraft, "lines" | "smallBusiness">;

/**
 * Berechnet alle Betraege eines Entwurfs.
 *
 * Nachlaesse und Zuschlaege auf Dokumentebene (BG-20/21) sind im MVP nicht
 * vorgesehen; BT-107 und BT-108 sind deshalb konstant 0 und BT-109 faellt mit
 * BT-106 zusammen. Sobald es sie gibt, aendert sich genau diese eine Zeile.
 */
export function calculateTotals(draft: TaxRelevantDraft): InvoiceTotals {
  // --- 1) Positions-Netto (BT-131) ------------------------------------------
  const lineNets = draft.lines.map((line) =>
    roundAmount(toDecimal(line.quantity).times(toDecimal(line.unitPrice))),
  );

  // --- 2) Aggregation je Steuergruppe (BG-23) -------------------------------
  // Nach Steuersatz gruppiert, nicht positionsweise aufsummiert
  // (rules/invoicing.md). Eine Map haelt die Einfuegereihenfolge fest, damit
  // die Ausgabe deterministisch bleibt; sortiert wird trotzdem explizit.
  const buckets = new Map<
    string,
    { category: TaxCategory; rate: string; nets: string[] }
  >();

  draft.lines.forEach((line, index) => {
    const rate = normalizeRate(line.taxRate);
    const key = groupKey(line.taxCategory, rate);
    const bucket = buckets.get(key) ?? {
      category: line.taxCategory,
      rate,
      nets: [],
    };
    bucket.nets.push(lineNets[index]);
    buckets.set(key, bucket);
  });

  const groups: TaxGroup[] = [...buckets.values()]
    .map((bucket) => {
      // Summe bereits gerundeter Werte — exakt, keine zweite Rundung noetig.
      const taxableAmount = roundAmount(sum(bucket.nets));
      const taxAmount = roundAmount(
        toDecimal(taxableAmount).times(toDecimal(bucket.rate)).dividedBy(100),
      );

      return {
        taxCategory: bucket.category,
        taxRate: bucket.rate,
        taxableAmount,
        taxAmount,
        exemptionReason: EXEMPT_CATEGORIES.has(bucket.category)
          ? exemptionReasonFor(bucket.category, draft)
          : null,
      };
    })
    // Stabile Reihenfolge: hoher Satz zuerst, dann Kategorie. Ohne das
    // haengt die Byte-Stabilitaet des XML an der Eingabereihenfolge der
    // Positionen (Spec 06, AK "byte-stabiles XML").
    .sort((a, b) => {
      const byRate = decimal(b.taxRate).comparedTo(decimal(a.taxRate));
      return byRate !== 0 ? byRate : a.taxCategory.localeCompare(b.taxCategory);
    });

  // --- 3) Summen (BG-22) ----------------------------------------------------
  const lineTotal = roundAmount(sum(lineNets));
  // BT-109 = BT-106 - BT-107 + BT-108 (BR-CO-13). Ohne Dokument-Nachlaesse
  // und -Zuschlaege identisch mit BT-106.
  const taxBasisTotal = lineTotal;
  const taxTotal = roundAmount(sum(groups.map((g) => g.taxAmount)));
  const grandTotal = roundAmount(
    toDecimal(taxBasisTotal).plus(toDecimal(taxTotal)),
  );

  return {
    lineNets,
    lineTotal,
    taxBasisTotal,
    taxTotal,
    grandTotal,
    // BT-115 = BT-112 - BT-113 (Vorauszahlung). Vorauszahlungen sind out of
    // scope, damit sind die beiden gleich.
    duePayable: grandTotal,
    groups,
  };
}

/**
 * BT-120 im Klartext. Im Kleinunternehmer-Modus ist das der § 19-Hinweis aus
 * den Stammdaten — dort Pflichtangabe (`getProfileReadiness`).
 */
function exemptionReasonFor(
  category: TaxCategory,
  draft: TaxRelevantDraft,
): string | null {
  // BR-Z-10: Kategorie `Z` darf ausdruecklich *keinen* Befreiungsgrund tragen.
  // Deshalb steht hier eine Zulassungsliste und keine pauschale Zuweisung an
  // alle befreiten Kategorien.
  if (category === "Z") return null;

  if (category === SMALL_BUSINESS_CATEGORY && draft.smallBusiness.active) {
    return draft.smallBusiness.note?.trim() || null;
  }
  return null;
}
