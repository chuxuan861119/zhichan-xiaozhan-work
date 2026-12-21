// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, test } from "vitest";
import { AutomationTransport } from "../main/automation/transport.js";
import type { AutomationRequest } from "../shared/automation/protocol.js";
import { discover, runCli, send } from "./client.js";

const roots: string[] = [],
  transports: AutomationTransport[] = [];
afterEach(async () => {
  for (const transport of transports.splice(0)) await transport.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture(execute?: (request: AutomationRequest) => Promise<unknown>) {
  // macOS canonical temporary roots are long; leave room for the Unix socket name.
  const home = await mkdtemp(join(tmpdir(), "zc-"));
  roots.push(home);
  const transport = await startTransport(home, async (request) =>
    request.command === "version"
      ? { version: "test" }
      : execute
        ? execute(request)
        : Promise.reject(Object.assign(new Error("denied"), { code: "SCOPE_DENIED" })),
  );
  return { home, transport };
}
async function startTransport(
  home: string,
  execute: (request: AutomationRequest) => Promise<unknown>,
  libraryId: string = randomUUID(),
) {
  const transport = new AutomationTransport(
    home,
    {
      instanceId: randomUUID(),
      libraryId,
      protocolVersion: 2,
      version: "test",
      label: "isolated",
      pid: process.pid,
    },
    execute,
  );
  transports.push(transport);
  await transport.start();
  return transport;
}
test("corrupt and stale discovery records cannot hide a healthy instance", async () => {
  const { home, transport } = await fixture();
  await writeFile(join(home, "instances", `${randomUUID()}.json`), "{partial");
  const dead = {
    ...transport.descriptor,
    instanceId: randomUUID(),
    endpoint: join(home, "absent.sock"),
  };
  await writeFile(join(home, "instances", `${dead.instanceId}.json`), JSON.stringify(dead));
  expect((await discover(home)).map((item) => item.instanceId)).toEqual([
    transport.descriptor!.instanceId,
  ]);
});

test("discovers a connected instance whose version reply takes more than half a second", async () => {
  const { home } = await fixture();
  let probes = 0;
  let pendingReply: Promise<void> | undefined;
  const slow = await startTransport(home, async (request) => {
    expect(request.command).toBe("version");
    probes += 1;
    pendingReply = delay(750);
    await pendingReply;
    return { version: "test" };
  });
  try {
    const instances = await discover(home);
    expect(probes).toBe(1);
    expect(instances.map(({ instanceId }) => instanceId)).toContain(slow.descriptor?.instanceId);
  } finally {
    await pendingReply;
  }
});

test("discovery overlaps four probes but keeps the fifth queued", async () => {
  const home = await mkdtemp(join(tmpdir(), "zc-"));
  roots.push(home);
  let begin!: () => void;
  let markOverlap!: () => void;
  let unblock!: () => void;
  const firstProbe = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const overlapping = new Promise<boolean>((resolve) => {
    markOverlap = () => resolve(true);
  });
  const blocked = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let arrivals = 0;
  const reply = async () => {
    arrivals += 1;
    begin();
    if (arrivals === 4) markOverlap();
    await blocked;
    return { version: "test" };
  };
  const candidates: AutomationTransport[] = [];
  for (let index = 0; index < 5; index++) candidates.push(await startTransport(home, reply));
  const pending = discover(home);
  await firstProbe;
  const overlap = await Promise.race([overlapping, delay(300, false)]);
  // An unconstrained scan would also start the fifth, despite the first four staying blocked.
  await delay(100);
  const startedBeforeRelease = arrivals;
  unblock();
  const instances = await pending;
  expect(overlap).toBe(true);
  expect(startedBeforeRelease).toBe(4);
  expect(instances.map(({ instanceId }) => instanceId)).toEqual(
    expect.arrayContaining(candidates.map(({ descriptor }) => descriptor?.instanceId)),
  );
}, 15000);

test("discovery has a total deadline even when a peer sends a version reply in fragments", async () => {
  const { home, transport } = await fixture();
  const endpoint =
    process.platform === "win32" ? `\\\\.\\pipe\\zc-${randomUUID()}` : join(home, "fragment.sock");
  const instanceId = randomUUID();
  const body = Buffer.from(
    JSON.stringify({ ok: true, protocolVersion: 2, value: { version: "test" } }),
  );
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  const frame = Buffer.concat([header, body]);
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", () => {
      // The full, valid reply takes two seconds but never goes idle for 500 ms.
      let offset = 0;
      const timer = setInterval(() => {
        const next = Math.min(offset + 8, frame.length);
        socket.write(frame.subarray(offset, next));
        offset = next;
        if (offset === frame.length) socket.end();
      }, 250);
      socket.once("close", () => clearInterval(timer));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, resolve);
  });
  try {
    await writeFile(
      join(home, "instances", `${instanceId}.json`),
      JSON.stringify({
        ...transport.descriptor,
        instanceId,
        endpoint,
      }),
    );
    expect((await discover(home)).map(({ instanceId: id }) => id)).toEqual([
      transport.descriptor?.instanceId,
    ]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
test("an incomplete operation reply cannot extend the requested timeout", async () => {
  const { home, transport } = await fixture();
  const descriptor = transport.descriptor;
  if (!descriptor) throw new Error("Test transport failed to publish its descriptor");
  const endpoint =
    process.platform === "win32" ? `\\\\.\\pipe\\zc-${randomUUID()}` : join(home, "slow.sock");
  const body = Buffer.from(JSON.stringify({ ok: true, protocolVersion: 2, value: {} }));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  const frame = Buffer.concat([header, body]);
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", () => {
      // This valid reply takes longer than 700 ms, but consecutive chunks are only 200 ms apart.
      let offset = 0;
      const timer = setInterval(() => {
        const next = Math.min(offset + 8, frame.length);
        socket.write(frame.subarray(offset, next));
        offset = next;
        if (offset === frame.length) {
          clearInterval(timer);
          socket.end();
        }
      }, 200);
      socket.once("close", () => clearInterval(timer));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, resolve);
  });
  try {
    await expect(
      send(
        { ...descriptor, endpoint },
        "patent.create",
        {},
        { clientProof: "a".repeat(64) },
        "bounded-request",
        700,
      ),
    ).rejects.toMatchObject({
      code: "WAIT_TIMEOUT",
      details: { requestId: "bounded-request", command: "patent.create" },
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("remote scope refusal uses documented permission exit code", async () => {
  const { home } = await fixture();
  const lines: string[] = [];
  const code = await runCli(
    ["patent", "list", "--home", home, "--instance", transports[0]!.descriptor!.instanceId],
    { stdout: (s) => lines.push(s), stderr: () => {} },
  );
  expect(JSON.parse(lines.join("")).error.code).toBe("SCOPE_DENIED");
  expect(code).toBe(6);
});

test("reports an unknown command before discovering an instance", async () => {
  const home = await mkdtemp(join(tmpdir(), "zc-"));
  roots.push(home);
  const lines: string[] = [];
  expect(
    await runCli(["patent", "raed", "--home", home], {
      stdout: (line) => lines.push(line),
      stderr: () => {},
    }),
  ).toBe(2);
  expect(JSON.parse(lines.join(""))).toMatchObject({
    ok: false,
    error: { code: "INVALID_INPUT", message: expect.stringContaining("未知命令") },
  });
  expect(await readdir(home)).toEqual([]);
});

test("manual export to a missing parent reports the output path problem without a running app", async () => {
  const home = await mkdtemp(join(tmpdir(), "zc-"));
  roots.push(home);
  const lines: string[] = [];
  expect(
    await runCli(["manual", "--output", join(home, "missing", "manual.md"), "--json"], {
      stdout: (line) => lines.push(line),
      stderr: () => {},
    }),
  ).toBe(2);
  expect(JSON.parse(lines.join(""))).toMatchObject({
    ok: false,
    error: { code: "INVALID_INPUT", message: expect.stringContaining("--output") },
  });
  expect(await readdir(home)).toEqual([]);
});

test("manual export reports an existing output and leaves the file intact", async () => {
  const home = await mkdtemp(join(tmpdir(), "zc-"));
  roots.push(home);
  const path = join(home, "manual.md");
  await writeFile(path, "existing manual");
  const lines: string[] = [];
  expect(
    await runCli(["manual", "--output", path, "--json"], {
      stdout: (line) => lines.push(line),
      stderr: () => {},
    }),
  ).toBe(2);
  expect(JSON.parse(lines.join(""))).toMatchObject({ ok: false, error: { code: "OUTPUT_EXISTS" } });
  expect(await readFile(path, "utf8")).toBe("existing manual");
});

test.each(["not-a-number", "", "9007199254740993"])(
  "rejects invalid numeric flag %j before sending the command",
  async (offset) => {
    const received: AutomationRequest[] = [];
    const { home, transport } = await fixture(async (request) => {
      received.push(request);
      return {};
    });
    const instanceId = transport.descriptor?.instanceId;
    if (!instanceId) throw new Error("The fixture did not publish its instance");
    const lines: string[] = [];
    expect(
      await runCli(
        ["patent", "list", "--offset", offset, "--home", home, "--instance", instanceId],
        { stdout: (line) => lines.push(line), stderr: () => {} },
      ),
    ).toBe(2);
    expect(JSON.parse(lines.join(""))).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", message: expect.stringContaining("--offset") },
    });
    expect(received).toEqual([]);
  },
);

test("an unknown explicitly selected instance does not fall back to a healthy one", async () => {
  const received: AutomationRequest[] = [];
  const { home } = await fixture(async (request) => {
    received.push(request);
    return {};
  });
  const lines: string[] = [];
  expect(
    await runCli(["doctor", "--home", home, "--instance", randomUUID()], {
      stdout: (line) => lines.push(line),
      stderr: () => {},
    }),
  ).toBe(2);
  expect(JSON.parse(lines.join(""))).toMatchObject({
    ok: false,
    error: { code: "INSTANCE_NOT_FOUND" },
  });
  expect(received).toEqual([]);
});

test.each(["explicit", "bound"] as const)(
  "a healthy %s target does not probe unrelated instances",
  async (selection) => {
    const { home, transport } = await fixture(async (request) =>
      request.command === "pair.begin"
        ? { status: "authorized", token: "test-pairing-token-".repeat(3) }
        : { target: request.instanceId, authorized: Boolean(request.token) },
    );
    const descriptor = transport.descriptor;
    if (!descriptor) throw new Error("Missing target instance");
    const lines: string[] = [];
    const io = { stdout: (line: string) => lines.push(line), stderr: () => {} };
    if (selection === "bound") {
      expect(
        await runCli(["connect", "--home", home, "--instance", descriptor.instanceId], io),
      ).toBe(0);
      lines.length = 0;
    }
    let otherProbes = 0;
    await startTransport(home, async () => {
      otherProbes += 1;
      await delay(300);
      return { version: "other instance" };
    });
    const args = selection === "explicit" ? ["--instance", descriptor.instanceId] : [];
    expect(await runCli(["doctor", "--home", home, ...args], io)).toBe(0);
    expect(JSON.parse(lines.join(""))).toMatchObject({
      ok: true,
      value: { target: descriptor.instanceId, authorized: selection === "bound" },
    });
    expect(otherProbes).toBe(0);
  },
);

test.each([false, true])(
  "an explicitly chosen different instance never receives the bound token (same library=%s)",
  async (sameLibrary) => {
    const { home, transport } = await fixture(async (request) =>
      request.command === "pair.begin"
        ? { status: "authorized", token: "test-pairing-token-".repeat(3) }
        : { authorized: Boolean(request.token) },
    );
    const primary = transport.descriptor;
    if (!primary) throw new Error("Missing bound instance");
    const observed: { command: string; hadToken: boolean }[] = [];
    const secondary = (
      await startTransport(
        home,
        async (request) => {
          if (request.command === "version") return { version: "other instance" };
          observed.push({ command: request.command, hadToken: Boolean(request.token) });
          if (request.command === "pair.begin") return { status: "pending", pairId: randomUUID() };
          return { authorized: Boolean(request.token) };
        },
        sameLibrary ? primary.libraryId : undefined,
      )
    ).descriptor;
    if (!secondary) throw new Error("Missing explicitly selected instance");
    const lines: string[] = [];
    const io = { stdout: (line: string) => lines.push(line), stderr: () => {} };
    expect(await runCli(["connect", "--instance", primary.instanceId, "--home", home], io)).toBe(0);
    lines.length = 0;
    expect(await runCli(["connect", "--home", home], io)).toBe(2);
    expect(JSON.parse(lines.join(""))).toMatchObject({ error: { code: "INSTANCE_REQUIRED" } });
    const target = ["--instance", secondary.instanceId, "--home", home];
    expect(await runCli(["doctor", ...target], io)).toBe(0);
    expect(await runCli(["connect", ...target], io)).toBe(4);
    expect(observed).toEqual([
      { command: "doctor", hadToken: false },
      { command: "pair.begin", hadToken: false },
    ]);
    lines.length = 0;
    expect(await runCli(["doctor", "--home", home], io)).toBe(0);
    expect(JSON.parse(lines.join(""))).toMatchObject({ value: { authorized: true } });
    await transport.close();
    lines.length = 0;
    expect(await runCli(["doctor", "--home", home], io)).toBe(4);
    expect(JSON.parse(lines.join(""))).toMatchObject({ error: { code: "AUTH_REQUIRED" } });
    expect(observed).toHaveLength(2);
  },
);

test("connect reports an approved but unsaved profile and can retry with the same identity", async () => {
  const proofs: string[] = [];
  const token = "fixture-secret-for-pairing-save-test";
  let path = "";
  const { home, transport } = await fixture(async (request) => {
    if (request.command !== "pair.begin" || !request.clientProof)
      throw new Error("Unexpected request");
    proofs.push(request.clientProof);
    if (proofs.length === 1) {
      // Keep the original identity but block its path after the app accepts this pairing.
      await rename(path, `${path}.original`);
      await mkdir(path);
    }
    return { status: "authorized", token };
  });
  path = join(home, "profiles", "default.json");
  const descriptor = transport.descriptor;
  if (!descriptor) throw new Error("Test transport failed to publish its descriptor");
  const args = ["connect", "--home", home, "--instance", descriptor.instanceId];
  const lines: string[] = [];
  const io = {
    stdout: (line: string) => lines.push(line),
    stderr: (line: string) => lines.push(line),
  };
  expect(await runCli(args, io)).toBe(2);
  expect(JSON.parse(lines.join("")).error).toMatchObject({
    code: "PROFILE_SAVE_FAILED",
    message: expect.stringContaining("已批准"),
    details: { approved: true, saved: false, instanceId: descriptor.instanceId },
  });
  expect(lines.join("")).not.toContain(token);
  await rename(path, `${path}.blocker`);
  await rename(`${path}.original`, path);
  lines.length = 0;
  expect(await runCli(args, io)).toBe(0);
  expect(proofs).toHaveLength(2);
  expect(proofs[0]).toBe(proofs[1]);
  expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
    token,
    clientProof: proofs[0],
    instanceId: descriptor.instanceId,
  });
  expect(lines.join("")).not.toContain(token);
});

test.each(["syntax", "schema", "encoding"])(
  "a damaged profile (%s) keeps its original file and does not reconnect",
  async (kind) => {
    const received: AutomationRequest[] = [];
    const { home, transport } = await fixture(async (request) => {
      received.push(request);
      return {};
    });
    const descriptor = transport.descriptor;
    if (!descriptor) throw new Error("Test transport failed to publish its descriptor");
    const dir = join(home, "profiles");
    const path = join(dir, "default.json");
    const token = "fixture-token-for-profile-test-only";
    const valid = JSON.stringify({
      token,
      clientProof: "a".repeat(64),
      libraryId: descriptor.libraryId,
      instanceId: descriptor.instanceId,
    });
    const bytes = Buffer.from(
      kind === "syntax"
        ? valid.slice(0, -1)
        : kind === "schema"
          ? JSON.stringify({ token })
          : valid,
    );
    if (kind === "encoding") bytes[bytes.indexOf(token) + token.length - 1] = 255;
    await mkdir(dir, { recursive: true });
    await writeFile(path, bytes);
    const lines: string[] = [];
    const code = await runCli(["doctor", "--home", home, "--instance", descriptor.instanceId], {
      stdout: (line) => lines.push(line),
      stderr: (line) => lines.push(line),
    });
    expect(await readFile(path)).toEqual(bytes);
    expect(lines.join("")).not.toContain(token);
    expect(code).toBe(2);
    expect(received).toEqual([]);
    expect(JSON.parse(lines.join("")).error).toMatchObject({
      code: "PROFILE_INVALID",
      message: expect.stringContaining("保留原配置"),
    });
  },
);

test.each(["blocked-home", "blocked-profile"] as const)(
  "reports %s as unavailable local profile storage without sending a request",
  async (kind) => {
    const root = await mkdtemp(join(tmpdir(), "zc-"));
    roots.push(root);
    const home = kind === "blocked-home" ? join(root, "blocked home") : root;
    if (kind === "blocked-home") await writeFile(home, "keep original file");
    else await mkdir(join(home, "profiles", "default.json"), { recursive: true });
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await runCli(["patent", "create", "--home", home], {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    });
    expect(code).toBe(2);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      ok: false,
      error: { code: "PROFILE_STORAGE_UNAVAILABLE", details: { sent: false } },
    });
    expect(stderr).toEqual([]);
    if (kind === "blocked-home") expect(await readFile(home, "utf8")).toBe("keep original file");
    else expect(await readdir(join(home, "profiles"))).toEqual(["default.json"]);
  },
);

