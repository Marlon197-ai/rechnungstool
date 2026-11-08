import type { Decimal } from "decimal.js";
import type { z } from "zod";

import { readDate } from "@/lib/import/confidence";
import type { ConfidenceReason, FieldConfidenceMap } from "@/lib/import/extraction";
import { finish, run, SCALE, type AdapterResult } from "@/lib/incoming/adapters/common";
import type { IncomingExtraction } from "@/lib/incoming/extraction";
import {
  detectNumberFormat,
  mapCurrency,
  mapDocumentKind,
  mapTaxCategory,
  readAmount,
  type NumberFormat,
} from "@/lib/incoming/extraction-rules";
import { convertGrossLines } from "@/lib/incoming/gross-lines";
import { decimal } from "@/lib/invoice/money";
import {
  incomingBuyerSchema,
  incomingInvoiceSchema,
  incomingLineSchema,
  incomingSupplierSchema,
  incomingTaxBreakdownEntrySchema,
  type IncomingInvoice,
  type IncomingLine,
  type IncomingTaxBreakdownEntry,
} from "@/lib/incoming/schema";

/**
 * LLM-Extraktion → `IncomingInvoice` (Spec 19).
 *
 * Das Gegenstueck zu den XML-Adaptern, mit einer anderen Haltung zu Fehlern.
 * Ein XML-Adapter scheitert hart, weil ein unlesbarer Wert in einer
 * strukturierten Rechnung ein Mangel des Belegs ist. Hier ist ein unlesbarer
 * Wert der Normalfall eines kleinen Modells — und der Nutzer sitzt im Review
 * mit dem Original daneben. Deshalb: **Was sich nicht eindeutig lesen laesst,
 * wird `null` und markiert, nie geraten** (`rules/invoicing.md`). Der Lauf
 * scheitert nur an dem, was der Beleg als Ganzes nicht sein darf: eine fremde
 * Waehrung, kein erkennbarer Lieferant, ein Ergebnis, das zod nicht annimmt.
 *
 * Die Bewertung kommt herein und geht ergaenzt hinaus. Die Pfade bleiben die
 * der Extraktion (`servicePeriodStart`, `lines.0.unitCode`) — dieselben, die
 * `incomingRuleConfidence` und der Pass-Vergleich setzen und die das Review
 * anzeigt. Eine zweite Pfadsprache fuer dieselben Felder liefe auseinander.
 *
 * Gerechnet wird nichts. Betraege werden gelesen (Decimal, Format je Beleg,
 * Review E4) und als String abgelegt; ob Menge mal Preis den Zeilenbetrag
 * ergibt, entscheidet Spec 20 mit einem Befund. Einzige Ausnahme: eindeutig
 * brutto ausgewiesene Positionen werden auf netto umgerechnet
 * (`convertGrossLines`, guidelines 034) — mit Decimal, nie im Modell.
 */

export type LlmAdapterResult =
  | { ok: true; invoice: IncomingInvoice; confidence: FieldConfidenceMap }
  | { ok: false; code: LlmAdapterFailureCode; reason: string };

export type LlmAdapterFailureCode = "unsupported_currency" | "supplier_missing" | "schema_invalid" | "adapter_failed";

/**
 * Mengeneinheit → UN/ECE Rec 20. Dieselbe Tabelle wie auf der Ausgangsseite
 * (`invoice/adapters/file.ts`), aber **ohne** deren Rueckfall auf `C62`: Dort
 * ist die Einheit eine eigene Eingabe, die der Nutzer im Review bestaetigt;
 * hier waere „Stueck" fuer eine nicht erkannte Einheit eine Behauptung ueber
 * einen fremden Beleg. Unbekannt heisst `null` und markiert.
 */
