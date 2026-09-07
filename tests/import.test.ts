import { describe, expect, it } from "vitest";

import {
  detectFileType,
  isExpectedSourcePath,
  sanitizeFilename,
  sourcePath,
} from "@/lib/import/source";
import { parseMarkdownInvoice } from "@/lib/import/markdown/parse";
import {
  extractionSchema,
  fieldConfidenceSchema,
  MAX_CONFIDENCE_ENTRIES,
  MAX_EXTRACTION_LINES,
  MAX_FIELD_LENGTH,
  MAX_FIELD_PATH_LENGTH,
} from "@/lib/import/extraction";
import { ruleConfidence } from "@/lib/import/confidence";

/**
 * Die Grenzen der Import-Pipeline gegen fremde Eingabe (Review 29.08.2026).
 *
 * **Warum diese Datei existiert, obwohl `scripts/check-import.ts` dieselben
 * Module prueft.** Das Skript hat 145 Zusicherungen und ist gruen — aber es
 * laeuft nur, wenn jemand es von Hand aufruft. Die CI faehrt `npm test`, und
 * dort stand von Spec 10 bisher nichts. Genau dieser Befund ist in Spec 08
 * schon einmal teuer geworden (B6: drei Tage rot im Setup, ohne dass es
 * jemandem auffiel) und in Spec 09 fuer `parseInvoiceFilter` gezogen worden.
 *
 * Aufgenommen ist deshalb nicht alles, sondern das, was eine **Grenze** ist:
 * die Stellen, an denen fremde Eingabe zu einem Pfad, einer Datei oder einer
 * Datenstruktur wird.
 */

const ORG = "11111111-1111-1111-1111-111111111111";
const JOB = "22222222-2222-2222-2222-222222222222";

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("isExpectedSourcePath — Befund S1", () => {
  const job = {
    id: JOB,
    organization_id: ORG,
    file_type: "pdf" as const,
    source_path: sourcePath(ORG, JOB, "pdf"),
  };

  it("nimmt den Pfad an, der sich aus dem Job selbst ergibt", () => {
    expect(isExpectedSourcePath(job)).toBe(true);
  });

  it("weist den Pfad eines fremden Mandanten ab", () => {
    const foreign = "33333333-3333-3333-3333-333333333333";
    expect(
      isExpectedSourcePath({ ...job, source_path: `${foreign}/invoices/${JOB}/beleg.pdf` }),
    ).toBe(false);
  });

  it("weist den Pfad eines anderen Jobs im eigenen Mandanten ab", () => {
    const other = "44444444-4444-4444-4444-444444444444";
    expect(isExpectedSourcePath({ ...job, source_path: sourcePath(ORG, other, "pdf") })).toBe(
      false,
    );
  });

  it("weist ein eigenes Rechnungsartefakt ab — auch im richtigen Mandanten", () => {
    expect(
      isExpectedSourcePath({ ...job, source_path: `${ORG}/invoices/${JOB}/rechnung.pdf` }),
    ).toBe(false);
  });

  it("weist einen Pfad ab, der zum Dateityp nicht passt", () => {
    expect(isExpectedSourcePath({ ...job, source_path: sourcePath(ORG, JOB, "markdown") })).toBe(
      false,
    );
  });

  it("weist einen fehlenden Pfad und einen fehlenden Dateityp ab", () => {
    expect(isExpectedSourcePath({ ...job, source_path: null })).toBe(false);
    expect(isExpectedSourcePath({ ...job, file_type: null })).toBe(false);
  });

  it("laesst sich nicht mit einem vorangestellten Praefix taeuschen", () => {
    expect(
      isExpectedSourcePath({ ...job, source_path: `x/${sourcePath(ORG, JOB, "pdf")}` }),
    ).toBe(false);
  });
});

