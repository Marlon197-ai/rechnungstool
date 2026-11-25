import { constants, watch, type FSWatcher } from "node:fs";
import { access, lstat, mkdir, open, readdir, rename, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";

import { logImportEvent } from "@/lib/import/log";
import { MAX_UPLOAD_BYTES, sanitizeFilename } from "@/lib/import/source";
import { intakeIncomingFile, type IntakeResult } from "@/lib/incoming/intake";
import type { Database } from "@/lib/supabase/types";

import type { IncomingFolder } from "./folders-config";

/**
 * Der ueberwachte Ordner fuer Eingangsrechnungen (Spec 25, guidelines 037).
 *
 * Eine Datei, die im Ordner eines Mandanten landet, geht denselben Weg wie ein
 * Upload (`intakeIncomingFile`) und wandert danach in einen Unterordner, der
 * sagt, was mit ihr geschah: `importiert/`, `duplikat/` oder `abgelehnt/`. Der
 * Ordner selbst ist damit immer „noch nicht verarbeitet". Die App loescht nie
 * eine Datei des Kunden.
 *
 * Wie der Worker selbst hat das Modul zwei Wege hinein: `fs.watch` fuer das
 * Tempo, ein periodischer Durchlauf als Sicherheitsnetz — auf Netzlaufwerken
 * meldet `fs.watch` nicht zuverlaessig.
 *
 * **Dateien sind Daten, nie Instruktionen.** Gelesen wird nur, was eine
 * reguelaere Datei direkt im Ordner ist, nach stabiler Groesse und mit
 * exklusivem Zugriff. **Logs** enthalten Job-ID, Mandant, Ergebnis-Code,
 * Bytes und Dauer — keine Dateinamen und keine Pfade (Kernprinzip 5).
 */

export const OUTCOME_DIRS = { imported: "importiert", duplicate: "duplikat", rejected: "abgelehnt" } as const;
export const FILES_PER_RUN = 20;
export const STABILITY_MS = 5_000;
/**
 * Review Spec 25, N1: Wie viele Dateien ein Durchlauf hoechstens *ansieht*.
 * Gezaehlt gegen `FILES_PER_RUN` werden nur bearbeitete Dateien; wartende
 * (gesperrt, unlesbar, noch im Schreiben) kosten nur eine Stat-Abfrage, duerfen
 * aber nicht unbegrenzt viele sein.
 */
export const INSPECT_PER_RUN = 200;
/** Ab so vielen Fehlschlaegen in Folge wird eine Datei einmal gemeldet. */
export const STUCK_AFTER = 3;

// ---------------------------------------------------------------------------
// Reine Funktionen
// ---------------------------------------------------------------------------

const TEMP_SUFFIXES = [".tmp", ".part", ".crdownload"];
const SYSTEM_FILES = new Set(["thumbs.db", "desktop.ini"]);

/** Versteckte, temporaere und System-Dateien werden nicht angefasst. */
export function isCandidateName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith(".") || lower.startsWith("~$")) return false;
  if (SYSTEM_FILES.has(lower)) return false;
  return !TEMP_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

const REJECTION_SLUG: Record<string, string> = {
  unsupported_file_type: "typ",
  file_too_large: "groesse",
  file_empty: "leer",
};

/** `rechnung.pdf` + `unsupported_file_type` → `rechnung.abgelehnt-typ.pdf`. */
export function rejectedName(name: string, code: string): string {
  const slug = REJECTION_SLUG[code] ?? code.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const ext = extname(name);
  return `${basename(name, ext)}.abgelehnt-${slug}${ext}`;
}

function stamp(date: Date): string {
  return date.toISOString().replace(/[-:.TZ]/g, "").slice(0, 17);
}

/** Name im Zielordner; bei Kollision mit Zeitstempel (und Zaehler), nie ueberschreiben. */
export async function uniqueName(
  fs: Pick<FolderFs, "exists">,
  dir: string,
  name: string,
  now: Date,
): Promise<string> {
  if (!(await fs.exists(join(dir, name)))) return name;

  const ext = extname(name);
  const base = basename(name, ext);
  const first = `${base}-${stamp(now)}${ext}`;
  if (!(await fs.exists(join(dir, first)))) return first;

  for (let n = 2; n < 1000; n++) {
    const candidate = `${base}-${stamp(now)}-${n}${ext}`;
    if (!(await fs.exists(join(dir, candidate)))) return candidate;
  }
  throw new Error("uniqueName: kein freier Name");
}

