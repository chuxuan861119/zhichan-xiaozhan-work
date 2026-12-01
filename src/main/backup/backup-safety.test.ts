// @vitest-environment node
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackupRunResultSchema, BackupStatusSchema } from "../../shared/backup/model.js";
import { DEFAULT_APP_SETTINGS } from "../../shared/settings/model.js";
import { SettingsService } from "../settings/settings-service.js";
import { type BackupDelegate, BackupService } from "./backup-service.js";

const info = {
  documentType: "patent" as const,
  documentId: "00000000-0000-4000-8000-000000000001",
  displayName: "测试",
  modifiedAt: "2026-09-07T00:00:00.000Z",
  revision: 1,
};
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "backup-safety-"));
  const folder = join(root, "backups");
  let value = {
    ...structuredClone(DEFAULT_APP_SETTINGS),
    backup: { enabled: true, folder, intervalMinutes: 1, waitOnExit: true },
  };
  let revision = 1;
  const delegate: BackupDelegate = {
    listModified: async () => [{ ...info, revision }],
    backupOne: async (source, target) => {
      await writeFile(target, JSON.stringify(source));
    },
    inspect: async (path) => JSON.parse(await readFile(path, "utf8")),
    restoreOne: async () => ({
      documentType: "patent",
      documentId: info.documentId,
      displayName: "恢复",
    }),
  };
  const service = new BackupService({
    settings: {
      read: async () => structuredClone(value),
      update: async (patch) => {
        value = { ...value, ...patch } as typeof value;
        return structuredClone(value);
      },
    },
    delegate,
  });
  return { root, folder, service, delegate, next: () => ++revision };
}
afterEach(() => vi.useRealTimers());

test("startup verifies only the latest backup; the overview shows unchecked files without opening them", async () => {
  const f = await fixture();
  await mkdir(f.folder);
  const older = `PWB-AUTO-PAT-${info.documentId}-r1-10000000-0000-4000-8000-000000000003.patdoc`;
  const newer = older.replace("-r1-", "-r2-");
  await writeFile(join(f.folder, older), JSON.stringify(info));
  await utimes(join(f.folder, older), new Date(2026, 0, 1), new Date(2026, 0, 1));
  await writeFile(join(f.folder, newer), JSON.stringify({ ...info, revision: 2 }));
  const inspect = vi.spyOn(f.delegate, "inspect");
  try {
    await f.service.initialize();
    expect(inspect).toHaveBeenCalledExactlyOnceWith(join(f.folder, newer));
    expect(await f.service.listOverview()).toMatchObject([
      { fileName: newer, status: "healthy" },
      { fileName: older, status: "unchecked" },
    ]);
    expect(inspect).toHaveBeenCalledTimes(1);
    await expect(f.service.inspectEntry(older)).resolves.toMatchObject({ status: "healthy" });
    expect(inspect).toHaveBeenCalledTimes(2);
  } finally {
    await f.service.shutdown();
  }
});

test.each([false, true])(
  "publishes only the verified archive bytes (mutated: %s)",
  async (mutated) => {
    const f = await fixture();
    const inspect = vi.spyOn(f.delegate, "inspect");
    f.delegate.backupOne = async (source, target) => {
      const bytes = JSON.stringify(source);
      await writeFile(target, mutated ? bytes + " " : bytes);
      return { inspection: source, sha256: createHash("sha256").update(bytes).digest("hex") };
    };
    try {
      const result = await f.service.finalize();
      expect(result.successCount).toBe(mutated ? 0 : 1);
      expect(result.failures.length).toBe(mutated ? 1 : 0);
      expect(inspect).not.toHaveBeenCalled();
      expect((await readdir(f.folder)).filter((name) => name.endsWith(".patdoc"))).toHaveLength(
        mutated ? 0 : 1,
      );
    } finally {
      await f.service.shutdown();
    }
  },
);

