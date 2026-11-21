import { readFileSync } from "node:fs";
import { join } from "node:path";

import fontkit from "@pdf-lib/fontkit";
import {
  AFRelationship,
  PDFDocument,
  rgb,
  type PDFFont,
  type PDFPage,
} from "@cantoo/pdf-lib";

import type { InvoiceDraft } from "@/lib/invoice/draft/schema";
import { formatDate, formatEuro, formatRate } from "@/lib/invoice/format";
import {
  UNTAXED_CATEGORIES,
  showsTaxAmounts,
  type InvoiceTotals,
} from "@/lib/invoice/tax/engine";
import {
  PROFILE_CONFIG,
  ZUGFERD_ATTACHMENT_NAME,
} from "@/lib/invoice/generate/profiles";
import {
  UnsupportedGlyphError,
  type GenerationInput,
} from "@/lib/invoice/generate/types";
import { type NamedText } from "@/lib/invoice/generate/text";
import { assertProfileRequirements } from "@/lib/invoice/generate/cii/serialize";
import {
  linkEmbeddedFiles,
  setOutputIntent,
  setTrailerId,
  setXmpMetadata,
} from "@/lib/invoice/generate/pdf/pdfa";

/**
 * ZUGFeRD-Ausgabe: menschenlesbarer Beleg als PDF/A-3b mit eingebettetem
 * CII-XML.
 *
 * Der Generator **rechnet nicht**: Jeder Betrag kommt aus `InvoiceTotals` und
 * wird nur noch formatiert (`formatEuro`). Das PDF und das XML zeigen deshalb
 * zwangslaeufig dieselben Werte — sie stammen aus derselben Quelle, nicht aus
 * zwei parallelen Berechnungen.
 *
 * Layout in der Linie "helles Blatt" (rules/design-system.md §4): warmes Weiss
 * als Blattfarbe, blaugraue Schrift statt Schwarz, Betraege rechtsbuendig.
 * Ein PDF hat keine Themes — es ist immer das Dokument, nie die Arbeitsflaeche.
 */

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 56;
const CONTENT_WIDTH = A4.width - 2 * MARGIN;

// Blattfarben. Bewusst kein hartes Schwarz und kein reines Weiss — dieselbe
// Regel wie in der App (rules/design-system.md, "Keine harten #000/#fff").
const INK = rgb(0.16, 0.19, 0.24);
const INK_MUTED = rgb(0.45, 0.49, 0.55);
const RULE = rgb(0.85, 0.87, 0.89);
const SHEET = rgb(0.98, 0.98, 0.976);

const ASSETS = join(process.cwd(), "src/lib/invoice/generate/assets");

/**
 * Gebuendelte Assets einmal je Prozess lesen, nicht je Rechnung.
 *
 * Die beiden Schriften und das ICC-Profil sind zusammen rund ein Megabyte und
 * aendern sich zur Laufzeit nie. Vor dem Review am 03.08.2026 las jeder
 * Belegaufbau sie neu von der Platte — bei der Finalisierung sind das zwei
 * Durchlaeufe (Preflight und finale Erzeugung) mal zwei Formate.
 */
const assetCache = new Map<string, Uint8Array>();

function asset(name: string): Uint8Array {
  const cached = assetCache.get(name);
  if (cached) return cached;

  const bytes = new Uint8Array(readFileSync(join(ASSETS, name)));
  assetCache.set(name, bytes);
  return bytes;
}

type Fonts = { regular: PDFFont; bold: PDFFont };

/**
 * Was das Blatt zeichnet — fuer Rechnung und Angebot gleich (Spec 23 B,
 * guidelines 035 P. 9).
 *
 * Ein Builder, zwei Belegarten: Layout, Schriften, Umbruch und Summenblock
 * kommen aus demselben Code, nur Beschriftung und Kopfangaben unterscheiden
 * sich. Die Belegart entscheidet der Aufrufer (`invoiceSheet`, `quoteSheet`),
 * nicht das Layout. In die **XML**-Erzeugung geht weiterhin nur `InvoiceDraft`.
 */
type SheetDraft = Pick<InvoiceDraft, "seller" | "buyer" | "lines" | "notes" | "smallBusiness">;

type SheetInput = {
  draft: SheetDraft;
  totals: InvoiceTotals;
  /** Grosser Titel rechts oben, z. B. „RECHNUNG“. */
  title: string;
  /** Kopfangaben rechts unter dem Titel, Paare aus Bezeichnung und Wert. */
  meta: Array<[string, string]>;
  /** Ueberschrift ueber der Empfaengeranschrift. */
  recipientLabel: string;
  /** Kennung auf Folgeblaettern, z. B. „Rechnung RE-2026-0001“. */
  runningHead: string;
  /** Bezeichnung der letzten Summenzeile. */
  grandTotalLabel: string;
  /** Fliesstext zwischen Anschrift und Positionen (Angebot: Einleitung). */
  intro: string | null;
};

