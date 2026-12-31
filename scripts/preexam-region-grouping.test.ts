import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { beforeEach, expect, test, vi } from "vitest";

const root = "resources/ipc-data-center/";
const municipalities = ["北京", "天津", "上海", "重庆"];

function loadList() {
  document.body.innerHTML = '<div id="protectionCenterContent"></div>';
  const context = createContext({
    document,
    localStorage,
    addEventListener: vi.fn(),
    workbenchUi: {
      replaceContent: (_element: HTMLElement, update: () => void) => update(),
    },
  });
  context.window = context;
  for (const file of ["js/db-preexam.js", "query-core.js", "app.js"])
    runInContext(readFileSync(root + file, "utf8"), context);
  return context;
}

beforeEach(() => localStorage.clear());

test("every province and autonomous region groups its centers, even when there is only one", () => {
  const context = loadList();
  runInContext("generateProtectionCenterList()", context);
  const database = context.protectionCenterDatabase as Record<string, Record<string, unknown>>;
  expect(
    Object.values(database).reduce((count, centers) => count + Object.keys(centers).length, 0),
  ).toBe(66);
  expect(document.getElementById("province-广东-content")?.textContent).toContain(
    "开平（水暖卫浴）知识产权快速维权中心",
  );
  for (const [region, centers] of Object.entries(database)) {
    const names = Object.keys(centers);
    const group = document.getElementById(`province-${region}-content`);
    if (municipalities.includes(region) && names.length === 1) {
      expect(group, region).toBeNull();
      expect(document.getElementById("protectionCenterContent")?.textContent).toContain(names[0]);
    } else {
      expect(group, region).not.toBeNull();
      expect(group?.classList.contains("hidden"), region).toBe(true);
      expect(group?.children.length, region).toBe(names.length);
      for (const name of names) expect(group?.textContent, region).toContain(name);
      expect(document.getElementById(`province-${region}-header`)?.textContent).toContain(
        `${names.length} 家中心`,
      );
    }
  }
});

test("each municipality is direct with one center and grouped with two; preferred regions still come first", () => {
  const context = loadList();
  for (const region of municipalities) {
    context.protectionCenterDatabase = { [region]: { 示例中心一: {} } };
    runInContext("generateProtectionCenterList()", context);
    expect(document.getElementById(`province-${region}-header`)).toBeNull();
    context.protectionCenterDatabase = { [region]: { 示例中心一: {}, 示例中心二: {} } };
    runInContext("generateProtectionCenterList()", context);
    expect(document.getElementById(`province-${region}-content`)?.children.length).toBe(2);
  }
  context.protectionCenterDatabase = { 山东: { 示例中心一: {} }, 河北: { 示例中心二: {} } };
  localStorage.setItem("preferredProtectionRegion", "河北");
  runInContext("generateProtectionCenterList()", context);
  expect(document.querySelector("#protectionCenterContent > :first-child")?.textContent).toContain(
    "河北",
  );
});

test("design-only centers open in LOC and stay out of both IPC result columns", () => {
  const context = loadList();
  const name = "开平（水暖卫浴）知识产权快速维权中心";
  const center = vi.fn();
  context.viewRevision = 0;
  context.locarnoView = { active: () => false, center };
  context.closeProtectionCenterModal = vi.fn();
  context.ipcDictionary = { E03C: "卫生设备" };
  runInContext("showProtectionCenterContent('广东', '" + name + "')", context);
  expect(center).toHaveBeenCalledWith("广东", name);
  const html = runInContext("generatePreExamHTMLForModal('E03C', '小类')", context);
  expect(html).toContain("广东省保护中心");
  expect(html).not.toContain(name);
});

test("wide region picker opens the selected province and keeps only its options visible", () => {
  const context = loadList();
  runInContext("generateProtectionCenterList()", context);
  for (const province of ["山东", "广东"]) {
    document.getElementById("province-" + province + "-header")!.click();
    expect(document.querySelectorAll(".center-options:not(.hidden)")).toHaveLength(1);
    expect(document.querySelector(".center-region[aria-expanded=true]")?.textContent).toContain(
      province,
    );
  }
  document.getElementById("province-广东-header")!.click();
  expect(document.querySelectorAll(".center-options:not(.hidden)")).toHaveLength(0);
});
