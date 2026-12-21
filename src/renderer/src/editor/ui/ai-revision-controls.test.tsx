import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { EditorContent } from "@tiptap/react";
import { EditorCommandBus } from "../../app/command-bus";
import { createPatentExtensions } from "../extensions";
import { EditorContextMenus } from "./editor-context-menus";

function fixture(withReactContent = false) {
  const host = document.createElement("div");
  document.body.append(host);
  const editor = new Editor({
    element: host,
    extensions: createPatentExtensions(),
    content:
      '<p>前<span data-ai-revision-id="a" data-ai-revision-kind="insert">增加</span>中<span data-ai-revision-id="b" data-ai-revision-kind="delete">删除</span>后</p>',
  });
  const bus = new EditorCommandBus();
  bus.register("ai-controls", editor);
  const view = render(<>{withReactContent ? <EditorContent editor={editor} /> : null}</>);
  vi.spyOn(editor.view.dom, "getClientRects").mockReturnValue([
    new DOMRect(0, 0, 400, 200),
  ] as unknown as DOMRectList);
  vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({ left: 0, right: 10, top: 0, bottom: 20 });
  for (const span of editor.view.dom.querySelectorAll("[data-ai-revision-id]")) {
    const boxes =
      span.getAttribute("data-ai-revision-id") === "a"
        ? [new DOMRect(100, 50, 22, 21), new DOMRect(20, 85, 25, 21)]
        : [new DOMRect(130, 85, 40, 21)];
    vi.spyOn(span, "getClientRects").mockReturnValue(boxes as unknown as DOMRectList);
  }
  view.rerender(
    <>
      {withReactContent ? <EditorContent editor={editor} /> : null}
      <EditorContextMenus editor={editor} editorId="ai-controls" commandBus={bus} />
    </>,
  );
  return {
    editor,
    dispose: () => {
      try {
        view.unmount();
      } finally {
        editor.destroy();
        host.remove();
      }
    },
  };
}

test("each wrapped line has an actionable badge outside editable text; hover survives moving into actions", async () => {
  const { editor, dispose } = fixture();
  try {
    const page = within(document.body);
    await waitFor(() =>
      expect(page.getAllByRole("button", { name: "AI 新增修订" })).toHaveLength(2),
    );
    const badge = page.getByRole("button", { name: "AI 删除修订" });
    expect(editor.view.dom.contains(badge)).toBe(false);
    expect(page.queryByRole("button", { name: "拒绝此修订" })).toBeNull();
    fireEvent.mouseEnter(badge);
    const reject = page.getByRole("button", { name: "拒绝此修订" });
    fireEvent.mouseOut(badge, { relatedTarget: reject });
    fireEvent.mouseOver(reject, { relatedTarget: badge });
    expect(badge.getAttribute("aria-expanded")).toBe("true");
    fireEvent.mouseOut(reject, { relatedTarget: document.body });
    // The overlay allows crossing the gap between the badge and its buttons.
    await waitFor(() => expect(badge.getAttribute("aria-expanded")).toBe("false"));
    fireEvent.focus(badge);
    fireEvent.keyDown(badge, { key: "Escape" });
    expect(badge.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(badge);
    fireEvent.click(page.getByRole("button", { name: "拒绝此修订" }));
    expect(editor.getText()).toBe("前增加中删除后");
    expect(editor.view.dom.querySelector('[data-ai-revision-id="b"]')).toBeNull();
    expect(editor.view.dom.querySelector('[data-ai-revision-id="a"]')).not.toBeNull();
  } finally {
    dispose();
  }
});

test("closing Tiptap EditorContent with visible revision badges safely removes the overlay", async () => {
  const { dispose } = fixture(true);
  await waitFor(() =>
    expect(within(document.body).getAllByRole("button", { name: "AI 新增修订" })).toHaveLength(2),
  );
  expect(dispose).not.toThrow();
  expect(within(document.body).queryByRole("button", { name: "AI 删除修订" })).toBeNull();
});

test("floating selection toolbar resolves only intersecting revisions of a mixed selection", async () => {
  const { editor, dispose } = fixture();
  const showSelection = (from: number, to: number) => {
    act(() => {
      editor.commands.setTextSelection({ from, to });
      editor.view.dispatch(editor.state.tr.setMeta("selection-menu-ai-controls", "show"));
    });
    return within(document.querySelector('.editor-selection-menu [role="toolbar"]') as HTMLElement);
  };
  try {
    expect(showSelection(1, 2).queryByLabelText("接受选区修订")).toBeNull();
    const toolbar = showSelection(1, 4);
    expect(toolbar.getByLabelText("接受选区修订")).toBeTruthy();
    await act(async () => fireEvent.click(toolbar.getByLabelText("拒绝选区修订")));
    expect(editor.state.doc.textContent).toBe("前中删除后");
    expect(editor.view.dom.querySelector('[data-ai-revision-id="b"]')).not.toBeNull();
  } finally {
    dispose();
  }
});