test("exit reuses verified unchanged backups without scanning archives", async () => {
  const f = await fixture();
  f.delegate.listModified = async () => [{ ...info, createdAt: "2026-09-01T00:00:00.000Z" }];
  await f.service.ensureCurrent(info, "idle");
  const inspect = vi.spyOn(f.delegate, "inspect");
  const write = vi.spyOn(f.delegate, "backupOne");
  expect(await f.service.finalize()).toMatchObject({ skippedCount: 1, successCount: 0 });
  expect(inspect).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

test("background checks reuse verified archives and exit backs up a newer revision", async () => {
  const f = await fixture();
  await f.service.ensureCurrent(info, "idle");
  const inspect = vi.spyOn(f.delegate, "inspect");
  await f.service.ensureCurrent(info, "idle");
  expect(inspect).not.toHaveBeenCalled();
  f.next();
  expect(await f.service.finalize()).toMatchObject({ successCount: 1, skippedCount: 0 });
  expect((await f.service.list()).some((entry) => entry.revision === 2)).toBe(true);
});

test("an unchanged revision with a replaced archive is fully checked and repaired", async () => {
  const f = await fixture();
  await f.service.runNow();
  const [entry] = await f.service.list();
  if (!entry) throw new Error("missing backup");
  const damaged = join(f.folder, entry.fileName);
  await writeFile(damaged, "damaged backup");
  const inspect = vi.spyOn(f.delegate, "inspect");
  expect(await f.service.ensureCurrent(info, "idle")).toMatchObject({ successCount: 1 });
  expect(inspect).toHaveBeenCalledWith(damaged);
  expect(await readFile(damaged, "utf8")).toBe("damaged backup");
  await f.service.shutdown();
});

function deferredCheck() {
  let enter!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { enter, release, started, waiting };
}

test.each(["fast exit", "exit without waiting", "shutdown"])(
  "%s detaches an unfinished read-only check without starting another write",
  async (mode) => {
    const f = await fixture();
    const gate = deferredCheck();
    const list = f.delegate.listModified;
    f.delegate.listModified = async () => {
      gate.enter();
      await gate.waiting;
      return list();
    };
    const write = vi.spyOn(f.delegate, "backupOne");
    if (mode === "fast exit") {
      await f.service.configure({
        enabled: true,
        folder: f.folder,
        intervalMinutes: 1,
        waitOnExit: false,
      });
    }
    const run = mode === "exit without waiting" ? f.service.finalize() : f.service.runNow();
    await gate.started;
    try {
      const closing =
        mode === "shutdown"
          ? f.service.shutdown()
          : mode === "fast exit"
            ? f.service.finalize()
            : run;
      if (mode === "exit without waiting") f.service.requestFinalizationCancel();
      const timeout = Symbol("still checking");
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          closing,
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(timeout), 150);
          }),
        ]);
        expect(result).not.toBe(timeout);
      } finally {
        clearTimeout(timer);
      }
      expect(write).not.toHaveBeenCalled();
    } finally {
      gate.release();
      await run;
      await f.service.shutdown();
    }
    expect(write).not.toHaveBeenCalled();
  },
);

test("repeated scheduled ticks queue at most one catch-up run behind a slow backup", async () => {
  const f = await fixture();
  const gate = deferredCheck();
  const { listModified, backupOne } = f.delegate;
  f.delegate.listModified = vi.fn(listModified);
  f.delegate.backupOne = vi.fn(async (source, target) => {
    gate.enter();
    await gate.waiting;
    await backupOne(source, target);
  });
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  await f.service.initialize();
  const active = f.service.runNow();
  await gate.started;
  try {
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const manual = f.service.runNow();
    gate.release();
    await Promise.all([active, manual]);
    expect(f.delegate.listModified).toHaveBeenCalledTimes(3);
    expect(f.delegate.backupOne).toHaveBeenCalledTimes(1);
  } finally {
    gate.release();
    await f.service.shutdown();
  }
});

test("shutdown stops scanning the initial backup list without waiting for a stalled archive", async () => {
  const f = await fixture();
  await mkdir(f.folder);
  await writeFile(
    join(
      f.folder,
      `PWB-AUTO-PAT-${info.documentId}-r1-10000000-0000-4000-8000-000000000003.patdoc`,
    ),
    JSON.stringify(info),
  );
  const gate = deferredCheck();
  const inspect = f.delegate.inspect;
  f.delegate.inspect = vi.fn(async (path) => {
    gate.enter();
    await gate.waiting;
    return inspect(path);
  });
  const startup = f.service.initialize();
  await gate.started;
  try {
    await f.service.shutdown();
    await startup;
    expect((await f.service.status()).nextBackupAt).toBeNull();
    expect(f.delegate.inspect).toHaveBeenCalledTimes(1);
  } finally {
    gate.release();
  }
});