describe("Die Allowlist des Uploads", () => {
  it("erkennt ein PDF an der Signatur, nicht an der Endung", () => {
    expect(detectFileType(bytes("%PDF-1.7\nrest"))).toEqual({ ok: true, fileType: "pdf" });
  });

  it("nimmt Text als Markdown an", () => {
    expect(detectFileType(bytes("## Empfänger\n- Name: A"))).toEqual({
      ok: true,
      fileType: "markdown",
    });
  });

  it("weist eine leere Datei ab", () => {
    expect(detectFileType(new Uint8Array())).toMatchObject({ ok: false });
  });

  it("weist ein ZIP-basiertes Office-Dokument ab", () => {
    expect(detectFileType(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]))).toMatchObject({
      ok: false,
    });
  });

  it("weist eine Datei mit NUL-Byte ab", () => {
    expect(detectFileType(new Uint8Array([0x61, 0x00, 0x62]))).toMatchObject({ ok: false });
  });

  it("haelt den Dateinamen von Pfaden und Zeilenumbruechen frei", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("a\r\nContent-Disposition: x")).toBe("a--Content-Disposition--x");
    expect(sanitizeFilename("")).toBe("quelldatei");
    // Der fuehrende Punkt-Lauf wird als Ganzes durch ein `-` ersetzt; bleibt
    // davon nur das `-`, greift der Ersatzname.
    expect(sanitizeFilename("...")).toBe("quelldatei");
    expect(sanitizeFilename("..verstecktes.md")).toBe("-verstecktes.md");
  });

  it("setzt den Storage-Pfad aus Mandant und Job zusammen", () => {
    expect(sourcePath(ORG, JOB, "pdf")).toBe(`${ORG}/imports/${JOB}/quelle.pdf`);
    expect(sourcePath(ORG, JOB, "markdown")).toBe(`${ORG}/imports/${JOB}/quelle.md`);
  });
});

/** Ein gueltiges Dokument mit `count` Positionen. */
function document(count: number, cell = "a"): string {
  const head = [
    "## Empfänger",
    "- Name: Kunden AG",
    "- Adresse: Weg 1",
    "- Adresszusatz: ",
    "- PLZ: 10115",
    "- Ort: Berlin",
    "- Land: DE",
    "- USt-IdNr.: DE123456789",
    "- E-Mail: a@b.de",
    "## Rechnungsdaten",
    "- Rechnungsnummer: R-1",
    "- Rechnungsdatum: 30.07.2026",
    "- Leistungsdatum: ",
    "- Leitweg-ID: ",
    "- Hinweis: ",
    "## Positionen",
    "| Beschreibung | Menge | Einzelpreis | Steuersatz | Einheit |",
    "| --- | --- | --- | --- | --- |",
  ];

  const rows = Array.from({ length: count }, () => `| ${cell} | 1 | 10,00 | 19 | Stück |`);
  return [...head, ...rows].join("\n");
}

describe("Die Grenzen des Markdown-Parsers — Befund S2", () => {
  it("liest ein Dokument an der Obergrenze noch", () => {
    const outcome = parseMarkdownInvoice(document(MAX_EXTRACTION_LINES));
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.result.lines).toHaveLength(MAX_EXTRACTION_LINES);
  });

  it("scheitert eine Position darueber — mit Zeilennummer und Vorlage", () => {
    const outcome = parseMarkdownInvoice(document(MAX_EXTRACTION_LINES + 1));
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      // Kopf (18 Zeilen) + 400 gelesene Positionen -> die 401. steht in 419.
      expect(outcome.line).toBe(18 + MAX_EXTRACTION_LINES + 1);
      expect(outcome.message).toContain(String(MAX_EXTRACTION_LINES));
      expect(outcome.templatePath).toBeTruthy();
    }
  });

  it("scheitert an einer ueberlangen Zelle statt sie zu uebernehmen", () => {
    const outcome = parseMarkdownInvoice(document(1, "x".repeat(MAX_FIELD_LENGTH + 1)));
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.line).toBe(19);
      expect(outcome.message).toContain("Beschreibung");
    }
  });

  it("scheitert an einem ueberlangen Kopffeld", () => {
    const source = document(1).replace(
      "- Adresse: Weg 1",
      `- Adresse: ${"x".repeat(MAX_FIELD_LENGTH + 1)}`,
    );
    const outcome = parseMarkdownInvoice(source);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.message).toContain("Adresse");
  });

  it("die Fehlermeldung traegt die Fundstelle nur gekuerzt", () => {
    const outcome = parseMarkdownInvoice(`## ${"z".repeat(500)}`);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.message.length).toBeLessThan(200);
  });
});

