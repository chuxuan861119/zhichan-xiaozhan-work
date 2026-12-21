import { createHash, randomBytes, randomUUID } from "node:crypto";
import { link, mkdir, open, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import { privateDirectory } from "../main/automation/paths.js";
import { AutomationFrameReader } from "../shared/automation/frame-reader.js";
import {
  AUTOMATION_COMMANDS,
  AUTOMATION_PROTOCOL_VERSION,
  type AutomationDescriptor,
  AutomationError,
  AutomationOperationLocatorSchema,
  AutomationRequestIdSchema,
  type AutomationResponse,
  MAX_AUTOMATION_FRAME,
} from "../shared/automation/protocol.js";

declare const __AUTOMATION_MANUAL__: string;
declare const __CLI_VERSION__: string;
export function automationHome(): string {
  return (
    process.env.ZXW_HOME ??
    join(
      process.platform === "win32"
        ? (process.env.APPDATA ?? homedir())
        : process.platform === "darwin"
          ? join(homedir(), "Library", "Application Support")
          : (process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config")),
      "zxw",
    )
  );
}
type Profile = z.infer<typeof ProfileSchema>;
const ResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    protocolVersion: z.literal(AUTOMATION_PROTOCOL_VERSION),
    value: z.unknown(),
  }),
  z.object({
    ok: z.literal(false),
    protocolVersion: z.literal(AUTOMATION_PROTOCOL_VERSION),
    error: z.object({
      code: z.string().min(1),
      message: z.string(),
      details: z.unknown().optional(),
    }),
  }),
]);
const DISCOVERY_PROBE_MS = 1500;
const DISCOVERY_CONCURRENCY = 4;
const INSTANCE_FILE_NAME = /^[a-f0-9-]{36}\.json$/u;
const DescriptorSchema = z
  .object({
    instanceId: z.string().uuid(),
    libraryId: z.string().uuid(),
    accessKey: z.string().min(32).max(128),
    endpoint: z.string().min(1).max(32768),
    protocolVersion: z.number().int().positive(),
    version: z.string().max(100),
    label: z.string().max(200),
    pid: z.number().int().positive(),
  })
  .strict();

async function probeInstance(
  home: string,
  file: string,
): Promise<AutomationDescriptor | undefined> {
  if (!INSTANCE_FILE_NAME.test(file)) return undefined;
  try {
    const raw = await readFile(join(home, "instances", file));
    if (raw.length > 65536) return undefined;
    const descriptor = DescriptorSchema.parse(JSON.parse(raw.toString("utf8")));
    if (file !== `${descriptor.instanceId}.json`) return undefined;
    const response = await send(
      descriptor,
      "version",
      {},
      { clientProof: randomBytes(32).toString("hex") },
      randomUUID(),
      DISCOVERY_PROBE_MS,
    ).catch((error) => {
      if (error instanceof AutomationError && error.code === "PROTOCOL_MISMATCH")
        return { ok: true as const };
      throw error;
    });
    if (response.ok) return descriptor;
  } catch {
    // A crashed instance or incomplete registry write must not hide other live instances.
  }
  return undefined;
}

