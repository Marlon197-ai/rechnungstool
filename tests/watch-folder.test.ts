import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseIncomingFolders } from "../worker/folders-config";

vi.mock("@/lib/incoming/intake", () => ({ intakeIncomingFile: vi.fn() }));

import { intakeIncomingFile, type IntakeResult } from "@/lib/incoming/intake";
import {
  isCandidateName,
  nodeFolderFs,
  rejectedName,
  scanFolder,
  uniqueName,
  type FolderFs,
  type ScanDeps,
} from "../worker/watch-folder";

const ORG = "11111111-1111-4111-8111-111111111111";
const intake = vi.mocked(intakeIncomingFile);

describe("INCOMING_FOLDERS", () => {
  it("leer ist aus, nicht Fehler", () => {
    expect(parseIncomingFolders(undefined)).toEqual({ ok: true, folders: [] });
    expect(parseIncomingFolders("  ")).toEqual({ ok: true, folders: [] });
  });

  it("liest mehrere Mandanten, Windows-Pfade und Anfuehrungszeichen", () => {
    const other = "22222222-2222-4222-8222-222222222222";
    const r = parseIncomingFolders(`${ORG}=C:\\Belege\\Eingang; ${other}="D:\\Scan=1"`, win32);
    expect(r).toEqual({
      ok: true,
      folders: [
        { organizationId: ORG, path: expect.stringMatching(/Belege/) },
        { organizationId: other, path: expect.stringMatching(/Scan=1/) },
      ],
    });
  });

  it.each([
    ["kein Gleichheitszeichen", `${ORG}`, "entry_malformed"],
    ["keine UUID", "abc=C:\\x", "organization_id_invalid"],
    ["relativer Pfad", `${ORG}=belege`, "path_not_absolute"],
    ["Mandant doppelt", `${ORG}=C:\\a;${ORG}=C:\\b`, "organization_duplicate"],
    [
      "Pfad doppelt",
      `${ORG}=C:\\a;22222222-2222-4222-8222-222222222222=c:\\A\\`,
      "path_duplicate",
    ],
  ])("lehnt ab (Windows): %s", (_name, raw, code) => {
    const r = parseIncomingFolders(raw, win32);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(code);
  });

  it("POSIX: absolute Pfade gelten, Windows-Pfade nicht, Schreibweise zaehlt", () => {
    const other = "22222222-2222-4222-8222-222222222222";
    expect(parseIncomingFolders(`${ORG}=/srv/belege; ${other}=/srv/Belege`, posix)).toEqual({
      ok: true,
      folders: [
        { organizationId: ORG, path: "/srv/belege" },
        { organizationId: other, path: "/srv/Belege" },
      ],
    });
    expect(parseIncomingFolders(`${ORG}=C:\\Belege`, posix)).toMatchObject({ ok: false, code: "path_not_absolute" });
    expect(parseIncomingFolders(`${ORG}=/srv/a;${other}=/srv/a/`, posix)).toMatchObject({ ok: false, code: "path_duplicate" });
  });

  it("nennt in der Ablehnung keinen Pfad", () => {
    const r = parseIncomingFolders(`${ORG}=relativ/geheim`);
    expect(JSON.stringify(r)).not.toContain("geheim");
  });
});

describe("Dateinamen", () => {
  it("fasst versteckte, temporaere und System-Dateien nicht an", () => {
    for (const name of [".hidden.pdf", "~$beleg.pdf", "a.tmp", "a.PART", "a.crdownload", "Thumbs.db", "desktop.ini"]) {
      expect(isCandidateName(name), name).toBe(false);
    }
    expect(isCandidateName("rechnung.pdf")).toBe(true);
  });

  it("haengt den Grund vor die Endung", () => {
    expect(rejectedName("rechnung.pdf", "unsupported_file_type")).toBe("rechnung.abgelehnt-typ.pdf");
    expect(rejectedName("a.b.xml", "file_too_large")).toBe("a.b.abgelehnt-groesse.xml");
  });
});