test("a healthy instance with no profile binding is reported as needing authorization", async () => {
  const { home } = await fixture();
  const lines: string[] = [];
  expect(
    await runCli(["patent", "list", "--home", home, "--profile", "new-profile"], {
      stdout: (line) => lines.push(line),
      stderr: () => {},
    }),
  ).toBe(4);
  expect(JSON.parse(lines.join(""))).toMatchObject({ ok: false, error: { code: "AUTH_REQUIRED" } });
});

test("a missing JSON input is not reported as a stopped application", async () => {
  const received: AutomationRequest[] = [];
  const { home, transport } = await fixture(async (request) => {
    received.push(request);
    return {};
  });
  const lines: string[] = [];
  expect(
    await runCli(
      [
        "patent",
        "create",
        "--input",
        join(home, "missing.json"),
        "--home",
        home,
        "--instance",
        transport.descriptor!.instanceId,
      ],
      { stdout: (line) => lines.push(line), stderr: () => {} },
    ),
  ).toBe(2);
  expect(JSON.parse(lines.join(""))).toMatchObject({
    ok: false,
    error: { code: "INVALID_INPUT", message: expect.stringContaining("输入文件不存在") },
  });
  expect(received).toEqual([]);
  await expect(readdir(join(home, "profiles", "requests"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("an incomplete success receipt cannot be reported as a committed mutation", async () => {
  // A handler that finishes without a result serializes an envelope with no value.
  const { home, transport } = await fixture(async () => undefined);
  const descriptor = transport.descriptor!;
  const lines: string[] = [];
  const code = await runCli(
    [
      "patent",
      "create",
      "--home",
      home,
      "--instance",
      descriptor.instanceId,
      "--request-id",
      "incomplete-receipt",
    ],
    { stdout: (line) => lines.push(line), stderr: () => {} },
  );
  expect(code).toBe(7);
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines.join(""))).toMatchObject({
    ok: false,
    error: {
      code: "INVALID_RESPONSE",
      details: { command: "patent.create", requestId: "incomplete-receipt" },
    },
  });
});

test("a malformed error receipt retains the original request identity", async () => {
  const { transport } = await fixture(async () => {
    throw Object.assign(new Error("no result"), { code: 123 });
  });
  await expect(
    send(
      transport.descriptor!,
      "patent.create",
      {},
      { clientProof: "a".repeat(64) },
      "invalid-error-receipt",
      1000,
    ),
  ).rejects.toMatchObject({
    code: "INVALID_RESPONSE",
    details: { command: "patent.create", requestId: "invalid-error-receipt" },
  });
});
test("simultaneous first connect creates one intact client profile", async () => {
  const identities = new Set<string>();
  const { home, transport } = await fixture(async (request) => {
    identities.add(request.clientProof!);
    return { status: "pending" };
  });
  const io = { stdout: () => {}, stderr: () => {} };
  const codes = await Promise.all([
    runCli(["connect", "--home", home, "--instance", transport.descriptor!.instanceId], io),
    runCli(["connect", "--home", home, "--instance", transport.descriptor!.instanceId], io),
  ]);
  expect(codes).toEqual([4, 4]);
  expect(identities.size).toBe(1);
  expect(
    identities.has(
      JSON.parse(await readFile(join(home, "profiles", "default.json"), "utf8")).clientProof,
    ),
  ).toBe(true);
});
test.each(["", "中".repeat(129)])("rejects an invalid request ID before journaling", async (id) => {
  const received: AutomationRequest[] = [];
  const { home, transport } = await fixture(async (request) => {
    received.push(request);
    return {};
  });
  const descriptor = transport.descriptor;
  if (!descriptor) throw new Error("Test transport failed to publish its descriptor");
  const lines: string[] = [];
  expect(
    await runCli(
      ["patent", "create", "--request-id", id, "--home", home, "--instance", descriptor.instanceId],
      { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) },
    ),
  ).toBe(2);
  expect(received).toEqual([]);
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0] ?? "").error).toMatchObject({
    code: "INVALID_REQUEST_ID",
    message: expect.stringContaining("--request-id"),
  });
  await expect(readdir(join(home, "profiles", "requests"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("long Unicode request IDs retain separate journal entries", async () => {
  const { home, transport } = await fixture(async () => ({}));
  const ids = ["中".repeat(127) + "甲", "中".repeat(127) + "乙"];
  for (const id of ids) {
    expect(
      await runCli(
        [
          "patent",
          "create",
          "--name",
          "日志测试",
          "--patent-type",
          "invention",
          "--home",
          home,
          "--instance",
          transport.descriptor!.instanceId,
          "--request-id",
          id,
        ],
        { stdout: () => {}, stderr: () => {} },
      ),
    ).toBe(0);
  }
  const directory = join(home, "profiles", "requests");
  const entries = await Promise.all(
    (await readdir(directory)).map(async (file) =>
      JSON.parse(await readFile(join(directory, file), "utf8")),
    ),
  );
  expect(entries.map((entry) => entry.requestId).sort()).toEqual(ids.sort());
});
test("identical request IDs in different profiles or libraries keep separate retry records", async () => {
  const primary = await fixture(async () => ({}));
  const secondary = await fixture(async () => ({}));
  const primaryDescriptor = primary.transport.descriptor!;
  const secondaryDescriptor = secondary.transport.descriptor!;
  await writeFile(
    join(primary.home, "instances", `${secondaryDescriptor.instanceId}.json`),
    JSON.stringify(secondaryDescriptor),
  );
  for (const [profile, descriptor] of [
    ["default", primaryDescriptor],
    ["second", primaryDescriptor],
    ["default", secondaryDescriptor],
    ["default", primaryDescriptor],
  ] as const) {
    const code = await runCli(
      [
        "patent",
        "create",
        "--home",
        primary.home,
        "--profile",
        profile,
        "--instance",
        descriptor.instanceId,
        "--request-id",
        "scope-retry",
      ],
      { stdout: () => {}, stderr: () => {} },
    );
    expect(code).toBe(0);
  }
  const directory = join(primary.home, "profiles", "requests");
  const entries = await Promise.all(
    (await readdir(directory)).map(async (file) =>
      JSON.parse(await readFile(join(directory, file), "utf8")),
    ),
  );
  expect(entries).toHaveLength(3);
  expect(entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ profile: "default", libraryId: primaryDescriptor.libraryId }),
      expect.objectContaining({ profile: "second", libraryId: primaryDescriptor.libraryId }),
      expect.objectContaining({ profile: "default", libraryId: secondaryDescriptor.libraryId }),
    ]),
  );
  expect(JSON.stringify(entries)).not.toMatch(/clientProof|accessKey|token/);
});
test("an unwritable request journal reports that the current write was not sent", async () => {
  const received: AutomationRequest[] = [];
  const { home, transport } = await fixture(async (request) => {
    received.push(request);
    return {};
  });
  const profileDirectory = join(home, "profiles");
  const blockedJournal = join(profileDirectory, "requests");
  await mkdir(profileDirectory, { recursive: true });
  await writeFile(blockedJournal, "preserve-existing-file");
  const descriptor = transport.descriptor;
  if (!descriptor) throw new Error("Test transport failed to publish its descriptor");
  const lines: string[] = [];
  const code = await runCli(
    [
      "patent",
      "create",
      "--request-id",
      "blocked-write",
      "--home",
      home,
      "--instance",
      descriptor.instanceId,
    ],
    { stdout: (line) => lines.push(line), stderr: () => {} },
  );
  expect(received).toEqual([]);
  expect(await readFile(blockedJournal, "utf8")).toBe("preserve-existing-file");
  expect(code).toBe(2);
  expect(JSON.parse(lines.join("")).error).toMatchObject({
    code: "REQUEST_JOURNAL_UNAVAILABLE",
    message: expect.stringContaining("本次命令未发送"),
    details: { requestId: "blocked-write", command: "patent.create", sent: false },
  });
});

