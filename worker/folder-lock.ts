import { open, readFile, stat, unlink, utimes } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";

/**
 * Review Spec 25, I2: hoechstens **ein** Worker-Prozess je ueberwachtem Ordner.
 *
 * Zwei Worker mit derselben `INCOMING_FOLDERS` haetten einander frisch
 * angelegte, noch dateilose Jobs als „verwaist" geloescht, und die Zielnamen
 * werden in zwei Schritten (pruefen, dann umbenennen) vergeben. Die Annahme
 * „ein Prozess je Ordner" stand nur im Kommentar; diese Sperrdatei erzwingt sie.
 *
 * Die Datei liegt im Ordner selbst (fuehrender Punkt: der Durchlauf fasst sie
 * nie an) und wird exklusiv angelegt (`wx`). Sie traegt Rechner und PID.
 * Uebernommen wird eine Sperre nur, wenn ihr Halter erkennbar weg ist:
 *
 * - gleicher Rechner und der Prozess lebt nicht mehr, oder
 * - die Datei wurde laenger als `LOCK_STALE_MS` nicht aufgefrischt (fremder
 *   Rechner auf einem Netzlaufwerk — dort ist die PID bedeutungslos).
 *
 * Unlesbarer Inhalt gilt als fremd und frisch: lieber ein Ordner ohne Import
 * (laut gemeldet) als zwei Worker auf demselben Ordner.
 */

export const LOCK_FILE = ".rechnungstool-worker.lock";
export const LOCK_STALE_MS = 10 * 60_000;

export type FolderLock = {
  /** Haelt die Sperre frisch; bei jedem Durchlauf aufrufen. */
  refresh: () => Promise<void>;
  release: () => Promise<void>;
};

export type LockOptions = {
  host?: string;
  pid?: number;
  isAlive?: (pid: number) => boolean;
  now?: () => number;
};

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: Prozess existiert, gehoert nur jemand anderem.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

type Holder = { host: string; pid: number };

function parseHolder(raw: string): Holder | null {
  try {
    const value = JSON.parse(raw) as unknown;
    if (
      typeof value === "object" &&
      value !== null &&
      typeof (value as Holder).host === "string" &&
      Number.isInteger((value as Holder).pid)
    ) {
      return value as Holder;
    }
  } catch {
    // unten: null
  }
  return null;
}

export async function acquireFolderLock(dir: string, options: LockOptions = {}): Promise<FolderLock | null> {
  const host = options.host ?? hostname();
  const pid = options.pid ?? process.pid;
  const isAlive = options.isAlive ?? processAlive;
  const now = options.now ?? Date.now;
  const file = join(dir, LOCK_FILE);
  const body = JSON.stringify({ host, pid });

  const tryCreate = async (): Promise<boolean> => {
    try {
      const handle = await open(file, "wx");
      try {
        await handle.writeFile(body, "utf8");
      } finally {
        await handle.close();
      }
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  };

  if (!(await tryCreate())) {
    const [raw, info] = await Promise.all([
      readFile(file, "utf8").catch(() => null),
      stat(file).catch(() => null),
    ]);
    if (raw === null || !info) return null;
    const holder = parseHolder(raw);
    if (!holder) return null;

    const fresh = now() - info.mtimeMs < LOCK_STALE_MS;
    const gone = holder.host === host ? !isAlive(holder.pid) : !fresh;
    if (!gone) return null;

    // Halter ist weg: entfernen und neu anlegen. Gewinnt dazwischen ein
    // anderer Prozess das `wx`, bekommt er die Sperre und wir nicht.
    await unlink(file).catch(() => undefined);
    if (!(await tryCreate())) return null;
  }

  return {
    refresh: async () => {
      const at = new Date(now());
      await utimes(file, at, at).catch(() => undefined);
    },
    release: async () => {
      // Nur die eigene Sperre entfernen.
      const raw = await readFile(file, "utf8").catch(() => null);
      const holder = raw === null ? null : parseHolder(raw);
      if (holder && holder.host === host && holder.pid === pid) {
        await unlink(file).catch(() => undefined);
      }
    },
  };
}
