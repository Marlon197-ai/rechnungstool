import { createHash, randomUUID } from "node:crypto";

import { createClient } from "@/lib/supabase/server";
import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { GateSecretMissingError, incomingChecksGateToken } from "@/lib/invoice/gate";
import { numeric } from "@/lib/supabase/numeric";
import { EXTF_WRITER } from "@/lib/incoming/datev/extf";
import { logDatevEvent } from "@/lib/incoming/datev/log";
import { buildDatevPackage, type PackageDocument } from "@/lib/incoming/datev/package";
import { previewExport } from "@/lib/incoming/datev/preview";
import { getDatevSettings, loadExportCandidates } from "@/lib/incoming/datev/queries";
import { TAX_KEY_TABLE } from "@/lib/incoming/datev/tax-keys";
import type { BookingBatchWriter, DatevSettings, ExclusionCode, TaxKeyTable } from "@/lib/incoming/datev/types";

/**
 * Ein DATEV-Exportlauf (Spec 22).
 *
 * ## Reihenfolge — so, dass ein Fehler nichts festschreibt
 *
 *   1. Einstellungen, Schreiber, Steuerschluessel-Tabelle vorhanden?
 *   2. Vorschau ueber genau die Auswahl: Jeder gewaehlte Beleg muss
 *      exportierbar sein, sonst bricht der Lauf ab (kein stilles Weglassen).
 *   3. Belegdateien laden, Paket bauen (Schreiber + Originale).
 *   4. Paket im Storage ablegen ({org}/datev-exports/{lauf}.zip).
 *   5. `export_incoming_invoices`: prueft alles noch einmal in **einer**
 *      Transaktion, legt den Lauf an und setzt die Belege auf `exported`.
 *
 * Scheitert 1–4, ist in der Datenbank nichts passiert. Scheitert 5, ist es
 * kein Export, die Belege bleiben `approved`.
 *
 * ## Das Paket im Storage (Review Spec 22, K3)
 *
 * Ablegen darf die Nutzersession nur mit einer Reservierung, die allein dieser
 * Serverpfad setzt (`reserve_datev_export_upload`, Gate). Scheitert die Ablage
 * oder Schritt 5, gibt er die Reservierung auf und loescht das Paket. Ein
 * festgeschriebener Lauf laesst sich nicht aufgeben, sein Paket nie loeschen.
 * Was trotzdem liegen bleibt (Absturz zwischen Ablage und Schritt 5), raeumt
 * der naechste Lauf weg: aufgegeben oder aelter als eine Stunde, ohne Lauf.
 */

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type DatevExportOutcome =
  | { ok: true; exportId: string; itemCount: number }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      /** Ausschlussgrund (`ExclusionCode`), `not_found` oder ein Code des Schreibers. */
      excluded?: Array<{ invoiceId: string; reason: ExclusionCode | string }>;
    };

export type RunDependencies = {
  writer: BookingBatchWriter | null;
  taxKeys: TaxKeyTable;
  now: () => Date;
  newId: () => string;
};

const DEFAULTS: RunDependencies = {
  writer: EXTF_WRITER,
  taxKeys: TAX_KEY_TABLE,
  now: () => new Date(),
  newId: randomUUID,
};

/**
 * Obergrenze der Belegdateien je Lauf (Review Spec 22, K1). Das Paket wird im
 * Prozess gebaut und als **eine** Datei abgelegt; der Bucket nimmt hoechstens
 * 25 MiB je Datei (Spec 07). 20 MiB Rohdaten lassen Luft fuer Stapel und
 * ZIP-Verwaltung und begrenzen den Speicher je Lauf — bisher bis zu 200 × 10 MiB.
 */
export const MAX_EXPORT_BYTES = 20 * 1024 * 1024;

/** Bucket-Grenze aus Spec 07 — das fertige Paket muss darunter bleiben. */
const BUCKET_FILE_LIMIT = 25 * 1024 * 1024;