test("startup and background checks do not write settings recovery files", async () => {
  const f = await fixture();
  const path = join(f.root, "settings.json");
  await mkdir(f.folder);
  await writeFile(
    path,
    JSON.stringify({
      ...DEFAULT_APP_SETTINGS,
      backup: { enabled: true, folder: f.folder, intervalMinutes: 1 },
    }),
  );
  const service = new BackupService({ settings: new SettingsService(path), delegate: f.delegate });
  try {
    await service.initialize();
    await service.runNow();
    expect(
      await service.list({ enabled: true, folder: f.folder, intervalMinutes: 1 }),
    ).toHaveLength(1);
    expect(await readdir(f.root)).not.toContain("settings.json.last-good");
  } finally {
    await service.shutdown();
  }
});

test("revalidates cached bytes periodically even if file metadata did not change", async () => {
  const f = await fixture();
  await f.service.runNow();
  const inspect = vi.spyOn(f.delegate, "inspect");
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61 * 60_000);
  try {
    expect(await f.service.ensureCurrent(info, "idle")).toMatchObject({ skippedCount: 1 });
    expect(inspect).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
    await f.service.shutdown();
  }
});

test("exit repairs a changed or missing verified backup", async () => {
  const f = await fixture();
  await f.service.ensureCurrent(info, "idle");
  const [entry] = await f.service.list();
  if (!entry) throw new Error("missing backup");
  await writeFile(join(f.folder, entry.fileName), "damaged");
  expect(await f.service.finalize()).toMatchObject({ successCount: 1 });
  const healthy = (await f.service.list()).find((item) => item.status === "healthy");
  if (!healthy) throw new Error("missing healthy backup");
  await unlink(join(f.folder, healthy.fileName));
  expect(await f.service.finalize()).toMatchObject({ successCount: 1 });
});

test("unavailable startup folder resumes scheduled backup once available", async () => {
  vi.useFakeTimers();
  const f = await fixture();
  try {
    await writeFile(f.folder, "unavailable");
    await f.service.initialize();
    expect((await f.service.status()).lastError).not.toBeNull();
    expect((await f.service.status()).nextBackupAt).not.toBeNull();
    await rename(f.folder, join(f.root, "blocker"));
    await mkdir(f.folder);
    await vi.advanceTimersByTimeAsync(60000);
    await vi.waitFor(async () => {
      expect((await f.service.list()).some((entry) => entry.status === "healthy")).toBe(true);
      expect((await f.service.status()).lastError).toBeNull();
    });
  } finally {
    await f.service.shutdown();
  }
});

test.each(["corrupt", "wrong-identity", "wrong-revision"])(
  "replaces %s baseline instead of reporting a false success",
  async (kind) => {
    const f = await fixture();
    await f.service.runNow();
    const file = (await readdir(f.folder))[0];
    if (!file) throw new Error("Missing backup fixture");
    const changed =
      kind === "corrupt"
        ? "corrupt"
        : JSON.stringify({
            ...info,
            ...(kind === "wrong-identity" ? { documentId: "other" } : { revision: 0 }),
          });
    await writeFile(join(f.folder, file), changed);
    const result = await f.service.finalize();
    expect(result).toMatchObject({
      successCount: 1,
      skippedCount: 0,
      failures: [],
      cancelled: false,
    });
    expect(await readFile(join(f.folder, file), "utf8")).toBe(changed);
    await f.service.shutdown();
  },
);

test("retention preserves externally named copies", async () => {
  const f = await fixture();
  await mkdir(f.folder);
  const external = "PWB-AUTO-user-retained.patdoc";
  await writeFile(join(f.folder, external), JSON.stringify({ ...info, revision: 0 }));
  expect((await f.service.list())[0]?.managed).toBe(false);
  for (let i = 0; i < 4; i++) {
    await f.service.runNow();
    f.next();
  }
  expect(await readdir(f.folder)).toContain(external);
  expect((await f.service.list()).filter((entry) => entry.managed)).toHaveLength(3);
  await f.service.shutdown();
});

