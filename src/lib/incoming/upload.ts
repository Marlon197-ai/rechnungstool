import { createHash } from "node:crypto";

import { decodeXml, detectXmlSyntax, type XmlRejectionCode } from "@/lib/incoming/xml/detect";
import { MAX_UPLOAD_BYTES } from "@/lib/import/source";

/**
 * Upload-Allowlist der Eingangsseite (Spec 18), entschieden **am Inhalt**.
 *
 * Erlaubt sind genau zwei Dinge: ein PDF (Magic Bytes `%PDF-`) und ein XML,
 * dessen Wurzel eine XRechnung ist — `rsm:CrossIndustryInvoice` (CII) oder
 * UBL `Invoice`/`CreditNote` im jeweiligen OASIS-Namensraum. Alles andere —
 * `.docx`, Programme, Markdown, beliebiges XML — wird mit einem Code
 * abgewiesen, bevor ein Job oder eine Storage-Datei entsteht.
 *
 * Ob ein PDF eine E-Rechnung **enthaelt**, entscheidet erst die Stufe: Das
 * Aufmachen eines PDF ist Arbeit, die nicht in den Upload-Request gehoert.
 */

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];

export type IncomingUploadCode =
  | "file_empty"
  | "file_too_large"
  | "unsupported_file_type"
  | XmlRejectionCode;

export type IncomingUploadDetection =
  | { ok: true; fileType: "pdf" | "xml" }
  | { ok: false; code: IncomingUploadCode; reason: string };

export function detectIncomingUpload(bytes: Uint8Array): IncomingUploadDetection {
  if (bytes.byteLength === 0) {
    return { ok: false, code: "file_empty", reason: "Die Datei ist leer." };
  }

  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      code: "file_too_large",
      reason: `Die Datei ist größer als ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
    };
  }

  if (PDF_MAGIC.every((byte, index) => bytes[index] === byte)) {
    return { ok: true, fileType: "pdf" };
  }

  const decoded = decodeXml(bytes);
  if (!decoded.ok || !decoded.text.trimStart().startsWith("<")) {
    return {
      ok: false,
      code: "unsupported_file_type",
      reason: "Erlaubt sind nur XRechnung (XML) und ZUGFeRD/Factur-X (PDF).",
    };
  }

  const detection = detectXmlSyntax(decoded.text);
  if (!detection.ok) return detection;

  return { ok: true, fileType: "xml" };
}

/** Fingerabdruck der Datei — Grundlage der Duplikat-Ebene 1 (exakt gleiche Datei). */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