const TOO_LARGE_MESSAGE =
  "Das DATEV-Paket wäre zu groß (höchstens 20 MB Belegdateien je Lauf). Bitte weniger Belege auswählen; der Rest folgt im nächsten Lauf. Es wurde nichts exportiert.";

export const FORMAT_UNAVAILABLE_MESSAGE =
  "Der DATEV-Export ist noch gesperrt: Das Dateiformat ist nach der offiziellen DATEV-Formatbeschreibung gebaut, aber noch nicht freigegeben. Erst müssen die Steuerschlüssel mit dem Steuerberater abgestimmt sein und eine Import-Probe in DATEV ohne Nacharbeit durchlaufen.";

/**
 * Darf exportiert werden? Erst wenn ein Schreiber da ist, seine Import-Probe
 * bestanden hat und die Steuerschluessel-Tabelle mit dem Steuerberater
 * abgestimmt ist (guidelines 030). Die Vorschau rechnet unabhaengig davon.
 */
export function exportReleased(writer: BookingBatchWriter | null, taxKeys: TaxKeyTable): boolean {
  return writer !== null && writer.importVerified && taxKeys.version !== null && taxKeys.reconciled;
}

export async function runDatevExport(
  supabase: Supabase,
  organizationId: string,
  ids: readonly string[],
  deps: RunDependencies = DEFAULTS,
): Promise<DatevExportOutcome> {
  const started = Date.now();
  const fail = (status: number, code: string, error: string, extra?: Partial<DatevExportOutcome>): DatevExportOutcome => {
    logDatevEvent({ event: "export_failed", organizationId, invoiceCount: ids.length, durationMs: Date.now() - started, errorCode: code });
    return { ok: false, status, code, error, ...extra } as DatevExportOutcome;
  };

  logDatevEvent({ event: "export_started", organizationId, invoiceCount: ids.length });

  const settings = await getDatevSettings(supabase, organizationId);
  if (!settings) {
    return fail(409, "settings_missing", "Bitte zuerst die DATEV-Einstellungen vollständig hinterlegen.");
  }
  if (!deps.writer || deps.taxKeys.version === null || !exportReleased(deps.writer, deps.taxKeys)) {
    return fail(503, "format_unavailable", FORMAT_UNAVAILABLE_MESSAGE);
  }

  let token: string;
  try {
    token = incomingChecksGateToken();
  } catch (error: unknown) {
    if (error instanceof GateSecretMissingError) return fail(503, "gate_secret_missing", error.message);
    throw error;
  }

  const assembled = await assembleDatevPackage(supabase, organizationId, ids, settings, {
    writer: deps.writer,
    taxKeys: deps.taxKeys,
    createdAt: deps.now().toISOString(),
  });
  if (!assembled.ok) return fail(assembled.status, assembled.code, assembled.error, { excluded: assembled.excluded });
  const { preview, pkg } = assembled;

  await removeOrphanPackages(supabase, organizationId);

  const exportId = deps.newId();
  const path = `${organizationId}/datev-exports/${exportId}.zip`;
  const reservation = await supabase.rpc("reserve_datev_export_upload", {
    p_export_id: exportId,
    p_organization_id: organizationId,
    p_gate_token: token,
  });
  if (reservation.error) {
    if (reservation.error.code === "54000") {
      return fail(429, "orphan_limit", "Zu viele abgebrochene Exportversuche liegen noch im Archiv. Bitte in einer Stunde erneut versuchen. Es wurde nichts exportiert.");
    }
    return fail(502, "reservation_failed", "Der Exportlauf ließ sich nicht vorbereiten. Es wurde nichts exportiert.");
  }

  const upload = await supabase.storage
    .from(ARTIFACT_BUCKET)
    .upload(path, pkg.bytes, { contentType: "application/zip", upsert: false });
  if (upload.error) {
    await abandonPackage(supabase, organizationId, exportId, token, null);
    return fail(502, "storage_unavailable", "Das Paket ließ sich nicht im Archiv ablegen. Es wurde nichts exportiert.");
  }

  const { error } = await supabase.rpc("export_incoming_invoices", {
    p_export_id: exportId,
    p_organization_id: organizationId,
    p_items: preview.exportable.map((e) => ({
      invoiceId: e.input.invoiceId,
      grossTotal: e.grossTotal,
      creditorAccount: e.input.creditorAccount,
      expenseAccount: e.input.expenseAccount,
    })),
    p_format_version: deps.writer.formatVersion,
    p_tax_key_version: deps.taxKeys.version,
    p_gross_total: numeric(preview.grossTotal),
    p_zip_sha256: pkg.sha256,
    p_gate_token: token,
  });

  if (error) {
    await abandonPackage(supabase, organizationId, exportId, token, path);
    return fail(409, "export_rejected", "Die Datenbank hat den Exportlauf abgewiesen. Es wurde nichts exportiert — bitte die Vorschau neu laden.");
  }

  logDatevEvent({
    event: "export_succeeded",
    organizationId,
    exportId,
    invoiceCount: preview.exportable.length,
    durationMs: Date.now() - started,
  });
  return { ok: true, exportId, itemCount: preview.exportable.length };
}

