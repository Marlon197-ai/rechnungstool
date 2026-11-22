import { createHash } from "node:crypto";

import { describe, expect, test } from "vitest";

import { buildEml, encodeHeaderWord } from "@/lib/mail/eml";
import { attachmentMatches, isForeignOrigin } from "@/lib/mail/guards";
import { OUTGOING_PROFILE } from "@/lib/llm/extract";
import { MAILTO_MAX_LENGTH, buildMailto } from "@/lib/mail/mailto";
import {
  DEFAULT_TEMPLATES,
  fillTemplate,
  oneLine,
  resolveTemplate,
  unknownPlaceholders,
} from "@/lib/mail/template";

/**
 * Spec 24 — Mail-Bausteine (guidelines 036). Reine Funktionen, keine
 * Abhaengigkeit: `.eml`, Vorlagen, `mailto`.
 */

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Minimaler MIME-Leser fuer die Tests: Header, Teile, Base64-Inhalte. */
function parse(eml: string) {
  const [head, ...rest] = eml.split("\r\n\r\n");
  const body = rest.join("\r\n\r\n");
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const index = line.indexOf(":");
    headers.set(line.slice(0, index).toLowerCase(), line.slice(index + 1).trim());
  }
  const boundary = /boundary="([^"]+)"/.exec(headers.get("content-type") ?? "")?.[1] ?? "";
  const parts = body
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((part) => {
      const [partHead, ...partBody] = part.replace(/^\r\n/, "").split("\r\n\r\n");
      return { head: partHead, content: Buffer.from(partBody.join("").replace(/\r\n/g, ""), "base64") };
    });
  return { headers, parts, head };
}

function decodeWords(value: string): string {
  return value.replace(/=\?UTF-8\?B\?([^?]+)\?=\s*/g, (_, b64: string) =>
    Buffer.from(b64, "base64").toString("utf8"),
  );
}

const attachment = {
  filename: "Rechnung RE-2026-0001 Müller.pdf",
  contentType: "application/pdf",
  bytes: new Uint8Array(Array.from({ length: 5000 }, (_, i) => (i * 37) % 256)),
};

const base = {
  to: "einkauf@kunde.example",
  subject: "Rechnung RE-2026-0001 – Größenänderung",
  body: "Guten Tag,\nanbei die Rechnung.\n\nGrüße\nMüller GmbH",
  attachment,
  messageId: "<0a1b2c3d@erechnung.local>",
  date: new Date(Date.UTC(2026, 10, 20, 18, 5, 9)),
  boundary: "=_grenze_0123456789",
};

describe("buildEml", () => {
  test("Entwurfskennzeichen fuer Outlook und Apple Mail", () => {
    const { headers } = parse(buildEml(base));
    expect(headers.get("x-unsent")).toBe("1");
    expect(headers.get("x-uniform-type-identifier")).toBe("com.apple.mail-draft");
    expect(headers.get("message-id")).toBe("<0a1b2c3d@erechnung.local>");
    expect(headers.get("mime-version")).toBe("1.0");
    expect(headers.get("date")).toBe("Fri, 20 Nov 2026 18:05:09 +0000");
    expect(headers.get("to")).toBe("einkauf@kunde.example");
  });

  test("Umlaute im Betreff als Encoded-Word, Zeilen hoechstens 78 Zeichen", () => {
    const eml = buildEml(base);
    const { headers, head } = parse(eml);
    expect(decodeWords(headers.get("subject") ?? "")).toBe(base.subject);
    for (const line of head.split("\r\n")) expect(line.length).toBeLessThanOrEqual(78);
    // Nur ASCII in der Datei — alles andere steckt kodiert darin.
    expect(/^[\x00-\x7F]*$/.test(eml)).toBe(true);
  });

  test("Text als UTF-8, Anhang byte-identisch", () => {
    const { parts } = parse(buildEml(base));
    expect(parts).toHaveLength(2);
    expect(parts[0].head).toContain("text/plain; charset=utf-8");
    expect(parts[0].content.toString("utf8")).toBe(base.body.replace(/\n/g, "\r\n"));
    expect(sha(new Uint8Array(parts[1].content))).toBe(sha(attachment.bytes));
  });

  test("Dateiname mit Umlaut nach RFC 2231, ASCII-Ersatz daneben", () => {
    const { parts } = parse(buildEml(base));
    const head = parts[1].head.replace(/\r\n[ \t]+/g, " ");
    expect(head).toContain(`filename*=UTF-8''Rechnung%20RE-2026-0001%20M%C3%BCller.pdf`);
    expect(head).toMatch(/filename="Rechnung RE-2026-0001 M_ller\.pdf"/);
  });

  test("keine Header-Injection ueber Betreff, Empfaenger oder Dateiname", () => {
    const eml = buildEml({
      ...base,
      subject: "Rechnung\r\nBcc: angreifer@example.test",
      to: "kunde@example.test\r\nBcc: angreifer@example.test",
      attachment: { ...attachment, filename: "a\r\nX-Evil: 1.pdf" },
    });
    const { headers, head } = parse(eml);
    expect(headers.has("bcc")).toBe(false);
    expect(headers.has("x-evil")).toBe(false);
    expect(head).not.toMatch(/\r\nBcc:/i);
    // Ungueltiger Empfaenger faellt weg, statt halb uebernommen zu werden.
    expect(headers.has("to")).toBe(false);
  });

  test("ohne Empfaenger kein To-Header, Entwurf entsteht trotzdem", () => {
    const { headers } = parse(buildEml({ ...base, to: null }));
    expect(headers.has("to")).toBe(false);
    expect(headers.get("x-unsent")).toBe("1");
  });
});