test("failed replacement reports failure and retries without destroying damaged evidence", async () => {
  const f = await fixture();
  await f.service.runNow();
  const entry = (await f.service.list())[0];
  if (!entry) throw new Error("Missing backup fixture");
  await writeFile(join(f.folder, entry.fileName), "damaged");
  const write = f.delegate.backupOne;
  f.delegate.backupOne = async () => {
    throw new Error("disk full");
  };
  expect((await f.service.finalize()).failures).toHaveLength(1);
  expect((await f.service.status()).lastError).toContain("disk full");
  expect(await readFile(join(f.folder, entry.fileName), "utf8")).toBe("damaged");
  f.delegate.backupOne = write;
  expect((await f.service.finalize()).successCount).toBe(1);
  expect((await f.service.status()).lastError).toBeNull();
  await f.service.shutdown();
});

test("retention preserves generated names whose metadata no longer matches", async () => {
  const f = await fixture();
  await mkdir(f.folder);
  const external = `PWB-AUTO-PAT-${info.documentId}-r99-10000000-0000-4000-8000-000000000003.patdoc`;
  await writeFile(join(f.folder, external), JSON.stringify({ ...info, revision: 0 }));
  expect((await f.service.list())[0]?.managed).toBe(false);
  await expect(f.service.delete(external)).rejects.toThrow(/身份|自动备份/);
  for (let i = 0; i < 4; i++) {
    await f.service.runNow();
    f.next();
  }
  expect(await readdir(f.folder)).toContain(external);
  await f.service.shutdown();
});

test("listing tolerates a backup removed after directory enumeration", async () => {
  const f = await fixture();
  await mkdir(f.folder);
  await writeFile(join(f.folder, "a.patdoc"), JSON.stringify(info));
  await writeFile(join(f.folder, "b.patdoc"), JSON.stringify(info));
  const inspect = f.delegate.inspect;
  let first = true;
  f.delegate.inspect = async (path) => {
    if (first) {
      first = false;
      for (const name of await readdir(f.folder)) {
        if (join(f.folder, name) !== path) await unlink(join(f.folder, name));
      }
    }
    return await inspect(path);
  };
  await expect(f.service.list()).resolves.toHaveLength(1);
  await f.service.shutdown();
});

test("long storage errors remain readable through the backup IPC contracts", async () => {
  const f = await fixture();
  f.delegate.backupOne = async () => {
    throw new Error("disk error ".repeat(300));
  };
  expect(BackupRunResultSchema.safeParse(await f.service.finalize()).success).toBe(true);
  expect(BackupStatusSchema.safeParse(await f.service.status()).success).toBe(true);
  await f.service.shutdown();
});

test("next backup time follows the actual schedule rather than manual backup completion", async () => {
  vi.useFakeTimers();
  const f = await fixture();
  const start = Date.now();
  try {
    await f.service.initialize();
    expect((await f.service.status()).nextBackupAt).toBe(new Date(start + 5_000).toISOString());
    await vi.advanceTimersByTimeAsync(5_000);
    await f.service.finalize();
    expect((await f.service.status()).nextBackupAt).toBe(new Date(start + 60_000).toISOString());
    await vi.advanceTimersByTimeAsync(10_000);
    await f.service.runNow();
    expect((await f.service.status()).nextBackupAt).toBe(new Date(start + 60_000).toISOString());
  } finally {
    await f.service.shutdown();
  }
});

test.each(["queued", "listing"])("exit cancellation survives the %s phase", async (phase) => {
  const f = await fixture();
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const list = f.delegate.listModified;
  f.delegate.listModified = async () => {
    entered();
    await waiting;
    return list();
  };
  const write = vi.spyOn(f.delegate, "backupOne");
  const predecessor = phase === "queued" ? f.service.runNow() : undefined;
  const closing = f.service.finalize();
  await started;
  f.service.requestFinalizationCancel();
  release();
  await predecessor;
  expect(await closing).toMatchObject({ cancelled: true, successCount: 0 });
  expect(write).not.toHaveBeenCalled();
  // Cancellation must not leak into a subsequent retry.
  expect((await f.service.finalize()).cancelled).toBe(false);
  await f.service.shutdown();
});

