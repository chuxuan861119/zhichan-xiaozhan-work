import { render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { AssistantReplyBody, replyPlainText } from "./assistant-reply-body";

test("keeps identical blocks, list entries and inline emphasis distinct when the reply updates", () => {
  const text = "- **同名**与**同名**\n- 同一部件\n- 同一部件";
  const view = render(<AssistantReplyBody text={text + "\n\n" + text} />);
  expect(view.container.querySelectorAll("li")).toHaveLength(6);
  expect(view.container.querySelectorAll("strong")).toHaveLength(4);
  view.rerender(<AssistantReplyBody text={text} />);
  expect(view.container.querySelectorAll("li")).toHaveLength(3);
  expect(replyPlainText(text)).toBe("同名与同名\n同一部件\n同一部件");
});

test("indents prose paragraphs independently without indenting headings or bullets", () => {
  const { container } = render(
    <AssistantReplyBody text={"**标题**\n第一段\n　　第二段\n- 项目"} />,
  );
  expect(
    Array.from(container.querySelectorAll(".assistant-prose-paragraph"), (p) => p.textContent),
  ).toEqual(["第一段", "第二段"]);
  expect(container.querySelector("strong")?.textContent).toBe("标题");
  expect(container.querySelector("ul > li")?.textContent).toBe("项目");
});

test("presents headings, quoted drafts and bullet items without markdown delimiters", () => {
  const text = "**替换写法：**\n\n> 这是原文。\n\n- 检索词一\n- 检索词二";
  const { container } = render(<AssistantReplyBody text={text} />);
  expect(container.querySelector("strong")?.textContent).toBe("替换写法：");
  expect(container.querySelector("blockquote")?.textContent).toBe("这是原文。");
  expect(container.querySelectorAll("li")).toHaveLength(2);
  expect(replyPlainText(text)).not.toMatch(/\*\*|^>/m);
});

test("renders numbered items as a list without renumbering or changing plain-text copy", () => {
  const text = "3. 第一项\n12. 第二项\n\n1.根据权利要求所述。";
  const { container } = render(<AssistantReplyBody text={text} />);
  const items = Array.from(container.querySelectorAll("ol > li"));
  expect(items.map((item) => [item.getAttribute("value"), item.textContent])).toEqual([
    ["3", "第一项"],
    ["12", "第二项"],
  ]);
  expect(container.querySelector("p.assistant-prose-paragraph")?.textContent).toBe(
    "1.根据权利要求所述。",
  );
  expect(replyPlainText(text)).toBe(text);
});

test("leaves technical expressions, literal code and user-provided HTML as text", () => {
  const text = "压力 > 5，a*b，2 ** 3；`**字面符号**`\n\n<img src=x>";
  const { container } = render(<AssistantReplyBody text={text} />);
  expect(container.textContent).toContain("压力 > 5，a*b，2 ** 3；**字面符号**");
  expect(container.querySelector("img")).toBeNull();
});

test("streaming feedback does not reparse a previously rendered long reply", () => {
  const text = "**标题**\n" + "正文和技术参数。\n".repeat(500);
  const split = vi.spyOn(String.prototype, "split");
  const view = (reasoning: string, reply = text) => (
    <div>
      <span>{reasoning}</span>
      <AssistantReplyBody text={reply} />
    </div>
  );
  const tree = render(view("起始"));
  const initialParses = split.mock.contexts.filter((ctx) => String(ctx) === text).length;
  for (let i = 0; i < 25; i++) tree.rerender(view(`正在分析 ${i}`));
  const streamedParses = split.mock.contexts.filter((ctx) => String(ctx) === text).length;
  split.mockRestore();
  expect(initialParses).toBeGreaterThan(0);
  expect(streamedParses).toBe(initialParses);
  expect(tree.container.textContent).toContain("正在分析 24");
  tree.rerender(view("已完成", "新回答"));
  expect(tree.container.querySelector(".assistant-reply-body")?.textContent).toBe("新回答");
});