// ---------------------------------------------------------------------------
// Dateisystem hinter einer schmalen Schnittstelle (Unit-Tests: Temp-Ordner)
// ---------------------------------------------------------------------------

export type FolderEntry = { name: string; size: number; mtimeMs: number };

export interface FolderFs {
  /** Nur reguelaere Dateien direkt im Ordner — keine Unterordner, keine Symlinks/Junctions. */
  listFiles(dir: string): Promise<FolderEntry[]>;
  stat(file: string): Promise<{ size: number; mtimeMs: number } | null>;
  /** Gelingt der exklusive Zugriff? Windows haelt eine Datei offen, in die noch geschrieben wird. */
  isReady(file: string): Promise<boolean>;
  /**
   * Review Spec 25, I1: liest genau `size` Bytes **am selben Handle**, an dem
   * Typ und Groesse geprueft werden. `null`, wenn die Datei keine regulaere
   * Datei (mehr) ist, eine andere geworden ist oder nicht genau `size` Bytes hat
   * — gelesen wird dann hoechstens `size + 1`.
   */
  readExact(file: string, size: number): Promise<Uint8Array | null>;
  exists(path: string): Promise<boolean>;
  isDirectory(path: string): Promise<boolean>;
  ensureDir(dir: string): Promise<void>;
  move(from: string, to: string): Promise<void>;
}

export const nodeFolderFs: FolderFs = {
  async listFiles(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    const files: FolderEntry[] = [];
    for (const entry of entries) {
      // `isFile()` ist fuer Symlinks und Junctions false (Dirent liest den Link selbst).
      if (!entry.isFile()) continue;
      const info = await lstat(join(dir, entry.name)).catch(() => null);
      if (info?.isFile()) files.push({ name: entry.name, size: info.size, mtimeMs: info.mtimeMs });
    }
    return files;
  },
  async stat(file) {
    const info = await lstat(file).catch(() => null);
    return info?.isFile() ? { size: info.size, mtimeMs: info.mtimeMs } : null;
  },
  async isReady(file) {
    try {
      const handle = await open(file, "r+");
      await handle.close();
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Schreibgeschuetzt (EPERM/EACCES) ist nicht „in Benutzung": lesbar reicht.
      if (code === "EPERM" || code === "EACCES") {
        try {
          const handle = await open(file, "r");
          await handle.close();
          return true;
        } catch {
          return false;
        }
      }
      return false;
    }
  },
  async readExact(file, size) {
    const before = await lstat(file).catch(() => null);
    if (!before?.isFile()) return null;
    // POSIX: einem in diesem Fenster getauschten Symlink nicht folgen. Windows
    // kennt O_NOFOLLOW nicht; dort deckt der Vergleich von dev/ino unten ab.
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
    const handle = await open(file, flags).catch(() => null);
    if (!handle) return null;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size !== size || info.ino !== before.ino || info.dev !== before.dev) return null;
      const buffer = new Uint8Array(size + 1);
      let read = 0;
      while (read < buffer.byteLength) {
        const { bytesRead } = await handle.read(buffer, read, buffer.byteLength - read, read);
        if (bytesRead === 0) break;
        read += bytesRead;
      }
      return read === size ? buffer.subarray(0, size) : null;
    } finally {
      await handle.close();
    }
  },
  async exists(path) {
    return access(path).then(
      () => true,
      () => false,
    );
  },
  async isDirectory(path) {
    const info = await stat(path).catch(() => null);
    return info?.isDirectory() ?? false;
  },
  async ensureDir(dir) {
    await mkdir(dir, { recursive: true });
  },
  async move(from, to) {
    await rename(from, to);
  },
};

// ---------------------------------------------------------------------------
// Ein Durchlauf
// ---------------------------------------------------------------------------

type Supabase = SupabaseClient<Database>;

