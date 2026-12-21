import { act, fireEvent, render, screen } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { AIRevision, listAIRevisionIds } from "../../editor/extensions/ai-revision";
import * as dialogs from "../../shared/app-dialog";
import { AssistantReviewBar } from "./assistant-review-bar";

function fixture() {
  return new Editor({
    extensions: [StarterKit, AIRevision],
    content:
      '<p>前<span data-ai-revision-id="a" data-ai-revision-kind="delete">旧</span><span data-ai-revision-id="a" data-ai-revision-kind="insert">新</span>中<span data-ai-revision-id="b" data-ai-revision-kind="insert">补</span>后</p>',
  });
}
const button = (name: string) => screen.getByRole("button", { name });

test("navigation follows document order, groups replacement pairs, and wraps in both directions", () => {
  const editor = fixture();
  const ui = render(<AssistantReviewBar editor={editor} label="说明书" />);
  try {
    expect(screen.getByText("说明书")).toBeTruthy();
    for (const [action, expected] of [
      ["下一处修订", "旧新"],
      ["下一处修订", "补"],
      ["下一处修订", "旧新"],
      ["上一处修订", "补"],
    ] as const) {
      fireEvent.click(button(action));
      expect(
        editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to),
      ).toBe(expected);
    }
    fireEvent.click(button("全部接受"));
    expect(editor.state.doc.textContent).toBe("前新中补后");
    expect(screen.queryByRole("button", { name: "全部接受" })).toBeNull();
    act(() => {
      editor.commands.undo();
    });
    expect(listAIRevisionIds(editor)).toEqual(["a", "b"]);
  } finally {
    ui.unmount();
    editor.destroy();
  }
});

test.each(["switch", "edit", "cancel", "confirm"])(
  "reject all is in More; delayed decision is scoped to the original document: %s",
  async (mode) => {
    const original = fixture(),
      other = fixture();
    const ui = render(<AssistantReviewBar editor={original} label="说明书" />);
    let decide!: (answer: boolean) => void;
    const confirmation = vi.spyOn(dialogs, "confirmAppAction").mockImplementation(
      () =>
        new Promise((resolve) => {
          decide = resolve;
        }),
    );
    try {
      expect(screen.queryByRole("menuitem", { name: "全部撤回" })).toBeNull();
      fireEvent.click(button("更多修订操作"));
      fireEvent.click(screen.getByRole("menuitem", { name: "全部撤回" }));
      expect(confirmation).toHaveBeenCalledOnce();
      if (mode === "switch") {
        ui.rerender(<AssistantReviewBar editor={other} label="权利要求书" />);
        ui.rerender(<AssistantReviewBar editor={original} label="说明书" />);
      }
      if (mode === "edit")
        act(() => {
          original.view.dispatch(original.state.tr.insertText("头", 1));
        });
      await act(async () => {
        decide(mode !== "cancel");
      });
      expect(listAIRevisionIds(original)).toEqual(mode === "confirm" ? [] : ["a", "b"]);
      expect(listAIRevisionIds(other)).toEqual(["a", "b"]);
      if (mode === "confirm") expect(original.state.doc.textContent).toBe("前旧中后");
    } finally {
      confirmation.mockRestore();
      ui.unmount();
      original.destroy();
      other.destroy();
    }
  },
);
