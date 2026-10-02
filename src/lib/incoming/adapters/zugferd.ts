import { inflateSync } from "node:zlib";

import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
} from "@cantoo/pdf-lib";

/**
 * Das eingebettete XML einer ZUGFeRD-/Factur-X-PDF (Spec 18).
 *
 * **Anhangsnamen.** Factur-X und ZUGFeRD ab 2.1 verwenden `factur-x.xml`
 * (so schreibt es auch der eigene Generator, `ZUGFERD_ATTACHMENT_NAME`);
 * ZUGFeRD 2.0 verwendete `zugferd-invoice.xml`, das XRechnung-Profil von
 * ZUGFeRD `xrechnung.xml`. Der Name ist hier nur der **Finder**, nicht die
 * Pruefung: Was gefunden wird, muss anschliessend als CII erkannt werden
 * (`detectXmlSyntax`), sonst ist es kein Beleg. Deshalb ist der Vergleich auch
 * unabhaengig von Gross/Klein — ein falsch geschriebener Name macht ein
 * gueltiges CII nicht ungueltig, und ein richtig geschriebener macht beliebiges
 * XML nicht zur Rechnung.
 *
 * **Entpacken mit Obergrenze.** Ein Anhang ist ein komprimierter Stream, den der
 * Absender kontrolliert. `decodePDFRawStream` aus pdf-lib entpackt ohne Grenze —
 * eine Zip-Bombe von wenigen Kilobyte waeren dann Gigabytes im Speicher des
 * App-Servers. Hier wird nur `FlateDecode` (oder unkomprimiert) akzeptiert und
 * mit `maxOutputLength` entpackt: Was groesser waere, bricht ab.
 */

export const EMBEDDED_XML_NAMES = ["factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml"] as const;

/** Mehr hat kein Beleg mit 400 Positionen. */
export const MAX_EMBEDDED_XML_BYTES = 5 * 1024 * 1024;

export type EmbeddedXmlFailureCode =
  | "pdf_unreadable"
  | "no_embedded_xml"
  | "embedded_xml_too_large"
  | "embedded_xml_unsupported_encoding";

export type EmbeddedXmlResult =
  | { ok: true; bytes: Uint8Array; name: string }
  | { ok: false; code: EmbeddedXmlFailureCode; reason: string };

export async function extractIncomingXml(pdfBytes: Uint8Array): Promise<EmbeddedXmlResult> {
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  } catch {
    return {
      ok: false,
      code: "pdf_unreadable",
      reason: "Das PDF ließ sich nicht öffnen. Ist es verschlüsselt oder beschädigt?",
    };
  }

  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    if (object.get(PDFName.of("Type")) !== PDFName.of("Filespec")) continue;

    const name = fileNameOf(object);
    if (!name || !EMBEDDED_XML_NAMES.some((candidate) => candidate === name.toLowerCase())) {
      continue;
    }

    const ef = object.lookupMaybe(PDFName.of("EF"), PDFDict);
    const stream = ef?.lookup(PDFName.of("F"));
    if (!(stream instanceof PDFRawStream)) continue;

    return decodeStream(stream, name);
  }

  return {
    ok: false,
    code: "no_embedded_xml",
    reason:
      "Das PDF enthält keine eingebettete E-Rechnung (ZUGFeRD/Factur-X). PDFs ohne XML werden in einem späteren Schritt über die Texterkennung gelesen.",
  };
}

/** `/UF` (Unicode) vor `/F` — beide sind laut PDF-Spezifikation zulaessig. */
function fileNameOf(filespec: PDFDict): string | null {
  for (const key of ["UF", "F"]) {
    const value = filespec.get(PDFName.of(key));
    if (value instanceof PDFString || value instanceof PDFHexString) {
      return value.decodeText().split(/[/\\]/).pop() ?? null;
    }
  }
  return null;
}

function decodeStream(stream: PDFRawStream, name: string): EmbeddedXmlResult {
  const filters = filterNames(stream.dict.get(PDFName.of("Filter")));

  if (filters === null || filters.length > 1 || (filters.length === 1 && filters[0] !== "FlateDecode")) {
    return {
      ok: false,
      code: "embedded_xml_unsupported_encoding",
      reason: "Die eingebettete E-Rechnung ist in einer nicht unterstützten Form komprimiert.",
    };
  }

  if (filters.length === 0) {
    return stream.contents.byteLength > MAX_EMBEDDED_XML_BYTES
      ? tooLarge()
      : { ok: true, bytes: stream.contents, name };
  }

  try {
    const bytes = inflateSync(stream.contents, { maxOutputLength: MAX_EMBEDDED_XML_BYTES });
    return { ok: true, bytes: new Uint8Array(bytes), name };
  } catch (error: unknown) {
    if (error instanceof RangeError || (error as NodeJS.ErrnoException)?.code === "ERR_BUFFER_TOO_LARGE") {
      return tooLarge();
    }
    return {
      ok: false,
      code: "pdf_unreadable",
      reason: "Die eingebettete E-Rechnung ließ sich nicht entpacken.",
    };
  }
}

/** `/Filter` ist ein Name oder ein Array von Namen; alles andere ist unbekannt (`null`). */
function filterNames(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (value instanceof PDFName) return [value.decodeText()];
  if (value instanceof PDFArray) {
    const names: string[] = [];
    for (let index = 0; index < value.size(); index += 1) {
      const entry = value.get(index);
      if (!(entry instanceof PDFName)) return null;
      names.push(entry.decodeText());
    }
    return names;
  }
  return null;
}

function tooLarge(): EmbeddedXmlResult {
  return {
    ok: false,
    code: "embedded_xml_too_large",
    reason: `Die eingebettete E-Rechnung ist größer als ${MAX_EMBEDDED_XML_BYTES / (1024 * 1024)} MB.`,
  };
}