export async function discover(
  home: string,
  excludedFile?: string,
): Promise<AutomationDescriptor[]> {
  let files: string[];
  try {
    files = await readdir(join(home, "instances"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const records = files.filter((file) => file !== excludedFile && INSTANCE_FILE_NAME.test(file));
  const descriptors: AutomationDescriptor[] = [];
  for (let offset = 0; offset < records.length; offset += DISCOVERY_CONCURRENCY) {
    const results = await Promise.all(
      records
        .slice(offset, offset + DISCOVERY_CONCURRENCY)
        .map((file) => probeInstance(home, file)),
    );
    for (const descriptor of results) if (descriptor) descriptors.push(descriptor);
  }
  return descriptors;
}
function matchesProfile(profile: Profile, descriptor: AutomationDescriptor): boolean {
  return descriptor.instanceId === profile.instanceId && descriptor.libraryId === profile.libraryId;
}
export function send(
  descriptor: AutomationDescriptor,
  command: string,
  payload: Record<string, unknown>,
  profile: Profile,
  requestId: string,
  timeoutMs: number,
): Promise<AutomationResponse> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(descriptor.endpoint);
    const frames = new AutomationFrameReader();
    let receivedFrame = false;
    let sent = false;
    const recoveryMessage =
      command === "operation.status"
        ? "未取得状态；请使用相同参数重试查询，不要重新提交原任务。"
        : command === "operation.cancel"
          ? "未确认取消结果；请先查询原任务状态，不要重新提交原任务。"
          : undefined;
    const locator = recoveryMessage
      ? AutomationOperationLocatorSchema.safeParse(payload)
      : undefined;
    const details = {
      command,
      requestId,
      ...(locator?.success ? { operation: locator.data } : {}),
    };
    const failure = (code: string, reason: string, guidance: string) =>
      new AutomationError(code, `${reason}；${recoveryMessage ?? guidance}`, details);
    const invalidResponse = () =>
      failure("INVALID_RESPONSE", "软件返回的结果无效", "任务结果未知，请按原 requestId 查询。");
    const onTimeout = () =>
      socket.destroy(
        failure("WAIT_TIMEOUT", "等待超时", "任务可能仍在执行，请按原 requestId 查询。"),
      );
    // Partial chunks must not restart the deadline for receiving the complete reply.
    const timer = setTimeout(onTimeout, timeoutMs);
    socket.once("close", () => clearTimeout(timer));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.destroy();
      reject(
        error instanceof AutomationError
          ? error
          : sent
            ? failure("CONNECTION_LOST", "连接中断", "任务结果未知，请按原 requestId 查询。")
            : error,
      );
    });
    socket.once("connect", () => {
      const body = Buffer.from(
        JSON.stringify({
          protocolVersion: AUTOMATION_PROTOCOL_VERSION,
          instanceId: descriptor.instanceId,
          libraryId: descriptor.libraryId,
          accessKey: descriptor.accessKey,
          command,
          requestId,
          ...(profile.token ? { token: profile.token } : {}),
          clientProof: profile.clientProof,
          payload,
        }),
      );
      if (body.byteLength > MAX_AUTOMATION_FRAME) {
        socket.destroy(new AutomationError("TOO_LARGE", "请求过大，请缩小输入。"));
        return;
      }
      const header = Buffer.alloc(4);
      header.writeUInt32BE(body.length);
      sent = true;
      socket.write(Buffer.concat([header, body]));
    });
    socket.on("data", (chunk) => {
      const body = frames.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      if (body === "invalid") {
        socket.destroy(invalidResponse());
        return;
      }
      if (!body) return;
      receivedFrame = true;
      try {
        const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
        if (
          value &&
          typeof value === "object" &&
          "protocolVersion" in value &&
          typeof value.protocolVersion === "number" &&
          value.protocolVersion !== AUTOMATION_PROTOCOL_VERSION
        )
          throw new AutomationError(
            "PROTOCOL_MISMATCH",
            "CLI 与软件协议不兼容，请使用当前软件附带的 CLI。",
          );
        const response = ResponseSchema.safeParse(value);
        if (!response.success || (response.data.ok && response.data.value === undefined))
          throw invalidResponse();
        socket.end();
        resolve(response.data);
      } catch (error) {
        socket.destroy(error instanceof AutomationError ? error : invalidResponse());
      }
    });
    socket.once("end", () => {
      if (!receivedFrame)
        reject(failure("CONNECTION_LOST", "连接中断", "请按原 requestId 查询操作状态。"));
    });
  });
}
const HELP = `zxw — 知产小栈Work 本地 agent CLI\n
先在软件 设置 → Agent CLI 中开启入口，再执行 zxw connect 并在软件中批准。\n
zxw instance list --json\n
zxw connect --instance <instance-id> --profile default --json\n
zxw capabilities --json\n
zxw patent list --json\n
zxw patent create --input create.json --request-id <唯一ID> --json\n
zxw patent read --patent-id <ID> --json\n
zxw change prepare --input change.json --json\n
zxw change apply --patent-id <ID> --change-id <ID> --request-id <唯一ID> --json\n
zxw operation status --request-id <原ID> --command change.apply --json\n
zxw patent export --input export.json --request-id <唯一ID> --json\n
zxw manual --output agent-cli-manual.md\n
输入文件为 UTF-8 JSON；--input - 读取 stdin。普通命令 stdout 始终返回一个 JSON 对象。\n
Ctrl+C 仅停止客户端等待；取消任务请使用 operation cancel。应用关闭后需重新 connect。`;
const strings = [
  "profile",
  "instance",
  "home",
  "input",
  "request-id",
  "timeout",
  "label",
  "patent-id",
  "patent-type",
  "name",
  "customer",
  "book-kind",
  "change-id",
  "asset-handle",
  "asset-id",
  "session-id",
  "variant",
  "path",
  "output",
  "format",
  "id",
  "command",
  "action",
  "file-name",
  "expected-hash",
  "expected-state",
  "document-id",
  "title",
  "scope",
];
const numbers = ["expected-revision", "revision", "offset", "limit"];
const booleans = ["json", "persisted", "sync", "help"];
const keys: Record<string, string> = {
  "document-id": "documentId",
  "file-name": "fileName",
  "expected-hash": "expectedHash",
  "expected-state": "expectedState",
  "patent-id": "patentId",
  "patent-type": "patentType",
  "book-kind": "bookKind",
  "change-id": "changeId",
  "asset-handle": "assetHandle",
  "asset-id": "assetId",
  "session-id": "sessionId",
  "expected-revision": "expectedRevision",
};
const READ_ONLY_COMMANDS = new Set([
  "version",
  "capabilities",
  "doctor",
  "pair.begin",
  "pair.poll",
  "pair.renew-create",
  "patent.list",
  "patent.search",
  "patent.read",
  "patent.inspect",
  "docx.preview",
  "docx.preview-asset",
  "flowchart.list",
  "flowchart.read",
  "template.list",
  "template.describe",
  "change.inspect",
  "asset.read",
  "asset.preview",
  "patent.printers",
  "operation.status",
  "history.list",
  "history.preview",
  "manual",
]);
const SIDE_EFFECTS: ReadonlySet<string> = new Set(
  AUTOMATION_COMMANDS.filter(
    (command) =>
      command !== "workspace.select" &&
      !READ_ONLY_COMMANDS.has(command) &&
      !command.endsWith(".read"),
  ),
);
export type CliIo = { stdout(value: string): void; stderr(value: string): void };
export async function runCli(
  argv: string[],
  io: CliIo = { stdout: (v) => process.stdout.write(v), stderr: (v) => process.stderr.write(v) },
): Promise<number> {
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        ...Object.fromEntries(
          [...strings, ...numbers].map((key) => [key, { type: "string" as const }]),
        ),
        ...Object.fromEntries(booleans.map((key) => [key, { type: "boolean" as const }])),
      },
    });
    const values = parsed.values as Record<string, string | boolean | undefined>;
    const command = parsed.positionals.join(".");
    const output = (value: unknown) => io.stdout(`${JSON.stringify(value)}\n`);
    if (!command || command === "help" || values.help) {
      if (values.json)
        output({ ok: true, value: { help: HELP }, protocolVersion: AUTOMATION_PROTOCOL_VERSION });
      else io.stdout(`${HELP}\n`);
      return 0;
    }
    if (command === "version") {
      output({
        ok: true,
        value: {
          version: typeof __CLI_VERSION__ === "undefined" ? "development" : __CLI_VERSION__,
          protocolVersion: AUTOMATION_PROTOCOL_VERSION,
        },
        protocolVersion: AUTOMATION_PROTOCOL_VERSION,
      });
      return 0;
    }
    if (command === "manual") {
      const manual = typeof __AUTOMATION_MANUAL__ === "undefined" ? HELP : __AUTOMATION_MANUAL__;
      if (typeof values.output === "string") {
        await writeFile(values.output, manual, { flag: "wx", mode: 0o600 }).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "EEXIST")
              throw new AutomationError("OUTPUT_EXISTS", "输出文件已存在，请换名。");
            if (error.code === "ENOENT" || error.code === "ENOTDIR")
              throw new AutomationError("INVALID_INPUT", "请将 --output 指向已存在的文件夹内。");
            throw new AutomationError(
              "OUTPUT_FAILED",
              "手册写入失败，请检查路径、写入权限和可用空间。",
            );
          },
        );
        output({
          ok: true,
          value: { path: values.output },
          protocolVersion: AUTOMATION_PROTOCOL_VERSION,
        });
      } else if (values.json)
        output({
          ok: true,
          value: { markdown: manual },
          protocolVersion: AUTOMATION_PROTOCOL_VERSION,
        });
      else io.stdout(manual);
      return 0;
    }
    if (
      command !== "connect" &&
      command !== "instance.list" &&
      !AUTOMATION_COMMANDS.some((registered) => registered === command)
    )
      throw new AutomationError(
        "INVALID_INPUT",
        "未知命令。请使用 zxw help 或 zxw manual 查看用法。",
      );
    const numericValues = new Map<string, number>();
    for (const key of numbers) {
      const value = values[key];
      if (typeof value !== "string") continue;
      const number = Number(value);
      if (!/^[0-9]+$/u.test(value) || !Number.isSafeInteger(number))
        throw new AutomationError("INVALID_INPUT", `--${key} 必须是可精确表示的非负整数。`);
      numericValues.set(key, number);
    }
    const explicitRequestId = values["request-id"];
    if (
      explicitRequestId !== undefined &&
      !AutomationRequestIdSchema.safeParse(explicitRequestId).success
    )
      throw new AutomationError("INVALID_REQUEST_ID", "--request-id 不能为空或超过 128 个字符。");
    const home = typeof values.home === "string" ? values.home : automationHome();
    if (command === "instance.list") {
      const descriptors = await discover(home);
      output({
        ok: true,
        value: { instances: descriptors.map(({ accessKey: _, ...d }) => d) },
        protocolVersion: AUTOMATION_PROTOCOL_VERSION,
      });
      return 0;
    }
    const profileName = typeof values.profile === "string" ? values.profile : "default";
    if (!/^[a-zA-Z0-9_-]{1,60}$/u.test(profileName))
      throw new AutomationError("INVALID_PROFILE", "profile 仅允许字母、数字、下划线或短横线。");
    let payload: Record<string, unknown> = {};
    if (typeof values.input === "string") {
      let bytes: Buffer;
      if (values.input === "-") {
        const chunks: Buffer[] = [];
        let length = 0;
        for await (const chunk of process.stdin) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
          length += buffer.length;
          if (length > MAX_AUTOMATION_FRAME) throw new AutomationError("TOO_LARGE", "输入过大。");
          chunks.push(buffer);
        }
        bytes = Buffer.concat(chunks);
      } else {
        const handle = await open(values.input, "r").catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT" || error.code === "ENOTDIR")
            throw new AutomationError("INVALID_INPUT", "输入文件不存在，请检查 --input 路径。");
          if (error.code === "EISDIR")
            throw new AutomationError("INVALID_INPUT", "--input 必须指向普通文件。");
          throw new AutomationError("INVALID_INPUT", "无法打开输入文件，请检查路径及读取权限。");
        });
        try {
          const info = await handle.stat();
          if (!info.isFile())
            throw new AutomationError("INVALID_INPUT", "--input 必须指向普通文件。");
          if (info.size > MAX_AUTOMATION_FRAME)
            throw new AutomationError("TOO_LARGE", "输入文件超出大小限制。");
          const chunks: Buffer[] = [];
          let total = 0;
          for (;;) {
            const chunk = Buffer.allocUnsafe(65536);
            const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
            if (!bytesRead) break;
            total += bytesRead;
            if (total > MAX_AUTOMATION_FRAME) throw new AutomationError("TOO_LARGE", "输入过大。");
            chunks.push(chunk.subarray(0, bytesRead));
          }
          bytes = Buffer.concat(chunks, total);
        } catch (error) {
          if (error instanceof AutomationError) throw error;
          throw new AutomationError("INVALID_INPUT", "读取输入文件失败，请确认文件仍可读取。");
        } finally {
          await handle.close();
        }
      }
      if (bytes.length > MAX_AUTOMATION_FRAME) throw new AutomationError("TOO_LARGE", "输入过大。");
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/u, "");
      } catch {
        throw new AutomationError("INVALID_INPUT", "输入编码无效，请使用 UTF-8。");
      }
      let input: unknown;
      try {
        input = JSON.parse(text);
      } catch {
        throw new AutomationError("INVALID_INPUT", "输入的 JSON 格式无效，请检查语法。");
      }
      if (!input || typeof input !== "object" || Array.isArray(input))
        throw new AutomationError("INVALID_INPUT", "输入必须为 JSON 对象。");
      payload = input as Record<string, unknown>;
    }
    for (const key of [...strings, ...numbers, "persisted", "sync"]) {
      if (["profile", "instance", "home", "input", "request-id", "timeout"].includes(key)) continue;
      const value = values[key];
      if (value === undefined) continue;
      payload[keys[key] ?? key] = numericValues.get(key) ?? value;
    }
    if (command === "operation.status" || command === "operation.cancel") {
      if (typeof explicitRequestId === "string") payload.requestId = explicitRequestId;
      if (!AutomationOperationLocatorSchema.safeParse(payload).success)
        throw new AutomationError(
          "INVALID_OPERATION_LOCATOR",
          "请用 --id 指定任务 UUID，或同时提供 --request-id 和 --command；两种方式不能混用。",
        );
    }
    const requestId =
      typeof explicitRequestId === "string" && command !== "operation.status"
        ? explicitRequestId
        : randomUUID();
    const timeout = Number(values.timeout ?? 30000);
    if (!Number.isFinite(timeout) || timeout < 100 || timeout > 600000)
      throw new AutomationError("INVALID_TIMEOUT", "timeout 必须在 100 到 600000 毫秒之间。");

    // Reject malformed requests before creating a profile or probing the app.
    let profileDirectory: string;
    let profilePath: string;
    let profile: Profile;
    try {
      profileDirectory = await privateDirectory(join(home, "profiles"));
      profilePath = join(profileDirectory, `${profileName}.json`);
      profile = await loadOrCreateProfile(profilePath);
    } catch (error) {
      if (error instanceof AutomationError) throw error;
      throw new AutomationError(
        "PROFILE_STORAGE_UNAVAILABLE",
        "无法访问或初始化 CLI 配对配置。本次请求未发送。请检查 --home 是否为可写目录、profile 路径是否被占用，以及当前用户权限和磁盘空间。请保留原配置。",
        { sent: false },
      );
    }
    const explicitInstance = typeof values.instance === "string" ? values.instance : undefined;
    const preferredId =
      explicitInstance ?? (command === "connect" ? undefined : profile.instanceId);
    const preferredFile = preferredId === undefined ? undefined : `${preferredId}.json`;
    const preferred = preferredFile ? await probeInstance(home, preferredFile) : undefined;
    // A known target needs only its own handshake. For recovery and implicit
    // connect, retain the full scan so the existing error/ambiguity rules apply.
    const descriptors =
      preferred && (explicitInstance !== undefined || matchesProfile(profile, preferred))
        ? [preferred]
        : [...(preferred ? [preferred] : []), ...(await discover(home, preferredFile))];
    const descriptor =
      explicitInstance !== undefined
        ? descriptors.find((d) => d.instanceId === explicitInstance)
        : command === "connect"
          ? descriptors.length === 1 &&
            (!profile.libraryId || descriptors[0]?.libraryId === profile.libraryId)
            ? descriptors[0]
            : undefined
          : descriptors.find((d) => matchesProfile(profile, d));
    if (!descriptor) {
      if (!descriptors.length)
        throw new AutomationError(
          "APP_NOT_RUNNING",
          "未发现可连接的实例。请检查 --home、软件是否运行以及 Agent CLI 是否开启。",
        );
      if (typeof values.instance === "string")
        throw new AutomationError(
          "INSTANCE_NOT_FOUND",
          "指定实例不可连接。请用相同的 --home 执行 instance list，核对 --instance。",
        );
      if (descriptors.length > 1 || command === "connect")
        throw new AutomationError(
          "INSTANCE_REQUIRED",
          "请用 instance list 查看实例，并通过 --instance 明确选择。",
        );
      throw new AutomationError(
        "AUTH_REQUIRED",
        "当前 profile 未绑定可用实例。请用 instance list 核对实例，再用相同的 --profile 和 --home 执行 connect --instance。",
      );
    }
    if (SIDE_EFFECTS.has(command)) {
      const journalDirectory = join(profileDirectory, "requests");
      const key = [profile.clientProof, descriptor.libraryId, command, requestId];
      const journalName = createHash("sha256").update(JSON.stringify(key)).digest("hex");
      try {
        await mkdir(journalDirectory, { recursive: true, mode: 0o700 });
        await writeFileAtomic(
          join(journalDirectory, `${journalName}.json`),
          JSON.stringify({
            requestId,
            command,
            profile: profileName,
            instanceId: descriptor.instanceId,
            libraryId: descriptor.libraryId,
            recordedAt: new Date().toISOString(),
          }),
          { mode: 0o600 },
        );
      } catch {
        throw new AutomationError(
          "REQUEST_JOURNAL_UNAVAILABLE",
          "无法保存本地请求记录，本次命令未发送。请检查 CLI 配置目录是否可写、磁盘空间是否充足。",
          { requestId, command, sent: false },
        );
      }
      io.stderr(`requestId=${requestId} command=${command}\n`);
    }
    if (descriptor.protocolVersion !== AUTOMATION_PROTOCOL_VERSION)
      throw new AutomationError(
        "PROTOCOL_MISMATCH",
        "CLI 与软件协议不兼容，请使用当前软件附带的 CLI。",
      );
    const response = await send(
      descriptor,
      command === "connect" ? "pair.begin" : command,
      payload,
      matchesProfile(profile, descriptor) ? profile : { clientProof: profile.clientProof },
      requestId,
      timeout,
    );
    if (
      command === "connect" &&
      response.ok &&
      typeof response.value === "object" &&
      response.value !== null
    ) {
      const value = response.value as { status: string; token?: string };
      if (value.status === "authorized" && value.token) {
        profile = {
          ...profile,
          token: value.token,
          instanceId: descriptor.instanceId,
          libraryId: descriptor.libraryId,
        };
        try {
          await writeFileAtomic(profilePath, JSON.stringify(profile), { mode: 0o600 });
        } catch {
          throw new AutomationError(
            "PROFILE_SAVE_FAILED",
            "软件已批准授权，但 CLI 未能保存连接配置。请保留原 profile，确认配置目录可写后用相同参数重试 connect。",
            {
              approved: true,
              saved: false,
              profile: profileName,
              instanceId: descriptor.instanceId,
            },
          );
        }
        output({ ...response, value: { ...value, token: undefined } });
        return 0;
      }
      output(response);
      return 4;
    }
    const publicResponse =
      response.ok &&
      response.value &&
      typeof response.value === "object" &&
      "token" in response.value
        ? { ...response, value: { ...response.value, token: undefined } }
        : response;
    output(publicResponse);
    if (!response.ok) return errorExitCode(response.error.code, 1);
    const result = response.value as {
      status?: string;
      result?: { error?: { code?: string } };
    } | null;
    if (result?.status === "pending") return 4;
    if (result?.status === "failed") return errorExitCode(result.result?.error?.code ?? "", 1);
    return result?.status === "cancelled" || result?.status === "recovery_required" ? 1 : 0;
  } catch (error) {
    const nativeCode = (error as NodeJS.ErrnoException).code;
    const failure =
      error instanceof AutomationError
        ? error
        : new AutomationError(
            nativeCode === "ECONNREFUSED" || nativeCode === "ENOENT"
              ? "APP_NOT_RUNNING"
              : "INVALID_INPUT",
            nativeCode === "ECONNREFUSED" || nativeCode === "ENOENT"
              ? "软件未运行或文件不存在。"
              : "参数、输入文件或连接无效。",
          );
    io.stdout(
      `${JSON.stringify({
        ok: false,
        protocolVersion: AUTOMATION_PROTOCOL_VERSION,
        error: {
          code: failure.code,
          message: failure.message,
          ...(failure.details === undefined ? {} : { details: failure.details }),
        },
      })}\n`,
    );
    return errorExitCode(failure.code, 2);
  }
}
function errorExitCode(code: string, fallback: number): number {
  if (code === "INVALID_INPUT") return 2;
  if (["AUTH_REQUIRED", "AUTH_REVOKED", "AUTH_CHANGED", "AUTOMATION_DISABLED"].includes(code))
    return 4;
  if (["SCOPE_DENIED", "READ_ONLY_RECOVERY", "UNSAFE_PATH"].includes(code)) return 6;
  if (
    [
      "REVISION_CONFLICT",
      "IDEMPOTENCY_CONFLICT",
      "EDITOR_DIRTY",
      "EDITOR_CHANGED",
      "EDITOR_OPEN",
      "EDITOR_BUSY",
      "OPERATION_IN_PROGRESS",
    ].includes(code)
  )
    return 5;
  if (["WAIT_TIMEOUT", "CONNECTION_LOST", "INVALID_RESPONSE", "EDITOR_TIMEOUT"].includes(code))
    return 7;
  return fallback;
}
const ProfileSchema = z
  .object({
    clientProof: z.string().regex(/^[a-f0-9]{64}$/u),
    token: z.string().min(32).max(128).optional(),
    instanceId: z.string().uuid().optional(),
    libraryId: z.string().uuid().optional(),
  })
  .strict();
async function readProfile(path: string): Promise<Profile> {
  const bytes = await readFile(path);
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return ProfileSchema.parse(JSON.parse(text));
  } catch {
    throw new AutomationError(
      "PROFILE_INVALID",
      "CLI 配对配置无法解析。请保留原配置；如有备份，请恢复同一 profile。不要重新提交结果未知的旧任务。",
    );
  }
}
async function loadOrCreateProfile(path: string): Promise<Profile> {
  try {
    return await readProfile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const candidate = { clientProof: randomBytes(32).toString("hex") };
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFileAtomic(temp, JSON.stringify(candidate), { mode: 0o600 });
    try {
      await link(temp, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  } finally {
    await unlink(temp).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
  return readProfile(path);
}
