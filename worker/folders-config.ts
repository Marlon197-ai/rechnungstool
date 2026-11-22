import nodePath from "node:path";

/**
 * Konfiguration des Ordner-Imports (Spec 25, guidelines 037).
 *
 * `INCOMING_FOLDERS` ist eine Liste `<organization_id>=<absoluter Pfad>`, mit
 * `;` getrennt: ein Ordner je Mandant, ein Mandant hoechstens einmal. Reine
 * Funktion ohne Dateisystem — ob der Pfad ein Verzeichnis ist und der Mandant
 * existiert, prueft `watch-folder.ts` beim Start.
 *
 * Fehlermeldungen nennen den **Grund**, nie den Pfad: Pfade tragen oft
 * Kunden- oder Benutzernamen (Kernprinzip 5).
 */

export type IncomingFolder = { organizationId: string; path: string };

export type FolderConfigError =
  | "entry_malformed"
  | "organization_id_invalid"
  | "path_not_absolute"
  | "organization_duplicate"
  | "path_duplicate";

export type FolderConfig =
  | { ok: true; folders: IncomingFolder[] }
  | { ok: false; code: FolderConfigError; entry: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `pathApi` ist die Pfadlogik des Betriebssystems, auf dem der Worker laeuft
 * (Standard). Tests reichen `path.win32` bzw. `path.posix` ausdruecklich
 * herein, damit sie unter Windows und in der Linux-CI dasselbe pruefen.
 */
export function parseIncomingFolders(
  raw: string | undefined,
  pathApi: Pick<typeof nodePath, "isAbsolute" | "normalize" | "sep"> = nodePath,
): FolderConfig {
  const { isAbsolute, normalize } = pathApi;
  // Windows unterscheidet Gross-/Kleinschreibung in Pfaden nicht, POSIX schon.
  const caseInsensitive = pathApi.sep === "\\";
  const text = raw?.trim() ?? "";
  if (text === "") return { ok: true, folders: [] };

  const folders: IncomingFolder[] = [];
  const orgs = new Set<string>();
  const paths = new Set<string>();

  const entries = text.split(";").map((entry) => entry.trim()).filter((entry) => entry !== "");

  for (const [index, entry] of entries.entries()) {
    // Das erste `=` trennt: Pfade duerfen weitere enthalten.
    const eq = entry.indexOf("=");
    if (eq <= 0 || eq === entry.length - 1) return { ok: false, code: "entry_malformed", entry: index + 1 };

    const organizationId = entry.slice(0, eq).trim().toLowerCase();
    const path = entry.slice(eq + 1).trim().replace(/^"(.*)"$/, "$1");

    if (!UUID.test(organizationId)) return { ok: false, code: "organization_id_invalid", entry: index + 1 };
    if (!isAbsolute(path)) return { ok: false, code: "path_not_absolute", entry: index + 1 };

    if (orgs.has(organizationId)) return { ok: false, code: "organization_duplicate", entry: index + 1 };
    // Zwei Mandanten im selben Ordner wuerden sich die Dateien streitig machen.
    const trimmed = normalize(path).replace(/[\\/]+$/, "");
    const key = caseInsensitive ? trimmed.toLowerCase() : trimmed;
    if (paths.has(key)) return { ok: false, code: "path_duplicate", entry: index + 1 };

    orgs.add(organizationId);
    paths.add(key);
    folders.push({ organizationId, path: normalize(path) });
  }

  return { ok: true, folders };
}
