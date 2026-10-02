import {
  incomingInvoiceSchema,
  MAX_INCOMING_LINES,
  type IncomingInvoice,
} from "@/lib/incoming/schema";
import { DECIMAL_STRING, toDecimal } from "@/lib/invoice/money";

/**
 * Gemeinsame Teile der Eingangsadapter (Spec 18): Ergebnisform, Fehlercodes und
 * die strikten Leser fuer Betraege und Daten.
 *
 * Ein Adapter **normalisiert nur** (guidelines 002/027): Er rechnet nichts nach,
 * er rundet nichts und er raet nichts. Was sich nicht verlustfrei in
 * `IncomingInvoice` ueberfuehren laesst, beendet den Lauf mit einem Code —
 * guidelines 016, hart scheitern statt raten. Die einzige Rechnung, die ein
 * Adapter ausfuehrt, ist das Aufsummieren mehrerer Positions-Nachlaesse zu der
 * einen Summe, die das Schema fuehrt (Σ BT-136 bzw. Σ BT-141) — mit Decimal.
 */

export type AdapterFailureCode =
  | "missing_root"
  | "unsupported_document_type"
  | "unsupported_currency"
  | "invalid_amount"
  | "invalid_date"
  | "too_many_lines"
  | "schema_invalid"
  | "adapter_failed";

/**
 * Hinweise, die ein Adapter am Beleg hinterlaesst, ohne den Lauf zu beenden.
 * Sie werden als `validation`-Befunde gespeichert — `code` folgt deshalb dem
 * Befund-CHECK `^[a-z][a-z0-9_]{0,63}$`.
 */
export type AdapterNotice = {
  code:
    | "zugferd_profile_without_lines"
    | "service_period_incomplete"
    | "service_period_dropped";
  severity: "warning" | "info";
};

export type AdapterResult =
  | { ok: true; invoice: IncomingInvoice; profileId: string | null; notices: AdapterNotice[] }
  | { ok: false; code: AdapterFailureCode; reason: string };