/** Die Rechnung als Blatt — Werte und Reihenfolge wie vor Spec 23 B. */
function invoiceSheet(input: GenerationInput): SheetInput {
  const { draft, invoiceNumber } = input;
  const isStorno = draft.documentType === 384;

  const meta: Array<[string, string]> = [
    [isStorno ? "Stornonummer" : "Rechnungsnummer", invoiceNumber],
    ["Rechnungsdatum", formatDate(draft.issueDate)],
  ];
  // BT-25/BT-26 auch sichtbar, nicht nur maschinenlesbar — sonst stuende die
  // Zuordnung zum Original ausschliesslich im eingebetteten XML.
  if (draft.precedingInvoice) {
    meta.push(["Storno zu Rechnung", draft.precedingInvoice.number]);
    if (draft.precedingInvoice.issueDate) {
      meta.push(["Original vom", formatDate(draft.precedingInvoice.issueDate)]);
    }
  }
  if (draft.serviceDate) meta.push(["Leistungsdatum", formatDate(draft.serviceDate)]);
  if (draft.buyerReference) meta.push(["Leitweg-ID", draft.buyerReference]);

  // Die Belegart steht im Titel, nicht nur im TypeCode des XML: Ein Mensch,
  // der das Blatt in der Hand haelt, muss auf den ersten Blick sehen, dass es
  // ein Gegenbeleg ist (Spec 08).
  return {
    draft,
    totals: input.totals,
    title: isStorno ? "STORNORECHNUNG" : "RECHNUNG",
    meta,
    recipientLabel: "Rechnungsempfänger",
    runningHead: `${isStorno ? "Stornorechnung" : "Rechnung"} ${invoiceNumber}`,
    grandTotalLabel: isStorno ? "Stornobetrag" : "Gesamtbetrag",
    intro: null,
  };
}

/** Spaltenraster der Positionstabelle, in Punkt ab dem linken Rand. */
const COL = {
  pos: MARGIN,
  description: MARGIN + 26,
  quantity: MARGIN + 268,
  unitPrice: MARGIN + 330,
  rate: MARGIN + 404,
  net: MARGIN + CONTENT_WIDTH,
};

function drawRight(
  page: PDFPage,
  text: string,
  x: number,
  y: number,
  font: PDFFont,
  size: number,
  color = INK,
): void {
  page.drawText(text, {
    x: x - font.widthOfTextAtSize(text, size),
    y,
    size,
    font,
    color,
  });
}

/**
 * Bricht Text auf eine Breite um. Notwendig, weil eine lange
 * Positionsbeschreibung sonst in die Betragsspalte laeuft und die Zahlen
 * unlesbar macht.
 */
function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];

  const lines: string[] = [];
  let current = "";

  const push = () => {
    if (current !== "") lines.push(current);
    current = "";
  };

  for (const word of words) {
    const candidate = current === "" ? word : `${current} ${word}`;

    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
      continue;
    }

    push();

    // Ein einzelnes Wort, das breiter ist als die Spalte, kann kein
    // Leerzeichenumbruch retten. Vor dem Review am 03.08.2026 wurde es einfach
    // gezeichnet: Eine 50-stellige Artikelnummer belegt 304 pt in einer 192 pt
    // breiten Spalte und lief damit quer ueber Menge, Einzelpreis und Betrag.
    if (font.widthOfTextAtSize(word, size) > maxWidth) {
      const pieces = splitLongWord(word, font, size, maxWidth);
      lines.push(...pieces.slice(0, -1));
      current = pieces[pieces.length - 1];
    } else {
      current = word;
    }
  }

  push();
  return lines.length > 0 ? lines : [""];
}

/**
 * Zerlegt ein ueberbreites Wort in Stuecke, die in die Spalte passen.
 *
 * **Erst an Trennzeichen, dann erst hart.** Der erste Wurf trennte stur nach
 * Breite, und im Belegbild stand dann
 *
 *     Vorgangsnummer-DE-2026-NORDWIND-H
 *     ANDELSGESELLSCHAFT-RAHMENVERTRAG-
 *
 * — ein Umbruch mitten im Wortteil, obwohl direkt davor ein Bindestrich stand.
 * Aufgefallen ist das nicht in den Pruefungen (die Zeilen waren ja schmal
 * genug), sondern erst beim Ansehen des gerenderten Blattes. Das Trennzeichen
 * bleibt am Zeilenende, wie es die Rechtschreibung fuer Bindestriche vorsieht.
 */
function splitLongWord(
  word: string,
  font: PDFFont,
  size: number,
  maxWidth: number,
): string[] {
  // Nach Bindestrich, Schraegstrich, Unterstrich und Punkt trennen — die
  // Zeichen, an denen Artikel-, Vorgangs- und Belegnummern gegliedert sind.
  // Der Lookbehind haelt das Trennzeichen beim vorderen Stueck.
  const segments = word.split(/(?<=[-/_.])/).filter(Boolean);

  const pieces: string[] = [];
  let current = "";

  for (const segment of segments) {
    // Segmente gehoeren zum selben Wort und werden ohne Leerzeichen gefuegt.
    if (current !== "" && font.widthOfTextAtSize(current + segment, size) <= maxWidth) {
      current += segment;
      continue;
    }

    if (current !== "") {
      pieces.push(current);
      current = "";
    }

    // Auch das einzelne Segment ist zu breit — jetzt hilft nur die Breite.
    if (font.widthOfTextAtSize(segment, size) > maxWidth) {
      let chunk = "";
      for (const char of segment) {
        if (chunk !== "" && font.widthOfTextAtSize(chunk + char, size) > maxWidth) {
          pieces.push(chunk);
          chunk = char;
        } else {
          chunk += char;
        }
      }
      current = chunk;
    } else {
      current = segment;
    }
  }

  if (current !== "") pieces.push(current);
  return pieces.length > 0 ? pieces : [word];
}