export type PackageAssembly =
  | {
      ok: true;
      preview: ReturnType<typeof previewExport>;
      pkg: { bytes: Uint8Array; sha256: string; fileCount: number };
    }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      excluded?: Array<{ invoiceId: string; reason: ExclusionCode | string }>;
    };

/**
 * Das Paket eines Laufs bauen, ohne etwas zu schreiben: Auswahl laden,
 * Ausschluesse pruefen, Belegdateien gegen ihren Fingerabdruck pruefen, Stapel
 * und ZIP erzeugen.
 *
 * Eigene Funktion, damit die Import-Probe (`tools/datev-probepaket.ts`) genau
 * die Bytes bekommt, die der Export erzeugen wuerde. Eine zweite
 * Implementierung koennte die Probe bestehen und den Export trotzdem anders
 * schreiben. Die Freigabe prueft sie **nicht** — das bleibt Sache des Aufrufers.
 */
export async function assembleDatevPackage(
  supabase: Supabase,
  organizationId: string,
  ids: readonly string[],
  settings: DatevSettings,
  deps: { writer: BookingBatchWriter; taxKeys: TaxKeyTable; createdAt: string },
): Promise<PackageAssembly> {
  const fail = (
    status: number,
    code: string,
    error: string,
    excluded?: Array<{ invoiceId: string; reason: ExclusionCode | string }>,
  ): PackageAssembly => ({ ok: false, status, code, error, excluded });

  const candidates = await loadExportCandidates(supabase, organizationId, ids);
  if (!candidates) return fail(500, "candidates_unavailable", "Die freigegebenen Belege ließen sich nicht laden.");

  const found = new Set(candidates.map((c) => c.input.invoiceId));
  const missing = ids.filter((id) => !found.has(id));
  const preview = previewExport(
    candidates.map((c) => c.input),
    { chart: settings.chartOfAccounts, taxKeys: deps.taxKeys },
  );

  if (missing.length > 0 || preview.excluded.length > 0) {
    return fail(409, "selection_not_exportable", "Nicht jeder gewählte Beleg ist exportierbar. Bitte die Vorschau neu laden.", [
      ...missing.map((invoiceId) => ({ invoiceId, reason: "not_found" as const })),
      ...preview.excluded.map((e) => ({ invoiceId: e.input.invoiceId, reason: e.reason })),
    ]);
  }

  // Belegdateien, unveraendert aus dem Storage. Die Summe wird beim Laden
  // gezaehlt; ueber der Grenze bricht der Lauf ab, bevor mehr in den Speicher
  // kommt (Review Spec 22, K1).
  const documents: PackageDocument[] = [];
  let totalBytes = 0;
  for (const candidate of candidates) {
    if (!candidate.source) return fail(409, "source_missing", "Zu einem Beleg fehlt die Quelldatei.");
    const { data, error } = await supabase.storage.from(ARTIFACT_BUCKET).download(candidate.source.path);
    if (error || !data) return fail(502, "storage_unreadable", "Eine Belegdatei ist derzeit nicht abrufbar. Es wurde nichts exportiert.");
    if (totalBytes + data.size > MAX_EXPORT_BYTES) {
      return fail(413, "package_too_large", TOO_LARGE_MESSAGE);
    }
    const bytes = new Uint8Array(await data.arrayBuffer());
    totalBytes += bytes.byteLength;
    // Review Spec 22 (L1): Ins Paket kommt nur die Datei, die geprueft und
    // gespeichert wurde — gemessen am Fingerabdruck des Belegs, nicht an der
    // Verknuepfung, ueber die sie gefunden wurde.
    if (createHash("sha256").update(bytes).digest("hex") !== candidate.source.sha256) {
      return fail(409, "source_mismatch", "Eine Belegdatei weicht vom geprüften Original ab. Es wurde nichts exportiert.", [
        { invoiceId: candidate.input.invoiceId, reason: "source_mismatch" },
      ]);
    }
    documents.push({
      invoiceId: candidate.input.invoiceId,
      documentId: candidate.input.documentId,
      extension: candidate.source.extension,
      bytes,
    });
  }

  const pkg = await buildDatevPackage(deps.writer, {
    settings,
    bookings: preview.exportable.flatMap((e) => e.bookings),
    documents,
    createdAt: deps.createdAt,
  });
  if (!pkg.ok) {
    return fail(
      422,
      "package_failed",
      "Das DATEV-Paket ließ sich nicht vollständig erzeugen. Es wurde nichts exportiert.",
      pkg.failures.map((f) => ({ invoiceId: f.invoiceId, reason: f.code })),
    );
  }

  if (pkg.bytes.byteLength > BUCKET_FILE_LIMIT) {
    return fail(413, "package_too_large", TOO_LARGE_MESSAGE);
  }

  return { ok: true, preview, pkg };
}