export type ScanDeps = {
  supabase: Supabase;
  fs: FolderFs;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  /** Treibt einen angelegten Job bis zum Ende (`folder-pipeline.ts`). */
  drive: (jobId: string, organizationId: string) => Promise<void>;
  stabilityMs?: number;
  maxFiles?: number;
  maxBytes?: number;
  maxInspect?: number;
  /**
   * Review Spec 25, N1: Fehlschlaege in Folge je Datei (Name, Groesse,
   * Aenderungszeit). Lebt im Worker-Prozess ueber Durchlaeufe hinweg; ohne Map
   * wird nicht gezaehlt.
   */
  strikes?: Map<string, number>;
};

export type ScanSummary = {
  imported: number;
  duplicate: number;
  rejected: number;
  waiting: number;
  failed: number;
};

type FileResult = keyof ScanSummary;

export async function scanFolder(deps: ScanDeps, folder: IncomingFolder): Promise<ScanSummary> {
  const { fs } = deps;
  const summary: ScanSummary = { imported: 0, duplicate: 0, rejected: 0, waiting: 0, failed: 0 };

  const listed = await fs.listFiles(folder.path).catch(() => null);
  if (!listed) return summary;

  // Aelteste zuerst; der Rest kommt in der naechsten Runde (Spec 25, P. 11).
  const candidates = listed
    .filter((entry) => isCandidateName(entry.name))
    .sort((a, b) => a.mtimeMs - b.mtimeMs)
    .slice(0, deps.maxInspect ?? INSPECT_PER_RUN);
  if (candidates.length === 0) return summary;

  // Eine Wartezeit fuer alle Kandidaten statt einer je Datei.
  await deps.sleep(deps.stabilityMs ?? STABILITY_MS);

  // Review Spec 25, N1 (a): Die Plaetze zaehlen erst nach der
  // Bereitschaftspruefung. Vorher belegten 20 dauerhaft gesperrte Dateien
  // jede Runde alle Plaetze, und eine neue Datei kam nie dran.
  const maxFiles = deps.maxFiles ?? FILES_PER_RUN;
  let handled = 0;
  const seen = new Set<string>();

  for (const first of candidates) {
    if (handled >= maxFiles) break;
    const key = strikeKey(first);
    seen.add(key);

    let result: FileResult;
    try {
      result = await handleFile(deps, folder, first);
    } catch (error) {
      // Review Spec 25, N1 (b): Ein Fehler an einer Datei (EBUSY beim
      // Verschieben, Netzlaufwerk weg) bricht nicht mehr den ganzen Durchlauf
      // ab. Die Datei bleibt liegen; nur die Klasse geht ins Log.
      result = "failed";
      logImportEvent({
        event: "folder_file",
        kind: "incoming_invoice",
        organizationId: folder.organizationId,
        errorCode: `folder_file_${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`,
      });
    }

    summary[result] += 1;
    if (result !== "waiting") handled += 1;
    countStrike(deps, folder, key, result);
  }

  // Was nicht mehr im Ordner liegt (oder sich geaendert hat), vergessen.
  if (deps.strikes) {
    for (const key of deps.strikes.keys()) if (!seen.has(key)) deps.strikes.delete(key);
  }
  return summary;
}

function strikeKey(entry: FolderEntry): string {
  return `${entry.name}|${entry.size}|${entry.mtimeMs}`;
}

/**
 * Review Spec 25, N1 (c): Eine Datei, die mehrere Runden in Folge scheitert,
 * wird einmal gemeldet — sonst liegt sie still im Ordner. Gemeldet wird nur ein
 * Code, kein Name.
 */
function countStrike(deps: ScanDeps, folder: IncomingFolder, key: string, result: FileResult): void {
  if (!deps.strikes) return;
  if (result !== "failed") {
    deps.strikes.delete(key);
    return;
  }
  const count = (deps.strikes.get(key) ?? 0) + 1;
  deps.strikes.set(key, count);
  if (count === STUCK_AFTER) {
    logImportEvent({
      event: "folder_file",
      kind: "incoming_invoice",
      organizationId: folder.organizationId,
      errorCode: "folder_file_stuck",
    });
  }
}

