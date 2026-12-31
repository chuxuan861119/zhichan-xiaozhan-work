import { resolve } from "node:path";
import { createIpcDataProtocolHandler, resolveIpcDataRoot } from "./ipc-data-protocol.js";

test("uses installed Harmony resources instead of the runtime root cwd", () => {
  expect(
    resolveIpcDataRoot({
      isPackaged: false,
      platform: "openharmony",
      resourcesPath: "/bundle/resources",
      cwd: "/",
    }),
  ).toBe(resolve("/bundle/resources", "resources", "ipc-data-center"));
});

test("serves bundled data under its own origin and excludes application files", async () => {
  const handler = createIpcDataProtocolHandler(resolve("resources/ipc-data-center"));
  const response = await handler({ url: "patent-ipc://center/index.html" } as Request);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Security-Policy")).toContain("connect-src 'self'");
  for (const url of [
    "patent-ipc://other/index.html",
    "patent-ipc://center/%2e%2e%2fpackage.json",
    "patent-ipc://center/index.html?remote=1",
    "https://center/index.html",
  ]) {
    expect((await handler({ url } as Request)).status).toBe(404);
  }
  expect(
    resolveIpcDataRoot({ isPackaged: true, resourcesPath: "C:/app/resources", cwd: "C:/unused" }),
  ).toBe(resolve("C:/app/resources/resources/ipc-data-center"));
});

test("only the fixed policy feed is fetched without a redirect or user input", async () => {
  const fetchFeed = vi.fn().mockResolvedValue(new Response('{"schema":1}'));
  vi.stubGlobal("fetch", fetchFeed);
  try {
    const handler = createIpcDataProtocolHandler(resolve("resources/ipc-data-center"));
    const url = "patent-ipc://center/policy-feed.json";
    expect((await handler(new Request(url + "?q=secret"))).status).toBe(404);
    expect((await handler(new Request(url, { method: "POST" }))).status).toBe(404);
    expect(await (await handler(new Request(url))).json()).toEqual({ schema: 1 });
    expect(fetchFeed).toHaveBeenCalledTimes(1);
    expect(fetchFeed).toHaveBeenCalledWith(
      "https://zcxzz.cn/policies/v1.json",
      expect.objectContaining({ redirect: "error" }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test("policy requests only send fixed catalog or content hash paths", async () => {
  const handler = createIpcDataProtocolHandler(resolve("resources/ipc-data-center"));
  const base = "patent-ipc://center/policy/";
  const page = "page-" + "a".repeat(64) + ".json";
  const request = vi.fn(async () => new Response("[]"));
  vi.stubGlobal("fetch", request);
  try {
    for (const path of ["catalog.json?q=abc", "page-private.json", page + "#query"]) {
      expect((await handler({ url: base + path, method: "GET" } as Request)).status).toBe(404);
    }
    for (const path of ["catalog.json", page]) {
      const response = await handler(
        new Request(base + path, { headers: { "X-Private": "test" } }),
      );
      expect(response.status).toBe(200);
      expect(request).toHaveBeenCalledWith("https://zcxzz.cn/policies/" + path, {
        method: "GET",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
        signal: expect.anything(),
      });
    }
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