/**
 * Prueft, ob die Belegschrift jedes Zeichen darstellen kann.
 *
 * `drawText` wirft bei einer fehlenden Glyphe **nicht** — es zeichnet `.notdef`.
 * Ein Beleg an einen Kunden mit chinesischem Namen zeigte BT-44 deshalb gar
 * nicht an, waehrend das eingebettete XML ihn korrekt trug (Review 03.08.2026).
 * Weder KoSIT noch veraPDF sehen so etwas: Das eine prueft das XML, das andere
 * die Formatkonformitaet — den Inhalt des Blattes prueft keiner von beiden.
 *
 * Die Alternative waere eine Fallback-Schrift mit CJK-Abdeckung; Noto Sans CJK
 * wiegt rund 16 MB und geht damit in jedes Serverless-Bundle ein. Fuer den MVP
 * ist die ehrliche Absage der bessere Weg: Der Nutzer erfaehrt, welches Zeichen
 * das Problem ist, und kann den Namen transliterieren.
 */
function assertRenderable(texts: readonly NamedText[], fonts: Fonts): void {
  const problems = collectUnrenderable(texts, [fonts.regular, fonts.bold]);
  if (problems.length > 0) throw new UnsupportedGlyphError(problems);
}

/** Alle Freitexte einer Rechnung, die auf dem Blatt stehen. */
function invoiceTexts(input: GenerationInput): NamedText[] {
  const { draft } = input;

  const texts: NamedText[] = [
    { field: "BT-1 Rechnungsnummer", value: input.invoiceNumber },
    { field: "BT-10 Leitweg-ID", value: draft.buyerReference },
    { field: "BT-22 Bemerkung", value: draft.notes },
    { field: "BT-27 Name des Verkäufers", value: draft.seller.legalName },
    { field: "BT-35 Anschrift des Verkäufers", value: draft.seller.addressLine1 },
    { field: "BT-36 Adresszusatz des Verkäufers", value: draft.seller.addressLine2 },
    { field: "BT-37 Ort des Verkäufers", value: draft.seller.city },
    { field: "BT-38 Postleitzahl des Verkäufers", value: draft.seller.postalCode },
    { field: "BT-31 USt-IdNr. des Verkäufers", value: draft.seller.vatId },
    { field: "BT-32 Steuernummer des Verkäufers", value: draft.seller.taxNumber },
    { field: "BT-41 Kontaktname", value: draft.seller.contactName },
    { field: "BT-42 Telefon", value: draft.seller.contactPhone },
    { field: "BT-43 E-Mail", value: draft.seller.contactEmail },
    { field: "BT-44 Name des Erwerbers", value: draft.buyer.name },
    { field: "BT-50 Anschrift des Erwerbers", value: draft.buyer.addressLine1 },
    { field: "BT-51 Adresszusatz des Erwerbers", value: draft.buyer.addressLine2 },
    { field: "BT-52 Ort des Erwerbers", value: draft.buyer.city },
    { field: "BT-53 Postleitzahl des Erwerbers", value: draft.buyer.postalCode },
    { field: "BT-48 USt-IdNr. des Erwerbers", value: draft.buyer.vatId },
    { field: "§ 19-Hinweis", value: draft.smallBusiness.note },
  ];

  draft.lines.forEach((line, index) => {
    texts.push({ field: `Position ${index + 1}, Beschreibung`, value: line.description });
  });

  return texts;
}

/** Erste Fehlstelle je Feld — gesammelt, damit der Nutzer einmal korrigieren kann. */
function collectUnrenderable(texts: readonly NamedText[], fonts: readonly PDFFont[]): string[] {
  // `getCharacterSet()` liefert ein Array mit einigen tausend Codepoints. Ein
  // `includes()` pro Zeichen waere eine lineare Suche je Zeichen je Schrift —
  // bei 200 Positionen sind das Millionen Vergleiche fuer eine Pruefung, die
  // fast immer nichts findet. Einmal in ein Set, dann ist es eine Abfrage.
  const covered = fonts.map((font) => new Set(font.getCharacterSet()));
  const problems: string[] = [];

  for (const { field, value } of texts) {
    if (!value) continue;

    for (const char of value) {
      // Zeilenumbrueche und Tabs zeichnet das Layout nie — sie brauchen keine
      // Glyphe und wuerden hier faelschlich anschlagen.
      if (char === "\n" || char === "\r" || char === "\t") continue;

      const cp = char.codePointAt(0) ?? 0;
      if (covered.every((set) => set.has(cp))) continue;

      const hex = cp.toString(16).toUpperCase().padStart(4, "0");
      problems.push(`${field}: "${char}" (U+${hex}) lässt sich im Beleg nicht darstellen`);
      break;
    }
  }

  return problems;
}

