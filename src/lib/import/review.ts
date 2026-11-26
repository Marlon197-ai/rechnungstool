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
  /**
   * Pfad in `field_confidence`, z. B. `lines.0.unitPrice` — die Sicht des
   * **Dokuments**. Die Zahl darin ist der Ursprungsindex der Position, nicht
   * ihre Stelle im Formular. Der Pfad ist zugleich der Schluessel, unter dem
   * der Nutzer quittiert; er darf sich deshalb nie aendern.
   */
  path: string;
  /**
   * Feldname im Formular, z. B. `lines[0].unitPrice` — die Sicht der
   * **Oberflaeche**. Bei Positionen zeigt die Zahl auf die aktuelle Stelle in
   * der Liste; siehe `resolvePending`.
   */
  field: string;
  /** Klartext fuer die Liste der offenen Punkte, z. B. `Position 1: Menge`. */
  label: string;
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
      label: fieldLabel(path),
      reasons: entry.reasons,
      ...(entry.alternative !== undefined ? { alternative: entry.alternative } : {}),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Wo eine Position aus dem Dokument im Formular gelandet ist.
 *
 * Ein Eintrag je **aktueller** Position: der Ursprungsindex aus der
 * Extraktion — oder `null` fuer eine Position, die der Nutzer im Review selbst
 * angelegt hat.
 */
export type LineOrigins = ReadonlyArray<number | null>;

const LINE_PATH = /^lines\.(\d+)\.(.+)$/;

/**
 * Markierungen auf den aktuellen Stand der Positionsliste abbilden.
 *
 * **Warum es diese Funktion braucht** (Review 01.09.2026, Befund S1). Eine
 * Markierung haengt am Zeilenindex des Dokuments, die Positionsliste im Review
 * ist aber veraenderbar. Ohne diese Abbildung passieren zwei Dinge, beide
 * still:
 *
 * - Der Nutzer loescht die markierte Position. Ihr Eingabefeld verschwindet,
 *   die Forderung bleibt — das Gate ist zu und es gibt keinen Weg mehr, es zu
 *   oeffnen. Eine Sackgasse, aus der nur ein Reload half.
 * - Der Nutzer loescht eine Position **davor**. Die Markierung bliebe am alten
 *   Index haengen und saesse damit auf einem fremden Wert — schlimmer als
 *   keine Markierung, weil sie Pruefung behauptet, wo keine stattfand.
 *
 * Die Regel dahinter: **Markiert wird ein Wert, nicht eine Zeilennummer.** Ist
 * der Wert nicht mehr Teil der Rechnung, gibt es nichts zu bestaetigen; ist er
 * es noch, muss die Markierung ihm folgen. Beides faellt hier zusammen, weil
 * beides dieselbe Abbildung ist.
 *
 * Kopf- und Empfaengerfelder gehen unveraendert durch — sie haengen an keiner
 * Position. `path` bleibt in jedem Fall der Dokumentpfad: Er ist der
 * Quittungsschluessel, und eine bereits gegebene Bestaetigung darf durch das
 * Loeschen einer *anderen* Zeile nicht verfallen.
 */
