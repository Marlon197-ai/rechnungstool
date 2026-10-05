/**
 * XML → Baum. Nichts weiter.
 *
 * Dieses Modul kennt keine Business Terms und keine Rechnung. Es liefert den
 * Adaptern (`adapters/cii.ts`, `ubl.ts`) eine lesbare Struktur und garantiert
 * dabei genau zwei Dinge:
 *
 *   1. **Kein Wert wird zu einer Zahl.** `parseTagValue` ist ausgeschaltet.
 *      Das ist hier keine Feineinstellung, sondern die Geldregel aus
 *      `rules/code-conventions.md`: `119.00` als `number` ist bereits beim
 *      Parsen kein exakter Wert mehr, und ein Betrag, der einmal durch einen
 *      Float gelaufen ist, laesst sich nicht zurueckholen.
 *   2. **Keine DTD-Entity wird aufgeloest.** `processEntities` ist
 *      ausgeschaltet — der zweite Riegel hinter der textuellen Sperre aus
 *      `detect.ts`. Aufgeloest werden beim Lesen nur die fuenf vordefinierten
 *      Entities und numerische Zeichenreferenzen (`decodeXmlReferences`).
 *
 * Aufgerufen wird es erst, **nachdem** `detectXmlSyntax` das Dokument
 * freigegeben hat. Umgekehrte Reihenfolge waere der Fehler, den die Haertung
 * verhindern soll.
 */

import { XMLParser, XMLValidator } from "fast-xml-parser";

/**
 * Ein Knoten des geparsten Baums.
 *
 * `unknown` und nicht `any`: Was in einer hochgeladenen Datei steht,
 * bestimmt nicht diese Anwendung. Jeder Zugriff geht deshalb ueber die
 * Helfer unten, die den Typ pruefen statt ihn zu behaupten
 * (`rules/code-conventions.md`: „Externe Daten sind `unknown`").
 */
export type XmlNode = { readonly [key: string]: unknown };

export type XmlParseResult =
  | { ok: true; root: XmlNode }
  | { ok: false; code: "xml_malformed" | "xml_too_deep"; reason: string };

/** Praefix fuer Attribute im Baum — `@unitCode` statt einer Sonderstruktur. */
const ATTRIBUTE_PREFIX = "@";

/** Schluessel, unter dem der Textinhalt eines Elements mit Attributen steht. */
export const TEXT_KEY = "#text";

/**
 * Optionen, jede einzeln begruendet.
 *
 * Die Defaults von `fast-xml-parser` 5.10.1 sind fuer HTML-nahe Aufgaben
 * gewaehlt und hier an drei Stellen schaedlich — nachgelesen in
 * `node_modules/fast-xml-parser/src/xmlparser/OptionsBuilder.js`, nicht
 * angenommen.
 */
const PARSER_OPTIONS = {
  /**
   * Default waere `true` — und damit `<ram:ChargeAmount>119.00</…>` als
   * `119` (Number). Siehe Modulkopf: das ist die Geldregel, nicht Geschmack.
   */
  parseTagValue: false,

  /** Attribute werden gebraucht: `@unitCode` (BT-130), `@currencyID` (BT-110). */
  ignoreAttributes: false,
  attributeNamePrefix: ATTRIBUTE_PREFIX,

  /** Aus demselben Grund wie `parseTagValue` — Default ist hier schon `false`, explizit trotzdem. */
  parseAttributeValue: false,

  /**
   * Zweiter Riegel gegen Entity-Expansion. Der erste ist textuell
   * (`detect.ts`) und haengt nicht an dieser Option — genau deshalb steht sie
   * hier zusaetzlich und nicht stattdessen.
   */
  processEntities: false,
  htmlEntities: false,

  /**
   * **Namensraum-Praefixe fallen weg.** Zulaessig, weil die Syntax zu diesem
   * Zeitpunkt bereits feststeht: `detectXmlSyntax` hat den Namensraum der
   * Wurzel geprueft, bevor hier irgendetwas geparst wird. Innerhalb eines
   * CII- oder UBL-Dokuments sind die lokalen Namen je Ebene eindeutig, und
   * der Adapter wird damit unabhaengig davon, ob die Quelle `rsm:`, `ram:`
   * oder etwas Eigenes schreibt — Praefixe sind Konvention, nicht Vorschrift.
   */
  removeNSPrefix: true,

  /** Leerraum um Werte ist Formatierung der Quelle, kein Inhalt. */
  trimValues: true,

  /**
   * Bewusst **nicht** gesetzt: `isArray`. Ob eine Position einmal oder
   * zwanzigmal vorkommt, entscheidet die Quelle; der Baum bildet das
   * unterschiedlich ab. Die Adapter loesen das ueber `toArray()` an der
   * Stelle, an der sie den Wert lesen — eine Liste von Pfaden hier waere eine
   * zweite Stelle, an der dieselbe Struktur beschrieben wird.
   */
} as const;