test.each([
  { label: "directory", bytes: undefined, message: "普通文件" },
  { label: "encoding", bytes: Buffer.from([0xff]), message: "UTF-8" },
  { label: "JSON syntax", bytes: Buffer.from('{"name":}'), message: "JSON 格式" },
])("reports the local $label input error before dispatching a write", async (example) => {
  const received: AutomationRequest[] = [];
  const { home, transport } = await fixture(async (request) => {
    received.push(request);
    return {};
  });
  const descriptor = transport.descriptor;
  if (!descriptor) throw new Error("Test transport failed to publish its descriptor");
  const path = example.bytes ? join(home, "input.json") : home;
  if (example.bytes) await writeFile(path, example.bytes);
  const lines: string[] = [];
  const args = ["patent", "create", "--home", home, "--instance", descriptor.instanceId];
  expect(
    await runCli([...args, "--input", path], {
      stdout: (line) => lines.push(line),
      stderr: () => {},
    }),
  ).toBe(2);
  expect(received).toEqual([]);
  await expect(readdir(join(home, "profiles", "requests"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(JSON.parse(lines.join("")).error).toMatchObject({
    code: "INVALID_INPUT",
    message: expect.stringContaining(example.message),
  });
});

test("UTF-8 BOM input preserves Chinese text and oversized files are rejected before sending", async () => {
  const received: AutomationRequest[] = [];
  const { home, transport } = await fixture(async (request) => {
    received.push(request);
    return {};
  });
  const input = join(home, "input.json");
  await writeFile(input, '\uFEFF{"patentType":"invention","name":"中文题目"}');
  const lines: string[] = [];
  const io = { stdout: (s: string) => lines.push(s), stderr: () => {} };
  const args = [
    "patent",
    "create",
    "--input",
    input,
    "--home",
    home,
    "--instance",
    transport.descriptor!.instanceId,
  ];
  expect(await runCli(args, io)).toBe(0);
  expect(received[0]!.payload.name).toBe("中文题目");
  await writeFile(input, Buffer.alloc(16 * 1024 * 1024 + 1));
  lines.length = 0;
  expect(await runCli(args, io)).toBe(2);
  expect(JSON.parse(lines.join("")).error.code).toBe("TOO_LARGE");
  expect(received).toHaveLength(1);
  await writeFile(input, Buffer.from([123, 34, 110, 97, 109, 101, 34, 58, 34, 255, 34, 125]));
  lines.length = 0;
  expect(await runCli(args, io)).toBe(2);
  expect(received).toHaveLength(1);
});
test("socket errors after sending report an uncertain operation with its original request ID", async () => {
  const { Socket } = await import("node:net");
  const { vi } = await import("vitest");
  const { home, transport } = await fixture();
  const original = Socket.prototype.write;
  const write = vi.spyOn(Socket.prototype, "write").mockImplementation(function (
    this: import("node:net").Socket,
    ...args: Parameters<typeof original>
  ) {
    const body = args[0];
    if (Buffer.isBuffer(body) && body.toString().includes('"requestId":"reset-request"'))
      queueMicrotask(() =>
        this.emit("error", Object.assign(new Error("reset"), { code: "ECONNRESET" })),
      );
    return original.apply(this, args);
  });
  try {
    await expect(
      send(
        transport.descriptor!,
        "patent.create",
        {},
        { clientProof: "a".repeat(64) },
        "reset-request",
        1000,
      ),
    ).rejects.toMatchObject({
      code: "CONNECTION_LOST",
      details: { requestId: "reset-request", command: "patent.create" },
    });
  } finally {
    write.mockRestore();
  }
});

test.each([
  { args: ["status"], error: "INVALID_OPERATION_LOCATOR" },
  { args: ["cancel", "--request-id", "original"], error: "INVALID_OPERATION_LOCATOR" },
  { args: ["status", "--id", "d6a52ee3-6ded-4916-8076-7126464c63b1"], error: "APP_NOT_RUNNING" },
])("operation $args reports $error with no running instance", async ({ args, error }) => {
  const home = await mkdtemp(join(tmpdir(), "zc-"));
  roots.push(home);
  const lines: string[] = [];
  expect(
    await runCli(["operation", ...args, "--home", home], {
      stdout: (line) => lines.push(line),
      stderr: () => {},
    }),
  ).toBe(2);
  expect(JSON.parse(lines.join(""))).toMatchObject({ ok: false, error: { code: error } });
  if (error === "INVALID_OPERATION_LOCATOR") expect(await readdir(home)).toEqual([]);
});

test.each([
  { action: "status", args: ["--request-id", "missing-command"], input: undefined },
  {
    action: "cancel",
    args: ["--id", "d6a52ee3-6ded-4916-8076-7126464c63b1"],
    input: { requestId: "mixed-locator", command: "patent.export" },
  },
])("operation $action rejects an invalid locator locally", async (example) => {
  let received = 0;
  const { home, transport } = await fixture(async () => {
    received += 1;
    return {};
  });
  const descriptor = transport.descriptor;
  if (!descriptor) throw new Error("Test transport failed to publish its descriptor");
  const extra: string[] = [];
  if (example.input) {
    const input = join(home, "mixed-locator.json");
    await writeFile(input, JSON.stringify(example.input));
    extra.push("--input", input);
  }
  const lines: string[] = [];
  const code = await runCli(
    [
      "operation",
      example.action,
      ...example.args,
      ...extra,
      "--home",
      home,
      "--instance",
      descriptor.instanceId,
    ],
    { stdout: (line) => lines.push(line), stderr: () => {} },
  );
  expect(received).toBe(0);
  expect(code).toBe(2);
  expect(JSON.parse(lines.join("")).error).toMatchObject({
    code: "INVALID_OPERATION_LOCATOR",
    message: expect.stringContaining("--request-id 和 --command"),
  });
  await expect(readdir(join(home, "profiles", "requests"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test.each([
  {
    action: "status",
    args: ["--request-id", "original-apply", "--command", "change.apply"],
    operation: { requestId: "original-apply", command: "change.apply" },
    guidance: "使用相同参数重试查询",
  },
  {
    action: "cancel",
    args: ["--id", "d6a52ee3-6ded-4916-8076-7126464c63b1"],
    operation: { id: "d6a52ee3-6ded-4916-8076-7126464c63b1" },
    guidance: "先查询原任务状态",
  },
])("operation $action preserves the target when its reply is invalid", async (example) => {
  const requests: AutomationRequest[] = [];
  const { home, transport } = await fixture(async (request) => {
    requests.push(request);
    // The transport sends a response envelope, but there is no usable result in it.
    return undefined;
  });
  const descriptor = transport.descriptor;
  if (!descriptor) throw new Error("Test transport failed to publish its descriptor");
  const lines: string[] = [];
  const code = await runCli(
    [
      "operation",
      example.action,
      ...example.args,
      "--home",
      home,
      "--instance",
      descriptor.instanceId,
    ],
    { stdout: (line) => lines.push(line), stderr: () => {} },
  );
  expect(code).toBe(7);
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request).toMatchObject({
    command: `operation.${example.action}`,
    payload: example.operation,
  });
  expect(request?.requestId).not.toBe("original-apply");
  expect(JSON.parse(lines.join("")).error).toMatchObject({
    code: "INVALID_RESPONSE",
    message: expect.stringContaining(example.guidance),
    details: {
      command: `operation.${example.action}`,
      requestId: request?.requestId,
      operation: example.operation,
    },
  });
});

test("documented DOCX session flag reaches the protocol unchanged", async () => {
  const received: AutomationRequest[] = [];
  const { home, transport } = await fixture(async (request) => {
    received.push(request);
    return {};
  });
  const sessionId = randomUUID();
  expect(
    await runCli(
      [
        "docx",
        "preview",
        "--session-id",
        sessionId,
        "--home",
        home,
        "--instance",
        transport.descriptor!.instanceId,
      ],
      { stdout: () => {}, stderr: () => {} },
    ),
  ).toBe(0);
  expect(received[0]).toMatchObject({ command: "docx.preview", payload: { sessionId } });
});

test("new global mutations persist retry metadata without recording credentials", async () => {
  const { home, transport } = await fixture(async () => ({}));
  const input = join(home, "probe.json");
  await writeFile(
    input,
    JSON.stringify({ profileId: randomUUID(), apiKey: "fixture-secret-never-log" }),
  );
  expect(
    await runCli(
      [
        "global",
        "models",
        "set-key",
        "--input",
        input,
        "--request-id",
        "global-key-once",
        "--home",
        home,
        "--instance",
        transport.descriptor!.instanceId,
      ],
      { stdout: () => {}, stderr: () => {} },
    ),
  ).toBe(0);
  const directory = join(home, "profiles", "requests");
  const files = await readdir(directory);
  expect(files).toHaveLength(1);
  const journal = await readFile(join(directory, files[0]!), "utf8");
  expect(JSON.parse(journal)).toMatchObject({
    command: "global.models.set-key",
    requestId: "global-key-once",
  });
  expect(journal).not.toContain("fixture-secret-never-log");
});

test("renewal and exact-request polling report pending without a mutation journal or token disclosure", async () => {
  const pairId = randomUUID();
  let approved = false;
  const { home, transport } = await fixture(async (request) => {
    if (request.command === "pair.poll") {
      expect(request.payload.id).toBe(pairId);
      return approved
        ? { status: "authorized", token: "private-session-token", creationRemaining: 5 }
        : { status: "pending", pairId };
    }
    return { status: "pending", pairId };
  });
  const lines: string[] = [];
  const io = { stdout: (s: string) => lines.push(s), stderr: () => {} };
  const target = ["--home", home, "--instance", transport.descriptor!.instanceId];
  expect(await runCli(["pair", "renew-create", ...target], io)).toBe(4);
  expect(await runCli(["pair", "poll", "--id", pairId, ...target], io)).toBe(4);
  await expect(readdir(join(home, "profiles", "default", "requests"))).rejects.toThrow();
  approved = true;
  lines.length = 0;
  expect(await runCli(["pair", "poll", "--id", pairId, ...target], io)).toBe(0);
  expect(JSON.parse(lines.join("")).value).toEqual({ status: "authorized", creationRemaining: 5 });
  expect(lines.join("")).not.toContain("private-session-token");
});

test("failed operation receipts preserve documented conflict exit codes", async () => {
  const { home, transport } = await fixture(async () => ({
    status: "failed",
    result: { ok: false, error: { code: "REVISION_CONFLICT", message: "stale" } },
  }));
  const output: string[] = [];
  expect(
    await runCli(
      ["change", "apply", "--home", home, "--instance", transport.descriptor!.instanceId],
      { stdout: (s) => output.push(s), stderr: () => {} },
    ),
  ).toBe(5);
  expect(JSON.parse(output.join("")).value.result.error.code).toBe("REVISION_CONFLICT");
});

test("asset preview flag and JSON produce the same strict payload", async () => {
  const received: AutomationRequest[] = [];
  const { home, transport } = await fixture(async (request) => {
    received.push(request);
    return {};
  });
  const handle = randomUUID();
  const input = join(home, "preview.json");
  await writeFile(input, JSON.stringify({ assetHandle: handle }));
  const common = [
    "asset",
    "preview",
    "--home",
    home,
    "--instance",
    transport.descriptor!.instanceId,
  ];
  const io = { stdout: () => {}, stderr: () => {} };
  expect(await runCli([...common, "--asset-handle", handle], io)).toBe(0);
  expect(await runCli([...common, "--input", input], io)).toBe(0);
  expect(received.map((r) => r.payload)).toEqual([
    { assetHandle: handle },
    { assetHandle: handle },
  ]);
});
