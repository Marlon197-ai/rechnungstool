import { oneLine, validEmail } from "@/lib/mail/template";

/**
 * Mail-Entwurf als `.eml` (RFC 5322 / MIME), Spec 24, guidelines 036 P. 2/6.
 *
 * Reine Funktion ohne Abhaengigkeit. Die Datei ist reines ASCII mit CRLF:
 * Betreff als RFC-2047-Encoded-Word, Dateiname nach RFC 2231, Text und
 * Anhang Base64 in 76er-Zeilen.
 *
 * Entwurfskennzeichen: `X-Unsent: 1` (Outlook), `X-Uniform-Type-Identifier`
 * (Apple Mail), dazu eine `Message-ID` — ohne sie oeffnete das neue Outlook
 * die Datei zeitweise nicht als Entwurf (Recherche 20.11.2026, Spec 24).
 *
 * Header-Sicherheit: Jeder Wert, der aus Nutzer- oder Belegdaten stammt, wird
 * vor dem Kodieren einzeilig gemacht; ein ungueltiger Empfaenger faellt weg.
 */

export type EmlInput = {
  to: string | null;
  subject: string;
  body: string;
  attachment: { filename: string; contentType: string; bytes: Uint8Array };
  /** Mit spitzen Klammern, z. B. `<uuid@erechnung.local>`. */
  messageId: string;
  date: Date;
  /** Von aussen, damit die Ausgabe in Tests stabil ist. */
  boundary: string;
};

const CRLF = "\r\n";
const MAX_WORD = 75;

function isAscii(value: string): boolean {
  return /^[\x20-\x7E]*$/.test(value);
}

/**
 * RFC 2047: Nicht-ASCII als `=?UTF-8?B?…?=`, mehrere Woerter, jedes hoechstens
 * 75 Zeichen. Getrennt wird nur an Zeichengrenzen — ein halbes UTF-8-Zeichen
 * in einem Wort waere fuer jedes Mailprogramm Muell.
 */
export function encodeHeaderWord(value: string): string {
  const clean = oneLine(value);
  if (isAscii(clean)) return clean;

  const prefix = "=?UTF-8?B?";
  const suffix = "?=";
  // Base64 von n Bytes braucht 4*ceil(n/3) Zeichen.
  const maxBytes = Math.floor((MAX_WORD - prefix.length - suffix.length) / 4) * 3;

  const words: string[] = [];
  let chunk = "";
  for (const char of clean) {
    if (Buffer.byteLength(chunk + char, "utf8") > maxBytes) {
      words.push(chunk);
      chunk = char;
    } else {
      chunk += char;
    }
  }
  if (chunk) words.push(chunk);

  return words
    .map((word) => `${prefix}${Buffer.from(word, "utf8").toString("base64")}${suffix}`)
    .join(`${CRLF} `);
}

/** RFC 5322-Datum in UTC, unabhaengig von der Zeitzone des Servers. */
function rfcDate(date: Date): string {
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${days[date.getUTCDay()]}, ${pad(date.getUTCDate())} ${months[date.getUTCMonth()]} ` +
    `${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:` +
    `${pad(date.getUTCSeconds())} +0000`
  );
}

function base64Lines(bytes: Uint8Array): string {
  const encoded = Buffer.from(bytes).toString("base64");
  return (encoded.match(/.{1,76}/g) ?? []).join(CRLF);
}

/** ASCII-Ersatzname: alles ausserhalb von druckbarem ASCII und Anfuehrungszeichen wird `_`. */
function asciiFilename(name: string): string {
  return name.replace(/[^\x20-\x7E]|["\\]/g, "_");
}

/** RFC 2231 `filename*=UTF-8''…`, in Fortsetzungszeilen, wo es lang wird. */
function rfc2231Filename(name: string): string {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `filename*=UTF-8''${encoded}`;
}

/** Header-Zeile auf hoechstens 78 Zeichen falten (an Leerzeichen). */
function fold(line: string): string {
  if (line.length <= 78) return line;
  const out: string[] = [];
  let current = "";
  for (const token of line.split(" ")) {
    const candidate = current === "" ? token : `${current} ${token}`;
    if (candidate.length > 78 && current !== "") {
      out.push(current);
      current = token;
    } else {
      current = candidate;
    }
  }
  if (current) out.push(current);
  return out.join(`${CRLF} `);
}

export function buildEml(input: EmlInput): string {
  const to = validEmail(input.to);
  const filename = oneLine(input.attachment.filename) || "beleg";
  const boundary = input.boundary;

  const headers = [
    "MIME-Version: 1.0",
    `Date: ${rfcDate(input.date)}`,
    `Message-ID: ${oneLine(input.messageId)}`,
    ...(to ? [`To: ${to}`] : []),
    `Subject: ${encodeHeaderWord(input.subject)}`,
    "X-Unsent: 1",
    "X-Uniform-Type-Identifier: com.apple.mail-draft",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];

  const text = input.body.replace(/\r?\n/g, CRLF);

  const parts = [
    [
      `--${boundary}`,
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      base64Lines(new TextEncoder().encode(text)),
    ].join(CRLF),
    [
      `--${boundary}`,
      fold(`Content-Type: ${oneLine(input.attachment.contentType)}; name="${asciiFilename(filename)}"`),
      "Content-Transfer-Encoding: base64",
      fold(`Content-Disposition: attachment; filename="${asciiFilename(filename)}"; ${rfc2231Filename(filename)}`),
      "",
      base64Lines(input.attachment.bytes),
    ].join(CRLF),
  ];

  return [headers.map(fold).join(CRLF), "", parts.join(CRLF), `--${boundary}--`, ""].join(CRLF);
}
