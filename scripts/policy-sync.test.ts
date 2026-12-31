import { createHash, webcrypto } from "node:crypto";
import seed from "../resources/ipc-data-center/policy/seed.json";
import "../resources/ipc-data-center/policy/trusted.js";
import "../resources/ipc-data-center/policy/policy-core.js";

test("accepts legacy cache upgrades and rejects stale or damaged policy pages", async () => {
  const files = new Map<string, string>();
  const version = seed.version + 1;
  const rows = Array.from({ length: 101 }, (_, i) => ({
    ...seed.items[0]!,
    id: "entry-" + i,
    url: "https://www.cnipa.gov.cn/test/" + i,
  }));
  function publish(v: number, corrupt = false) {
    const pages = [rows.slice(0, 100), rows.slice(100)].map((part, index) => {
      const body = JSON.stringify(part);
      const name = "page-" + createHash("sha256").update(body).digest("hex") + ".json";
      files.set(name, corrupt && index === 1 ? body + " " : body);
      return name;
    });
    files.set(
      "catalog.json",
      JSON.stringify({ version: v, updated: seed.updated, count: 101, pages }),
    );
  }
  const request = vi.fn(
    async (name: string) => new Response(files.get(name), { status: files.has(name) ? 200 : 404 }),
  );
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("crypto", webcrypto);
  const interval = vi.spyOn(window, "setInterval");
  const listener = vi.spyOn(window, "addEventListener");
  document.body.setAttribute("data-policy-site", "");
  const key = "patent-policies-v1";
  localStorage.setItem(
    key,
    JSON.stringify({
      feed: { ...seed, version, items: rows.slice(0, 1) },
      time: Date.now(),
    }),
  );
  try {
    publish(version);
    await import("../resources/ipc-data-center/policy/reader.js");
    const root = document.querySelector("#policyReader > div")!.shadowRoot!;
    const button = root.querySelector<HTMLButtonElement>("#refresh")!;
    const status = () => root.querySelector("#sync")!.textContent!;
    await vi.waitFor(() => expect(status()).toContain("本地预览"));
    async function check(count: number, ok: boolean) {
      request.mockClear();
      button.click();
      button.click();
      await vi.waitFor(() => expect(button.disabled).toBe(false));
      expect(request).toHaveBeenCalledTimes(count);
      expect(status()).toContain(ok ? "本地预览" : "同步失败");
      expect(status()).toContain("v" + (version + 1));
      expect(root.querySelector("#count")!.textContent).toContain("101 条");
    }
    rows[100]!.title = "仅更新最后一页";
    publish(version + 1);
    await check(2, true);
    await check(1, true);
    publish(version);
    await check(1, false);
    rows[100]!.title = "未经升版";
    publish(version + 1);
    await check(2, false);
    publish(version + 2, true);
    await check(2, false);
    rows[100]!.id = rows[0]!.id;
    publish(version + 2);
    await check(2, false);
    files.clear();
    await check(1, false);
  } finally {
    interval.mock.calls.forEach((args, i) => {
      if (args[1] === 1200000) window.clearInterval(interval.mock.results[i]?.value);
    });
    for (const [name, fn] of listener.mock.calls)
      if (name === "online" || name === "message") window.removeEventListener(name, fn);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.removeItem(key);
    document.body.removeAttribute("data-policy-site");
    document.getElementById("policyReader")?.remove();
  }
});