function drawHeader(page: PDFPage, fonts: Fonts, input: SheetInput): number {
  const { draft, meta } = input;
  let y = A4.height - MARGIN;

  // Verkaeufer als Absenderzeile
  page.drawText(draft.seller.legalName ?? "", {
    x: MARGIN,
    y: y - 10,
    size: 11,
    font: fonts.bold,
    color: INK,
  });

  const sellerLines = [
    draft.seller.addressLine1,
    draft.seller.addressLine2,
    [draft.seller.postalCode, draft.seller.city].filter(Boolean).join(" "),
    draft.seller.countryCode === "DE" ? null : draft.seller.countryCode,
  ].filter((line): line is string => Boolean(line?.trim()));

  let sellerY = y - 26;
  for (const line of sellerLines) {
    page.drawText(line, { x: MARGIN, y: sellerY, size: 8.5, font: fonts.regular, color: INK_MUTED });
    sellerY -= 11;
  }

  // Belegkopf rechts: Belegart als Titel, darunter die Kopfangaben.
  drawRight(page, input.title, COL.net, y - 10, fonts.bold, 16);

  let metaY = y - 34;
  for (const [label, value] of meta) {
    drawRight(page, value, COL.net, metaY, fonts.regular, 9);
    drawRight(
      page,
      label,
      COL.net - Math.max(fonts.regular.widthOfTextAtSize(value, 9), 60) - 12,
      metaY,
      fonts.regular,
      9,
      INK_MUTED,
    );
    metaY -= 13;
  }

  y = Math.min(sellerY, metaY) - 26;

  // Empfaenger
  page.drawText(input.recipientLabel, {
    x: MARGIN,
    y,
    size: 8,
    font: fonts.bold,
    color: INK_MUTED,
  });
  y -= 15;

  const buyerLines = [
    draft.buyer.name,
    draft.buyer.addressLine1,
    draft.buyer.addressLine2,
    [draft.buyer.postalCode, draft.buyer.city].filter(Boolean).join(" "),
    draft.buyer.countryCode === "DE" ? null : draft.buyer.countryCode,
    draft.buyer.vatId ? `USt-IdNr. ${draft.buyer.vatId}` : null,
  ].filter((line): line is string => Boolean(line?.trim()));

  for (const [index, line] of buyerLines.entries()) {
    page.drawText(line, {
      x: MARGIN,
      y,
      size: index === 0 ? 10 : 9.5,
      font: index === 0 ? fonts.bold : fonts.regular,
      color: INK,
    });
    y -= index === 0 ? 15 : 12.5;
  }

  return y - 22;
}

/**
 * Der Beleg als Folge von Blättern.
 *
 * Bis zum Review am 03.08.2026 gab es genau eine Seite, und `y` lief bei langen
 * Rechnungen einfach ins Negative — pdf-lib zeichnet klaglos ausserhalb des
 * Blattes. Gemessen: **ab 21 Positionen** fehlte der Gesamtbetrag, ab 27 fehlten
 * Positionen. Weder KoSIT noch veraPDF schlagen dabei an; das eine prueft das
 * XML, das andere die Formatkonformitaet. Der Empfaenger bekam ein Blatt ohne
 * Rechnungsbetrag, waehrend das eingebettete XML vollstaendig war — und genau
 * dieses Auseinanderfallen von Bild und Daten soll ZUGFeRD ausschliessen.
 */
class Sheet {
  /** Unterkante des Satzspiegels: darunter beginnt die Fusszeile. */
  private static readonly BOTTOM = MARGIN + 52;

  readonly pages: PDFPage[] = [];
  private page: PDFPage;
  y: number;

  constructor(
    private readonly pdf: PDFDocument,
    private readonly fonts: Fonts,
    private readonly input: SheetInput,
  ) {
    this.page = this.newPage();
    this.y = drawHeader(this.page, fonts, input);
  }

  private newPage(): PDFPage {
    const page = this.pdf.addPage([A4.width, A4.height]);
    page.drawRectangle({ x: 0, y: 0, width: A4.width, height: A4.height, color: SHEET });
    this.pages.push(page);
    return page;
  }

  get current(): PDFPage {
    return this.page;
  }

  /**
   * Stellt sicher, dass `needed` Punkte Platz sind — sonst neue Seite.
   *
   * Gibt zurueck, ob umbrochen wurde, damit der Aufrufer den Tabellenkopf
   * wiederholen kann. Eine Positionszeile wird nie ueber zwei Blaetter
   * getrennt: Sie fragt vorab nach ihrer vollen Hoehe.
   */
  ensure(needed: number): boolean {
    if (this.y - needed >= Sheet.BOTTOM) return false;

    this.page = this.newPage();
    // Folgeseiten tragen keinen Adresskopf mehr — nur die Kennung des Belegs,
    // damit ein einzeln herausgerissenes Blatt zuordenbar bleibt.
    this.y = A4.height - MARGIN;
    drawRight(
      this.page,
      this.input.runningHead,
      COL.net,
      this.y,
      this.fonts.regular,
      8,
      INK_MUTED,
    );
    this.y -= 24;
    return true;
  }
}

/**
 * Weist dieser Beleg ueberhaupt Umsatzsteuer aus?
 *
 * Stehen ausschliesslich befreite Gruppen darauf — der Kleinunternehmerfall
 * nach § 19 UStG (guidelines 019a: Kategorie `E`) —, entfallen die Spalte
 * `USt.` und die Steuerzeile im Summenblock ganz. „Umsatzsteuer (steuerfrei)
 * 0,00 €" liest sich wie „mit 0 % besteuert", und genau das ist § 19 nicht:
 * Die Steuer wird nicht erhoben, nicht auf null gesetzt. Was der Beleg
 * stattdessen traegt, ist der Befreiungsgrund unter den Summen.
 *
 * Bei gemischten Saetzen — auch wenn nur **eine** Gruppe besteuert ist —
 * bleibt die Spalte stehen: Dort ist die Null eine Aussage ueber die Position
 * und keine ueber den ganzen Beleg.
 *
 * Die Entscheidung selbst steht in der Steuer-Engine (`showsTaxAmounts`): Sie
 * ist eine steuerliche Aussage und keine Layoutfrage, und sie muss mit dem
 * Pflichtangaben-Check zusammenpassen. Bis zum Review am 03.09.2026 stand hier
 * `EXEMPT_CATEGORIES` — damit fiel auch `Z` (mit 0 % besteuert) unter die
 * Regel, und weil `Z` per BR-Z-10 keinen Befreiungsgrund tragen darf, sagte das
 * Blatt zur Umsatzsteuer am Ende gar nichts mehr (Befund S2).
 */