describe("Die Grenzen des Schemas — Befund S2 im LLM-Pfad", () => {
  const base = {
    invoiceNumber: null,
    issueDate: null,
    serviceDate: null,
    buyerReference: null,
    notes: null,
    buyer: {
      name: null,
      addressLine1: null,
      addressLine2: null,
      postalCode: null,
      city: null,
      countryCode: null,
      vatId: null,
      email: null,
    },
    documentTotals: null,
  };

  const line = {
    description: "a",
    quantity: null,
    unitPrice: null,
    taxRate: null,
    unitCode: null,
  };

  it("nimmt genau so viele Positionen an wie der Parser", () => {
    const lines = Array.from({ length: MAX_EXTRACTION_LINES }, () => line);
    expect(extractionSchema.safeParse({ ...base, lines }).success).toBe(true);
  });

  it("lehnt eine Position mehr ab", () => {
    const lines = Array.from({ length: MAX_EXTRACTION_LINES + 1 }, () => line);
    expect(extractionSchema.safeParse({ ...base, lines }).success).toBe(false);
  });

  it("lehnt ein ueberlanges Feld ab", () => {
    const long = { ...base, notes: "x".repeat(MAX_FIELD_LENGTH + 1), lines: [line] };
    expect(extractionSchema.safeParse(long).success).toBe(false);
  });

  it("lehnt eine ueberlange Positionsbeschreibung ab", () => {
    const long = {
      ...base,
      lines: [{ ...line, description: "x".repeat(MAX_FIELD_LENGTH + 1) }],
    };
    expect(extractionSchema.safeParse(long).success).toBe(false);
  });
});


/**
 * Befund S6 aus dem Spec-11-Review: `extraction_result` war begrenzt, die
 * Bewertung daneben nicht — dabei steht sie in derselben Zeile derselben
 * Tabelle und stammt mittelbar aus derselben hochgeladenen Datei.
 *
 * Die erste Zusicherung ist die wichtigste: Die Grenzen duerfen das, was
 * `ruleConfidence` tatsaechlich erzeugt, nicht abschneiden. Eine Grenze, die
 * den Normalfall trifft, ist keine Haertung, sondern ein Ausfall.
 */
describe("Die Grenzen der Bewertung — Befund S6", () => {
  const entry = { level: "unsure" as const, reasons: ["missing" as const] };

  it("laesst eine echte Bewertung ueber ein volles Dokument durch", () => {
    const lines = Array.from({ length: MAX_EXTRACTION_LINES }, () => ({
      description: "Leistung",
      quantity: null,
      unitPrice: null,
      taxRate: null,
      unitCode: null,
    }));

    const map = ruleConfidence({
      invoiceNumber: null,
      issueDate: null,
      serviceDate: null,
      buyerReference: null,
      notes: null,
      buyer: {
        name: null,
        addressLine1: null,
        addressLine2: null,
        postalCode: null,
        city: null,
        countryCode: null,
        vatId: null,
        email: null,
      },
      lines,
      documentTotals: null,
    });

    expect(Object.keys(map).length).toBeGreaterThan(0);
    expect(fieldConfidenceSchema.safeParse(map).success).toBe(true);
  });

  it("lehnt einen ueberlangen Feldpfad ab", () => {
    const map = { ["x".repeat(MAX_FIELD_PATH_LENGTH + 1)]: entry };
    expect(fieldConfidenceSchema.safeParse(map).success).toBe(false);
  });

  it("lehnt zu viele bewertete Felder ab", () => {
    const map: Record<string, typeof entry> = {};
    for (let i = 0; i <= MAX_CONFIDENCE_ENTRIES; i += 1) map[`f${i}`] = entry;
    expect(fieldConfidenceSchema.safeParse(map).success).toBe(false);
  });

  it("lehnt ein ueberlanges `alternative` ab", () => {
    const map = {
      "buyer.name": { ...entry, alternative: "x".repeat(MAX_FIELD_LENGTH + 1) },
    };
    expect(fieldConfidenceSchema.safeParse(map).success).toBe(false);
  });

  it("lehnt einen unbekannten Grund ab", () => {
    const map = { "buyer.name": { level: "unsure", reasons: ["sieht_komisch_aus"] } };
    expect(fieldConfidenceSchema.safeParse(map).success).toBe(false);
  });
});
