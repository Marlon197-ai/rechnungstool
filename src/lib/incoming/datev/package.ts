import { createHash } from "node:crypto";

import JSZip from "jszip";

import type { Booking, BookingBatchWriter, DatevSettings, PackageFile } from "@/lib/incoming/datev/types";

/**
 * Das DATEV-Paket als ZIP (Spec 22): die Dateien des Schreibers (Buchungsstapel,
 * ggf. Belegverzeichnis) plus jede Belegdatei **unveraendert** aus dem Storage.
 *
 * Rein bis auf das Packen: Die Bytes der Belege bringt der Aufrufer mit.
 * Dieselbe Eingabe ergibt dasselbe Archiv — alle Eintraege tragen das Datum
 * des Laufs, nicht die Uhrzeit des Packens. Der SHA-256 des Archivs steht im
 * Lauf (`datev_exports.zip_sha256`).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PackageDocument = {
  invoiceId: string;
  documentId: string;
  extension: "xml" | "pdf";
  bytes: Uint8Array;
};

export type PackageResult =
  | { ok: true; bytes: Uint8Array; sha256: string; fileCount: number }
  | { ok: false; failures: Array<{ invoiceId: string; code: string }> };

export async function buildDatevPackage(
  writer: BookingBatchWriter,
  input: {
    settings: DatevSettings;
    bookings: readonly Booking[];
    documents: readonly PackageDocument[];
    createdAt: string;
  },
): Promise<PackageResult> {
  // Jede Buchung braucht ihren Beleg im Paket — sonst zeigt die Verknuepfung
  // ins Leere.
  const documentIds = new Set(input.documents.map((d) => d.documentId));
  const orphan = input.bookings.find((b) => !documentIds.has(b.documentId));
  if (orphan) return { ok: false, failures: [{ invoiceId: orphan.invoiceId, code: "document_missing" }] };

  // Die Beleg-ID wird Teil eines Pfads im Archiv — nur UUIDs, nie `../`.
  const badId = input.documents.find((d) => !UUID.test(d.documentId));
  if (badId) return { ok: false, failures: [{ invoiceId: badId.invoiceId, code: "document_id_invalid" }] };

  const documentPaths = new Map(
    input.documents.map((doc) => [doc.documentId, writer.documentPath(doc.documentId, doc.extension)]),
  );

  const rendered = writer.render({
    settings: input.settings,
    bookings: input.bookings,
    createdAt: input.createdAt,
    documentPaths,
  });
  if (!rendered.ok) return { ok: false, failures: rendered.failures };

  const files: PackageFile[] = [
    ...rendered.files,
    ...input.documents.map((doc) => ({
      path: documentPaths.get(doc.documentId) as string,
      bytes: doc.bytes,
    })),
  ];

  // Ein doppelter Pfad wuerde im ZIP einen Eintrag ueberschreiben — bei
  // Belegen genau der Fehler, der nicht passieren darf.
  const paths = new Set<string>();
  for (const file of files) {
    if (paths.has(file.path)) {
      return { ok: false, failures: [{ invoiceId: "", code: "duplicate_path" }] };
    }
    paths.add(file.path);
  }

  const zip = new JSZip();
  const date = new Date(input.createdAt);
  for (const file of files) zip.file(file.path, file.bytes, { date, binary: true, createFolders: false });

  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  return { ok: true, bytes, sha256, fileCount: files.length };
}
