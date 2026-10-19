import type { Booking, BookingBatchWriter, DatevSettings, PackageFile, WriterInput } from "@/lib/incoming/datev/types";

/**
 * Schreiber fuer den DATEV-Buchungsstapel (Spec 22, guidelines 030).
 *
 * ## Quelle
 *
 * DATEV Developer Portal, Dateiformate > DATEV-Format (gelesen 06./07.10.2026):
 *   - Einstieg: Semikolon, CR/LF je Zeile, Textfelder in "..", innere "
 *     verdoppelt, keine Steuerzeichen, Dezimalkomma ohne Tausenderpunkte.
 *     Zeile 1 Header, Zeile 2 Spaltenueberschriften, ab Zeile 3 Daten;
 *     Dateiname mit Praefix `EXTF_`.
 *   - Zeichensatz: Standard ISO-8859-1 / CP1252. Unicode nur mit BOM und nur
 *     beim manuellen Import — deshalb hier CP1252 ohne BOM.
 *   - Formatbeschreibung > Header: 31 Felder, Versionsnummer 700,
 *     Formatkategorie 21, Formatname "Buchungsstapel", Formatversion 13.
 *   - Formatbeschreibung > Buchungsstapel: 125 Felder, Ausdruck je Feld.
 *     Empfehlung: eine Datei je Buchungsperiode.
 *   - Musterdaten `EXTF_Buchungsstapel.csv` (Stand 18.06.2025): Spaltenzeile
 *     unten **woertlich** daraus. Die Musterdatei selbst ist UTF-8 ohne BOM —
 *     ein Widerspruch zur Zeichensatz-Seite; geschrieben wird nach der
 *     Formatbeschreibung (CP1252). Offener Punkt der Import-Probe; Eingangsrechnung dort als Konto = Kreditor,
 *     S/H = "H", Gegenkonto = Aufwand, BU-Schluessel "501".
 *
 * ## Abbildung einer Buchung (Feldnummern des Buchungsstapels)
 *
 *   #1   Umsatz          Brutto der Steuergruppe, positiv, `1234,56`
 *   #2   S/H             bezieht sich auf #7: Rechnung "H" (Kreditor im
 *                        Haben), Gutschrift "S"
 *   #7   Konto           Kreditorenkonto
 *   #8   Gegenkonto      Aufwandskonto
 *   #9   BU-Schluessel   ohne Fuellnull wie in den Musterdaten ("501"); der
 *                        Ausdruck der Seite verlangt vier Stellen. Offener
 *                        Punkt der Import-Probe.
 *   #10  Belegdatum      TTMM; das Jahr ermittelt DATEV aus Header #13
 *   #11  Belegfeld 1     Rechnungsnummer, auf den zulaessigen Zeichensatz gebracht
 *   #14  Buchungstext    Lieferantenname, hoechstens 60 Zeichen
 *   #48/#49              Zusatzinformation "Belegdatei" → Pfad im Paket. Das
 *                        DATEV-Format kennt keine Verknuepfung auf Dateien im
 *                        ZIP (#20 Beleglink nur auf Belege in DATEV per GUID);
 *                        ob das reicht, entscheidet der Steuerberater
 *                        (guidelines 030).
 *   #114 Festschreibung  0 — leer hiesse „wird automatisch festgeschrieben“;
 *                        der Steuerberater soll pruefen und korrigieren koennen.
 *
 * Alle uebrigen Felder bleiben leer, ohne Anfuehrungszeichen (so auch in den
 * Musterdaten). Die Waehrung (#3) faellt auf den Header zurueck: EUR — die
 * Datenbank laesst fuer Eingangsrechnungen nur EUR zu.
 *
 * ## Dateien
 *
 * Eine Datei je Kalendermonat des Belegdatums (Empfehlung der Quelle). Ein
 * Monat liegt immer in genau einem Wirtschaftsjahr, weil es am Monatsersten
 * beginnt — so stimmt das aus Header #13 abgeleitete Jahr fuer jedes TTMM.
 *
 * ## Vollstaendig oder gar nicht (guidelines 024)
 *
 * Laesst sich ein Feld einer Buchung nicht formatgerecht schreiben (Zeichen
 * ausserhalb von CP1252, Betrag zu gross, Kontonummer zu lang), meldet
 * `render` den Beleg in `failures`, und es entsteht keine Datei.
 *
 * ## Freigabe
 *
 * `importVerified: false` — bisher keine Import-Probe in DATEV. Der Export
 * bleibt gesperrt, bis sie ohne Nacharbeit durchgelaufen ist (`run.ts`).
 */