test("desktop policy sync runs at startup, every 20 minutes and on reconnect without toolbar controls", async () => {
  vi.resetModules();
  const key = "patent-policies-v1-auto";
  localStorage.setItem(key, "off");
  sessionStorage.removeItem("patent-policies-v1-failed");
  const request = vi.fn(async (name: string) => {
    if (name === "policy/seed.json") return Response.json(seed);
    if (name === "policy/texts.json") return Response.json({});
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", request);
  const interval = vi.spyOn(window, "setInterval");
  const listener = vi.spyOn(window, "addEventListener");
  document.body.setAttribute("data-policy-background", "");
  try {
    await import("../resources/ipc-data-center/policy/reader.js");
    const root = document.querySelector("#policyReader > div")!.shadowRoot!;
    const requests = () => request.mock.calls.filter(([url]) => url === "policy/catalog.json");
    await vi.waitFor(() => expect(requests()).toHaveLength(1));
    expect(root.querySelector("#autoSync")).toBeNull();
    expect(root.querySelector("header")!.textContent).toBe("专利政策");
    expect(interval.mock.calls.some((args) => args[1] === 1200000)).toBe(true);
    await vi.waitFor(() =>
      expect(root.querySelector<HTMLButtonElement>("#refresh")!.disabled).toBe(false),
    );
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(requests()).toHaveLength(2));
  } finally {
    interval.mock.calls.forEach((args, i) => {
      if (args[1] === 1200000) window.clearInterval(interval.mock.results[i]?.value);
    });
    for (const [name, fn] of listener.mock.calls)
      if (name === "online" || name === "message") window.removeEventListener(name, fn);
    document.body.removeAttribute("data-policy-background");
    document.getElementById("policyReader")?.remove();
    localStorage.removeItem(key);
    sessionStorage.removeItem("patent-policies-v1-failed");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

test("desktop sync accepts matching text pages and keeps the last good text on a mismatched update", async () => {
  vi.resetModules();
  vi.stubGlobal("crypto", webcrypto);
  const files = new Map<string, string>();
  function page(value: unknown) {
    const data = JSON.stringify(value);
    const name = "page-" + createHash("sha256").update(data).digest("hex") + ".json";
    files.set("policy/" + name, data);
    return name;
  }
  const item = {
    ...seed.items[0]!,
    id: "new-notice",
    title: "新增政策",
    url: "https://www.cnipa.gov.cn/test/notice",
  };
  const { id, title, url, published } = item;
  function publish(v: number, source: string) {
    files.set(
      "policy/catalog.json",
      JSON.stringify({
        version: seed.version + v,
        updated: seed.updated,
        count: 1,
        pages: [page([item])],
        textPages: [
          page([
            {
              id,
              title,
              url: source,
              published,
              paragraphs: ["第一段", "第二段 <script>示例</script> " + v],
            },
          ]),
        ],
      }),
    );
  }
  vi.stubGlobal("fetch", async (name: string) =>
    name === "policy/seed.json"
      ? Response.json(seed)
      : new Response(files.get(name), { status: files.has(name) ? 200 : 404 }),
  );
  const interval = vi.spyOn(window, "setInterval");
  const listener = vi.spyOn(window, "addEventListener");
  const key = "patent-policies-v1-failed";
  sessionStorage.removeItem(key);
  const open = () =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: window,
        origin: "patent-app://app",
        data: { source: "ipc-data-host", action: "show-policy" },
      }),
    );
  try {
    publish(1, url);
    await import("../resources/ipc-data-center/policy/reader.js");
    const root = document.querySelector("#policyReader > div")!.shadowRoot!;
    open();
    const body = () => root.querySelector("article")!.textContent;
    await vi.waitFor(() => expect(body()).toContain("第二段 <script>示例</script> 1"));
    expect(root.querySelector("article script")).toBeNull();
    publish(2, url + "/wrong");
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(sessionStorage.getItem(key)).not.toBeNull());
    open();
    expect(body()).toContain("第二段 <script>示例</script> 1");
    publish(2, url);
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(body()).toContain("第二段 <script>示例</script> 2"));
  } finally {
    interval.mock.calls.forEach((args, i) => {
      if (args[1] === 1200000) window.clearInterval(interval.mock.results[i]?.value);
    });
    for (const [event, fn] of listener.mock.calls)
      if (event === "online" || event === "message") window.removeEventListener(event, fn);
    document.getElementById("policyReader")?.remove();
    sessionStorage.removeItem(key);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