/** Intern: beendet einen Adapterlauf. Verlaesst nie das Modul `run()`. */
export class AdapterError extends Error {
  constructor(
    readonly code: AdapterFailureCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Wie viele Nachkommastellen eine Spalte haelt.
 *
 * Betraege (BT-106 ff., BT-131, Nachlaesse) stehen in `numeric(14,2)`, Mengen
 * und Einzelpreise in `numeric(14,4)`, Steuersaetze in `numeric(5,2)`. Ein Wert
 * mit mehr Stellen wuerde von Postgres **still gerundet** — der gespeicherte
 * Betrag waere dann nicht mehr der gelieferte. EN 16931 erlaubt fuer Betraege
 * ohnehin hoechstens zwei Stellen (BR-DEC-*); was mehr hat, ist kein gueltiger
 * Beleg und wird nicht still „repariert".
 */
export const SCALE = { amount: 2, price: 4, quantity: 4, rate: 2 } as const;

/**
 * Ein Dezimalwert aus dem Dokument, unveraendert als String — oder `null`,
 * wenn das Element fehlt. Ein vorhandener, aber unlesbarer Wert beendet den
 * Lauf: Er ist nicht „nicht da", er ist falsch.
 */
export function decimalField(
  raw: string | null,
  field: string,
  scale: number,
): string | null {
  if (raw === null) return null;

  const value = raw.trim();
  if (!DECIMAL_STRING.test(value)) {
    throw new AdapterError("invalid_amount", `${field}: „${shorten(value)}" ist kein Dezimalwert.`);
  }

  const fraction = value.split(".")[1] ?? "";
  if (fraction.length > scale) {
    throw new AdapterError(
      "invalid_amount",
      `${field} hat mehr als ${scale} Nachkommastellen und würde beim Speichern gerundet.`,
    );
  }

  return value;
}

/** Summe mehrerer gelieferter Betraege (Decimal), `null` wenn keiner da ist. */
export function sumAmounts(values: readonly string[]): string | null {
  if (values.length === 0) return null;
  return values.reduce((total, value) => total.plus(toDecimal(value)), toDecimal("0")).toFixed();
}

/** ISO-Datum `JJJJ-MM-TT` (UBL `cbc:*Date`). */
export function isoDateField(raw: string | null, field: string): string | null {
  if (raw === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new AdapterError("invalid_date", `${field}: Datum hat nicht das Format JJJJ-MM-TT.`);
  }
  return raw;
}

/**
 * CII-Datum: `udt:DateTimeString` mit `@format="102"` (JJJJMMTT).
 *
 * EN 16931 schreibt fuer Belegdaten genau dieses Format vor (die
 * KoSIT-Schematron prueft `DateTimeString[@format = '102']`). Ein anderes
 * Format ist kein Datum, das wir ohne Annahme lesen koennten.
 */
export function format102Field(
  value: string | null,
  format: string | null,
  field: string,
): string | null {
  if (value === null) return null;
  if (format !== "102" || !/^\d{8}$/.test(value)) {
    throw new AdapterError(
      "invalid_date",
      `${field}: Datum liegt nicht im Format 102 (JJJJMMTT) vor.`,
    );
  }
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
}

/** BT-3: nur Rechnung, Gutschrift und korrigierte Rechnung. */
export function documentType(raw: string | null): 380 | 381 | 384 {
  if (raw === "380" || raw === "381" || raw === "384") return Number(raw) as 380 | 381 | 384;
  throw new AdapterError(
    "unsupported_document_type",
    raw === null
      ? "Die Belegart (BT-3) fehlt."
      : `Belegart ${shorten(raw)} wird nicht verarbeitet — unterstützt sind 380, 381 und 384.`,
  );
}

/** BT-5: im MVP ausschliesslich EUR (`rules/invoicing.md`). */
export function requireEur(raw: string | null): "EUR" {
  if (raw === "EUR") return "EUR";
  throw new AdapterError(
    "unsupported_currency",
    raw === null
      ? "Die Rechnungswährung (BT-5) fehlt."
      : `Rechnungen in ${shorten(raw)} werden nicht verarbeitet — nur EUR.`,
  );
}

/** Grenze aus Spec 17, **vor** dem Abbilden geprueft — 10 000 Positionen sollen nicht erst gemappt werden. */
export function assertLineCount(count: number): void {
  if (count > MAX_INCOMING_LINES) {
    throw new AdapterError(
      "too_many_lines",
      `Der Beleg hat ${count} Positionen — verarbeitet werden höchstens ${MAX_INCOMING_LINES}.`,
    );
  }
}

/**
 * Leistungsdatum und -zeitraum in die Form des Schemas bringen.
 *
 * EN 16931 erlaubt einen Zeitraum mit nur einem Ende und erlaubt BT-72 neben
 * BG-14; Schema und DB-CHECK verlangen beides vollstaendig bzw. exklusiv
 * (Spec 17). Statt ein fehlendes Ende zu erfinden, faellt der Zeitraum weg und
 * der Beleg traegt einen Hinweis — die Pflichtangabenpruefung (Spec 20) sieht
 * dann ein fehlendes Leistungsdatum und meldet es.
 */
export function servicePeriodOf(
  serviceDate: string | null,
  start: string | null,
  end: string | null,
  notices: AdapterNotice[],
): { serviceDate: string | null; servicePeriod: { start: string; end: string } | null } {
  if (start === null && end === null) return { serviceDate, servicePeriod: null };

  if (start === null || end === null) {
    notices.push({ code: "service_period_incomplete", severity: "info" });
    return { serviceDate, servicePeriod: null };
  }

  if (serviceDate !== null) {
    notices.push({ code: "service_period_dropped", severity: "info" });
    return { serviceDate, servicePeriod: null };
  }

  return { serviceDate: null, servicePeriod: { start, end } };
}

/**
 * Der Abschluss jedes Adapters: zod entscheidet, ob das Ergebnis ein
 * `IncomingInvoice` ist. Die Meldung nennt den Pfad, nicht den Wert.
 */
export function finish(
  candidate: unknown,
  profileId: string | null,
  notices: AdapterNotice[],
): AdapterResult {
  const parsed = incomingInvoiceSchema.safeParse(candidate);

  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join(".") ?? "";
    return {
      ok: false,
      code: "schema_invalid",
      reason: `${issue?.message ?? "Ungültiger Beleg"}${path ? ` (${path})` : ""}.`,
    };
  }

  return { ok: true, invoice: parsed.data, profileId, notices };
}

/**
 * Macht aus jedem Abbruch ein Ergebnis — Adapter werfen nie (Spec 18).
 *
 * Auch ein unerwarteter Fehler wird nicht durchgereicht: Er stammt aus einem
 * fremden Dokument, und sein Text (oder ein Stacktrace) gehoert weder an den
 * Client noch ins Log. Der Code sagt, dass es kein bekannter Fall war.
 */
export function run(build: () => AdapterResult): AdapterResult {
  try {
    return build();
  } catch (error: unknown) {
    if (error instanceof AdapterError) {
      return { ok: false, code: error.code, reason: error.message };
    }
    return {
      ok: false,
      code: "adapter_failed",
      reason: "Der Beleg ließ sich nicht auswerten.",
    };
  }
}

/** Fremder Text in einer Meldung — gekuerzt, damit kein Dokumentinhalt in Fehlertexte laeuft. */
function shorten(value: string): string {
  return value.length > 20 ? `${value.slice(0, 20)}…` : value;
}