/**
 * Gibt die Reservierung eines gescheiterten Laufs auf und loescht sein Paket.
 * Nach bestem Bemuehen: Scheitert es, bleibt das Paket liegen und faellt beim
 * naechsten Lauf (nach einer Stunde) mit weg. Die Datenbank laesst das Aufgeben
 * nur zu, solange es keinen Lauf gibt, und das Loeschen nur danach.
 */
async function abandonPackage(
  supabase: Supabase,
  organizationId: string,
  exportId: string,
  token: string,
  path: string | null,
): Promise<void> {
  try {
    const { data: abandoned } = await supabase.rpc("abandon_datev_export_upload", {
      p_export_id: exportId,
      p_organization_id: organizationId,
      p_gate_token: token,
    });
    if (abandoned && path) {
      const { data: removed } = await supabase.storage.from(ARTIFACT_BUCKET).remove([path]);
      logDatevEvent({ event: "packages_removed", organizationId, exportId, fileCount: removed?.length ?? 0 });
    }
  } catch {
    // Aufraeumen darf den eigentlichen Fehler nicht verdecken.
  }
}

/** Verwaiste Pakete des Mandanten wegraeumen (Review Spec 22, K3). Nach bestem Bemuehen. */
async function removeOrphanPackages(supabase: Supabase, organizationId: string): Promise<void> {
  try {
    const { data: paths, error } = await supabase.rpc("list_datev_orphan_uploads", {
      p_organization_id: organizationId,
    });
    if (error || !paths || paths.length === 0) return;
    const { data: removed } = await supabase.storage.from(ARTIFACT_BUCKET).remove(paths);
    logDatevEvent({ event: "packages_removed", organizationId, fileCount: removed?.length ?? 0 });
  } catch {
    // Der Lauf geht auch ohne Aufraeumen; die Obergrenze in der DB sichert ab.
  }
}
