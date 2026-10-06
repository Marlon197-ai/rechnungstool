/**
 * Was eine hochgeladene XML **ist** — und was sie auf keinen Fall sein darf.
 *
 * Reines, framework-freies Modul: kein Supabase, kein `next/*`, kein Parser.
 * Es laeuft **vor** dem Parsen und ist deshalb ohne laufende App pruefbar.
 * Das Gegenstueck auf der Ausgangsseite ist `src/lib/import/source.ts`; die
 * Aufgabenteilung ist dieselbe, die Allowlist eine andere (Spec 18).
 *
 * Zwei Fragen, in dieser Reihenfolge:
 *
 *   1. Ist das Dokument **gefaehrlich**? (`DOCTYPE`, Entity-Deklarationen)
 *   2. Ist es eine Syntax, die wir lesen koennen? (`rsm:CrossIndustryInvoice`,
 *      UBL `Invoice`/`CreditNote`)
 *
 * Frage 1 kommt zuerst und ist nicht verhandelbar. `rules/security.md`:
 * hochgeladene Dateien sind Daten, nie Instruktionen — und eine DTD ist
 * ausfuehrbare Instruktion an den Parser.
 */

/**
 * Namensraeume der Wurzelelemente.
 *
 * Belegt gegen die **lokal vorliegenden** Schemata der KoSIT-Konfiguration,
 * nicht aus dem Gedaechtnis (Context7 war am 20.09.2026 nicht erreichbar):
 *
 *   - CII: `resources/cii/16b/xsd/CrossIndustryInvoice_100pD16B.xsd`,
 *     `targetNamespace`.
 *   - UBL: `EN16931-UBL-validation.xsl`, Namensraum-Deklarationen `ubl`/`cn`.
 *
 * Kurzreferenz beider Strukturen: `references/format-research.md` §5 und §7.
 */
export const XML_NAMESPACE = {
  cii: "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
  ublInvoice: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  ublCreditNote: "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2",
} as const;

/** Welche Syntax das Dokument hat — entscheidet spaeter ueber den Adapter. */
export type XmlSyntax = "cii" | "ubl-invoice" | "ubl-creditnote";

/**
 * Fehlercodes.
 *
 * Codes und nicht Meldungen, weil sie an drei Stellen gebraucht werden: in der
 * HTTP-Antwort, als `import_jobs.error_code` und im Befund am Beleg. Die
 * Meldung fuer den Nutzer steht daneben; der Code ist das Stabile.
 */
export type XmlRejectionCode =
  | "xml_doctype_forbidden"
  | "xml_entity_declaration"
  | "xml_not_utf8"
  | "xml_no_root_element"
  | "xml_unsupported_syntax";

export type XmlDetection =
  | { ok: true; syntax: XmlSyntax; namespace: string }
  | { ok: false; code: XmlRejectionCode; reason: string };

/**
 * Wurzelelemente, die wir **benennen** koennen, ohne sie zu unterstuetzen.
 *
 * Wie `KNOWN_BINARY` in `source.ts`: Das ist keine Sicherheitspruefung — die
 * ist die Allowlist weiter unten — sondern der Unterschied zwischen „Diese
 * ZUGFeRD-1.0-Datei ist zu alt" und „Unbekanntes Format". Der Abgleich laeuft
 * ueber den **lokalen Namen**, nicht ueber den Namensraum: Wir wollen die
 * Datei ja gerade nicht erst genau bestimmen muessen, um sie abzulehnen.
 */
const KNOWN_UNSUPPORTED_ROOTS: Record<string, string> = {
  CrossIndustryDocument:
    "ZUGFeRD 1.0 — dieses Format ist abgeloest, unterstuetzt werden ZUGFeRD 2.x und XRechnung 3.x",
  Order: "eine Bestellung (Order-X/UBL Order), keine Rechnung",
  DespatchAdvice: "ein Lieferavis, keine Rechnung",
  ApplicationResponse: "eine Statusmeldung, keine Rechnung",
  DebitNote: "eine Lastschriftanzeige — unterstuetzt werden Rechnung und Gutschrift",
};