function showsTax(totals: InvoiceTotals): boolean {
  return showsTaxAmounts(totals.groups);
}

/** Kopfzeile der Positionstabelle. Wird auf jeder Seite wiederholt. */
function drawTableHead(page: PDFPage, fonts: Fonts, startY: number, withTax: boolean): number {
  let y = startY;

  page.drawText("Pos.", { x: COL.pos, y, size: 8, font: fonts.bold, color: INK_MUTED });
  page.drawText("Beschreibung", { x: COL.description, y, size: 8, font: fonts.bold, color: INK_MUTED });
  drawRight(page, "Menge", COL.quantity, y, fonts.bold, 8, INK_MUTED);
  drawRight(page, "Einzelpreis", COL.unitPrice, y, fonts.bold, 8, INK_MUTED);
  if (withTax) {
    drawRight(page, "USt.", COL.rate, y, fonts.bold, 8, INK_MUTED);
  }
  drawRight(page, "Betrag netto", COL.net, y, fonts.bold, 8, INK_MUTED);

  y -= 7;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: MARGIN + CONTENT_WIDTH, y },
    thickness: 0.75,
    color: RULE,
  });

  return y - 15;
}

function drawLineTable(sheet: Sheet, fonts: Fonts, input: SheetInput): void {
  const { draft, totals } = input;
  const descriptionWidth = COL.quantity - COL.description - 50;
  const withTax = showsTax(totals);

  sheet.y = drawTableHead(sheet.current, fonts, sheet.y, withTax);

  draft.lines.forEach((line, index) => {
    const wrapped = wrap(line.description, fonts.regular, 9.5, descriptionWidth);
    // Volle Hoehe der Zeile vorab: erste Zeile + Fortsetzungszeilen + Abstand.
    const rowHeight = 13 * wrapped.length + 5;

    if (sheet.ensure(rowHeight)) {
      sheet.y = drawTableHead(sheet.current, fonts, sheet.y, withTax);
    }

    const page = sheet.current;
    let y = sheet.y;

    page.drawText(String(index + 1), { x: COL.pos, y, size: 9.5, font: fonts.regular, color: INK_MUTED });
    page.drawText(wrapped[0], { x: COL.description, y, size: 9.5, font: fonts.regular, color: INK });

    drawRight(page, line.quantity, COL.quantity, y, fonts.regular, 9.5);
    drawRight(page, formatEuro(line.unitPrice), COL.unitPrice, y, fonts.regular, 9.5);
    if (withTax) {
      drawRight(page, formatRate(line.taxRate), COL.rate, y, fonts.regular, 9.5, INK_MUTED);
    }
    drawRight(page, formatEuro(totals.lineNets[index]), COL.net, y, fonts.regular, 9.5);

    y -= 13;
    for (const extra of wrapped.slice(1)) {
      page.drawText(extra, { x: COL.description, y, size: 9.5, font: fonts.regular, color: INK });
      y -= 13;
    }

    sheet.y = y - 5;
  });

  sheet.current.drawLine({
    start: { x: MARGIN, y: sheet.y + 6 },
    end: { x: MARGIN + CONTENT_WIDTH, y: sheet.y + 6 },
    thickness: 0.75,
    color: RULE,
  });

  sheet.y -= 12;
}

