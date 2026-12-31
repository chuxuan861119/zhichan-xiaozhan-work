import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readPolicyFile } from "./policy-file.js";

const root = resolve("resources/ipc-data-center");
const source = (name: string) => JSON.parse(readFileSync(resolve(root, "policy", name), "utf8"));

test("each bundled policy links to the corresponding source text", () => {
  const texts = source("texts.json");
  const { items } = source("seed.json");
  expect(Object.keys(texts)).toHaveLength(items.length);
  for (const { id, title, url, published } of items) {
    expect(texts[id]).toMatchObject({ title, url, published });
    expect(texts[id].paragraphs.join("").trim().length).toBeGreaterThan(0);
  }
});

test("preview and save use the verified Beijing PDF offline", async () => {
  const file = { id: "bj-preexam-2026-12-04", index: 0 };
  for (const save of [true, false]) {
    const { bytes, extension } = await readPolicyFile(file, save, root);
    expect(extension).toBe("pdf");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      "6585c22c7fa7d84f7f8f3bc210d0a13f014d61416d9b3c7e1ece0751b8124c0c",
    );
  }
});

test("rejects unreviewed URLs, unavailable files and HTML served as PDF", async () => {
  const file = { id: "sc-preexam", index: 0 };
  const request = vi.fn(async () => new Response("<html>file unavailable</html>"));
  vi.stubGlobal("fetch", request);
  try {
    await expect(
      readPolicyFile({ ...file, url: "https://example.com/" }, false, root),
    ).rejects.toThrow();
    await expect(readPolicyFile({ ...file, index: 1 }, true, root)).rejects.toThrow();
    await expect(readPolicyFile({ id: "hn-priority", index: 0 }, false, root)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    await expect(readPolicyFile(file, false, root)).rejects.toThrow("附件格式错误");
    expect(request).toHaveBeenCalledWith(
      source("texts.json")[file.id].files[0].url,
      expect.objectContaining({
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
      }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