const UNIT_CODES: Readonly<Record<string, string>> = {
  stück: "C62",
  stueck: "C62",
  stk: "C62",
  st: "C62",
  stunde: "HUR",
  stunden: "HUR",
  std: "HUR",
  h: "HUR",
  tag: "DAY",
  tage: "DAY",
  monat: "MON",
  monate: "MON",
  kg: "KGM",
  kilogramm: "KGM",
  g: "GRM",
  gramm: "GRM",
  km: "KMT",
  m: "MTR",
  meter: "MTR",
  liter: "LTR",
  l: "LTR",
  pauschal: "LS",
  psch: "LS",
};

const KNOWN_UNIT_CODES: ReadonlySet<string> = new Set([...Object.values(UNIT_CODES), "H87", "XPP", "SET", "MIN", "WEE", "ANN", "MTK", "MTQ", "TNE"]);

export function adaptLlmExtraction(
  result: IncomingExtraction,
  confidence: FieldConfidenceMap,
): LlmAdapterResult {
  // Die Bewertung wird kopiert, nicht veraendert: Der Aufrufer haelt die des
  // Extraktionslaufs, und die gehoert so in die Ereignisse, wie sie entstand.
  const map: FieldConfidenceMap = structuredClone(confidence);
  const mark = (path: string, reason: ConfidenceReason): void => {
    const entry = map[path];
    if (!entry) map[path] = { level: "unsure", reasons: [reason] };
    else if (!entry.reasons.includes(reason)) entry.reasons.push(reason);
  };
  const unmark = (path: string, reason: ConfidenceReason): void => {
    const entry = map[path];
    if (!entry) return;
    entry.reasons = entry.reasons.filter((existing) => existing !== reason);
    if (entry.reasons.length === 0) delete map[path];
  };

  // E1: Eine fremde Waehrung ist kein Lesefehler, sondern ein anderer Beleg —
  // jeder Betrag waere ein anderer Betrag (`rules/invoicing.md`: nur EUR).
  // Fehlt die Angabe oder ist sie nicht erkennbar, bleibt es EUR, markiert:
  // Das ist auf einer deutschen Rechnung der Normalfall, und das Review zeigt es.
  if (mapCurrency(result.currency) === "foreign" || hasForeignAmount(result)) {
    return {
      ok: false,
      code: "unsupported_currency",
      reason: "Die Rechnung lautet nicht auf Euro. Verarbeitet werden nur Rechnungen in EUR.",
    };
  }

  const supplierName = fitted(incomingSupplierSchema.shape.name, result.supplier.name?.trim() ?? null);
  if (supplierName === null) {
    // BR-06: Ohne Aussteller gibt es keinen Lieferanten-Stammsatz und keinen
    // Duplikatschluessel. Das Review koennte das heilen — aber ein Beleg ohne
    // Lieferanten liesse sich bis dahin keinem Stammsatz zuordnen.
    return {
      ok: false,
      code: "supplier_missing",
      reason: "Der Rechnungssteller ließ sich nicht lesen.",
    };
  }

  const format = detectNumberFormat([
    ...result.lines.flatMap((line) => [line.quantity, line.unitPrice, line.taxRate, line.lineNet]),
    ...result.taxBreakdown.flatMap((group) => [group.rate, group.basisAmount, group.taxAmount]),
    ...Object.values(result.documentTotals ?? {}),
  ]);

  const reader = new Reader(format, mark);

  const outcome: AdapterResult = run(() => {
    const documentType = mapDocumentKind(result.documentKind);
    if (documentType === null) mark("documentKind", "unknown_document_kind");

    const serviceDate = reader.date(result.serviceDate, "serviceDate");
    const periodStart = reader.date(result.servicePeriodStart, "servicePeriodStart");
    const periodEnd = reader.date(result.servicePeriodEnd, "servicePeriodEnd");
    let servicePeriod: IncomingInvoice["servicePeriod"] = null;

    if (periodStart !== null && periodEnd !== null && periodStart <= periodEnd && serviceDate === null) {
      servicePeriod = { start: periodStart, end: periodEnd };
    } else if (periodStart !== null || periodEnd !== null) {
      // Halber, verkehrter oder neben einem Leistungsdatum stehender Zeitraum:
      // Welcher Teil gilt, entscheidet der Nutzer, nicht dieser Code.
      mark("servicePeriodStart", "not_a_date");
      mark("servicePeriodEnd", "not_a_date");
    }

    // Viele Rechnungen drucken keinen Satz je Position, nur einen unten in der
    // Steueraufschluesselung. Das Modell schreibt dann gern „0" an jede
    // Position — das steht nicht im Dokument. Gibt es genau einen Satz ueber
    // 0 % und keine Position mit eigenem Satz, gilt dieser fuer alle
    // (guidelines 034, Punkt 7). Ein Hinweis an der Steuergruppe, nicht je Zeile.
    const lineRates = result.lines.map((line, index) =>
      reader.decimal(line.taxRate, `lines.${index}.taxRate`, SCALE.rate),
    );
    const breakdownRate =
      result.taxBreakdown.length === 1
        ? reader.decimal(result.taxBreakdown[0].rate, "taxBreakdown.0.rate", SCALE.rate)
        : null;
    const inheritRate =
      breakdownRate !== null &&
      breakdownRate.greaterThan(0) &&
      result.lines.length > 0 &&
      lineRates.every((rate) => rate === null || rate.isZero());
    if (inheritRate) mark("taxBreakdown.0.rate", "line_rate_from_breakdown");

    const lines: IncomingLine[] = result.lines.map((line, index) => {
      const path = `lines.${index}`;
      const taxRate = inheritRate ? breakdownRate : lineRates[index];
      const description = line.description.trim();
      if (description === "") mark(`${path}.description`, "missing");

      return reader.fit(incomingLineSchema, path, {
        position: index + 1,
        articleNumber: null,
        orderLineReference: null,
        // Eine Position ohne Bezeichnung bleibt stehen — ihr Betrag gehoert
        // zum Beleg. Der Platzhalter ist als fehlend markiert und im Review
        // sichtbar; er behauptet nichts ueber den Inhalt.
        description: description === "" ? `Position ${index + 1}` : description,
        quantity: reader.text(reader.decimal(line.quantity, `${path}.quantity`, SCALE.quantity)),
        unitCode: reader.unit(line.unitCode, `${path}.unitCode`),
        unitPrice: reader.text(reader.decimal(line.unitPrice, `${path}.unitPrice`, SCALE.price)),
        priceBaseQuantity: null,
        allowanceTotal: null,
        chargeTotal: null,
        taxRate: reader.text(taxRate),
        taxCategory: taxRate === null ? null : mapTaxCategory(taxRate, [result.taxNotes]),
        lineNet: reader.text(reader.decimal(line.lineNet, `${path}.lineNet`, SCALE.amount)),
      });
    });

    const taxBreakdown: IncomingTaxBreakdownEntry[] = [];
    result.taxBreakdown.forEach((group, index) => {
      const path = `taxBreakdown.${index}`;
      const rate = reader.decimal(group.rate, `${path}.rate`, SCALE.rate);
      const category = rate === null ? null : mapTaxCategory(rate, [group.exemptionReason, result.taxNotes]);
      // Ohne Kategorie keine Steuergruppe (BT-118 ist Pflicht). Die Zeile
      // faellt weg, der Satz ist markiert (`incomingRuleConfidence`, E3) — und
      // die Pruefung in Spec 20 sieht die fehlende Gruppe als Befund.
      if (category === null) {
        mark(`${path}.rate`, "unknown_tax_category");
        return;
      }
      taxBreakdown.push(
        reader.fit(incomingTaxBreakdownEntrySchema, path, {
          category,
          rate: reader.text(rate),
          basisAmount: reader.text(reader.decimal(group.basisAmount, `${path}.basisAmount`, SCALE.amount)),
          taxAmount: reader.text(reader.decimal(group.taxAmount, `${path}.taxAmount`, SCALE.amount)),
          exemptionReason: fitted(
            incomingTaxBreakdownEntrySchema.shape.exemptionReason,
            group.exemptionReason?.trim() || null,
          ),
        }),
      );
    });

    const totals = result.documentTotals;
    const total = (key: "lineTotal" | "taxTotal" | "grandTotal" | "duePayable") =>
      reader.text(reader.decimal(totals?.[key] ?? null, `documentTotals.${key}`, SCALE.amount));

    const supplier = result.supplier;
    const candidate: IncomingInvoice = {
      source: "pdf_llm",
      documentType: documentType ?? 380,
      currency: "EUR",
      externalNumber: reader.scalar(
        incomingInvoiceSchema.shape.externalNumber,
        result.externalNumber,
        "externalNumber",
      ),
      issueDate: reader.date(result.issueDate, "issueDate"),
      serviceDate: servicePeriod === null ? serviceDate : null,
      servicePeriod,
      buyerReference: reader.scalar(incomingInvoiceSchema.shape.buyerReference, result.buyerReference, "buyerReference"),
      purchaseOrderReference: reader.scalar(
        incomingInvoiceSchema.shape.purchaseOrderReference,
        result.purchaseOrderReference,
        "purchaseOrderReference",
      ),
      supplier: {
        name: supplierName,
        addressLine1: reader.scalar(incomingSupplierSchema.shape.addressLine1, supplier.addressLine1, "supplier.addressLine1"),
        addressLine2: reader.scalar(incomingSupplierSchema.shape.addressLine2, supplier.addressLine2, "supplier.addressLine2"),
        postalCode: reader.scalar(incomingSupplierSchema.shape.postalCode, supplier.postalCode, "supplier.postalCode"),
        city: reader.scalar(incomingSupplierSchema.shape.city, supplier.city, "supplier.city"),
        countryCode: reader.country(supplier.countryCode, "supplier.countryCode"),
        vatId: reader.scalar(incomingSupplierSchema.shape.vatId, compact(supplier.vatId), "supplier.vatId"),
        taxNumber: reader.scalar(incomingSupplierSchema.shape.taxNumber, supplier.taxNumber, "supplier.taxNumber"),
        iban: reader.scalar(incomingSupplierSchema.shape.iban, compact(supplier.iban), "supplier.iban"),
      },
      buyer: {
        name: reader.scalar(incomingBuyerSchema.shape.name, result.buyer.name, "buyer.name"),
        addressLine1: null,
        addressLine2: null,
        postalCode: null,
        city: null,
        countryCode: null,
        vatId: reader.scalar(incomingBuyerSchema.shape.vatId, compact(result.buyer.vatId), "buyer.vatId"),
      },
      lines,
      taxBreakdown,
      documentAllowanceCharges: [],
      documentTotals: {
        lineTotal: total("lineTotal"),
        allowanceTotal: null,
        chargeTotal: null,
        taxBasisTotal: null,
        taxTotal: total("taxTotal"),
        grandTotal: total("grandTotal"),
        prepaidAmount: null,
        roundingAmount: null,
        duePayable: total("duePayable"),
      },
    };

    // Bruttopositionen (guidelines 034, Punkt 7): nur der eindeutige Fall,
    // deterministisch mit Decimal. Ein Hinweis am Nettobetrag, eine Markierung
    // nur an der Position, die eine Rundungsdifferenz aufgenommen hat.
    const gross = convertGrossLines(candidate);
    if (gross !== null) {
      mark("documentTotals.lineTotal", "gross_lines_converted");
      for (const index of gross.adjusted) mark(`lines.${index}.lineNet`, "gross_rounding_adjusted");
      // Die Summen-Gegenprobe (`incomingRuleConfidence`) lief vor dem Adapter
      // auf den Bruttowerten und schlug deshalb an jeder Position an. Nach der
      // Umrechnung gehen die Summen per Konstruktion auf — nur dieser Grund
      // faellt weg, jeder andere bleibt stehen.
      lines.forEach((_, index) => {
        for (const field of ["quantity", "unitPrice"] as const) unmark(`lines.${index}.${field}`, "totals_mismatch");
      });
      // Der Kandidat aus Pass 2 ist ein Bruttowert; das Feld zeigt jetzt netto.
      // Uebernaehme der Nutzer ihn unveraendert, stuende brutto im Nettofeld.
      // Also derselbe Rechenweg — und ein unlesbarer Kandidat entfaellt.
      gross.lines.forEach((line, index) => {
        if (line.taxRate === null) return;
        const factor = reader.factorOf(line.taxRate);
        for (const [field, places] of [["unitPrice", SCALE.price], ["lineNet", SCALE.amount]] as const) {
          const entry = map[`lines.${index}.${field}`];
          if (!entry || typeof entry.alternative !== "string") continue;
          entry.alternative = reader.netAlternative(entry.alternative, factor, places);
        }
      });
    }

    return finish(gross === null ? candidate : { ...candidate, lines: gross.lines }, null, []);
  });

  if (!outcome.ok) {
    return {
      ok: false,
      code: outcome.code === "schema_invalid" ? "schema_invalid" : "adapter_failed",
      reason: outcome.reason,
    };
  }

  return { ok: true, invoice: outcome.invoice, confidence: renumberTaxGroups(map, result) };
}

