import { expect, test } from "vitest";
import { createColumnMirror } from "./dual-column-mirror";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Missing fixture node");
  return value;
}

function fixture(markup: string, kind: "page" | "ruler" = "ruler") {
  const live = document.createElement("div");
  if (kind === "ruler") live.className = "document-structure-ruler";
  live.innerHTML = markup;
  const mirror = createColumnMirror(live);
  const observer = new MutationObserver(() => {});
  observer.observe(live, { attributes: true, childList: true, characterData: true, subtree: true });
  return { live, copy: mirror.element, sync: () => mirror.sync(observer.takeRecords()) };
}

test("updates marker state in place without detaching the ruler or its labels", () => {
  const { live, copy, sync } = fixture(
    '<div class="document-structure-ruler__panel"><button data-active="false" style="top: 20px"><span>权利要求1</span></button></div>',
  );
  const marker = copy.querySelector("button");
  const label = copy.querySelector("span");
  const liveMarker = required(live.querySelector("button"));
  liveMarker.dataset.active = "true";
  liveMarker.style.top = "30px";
  live.setAttribute("data-navigation", "true");
  live.setAttribute("data-center-marker", "1");
  live.style.transform = "translateY(200px)";
  live.firstElementChild?.setAttribute("style", "clip-path: inset(20px)");
  sync();
  expect(copy.querySelector("button")).toBe(marker);
  expect(copy.querySelector("span")).toBe(label);
  expect(marker?.dataset.active).toBe("true");
  expect(marker?.style.top).toBe("30px");
  expect(copy.getAttributeNames()).toEqual(["class"]);
  expect(copy.firstElementChild?.hasAttribute("style")).toBe(false);
});

test("text edits touch only their own mirrored text node", () => {
  const { live, copy, sync } = fixture(
    "<main><p>第一段</p><p>第二段</p><p>第三段</p></main>",
    "page",
  );
  const first = copy.querySelector("p");
  const last = copy.querySelector("p:last-child");
  const observer = new MutationObserver(() => {});
  observer.observe(copy, { attributes: true, childList: true, characterData: true, subtree: true });
  required(live.querySelector("p:nth-child(2)")?.firstChild).nodeValue = "第二段更新";
  sync();
  expect(copy.isEqualNode(live)).toBe(true);
  expect(copy.querySelector("p")).toBe(first);
  expect(copy.querySelector("p:last-child")).toBe(last);
  expect(observer.takeRecords().map(({ type }) => type)).toEqual(["characterData"]);
  observer.disconnect();
});

test("preserves neighbors on inserts, reorders and removals while sanitizing new content", () => {
  const { live, copy, sync } = fixture(
    '<div role="textbox" contenteditable="true"><p>甲</p><p>乙</p><p>丙</p></div>',
    "page",
  );
  const [a, b, c] = Array.from(copy.querySelectorAll("p"));
  const parent = required(live.firstElementChild);
  parent.firstElementChild?.after(required(parent.lastElementChild));
  const inserted = document.createElement("p");
  inserted.innerHTML =
    '<span id="unique" tabindex="0" role="button" contenteditable="true">丁</span>';
  parent.insertBefore(inserted, parent.lastElementChild);
  sync();
  expect([...copy.querySelectorAll("p")].map((element) => element.textContent)).toEqual([
    "甲",
    "丙",
    "丁",
    "乙",
  ]);
  expect(copy.querySelector("p")).toBe(a);
  expect(copy.querySelector("p:nth-child(2)")).toBe(c);
  expect(copy.querySelector("p:last-child")).toBe(b);
  expect(copy.querySelector("span")?.outerHTML).toBe('<span contenteditable="false">丁</span>');
  expect(copy.firstElementChild?.getAttribute("contenteditable")).toBe("false");
  parent.removeAttribute("contenteditable");
  parent.firstElementChild?.remove();
  sync();
  expect(copy.querySelector("p")).toBe(c);
  expect(a?.parentNode).toBeNull();
  expect(copy.firstElementChild?.hasAttribute("contenteditable")).toBe(false);
});

test("reconciles a branch removed and changed outside the mirror before reinsertion", () => {
  const { live, copy, sync } = fixture("<div><p>甲</p><p>乙</p></div><aside></aside>", "page");
  const first = required(live.querySelector("p"));
  first.remove();
  sync();
  first.textContent = "移回来的段落";
  required(live.querySelector("aside")).append(first);
  sync();
  expect(copy.isEqualNode(live)).toBe(true);
});