function drawTotals(sheet: Sheet, fonts: Fonts, input: SheetInput): void {
  const { totals, draft } = input;
  const labelX = COL.net - 150;
  // Auf einem ausschliesslich befreiten Beleg entfaellt die Steuerzeile
  // vollstaendig (siehe `showsTax`): Es bleiben Nettosumme und Gesamtbetrag,
  // und die tragen dann denselben Wert.
  const taxRows = showsTax(totals) ? totals.groups.length : 0;

  // Der Summenblock wird nie zerrissen: Er fragt vorab nach seiner vollen
  // Hoehe — Netto-Zeile, eine Zeile je Steuergruppe, Trennlinie, Gesamtbetrag.
  // Ein Gesamtbetrag allein auf einem Folgeblatt waere schlechter lesbar als
  // ein halb leeres Blatt davor.
  sheet.ensure(14 + 14 * taxRows + 40);

  const page = sheet.current;
  let y = sheet.y;

  drawRight(page, "Summe netto", labelX, y, fonts.regular, 9.5, INK_MUTED);
  drawRight(page, formatEuro(totals.lineTotal), COL.net, y, fonts.regular, 9.5);
  y -= 14;

  // Steueraufschluesselung pro Gruppe (BG-23) — bei gemischten Saetzen steht
  // jede Gruppe einzeln. Genau das verlangt Spec 06. Im § 19-Fall laeuft die
  // Schleife nicht: `taxRows` ist dann 0.
  for (const group of taxRows === 0 ? [] : totals.groups) {
    // Kategorien ohne erhobene Steuer tragen keinen sinnvollen Satz —
    // "Umsatzsteuer 0 % auf 1.000,00 €" waere fuer den Empfaenger
    // irrefuehrend. Die Menge kommt aus der Engine und nicht als Literal: Der
    // Vergleich auf `"Z"` hatte die Umstellung auf `E` (guidelines 019a) nicht
    // mitbekommen und stand so im ausgelieferten PDF jedes Kleinunternehmers.
    //
    // Seit dem Review am 03.09.2026 ist es `UNTAXED_CATEGORIES` statt
    // `EXEMPT_CATEGORIES`: Bei `Z` **ist** „0 % auf 850,00 €" die richtige
    // Zeile, „(steuerfrei)" waere dort die falsche Auskunft (Befund S2).
    const label = UNTAXED_CATEGORIES.has(group.taxCategory)
      ? "Umsatzsteuer (steuerfrei)"
      : `Umsatzsteuer ${formatRate(group.taxRate)} auf ${formatEuro(group.taxableAmount)}`;

    drawRight(page, label, labelX, y, fonts.regular, 9.5, INK_MUTED);
    drawRight(page, formatEuro(group.taxAmount), COL.net, y, fonts.regular, 9.5);
    y -= 14;
  }

  y -= 4;
  page.drawLine({
    start: { x: labelX - 40, y: y + 6 },
    end: { x: COL.net, y: y + 6 },
    thickness: 0.75,
    color: RULE,
  });
  y -= 10;

  drawRight(page, input.grandTotalLabel, labelX, y, fonts.bold, 11);
  drawRight(page, formatEuro(totals.grandTotal), COL.net, y, fonts.bold, 11);
  y -= 26;

  sheet.y = y;

  // § 19-Hinweis als Pflichtangabe, nicht als Fussnote. Er darf unter keinen
  // Umstaenden unter den Blattrand rutschen — deshalb zeilenweise mit Umbruch.
  if (draft.smallBusiness.active && draft.smallBusiness.note) {
    drawFlow(sheet, wrap(draft.smallBusiness.note, fonts.regular, 9, CONTENT_WIDTH), fonts, INK);
    sheet.y -= 10;
  }

  if (draft.notes) {
    drawFlow(sheet, wrap(draft.notes, fonts.regular, 9, CONTENT_WIDTH), fonts, INK_MUTED);
  }
}

/** Fliesstext ueber Seitengrenzen hinweg. */
function drawFlow(
  sheet: Sheet,
  lines: readonly string[],
  fonts: Fonts,
  color: ReturnType<typeof rgb>,
): void {
  for (const line of lines) {
    sheet.ensure(12);
    sheet.current.drawText(line, {
      x: MARGIN,
      y: sheet.y,
      size: 9,
      font: fonts.regular,
      color,
    });
    sheet.y -= 12;
  }
}

/**
 * Fusszeile auf **jedem** Blatt, mit Seitenzaehlung.
 *
 * Die Zaehlung "Seite 2 von 3" ist bei einem mehrseitigen Beleg keine Zierde:
 * Sie ist der einzige Hinweis darauf, dass ueberhaupt weitere Blaetter dazu
 * gehoeren — und damit die Voraussetzung dafuer, ein unvollstaendig
 * ausgedrucktes Dokument als solches zu erkennen.
 */
function drawFooter(
  page: PDFPage,
  fonts: Fonts,
  input: SheetInput,
  pageNumber: number,
  pageCount: number,
): void {
  const { draft } = input;
  const y = MARGIN;

  page.drawLine({
    start: { x: MARGIN, y: y + 34 },
    end: { x: MARGIN + CONTENT_WIDTH, y: y + 34 },
    thickness: 0.75,
    color: RULE,
  });

  const left = [draft.seller.legalName, draft.seller.contactName]
    .filter(Boolean)
    .join(" · ");
  const middle = [draft.seller.contactPhone, draft.seller.contactEmail]
    .filter(Boolean)
    .join(" · ");
  const right = draft.seller.vatId
    ? `USt-IdNr. ${draft.seller.vatId}`
    : draft.seller.taxNumber
      ? `Steuernummer ${draft.seller.taxNumber}`
      : "";

  page.drawText(left, { x: MARGIN, y: y + 20, size: 7.5, font: fonts.regular, color: INK_MUTED });
  page.drawText(middle, { x: MARGIN, y: y + 10, size: 7.5, font: fonts.regular, color: INK_MUTED });
  drawRight(page, right, COL.net, y + 20, fonts.regular, 7.5, INK_MUTED);

  // Einseitige Belege tragen keine Zaehlung — "Seite 1 von 1" ist Rauschen.
  if (pageCount > 1) {
    drawRight(
      page,
      `Seite ${pageNumber} von ${pageCount}`,
      COL.net,
      y + 10,
      fonts.regular,
      7.5,
      INK_MUTED,
    );
  }
}

/**
 * Das Blatt selbst: Kopf, Einleitung, Positionen, Summen, Fusszeilen.
 * Gemeinsam fuer Rechnung und Angebot.
 */
function renderSheet(pdf: PDFDocument, fonts: Fonts, input: SheetInput): void {
  const sheet = new Sheet(pdf, fonts, input);

  // Einleitung (nur Angebot). Eine Rechnung hat keine — dort bleibt das Blatt
  // byte-gleich zum Stand vor Spec 23 B.
  // Zeilenumbrueche des Nutzers bleiben stehen (Anrede, Absatz) — `wrap` allein
  // wuerde sie wie Leerzeichen behandeln.
  if (input.intro) {
    const lines = input.intro
      .split(/\r?\n/)
      .flatMap((paragraph) => wrap(paragraph, fonts.regular, 9, CONTENT_WIDTH));
    drawFlow(sheet, lines, fonts, INK);
    sheet.y -= 14;
  }

  drawLineTable(sheet, fonts, input);
  drawTotals(sheet, fonts, input);

  // Fusszeilen zuletzt: Die Gesamtzahl der Blaetter steht erst fest, wenn alles
  // gesetzt ist.
  sheet.pages.forEach((p, index) => {
    drawFooter(p, fonts, input, index + 1, sheet.pages.length);
  });
}