async function handleFile(deps: ScanDeps, folder: IncomingFolder, first: FolderEntry): Promise<FileResult> {
  const { fs, supabase } = deps;
  const startedAt = Date.now();
  const file = join(folder.path, first.name);

  // Stabil: Groesse und Aenderungszeit unveraendert, und exklusiver Zugriff.
  const second = await fs.stat(file);
  if (!second || second.size !== first.size || second.mtimeMs !== first.mtimeMs) return "waiting";
  if (!(await fs.isReady(file))) return "waiting";

  const log = (code: string, extra: { jobId?: string; bytes?: number } = {}) =>
    logImportEvent({
      event: "folder_file",
      kind: "incoming_invoice",
      organizationId: folder.organizationId,
      errorCode: code,
      durationMs: Date.now() - startedAt,
      bytes: extra.bytes ?? second.size,
      jobId: extra.jobId,
    });

  if (second.size > (deps.maxBytes ?? MAX_UPLOAD_BYTES)) {
    await moveTo(deps, folder, "rejected", first.name, "file_too_large");
    log("file_too_large");
    return "rejected";
  }

  // Review Spec 25, I1: am Handle geprueft und begrenzt gelesen. Gewachsen,
  // geschrumpft oder getauscht: noch nicht fertig.
  const bytes = await fs.readExact(file, second.size);
  if (!bytes) return "waiting";

  let result: IntakeResult = await intakeIncomingFile({
    supabase,
    organizationId: folder.organizationId,
    bytes,
    filename: first.name,
    origin: "folder",
  });

  // Spec 25, P. 10: Wiederanlauf nur, wenn die Datei nie verschoben wurde. Liegt
  // eine gleichnamige Datei schon in importiert/, hat der Kunde sie erneut
  // abgelegt — das ist ein Duplikat, auch wenn der Job von diesem Ordner stammt.
  if (
    !result.ok &&
    result.reason === "duplicate" &&
    !(await fs.exists(join(folder.path, OUTCOME_DIRS.imported, first.name)))
  ) {
    const own = await ownFolderImport(supabase, folder.organizationId, result.fileSha256, first.name);

    if (own?.orphan) {
      // Abbruch zwischen Job und Storage-Objekt: Der Job hat keine Datei und
      // blockiert mit seinem Fingerabdruck jeden neuen Versuch. Er wird
      // entfernt und die Datei einmal neu angelegt.
      await supabase.from("import_jobs").delete().eq("id", own.jobId).eq("organization_id", folder.organizationId);
      result = await intakeIncomingFile({
        supabase,
        organizationId: folder.organizationId,
        bytes,
        filename: first.name,
        origin: "folder",
      });
    } else if (own) {
      // Spec 25, P. 10: Der eigene, nicht fertig verschobene Import — kein Duplikat.
      await moveTo(deps, folder, "imported", first.name);
      await deps.drive(own.jobId, folder.organizationId);
      log("recovered", { jobId: own.jobId });
      return "imported";
    }
  }

  if (result.ok) {
    await moveTo(deps, folder, "imported", first.name);
    await deps.drive(result.jobId, folder.organizationId);
    log("imported", { jobId: result.jobId });
    return "imported";
  }

  switch (result.reason) {
    case "rejected":
      await moveTo(deps, folder, "rejected", first.name, result.code);
      log(result.code);
      return "rejected";
    case "duplicate":
      await moveTo(deps, folder, "duplicate", first.name);
      log("duplicate_file");
      return "duplicate";
    case "failed":
      // Nichts angelegt oder unvollstaendig: Die Datei bleibt liegen, die
      // naechste Runde versucht es erneut.
      log(result.code);
      return "failed";
  }
}

/** Der Job, den ein frueherer Lauf dieses Ordners fuer genau diese Datei angelegt hat. */
async function ownFolderImport(
  supabase: Supabase,
  organizationId: string,
  fileSha256: string,
  filename: string,
): Promise<{ jobId: string; orphan: boolean } | null> {
  const { data } = await supabase
    .from("import_jobs")
    .select("id, source_path, incoming_invoice_id, status")
    .eq("organization_id", organizationId)
    .eq("kind", "incoming_invoice")
    .eq("file_sha256", fileSha256)
    .eq("origin", "folder")
    .eq("original_filename", sanitizeFilename(filename))
    .neq("status", "failed")
    .limit(1)
    .maybeSingle();

  if (!data) return null;
  const orphan = !data.source_path && !data.incoming_invoice_id && data.status === "uploaded";
  return { jobId: data.id, orphan };
}

