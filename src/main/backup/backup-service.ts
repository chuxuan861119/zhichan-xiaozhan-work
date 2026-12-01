import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  stat,
  unlink,
  utimes,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { BrowserWindow } from "electron";
import type {
  BackupConfigureRequest,
  BackupDocumentType,
  BackupEntry,
  BackupMigrationReport,
  BackupOperationStatus,
  BackupRestoreResult,
  BackupRunResult,
  BackupSettings,
  BackupStatus,
  BackupTarget,
  BackupTrigger,
} from "../../shared/backup/model.js";
import { APPLICATION_NAME } from "../../shared/branding.js";
import type { AppSettings } from "../../shared/settings/model.js";
import { AppOperationError } from "../app-operation-error.js";
import { installNewFileWithoutClobber } from "../documents/file-service.js";
import { usesHarmonyPublicFileCopy } from "../platform/harmony-public-files.js";
import type { SettingsService } from "../settings/settings-service.js";
import { backupFileError } from "./backup-errors.js";
import {
  type BackupNameInfo,
  backupDocumentGroup,
  backupNameToken,
  backupRelativeName,
  managedBackupGroup,
  managedBackupIdentity,
  managedBackupRevision,
  managedBackupTime,
} from "./backup-naming.js";

export type DocumentModifiedInfo = BackupNameInfo & {
  documentType: "library_document" | "patent";
  documentId: string;
  displayName: string;
  modifiedAt: string;
  revision: number;
};

export type BackupInspection = {
  documentType: BackupDocumentType;
  documentId: string;
  displayName: string;
  revision: number;
  createdAt?: string | undefined;
};

export type BackupDelegate = {
  listModified(): Promise<DocumentModifiedInfo[]>;
  backupOne(info: DocumentModifiedInfo, targetPath: string): Promise<void | VerifiedBackupCapture>;
  inspect(filePath: string): Promise<BackupInspection>;
  restoreOne(filePath: string): Promise<BackupRestoreResult>;
};

export type VerifiedBackupCapture = { inspection: BackupInspection; sha256: string };

export type BackupServiceOptions = {
  beginBackgroundOperation?: () => () => void;
  settings: Pick<SettingsService, "read" | "update"> &
    Partial<Pick<SettingsService, "readReadOnly" | "status">>;
  delegate: BackupDelegate;
};

export type BackupConfigurationGuard = {
  assertAuthorized(): void;
  beforeSettingsWrite(current: AppSettings): void;
};
export type BackupRunGuard = {
  assertAuthorized(): void;
  beforeRun(current: AppSettings): void;
};

type HealthyBackupBaseline = {
  revision: number;
  filePath: string;
};

type BackupPublication = {
  name: string;
  captured: DocumentModifiedInfo;
  baseline: HealthyBackupBaseline;
  verifiedState?: string;
};

type BackupRun = {
  trigger: BackupTrigger;
  generation?: number;
  targets?: readonly BackupTarget[];
  guard?: BackupRunGuard;
  controller: AbortController;
  started: boolean;
};

type BackupInventory = Map<string, Set<string>>;
type VerifiedArchive = { state: string; inspected: BackupInspection; verifiedAt: number };
const MAX_CACHED_ARCHIVES = 10_000;
const MAX_STARTUP_ARCHIVE_PROBES = 3;
// A periodic full read also catches media corruption that does not alter stat fields.
const ARCHIVE_RECHECK_MS = 60 * 60_000;
const BACKUP_CHECK_CANCELLED = new Error("Backup check cancelled");

function readBeforeCancellation<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(BACKUP_CHECK_CANCELLED);
    signal.addEventListener("abort", cancel, { once: true });
    // The OS may still be completing this read. Its result cannot resume the
    // backup or start any writes once this promise has been cancelled.
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return read();
      })
      .then(
        (value) => {
          signal.removeEventListener("abort", cancel);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", cancel);
          reject(error);
        },
      );
  });
}

async function copyBackupExclusive(source: string, target: string): Promise<void> {
  if (usesHarmonyPublicFileCopy(target)) {
    await installNewFileWithoutClobber(source, target);
  } else {
    await copyFile(source, target, constants.COPYFILE_EXCL);
  }
}

function backupModifiedAt(path: string, fallback: Date): Date {
  return (usesHarmonyPublicFileCopy(path) ? managedBackupTime(path) : undefined) ?? fallback;
}

function backupFileName(folder: string, info: BackupNameInfo, time: Date, token?: string): string {
  return backupRelativeName(info, time, token, usesHarmonyPublicFileCopy(folder));
}

async function preserveBackupTimes(path: string, atime: Date, mtime: Date): Promise<void> {
  // Public storage rejects both utime and futime. The managed filename carries
  // the backup time used by the UI; other filesystems retain their exact times.
  if (usesHarmonyPublicFileCopy(path) && managedBackupTime(path)) return;
  await utimes(path, atime, mtime);
}

async function backupFileState(filePath: string): Promise<string> {
  const value = await lstat(filePath, { bigint: true });
  if (!value.isFile() || value.isSymbolicLink()) throw new Error("备份文件状态异常");
  return [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs].join(":");
}

export class BackupService {
  readonly #settings: BackupServiceOptions["settings"];
  readonly #delegate: BackupDelegate;

