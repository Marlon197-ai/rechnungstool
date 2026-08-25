/**
 * Zeichenprüfung für alles, was in ein erzeugtes Dokument geht.
 *
 * ## Warum es diese Datei gibt
 *
 * Der Generator hat zwei Ausgänge, die beide XML sind: das CII-Dokument und das
 * XMP-Paket im PDF. Beide unterliegen derselben Zeichenbeschränkung von XML 1.0,
 * und bis zum Review am 03.08.2026 prüfte keiner von beiden sie.
 *
 * Ein Steuerzeichen im Käufernamen lief unbemerkt durch `xmlbuilder2` und
 * scheiterte erst im KoSIT-Lauf — mit einer Meldung, die nach einem Defekt des
 * Prüfwerkzeugs aussieht und weder Feld noch Zeichen nennt:
 *
 *     SXXP0003 Error reported by XML parser: Ungültiges XML-Zeichen
 *     (Unicode: 0x7) wurde im Elementcontent des Dokuments gefunden.
 *
 * Spec 06 verlangt aber ausdrücklich "einen klaren Fehler … statt stumm
 * unvollständiges XML zu erzeugen". Genau das leistet diese Datei — vor dem
 * Serialisieren, nicht danach.
 *
 * ## Escaping ersetzt diese Prüfung nicht
 *
 * Naheliegender Einwand: `xmlbuilder2` maskiert doch `&`, `<` und `>`. Das
 * stimmt und hilft hier nicht — ein Steuerzeichen ist in XML 1.0 nicht
 * *maskierbar*, sondern **verboten**. Auch `&#7;` wäre ungültig. Es gibt keine
 * Schreibweise, in der ein solcher Wert in ein XML-Dokument passt; er muss
 * abgelehnt werden.
 */

/**
 * `Char`-Produktion aus XML 1.0, als Codepoint-Prüfung statt als Zeichenklasse.
 *
 * Eine Regex müsste die Grenzen literal enthalten — also unsichtbare
 * Steuerzeichen im Quelltext, die jeder Editor und jedes Encoding-Missgeschick
 * still verändern kann. Die Zahlen sind nachlesbar, das Zeichen wäre es nicht.
 *
 * Alleinstehende Ersatzzeichen (D800–DFFF) fallen automatisch heraus: `for…of`
 * liefert für ein korrektes Paar den zusammengesetzten Codepoint ≥ 0x10000 und
 * für eine verwaiste Hälfte den Surrogatwert selbst.
 */
function isAllowedXmlCodePoint(cp: number): boolean {
  return (
    cp === 0x09 || // Tab
    cp === 0x0a || // LF
    cp === 0x0d || // CR
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

/** Ein einzelnes Zeichen als lesbare Angabe für die Fehlermeldung. */
function describeChar(char: string): string {
  const cp = char.codePointAt(0) ?? 0;
  const hex = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
  // Steuerzeichen haben keine Darstellung — dann nur den Codepoint nennen,
  // sonst steht in der Meldung ein unsichtbares Zeichen.
  return cp < 0x20 || cp === 0x7f ? hex : `"${char}" (${hex})`;
}

/** Findet das erste in XML unzulässige Zeichen — oder `null`. */
export function findInvalidXmlChar(value: string): string | null {
  for (const char of value) {
    if (!isAllowedXmlCodePoint(char.codePointAt(0) ?? 0)) return char;
  }
  return null;
}

/**
 * Ein Textwert des Belegs, zusammen mit seinem fachlichen Namen.
 *
 * Der Name landet in der Fehlermeldung — "BT-44 Name des Erwerbers" ist für den
 * Nutzer brauchbar, `lines[3].description` wäre es nicht.
 */
export type NamedText = { field: string; value: string | null };

/**
 * Prüft alle übergebenen Textwerte und liefert die Beanstandungen.
 *
 * Sammelt, statt beim ersten Fund abzubrechen — dieselbe Haltung wie bei den
 * fehlenden Pflichtfeldern: Der Nutzer soll einmal alles korrigieren können und
 * nicht bei jedem Versuch ein neues Zeichen gemeldet bekommen.
 */
export function collectInvalidCharacters(texts: readonly NamedText[]): string[] {
  const problems: string[] = [];

  for (const { field, value } of texts) {
    if (!value) continue;
    const invalid = findInvalidXmlChar(value);
    if (invalid) {
      problems.push(`${field}: enthält das unzulässige Zeichen ${describeChar(invalid)}`);
    }
  }

  return problems;
}

/**
 * Entfernt unzulässige Zeichen, statt zu werfen.
 *
 * **Nur für Metadaten**, nicht für Belegdaten: Im XMP stehen Titel und Autor als
 * Bequemlichkeit für den Leser, und ein unlesbares Metadatenfeld darf die
 * Erzeugung des Belegs nicht verhindern. Für die fachlichen Werte gilt das
 * Gegenteil — dort wird abgelehnt (`collectInvalidCharacters`), weil ein
 * stillschweigend verändertes Rechnungsfeld schlimmer ist als ein Abbruch.
 */
export function stripInvalidXmlChars(value: string): string {
  let out = "";
  for (const char of value) {
    if (isAllowedXmlCodePoint(char.codePointAt(0) ?? 0)) out += char;
  }
  return out;
}
