import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useDrawingFileDrop } from "./drawing-file-drop";

afterEach(cleanup);

function renderDropTarget(enabled: boolean, cadActive: boolean) {
  const receive = vi.fn(),
    reject = vi.fn(),
    existing = vi.fn();
  function Fixture() {
    const drop = useDrawingFileDrop({ enabled, cadActive, onFiles: receive, onError: reject });
    return (
      <div {...drop.handlers}>
        <textarea aria-label="测试编辑器" data-testid="editor" onDrop={existing} />
        {drop.hint && <p role="status">{drop.hint}</p>}
      </div>
    );
  }
  render(<Fixture />);
  return { target: screen.getByTestId("editor"), receive, reject, existing };
}

test.each([
  [true, false, ["a.DWG", "b.dwg"], "import"],
  [true, false, ["a.DXF", "b.dxf"], "import"],
  [true, true, ["a.dxf"], "import"],
  [true, false, ["a.dxf", "b.dwg"], "import"],
  [true, false, ["a.pdf"], "existing"],
  [true, false, ["a.jpg"], "existing"],
  [false, false, ["a.dxf"], "existing"],
  [true, true, ["a.pdf"], "import"],
  [true, true, ["a.png", "b.jpg"], "import"],
  [true, false, ["a.dwg", "b.jpg"], "reject"],
  [true, true, ["a.dwg", "b.pdf"], "reject"],
  [true, false, ["a.dxf", "b.pdf"], "reject"],
  [true, true, ["a.dxf", "b.png"], "reject"],
  [true, false, ["a.dxf", "b.txt"], "reject"],
  [true, true, ["a.txt"], "reject"],
] as const)(
  "routes dropped files by active workspace (%s %s %s)",
  (enabled, cadActive, names, outcome) => {
    const { target, receive, reject, existing } = renderDropTarget(enabled, cadActive);
    const files = names.map((n) => new File(["synthetic"], n));
    fireEvent.drop(target, { dataTransfer: { files, types: ["Files"] } });
    expect(receive).toHaveBeenCalledTimes(outcome === "import" ? 1 : 0);
    if (outcome === "import") expect(receive).toHaveBeenCalledWith(files);
    expect(reject).toHaveBeenCalledTimes(outcome === "reject" ? 1 : 0);
    expect(existing).toHaveBeenCalledTimes(outcome === "existing" ? 1 : 0);
  },
);

test.each([
  ["application/dxf", true],
  ["image/vnd.dxf", true],
  ["application/x-dxf", true],
  ["image/vnd.dwg", true],
  ["application/octet-stream", true],
  ["", true],
  ["application/pdf", false],
  ["image/png", false],
  ["text/plain", false],
] as const)("recognizes a CAD drag before filenames are exposed (%s)", (type, accepted) => {
  const { target } = renderDropTarget(true, false);
  const dataTransfer = {
    files: [],
    types: ["Files"],
    items: [{ kind: "file", type }],
    dropEffect: "none",
  };
  expect(fireEvent.dragOver(target, { dataTransfer })).toBe(!accepted);
  expect(dataTransfer.dropEffect).toBe(accepted ? "copy" : "none");
  if (accepted) expect(screen.getByRole("status").textContent).toContain("DXF");
  else expect(screen.queryByRole("status")).toBeNull();
});

test("offers to open CAD when a visible DXF filename has no CAD MIME", () => {
  const { target } = renderDropTarget(true, false);
  const file = new File(["synthetic"], "draft.DXF", { type: "text/plain" });
  expect(fireEvent.dragOver(target, { dataTransfer: { files: [file], types: ["Files"] } })).toBe(
    false,
  );
  expect(screen.getByRole("status").textContent).toContain("DXF");
});