/**
 * Dekodiert die Bytes als UTF-8 und weist alles andere ab.
 *
 * Bewusst **nur** UTF-8: XRechnung und ZUGFeRD werden in UTF-8 ausgeliefert,
 * und jede weitere zugelassene Kodierung waere eine zweite Lesart derselben
 * Bytes — genau die Mehrdeutigkeit, die eine Pruefung auf `<!DOCTYPE`
 * unterlaufen kann (in UTF-16 steht dort `<\0!\0D\0…`). Eine UTF-16-Datei
 * scheitert hier mit klarem Code statt spaeter unklar im Parser.
 */
export function decodeXml(bytes: Uint8Array): { ok: true; text: string } | { ok: false; code: XmlRejectionCode; reason: string } {
  let text: string;

  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return {
      ok: false,
      code: "xml_not_utf8",
      reason: "Die Datei ist nicht als UTF-8 lesbar. XRechnung und ZUGFeRD werden in UTF-8 uebermittelt.",
    };
  }

  // Byte Order Mark: in UTF-8 zulaessig und verbreitet, stoert aber jede
  // Betrachtung des ersten Zeichens.
  return { ok: true, text: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text };
}

/**
 * Die Haertung. Laeuft **vor** jedem Parser und unabhaengig von dessen Defaults.
 *
 * XRechnung und ZUGFeRD brauchen keine DTD — beide sind ueber XSD und
 * Schematron definiert. Ein `<!DOCTYPE` in einer eingehenden Rechnung ist
 * daher nie ein legitimer Fall, sondern der Traeger von zwei Angriffen:
 *
 *   - **XXE**: `<!ENTITY x SYSTEM "file:///etc/passwd">` laesst den Parser
 *     Dateien des Servers in das Dokument ziehen.
 *   - **Entity-Expansion** („Billion Laughs"): geschachtelte Entities blasen
 *     ein paar Kilobyte auf Gigabyte auf und toeten den Prozess.
 *
 * Beides wird hier **textuell** abgewiesen, nicht ueber eine Parser-Option.
 * Der Parser bekommt Entities zusaetzlich abgeschaltet (`parse.ts`), aber die
 * Sperre haengt nicht daran: Eine Option kann sich mit der naechsten
 * Bibliotheksversion anders verhalten, dieser Riegel nicht.
 *
 * Gesucht wird case-insensitiv im **gesamten** Dokument. `<!DOCTYPE` hinter der
 * Wurzel ist ohnehin kein wohlgeformtes XML — eine Datei, die es enthaelt,
 * wollen wir so oder so nicht.
 */
export function rejectDoctype(text: string): { code: XmlRejectionCode; reason: string } | null {
  if (/<!DOCTYPE/i.test(text)) {
    return {
      code: "xml_doctype_forbidden",
      reason:
        "Das Dokument enthaelt eine Dokumenttyp-Deklaration (DOCTYPE). E-Rechnungen brauchen keine DTD; solche Dateien werden nicht verarbeitet.",
    };
  }

  if (/<!ENTITY/i.test(text)) {
    return {
      code: "xml_entity_declaration",
      reason: "Das Dokument deklariert Entities. Solche Dateien werden nicht verarbeitet.",
    };
  }

  return null;
}

/**
 * Bestimmt die Syntax am **Wurzelelement**, nicht an der Dateiendung.
 *
 * Der Weg dorthin ist bewusst kein Parser: Das Dokument ist an dieser Stelle
 * noch nicht als unbedenklich eingestuft, und ein Parser ist genau das, wovor
 * `rejectDoctype` schuetzt. Stattdessen wird der Prolog uebersprungen
 * (XML-Deklaration, Kommentare, Verarbeitungsanweisungen) und das erste
 * echte Element gelesen.
 *
 * Entschieden wird ueber **Namensraum + lokalen Name**, nie ueber das Praefix.
 * `rsm:` ist Konvention, nicht Vorschrift — ein Dokument darf denselben
 * Namensraum an `foo:` binden oder als Default setzen.
 */