describe("Ordner-Durchlauf", () => {
  let dir: string;
  const summary = () => readdir(dir);

  const deps = (over: Partial<ScanDeps> = {}): ScanDeps => ({
    supabase: fakeSupabase(),
    fs: nodeFolderFs,
    sleep: async () => undefined,
    now: () => new Date("2026-11-21T10:00:00Z"),
    drive: vi.fn(async () => undefined),
    ...over,
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ordner-import-"));
    intake.mockReset();
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const folder = () => ({ organizationId: ORG, path: dir });
  const created = (jobId = "job-1"): IntakeResult => ({
    ok: true,
    jobId,
    fileType: "pdf",
    bytes: 4,
    fileSha256: "x".repeat(64),
  });

  it("legt an, verschiebt nach importiert/ und treibt den Job", async () => {
    await writeFile(join(dir, "a.pdf"), "%PDF");
    intake.mockResolvedValue(created());
    const d = deps();

    const result = await scanFolder(d, folder());

    expect(result.imported).toBe(1);
    expect(await readdir(join(dir, "importiert"))).toEqual(["a.pdf"]);
    expect(d.drive).toHaveBeenCalledWith("job-1", ORG);
    expect(intake.mock.calls[0]?.[0]).toMatchObject({ organizationId: ORG, origin: "folder", filename: "a.pdf" });
  });

  it("Duplikat → duplikat/, kein zweiter Job", async () => {
    await writeFile(join(dir, "a.pdf"), "%PDF");
    intake.mockResolvedValue({ ok: false, reason: "duplicate", fileSha256: "h", invoiceId: "i", jobId: null });
    const d = deps({ supabase: fakeSupabase(null) });

    const result = await scanFolder(d, folder());

    expect(result.duplicate).toBe(1);
    expect(await readdir(join(dir, "duplikat"))).toEqual(["a.pdf"]);
    expect(d.drive).not.toHaveBeenCalled();
  });

  it("eigener, nicht fertig verschobener Import → importiert/, nichts doppelt", async () => {
    await writeFile(join(dir, "a.pdf"), "%PDF");
    intake.mockResolvedValue({ ok: false, reason: "duplicate", fileSha256: "h", invoiceId: null, jobId: "job-7" });
    const d = deps({ supabase: fakeSupabase({ id: "job-7", source_path: "p", incoming_invoice_id: null, status: "uploaded" }) });

    const result = await scanFolder(d, folder());

    expect(result.imported).toBe(1);
    expect(await readdir(join(dir, "importiert"))).toEqual(["a.pdf"]);
    expect(intake).toHaveBeenCalledTimes(1);
    expect(d.drive).toHaveBeenCalledWith("job-7", ORG);
  });

  it("dieselbe Datei erneut abgelegt (schon in importiert/) → duplikat/, kein Wiederanlauf", async () => {
    await mkdir(join(dir, "importiert"));
    await writeFile(join(dir, "importiert", "a.pdf"), "%PDF");
    await writeFile(join(dir, "a.pdf"), "%PDF");
    intake.mockResolvedValue({ ok: false, reason: "duplicate", fileSha256: "h", invoiceId: "i", jobId: "job-7" });
    const d = deps({ supabase: fakeSupabase({ id: "job-7", source_path: "p", incoming_invoice_id: "i", status: "checked" }) });

    const result = await scanFolder(d, folder());

    expect(result.duplicate).toBe(1);
    expect(await readdir(join(dir, "duplikat"))).toEqual(["a.pdf"]);
    expect(await readdir(join(dir, "importiert"))).toEqual(["a.pdf"]);
    expect(intake).toHaveBeenCalledTimes(1);
    expect(d.drive).not.toHaveBeenCalled();
  });

  it("Job ohne Datei (Abbruch vor dem Storage) wird entfernt und neu angelegt", async () => {
    await writeFile(join(dir, "a.pdf"), "%PDF");
    intake
      .mockResolvedValueOnce({ ok: false, reason: "duplicate", fileSha256: "h", invoiceId: null, jobId: "job-9" })
      .mockResolvedValueOnce(created("job-10"));
    const sb = fakeSupabase({ id: "job-9", source_path: null, incoming_invoice_id: null, status: "uploaded" });
    const d = deps({ supabase: sb });

    await scanFolder(d, folder());

    expect(intake).toHaveBeenCalledTimes(2);
    expect(d.drive).toHaveBeenCalledWith("job-10", ORG);
    expect(await readdir(join(dir, "importiert"))).toEqual(["a.pdf"]);
  });

  it("abgewiesen → abgelehnt/ mit Grund im Namen", async () => {
    await writeFile(join(dir, "r.docx"), "PK");
    intake.mockResolvedValue({ ok: false, reason: "rejected", code: "unsupported_file_type", message: "x" });

    const result = await scanFolder(deps(), folder());

    expect(result.rejected).toBe(1);
    expect(await readdir(join(dir, "abgelehnt"))).toEqual(["r.abgelehnt-typ.docx"]);
  });

  it("zu gross → abgelehnt/ ohne Lesen und ohne Intake", async () => {
    await writeFile(join(dir, "gross.pdf"), "0123456789");
    const read = vi.spyOn(nodeFolderFs, "readExact");

    const result = await scanFolder(deps({ maxBytes: 5 }), folder());

    expect(result.rejected).toBe(1);
    expect(read).not.toHaveBeenCalled();
    expect(intake).not.toHaveBeenCalled();
    expect(await readdir(join(dir, "abgelehnt"))).toEqual(["gross.abgelehnt-groesse.pdf"]);
    read.mockRestore();
  });

  it("Datei, die noch waechst, wird nicht gelesen", async () => {
    await writeFile(join(dir, "a.pdf"), "%PDF");
    const d = deps({
      sleep: async () => {
        await writeFile(join(dir, "a.pdf"), "%PDF-1.7 mehr Inhalt");
      },
    });

    const result = await scanFolder(d, folder());

    expect(result.waiting).toBe(1);
    expect(intake).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual(["a.pdf"]);
  });

  it("Datei in Benutzung (kein exklusiver Zugriff) wartet", async () => {
    await writeFile(join(dir, "a.pdf"), "%PDF");
    const busy: FolderFs = { ...nodeFolderFs, isReady: async () => false };

    const result = await scanFolder(deps({ fs: busy }), folder());

    expect(result.waiting).toBe(1);
    expect(intake).not.toHaveBeenCalled();
  });

  it("Unterordner, Symlinks und temporaere Dateien bleiben unberuehrt", async () => {
    await mkdir(join(dir, "unter"));
    await writeFile(join(dir, "unter", "x.pdf"), "%PDF");
    await writeFile(join(dir, "a.tmp"), "%PDF");
    await writeFile(join(dir, "~$a.pdf"), "%PDF");
    await writeFile(join(dir, "echt.pdf"), "%PDF");
    const linked = await symlink(join(dir, "echt.pdf"), join(dir, "link.pdf")).then(
      () => true,
      () => false, // Windows ohne Entwicklermodus: kein Symlink erlaubt
    );
    intake.mockResolvedValue(created());

    await scanFolder(deps(), folder());

    expect(intake).toHaveBeenCalledTimes(1);
    const left = (await summary()).sort();
    expect(left).toEqual(
      ["a.tmp", "importiert", "unter", "~$a.pdf", ...(linked ? ["link.pdf"] : [])].sort(),
    );
  });

  it("bearbeitet hoechstens maxFiles je Durchlauf", async () => {
    for (const n of [1, 2, 3, 4, 5]) await writeFile(join(dir, `f${n}.pdf`), "%PDF");
    intake.mockResolvedValue(created());

    await scanFolder(deps({ maxFiles: 2 }), folder());

    expect(intake).toHaveBeenCalledTimes(2);
    expect((await summary()).filter((n) => n.endsWith(".pdf"))).toHaveLength(3);
  });

  it("Namenskollision im Ziel → Zeitstempel, nie ueberschreiben", async () => {
    await mkdir(join(dir, "importiert"));
    await writeFile(join(dir, "importiert", "a.pdf"), "alt");
    await writeFile(join(dir, "a.pdf"), "%PDF");
    intake.mockResolvedValue(created());

    await scanFolder(deps(), folder());

    const names = (await readdir(join(dir, "importiert"))).sort();
    expect(names).toEqual(["a-20261121100000000.pdf", "a.pdf"]);
  });

  it("Fehlschlag beim Anlegen laesst die Datei liegen", async () => {
    await writeFile(join(dir, "a.pdf"), "%PDF");
    intake.mockResolvedValue({ ok: false, reason: "failed", code: "storage_failed" });

    const result = await scanFolder(deps(), folder());

    expect(result.failed).toBe(1);
    expect(await readdir(dir)).toEqual(["a.pdf"]);
  });

  it("loggt weder Dateinamen noch Pfade", async () => {
    await writeFile(join(dir, "Lieferant-Mueller.pdf"), "%PDF");
    intake.mockResolvedValue(created());
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);

    await scanFolder(deps(), folder());

    const out = spy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out).toContain("folder_file");
    expect(out).not.toContain("Mueller");
    expect(out).not.toContain(dir);
    spy.mockRestore();
  });

  // Review Spec 25, N1 (a): Wartende Dateien belegen keine Plaetze.
  it("N1: wartende Dateien blockieren neuere nicht", async () => {
    for (const n of [1, 2, 3]) {
      const f = join(dir, `gesperrt${n}.pdf`);
      await writeFile(f, "%PDF");
      await utimes(f, new Date(2020, 0, n), new Date(2020, 0, n));
    }
    await writeFile(join(dir, "neu.pdf"), "%PDF");
    const fs: FolderFs = { ...nodeFolderFs, isReady: async (file) => !file.includes("gesperrt") };
    intake.mockResolvedValue(created());

    const result = await scanFolder(deps({ fs, maxFiles: 2 }), folder());

    expect(result.waiting).toBe(3);
    expect(result.imported).toBe(1);
    expect(await readdir(join(dir, "importiert"))).toEqual(["neu.pdf"]);
  });

  // Review Spec 25, N1 (b): Ein Fehler an einer Datei bricht den Durchlauf nicht ab.
  it("N1: nicht verschiebbare Datei (EBUSY) haelt die naechste nicht auf", async () => {
    const alt = join(dir, "alt.pdf");
    await writeFile(alt, "%PDF");
    await utimes(alt, new Date(2020, 0, 1), new Date(2020, 0, 1));
    await writeFile(join(dir, "neu.pdf"), "%PDF");
    const fs: FolderFs = {
      ...nodeFolderFs,
      move: async (from, to) => {
        if (from.endsWith("alt.pdf")) throw Object.assign(new Error("busy"), { code: "EBUSY" });
        await nodeFolderFs.move(from, to);
      },
    };
    intake.mockResolvedValue(created());

    const result = await scanFolder(deps({ fs }), folder());

    expect(result.failed).toBe(1);
    expect(result.imported).toBe(1);
    expect(await readdir(join(dir, "importiert"))).toEqual(["neu.pdf"]);
  });

  // Review Spec 25, N1 (c): Wiederholt haengende Dateien werden gemeldet, ohne Namen.
  it("N1: meldet eine Datei, die drei Runden in Folge scheitert", async () => {
    await writeFile(join(dir, "Lieferant-Mueller.pdf"), "%PDF");
    intake.mockResolvedValue({ ok: false, reason: "failed", code: "storage_failed" });
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const d = deps({ strikes: new Map() });

    for (let i = 0; i < 3; i++) await scanFolder(d, folder());

    const out = spy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out.match(/folder_file_stuck/g)).toHaveLength(1);
    expect(out).not.toContain("Mueller");
    spy.mockRestore();
  });

  // Review Spec 25, I1: Gelesen wird am geprueften Handle, hoechstens die erwartete Groesse.
  it("I1: readExact liest nie mehr als erwartet", async () => {
    const f = join(dir, "a.pdf");
    await writeFile(f, "%PDF-1.7 viel mehr Inhalt");
    expect(await nodeFolderFs.readExact(f, 4)).toBeNull();
    await writeFile(f, "%PDF");
    expect(Buffer.from((await nodeFolderFs.readExact(f, 4)) ?? []).toString()).toBe("%PDF");
    expect(await nodeFolderFs.readExact(join(dir, "fehlt.pdf"), 4)).toBeNull();
  });

  it("uniqueName zaehlt bei wiederholter Kollision weiter", async () => {
    const taken = new Set(["a.pdf", "a-20261121100000000.pdf"]);
    const fs = { exists: async (p: string) => taken.has(p.split(/[\\/]/).pop() ?? "") };
    expect(await uniqueName(fs, "d", "a.pdf", new Date("2026-11-21T10:00:00Z"))).toBe(
      "a-20261121100000000-2.pdf",
    );
  });
});

/** Minimaler Supabase-Ersatz: nur die Abfrage nach dem eigenen Ordner-Job und das Loeschen. */
function fakeSupabase(
  ownJob: { id: string; source_path: string | null; incoming_invoice_id: string | null; status: string } | null = null,
): ScanDeps["supabase"] {
  const chain: Record<string, unknown> = {};
  const self = new Proxy(chain, {
    get(_t, prop) {
      if (prop === "maybeSingle") return async () => ({ data: ownJob, error: null });
      if (prop === "then") return undefined;
      return () => self;
    },
  });
  return { from: () => self } as unknown as ScanDeps["supabase"];
}
