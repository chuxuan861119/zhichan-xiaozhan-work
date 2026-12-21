import { randomUUID } from "node:crypto";
import {
  type Dirent,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import {
  assistantPromptText,
  omitDocumentInternals,
} from "../../shared/ai-correction/assistant-document.js";
import {
  type TextPolishConversationMessage,
  type TextPolishConversationSnapshot,
  TextPolishConversationSnapshotSchema,
  type TextPolishInputDraft,
  TextPolishInputDraftSchema,
  type TextPolishWorkspace,
} from "../../shared/ai-correction/text-polish-contract.js";
import {
  assistantPreferencesSchema as preferencesSchema,
  stripTextPolishReasoning,
  textPolishHistoryPathPattern,
} from "../../shared/data-transfer/text-polish-history.js";

function persistableMessage(message: TextPolishConversationMessage): TextPolishConversationMessage {
  if (
    message.role !== "assistant" ||
    message.reply.kind !== "answer" ||
    !message.reply.documentEdits
  )
    return message;
  const stripped = omitDocumentInternals(message);
  if (stripped.role !== "assistant" || stripped.reply.kind !== "answer") return stripped;
  return {
    ...stripped,
    reply: {
      ...stripped.reply,
      message:
        "本轮生成过修订，请在目标正文查看 AI 标记。历史不会重新写入；如果当时未写入，请重新发送指令。",
    },
  };
}

const recordSchema = z
  .object({
    updatedAt: z.string(),
    folder: z.enum(["archive", "trash"]).optional(),
    title: z.string().trim().min(1).max(80).optional(),
    snapshot: TextPolishConversationSnapshotSchema,
  })
  .strict();
const activeSchema = z.object({ conversationId: z.uuid().nullable() }).strict();

function conversationTitle(text: string) {
  const title = assistantPromptText(text)
    .trim()
    .split(/[。！？\n]/u)[0]
    ?.trim();
  return Array.from(title || assistantPromptText(text))
    .slice(0, 32)
    .join("");
}
type Reasoning = NonNullable<TextPolishConversationSnapshot["reasoningByTurn"]>;
const MAX_REASONING_CACHE_CHARACTERS = 2_000_000;
const MAX_REASONING_CACHE_ENTRIES = 64;

export class TextPolishHistoryStore {
  private readonly metadata = new Map<
    string,
    { stamp: string; item: TextPolishWorkspace["history"][number] }
  >();
  private readonly draftMetadata = new Map<string, string>();
  private readonly draftWrites = new Map<string, Promise<void>>();
  private readonly migrationFailures = new Map<string, Error>();
  private readonly sessionReasoning = new Map<string, { value: Reasoning; characters: number }>();
  private reasoningCharacters = 0;
  constructor(private readonly root: string) {
    // Migrate inactive histories too. Never follow links or overwrite unreadable JSON.
    let directories: Dirent[];
    try {
      if (!lstatSync(root).isDirectory()) return;
      directories = readdirSync(root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      this.recordMigrationFailure(root, error);
      return;
    }
    for (const directory of directories) {
      if (!directory.isDirectory() || !z.uuid().safeParse(directory.name).success) continue;
      const path = join(root, directory.name);
      let files: Dirent[];
      try {
        files = readdirSync(path, { withFileTypes: true });
      } catch (error) {
        this.recordMigrationFailure(path, error);
        continue;
      }
      for (const file of files) {
        if (
          !file.isFile() ||
          !textPolishHistoryPathPattern.test(`text-polish-history/${directory.name}/${file.name}`)
        )
          continue;
        const filePath = join(path, file.name);
        try {
          const bytes = readFileSync(filePath);
          const stripped = stripTextPolishReasoning(bytes);
          if (stripped !== bytes) this.writeBytes(directory.name, file.name, stripped);
        } catch (error) {
          this.recordMigrationFailure(filePath, error);
        }
      }
    }
  }
  private recordMigrationFailure(path: string, cause: unknown) {
    this.migrationFailures.set(
      path,
      new Error("历史思考过程清理失败，原文件已保留。请检查磁盘空间与目录权限后重启软件。", {
        cause,
      }),
    );
  }
  private assertMigrated(path: string) {
    const error =
      this.migrationFailures.get(path) ??
      this.migrationFailures.get(dirname(path)) ??
      this.migrationFailures.get(this.root);
    if (error) throw error;
  }
  private directory(patentId: string) {
    return join(this.root, z.uuid().parse(patentId));
  }
  private read<T>(path: string, schema: z.ZodType<T>): T | null {
    this.assertMigrated(path);
    try {
      return schema.parse(JSON.parse(readFileSync(path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error("小栈AI助手历史或草稿读取失败，原文件已保留，请勿继续覆盖。", {
        cause: error,
      });
    }
  }
  private async readAsync<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
    this.assertMigrated(path);
    try {
      return schema.parse(JSON.parse(await readFile(path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error("小栈AI助手历史或草稿读取失败，原文件已保留，请勿继续覆盖。", {
        cause: error,
      });
    }
  }
  private write(patentId: string, name: string, value: unknown) {
    this.writeBytes(patentId, name, JSON.stringify(value));
  }
  private writeBytes(patentId: string, name: string, value: string | Uint8Array) {
    const dir = this.directory(patentId);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileAtomic.sync(
        join(dir, name),
        typeof value === "string" ? value : Buffer.from(value),
        {
          encoding: "utf8",
          mode: 0o600,
        },
      );
    } catch (error) {
      throw new Error("小栈AI助手保存失败，请检查磁盘空间与目录权限。", { cause: error });
    }
  }
  draft(patentId: string, conversationId: string | null): TextPolishInputDraft {
    const id = conversationId === null ? "new" : z.uuid().parse(conversationId);
    return (
      this.read(join(this.directory(patentId), `draft-${id}.json`), TextPolishInputDraftSchema) ?? {
        text: "",
        presets: [],
      }
    );
  }
  saveDraft(patentId: string, conversationId: string | null, draft: TextPolishInputDraft) {
    this.draft(patentId, conversationId);
    this.write(
      patentId,
      `draft-${conversationId ?? "new"}.json`,
      TextPolishInputDraftSchema.parse(draft),
    );
  }
  saveDraftAsync(
    patentId: string,
    conversationId: string | null,
    draft: TextPolishInputDraft,
    requireConversation = false,
  ): Promise<void> {
    const id = conversationId === null ? "new" : z.uuid().parse(conversationId);
    const dir = this.directory(patentId);
    const path = join(dir, `draft-${id}.json`);
    const bytes = JSON.stringify(TextPolishInputDraftSchema.parse(draft));
    const write = (this.draftWrites.get(path) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (
          requireConversation &&
          conversationId &&
          !(await this.readRecord(patentId, conversationId))
        )
          throw new Error("未找到草稿所属对话。");
        this.assertMigrated(path);
        try {
          TextPolishInputDraftSchema.parse(JSON.parse(await readFile(path, "utf8")));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT")
            throw new Error("小栈AI助手历史或草稿读取失败，原文件已保留，请勿继续覆盖。", {
              cause: error,
            });
        }
        try {
          await mkdir(dir, { recursive: true });
          await writeFileAtomic(path, bytes, { encoding: "utf8", mode: 0o600 });
        } catch (error) {
          throw new Error("小栈AI助手保存失败，请检查磁盘空间与目录权限。", { cause: error });
        }
      });
    this.draftWrites.set(path, write);
    const release = () => {
      if (this.draftWrites.get(path) === write) this.draftWrites.delete(path);
    };
    void write.then(release, release);
    return write;
  }
  async waitForDraftWrites(patentId: string): Promise<void> {
    const prefix = `${this.directory(patentId)}${sep}`;
    while (true) {
      const writes = [...this.draftWrites]
        .filter(([path]) => path.startsWith(prefix))
        .map(([, write]) => write);
      if (writes.length === 0) return;
      await Promise.allSettled(writes);
    }
  }
  active(patentId: string) {
    return (
      this.read(join(this.directory(patentId), "active.json"), activeSchema)?.conversationId ?? null
    );
  }
  activate(patentId: string, conversationId: string | null) {
    this.active(patentId);
    this.write(patentId, "active.json", activeSchema.parse({ conversationId }));
  }
  // Invoked only by the user's recovery action. Never discard unreadable bytes.
  recoverState(patentId: string, conversationId?: string | null) {
    const preserveInvalid = (name: string, schema: z.ZodType) => {
      const path = join(this.directory(patentId), name);
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      try {
        schema.parse(JSON.parse(text));
        return;
      } catch {
        /* Preserve invalid content below. */
      }
      renameSync(path, `${path}.unreadable-${randomUUID()}`);
    };
    preserveInvalid("active.json", activeSchema);
    const id = conversationId ?? this.active(patentId);
    if (id !== null) {
      preserveInvalid(
        `conversation-${z.uuid().parse(id)}.json`,
        recordSchema.refine(
          (record) =>
            record.snapshot.patentId === patentId && record.snapshot.conversationId === id,
        ),
      );
    }
    preserveInvalid(
      `draft-${id === null ? "new" : z.uuid().parse(id)}.json`,
      TextPolishInputDraftSchema,
    );
  }
  snapshot(
    patentId: string,
    conversationId: string,
    options: { readOnly?: boolean } = {},
  ): TextPolishConversationSnapshot | null {
    const record = this.read(
      join(this.directory(patentId), `conversation-${z.uuid().parse(conversationId)}.json`),
      recordSchema,
    );
    if (
      record &&
      (record.snapshot.patentId !== patentId || record.snapshot.conversationId !== conversationId)
    )
      throw new Error("历史对话所属专利不一致。");
    if (!record) return null;
    // Old backups imported during this run must not revive earlier-session reasoning either.
    const { reasoningByTurn: legacyReasoning, ...snapshot } = record.snapshot;
    if (legacyReasoning !== undefined && !options.readOnly) {
      this.write(patentId, `conversation-${conversationId}.json`, { ...record, snapshot });
    }
    const key = `${patentId}/${conversationId}`;
    const cached = this.sessionReasoning.get(key);
    if (cached) {
      this.sessionReasoning.delete(key);
      this.sessionReasoning.set(key, cached);
    }
    return cached ? { ...snapshot, reasoningByTurn: structuredClone(cached.value) } : snapshot;
  }
  private forgetReasoning(key: string) {
    this.reasoningCharacters -= this.sessionReasoning.get(key)?.characters ?? 0;
    this.sessionReasoning.delete(key);
  }
  private rememberReasoning(patentId: string, id: string, value: Reasoning | undefined) {
    const key = `${patentId}/${id}`;
    this.forgetReasoning(key);
    if (!value) return;
    const characters = Object.values(value).reduce((total, entry) => total + entry.text.length, 0);
    if (characters > MAX_REASONING_CACHE_CHARACTERS) return;
    this.reasoningCharacters += characters;
    this.sessionReasoning.set(key, { value: structuredClone(value), characters });
    for (const oldest of this.sessionReasoning.keys()) {
      if (
        this.reasoningCharacters <= MAX_REASONING_CACHE_CHARACTERS &&
        this.sessionReasoning.size <= MAX_REASONING_CACHE_ENTRIES
      )
        break;
      this.forgetReasoning(oldest);
    }
  }
  private async readRecord(patentId: string, id: string) {
    const record = await this.readAsync(
      join(this.directory(patentId), `conversation-${z.uuid().parse(id)}.json`),
      recordSchema,
    );
    if (record && (record.snapshot.patentId !== patentId || record.snapshot.conversationId !== id))
      throw new Error("历史对话所属专利不一致。");
    return record;
  }
  async saveAsync(snapshot: TextPolishConversationSnapshot): Promise<void> {
    const { patentId, conversationId } = snapshot;
    const current = await this.readRecord(patentId, conversationId);
    // Callers supply a validated snapshot. Reasoning stays in memory only.
    const { reasoningByTurn, ...persistentSnapshot } = snapshot;
    const dir = this.directory(patentId);
    try {
      await mkdir(dir, { recursive: true });
      await writeFileAtomic(
        join(dir, `conversation-${conversationId}.json`),
        JSON.stringify({
          snapshot: {
            ...persistentSnapshot,
            messages: persistentSnapshot.messages.map(persistableMessage),
          },
          title: current?.title,
          folder: current?.folder,
          updatedAt: new Date().toISOString(),
        }),
        { encoding: "utf8", mode: 0o600 },
      );
    } catch (error) {
      throw new Error("小栈AI助手保存失败，请检查磁盘空间与目录权限。", { cause: error });
    }
    this.rememberReasoning(patentId, conversationId, reasoningByTurn);
  }
  save(snapshot: TextPolishConversationSnapshot) {
    this.snapshot(snapshot.patentId, snapshot.conversationId);
    const current = this.read(
      join(this.directory(snapshot.patentId), `conversation-${snapshot.conversationId}.json`),
      recordSchema,
    );
    const { reasoningByTurn, ...persistentSnapshot } =
      TextPolishConversationSnapshotSchema.parse(snapshot);
    this.write(
      snapshot.patentId,
      `conversation-${snapshot.conversationId}.json`,
      recordSchema.parse({
        snapshot: {
          ...persistentSnapshot,
          messages: persistentSnapshot.messages.map(persistableMessage),
        },
        title: current?.title,
        folder: current?.folder,
        updatedAt: new Date().toISOString(),
      }),
    );
    this.rememberReasoning(snapshot.patentId, snapshot.conversationId, reasoningByTurn);
  }
  rename(patentId: string, conversationId: string, title: string) {
    const name = `conversation-${z.uuid().parse(conversationId)}.json`;
    this.snapshot(patentId, conversationId);
    const record = this.read(join(this.directory(patentId), name), recordSchema);
    if (!record) throw new Error("未找到历史对话。");
    this.write(patentId, name, recordSchema.parse({ ...record, title }));
  }
  folder(patentId: string, id: string) {
    const record = this.read(
      join(this.directory(patentId), `conversation-${z.uuid().parse(id)}.json`),
      recordSchema,
    );
    if (!record || record.snapshot.patentId !== patentId || record.snapshot.conversationId !== id)
      throw new Error("未找到历史对话。");
    return record.folder;
  }
  move(patentId: string, id: string, action: "archive" | "trash" | "restore") {
    const name = `conversation-${z.uuid().parse(id)}.json`;
    const path = join(this.directory(patentId), name);
    const record = this.read(path, recordSchema);
    if (!record || record.snapshot.patentId !== patentId || record.snapshot.conversationId !== id)
      throw new Error("未找到历史对话。");
    if (
      (action === "archive" && record.folder) ||
      (action === "restore" && !record.folder) ||
      (action === "trash" && record.folder === "trash")
    )
      throw new Error("对话位置已变化，请刷新后重试。");
    const folder = action === "restore" ? undefined : action;
    const clearActive = folder && this.active(patentId) === id;
    if (clearActive) this.activate(patentId, null);
    try {
      const { reasoningByTurn: _transient, ...snapshot } = record.snapshot;
      this.write(patentId, name, { ...record, snapshot, folder });
    } catch (error) {
      if (clearActive) this.activate(patentId, id);
      throw error;
    }
    this.metadata.delete(path);
    return folder;
  }
  remove(patentId: string, conversationId: string) {
    const id = z.uuid().parse(conversationId);
    if (!this.snapshot(patentId, id)) throw new Error("未找到历史对话。");
    const dir = this.directory(patentId);
    const draftPath = join(dir, `draft-${id}.json`);
    const draft = this.read(draftPath, TextPolishInputDraftSchema);
    const active = this.active(patentId);
    try {
      if (active === id) this.activate(patentId, null);
      rmSync(draftPath, { force: true });
      rmSync(join(dir, `conversation-${id}.json`));
    } catch (error) {
      if (draft) this.write(patentId, `draft-${id}.json`, draft);
      if (active === id) this.activate(patentId, id);
      throw new Error("删除失败，原记录未删除，请检查目录权限。", { cause: error });
    }
    this.forgetReasoning(`${patentId}/${id}`);
    this.metadata.delete(join(dir, `conversation-${id}.json`));
    this.draftMetadata.delete(draftPath);
  }
  // Cache only lightweight list metadata, never complete conversations or reasoning.
  // Filesystem reads are asynchronous; yield between cold records while building the index.
  preferences(
    patentId: string,
    change?: {
      conversationId: string | null;
      patentNotes?: string | undefined;
      pinned?: boolean | undefined;
    },
  ) {
    const file = "preferences.json";
    const current = this.read(join(this.directory(patentId), file), preferencesSchema) ?? {
      patentNotes: "",
      pins: [],
    };
    if (change?.patentNotes === undefined && change?.pinned === undefined) return current;
    const pins = new Set(current.pins);
    if (change.pinned !== undefined) {
      const id = change.conversationId;
      if (!id || !this.snapshot(patentId, id)) throw Error("未找到需要置顶的对话。");
      if (change.pinned) pins.add(id);
      else pins.delete(id);
    }
    const updated = preferencesSchema.parse({
      patentNotes: change.patentNotes ?? current.patentNotes,
      pins: [...pins],
    });
    this.write(patentId, file, updated);
    return updated;
  }

  async list(patentId: string, query = ""): Promise<TextPolishWorkspace["history"]> {
    const dir = this.directory(patentId);
    this.assertMigrated(dir);
    let files: string[];
    try {
      files = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const items: TextPolishWorkspace["history"] = [];
    const pins = new Set(this.preferences(patentId).pins);
    const needle = query.trim().toLocaleLowerCase();
    for (const name of files) {
      if (!/^conversation-[a-f0-9-]+\.json$/i.test(name)) continue;
      const id = name.slice(13, -5);
      if (!z.uuid().safeParse(id).success) continue;
      const path = join(dir, name);
      try {
        this.assertMigrated(path);
        const info = await stat(path);
        const stamp = `${info.mtimeMs}:${info.ctimeMs}:${info.size}`;
        const cached = this.metadata.get(path);
        let item = cached?.stamp === stamp ? cached.item : null;
        if (!item || needle) {
          const record = recordSchema.parse(JSON.parse(await readFile(path, "utf8")));
          const snapshot = record.snapshot;
          if (snapshot.patentId !== patentId || snapshot.conversationId !== id)
            throw new Error("历史归属不一致");
          const first = snapshot.messages.find((message) => message.role === "user");
          item = {
            conversationId: id,
            title: record.title ?? (first ? conversationTitle(first.text) : "小栈AI助手"),
            ...(record.folder ? { folder: record.folder } : {}),
            updatedAt: record.updatedAt,
            status: snapshot.activeTurn
              ? "cancelled"
              : (snapshot.lastTurnOutcome?.status ?? "idle"),
          };
          this.metadata.set(path, { stamp, item });
          if (needle) {
            let snippet: string | undefined;
            for (const m of snapshot.messages) {
              const text =
                m.role === "user"
                  ? assistantPromptText(m.text)
                  : m.role === "assistant"
                    ? m.reply.message +
                      (m.reply.kind === "revision" ? "\n" + m.reply.revisedText : "")
                    : "";
              const at = text.toLocaleLowerCase().indexOf(needle);
              if (at < 0) continue;
              const start = Math.max(0, at - 10),
                end = at + needle.length + 36;
              snippet =
                (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
              break;
            }
            if (!snippet && !item.title.toLocaleLowerCase().includes(needle)) continue;
            if (snippet && snippet !== item.title) item = { ...item, snippet };
          }
        }
        const draftPath = join(dir, `draft-${id}.json`);
        try {
          const draftInfo = await stat(draftPath);
          const draftStamp = `${draftInfo.mtimeMs}:${draftInfo.ctimeMs}:${draftInfo.size}`;
          if (this.draftMetadata.get(draftPath) !== draftStamp) {
            TextPolishInputDraftSchema.parse(JSON.parse(await readFile(draftPath, "utf8")));
            this.draftMetadata.set(draftPath, draftStamp);
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          this.draftMetadata.delete(draftPath);
        }
        items.push(pins.has(id) ? { ...item, pinned: true } : item);
      } catch {
        items.push({
          conversationId: id,
          title: "无法读取的历史对话",
          updatedAt: "",
          error: "记录读取失败，原文件已保留。",
        });
      }
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  history(patentId: string, options: { readOnly?: boolean } = {}) {
    this.assertMigrated(this.directory(patentId));
    let files: string[];
    try {
      files = readdirSync(this.directory(patentId));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return files
      .filter((name) => /^conversation-[a-f0-9-]+\.json$/i.test(name))
      .filter((name) => z.uuid().safeParse(name.slice(13, -5)).success)
      .map((name) => {
        const id = name.slice(13, -5);
        try {
          const snapshot = this.snapshot(patentId, id, options);
          const record = this.read(join(this.directory(patentId), name), recordSchema);
          if (!snapshot || !record) throw new Error("历史对话读取失败。");
          this.draft(patentId, id);
          const first = snapshot.messages.find((message) => message.role === "user");
          return {
            conversationId: id,
            title: record.title ?? (first ? conversationTitle(first.text) : "小栈AI助手"),
            ...(record.folder ? { folder: record.folder } : {}),
            updatedAt: record.updatedAt,
          };
        } catch {
          return {
            conversationId: id,
            title: "无法读取的历史对话",
            updatedAt: "",
            error:
              this.migrationFailures.get(join(this.directory(patentId), name))?.message ??
              "记录读取失败，原文件已保留。",
          };
        }
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
}