export function detectXmlSyntax(text: string): XmlDetection {
  const forbidden = rejectDoctype(text);
  if (forbidden) return { ok: false, ...forbidden };

  const root = findRootElement(text);
  if (!root) {
    return {
      ok: false,
      code: "xml_no_root_element",
      reason: "In der Datei ist kein XML-Wurzelelement zu finden.",
    };
  }

  const namespace = resolveNamespace(root.prefix, root.tag);

  if (namespace === XML_NAMESPACE.cii && root.localName === "CrossIndustryInvoice") {
    return { ok: true, syntax: "cii", namespace };
  }
  if (namespace === XML_NAMESPACE.ublInvoice && root.localName === "Invoice") {
    return { ok: true, syntax: "ubl-invoice", namespace };
  }
  if (namespace === XML_NAMESPACE.ublCreditNote && root.localName === "CreditNote") {
    return { ok: true, syntax: "ubl-creditnote", namespace };
  }

  const known = KNOWN_UNSUPPORTED_ROOTS[root.localName];

  return {
    ok: false,
    code: "xml_unsupported_syntax",
    reason: known
      ? `Die Datei ist ${known}.`
      : "Die Datei ist zwar XML, aber keine XRechnung (CII oder UBL) und keine ZUGFeRD-Rechnung.",
  };
}

type RootElement = {
  /** Vollstaendiges Start-Tag, inklusive Attribute — Quelle der `xmlns`-Bindungen. */
  tag: string;
  /** Praefix vor dem Doppelpunkt, oder `""` fuer den Default-Namensraum. */
  prefix: string;
  localName: string;
};

/**
 * Erstes echtes Element, nach dem Prolog.
 *
 * Uebersprungen wird, was laut XML-Spezifikation **vor** der Wurzel stehen
 * darf: die XML-Deklaration `<?xml …?>`, Verarbeitungsanweisungen `<?… ?>`
 * und Kommentare `<!-- … -->`. `<!DOCTYPE` ist hier nicht behandelt, weil es
 * an dieser Stelle bereits abgewiesen wurde.
 */
function findRootElement(text: string): RootElement | null {
  let index = 0;

  while (index < text.length) {
    const open = text.indexOf("<", index);
    if (open === -1) return null;

    if (text.startsWith("<?", open)) {
      const close = text.indexOf("?>", open);
      if (close === -1) return null;
      index = close + 2;
      continue;
    }

    if (text.startsWith("<!--", open)) {
      const close = text.indexOf("-->", open);
      if (close === -1) return null;
      index = close + 3;
      continue;
    }

    const close = text.indexOf(">", open);
    if (close === -1) return null;

    const tag = text.slice(open, close + 1);
    const name = /^<\s*([^\s/>]+)/.exec(tag)?.[1];
    if (!name) return null;

    const colon = name.indexOf(":");

    return {
      tag,
      prefix: colon === -1 ? "" : name.slice(0, colon),
      localName: colon === -1 ? name : name.slice(colon + 1),
    };
  }

  return null;
}

/**
 * Loest das Praefix des Wurzelelements gegen die `xmlns`-Attribute **dieses**
 * Tags auf.
 *
 * Das reicht, und zwar aus einem strukturellen Grund: Der Namensraum der
 * Wurzel kann nur an der Wurzel selbst deklariert sein — darueber gibt es kein
 * Element mehr, das ihn binden koennte.
 */
function resolveNamespace(prefix: string, tag: string): string | null {
  const attribute = prefix === "" ? "xmlns" : `xmlns:${prefix}`;
  const pattern = new RegExp(`\\s${escapeForRegExp(attribute)}\\s*=\\s*"([^"]*)"|\\s${escapeForRegExp(attribute)}\\s*=\\s*'([^']*)'`);
  const match = pattern.exec(tag);

  if (!match) return null;
  return match[1] ?? match[2] ?? null;
}

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