describe("encodeHeaderWord", () => {
  test("ASCII bleibt lesbar, Nicht-ASCII wird kodiert", () => {
    expect(encodeHeaderWord("Rechnung 1")).toBe("Rechnung 1");
    expect(encodeHeaderWord("Grüße")).toMatch(/^=\?UTF-8\?B\?/);
  });

  test("lange Werte in mehrere Woerter, kein Zeichen zerschnitten", () => {
    const value = "Ü".repeat(80);
    const encoded = encodeHeaderWord(value);
    expect(decodeWords(encoded)).toBe(value);
    for (const word of encoded.split(/\s+/)) expect(word.length).toBeLessThanOrEqual(75);
  });
});

describe("Vorlagen", () => {
  test("bekannte Platzhalter werden ersetzt, Werte einzeilig im Betreff", () => {
    const filled = fillTemplate("Rechnung {nummer} an {empfaenger}", {
      nummer: "RE-1",
      empfaenger: "Kunde\r\nGmbH",
    });
    expect(oneLine(filled)).toBe("Rechnung RE-1 an Kunde GmbH");
  });

  test("unbekannte Platzhalter werden gemeldet, je Belegart", () => {
    expect(unknownPlaceholders("{nummer} {faellig} {gueltig_bis}", "invoice")).toEqual([
      "faellig",
      "gueltig_bis",
    ]);
    expect(unknownPlaceholders("{nummer} {gueltig_bis}", "quote")).toEqual([]);
    expect(unknownPlaceholders("Preis in {EUR}? nein: { nummer }", "invoice")).toEqual(["EUR"]);
  });

  test("leere Vorlage faellt auf den Standardtext", () => {
    expect(resolveTemplate(null, "invoice", "subject")).toBe(DEFAULT_TEMPLATES.invoice.subject);
    expect(resolveTemplate("  ", "quote", "body")).toBe(DEFAULT_TEMPLATES.quote.body);
    expect(resolveTemplate("Eigen {nummer}", "quote", "subject")).toBe("Eigen {nummer}");
  });

  test("Standardtexte nutzen nur erlaubte Platzhalter", () => {
    for (const kind of ["invoice", "quote"] as const) {
      expect(unknownPlaceholders(DEFAULT_TEMPLATES[kind].subject, kind)).toEqual([]);
      expect(unknownPlaceholders(DEFAULT_TEMPLATES[kind].body, kind)).toEqual([]);
    }
  });
});

describe("buildMailto", () => {
  test("Empfaenger, Betreff und Text prozentkodiert, Zeilenumbruch als CRLF", () => {
    const { href, truncated } = buildMailto({
      to: "einkauf@kunde.example",
      subject: "Rechnung RE-1 & Co",
      body: "Zeile 1\nZeile 2",
    });
    expect(truncated).toBe(false);
    expect(href).toBe(
      "mailto:einkauf%40kunde.example?subject=Rechnung%20RE-1%20%26%20Co&body=Zeile%201%0D%0AZeile%202",
    );
  });

  test("ohne gueltigen Empfaenger leerer Empfaenger", () => {
    expect(buildMailto({ to: "x\r\nBcc: y@z", subject: "s", body: "b" }).href.startsWith("mailto:?")).toBe(true);
  });

  test("zu langer Text wird gekuerzt und gemeldet", () => {
    const { href, truncated } = buildMailto({ to: null, subject: "s", body: "ä".repeat(3000) });
    expect(truncated).toBe(true);
    expect(href.length).toBeLessThanOrEqual(MAILTO_MAX_LENGTH);
  });
});

// ---------------------------------------------------------------------------
// Security-Review Spec 24 (22.11.2026): N1, N2, I1
// ---------------------------------------------------------------------------
describe("Review Spec 24", () => {
  test("N2: Mail-Entwurf nur auf Anfragen aus der eigenen Seite", () => {
    const req = (site?: string) =>
      new Request("http://localhost/api/x", site ? { headers: { "sec-fetch-site": site } } : undefined);
    expect(isForeignOrigin(req("cross-site"))).toBe(true);
    expect(isForeignOrigin(req("same-site"))).toBe(true);
    expect(isForeignOrigin(req("same-origin"))).toBe(false);
    expect(isForeignOrigin(req("none"))).toBe(false);
    // Ohne Header (kein Browser) gibt es auch keine mitgeschickte Sitzung durch eine fremde Seite.
    expect(isForeignOrigin(req())).toBe(false);
  });

  test("I1: Anhang nur, wenn er zur gespeicherten Pruefsumme passt", () => {
    const bytes = new TextEncoder().encode("%PDF-echt");
    const sha = createHash("sha256").update(bytes).digest("hex");
    expect(attachmentMatches(bytes, sha)).toBe(true);
    expect(attachmentMatches(bytes, "0".repeat(64))).toBe(false);
    // Rechnungen haben (noch) keine gespeicherte Pruefsumme: kein Vergleich moeglich.
    expect(attachmentMatches(bytes, null)).toBe(true);
  });

  test("N1: entfernte Anweisungszeilen markieren auch die Empfaenger-Adresse", () => {
    expect(OUTGOING_PROFILE.injectionTargets).toContain("buyer.email");
  });
});
