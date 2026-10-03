import { adaptCii } from "@/lib/incoming/adapters/cii";
import type { AdapterFailureCode, AdapterNotice } from "@/lib/incoming/adapters/common";
import { adaptUbl } from "@/lib/incoming/adapters/ubl";
import { extractIncomingXml, type EmbeddedXmlFailureCode } from "@/lib/incoming/adapters/zugferd";
import type { IncomingInvoice } from "@/lib/incoming/schema";
import { decodeXml, detectXmlSyntax, type XmlRejectionCode, type XmlSyntax } from "@/lib/incoming/xml/detect";
import { parseInvoiceXml } from "@/lib/incoming/xml/parse";

/**
 * Eine Eingangsdatei lesen — vom Byte bis zum `IncomingInvoice` (Spec 18).
 *
 * Eine Kette ohne LLM: (PDF → eingebettetes XML) → Kodierung → DOCTYPE-Sperre
 * und Wurzelerkennung → Parser → Adapter → zod. Jeder Schritt kann mit einem
 * Code abbrechen; keiner raet.
 *
 * Das XML geht mit zurueck, weil es danach unveraendert an den KoSIT-Validator
 * geht — auch bei einer PDF ist das eingebettete XML der normative Beleg.
 */

export type IncomingFileType = "pdf" | "xml";

export type ReadFailureCode =
  | AdapterFailureCode
  | EmbeddedXmlFailureCode
  | XmlRejectionCode
  | "xml_malformed"
  | "xml_too_deep"
  | "read_failed"
  | "embedded_xml_not_cii";

export type ReadResult =
  | {
      ok: true;
      invoice: IncomingInvoice;
      profileId: string | null;
      notices: AdapterNotice[];
      xml: string;
      syntax: XmlSyntax;
    }
  | { ok: false; code: ReadFailureCode; reason: string };

/** Nur das XML — fuer die erneute Validierung ohne neues Parsen (Spec 18, KoSIT). */
export async function incomingXmlOf(
  bytes: Uint8Array,
  fileType: IncomingFileType,
): Promise<{ ok: true; xml: string; syntax: XmlSyntax } | { ok: false; code: ReadFailureCode; reason: string }> {
  let xmlBytes = bytes;

  if (fileType === "pdf") {
    const embedded = await extractIncomingXml(bytes);
    if (!embedded.ok) return embedded;
    xmlBytes = embedded.bytes;
  }

  const decoded = decodeXml(xmlBytes);
  if (!decoded.ok) return decoded;

  const detection = detectXmlSyntax(decoded.text);
  if (!detection.ok) return { ok: false, code: detection.code, reason: detection.reason };

  // In einer PDF steckt nach ZUGFeRD/Factur-X immer CII — ein UBL-Anhang ist
  // kein ZUGFeRD-Beleg, auch wenn er fuer sich gueltig waere.
  if (fileType === "pdf" && detection.syntax !== "cii") {
    return {
      ok: false,
      code: "embedded_xml_not_cii",
      reason: "Die eingebettete Datei ist keine ZUGFeRD-Rechnung (CII).",
    };
  }

  return { ok: true, xml: decoded.text, syntax: detection.syntax };
}

export async function readIncomingFile(
  bytes: Uint8Array,
  fileType: IncomingFileType,
): Promise<ReadResult> {
  // Vertrag: Lesen wirft nie (Spec 18). Jede unerwartete Ausnahme einer
  // Bibliothek (PDF, XML) wird ein Code — sonst haengt der Job in `parsing`
  // und die Route antwortet 500 (Review Spec 18, D3). Die Meldung der
  // Ausnahme wird nicht weitergereicht; sie kann Dokumentinhalt tragen.
  try {
    return await readUnchecked(bytes, fileType);
  } catch {
    return { ok: false, code: "read_failed", reason: "Die Datei ließ sich nicht auswerten." };
  }
}

async function readUnchecked(
  bytes: Uint8Array,
  fileType: IncomingFileType,
): Promise<ReadResult> {
  const source = await incomingXmlOf(bytes, fileType);
  if (!source.ok) return source;

  const parsed = parseInvoiceXml(source.xml);
  if (!parsed.ok) return parsed;

  const adapted =
    source.syntax === "cii"
      ? adaptCii(parsed.root, fileType === "pdf" ? "zugferd" : "xrechnung_cii")
      : adaptUbl(parsed.root, source.syntax);

  if (!adapted.ok) return adapted;

  return {
    ok: true,
    invoice: adapted.invoice,
    profileId: adapted.profileId,
    notices: adapted.notices,
    xml: source.xml,
    syntax: source.syntax,
  };
}