/**
 * Parst ein bereits freigegebenes Dokument.
 *
 * `XMLValidator` laeuft **vor** dem Parser: `XMLParser` ist tolerant und
 * liefert fuer manches kaputte Dokument klaglos einen Teilbaum. Ein halb
 * gelesener Beleg ist aber schlimmer als ein abgelehnter — er sieht aus wie
 * eine Rechnung und ist keine (guidelines 016: hart scheitern statt raten).
 */
export function parseInvoiceXml(text: string): XmlParseResult {
  const validation = XMLValidator.validate(text, { allowBooleanAttributes: false });

  if (validation !== true) {
    return {
      ok: false,
      code: "xml_malformed",
      // Nur Code und Position — die Meldung der Bibliothek kann Dokumentinhalt
      // enthalten, und der gehoert nicht in eine Antwort und nicht ins Log
      // (`rules/security.md`).
      reason: `Die Datei ist kein wohlgeformtes XML (Zeile ${validation.err.line}).`,
    };
  }

  // Der Parser wirft u. a. bei zu tiefer Verschachtelung (Grenze
  // `maxNestedTags`, Voreinstellung 100 — eine XRechnung kommt mit gut einem
  // Dutzend Ebenen aus). Der Validator davor laesst solche Dokumente durch.
  // Eine Ausnahme hier darf die Stufe nicht abbrechen (Review Spec 18, D3):
  // sie wird ein Code, nie ein 500 mit haengendem Job.
  let parsed: unknown;
  try {
    parsed = new XMLParser(PARSER_OPTIONS).parse(text);
  } catch (error: unknown) {
    const tooDeep = error instanceof Error && /nested/i.test(error.message);
    return {
      ok: false,
      code: tooDeep ? "xml_too_deep" : "xml_malformed",
      reason: tooDeep
        ? "Die Datei ist zu tief verschachtelt für eine Rechnung."
        : "Die Datei enthaelt keine auswertbare XML-Struktur.",
    };
  }

  if (!isNode(parsed)) {
    return {
      ok: false,
      code: "xml_malformed",
      reason: "Die Datei enthaelt keine auswertbare XML-Struktur.",
    };
  }

  return { ok: true, root: parsed };
}

/** Ist das ein Knoten und kein Blattwert? */
export function isNode(value: unknown): value is XmlNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Kindknoten unter `name`, oder `null`.
 *
 * Kommt `name` mehrfach vor, ist das erste Vorkommen gemeint — fuer
 * Wiederholungen gibt es `children()`.
 */
export function child(node: XmlNode | null, name: string): XmlNode | null {
  if (!node) return null;

  const value = node[name];
  if (Array.isArray(value)) return isNode(value[0]) ? value[0] : null;

  return isNode(value) ? value : null;
}

/**
 * Folgt einem Pfad von Kindknoten: `descend(root, "Invoice", "LegalMonetaryTotal")`.
 *
 * Bricht beim ersten fehlenden Glied ab und liefert `null`. Ein fehlendes
 * Element ist auf der **Eingangsseite** der Normalfall, kein Fehler — was
 * fehlt, wird spaeter ein Befund (Spec 20) und nicht hier eine Ausnahme.
 */
export function descend(node: XmlNode | null, ...names: readonly string[]): XmlNode | null {
  return names.reduce<XmlNode | null>((current, name) => child(current, name), node);
}

/**
 * Alle Kindknoten unter `name` als Liste — auch wenn es genau einer ist.
 *
 * Das ist die Stelle, an der die Uneinheitlichkeit des Baums aufgeloest wird
 * (siehe `isArray` in den Optionen).
 */