export function resolvePending(
  pending: PendingField[],
  origins: LineOrigins,
): PendingField[] {
  const positionOf = new Map<number, number>();
  origins.forEach((origin, index) => {
    if (origin !== null) positionOf.set(origin, index);
  });

  const resolved: PendingField[] = [];

  for (const field of pending) {
    const line = LINE_PATH.exec(field.path);
    if (!line) {
      resolved.push(field);
      continue;
    }

    const position = positionOf.get(Number(line[1]));
    if (position === undefined) continue;

    resolved.push({
      ...field,
      field: `lines[${position}].${line[2]}`,
      label: fieldLabel(`lines.${position}.${line[2]}`),
    });
  }

  return resolved;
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
/**
 * Gruende, die auf einen Manipulationsversuch am Dokument hindeuten
 * (Review PR38 N1).
 */
const SECURITY_REASONS: ReadonlySet<string> = new Set(["instruction_text_removed", "hidden_text_removed"]);

/**
 * Muss diese Markierung **einzeln** bestaetigt werden? (Review PR38 N1,
 * Nutzerentscheidung 24.11.2026)
 *
 * Der Sammelhaken (guidelines 034) bleibt fuer Lese- und Rundungshinweise.
 * Eine Markierung wegen Anweisungs- oder unsichtbarem Text, und jede an der
 * IBAN, gehoert nicht in denselben Klick wie siebzig Bruttohinweise: Dort
 * entscheidet sich, wohin Geld fliesst.
 */
export function needsOwnAcknowledgement(entry: { path: string; reasons: readonly string[] }): boolean {
  return entry.path === "supplier.iban" || entry.reasons.some((reason) => SECURITY_REASONS.has(reason));
}

/**
 * Der Sammelhaken: setzt oder loescht nur Markierungen ohne eigene
 * Bestaetigungspflicht. Einzeln bestaetigte bleiben, wie sie sind.
 */
export function bulkAcknowledge(
  pending: ReadonlyArray<{ path: string; reasons: readonly string[] }>,
  current: ReadonlySet<string>,
  checked: boolean,
): Set<string> {
  const next = new Set(current);
  for (const entry of pending) {
    if (needsOwnAcknowledgement(entry)) continue;
    if (checked) next.add(entry.path);
    else next.delete(entry.path);
  }
  return next;
}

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
  second_pass_failed:
    "Die Kontrolllesung war nicht möglich — der Wert wurde nur einmal gelesen.",
  not_a_number: "Der Wert ließ sich nicht als Zahl lesen.",
  not_a_date: "Der Wert ließ sich nicht als Datum lesen.",
  missing: "Im Dokument nicht gefunden.",
  totals_mismatch:
    "Die Summe der Positionen weicht von der im Dokument ausgewiesenen Summe ab.",
  foreign_currency: "Der Beleg ist nicht in Euro. Verarbeitet werden nur Rechnungen in EUR.",
  ambiguous_number:
    "Die Zahl ist mehrdeutig (z. B. 1.500 oder 1,500 — tausend fünfhundert oder eineinhalb).",
  unknown_document_kind: "Die Belegart (Rechnung, Gutschrift, Korrektur) ließ sich nicht eindeutig bestimmen.",
  unknown_tax_category:
    "Die Steuerart dieser Gruppe ist nicht eindeutig (z. B. steuerfrei oder Reverse Charge).",
  invalid_iban: "Die IBAN hat eine ungültige Prüfziffer oder Länge.",
  invalid_vat_id: "Die USt-IdNr. hat nicht die erwartete Form.",
  unrecognized_value:
    "Der Wert wurde gelesen, passt aber in keine bekannte Form (z. B. Einheit, Ländercode oder zu lang).",
  gross_lines_converted:
    "Die Positionen waren brutto ausgewiesen und wurden auf netto umgerechnet — Einzelpreise und Positionsbeträge weichen deshalb vom Dokument ab.",
  gross_rounding_adjusted:
    "Beim Umrechnen von brutto auf netto entstand eine Rundungsdifferenz; diese Position hat sie aufgenommen.",
  line_rate_from_breakdown:
    "Die Positionen tragen keinen eigenen Steuersatz; der einzige Satz der Steueraufschlüsselung wurde für alle übernommen.",
  instruction_text_removed:
    "Im Dokument stand Text, der sich wie eine Anweisung an das Lesemodell richtete. Er wurde vor dem Lesen entfernt — diesen Wert bitte besonders sorgfältig gegen das Dokument prüfen.",
  hidden_text_removed:
    "Das Dokument enthält unsichtbaren Text (z. B. weiße Schrift auf weißem Grund). Er wurde vor dem Lesen entfernt — diesen Wert bitte besonders sorgfältig gegen das sichtbare Dokument prüfen.",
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
  buyerReference: "Leitweg-ID / Käuferreferenz",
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
