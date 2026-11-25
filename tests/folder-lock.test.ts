import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { acquireFolderLock, LOCK_FILE, LOCK_STALE_MS } from "../worker/folder-lock";

// Review Spec 25, I2: ein Worker-Prozess je Ordner, erzwungen ueber eine Sperrdatei.
describe("I2: Sperre je Ordner", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ordner-sperre-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const opts = (over: Partial<Parameters<typeof acquireFolderLock>[1]> = {}) => ({
    host: "host-a",
    pid: 100,
    isAlive: () => true,
    now: () => Date.now(),
    ...over,
  });

  it("der erste bekommt die Sperre, der zweite nicht", async () => {
    const first = await acquireFolderLock(dir, opts());
    const second = await acquireFolderLock(dir, opts({ pid: 200 }));

    expect(first).not.toBeNull();
    expect(second).toBeNull();
    expect(await readdir(dir)).toEqual([LOCK_FILE]);
  });

  it("dieselbe Sperre nach release erneut vergeben", async () => {
    const first = await acquireFolderLock(dir, opts());
    await first?.release();
    expect(await readdir(dir)).toEqual([]);
    expect(await acquireFolderLock(dir, opts({ pid: 200 }))).not.toBeNull();
  });

  it("Sperre eines beendeten Prozesses auf demselben Rechner wird uebernommen", async () => {
    await acquireFolderLock(dir, opts());
    const taken = await acquireFolderLock(dir, opts({ pid: 200, isAlive: (pid) => pid !== 100 }));
    expect(taken).not.toBeNull();
  });

  it("fremder Rechner: frische Sperre gilt, veraltete wird uebernommen", async () => {
    await acquireFolderLock(dir, opts());
    expect(await acquireFolderLock(dir, opts({ host: "host-b" }))).toBeNull();

    const old = new Date(Date.now() - LOCK_STALE_MS - 60_000);
    await utimes(join(dir, LOCK_FILE), old, old);
    expect(await acquireFolderLock(dir, opts({ host: "host-b" }))).not.toBeNull();
  });

  it("unlesbarer Inhalt gilt als fremd und frisch — fail closed", async () => {
    await writeFile(join(dir, LOCK_FILE), "kaputt");
    expect(await acquireFolderLock(dir, opts())).toBeNull();
  });

  it("refresh haelt eine Sperre frisch", async () => {
    const lock = await acquireFolderLock(dir, opts());
    const old = new Date(Date.now() - LOCK_STALE_MS - 60_000);
    await utimes(join(dir, LOCK_FILE), old, old);
    await lock?.refresh();
    expect(await acquireFolderLock(dir, opts({ host: "host-b" }))).toBeNull();
  });
});