/**
 * Markierungen der Steueraufschluesselung auf die uebernommenen Gruppen
 * umschreiben.
 *
 * Eine Gruppe ohne eindeutige Kategorie faellt weg (oben); alle folgenden
 * ruecken damit eine Stelle vor. Bliebe die Bewertung an den alten Indizes,
 * saesse die Markierung der verworfenen Gruppe auf der naechsten — eine
 * Pruefung behauptet, wo keine stattfand (dieselbe Falle wie Befund S1 aus
 * dem Review zu Spec 11). Die verworfene Gruppe behaelt ihre Markierung unter
 * `taxBreakdownDropped.<Originalindex>`: Sie hat kein Feld mehr, soll aber im
 * Review sichtbar bleiben.
 */
function renumberTaxGroups(map: FieldConfidenceMap, result: IncomingExtraction): FieldConfidenceMap {
  const kept = new Map<number, number>();
  let next = 0;
  result.taxBreakdown.forEach((_, index) => {
    if (!(map[`taxBreakdown.${index}.rate`]?.reasons.includes("unknown_tax_category") ?? false)) {
      kept.set(index, next);
      next += 1;
    }
  });

  const renumbered: FieldConfidenceMap = {};
  for (const [path, entry] of Object.entries(map)) {
    const group = /^taxBreakdown\.(\d+)\.(.+)$/.exec(path);
    if (!group) {
      renumbered[path] = entry;
      continue;
    }
    const target = kept.get(Number(group[1]));
    renumbered[
      target === undefined ? `taxBreakdownDropped.${group[1]}.${group[2]}` : `taxBreakdown.${target}.${group[2]}`
    ] = entry;
  }
  return renumbered;
}

