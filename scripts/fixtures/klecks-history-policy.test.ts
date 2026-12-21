import { describe, expect, it } from "vitest";
import { composeHistoryStateData } from "../../vendor/klecks/src/app/script/klecks/history/compose-history-state-data";
import type { THistoryEntry } from "../../vendor/klecks/src/app/script/klecks/history/history.types";
import { trimHostHistory } from "../../vendor/klecks/src/app/script/klecks/history/host-history-policy";
import { KlHistory } from "../../vendor/klecks/src/app/script/klecks/history/kl-history";

const entries = (): THistoryEntry[] => [
  {
    timestamp: 0,
    memoryEstimateBytes: 1,
    data: {
      projectId: { value: "a" },
      size: { width: 1, height: 1 },
      selection: { value: [] },
      activeLayerId: "l",
      layerMap: {
        l: {
          name: "base",
          opacity: 1,
          isVisible: true,
          hasClipping: false,
          mixModeStr: "source-over",
          index: 0,
          tiles: [{ fill: "white" }],
        },
      },
    },
  },
  ...[1, 2, 3, 4].map((index) => ({
    timestamp: index,
    memoryEstimateBytes: 1,
    data: { layerMap: { l: { name: `step${index}` } } },
  })),
];
describe("host undo history policy", () => {
  it("always selects the only layer, including old focus metadata, without adding undo steps", () => {
    const oldest = composeHistoryStateData([entries()[0]!.data]);
    const history = new KlHistory({
      oldest,
      hostPolicy: { maxUndoSteps: 10, maxEstimatedBytes: 1000 },
    });
    history.setActiveLayer("l", []);
    expect(history.getSelectedLayers()).toEqual(["l"]);
    expect(history.canUndo()).toBe(false);
    const snapshot = history.exportSnapshot();
    snapshot.entries[0]!.hostSelectedLayerIds = [];
    expect(KlHistory.fromSnapshot(snapshot).getSelectedLayers()).toEqual(["l"]);
  });

  it("permits empty selection with multiple layers but not after returning to one layer", () => {
    const oldest = composeHistoryStateData([entries()[0]!.data]);
    oldest.layerMap.second = { ...oldest.layerMap.l!, index: 1 };
    const history = new KlHistory({
      oldest,
      hostPolicy: { maxUndoSteps: 10, maxEstimatedBytes: 1000 },
    });
    history.setActiveLayer("l", []);
    expect(history.getSelectedLayers()).toEqual([]);
    history.push({ layerMap: { l: {} } });
    expect(history.getSelectedLayers()).toEqual(["l"]);
    history.decreaseIndex();
    expect(history.getSelectedLayers()).toEqual([]);
    history.increaseIndex();
    expect(history.getSelectedLayers()).toEqual(["l"]);
  });
  it("compacts only the oldest excess steps while preserving the newest steps", () => {
    const original = entries();
    const result = trimHostHistory(original, { maxUndoSteps: 2, maxEstimatedBytes: 1000 });
    expect(result).toHaveLength(3);
    expect(result[0]?.data.layerMap?.l?.name).toBe("step2");
    expect(result[2]?.data.layerMap?.l?.name).toBe("step4");
    expect(original).toHaveLength(5);
  });
  it("keeps all entries inside the declared budget and terminates for an oversized base", () => {
    const original = entries();
    expect(trimHostHistory(original, { maxUndoSteps: 10, maxEstimatedBytes: 1000 })).toEqual(
      original,
    );
    expect(trimHostHistory(original, { maxUndoSteps: 10, maxEstimatedBytes: 1 })).toHaveLength(1);
  });
  it("budgets the prior pixels separately from the current document and trims older undo", () => {
    const oldest = composeHistoryStateData([entries()[0]!.data]);
    const history = new KlHistory({
      oldest,
      hostPolicy: { maxUndoSteps: 10, maxEstimatedBytes: 10, softUndoBudget: true },
    });
    history.setUndoAdmissionFailure(() => {
      throw new Error("Undo budget exhausted");
    });
    const green = { layerMap: { l: { tiles: [{ fill: "green" }] } } };
    const blue = { layerMap: { l: { tiles: [{ fill: "blue" }] } } };
    history.push(green);
    history.push(blue);
    expect(history.getEntries()).toHaveLength(2);
    history.decreaseIndex();
    expect(history.getComposed().layerMap.l?.tiles).toEqual([{ fill: "green" }]);
    history.increaseIndex();
    expect(history.getComposed().layerMap.l?.tiles).toEqual([{ fill: "blue" }]);
  });
  it("keeps the latest undo when one edit exceeds the soft target", () => {
    const history = new KlHistory({
      oldest: composeHistoryStateData([entries()[0]!.data]),
      hostPolicy: { maxUndoSteps: 10, maxEstimatedBytes: 1, softUndoBudget: true },
    });
    history.setUndoAdmissionFailure(() => {
      throw new Error("Undo budget exhausted");
    });
    history.push({ layerMap: { l: { tiles: [{ fill: "green" }] } } });
    history.push({ layerMap: { l: { tiles: [{ fill: "blue" }] } } });
    expect(history.getEntries()).toHaveLength(2);
    history.decreaseIndex();
    expect(history.getComposed().layerMap.l?.tiles).toEqual([{ fill: "green" }]);
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(true);
  });
});
