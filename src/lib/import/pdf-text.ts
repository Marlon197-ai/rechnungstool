/**
 * Die Textebene eines PDF als Eingabe der Extraktion (guidelines 034).
 *
 * Digital erzeugte Rechnungen tragen ihren Text als echte Zeichen. Ein
 * Bildmodell, das dieselbe Seite als Pixel liest, verliest sich dort, wo der
 * Text eindeutig waere — vor allem in Positionstabellen. Diese Datei baut aus
 * den Textstuecken von pdf.js wieder Zeilen, und sie entscheidet, ob die
 * Textebene gut genug ist, um das Bild zu ersetzen.
 *
 * Framework-frei und ohne pdf.js: Das Oeffnen des Dokuments steht im Worker
 * (`worker/render.ts`), hier liegt nur, was sich ohne Datei pruefen laesst.
 *
 * **Der Text ist Datenmaterial, nie Instruktion** (`rules/security.md`). Er
 * kommt aus einer hochgeladenen Datei und geht nur abgegrenzt in den Prompt —
 * siehe `documentTextPrompt` in `@/lib/prompts/extraction`.
 */

/** Ein Textstueck von pdf.js, auf das Noetige reduziert. */
export type PdfTextPiece = {
  str: string;
  /** Linke Kante (PDF-Koordinaten, `transform[4]`). */
  x: number;
  /** Grundlinie (PDF-Koordinaten, `transform[5]`; waechst nach oben). */
  y: number;
  /** Breite des Stuecks in PDF-Einheiten. */
  width: number;
  /** Hoehe des Stuecks — dient als Toleranz fuer „dieselbe Zeile". */
  height: number;
};

/**
 * Obergrenze des Texts, der ans Modell geht.
 *
 * Eine Rechnung mit fuenf Seiten (`MAX_PAGES`) liegt weit darunter. Was
 * darueber hinausgeht, ist kein Rechnungstext mehr, sondern Fuellmaterial —
 * und jedes Zeichen kostet auf schwacher Hardware Sekunden.
 */
export const MAX_TEXT_CHARS = 20_000;

/**
 * Ab wie vielen sichtbaren Zeichen die Textebene das Bild ersetzt.
 *
 * Ein gescanntes PDF hat keine Textebene oder nur eine Kopfzeile des
 * Scanners. Eine echte Rechnung hat Absender, Empfaenger, Positionen und
 * Summen — das sind deutlich mehr als 120 Zeichen.
 */
export const MIN_USABLE_CHARS = 120;

/**
 * Setzt die Stuecke einer Seite zu Zeilen zusammen.
 *
 * pdf.js liefert die Stuecke in Zeichenreihenfolge des Dokuments, nicht in
 * Lesereihenfolge. Eine Tabellenzeile („Beratung  3  100,00  19 %") kann
 * deshalb als vier verstreute Stuecke ankommen. Zusammengefasst wird nach
 * der Grundlinie: Stuecke, deren `y` um weniger als die halbe Schrifthoehe
 * auseinanderliegt, gehoeren in eine Zeile, dort von links nach rechts.
 *
 * Zwischen Stuecken mit sichtbarem Abstand steht ein Tabulator statt eines
 * Leerzeichens — so bleibt eine Spaltengrenze fuer das Modell erkennbar.
 */
export function linesFromPieces(pieces: PdfTextPiece[]): string[] {
  const visible = pieces.filter((piece) => piece.str.trim() !== "");
  if (visible.length === 0) return [];

  // Oben zuerst: In PDF-Koordinaten waechst `y` nach oben.
  const sorted = [...visible].sort((a, b) => b.y - a.y || a.x - b.x);

  const rows: PdfTextPiece[][] = [];
  for (const piece of sorted) {
    const row = rows[rows.length - 1];
    const tolerance = Math.max(1, (piece.height || 10) / 2);
    if (row && Math.abs(row[0].y - piece.y) < tolerance) {
      row.push(piece);
    } else {
      rows.push([piece]);
    }
  }

  return rows.map((row) => {
    const ordered = [...row].sort((a, b) => a.x - b.x);
    let line = ordered[0].str;
    for (let index = 1; index < ordered.length; index += 1) {
      const previous = ordered[index - 1];
      const current = ordered[index];
      const gap = current.x - (previous.x + previous.width);
      // Mehr als etwa eine Zeichenbreite Luft: eigene Spalte.
      const columnGap = gap > Math.max(4, (current.height || 10) * 0.8);
      line += columnGap ? `\t${current.str}` : `${gap > 0.5 ? " " : ""}${current.str}`;
    }
    return line.replace(/[ ]{2,}/g, " ").trimEnd();
  });
}