const HEADER_VERSION = 700;
const FORMAT_CATEGORY = 21;
const FORMAT_NAME = "Buchungsstapel";
const FORMAT_VERSION = 13;
const MAX_BOOKINGS_PER_FILE = 99999;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Spaltenueberschriften, woertlich aus den Musterdaten (Zeile 2). */
const COLUMN_NAMES: readonly string[] = [
  "Umsatz (ohne Soll/Haben-Kz)",
  "Soll/Haben-Kennzeichen",
  "WKZ Umsatz",
  "Kurs",
  "Basis-Umsatz",
  "WKZ Basis-Umsatz",
  "Konto",
  "Gegenkonto (ohne BU-Schlüssel)",
  "BU-Schlüssel",
  "Belegdatum",
  "Belegfeld 1",
  "Belegfeld 2",
  "Skonto",
  "Buchungstext",
  "Postensperre",
  "Diverse Adressnummer",
  "Geschäftspartnerbank",
  "Sachverhalt",
  "Zinssperre",
  "Beleglink",
  "Beleginfo - Art 1",
  "Beleginfo - Inhalt 1",
  "Beleginfo - Art 2",
  "Beleginfo - Inhalt 2",
  "Beleginfo - Art 3",
  "Beleginfo - Inhalt 3",
  "Beleginfo - Art 4",
  "Beleginfo - Inhalt 4",
  "Beleginfo - Art 5",
  "Beleginfo - Inhalt 5",
  "Beleginfo - Art 6",
  "Beleginfo - Inhalt 6",
  "Beleginfo - Art 7",
  "Beleginfo - Inhalt 7",
  "Beleginfo - Art 8",
  "Beleginfo - Inhalt 8",
  "KOST1 - Kostenstelle",
  "KOST2 - Kostenstelle",
  "Kost-Menge",
  "EU-Land u. UStID (Bestimmung)",
  "EU-Steuersatz (Bestimmung)",
  "Abw. Versteuerungsart",
  "Sachverhalt L+L",
  "Funktionsergänzung L+L",
  "BU 49 Hauptfunktionstyp",
  "BU 49 Hauptfunktionsnummer",
  "BU 49 Funktionsergänzung",
  "Zusatzinformation - Art 1",
  "Zusatzinformation- Inhalt 1",
  "Zusatzinformation - Art 2",
  "Zusatzinformation- Inhalt 2",
  "Zusatzinformation - Art 3",
  "Zusatzinformation- Inhalt 3",
  "Zusatzinformation - Art 4",
  "Zusatzinformation- Inhalt 4",
  "Zusatzinformation - Art 5",
  "Zusatzinformation- Inhalt 5",
  "Zusatzinformation - Art 6",
  "Zusatzinformation- Inhalt 6",
  "Zusatzinformation - Art 7",
  "Zusatzinformation- Inhalt 7",
  "Zusatzinformation - Art 8",
  "Zusatzinformation- Inhalt 8",
  "Zusatzinformation - Art 9",
  "Zusatzinformation- Inhalt 9",
  "Zusatzinformation - Art 10",
  "Zusatzinformation- Inhalt 10",
  "Zusatzinformation - Art 11",
  "Zusatzinformation- Inhalt 11",
  "Zusatzinformation - Art 12",
  "Zusatzinformation- Inhalt 12",
  "Zusatzinformation - Art 13",
  "Zusatzinformation- Inhalt 13",
  "Zusatzinformation - Art 14",
  "Zusatzinformation- Inhalt 14",
  "Zusatzinformation - Art 15",
  "Zusatzinformation- Inhalt 15",
  "Zusatzinformation - Art 16",
  "Zusatzinformation- Inhalt 16",
  "Zusatzinformation - Art 17",
  "Zusatzinformation- Inhalt 17",
  "Zusatzinformation - Art 18",
  "Zusatzinformation- Inhalt 18",
  "Zusatzinformation - Art 19",
  "Zusatzinformation- Inhalt 19",
  "Zusatzinformation - Art 20",
  "Zusatzinformation- Inhalt 20",
  "Stück",
  "Gewicht",
  "Zahlweise",
  "Forderungsart",
  "Veranlagungsjahr",
  "Zugeordnete Fälligkeit",
  "Skontotyp",
  "Auftragsnummer",
  "Buchungstyp",
  "USt-Schlüssel (Anzahlungen)",
  "EU-Land (Anzahlungen)",
  "Sachverhalt L+L (Anzahlungen)",
  "EU-Steuersatz (Anzahlungen)",
  "Erlöskonto (Anzahlungen)",
  "Herkunft-Kz",
  "Buchungs GUID",
  "KOST-Datum",
  "SEPA-Mandatsreferenz",
  "Skontosperre",
  "Gesellschaftername",
  "Beteiligtennummer",
  "Identifikationsnummer",
  "Zeichnernummer",
  "Postensperre bis",
  "Bezeichnung SoBil-Sachverhalt",
  "Kennzeichen SoBil-Buchung",
  "Festschreibung",
  "Leistungsdatum",
  "Datum Zuord. Steuerperiode",
  "Fälligkeit",
  "Generalumkehr (GU)",
  "Steuersatz",
  "Land",
  "Abrechnungsreferenz",
  "BVV-Position",
  "EU-Land u. UStID (Ursprung)",
  "EU-Steuersatz (Ursprung)",
  "Abw. Skontokonto",
];