export function children(node: XmlNode | null, name: string): readonly XmlNode[] {
  if (!node) return [];
  return toArray(node[name]).filter(isNode);
}

/** Einzelwert oder Liste → Liste. Leer, wenn nichts da ist. */
export function toArray(value: unknown): readonly unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * Textinhalt eines Elements als **String**, getrimmt, oder `null`.
 *
 * Drei Formen kommen aus dem Parser, je nachdem ob das Element Attribute hat
 * und ob der Wert leer ist. Alle drei landen hier, damit kein Adapter sie
 * einzeln behandelt — und damit keiner versehentlich `String(value)` auf ein
 * Objekt anwendet und `"[object Object]"` in ein Rechnungsfeld schreibt.
 */
export function text(node: XmlNode | null, name: string): string | null {
  if (!node) return null;

  const raw = Array.isArray(node[name]) ? toArray(node[name])[0] : node[name];

  if (typeof raw === "string") return normalize(raw);
  if (typeof raw === "number" || typeof raw === "boolean") return normalize(String(raw));

  if (isNode(raw)) {
    const inner = raw[TEXT_KEY];
    if (typeof inner === "string") return normalize(inner);
    if (typeof inner === "number" || typeof inner === "boolean") return normalize(String(inner));
  }

  return null;
}

/** Textinhalt des Knotens selbst (nicht eines Kindes). */
export function ownText(node: XmlNode | null): string | null {
  if (!node) return null;

  const inner = node[TEXT_KEY];
  if (typeof inner === "string") return normalize(inner);
  if (typeof inner === "number" || typeof inner === "boolean") return normalize(String(inner));

  return null;
}

/** Attributwert als String, oder `null`. `name` ohne Praefix: `attr(n, "unitCode")`. */
export function attr(node: XmlNode | null, name: string): string | null {
  if (!node) return null;

  const raw = node[`${ATTRIBUTE_PREFIX}${name}`];
  if (typeof raw === "string") return normalize(raw);
  if (typeof raw === "number" || typeof raw === "boolean") return normalize(String(raw));

  return null;
}

/** Leerstring ist kein Wert — sonst steht in der Datenbank `""` statt `null`. */
function normalize(value: string): string | null {
  const trimmed = decodeXmlReferences(value).trim();
  return trimmed === "" ? null : trimmed;
}

/** Die fuenf Entities, die XML ohne DTD kennt (XML 1.0, Abschnitt 4.6). */
const PREDEFINED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const REFERENCE_PATTERN = /&(?:#x([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([a-zA-Z]+));/g;

/**
 * Loest die vordefinierten Entities und numerische Zeichenreferenzen auf
 * (Review Spec 18, D5) — und nur die.
 *
 * `processEntities` bleibt trotzdem aus: Die Option wuerde auch Entities aus
 * einer DTD aufloesen, und genau die sind gesperrt. Die fuenf hier sind keine
 * DTD-Entities, sie gehoeren zu jedem XML; ohne sie steht
 * `Müller GmbH &amp; Co. KG` in Anzeige, Snapshot und Buchungstext.
 *
 * Ein Durchgang, kein Schleifen: `&amp;lt;` wird `&lt;`, nicht `<`. Was keine
 * der fuenf ist oder keinen gueltigen XML-Codepunkt ergibt, bleibt roh stehen
 * — sichtbar falsch ist besser als still geraten.
 */
export function decodeXmlReferences(value: string): string {
  if (!value.includes("&")) return value;

  return value.replace(REFERENCE_PATTERN, (match, hex?: string, dec?: string, name?: string) => {
    if (name !== undefined) return PREDEFINED_ENTITIES[name] ?? match;

    const codePoint = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? "", 10);
    return isXmlChar(codePoint) ? String.fromCodePoint(codePoint) : match;
  });
}

/** Erlaubte Zeichen nach XML 1.0 (Production `Char`). */
function isXmlChar(codePoint: number): boolean {
  return (
    codePoint === 0x9 ||
    codePoint === 0xa ||
    codePoint === 0xd ||
    (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
    (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
    (codePoint >= 0x10000 && codePoint <= 0x10ffff)
  );
}