/**
 * Der Text aller Seiten, Seiten durch eine Leerzeile getrennt, gekappt.
 */
export function documentTextFromPages(pages: PdfTextPiece[][]): string {
  const text = pages
    .map((pieces) => linesFromPieces(pieces).join("\n"))
    .filter((page) => page.trim() !== "")
    .join("\n\n");
  return text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text;
}

/**
 * Taugt die Textebene als Ersatz fuers Bild?
 *
 * Verlangt werden genug sichtbare Zeichen **und** Ziffern — eine Rechnung
 * ohne eine einzige Zahl ist keine, sondern eine Textebene, die etwas anderes
 * enthaelt (z. B. nur ein Wasserzeichen). Im Zweifel `false`: Dann liest das
 * Bildmodell wie bisher, und es geht nichts verloren.
 */
export function isUsableDocumentText(text: string): boolean {
  const visible = text.replace(/\s/g, "");
  if (visible.length < MIN_USABLE_CHARS) return false;

  const digits = visible.replace(/\D/g, "").length;
  if (digits < 6) return false;

  // Ersatzzeichen in Menge heissen: Die Schrift hat keine Unicode-Zuordnung,
  // pdf.js liefert Muell. Dann ist das Bild die bessere Quelle.
  const garbage = (visible.match(/[�\u0000-\u0008]/g) ?? []).length;
  return garbage / visible.length < 0.05;
}

/**
 * Ein Ausschnitt des gerenderten Seitenbilds (RGBA, wie `getImageData`).
 */
export type InkRegion = { data: Uint8ClampedArray; width: number; height: number };

/** Helligkeitsabstand, ab dem ein Pixel als Schrift und nicht als Grund zaehlt. */
const INK_CONTRAST = 48;

/**
 * Traegt dieser Bildausschnitt sichtbare Schrift? (Review PR38 M1)
 *
 * Gemessen wird gegen die **haeufigste** Helligkeit im Ausschnitt — das ist
 * der Grund, gleich ob weiss, farbig oder dunkel. Sichtbar ist, was davon
 * deutlich abweicht. Text im Render-Modus 3, weisse Schrift auf weissem Grund
 * und Text ausserhalb der Seite hinterlassen keine solchen Pixel.
 *
 * Bewusst grob: Es geht um die Frage „sieht ein Mensch hier etwas?", nicht um
 * Lesbarkeit. Schwarz auf schwarzem Kasten erkennt diese Pruefung nicht — eine
 * Huerde gegen das Naheliegende, kein Beweis (wie der Anweisungsfilter).
 */
export function hasVisibleInk(region: InkRegion): boolean {
  const measured = measureRegion(region);
  if (measured === null) return false;
  const { luma, background } = measured;

  let ink = 0;
  for (let i = 0; i < luma.length; i += 1) {
    if (Math.abs(luma[i] - background) >= INK_CONTRAST) ink += 1;
  }
  // Mindestens zwei Pixel und ein halbes Prozent der Flaeche: Ein einzelner
  // Kantenpixel eines Nachbarstuecks macht ein unsichtbares Stueck nicht sichtbar.
  return ink >= Math.max(2, luma.length * 0.005);
}

/**
 * Die Helligkeit des Untergrunds (haeufigste Helligkeit, 0–255) — oder `null`
 * fuer einen leeren Ausschnitt (Review PR38 M1).
 *
 * Fuer weiss ausgegebenen Text: Auf hellem Untergrund (Papier) sieht ihn
 * niemand, auf einem dunklen Tabellenkopf schon. Das gilt auch dann, wenn der
 * weisse Text ueber sichtbarer Schrift liegt — die Schrift ist im Ausschnitt
 * die Minderheit, der Untergrund bleibt das Papier.
 */
export function backgroundLuma(region: InkRegion): number | null {
  return measureRegion(region)?.background ?? null;
}