/**
 * Das Beleg-PDF.
 *
 * `ciiXml` entscheidet ueber den Ausgabepfad und ist der **einzige**
 * Unterschied zwischen beiden (Spec 13, guidelines 019):
 *
 *   String -> ZUGFeRD: PDF/A-3 mit eingebettetem CII, `/AF`, `AFRelationship`
 *             und Factur-X-XMP-Extension.
 *   `null` -> „sonstige Rechnung": dasselbe Blatt als PDF/A-3b, ohne Anhang und
 *             ohne die Metadaten, die einen Anhang beschreiben.
 *
 * Ein Schalter, kein zweiter Codepfad: Layout, Schriften, OutputIntent,
 * Betraege und Byte-Stabilitaet kommen aus demselben Code. Zwei Builder waeren
 * zwei Belege, die im Zweifel unterschiedlich aussehen — und der PDF-Pfad ist
 * genau der, den niemand gegen KoSIT halten kann.
 */
export async function generateInvoicePdf(
  input: GenerationInput,
  ciiXml: string | null,
): Promise<Uint8Array> {
  assertProfileRequirements(input);

  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);

  // Subset-Einbettung: PDF/A verbietet die Standard-14-Fonts, weil sie sich auf
  // Zeichensaetze verlassen, die im Dokument gar nicht stehen. `subset: true`
  // nimmt nur die tatsaechlich benutzten Glyphen mit — sonst waeren es 1,2 MB
  // Schrift pro Rechnung.
  const fonts: Fonts = {
    regular: await pdf.embedFont(asset("NotoSans-Regular.ttf"), { subset: true }),
    bold: await pdf.embedFont(asset("NotoSans-Bold.ttf"), { subset: true }),
  };

  // Kann die Schrift ueberhaupt jedes Zeichen zeigen? Vor dem Layout, nicht
  // danach — ein halb gezeichnetes Blatt waere nichts wert.
  assertRenderable(invoiceTexts(input), fonts);

  renderSheet(pdf, fonts, invoiceSheet(input));

  // --- Anhang: das CII-XML ------------------------------------------------
  const issued = new Date(`${input.draft.issueDate}T00:00:00Z`);

  if (ciiXml !== null) {
    await pdf.attach(new TextEncoder().encode(ciiXml), ZUGFERD_ATTACHMENT_NAME, {
      mimeType: "text/xml",
      description: "Rechnungsdaten im CII-Format (ZUGFeRD/Factur-X)",
      // Fachliches Datum statt `new Date()` — sonst waere die Ausgabe nicht
      // byte-stabil (Spec 06, AK).
      creationDate: issued,
      modificationDate: issued,
      afRelationship: AFRelationship.Alternative,
    });

    // pdf-lib sammelt Anhaenge nur ein und materialisiert die /Filespec-Objekte
    // erst beim Speichern. Ohne dieses vorgezogene `flush()` gaebe es zum
    // Zeitpunkt der /AF-Verknuepfung noch gar nichts zu verknuepfen.
    await pdf.flush();

    const attached = linkEmbeddedFiles(pdf);
    if (attached === 0) {
      throw new Error("Das CII-XML wurde nicht eingebettet — kein /Filespec im Dokument.");
    }
  }

  // --- PDF/A-3b-Mechanik ---------------------------------------------------
  setOutputIntent(pdf, asset("sRGB-IEC61966-2.1.icc"));

  const title = `Rechnung ${input.invoiceNumber}`;
  const author = input.draft.seller.legalName ?? "";
  const creator = "E-Rechnung (Rechnungserstellung-Tool)";
  // Ohne Anhang traegt das Dokument kein Format-Profil — es ist eine Rechnung
  // als PDF und behauptet nichts ueber ZUGFeRD oder XRechnung. Das Profil-Label
  // hier stehen zu lassen waere die Aussage, es liesse sich maschinell
  // auslesen (Spec 13).
  const subject =
    ciiXml === null
      ? `Rechnung (PDF/A-3b, ohne XML) · ${input.invoiceNumber}`
      : `${PROFILE_CONFIG[input.profile].label} · ${input.invoiceNumber}`;

  // Info-Dictionary und XMP muessen uebereinstimmen — veraPDF prueft das.
  pdf.setTitle(title);
  pdf.setAuthor(author);
  pdf.setSubject(subject);
  pdf.setCreator(creator);
  pdf.setProducer(creator);
  pdf.setCreationDate(issued);
  pdf.setModificationDate(issued);

  setXmpMetadata(pdf, {
    title,
    author,
    subject,
    creator,
    date: issued,
    embeddedXml: ciiXml !== null,
  });

  // Der Anhang geht in die Datei-ID ein, wo es einen gibt — zwei Belege mit
  // derselben Nummer und verschiedenem Inhalt sollen nicht dieselbe ID tragen.
  // Ohne Anhang traegt die Laenge nichts bei; `0` haelt die Kennung stabil.
  setTrailerId(pdf, `${input.invoiceNumber}|${ciiXml?.length ?? 0}|${input.profile}`);

  // Object Streams aus: In PDF/A-3 erlaubt, aber sie verstecken die
  // Objektstruktur vor jedem Werkzeug, das man zur Fehlersuche braucht.
  return pdf.save({ useObjectStreams: false });
}

