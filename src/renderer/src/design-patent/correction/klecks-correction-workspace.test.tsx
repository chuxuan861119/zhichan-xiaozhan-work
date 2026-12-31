import { render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { PatentSession } from "../../patents/patent-reducer";
import { KlecksCorrectionWorkspace } from "./klecks-correction-workspace";

const mocks = vi.hoisted(() => ({
  key: 0,
  create: vi.fn(),
  dispose: vi.fn(),
  attach: vi.fn(),
  release: vi.fn(),
  checkpoint: vi.fn(),
  setContainer: vi.fn(),
  panels: vi.fn(),
  apply: vi.fn(async () => 2),
}));
vi.mock("../../patents/patent-context", () => ({
  usePatents: () => ({
    attachDesignEditorFrame: mocks.attach,
    releaseDesignEditorFrame: mocks.release,
    checkpointDesignEditor: mocks.checkpoint,
    applyDesignEditorImages: mocks.apply,
  }),
}));
vi.mock("./klecks-shared-frame", () => ({
  createSharedKlecksFrame: (input: unknown) => {
    mocks.create(input);
    return {
      ready: Promise.resolve(),
      dispose: mocks.dispose,
      setContainer: mocks.setContainer,
      setActive: vi.fn(),
      park: vi.fn(),
    };
  },
}));
vi.mock("./klecks-editor-panels", () => ({
  KlecksEditorPanels: (props: { canvas: React.ReactNode }) => {
    mocks.panels(props);
    return <section key={mocks.key}>{props.canvas}</section>;
  },
}));

it("repositions the retained kernel without disposing histories when the canvas container changes", async () => {
  window.patentApi = { assets: {} } as typeof window.patentApi;
  mocks.dispose.mockResolvedValue(undefined);
  const session = {
    patentId: "case",
    sessionId: "session",
    patent: {
      designPatent: {
        views: [{ viewId: "front", kind: "front", label: "主视图", assetId: "asset" }],
      },
      assets: [],
    },
  } as unknown as PatentSession;
  const view = render(<KlecksCorrectionWorkspace session={session} onAddImages={() => {}} />);
  await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
  const first = mocks.create.mock.calls[0]![0].container;
  mocks.key++;
  view.rerender(<KlecksCorrectionWorkspace session={session} onAddImages={() => {}} />);
  await waitFor(() => expect(mocks.setContainer.mock.calls.at(-1)?.[0]).not.toBe(first));
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.dispose).not.toHaveBeenCalled();
  expect(first.isConnected).toBe(false);
  view.unmount();
});

it("opens held images as case documents", async () => {
  window.patentApi = { assets: {} } as typeof window.patentApi;
  mocks.create.mockClear();
  const session = {
    patentId: "case",
    sessionId: "session",
    patent: {
      designPatent: {
        views: [{ viewId: "held", kind: "unassigned", label: "暂存图片", assetId: "asset" }],
      },
      assets: [],
    },
  } as unknown as PatentSession;
  const view = render(<KlecksCorrectionWorkspace session={session} onAddImages={() => {}} />);
  await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce());
  expect(mocks.panels.mock.calls.at(-1)?.[0].documents[0]).toMatchObject({
    viewId: "held",
    holding: true,
  });
  view.unmount();
});
it("uses the existing case-wide apply path rather than broadcasting current-image edits", async () => {
  window.patentApi = { assets: {} } as typeof window.patentApi;
  const session = {
    patentId: "case",
    sessionId: "session",
    patent: { designPatent: { views: [] }, assets: [] },
  } as unknown as PatentSession;
  const view = render(<KlecksCorrectionWorkspace session={session} onAddImages={() => {}} />);
  const props = mocks.panels.mock.calls.at(-1)![0];
  await props.onApplyAll();
  expect(mocks.apply).toHaveBeenCalledWith("case");
  view.unmount();
});