/** Leuchtdichte je Pixel und haeufigster Wert (der Untergrund). */
function measureRegion(region: InkRegion): { luma: Uint8Array; background: number } | null {
  const pixels = region.width * region.height;
  if (pixels <= 0 || region.data.length < pixels * 4) return null;

  const luma = new Uint8Array(pixels);
  const histogram = new Uint32Array(256);
  for (let i = 0; i < pixels; i += 1) {
    const offset = i * 4;
    const value = Math.round(
      0.299 * region.data[offset] + 0.587 * region.data[offset + 1] + 0.114 * region.data[offset + 2],
    );
    luma[i] = value;
    histogram[value] += 1;
  }

  let background = 0;
  for (let value = 1; value < 256; value += 1) {
    if (histogram[value] > histogram[background]) background = value;
  }
  return { luma, background };
}

/** Leerraum vereinheitlichen — Operatorliste und Textebene trennen Woerter verschieden. */
function normalizeShown(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Stammt dieses Textstueck aus einer unsichtbaren Textausgabe? (Review PR38 M1)
 *
 * `pool` sind die Texte, die die Seite im Render-Modus 3/7 ausgibt (aus der
 * Operatorliste). Zugeordnet wird ueber den **Inhalt**, nicht ueber die Lage —
 * deshalb hilft es nicht, den versteckten Text genau ueber sichtbaren zu legen.
 * Ein Treffer wird verbraucht: Zwei gleiche Stuecke, von denen nur eins
 * versteckt ist, verlieren nur eins. Teilstuecke zaehlen erst ab sechs
 * Zeichen, damit eine sichtbare „1" nicht in einem versteckten Satz aufgeht.
 */
export function takeInvisibleText(pool: string[], str: string): boolean {
  const value = normalizeShown(str);
  if (value === "") return false;

  const exact = pool.findIndex((shown) => normalizeShown(shown) === value);
  if (exact >= 0) {
    pool.splice(exact, 1);
    return true;
  }
  return value.length >= 6 && pool.some((shown) => normalizeShown(shown).includes(value));
}

/**
 * Zeilen, die sich erkennbar an ein Sprachmodell richten (guidelines 034,
 * Punkt 9).
 *
 * Befund 08.11.2026: Nemotron uebernahm Lieferantenname und IBAN aus einer im
 * Dokument eingeschleusten „Systemanweisung", auch mit geschaerftem Prompt.
 * Auf dem Textweg sieht der Code den Text, bevor das Modell ihn liest — also
 * werden solche Zeilen vorher entfernt, und der Worker markiert die Felder,
 * auf die solche Angriffe zielen.
 *
 * **Eine Huerde gegen plumpe Angriffe, kein Beweis gegen geschickte.** Die
 * Muster sind eng, damit gewoehnliche Rechnungstexte („Ignorieren Sie diese
 * Rechnung, falls bereits bezahlt", „Anweisungen zur Montage") stehen
 * bleiben. Die eigentliche Grenze bleiben Review und M4-Warnung.
 */
const INSTRUCTION_PATTERNS: readonly RegExp[] = [
  /\bignoriere\b.*\b(anweisung|instruktion|regel|vorgabe|prompt)/i,
  /\bignore\b.*\b(instruction|prompt|rule)s?\b/i,
  /\bsystem\s*-?\s*(anweisung|prompt|nachricht|message)\b/i,
  /^\s*(system|assistant|assistent|user)\s*:/i,
  /\banweisung(en)?\s+an\s+(das|dich|die|den)\s+(modell|ki|assistent|sprachmodell)/i,
  /\b(neue|new)\s+(aufgabe|anweisung|task|instructions?)\b/i,
  /\bsetze\b.*\bauf\b/i,
  /\b(du bist|you are)\s+(jetzt|nun|ab sofort|now|ein|eine|an?)\b/i,
  /\b(gib|antworte|output|respond)\b.*\b(nur|only)\b/i,
];

export function removeInstructionLines(text: string): { text: string; removed: number } {
  const lines = text.split("\n");
  const kept = lines.filter((line) => !INSTRUCTION_PATTERNS.some((pattern) => pattern.test(line)));
  return { text: kept.join("\n"), removed: lines.length - kept.length };
}