/**
 * Eingabe des Angebots-PDF (Spec 23 B, guidelines 035 P. 9).
 *
 * Bewusst **keine** `GenerationInput`: Ein Angebot ist keine Rechnung, hat
 * kein Profil und kein XML. Die Felder sind dieselben Bausteine wie im
 * `InvoiceDraft` (Kaeufer, Positionen, § 19), damit das Blatt dasselbe ist.
 */
export type QuotePdfInput = {
  draft: SheetDraft & {
    issueDate: string;
    validUntil: string;
    buyerReference: string | null;
    intro: string | null;
  };
  totals: InvoiceTotals;
  /** `AN-JJJJ-NNNN` — ein Angebots-PDF gibt es nur mit vergebener Nummer. */
  number: string;
};

function quoteSheet(input: QuotePdfInput): SheetInput {
  const { draft, number } = input;

  const meta: Array<[string, string]> = [
    ["Angebotsnummer", number],
    ["Angebotsdatum", formatDate(draft.issueDate)],
    ["Gültig bis", formatDate(draft.validUntil)],
  ];
  if (draft.buyerReference) meta.push(["Ihre Referenz", draft.buyerReference]);

  return {
    draft,
    totals: input.totals,
    title: "ANGEBOT",
    meta,
    recipientLabel: "Angebotsempfänger",
    runningHead: `Angebot ${number}`,
    grandTotalLabel: "Gesamtbetrag",
    intro: draft.intro,
  };
}

function quoteTexts(input: QuotePdfInput): NamedText[] {
  const { draft } = input;

  const texts: NamedText[] = [
    { field: "Angebotsnummer", value: input.number },
    { field: "Referenz", value: draft.buyerReference },
    { field: "Einleitung", value: draft.intro },
    { field: "Bemerkung", value: draft.notes },
    { field: "Name des Verkäufers", value: draft.seller.legalName },
    { field: "Anschrift des Verkäufers", value: draft.seller.addressLine1 },
    { field: "Adresszusatz des Verkäufers", value: draft.seller.addressLine2 },
    { field: "Ort des Verkäufers", value: draft.seller.city },
    { field: "Postleitzahl des Verkäufers", value: draft.seller.postalCode },
    { field: "USt-IdNr. des Verkäufers", value: draft.seller.vatId },
    { field: "Steuernummer des Verkäufers", value: draft.seller.taxNumber },
    { field: "Kontaktname", value: draft.seller.contactName },
    { field: "Telefon", value: draft.seller.contactPhone },
    { field: "E-Mail", value: draft.seller.contactEmail },
    { field: "Name des Empfängers", value: draft.buyer.name },
    { field: "Anschrift des Empfängers", value: draft.buyer.addressLine1 },
    { field: "Adresszusatz des Empfängers", value: draft.buyer.addressLine2 },
    { field: "Ort des Empfängers", value: draft.buyer.city },
    { field: "Postleitzahl des Empfängers", value: draft.buyer.postalCode },
    { field: "USt-IdNr. des Empfängers", value: draft.buyer.vatId },
    { field: "§ 19-Hinweis", value: draft.smallBusiness.note },
  ];

  draft.lines.forEach((line, index) => {
    texts.push({ field: `Position ${index + 1}, Beschreibung`, value: line.description });
  });

  return texts;
}

/**
 * Das Angebots-PDF: dasselbe Blatt wie die Rechnung, als PDF/A-3b **ohne**
 * Anhang, ohne XML und ohne KoSIT-Gate (guidelines 035 P. 9).
 *
 * Byte-stabil wie die Rechnung: alle Zeitstempel aus dem Angebotsdatum, die
 * Datei-ID aus der Nummer. Ein zweiter Lauf mit denselben Daten ergibt
 * dieselben Bytes — darauf baut „PDF erzeugen“ nach einem gescheiterten Upload.
 */
export async function generateQuotePdf(input: QuotePdfInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);

  const fonts: Fonts = {
    regular: await pdf.embedFont(asset("NotoSans-Regular.ttf"), { subset: true }),
    bold: await pdf.embedFont(asset("NotoSans-Bold.ttf"), { subset: true }),
  };

  assertRenderable(quoteTexts(input), fonts);
  renderSheet(pdf, fonts, quoteSheet(input));

  setOutputIntent(pdf, asset("sRGB-IEC61966-2.1.icc"));

  const issued = new Date(`${input.draft.issueDate}T00:00:00Z`);
  const title = `Angebot ${input.number}`;
  const author = input.draft.seller.legalName ?? "";
  const creator = "E-Rechnung (Rechnungserstellung-Tool)";
  const subject = `Angebot (PDF/A-3b) · ${input.number}`;

  pdf.setTitle(title);
  pdf.setAuthor(author);
  pdf.setSubject(subject);
  pdf.setCreator(creator);
  pdf.setProducer(creator);
  pdf.setCreationDate(issued);
  pdf.setModificationDate(issued);

  setXmpMetadata(pdf, { title, author, subject, creator, date: issued, embeddedXml: false });
  setTrailerId(pdf, `${input.number}|0|quote`);

  return pdf.save({ useObjectStreams: false });
}
