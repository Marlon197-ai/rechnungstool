import type {
  FieldConfidenceEntry,
  FieldConfidenceMap,
  ConfidenceReason,
} from "@/lib/import/extraction";

/**
 * Die Logik des Reviews (Spec 11) — framework-frei und ohne Datenbank.
 *
 * Hier steht die eine Frage, an der das Confirm-Gate haengt: **Welche Felder
 * muss der Nutzer aktiv bestaetigen, bevor aus dem Import eine Rechnung werden
 * darf?** Die Antwort gehoert nicht in eine Komponente — sie entscheidet
 * darueber, ob ein geratener Betrag stillschweigend in eine Rechnung wandert,
 * und muss ohne laufende App pruefbar sein.
 *
 * `rules/security.md`: „Jeder extrahierte Betrag wird dem User im Review gegen
 * die Quelle vorgelegt. **Nicht eindeutig extrahierbare Werte werden markiert,
 * nicht geraten.**"
 */

/**
 * Der Pfad, unter dem ein Feld in `field_confidence` steht (`buyer.name`,
 * `lines.0.quantity`) — und der Name desselben Felds im Formular
 * (`buyerName`, `lines[0].quantity`).
 *
 * Die beiden Schreibweisen existieren, weil die Extraktion ein verschachteltes
 * Objekt ist und das Formular flach. Die Uebersetzung steht **einmal** hier;
 * jede Komponente, die sie selbst nachbaut, waere die Stelle, an der eine
 * Markierung am falschen Feld landet.
 */
export function formFieldName(path: string): string {
  const line = /^lines\.(\d+)\.(.+)$/.exec(path);
  if (line) return `lines[${line[1]}].${line[2]}`;

  const buyer = /^buyer\.(.+)$/.exec(path);
  if (buyer) return `buyer${buyer[1][0].toUpperCase()}${buyer[1].slice(1)}`;

  return path;
}

/**
 * Felder, die es im Review-Formular gar nicht gibt.
 *
 * `invoiceNumber` und `documentTotals.*` werden extrahiert und koennen
 * markiert sein — sie haben aber kein Eingabefeld, weil sie nie in eine
 * Rechnung gelangen (die Nummer vergibt der Nummernkreis, die Summen die
 * Steuer-Engine). Ein Confirm-Gate, das ihre Bestaetigung verlangte, waere
 * unerfuellbar: Der Nutzer saehe kein Feld, das er bestaetigen koennte.
 */
const NOT_IN_FORM = /^(invoiceNumber|documentTotals\.)/;

export type PendingField = {
  /** Pfad in `field_confidence`, z. B. `lines.0.unitPrice`. */
  path: string;
  /** Feldname im Formular, z. B. `lines[0].unitPrice`. */
  field: string;
  reasons: ConfidenceReason[];
  /** Der abweichende Wert aus Pass 2, falls es einen gibt. */
  alternative?: string | null;
};

/**
 * Alle Felder, die bestaetigt werden muessen — in stabiler Reihenfolge.
 *
 * Stabil sortiert, weil die Liste im UI als Fortschritt gezeigt wird
 * („3 von 7 geprueft"). Eine Reihenfolge aus `Object.keys` waere zwar in der
 * Praxis konstant, aber nichts garantiert das ueber einen JSON-Roundtrip.
 */
export function pendingFields(confidence: FieldConfidenceMap | null): PendingField[] {
  if (!confidence) return [];

  return Object.entries(confidence)
    .filter(([path, entry]) => entry.level === "unsure" && !NOT_IN_FORM.test(path))
    .map(([path, entry]) => ({
      path,
      field: formFieldName(path),
      reasons: entry.reasons,
      ...(entry.alternative !== undefined ? { alternative: entry.alternative } : {}),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Darf bestaetigt werden?
 *
 * Genau dann, wenn jedes markierte Feld in `acknowledged` steht. Bewusst als
 * reine Funktion ueber **Mengen** statt als Zaehler: Ein Zaehler waere schon
 * dann zufrieden, wenn die richtige *Anzahl* bestaetigt ist, und der Nutzer
 * koennte ein Feld zweimal quittieren, ein anderes nie.
 */
export function canConfirm(
  pending: PendingField[],
  acknowledged: ReadonlySet<string>,
): boolean {
  return pending.every((field) => acknowledged.has(field.path));
}

/** Wie viele der markierten Felder sind erledigt? Fuer die Fortschrittsanzeige. */
export function acknowledgedCount(
  pending: PendingField[],
  acknowledged: ReadonlySet<string>,
): number {
  return pending.filter((field) => acknowledged.has(field.path)).length;
}

/**
 * Klartext zur Markierung — was der Nutzer lesen soll, wenn er wissen will,
 * *warum* ein Feld hervorgehoben ist.
 *
 * Jede Begruendung ist ein Satz, kein Kuerzel. Eine Markierung, die sich nicht
 * erklaeren laesst, wird zu Rauschen, und der Nutzer hoert auf hinzusehen —
 * genau das soll das Review verhindern.
 */
export const REASON_TEXT: Record<ConfidenceReason, string> = {
  pass_mismatch: "Zwei Leseversuche kamen zu verschiedenen Ergebnissen.",
  not_a_number: "Der Wert ließ sich nicht als Zahl lesen.",
  not_a_date: "Der Wert ließ sich nicht als Datum lesen.",
  missing: "Im Dokument nicht gefunden.",
  totals_mismatch:
    "Die Summe der Positionen weicht von der im Dokument ausgewiesenen Summe ab.",
};

export function reasonText(entry: Pick<FieldConfidenceEntry, "reasons">): string {
  return entry.reasons.map((reason) => REASON_TEXT[reason]).join(" ");
}

/** Sprechender Feldname fuers Review — fuer die Liste der offenen Punkte. */
export function fieldLabel(path: string): string {
  const line = /^lines\.(\d+)\.(.+)$/.exec(path);

  if (line) {
    const index = Number(line[1]) + 1;
    return `Position ${index}: ${LINE_LABEL[line[2]] ?? line[2]}`;
  }

  return HEAD_LABEL[path] ?? path;
}

const LINE_LABEL: Record<string, string> = {
  description: "Beschreibung",
  quantity: "Menge",
  unitPrice: "Einzelpreis",
  taxRate: "Steuersatz",
  unitCode: "Einheit",
};

const HEAD_LABEL: Record<string, string> = {
  issueDate: "Rechnungsdatum",
  serviceDate: "Leistungsdatum",
  buyerReference: "Leitweg-ID",
  notes: "Hinweis",
  "buyer.name": "Empfänger",
  "buyer.addressLine1": "Straße",
  "buyer.addressLine2": "Adresszusatz",
  "buyer.postalCode": "PLZ",
  "buyer.city": "Ort",
  "buyer.countryCode": "Land",
  "buyer.vatId": "USt-IdNr.",
  "buyer.email": "E-Mail",
};