  #timerId: ReturnType<typeof setInterval> | undefined;
  #initialTimerId: ReturnType<typeof setTimeout> | undefined;
  #generation = 0;
  #runInFlight: Promise<BackupRunResult> | undefined;
  #queuedRuns = new Set<BackupRun>();
  #publishingFiles = new Set<string>();
  #scheduledSettings: BackupSettings | undefined;
  #suspended = false;
  #resumeSettings: BackupSettings | undefined;
  #lastAttemptAt: string | null = null;
  #lastBackupAt: string | null = null;
  #nextBackupAt: string | null = null;
  #lastRunSuccessCount = 0;
  #lastRunFailureCount = 0;
  #lastError: string | null = null;
  #pendingFailures = new Map<string, string>();
  #configuring = false;
  #configurationDone: Promise<void> | undefined;
  #shuttingDown = false;
  #initialization = new AbortController();
  #initializationDone: Promise<void> | undefined;
  #exitDrain: Promise<BackupRunResult> | undefined;
  #targetRuns = new Map<string, { again: boolean; promise: Promise<BackupRunResult> }>();
  #lastBackupPerDoc = new Map<string, HealthyBackupBaseline>();
  #verifiedArchives = new Map<string, VerifiedArchive>();
  #operationStatus: BackupOperationStatus = {
    running: false,
    trigger: null,
    totalCount: 0,
    completedCount: 0,
    currentDisplayName: null,
    cancelRequested: false,
  };

  readonly beginBackgroundOperation: (() => () => void) | undefined;
  constructor(options: BackupServiceOptions) {
    this.beginBackgroundOperation = options.beginBackgroundOperation;
    this.#settings = options.settings;
    this.#delegate = options.delegate;
  }

  async status(settings?: BackupSettings): Promise<BackupStatus> {
    const bs = settings ?? (await this.#settings.read()).backup;
    const settingsWarning = this.#settings.status?.().message ?? null;
    return {
      enabled: bs.enabled,
      folder: bs.folder,
      intervalMinutes: bs.intervalMinutes,
      lastAttemptAt: this.#lastAttemptAt,
      lastBackupAt: this.#lastBackupAt,
      nextBackupAt: this.#nextBackupAt,
      lastRunSuccessCount: this.#lastRunSuccessCount,
      lastRunFailureCount: this.#lastRunFailureCount,
      lastError: (this.#lastError ?? settingsWarning)?.slice(0, 2_000) || null,
    };
  }

  initialize(): Promise<void> {
    this.#initializationDone ??= this.#initialize();
    return this.#initializationDone;
  }

  async #initialize(): Promise<void> {
    const signal = this.#initialization.signal;
    const generation = this.#generation;
    let appSettings: Awaited<ReturnType<BackupServiceOptions["settings"]["read"]>>;
    try {
      appSettings = await this.#readSettingsForCheck(signal);
    } catch (error) {
      if (!signal.aborted) this.#recordRunFailure(error);
      return;
    }
    const settings = appSettings.backup;
    if (signal.aborted || generation !== this.#generation || !settings.folder) return;
    // Startup is read-only. Configuration probes writability when applying
    // settings; a scheduled write can recreate a missing backup directory.
    try {
      if (generation === this.#generation && !signal.aborted)
        await this.#hydrateLatestHealthyBackup(settings, signal);
    } catch (error) {
      if (!signal.aborted && generation === this.#generation) this.#recordRunFailure(error);
    }
    if (!signal.aborted && generation === this.#generation && settings.enabled)
      this.start(settings);
  }

  #readSettingsForCheck(signal: AbortSignal): Promise<AppSettings> {
    signal.throwIfAborted();
    const readOnly = this.#settings.readReadOnly?.bind(this.#settings);
    // read() can migrate settings or write a recovery copy. Never detach it.
    return readOnly ? readBeforeCancellation(signal, readOnly) : this.#settings.read();
  }

  async configure(
    request: BackupConfigureRequest,
    guard?: BackupConfigurationGuard,
  ): Promise<undefined | BackupMigrationReport> {
    guard?.assertAuthorized();
    if (this.#configuring || this.#suspended || this.#shuttingDown)
      throw new Error("备份正在处理，请稍后重试");
    this.#configuring = true;
    let finishConfiguration!: () => void;
    this.#configurationDone = new Promise<void>((resolve) => {
      finishConfiguration = resolve;
    });
    let resume: (() => Promise<void>) | undefined;
    try {
      const previous = (await this.#settings.read()).backup;
      const { migrateExisting, expectedSourceFolder, ...settings } = request;
      if (expectedSourceFolder !== undefined && expectedSourceFolder !== previous.folder) {
        throw new Error("备份位置已发生变化，请重新选择");
      }
      if (settings.folder === previous.folder) {
        await this.#applySettings(settings, guard);
        return;
      }
      resume = await this.suspend();
      let migration: Awaited<ReturnType<BackupService["prepareFolderMigration"]>> | undefined;
      if (migrateExisting && previous.folder && settings.folder) {
        migration = await this.prepareFolderMigration(previous.folder, settings.folder, guard);
      }
      await this.#applySettings(settings, guard);
      if (!migration) return;
      let retainedSourceCount = 0;
      // The settings commit is the boundary: cleanup failures must not switch back
      // to a source folder that may already have been partially cleaned up.
      for (const entry of migration.entries) {
        try {
          const source = await this.#safePath(previous.folder as string, entry.name);
          const target = await this.#safePath(settings.folder as string, entry.targetName);
          if (
            (await this.#fileHash(source)) !== entry.hash ||
            (await this.#fileHash(target)) !== entry.hash
          ) {
            throw new Error("备份在迁移过程中发生变化");
          }
          guard?.assertAuthorized();
          await unlink(source);
        } catch {
          retainedSourceCount += 1;
        }
      }
      return {
        migratedCount: migration.entries.length,
        skippedCount: migration.skippedCount,
        retainedSourceCount,
      };
    } finally {
      try {
        await resume?.();
      } finally {
        this.#configuring = false;
        this.#configurationDone = undefined;
        finishConfiguration();
      }
    }
  }

  async #applySettings(settings: BackupSettings, guard?: BackupConfigurationGuard): Promise<void> {
    const previousSettings = (await this.#settings.read()).backup;
    guard?.assertAuthorized();
    if (settings.enabled && !settings.folder) {
      throw new Error("启用定时备份前必须选择备份文件夹");
    }
    if (settings.enabled && settings.folder) {
      await this.#ensureWritableFolder(settings.folder);
    }
    await this.#settings.update(
      { backup: settings } as Parameters<SettingsService["update"]>[0],
      guard?.beforeSettingsWrite,
    );
    this.stop();
    if (previousSettings.folder !== settings.folder) {
      this.#lastAttemptAt = null;
      this.#lastBackupAt = null;
      this.#lastRunSuccessCount = 0;
      this.#lastRunFailureCount = 0;
      this.#lastError = null;
      this.#lastBackupPerDoc.clear();
      this.#verifiedArchives.clear();
      this.#pendingFailures.clear();
      if (settings.folder) {
        try {
          await this.#hydrateLatestHealthyBackup(settings);
        } catch (error) {
          this.#recordRunFailure(error);
        }
      }
    }
    if (settings.enabled && settings.folder) this.start(settings);
  }

  async runNow(): Promise<void> {
    if (this.#suspended || this.#shuttingDown) {
      throw new AppOperationError({ code: "OPERATION_IN_PROGRESS", message: "normalized" });
    }
    await this.#enqueueBackup({ trigger: "manual" });
  }

  async runGuarded(guard: BackupRunGuard): Promise<BackupRunResult> {
    guard.assertAuthorized();
    if (this.#suspended || this.#configuring || this.#shuttingDown)
      throw new AppOperationError({ code: "OPERATION_IN_PROGRESS", message: "normalized" });
    return this.#enqueueBackup({ trigger: "manual", guard });
  }

  async ensureCurrent(
    target: BackupTarget,
    trigger: Extract<BackupTrigger, "idle" | "patent-close">,
  ): Promise<BackupRunResult> {
    if (this.#suspended || this.#shuttingDown) {
      throw new AppOperationError({ code: "OPERATION_IN_PROGRESS", message: "normalized" });
    }
    const key = `${target.documentType}:${target.documentId}`;
    const existing = this.#targetRuns.get(key);
    if (existing) {
      existing.again = true;
      return existing.promise;
    }
    const run = { again: false, promise: Promise.resolve(undefined as unknown as BackupRunResult) };
    run.promise = (async () => {
      let result: BackupRunResult;
      do {
        run.again = false;
        result = await this.#enqueueBackup({ trigger, targets: [target] });
      } while (run.again && !this.#exitDrain && !this.#shuttingDown && !this.#suspended);
      return result;
    })().finally(() => {
      if (this.#targetRuns.get(key) === run) this.#targetRuns.delete(key);
    });
    this.#targetRuns.set(key, run);
    return run.promise;
  }

  async finalize(): Promise<BackupRunResult> {
    if (this.#suspended) {
      throw new AppOperationError({ code: "OPERATION_IN_PROGRESS", message: "normalized" });
    }
    if (this.#exitDrain) return this.#exitDrain;
    const settings = (await this.#settings.read()).backup;
    if (settings.waitOnExit) return await this.#enqueueBackup({ trigger: "application-close" });
    // The library's persisted revisions and the managed PATDOC revisions are the
    // durable pending-work record. Startup reconciles them, including after a crash.
    // Fast exit never starts a full-library scan or a new archive.
    if (this.#timerId !== undefined) clearInterval(this.#timerId);
    if (this.#initialTimerId !== undefined) clearTimeout(this.#initialTimerId);
    this.#timerId = undefined;
    this.#initialTimerId = undefined;
    this.#nextBackupAt = null;
    this.#cancelQueuedRuns();
    const operation = (async (): Promise<BackupRunResult> => {
      await this.#runInFlight?.catch(() => undefined);
      return {
        trigger: "application-close",
        attemptedCount: 0,
        successCount: 0,
        skippedCount: 0,
        failures: [],
        cancelled: false,
        completedAt: new Date().toISOString(),
      };
    })();
    this.#exitDrain = operation;
    try {
      return await operation;
    } finally {
      this.#exitDrain = undefined;
      // A cancelled application close must leave ordinary background protection active.
      this.start(settings);
    }
  }

  operationStatus(): BackupOperationStatus {
    return structuredClone(this.#operationStatus);
  }

  requestFinalizationCancel(): void {
    if (![...this.#queuedRuns].some((run) => run.trigger === "application-close")) return;
    // An exit backup can be waiting behind an idle/scheduled backup. Stop that
    // queue at its next safe file boundary too, rather than losing the request.
    this.#cancelQueuedRuns();
    if (this.#operationStatus.running)
      this.#operationStatus = { ...this.#operationStatus, cancelRequested: true };
  }

  #cancelQueuedRuns(): void {
    for (const run of this.#queuedRuns) run.controller.abort(BACKUP_CHECK_CANCELLED);
  }

  start(settings: BackupSettings): void {
    if (this.#suspended) {
      this.#resumeSettings =
        settings.enabled && settings.folder ? structuredClone(settings) : undefined;
      return;
    }
    this.#startScheduling(settings);
  }

  #startScheduling(settings: BackupSettings): void {
    if (this.#shuttingDown) return;
    if (this.#timerId !== undefined || this.#initialTimerId !== undefined) return;
    if (!settings.enabled || !settings.folder) return;

    // A healthy backup baseline is reconstructed from actual PATDOC files at startup.
    // Keep it across schedule restarts so closing the app never causes duplicate writes.
    this.#scheduledSettings = structuredClone(settings);
    const generation = ++this.#generation;
    const intervalMs = settings.intervalMinutes * 60_000;
    const firstIntervalAt = Date.now() + intervalMs;
    const run = (initial = false) => {
      if (generation !== this.#generation) return;
      this.#nextBackupAt = new Date(
        initial ? firstIntervalAt : Date.now() + intervalMs,
      ).toISOString();
      if (
        [...this.#queuedRuns].some(
          (entry) =>
            entry.trigger === "scheduled" &&
            entry.generation === generation &&
            !entry.started &&
            !entry.controller.signal.aborted,
        )
      )
        return;
      void this.#enqueueBackup({ trigger: "scheduled", generation }).catch((error: unknown) => {
        if (generation === this.#generation) this.#recordRunFailure(error);
      });
    };

    this.#nextBackupAt = new Date(Date.now() + 5_000).toISOString();
    this.#timerId = setInterval(run, intervalMs);
    this.#initialTimerId = setTimeout(() => {
      this.#initialTimerId = undefined;
      run(true);
    }, 5_000);
  }

  stop(): void {
    if (this.#suspended) this.#resumeSettings = undefined;
    this.#stopScheduling();
  }

  #stopScheduling(): void {
    ++this.#generation;
    if (this.#timerId !== undefined) {
      clearInterval(this.#timerId);
      this.#timerId = undefined;
    }
    if (this.#initialTimerId !== undefined) {
      clearTimeout(this.#initialTimerId);
      this.#initialTimerId = undefined;
    }
    this.#nextBackupAt = null;
    this.#scheduledSettings = undefined;
  }

  async shutdown(): Promise<void> {
    this.#shuttingDown = true;
    this.#initialization.abort(BACKUP_CHECK_CANCELLED);
    this.stop();
    this.#cancelQueuedRuns();
    await this.#configurationDone;
    await this.#initializationDone;
    await this.#runInFlight?.catch(() => undefined);
    this.stop();
  }

  async suspend(): Promise<() => Promise<void>> {
    this.#suspended = true;
    this.#resumeSettings = this.#scheduledSettings
      ? structuredClone(this.#scheduledSettings)
      : undefined;
    this.#stopScheduling();

    let resumed = false;
    const resume = async () => {
      if (resumed) return;
      resumed = true;
      const settings = this.#resumeSettings;
      this.#resumeSettings = undefined;
      this.#suspended = false;
      if (settings) this.#startScheduling(settings);
    };
    try {
      await this.#runInFlight;
    } catch (error) {
      await resume();
      throw error;
    }
    return resume;
  }

  async list(settings?: BackupSettings): Promise<BackupEntry[]> {
    const folder = (settings ?? (await this.#settings.read()).backup).folder;
    return folder ? this.#listEntries(folder) : [];
  }

  async listOverview(): Promise<BackupEntry[]> {
    const folder = (await this.#settings.read()).backup.folder;
    return folder ? this.#listEntries(folder, undefined, true) : [];
  }

  async inspectEntry(fileName: string): Promise<BackupEntry | null> {
    const folder = (await this.#settings.read()).backup.folder;
    return folder ? this.#readListEntry(folder, fileName, false) : null;
  }

  async #listEntries(
    folder: string,
    signal?: AbortSignal,
    overview = false,
  ): Promise<BackupEntry[]> {
    const entries: BackupEntry[] = [];
    for (const name of await this.#backupFiles(folder, signal)) {
      const entry = await this.#readListEntry(folder, name, overview, signal);
      if (entry) entries.push(entry);
    }
    return entries.sort((a, b) => b.backedUpAt.localeCompare(a.backedUpAt));
  }

  async #readListEntry(
    folder: string,
    name: string,
    overview: boolean,
    signal?: AbortSignal,
  ): Promise<BackupEntry | null> {
    const read = <T>(operation: () => Promise<T>) =>
      signal ? readBeforeCancellation(signal, operation) : operation();

    let path: string;
    try {
      path = await read(() => this.#safePath(folder, name));
    } catch (error) {
      if (error === BACKUP_CHECK_CANCELLED) throw error;
      return null;
    }
    if (this.#publishingFiles.has(path)) return null;
    let fileStat: Awaited<ReturnType<typeof stat>>;
    try {
      fileStat = await read(() => stat(path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const base = {
      fileName: name,
      displayName: name.replace(/\.patdoc$/, ""),
      documentType: null,
      documentId: null,
      revision: null,
      sizeBytes: fileStat.size,
      backedUpAt: backupModifiedAt(path, fileStat.mtime).toISOString(),
      errorMessage: null,
    };
    try {
      const archive = overview
        ? await this.#readCachedArchive(path, signal)
        : await this.#inspectArchive(path, true, signal);
      if (!archive) return { ...base, managed: false, status: "unchecked" };
      const { inspected } = archive;
      return {
        ...base,
        displayName: inspected.displayName,
        documentType: inspected.documentType,
        documentId: inspected.documentId,
        revision: inspected.revision,
        managed: managedBackupIdentity(name, inspected),
        status: "healthy",
      };
    } catch (error) {
      if (error === BACKUP_CHECK_CANCELLED) throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      if (overview) return { ...base, managed: false, status: "unchecked" };
      return {
        ...base,
        managed: this.#isManagedBackupFile(name),
        status: "damaged",
        errorMessage: this.#errorMessage(error),
      };
    }
  }

  async restore(fileName: string): Promise<BackupRestoreResult> {
    if (this.#configuring) throw new Error("正在切换备份位置，请稍后重试");
    const appSettings = await this.#settings.read();
    if (!appSettings.backup.folder) throw new Error("备份文件夹未设置");

    const filePath = await this.#safePath(appSettings.backup.folder, fileName);
    if (this.#publishingFiles.has(filePath)) throw new Error("备份仍在写入，请稍后重试");

    // The .patdoc payload is the source of truth for its document type. Never infer
    // it from a user-controlled display name in the backup file name.
    return await this.#delegate.restoreOne(filePath);
  }

  async describe(
    fileName: string,
    settings: BackupSettings,
  ): Promise<{ fileName: string; state: string }> {
    if (!settings.folder) throw new Error("备份文件夹未设置");
    const filePath = await this.#safePath(settings.folder, fileName);
    return {
      fileName,
      state: createHash("sha256")
        .update(`${filePath}\0${await backupFileState(filePath)}`)
        .digest("hex"),
    };
  }

  async capture(
    fileName: string,
    settings: BackupSettings,
  ): Promise<{ bytes: Uint8Array; state: string }> {
    if (!settings.folder || this.#configuring) throw new Error("备份位置不可用或正在切换");
    const filePath = await this.#safePath(settings.folder, fileName);
    if (this.#publishingFiles.has(filePath)) throw new Error("备份仍在写入");
    const before = await backupFileState(filePath);
    const handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const value = await handle.stat({ bigint: true });
      const opened = `${value.dev}:${value.ino}:${value.size}:${value.mtimeNs}:${value.ctimeNs}`;
      if (!value.isFile() || opened !== before || value.size > 256n * 1024n * 1024n)
        throw new Error("备份文件已变化或超过 256 MiB");
      const bytes = await handle.readFile();
      if (
        bytes.byteLength > 256 * 1024 * 1024 ||
        (await backupFileState(await this.#safePath(settings.folder, fileName))) !== before
      )
        throw new Error("读取期间备份文件已变化");
      return { bytes, state: createHash("sha256").update(`${filePath}\0${before}`).digest("hex") };
    } finally {
      await handle.close();
    }
  }

  async delete(fileName: string, beforeDelete?: (state: string) => void): Promise<void> {
    if (this.#configuring) throw new Error("正在切换备份位置，请稍后重试");
    if (!this.#isManagedBackupFile(fileName)) {
      throw new Error(`只能删除${APPLICATION_NAME}创建的自动备份`);
    }
    const appSettings = await this.#settings.read();
    if (!appSettings.backup.folder) throw new Error("备份文件夹未设置");

    const filePath = await this.#safePath(appSettings.backup.folder, fileName);
    if (this.#publishingFiles.has(filePath)) throw new Error("备份仍在写入，请稍后重试");
    const inspected = await this.#delegate.inspect(filePath).catch(() => null);
    if (inspected && !managedBackupIdentity(fileName, inspected)) {
      throw new Error("备份文件身份与文件名不一致，不能作为自动备份删除");
    }
    const state = createHash("sha256")
      .update(`${filePath}\0${await backupFileState(filePath)}`)
      .digest("hex");
    beforeDelete?.(state);
    await unlink(filePath);
  }

  async selectFolder(ownerWindow: BrowserWindow): Promise<string | null> {
    const { dialog } = await import("electron");
    const result = await dialog.showOpenDialog(ownerWindow, {
      properties: ["openDirectory", "createDirectory"],
      title: "选择备份文件夹",
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0] ?? null;
  }

  #enqueueBackup(input: {
    trigger: BackupTrigger;
    generation?: number;
    targets?: readonly BackupTarget[];
    guard?: BackupRunGuard;
  }): Promise<BackupRunResult> {
    if (this.#exitDrain) return this.#exitDrain;
    const state = { ...input, controller: new AbortController(), started: false };
    this.#queuedRuns.add(state);
    const previous = this.#runInFlight ?? Promise.resolve(undefined as never);
    const run = previous
      .catch(() => undefined as never)
      .then(async () => {
        if (state.controller.signal.aborted) return this.#stoppedResult(state.trigger);
        state.started = true;
        const release = this.beginBackgroundOperation?.();
        try {
          return await this.#runBackupOnce(state);
        } catch (error) {
          if (error === BACKUP_CHECK_CANCELLED) return this.#stoppedResult(state.trigger);
          throw error;
        } finally {
          release?.();
          // Runs are serialized: this cleanup cannot reset a newer operation.
          this.#operationStatus = {
            running: false,
            trigger: null,
            totalCount: 0,
            completedCount: 0,
            currentDisplayName: null,
            cancelRequested: false,
          };
        }
      });
    const inFlight = run.finally(() => {
      this.#queuedRuns.delete(state);
      if (this.#runInFlight === inFlight) this.#runInFlight = undefined;
    });
    this.#runInFlight = inFlight;
    return inFlight;
  }

  #stoppedResult(trigger: BackupTrigger, cancelled = true): BackupRunResult {
    return {
      trigger,
      attemptedCount: 0,
      successCount: 0,
      skippedCount: 0,
      failures: [],
      cancelled,
      completedAt: new Date().toISOString(),
    };
  }

  async #runBackupOnce(input: BackupRun): Promise<BackupRunResult> {
    const generation = input.generation ?? this.#generation;
    const completedAt = () => new Date().toISOString();
    const emptyResult = (cancelled = false) => this.#stoppedResult(input.trigger, cancelled);
    const signal = input.controller.signal;
    const read = <T>(operation: () => Promise<T>) => readBeforeCancellation(signal, operation);
    if (generation !== this.#generation || signal.aborted) return emptyResult(true);
    const appSettings = await this.#readSettingsForCheck(signal);
    signal.throwIfAborted();
    input.guard?.beforeRun(appSettings);
    if (
      generation !== this.#generation ||
      !appSettings.backup.enabled ||
      !appSettings.backup.folder
    ) {
      return emptyResult();
    }

    this.#lastAttemptAt = new Date().toISOString();
    let successCount = 0;
    let failureCount = 0;
    let skippedCount = 0;
    const failures: BackupRunResult["failures"] = [];
    const folder = appSettings.backup.folder;
    let inventoryPromise: Promise<BackupInventory> | undefined;
    const inventory = () => (inventoryPromise ??= this.#inventory(folder, signal));
    const result = (cancelled: boolean): BackupRunResult => ({
      trigger: input.trigger,
      attemptedCount: successCount + failureCount,
      successCount,
      skippedCount,
      failures,
      cancelled,
      completedAt: completedAt(),
    });

    let modified: DocumentModifiedInfo[];
    try {
      modified = await read(() => this.#delegate.listModified());
    } catch (error) {
      if (error === BACKUP_CHECK_CANCELLED) throw error;
      this.#recordRunFailure(error);
      throw error;
    }
    const targets = input.targets
      ? new Set(input.targets.map((target) => `${target.documentType}:${target.documentId}`))
      : undefined;
    const selected = targets
      ? modified.filter((info) => targets.has(`${info.documentType}:${info.documentId}`))
      : modified;
    if (generation !== this.#generation || signal.aborted) return emptyResult(true);
    const activeKeys = new Set(modified.map((info) => `${info.documentType}:${info.documentId}`));
    for (const key of this.#pendingFailures.keys()) {
      if (!activeKeys.has(key)) this.#pendingFailures.delete(key);
    }
    this.#operationStatus = {
      running: true,
      trigger: input.trigger,
      totalCount: selected.length,
      completedCount: 0,
      currentDisplayName: null,
      cancelRequested: false,
    };
    for (const info of selected) {
      input.guard?.assertAuthorized();
      if (generation !== this.#generation) return emptyResult(true);
      if (signal.aborted) return result(true);
      const key = `${info.documentType}:${info.documentId}`;
      let healthyBaseline = false;
      let published = false;
      try {
        healthyBaseline =
          (await this.#hasHealthyBaseline(key, info.revision, signal)) ||
          (await this.#reuseAvailableRevision(info, folder, inventory, signal));
        if (generation !== this.#generation) return emptyResult(true);
        signal.throwIfAborted();
        if (healthyBaseline) {
          if (input.trigger !== "application-close") {
            await this.#organizeManagedBackups(info, folder, inventory, input);
          }
          skippedCount += 1;
        } else {
          // From the first write through final verification, finish this file
          // even if the caller asks to stop. Checks outside this section can detach.
          this.#operationStatus.currentDisplayName = info.displayName;
          let archive: Awaited<ReturnType<BackupService["writeBackup"]>>;
          try {
            archive = await this.writeBackup(info, folder, input.guard);
          } finally {
            this.#operationStatus.currentDisplayName = null;
          }
          if (generation !== this.#generation) return emptyResult(true);
          this.#lastBackupPerDoc.set(key, archive.baseline);
          published = true;
          if (!signal.aborted) {
            const files = await inventory();
            this.#addToInventory(files, archive.name);
            await this.#organizeManagedBackups(archive.captured, folder, inventory, input);
            await this.#pruneManagedBackups(archive.captured, folder, files, input, archive);
          }
          successCount += 1;
        }
        if (generation !== this.#generation) return emptyResult(true);
        this.#pendingFailures.delete(key);
      } catch (error) {
        if (generation !== this.#generation) return emptyResult(true);
        if (error === BACKUP_CHECK_CANCELLED) {
          if (published) {
            this.#pendingFailures.delete(key);
            successCount += 1;
          }
          return result(true);
        }
        failureCount += 1;
        const detail = this.#errorMessage(error);
        const message = (
          healthyBaseline
            ? `备份整理失败，原文件已保留：${detail}`
            : `《${info.displayName}》备份失败：${detail}`
        ).slice(0, 2_000);
        this.#pendingFailures.set(key, message);
        failures.push({
          target: { documentType: info.documentType, documentId: info.documentId },
          displayName: info.displayName,
          message: healthyBaseline ? message : detail,
        });
      }
      this.#operationStatus = {
        ...this.#operationStatus,
        completedCount: this.#operationStatus.completedCount + 1,
        currentDisplayName: null,
      };
    }

    if (generation !== this.#generation) return emptyResult(true);
    this.#lastRunSuccessCount = successCount;
    this.#lastRunFailureCount = this.#pendingFailures.size;
    this.#lastError = [...this.#pendingFailures.values()].at(-1) ?? null;
    if (successCount > 0) this.#lastBackupAt = this.#lastAttemptAt;
    this.#operationStatus = {
      running: false,
      trigger: null,
      totalCount: 0,
      completedCount: 0,
      currentDisplayName: null,
      cancelRequested: false,
    };
    return result(signal.aborted);
  }

  private async writeBackup(
    info: DocumentModifiedInfo,
    folder: string,
    guard?: BackupRunGuard,
  ): Promise<BackupPublication> {
    const backupTime = new Date();
    const fileName = backupFileName(folder, info, backupTime);
    const partialPath = `${join(folder, fileName)}.partial-${randomUUID()}`;
    let hasPartial = false;
    try {
      guard?.assertAuthorized();
      await mkdir(folder, { recursive: true });
      await this.#safePath(folder, fileName, true);
      hasPartial = true;
      const proof = await this.#delegate.backupOne(info, partialPath);
      const inspected = proof?.inspection ?? (await this.#delegate.inspect(partialPath));
      if (
        inspected.documentType !== info.documentType ||
        inspected.documentId !== info.documentId ||
        !Number.isSafeInteger(inspected.revision) ||
        inspected.revision < info.revision
      )
        throw new Error("备份内容与待备份文档不一致，未发布文件，请重试。");
      // Editing may advance between listing and capturing the archive.
      const captured = {
        ...info,
        revision: inspected.revision,
        displayName: inspected.displayName,
      };
      const {
        path: finalPath,
        name,
        verifiedState,
      } = await this.#publishExclusive(
        partialPath,
        folder,
        backupFileName(folder, captured, backupTime),
        captured,
        backupTime,
        guard,
        proof?.sha256,
      );
      if (!verifiedState) await preserveBackupTimes(finalPath, backupTime, backupTime);
      await unlink(partialPath);
      hasPartial = false;
      const verified = verifiedState
        ? this.#cacheArchive(finalPath, verifiedState, inspected)
        : await this.#inspectArchive(finalPath, true);
      if (
        verified.inspected.documentType !== captured.documentType ||
        verified.inspected.documentId !== captured.documentId ||
        verified.inspected.revision !== captured.revision ||
        !managedBackupIdentity(name, verified.inspected)
      ) {
        throw new Error("备份发布后校验失败，请重试。");
      }
      return {
        name,
        captured,
        baseline: { revision: captured.revision, filePath: finalPath },
        ...(verifiedState ? { verifiedState } : {}),
      };
    } catch (error) {
      if (hasPartial) await unlink(partialPath).catch(() => undefined);
      throw error;
    }
  }

  async #ensureWritableFolder(folder: string): Promise<void> {
    await mkdir(folder, { recursive: true });
    const probePath = join(folder, `.pwb-write-probe-${randomUUID()}`);
    const handle = await open(probePath, "wx");
    try {
      await handle.writeFile("ok");
      await handle.sync();
    } finally {
      await handle.close();
      await unlink(probePath).catch(() => undefined);
    }
  }

  #recordRunFailure(error: unknown): void {
    this.#lastAttemptAt = new Date().toISOString();
    this.#lastRunSuccessCount = 0;
    this.#lastRunFailureCount = 1;
    this.#lastError = this.#errorMessage(error);
  }

  async #inspectArchive(
    path: string,
    fresh: boolean,
    signal?: AbortSignal,
  ): Promise<VerifiedArchive> {
    const read = <T>(operation: () => Promise<T>) =>
      signal ? readBeforeCancellation(signal, operation) : operation();
    const state = await read(() => backupFileState(path));
    const cached = fresh ? undefined : this.#cachedArchive(path, state);
    if (cached) return cached;
    this.#verifiedArchives.delete(path);
    const inspected = await read(() => this.#delegate.inspect(path));
    if ((await read(() => backupFileState(path))) !== state) {
      throw new Error("校验期间备份文件已变化");
    }
    signal?.throwIfAborted();
    return this.#cacheArchive(path, state, inspected);
  }

  #cachedArchive(path: string, state: string): VerifiedArchive | undefined {
    const cached = this.#verifiedArchives.get(path);
    const age = cached ? Date.now() - cached.verifiedAt : Infinity;
    return cached?.state === state && age >= 0 && age < ARCHIVE_RECHECK_MS ? cached : undefined;
  }

  async #readCachedArchive(
    path: string,
    signal?: AbortSignal,
  ): Promise<VerifiedArchive | undefined> {
    if (!this.#verifiedArchives.has(path)) return undefined;
    const state = await (signal
      ? readBeforeCancellation(signal, () => backupFileState(path))
      : backupFileState(path));
    return this.#cachedArchive(path, state);
  }

  #cacheArchive(path: string, state: string, inspected: BackupInspection): VerifiedArchive {
    const verified = { state, inspected, verifiedAt: Date.now() };
    if (this.#verifiedArchives.size >= MAX_CACHED_ARCHIVES) {
      const oldest = this.#verifiedArchives.keys().next();
      if (!oldest.done) this.#verifiedArchives.delete(oldest.value);
    }
    this.#verifiedArchives.set(path, verified);
    return verified;
  }

  async #hasHealthyBaseline(key: string, revision: number, signal: AbortSignal): Promise<boolean> {
    const baseline = this.#lastBackupPerDoc.get(key);
    if (!baseline || baseline.revision !== revision) return false;
    try {
      const { inspected } = await this.#inspectArchive(baseline.filePath, false, signal);
      if (
        `${inspected.documentType}:${inspected.documentId}` === key &&
        inspected.revision === revision
      ) {
        return true;
      }
    } catch (error) {
      if (error === BACKUP_CHECK_CANCELLED) throw error;
      // A present file is not necessarily a usable backup.
    }
    this.#lastBackupPerDoc.delete(key);
    return false;
  }

  async #hydrateLatestHealthyBackup(settings: BackupSettings, signal?: AbortSignal): Promise<void> {
    const { folder } = settings;
    if (!folder) return;
    const generation = this.#generation;
    const root = await (signal
      ? readBeforeCancellation(signal, () => realpath(folder))
      : realpath(folder));
    const candidates = await this.#listEntries(root, signal, true);
    if (generation !== this.#generation || signal?.aborted) return;
    let probes = 0;
    for (const candidate of candidates) {
      if (!this.#isManagedBackupFile(candidate.fileName)) continue;
      let entry: BackupEntry | null = candidate;
      if (candidate.status === "unchecked") {
        if (probes++ >= MAX_STARTUP_ARCHIVE_PROBES) continue;
        entry = await this.#readListEntry(root, candidate.fileName, false, signal);
      }
      if (generation !== this.#generation || signal?.aborted) return;
      if (
        !entry?.managed ||
        entry.status !== "healthy" ||
        entry.documentType === null ||
        entry.documentId === null ||
        entry.revision === null
      )
        continue;
      const key = `${entry.documentType}:${entry.documentId}`;
      const current = this.#lastBackupPerDoc.get(key);
      if (!current || entry.revision > current.revision) {
        this.#lastBackupPerDoc.set(key, {
          revision: entry.revision,
          filePath: join(root, entry.fileName),
        });
      }
      if (!this.#lastBackupAt || entry.backedUpAt > this.#lastBackupAt)
        this.#lastBackupAt = entry.backedUpAt;
      break;
    }
  }

  async #reuseAvailableRevision(
    info: DocumentModifiedInfo,
    folder: string,
    inventory: () => Promise<BackupInventory>,
    signal: AbortSignal,
  ): Promise<boolean> {
    const grouped = await inventory();
    for (const name of grouped.get(backupDocumentGroup(info)) ?? []) {
      if (!managedBackupIdentity(name, info)) continue;
      try {
        const path = await readBeforeCancellation(signal, () => this.#safePath(folder, name));
        if (this.#publishingFiles.has(path)) continue;
        const { inspected } = await this.#inspectArchive(path, false, signal);
        if (
          inspected.documentId !== info.documentId ||
          inspected.documentType !== info.documentType ||
          inspected.revision !== info.revision
        )
          continue;
        this.#lastBackupPerDoc.set(`${info.documentType}:${info.documentId}`, {
          filePath: path,
          revision: info.revision,
        });
        return true;
      } catch (error) {
        if (error === BACKUP_CHECK_CANCELLED) throw error;
        // Try another copy or make a new one, leaving the damaged file untouched.
      }
    }
    return false;
  }

  #errorMessage(error: unknown): string {
    const described = backupFileError(error);
    if (described) return `${described.message} ${described.nextAction ?? ""}`.trim();
    return error instanceof Error && error.message.trim()
      ? error.message.slice(0, 2_000)
      : "备份失败";
  }

  #isManagedBackupFile(fileName: string): boolean {
    return managedBackupIdentity(fileName);
  }

  async #fileHash(path: string): Promise<string> {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest("hex");
  }

  private async prepareFolderMigration(
    sourceFolder: string,
    targetFolder: string,
    guard?: BackupConfigurationGuard,
  ) {
    const sourceRoot = await realpath(sourceFolder);
    guard?.assertAuthorized();
    await this.#ensureWritableFolder(targetFolder);
    const targetRoot = await realpath(targetFolder);
    const nested = (parent: string, child: string) => {
      const path = relative(parent, child);
      return !path || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
    };
    if (nested(sourceRoot, targetRoot) || nested(targetRoot, sourceRoot)) {
      throw new Error("迁移时请使用独立的文件夹，不能选择原目录或它的上级、下级目录");
    }
    const entries: Array<{ name: string; targetName: string; hash: string }> = [];
    let skippedCount = 0;
    for (const name of await this.#backupFiles(sourceRoot)) {
      let source: string;
      let inspected: BackupInspection;
      try {
        source = await this.#safePath(sourceRoot, name);
        inspected = await this.#delegate.inspect(source);
        if (!managedBackupIdentity(name, inspected)) throw new Error("非受管备份");
      } catch {
        skippedCount += 1;
        continue;
      }
      const hash = await this.#fileHash(source);
      const sourceStat = await stat(source);
      const sourceTime = backupModifiedAt(source, sourceStat.mtime);
      let targetName = name;
      if (usesHarmonyPublicFileCopy(targetRoot) && !managedBackupTime(name)) {
        if (!inspected.createdAt) throw new Error("无法取得旧备份的创建时间，原备份已保留。");
        targetName = backupFileName(targetRoot, inspected, sourceTime);
      }
      let copied = false;
      for (let attempt = 0; attempt < 5; attempt++) {
        guard?.assertAuthorized();
        const target = await this.#safePath(targetRoot, targetName, true);
        try {
          guard?.assertAuthorized();
          await copyBackupExclusive(source, target);
          copied = true;
          await preserveBackupTimes(target, sourceStat.atime, sourceTime);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          if ((await this.#fileHash(target)) !== hash) {
            targetName = targetName.replace(
              /-[0-9a-f-]+\.patdoc$/iu,
              `-${backupNameToken(name) ? randomUUID().slice(0, 8) : randomUUID()}.patdoc`,
            );
            continue;
          }
        }
        if ((await this.#fileHash(target)) !== hash) throw new Error("迁移校验失败，原备份仍保留");
        const verified = await this.#delegate.inspect(target);
        if (!managedBackupIdentity(targetName, verified)) throw new Error("迁移文件身份校验失败");
        const handle = await open(target, "r+");
        try {
          await handle.sync();
        } finally {
          await handle.close();
        }
        entries.push({ name, targetName, hash });
        copied = true;
        break;
      }
      if (!copied) throw new Error("目标目录文件重名，原备份仍保留");
    }
    return { entries, skippedCount };
  }

  async #safePath(folder: string, name: string, createParent = false): Promise<string> {
    if (
      !/^(?:\d{4}-(?:0[1-9]|1[0-2])\/)?[^/\\<>:"|?*\p{Cc}]+\.patdoc$/u.test(name) ||
      name.includes("..")
    ) {
      throw new Error("无效的文件名");
    }
    const root = await realpath(folder);
    const path = resolve(root, name);
    if (createParent) await mkdir(dirname(path), { recursive: true });
    const parent = await realpath(dirname(path));
    const inside = relative(root, parent);
    if (inside && !/^\d{4}-(?:0[1-9]|1[0-2])$/u.test(inside))
      throw new Error("备份路径超出备份文件夹");
    if (parent !== dirname(path)) throw new Error("备份路径不能使用链接");
    try {
      const entry = await lstat(path);
      if (!entry.isFile() || entry.isSymbolicLink()) throw new Error("备份文件不能使用链接或目录");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return path;
  }

  async #backupFiles(folder: string, signal?: AbortSignal): Promise<string[]> {
    const readDir = (path: string) => {
      const read = () => readdir(path, { withFileTypes: true });
      return signal ? readBeforeCancellation(signal, read) : read();
    };
    const result: string[] = [];
    for (const entry of await readDir(folder)) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isFile() && entry.name.endsWith(".patdoc")) result.push(entry.name);
      if (entry.isDirectory() && /^\d{4}-(?:0[1-9]|1[0-2])$/u.test(entry.name)) {
        const children = await readDir(join(folder, entry.name)).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return [];
            throw error;
          },
        );
        for (const child of children) {
          if (child.isFile() && !child.isSymbolicLink() && child.name.endsWith(".patdoc"))
            result.push(`${entry.name}/${child.name}`);
        }
      }
    }
    return result;
  }

  #addToInventory(inventory: BackupInventory, name: string): void {
    const group = managedBackupGroup(name);
    if (!group) return;
    const names = inventory.get(group) ?? new Set<string>();
    names.add(name);
    inventory.set(group, names);
  }

  async #inventory(folder: string, signal: AbortSignal): Promise<BackupInventory> {
    const inventory: BackupInventory = new Map();
    const files = await this.#backupFiles(folder, signal).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const name of files) this.#addToInventory(inventory, name);
    return inventory;
  }

  async #organizeManagedBackups(
    info: DocumentModifiedInfo,
    folder: string,
    inventory: () => Promise<BackupInventory>,
    run: BackupRun,
  ): Promise<void> {
    if (!info.createdAt || !Number.isFinite(Date.parse(info.createdAt))) return;
    const { guard, generation = this.#generation } = run;
    const signal = run.controller.signal;
    const read = <T>(operation: () => Promise<T>) => readBeforeCancellation(signal, operation);
    const grouped = await inventory();
    const candidates = grouped.get(backupDocumentGroup(info));
    for (const name of [...(candidates ?? [])]) {
      if (generation !== this.#generation) return;
      guard?.assertAuthorized();
      let source: string;
      let archive: VerifiedArchive;
      let sourceStat: Awaited<ReturnType<typeof stat>>;
      try {
        source = await read(() => this.#safePath(folder, name));
        sourceStat = await read(() => stat(source));
        const revision = managedBackupRevision(name);
        if (revision === undefined) continue;
        const time = backupModifiedAt(source, sourceStat.mtime);
        // Names/stats may rule a move out, but cannot authorize one.
        if (backupFileName(folder, { ...info, revision }, time, backupNameToken(name)) === name)
          continue;
        archive = await this.#inspectArchive(source, false, signal);
      } catch (error) {
        if (error === BACKUP_CHECK_CANCELLED) throw error;
        continue;
      }
      const { inspected } = archive;
      if (
        inspected.documentId !== info.documentId ||
        inspected.documentType !== info.documentType ||
        !managedBackupIdentity(name, inspected)
      )
        continue;
      const sourceTime = backupModifiedAt(source, sourceStat.mtime);
      const targetName = backupFileName(
        folder,
        { ...info, revision: inspected.revision },
        sourceTime,
        backupNameToken(name),
      );
      if (targetName === name) continue;
      // Cached metadata can plan a rename, but never authorize removing the original.
      if ((await this.#inspectArchive(source, true, signal)).state !== archive.state) continue;
      if (generation !== this.#generation) return;
      signal.throwIfAborted();
      this.#operationStatus.currentDisplayName = info.displayName;
      try {
        const { path: target, name: publishedName } = await this.#publishExclusive(
          source,
          folder,
          targetName,
          { ...info, revision: inspected.revision },
          sourceTime,
          guard,
        );
        await preserveBackupTimes(target, sourceStat.atime, sourceTime);
        const verified = await this.#inspectArchive(target, true);
        if (
          verified.inspected.documentId !== inspected.documentId ||
          verified.inspected.documentType !== inspected.documentType ||
          verified.inspected.revision !== inspected.revision ||
          (await backupFileState(source)) !== archive.state
        ) {
          throw new Error("整理后的备份校验失败，未删除原文件");
        }
        guard?.assertAuthorized();
        await unlink(source);
        this.#verifiedArchives.delete(source);
        candidates?.delete(name);
        this.#addToInventory(grouped, publishedName);
        const key = `${info.documentType}:${info.documentId}`;
        const baseline = this.#lastBackupPerDoc.get(key);
        if (baseline?.filePath === source)
          this.#lastBackupPerDoc.set(key, { ...baseline, filePath: target });
      } finally {
        this.#operationStatus.currentDisplayName = null;
      }
    }
  }

  async #publishExclusive(
    source: string,
    folder: string,
    name: string,
    info: DocumentModifiedInfo,
    time: Date,
    guard?: BackupRunGuard,
    verifiedSha256?: string,
  ): Promise<{ path: string; name: string; verifiedState?: string }> {
    const sourceHash = await this.#fileHash(source);
    if (verifiedSha256 !== undefined && sourceHash !== verifiedSha256)
      throw new Error("已校验的备份文件在发布前发生变化。");
    let candidate = name;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      guard?.assertAuthorized();
      const target = await this.#safePath(folder, candidate, true);
      this.#publishingFiles.add(target);
      let copied = false;
      try {
        guard?.assertAuthorized();
        await copyBackupExclusive(source, target);
        copied = true;
        const handle = await open(target, "r+");
        try {
          await handle.sync();
        } finally {
          await handle.close();
        }
        if (verifiedSha256 !== undefined) await preserveBackupTimes(target, time, time);
        const state = verifiedSha256 === undefined ? undefined : await backupFileState(target);
        if (
          (await this.#fileHash(target)) !== sourceHash ||
          (state !== undefined && state !== (await backupFileState(target)))
        ) {
          throw new Error("备份副本校验失败，未替换原有备份");
        }
        return {
          path: target,
          name: candidate,
          ...(state === undefined ? {} : { verifiedState: state }),
        };
      } catch (error) {
        if (copied) {
          await unlink(target).catch(() => undefined);
          throw error;
        }
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        candidate = backupFileName(folder, info, time);
      } finally {
        this.#publishingFiles.delete(target);
      }
    }
    throw new Error("备份文件重名，请稍后重试；已有文件未被覆盖");
  }

  async #pruneManagedBackups(
    info: DocumentModifiedInfo,
    folder: string,
    inventory: BackupInventory,
    run: BackupRun,
    published: BackupPublication,
  ): Promise<void> {
    const files = inventory.get(backupDocumentGroup(info)) ?? new Set<string>();
    if (files.size <= 3) return;
    const { guard, generation = this.#generation } = run;
    const signal = run.controller.signal;
    const read = <T>(operation: () => Promise<T>) => readBeforeCancellation(signal, operation);
    const matching: Array<{
      file: string;
      filePath: string;
      revision: number;
      modifiedMs: number;
      state: string;
    }> = [];
    for (const file of files) {
      try {
        const filePath = await read(() => this.#safePath(folder, file));
        const freshPublication =
          filePath === published.baseline.filePath &&
          published.verifiedState !== undefined &&
          published.verifiedState === this.#verifiedArchives.get(filePath)?.state;
        const { inspected, state } = await this.#inspectArchive(
          filePath,
          !freshPublication,
          signal,
        );
        const fileStat = await read(() => stat(filePath));
        if (
          inspected.documentType === info.documentType &&
          inspected.documentId === info.documentId &&
          managedBackupIdentity(file, inspected)
        ) {
          matching.push({
            file,
            filePath,
            revision: inspected.revision,
            modifiedMs: backupModifiedAt(filePath, fileStat.mtime).getTime(),
            state,
          });
        }
      } catch (error) {
        if (error === BACKUP_CHECK_CANCELLED) throw error;
        // Never delete an entry whose ownership or integrity cannot be proven.
      }
    }
    matching.sort(
      (left, right) =>
        right.revision - left.revision ||
        right.modifiedMs - left.modifiedMs ||
        right.filePath.localeCompare(left.filePath),
    );
    if (matching.length <= 3) return;
    // Do not prune when any of the three backups that protect the document
    // changed since the full validation above.
    const isCurrent = async ({ file, filePath, state }: (typeof matching)[number]) => {
      try {
        const path = await read(() => this.#safePath(folder, file));
        return path === filePath && (await read(() => backupFileState(path))) === state;
      } catch (error) {
        if (error === BACKUP_CHECK_CANCELLED) throw error;
        return false;
      }
    };
    for (const obsolete of matching.slice(3)) {
      for (const retained of matching.slice(0, 3)) if (!(await isCurrent(retained))) return;
      if (!(await isCurrent(obsolete))) continue;
      if (generation !== this.#generation) return;
      signal.throwIfAborted();
      guard?.assertAuthorized();
      await unlink(obsolete.filePath);
      files.delete(obsolete.file);
      this.#verifiedArchives.delete(obsolete.filePath);
    }
  }
}