test("exit cancellation finishes the current file without starting the next one", async () => {
  const f = await fixture();
  f.delegate.listModified = async () => [
    info,
    { ...info, documentId: "00000000-0000-4000-8000-000000000002" },
  ];
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writer = f.delegate.backupOne;
  f.delegate.backupOne = async (source, target) => {
    entered();
    await gate;
    await writer(source, target);
  };
  const closing = f.service.finalize();
  await started;
  f.service.requestFinalizationCancel();
  release();
  expect(await closing).toMatchObject({ cancelled: true, successCount: 1, failures: [] });
  expect(await f.service.list()).toEqual([
    expect.objectContaining({ status: "healthy", documentId: info.documentId }),
  ]);
  await f.service.shutdown();
});

test("settings cancellation always clears operation status", async () => {
  const f = await fixture();
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.delegate.backupOne = async (source, target) => {
    entered();
    await wait;
    await writeFile(target, JSON.stringify(source));
  };
  const run = f.service.finalize();
  await started;
  await f.service.configure({ enabled: false, folder: f.folder, intervalMinutes: 1 });
  release();
  expect((await run).cancelled).toBe(true);
  expect(f.service.operationStatus()).toMatchObject({ running: false, currentDisplayName: null });
  await f.service.shutdown();
});

test("targeted success retains other failures until those documents recover", async () => {
  const f = await fixture();
  const second = {
    ...info,
    documentId: "00000000-0000-4000-8000-000000000002",
    displayName: "失败测试",
  };
  f.delegate.listModified = async () => [info, second];
  const write = f.delegate.backupOne;
  f.delegate.backupOne = async (source, target) => {
    if (source.documentId === second.documentId) throw Error("broken");
    await write(source, target);
  };
  await f.service.runNow();
  await f.service.ensureCurrent(info, "idle");
  expect((await f.service.status()).lastRunFailureCount).toBe(1);
  expect((await f.service.status()).lastError).toContain("失败测试");
  f.delegate.backupOne = write;
  await f.service.ensureCurrent(second, "idle");
  expect((await f.service.status()).lastRunFailureCount).toBe(0);
  expect((await f.service.status()).lastError).toBeNull();
  await f.service.shutdown();
});

test("publishes the captured revision when editing advances during backup", async () => {
  const f = await fixture();
  const writer = f.delegate.backupOne;
  f.delegate.backupOne = async (source, path) => {
    f.next();
    await writer({ ...source, revision: 2 }, path);
  };
  await f.service.runNow();
  const entry = (await f.service.list())[0];
  expect(entry?.fileName).toContain("-r2-");
  expect(entry?.revision).toBe(2);
  expect((await f.service.finalize()).skippedCount).toBe(1);
  await f.service.shutdown();
});

test.each(["identity", "older"])(
  "rejects a readable archive with %s mismatch before publication",
  async (kind) => {
    const f = await fixture();
    f.delegate.backupOne = async (source, target) => {
      await writeFile(
        target,
        JSON.stringify({
          ...source,
          ...(kind === "identity" ? { documentId: "other" } : { revision: 0 }),
        }),
      );
    };
    const result = await f.service.finalize();
    expect(result.failures).toHaveLength(1);
    expect(await f.service.list()).toEqual([]);
    await f.service.shutdown();
  },
);

test("backup failures describe storage errors and remain retryable", async () => {
  const f = await fixture();
  const write = f.delegate.backupOne;
  f.delegate.backupOne = async () => {
    throw Object.assign(new Error("EIO: native copy /private/source"), { code: "EIO" });
  };
  try {
    const failed = await f.service.finalize();
    expect(failed.failures[0]?.message).toContain("备份存储设备不可用或读写失败");
    expect(failed.failures[0]?.message).toContain("连接");
    expect((await f.service.status()).lastError).not.toContain("/private/source");
    f.delegate.backupOne = write;
    expect(await f.service.finalize()).toMatchObject({ successCount: 1, failures: [] });
    expect((await f.service.status()).lastError).toBeNull();
  } finally {
    await f.service.shutdown();
  }
});