// ---------------------------------------------------------------------------
// Zeichensatz
// ---------------------------------------------------------------------------

/** Unicode-Zeichen → CP1252-Byte, aus dem Decoder der Laufzeit abgeleitet. */
const CP1252 = (() => {
  const decoder = new TextDecoder("windows-1252");
  const table = new Map<string, number>();
  for (let byte = 0; byte < 256; byte++) {
    const char = decoder.decode(new Uint8Array([byte]));
    if (!table.has(char)) table.set(char, byte);
  }
  return table;
})();

function isEncodable(value: string): boolean {
  for (const char of value) if (!CP1252.has(char)) return false;
  return true;
}

function encode(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  let i = 0;
  for (const char of value) bytes[i++] = CP1252.get(char) as number;
  return bytes.subarray(0, i);
}

// ---------------------------------------------------------------------------
// Felder
// ---------------------------------------------------------------------------

type Failure = { invoiceId: string; code: string };

/** Textfeld: in Anfuehrungszeichen, innere verdoppelt. */
function quoted(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/** Steuerzeichen raus (die Quelle verbietet sie in Textfeldern), Leerraum zusammenfassen. */
function plain(value: string): string {
  return value
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Buchungstext (#14, `.{0,60}`). Beginnt er mit einem Formel-Praefix, wird
 * ein Apostroph vorangestellt — falls jemand die Datei in einer
 * Tabellenkalkulation oeffnet (Spec 22).
 */
export function bookingText(raw: string | null): string {
  const value = plain(raw ?? "");
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return Array.from(safe).slice(0, 60).join("");
}

/**
 * Belegfeld 1 (#11, `[\w$&%*+\-/]{0,36}`). Die Quelle verbietet ausdruecklich
 * Leerzeichen, Umlaute, Punkt, Komma, Semikolon und Doppelpunkt; solche
 * Zeichen fallen weg, ebenso fuehrende `+`/`-` (Formel-Praefix). Ist die
 * Nummer laenger als 36 Zeichen, bleiben die **letzten** 36 — der
 * unterscheidende Teil einer Rechnungsnummer steht meist hinten.
 */
export function documentField(raw: string | null): string {
  const cleaned = (raw ?? "").replace(/[^A-Za-z0-9_$&%*+\-/]/g, "");
  return cleaned.slice(-36).replace(/^[+-]+/, "");
}

/** Betrag `1234.56` → `1234,56`; `null`, wenn er nicht in `\d{1,10},\d{2}` (nicht 0) passt. */
function amountField(amount: string): string | null {
  const match = /^(\d{1,10})\.(\d{2})$/.exec(amount);
  if (!match || /^0+$/.test(match[1] + match[2])) return null;
  return `${match[1]},${match[2]}`;
}

/** Konto (#7/#8): Ziffern, nicht nur Nullen, hoechstens `max` Stellen. */
function accountOk(account: string, max: number): boolean {
  return /^\d+$/.test(account) && !/^0+$/.test(account) && account.length <= max;
}

/** `YYYY-MM-DD` (ISO-Datum aus der Datenbank) → Teile. */
function dateParts(iso: string): { year: number; month: number; day: number } {
  const [year, month, day] = iso.split("-").map(Number);
  return { year, month, day };
}

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

// ---------------------------------------------------------------------------
// Zeilen
// ---------------------------------------------------------------------------

function bookingRow(booking: Booking, settings: DatevSettings, documentPath: string | undefined): string[] | Failure {
  const fail = (code: string): Failure => ({ invoiceId: booking.invoiceId, code });

  if (documentPath === undefined) return fail("document_missing");

  const amount = amountField(booking.amount);
  if (amount === null) return fail("amount_out_of_range");

  // Personenkonten duerfen eine Stelle laenger sein als die Sachkontenlaenge.
  if (!accountOk(booking.expenseAccount, settings.glAccountLength)) return fail("expense_account_length");
  if (!accountOk(booking.creditorAccount, settings.glAccountLength + 1)) return fail("creditor_account_length");

  if (!/^\d{1,4}$/.test(booking.taxKey)) return fail("tax_key_invalid");

  const text = bookingText(booking.text);
  if (!isEncodable(text)) return fail("text_not_encodable");

  const { month, day } = dateParts(booking.documentDate);

  const row = new Array<string>(COLUMN_NAMES.length).fill("");
  row[0] = amount;
  row[1] = quoted(booking.side === "expense_debit" ? "H" : "S");
  row[6] = booking.creditorAccount;
  row[7] = booking.expenseAccount;
  row[8] = quoted(booking.taxKey);
  row[9] = `${pad(day)}${pad(month)}`;
  row[10] = quoted(documentField(booking.documentNumber));
  row[13] = quoted(text);
  row[47] = quoted("Belegdatei");
  row[48] = quoted(documentPath);
  row[113] = "0";
  return row;
}

function headerRow(settings: DatevSettings, createdAt: string, year: number, month: number): string[] {
  const fiscalMonth = dateParts(settings.fiscalYearStart).month;
  const fiscalYear = month >= fiscalMonth ? year : year - 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();

  // Erzeugt am: YYYYMMDDHHMMSSFFF, aus dem Zeitpunkt des Laufs (UTC).
  const created = new Date(createdAt);
  const stamp =
    `${created.getUTCFullYear()}${pad(created.getUTCMonth() + 1)}${pad(created.getUTCDate())}` +
    `${pad(created.getUTCHours())}${pad(created.getUTCMinutes())}${pad(created.getUTCSeconds())}` +
    pad(created.getUTCMilliseconds(), 3);

  return [
    quoted("EXTF"), //            1 Kennzeichen: Export aus 3rd-Party-App
    String(HEADER_VERSION), //    2 Versionsnummer
    String(FORMAT_CATEGORY), //   3 Formatkategorie
    quoted(FORMAT_NAME), //       4 Formatname
    String(FORMAT_VERSION), //    5 Formatversion
    stamp, //                     6 Erzeugt am
    "", //                        7 Importiert
    quoted(""), //                8 Herkunft
    quoted(""), //                9 Exportiert von
    quoted(""), //               10 Importiert von
    String(settings.consultantNumber), // 11 Beraternummer
    String(settings.clientNumber), //     12 Mandantennummer
    `${fiscalYear}${pad(fiscalMonth)}01`, // 13 WJ-Beginn
    String(settings.glAccountLength), //  14 Sachkontenlaenge
    `${year}${pad(month)}01`, //         15 Datum von
    `${year}${pad(month)}${pad(lastDay)}`, // 16 Datum bis
    quoted(`Eingangsrechnungen ${pad(month)}/${year}`), // 17 Bezeichnung
    quoted(""), //               18 Diktatkuerzel
    "1", //                      19 Buchungstyp: Finanzbuchfuehrung
    "0", //                      20 Rechnungslegungszweck: unabhaengig
    "0", //                      21 Festschreibung: keine
    quoted("EUR"), //            22 WKZ
    "", //                       23 reserviert
    quoted(""), //               24 Derivatskennzeichen
    "", //                       25 reserviert
    "", //                       26 reserviert
    quoted(settings.chartOfAccounts === "SKR03" ? "03" : "04"), // 27 Sachkontenrahmen
    "", //                       28 ID der Branchenloesung
    "", //                       29 reserviert
    quoted(""), //               30 reserviert
    quoted(""), //               31 Anwendungsinformation
  ];
}

const line = (fields: readonly string[]) => `${fields.join(";")}\r\n`;

function render(input: WriterInput): { ok: true; files: PackageFile[] } | { ok: false; failures: Failure[] } {
  const failures: Failure[] = [];
  const byMonth = new Map<string, string[][]>();

  for (const booking of input.bookings) {
    const row = bookingRow(booking, input.settings, input.documentPaths.get(booking.documentId));
    if (!Array.isArray(row)) {
      if (!failures.some((f) => f.invoiceId === row.invoiceId && f.code === row.code)) failures.push(row);
      continue;
    }
    const month = booking.documentDate.slice(0, 7);
    byMonth.set(month, [...(byMonth.get(month) ?? []), row]);
  }
  if (failures.length > 0) return { ok: false, failures };

  const files: PackageFile[] = [];
  for (const month of [...byMonth.keys()].sort()) {
    const rows = byMonth.get(month) as string[][];
    if (rows.length > MAX_BOOKINGS_PER_FILE) {
      return { ok: false, failures: [{ invoiceId: "", code: "too_many_bookings" }] };
    }
    const { year, month: monthNumber } = dateParts(`${month}-01`);
    const content =
      line(headerRow(input.settings, input.createdAt, year, monthNumber)) +
      line(COLUMN_NAMES) +
      rows.map(line).join("");
    files.push({ path: `EXTF_Buchungsstapel_${month}.csv`, bytes: encode(content) });
  }
  return { ok: true, files };
}

export const EXTF_WRITER: BookingBatchWriter = {
  formatVersion: `EXTF ${HEADER_VERSION} / ${FORMAT_NAME} ${FORMAT_VERSION}`,
  importVerified: false,
  render,
  documentPath,
};

/**
 * Pfad der Belegdatei im Paket. Die Beleg-ID ist eine UUID aus der Datenbank
 * (`datev_document_id`); alles andere wird abgewiesen, damit kein Pfad aus
 * `Belege/` herausfuehren kann.
 */
function documentPath(documentId: string, extension: "xml" | "pdf"): string {
  if (!UUID.test(documentId)) throw new Error("Beleg-ID ist keine UUID");
  return `Belege/${documentId.toLowerCase()}.${extension}`;
}