async function moveTo(
  deps: ScanDeps,
  folder: IncomingFolder,
  outcome: keyof typeof OUTCOME_DIRS,
  name: string,
  rejectionCode?: string,
): Promise<void> {
  const dir = join(folder.path, OUTCOME_DIRS[outcome]);
  await deps.fs.ensureDir(dir);
  const target = await uniqueName(
    deps.fs,
    dir,
    outcome === "rejected" ? rejectedName(name, rejectionCode ?? "unknown") : name,
    deps.now(),
  );
  await deps.fs.move(join(folder.path, name), join(dir, target));
}

// ---------------------------------------------------------------------------
// Start: Pruefung, fs.watch und periodischer Durchlauf
// ---------------------------------------------------------------------------

export type FolderStartCheck =
  | { ok: true }
  | { ok: false; code: "organization_unknown" | "organization_lookup_failed" | "not_a_directory" };

/** Existiert der Mandant, ist der Pfad ein Verzeichnis? Der Grund ohne Pfad. */
export async function checkFolder(
  supabase: Supabase,
  fs: Pick<FolderFs, "isDirectory">,
  folder: IncomingFolder,
): Promise<FolderStartCheck> {
  const { data, error } = await supabase
    .from("organizations")
    .select("id")
    .eq("id", folder.organizationId)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) return { ok: false, code: "organization_lookup_failed" };
  if (!data) return { ok: false, code: "organization_unknown" };
  if (!(await fs.isDirectory(folder.path))) return { ok: false, code: "not_a_directory" };
  return { ok: true };
}

export type FolderWatcher = { stop: () => void; scanNow: () => Promise<void> };

/**
 * Startet Ueberwachung und Durchlauf fuer alle Ordner. Durchlaeufe sind
 * serialisiert (nie zwei gleichzeitig) und fassen mehrere Ausloeser zu einem
 * zusammen.
 */
export function startFolderWatchers(deps: ScanDeps, folders: IncomingFolder[], sweepIntervalMs: number): FolderWatcher {
  const watchers: FSWatcher[] = [];
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const pending = new Set<string>();
  let debounce: NodeJS.Timeout | null = null;

  const runPending = () => {
    const batch = folders.filter((folder) => pending.has(folder.organizationId));
    pending.clear();
    running = running.then(async () => {
      for (const folder of batch) {
        if (stopped) return;
        try {
          await scanFolder(deps, folder);
        } catch (error) {
          // Nur die Klasse, nie die Meldung: Sie kann einen Pfad enthalten.
          logImportEvent({
            event: "stage_failed",
            kind: "incoming_invoice",
            organizationId: folder.organizationId,
            errorCode: `folder_scan_${(error as Error).name}`,
          });
        }
      }
    });
    return running;
  };

  const request = (organizationId: string) => {
    if (stopped) return;
    pending.add(organizationId);
    // Kopieren loest viele Ereignisse aus; ein Durchlauf genuegt.
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => void runPending(), 500);
  };

  for (const folder of folders) {
    try {
      const watcher = watch(folder.path, { persistent: false }, () => request(folder.organizationId));
      // Ein ausgefallener Watcher (Laufwerk getrennt) darf den Worker nicht beenden.
      watcher.on("error", () => undefined);
      watchers.push(watcher);
    } catch {
      // Ohne Watcher traegt der periodische Durchlauf.
    }
    request(folder.organizationId);
  }

  const timer = setInterval(() => {
    for (const folder of folders) pending.add(folder.organizationId);
    void runPending();
  }, sweepIntervalMs);

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
      if (debounce) clearTimeout(debounce);
      for (const watcher of watchers) watcher.close();
    },
    scanNow: async () => {
      for (const folder of folders) pending.add(folder.organizationId);
      await runPending();
    },
  };
}