/** Steht in irgendeinem Betrag ein fremdes Waehrungszeichen? (E1) */
function hasForeignAmount(result: IncomingExtraction): boolean {
  const values = [
    ...result.lines.flatMap((line) => [line.unitPrice, line.lineNet]),
    ...result.taxBreakdown.flatMap((group) => [group.basisAmount, group.taxAmount]),
    ...Object.values(result.documentTotals ?? {}),
  ];
  return values.some((raw) => raw !== null && readAmount(raw, "unknown").kind === "foreign_currency");
}

/** IBAN und USt-IdNr. stehen auf Papier gern gruppiert: `DE89 3704 …`. */
function compact(raw: string | null): string | null {
  return raw === null ? null : raw.replace(/\s/g, "").toUpperCase();
}

/** Wert gegen das Feld-Schema des Ziels — passt er nicht, `null`. */
function fitted<T>(schema: z.ZodType<T>, value: unknown): T | null {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Liest und markiert — alles mit demselben Zahlenformat und derselben Bewertung. */
class Reader {
  constructor(
    private readonly format: NumberFormat,
    private readonly mark: (path: string, reason: ConfidenceReason) => void,
  ) {}

  /**
   * Eine Zahl im Format des Belegs, mit hoechstens `scale` Nachkommastellen.
   * Mehr Stellen wuerde Postgres still runden (`SCALE`) — dann waere der
   * gespeicherte Wert nicht mehr der gelesene.
   */
  decimal(raw: string | null, path: string, scale: number): Decimal | null {
    if (raw === null || raw.trim() === "") return null;
    const reading = readAmount(raw, this.format);
    if (reading.kind !== "number") {
      this.mark(path, reading.kind === "ambiguous" ? "ambiguous_number" : "not_a_number");
      return null;
    }
    if (reading.value.decimalPlaces() > scale) {
      this.mark(path, "not_a_number");
      return null;
    }
    return reading.value;
  }

  /** 1 + Satz/100 — der Teiler von brutto auf netto (guidelines 034, Punkt 7). */
  factorOf(rate: string): Decimal {
    return decimal(rate).dividedBy(100).plus(1);
  }

  /**
   * Ein Bruttokandidat aus Pass 2 als Nettowert, so geschrieben, wie das
   * Review Betraege zeigt (Komma). `null`, wenn er sich nicht lesen laesst —
   * dann wird kein Kandidat angeboten statt eines falschen.
   */
  netAlternative(raw: string, factor: Decimal, places: number): string | null {
    const reading = readAmount(raw, this.format);
    if (reading.kind !== "number") return null;
    return decimal(reading.value.toString())
      .dividedBy(factor)
      .toDecimalPlaces(places, 4 /* ROUND_HALF_UP */)
      .toString()
      .replace(".", ",");
  }

  text(value: Decimal | null): string | null {
    return value === null ? null : value.toFixed();
  }

  date(raw: string | null, path: string): string | null {
    if (raw === null || raw.trim() === "") return null;
    const iso = readDate(raw);
    // `readDate` liest auch 1999 oder 2150; das Schema nimmt nur 2000–2099.
    if (iso === null || fitted(incomingInvoiceSchema.shape.issueDate, iso) === null) {
      this.mark(path, "not_a_date");
      return null;
    }
    return iso;
  }

  /** Text gegen die Feldgrenze des Ziels. Zu lang heisst `null`, nicht abgeschnitten. */
  scalar(schema: z.ZodType<string | null>, raw: string | null, path: string): string | null {
    const value = raw?.trim() || null;
    if (value === null) return null;
    const result = fitted(schema, value);
    if (result === null) this.mark(path, "unrecognized_value");
    return result;
  }

  country(raw: string | null, path: string): string | null {
    const value = raw?.trim().toUpperCase() || null;
    if (value === null) return null;
    if (/^[A-Z]{2}$/.test(value)) return value;
    if (value === "DEUTSCHLAND" || value === "GERMANY") return "DE";
    this.mark(path, "unrecognized_value");
    return null;
  }

  unit(raw: string | null, path: string): string | null {
    const value = raw?.trim() || null;
    if (value === null) return null;
    const mapped = UNIT_CODES[value.toLowerCase().replace(/[.\s]/g, "")];
    if (mapped) return mapped;
    // Ein Code, der schon dasteht (`C62`, `HUR`), wird uebernommen — aber nur
    // ein bekannter. Drei beliebige Grossbuchstaben sind noch kein Rec-20-Code.
    const upper = value.toUpperCase();
    if (KNOWN_UNIT_CODES.has(upper)) return upper;
    this.mark(path, "unrecognized_value");
    return null;
  }

  /**
   * Eine ganze Zeile gegen ihr Schema. Faellt ein Wert durch eine Grenze, die
   * die Einzelleser nicht kennen (Betragsbereich), wird genau dieses Feld
   * `null` und markiert — die Zeile bleibt.
   */
  fit<T extends Record<string, unknown>>(schema: z.ZodType<T>, path: string, value: T): T {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;

    const copy: Record<string, unknown> = { ...value };
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (typeof key === "string" && key in copy && copy[key] !== null) {
        copy[key] = null;
        this.mark(`${path}.${key}`, "not_a_number");
      }
    }
    return copy as T;
  }
}
