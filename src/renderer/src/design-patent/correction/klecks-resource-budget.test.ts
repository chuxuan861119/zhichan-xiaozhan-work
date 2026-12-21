import { describe, expect, it } from "vitest";
import { KlecksResourceBudget } from "./klecks-resource-budget";

describe("editor allocation reservations", () => {
  it("uses OS headroom relative to the already-resident image and updates it as pressure changes", () => {
    const gib = 1024 ** 3;
    let retained = 3 * gib;
    const budget = new KlecksResourceBudget(() => retained);
    budget.updateAvailableMemory(6 * gib);
    const release = budget.reserve(4 * gib);
    retained += gib;
    expect(() => budget.reserve(gib)).toThrow();
    release();
    budget.updateAvailableMemory(0);
    expect(() => budget.reserve(1)).toThrow();
    budget.updateAvailableMemory(6 * gib);
    budget.reserve(5 * gib)();
  });
  it("allows editing and saving a supported 5472x3072 image without counting working buffers twice", () => {
    const rgba = 5472 * 3072 * 4;
    // History, layer canvas and the two display/compositor buffers are already resident.
    const budget = new KlecksResourceBudget(() => rgba * 4);
    const save = budget.reserve((rgba + rgba) * 4);
    save();
    const edit = budget.reserve(rgba * 6 + rgba * 2);
    edit();
    expect(() => budget.reserve(2 * 1024 ** 3)).toThrow(/资源预算/);
  });
  it("accounts concurrent work and releases exactly once", () => {
    const budget = new KlecksResourceBudget(() => 100, {
      limitBytes: 1000,
      baselineBytes: 100,
      retainedMultiplier: 2,
    });
    const first = budget.reserve(400);
    expect(budget.estimate()).toBe(700);
    expect(() => budget.reserve(400)).toThrow(/资源预算/);
    first();
    first();
    expect(budget.estimate()).toBe(300);
    const second = budget.reserve(700);
    expect(budget.estimate()).toBe(1000);
    second();
  });
  it("rechecks retained history growth instead of caching the initial size", () => {
    let retained = 100;
    const budget = new KlecksResourceBudget(() => retained, {
      limitBytes: 1000,
      baselineBytes: 100,
      retainedMultiplier: 2,
    });
    const release = budget.reserve(300);
    retained = 400;
    expect(() => budget.reserve(1)).toThrow();
    release();
    expect(budget.estimate()).toBe(900);
  });
  it.each([NaN, -1, Infinity, Number.MAX_SAFE_INTEGER])(
    "rejects invalid or unaffordable reservations %s",
    (value) => {
      const budget = new KlecksResourceBudget(() => 0, {
        limitBytes: 1000,
        baselineBytes: 0,
        retainedMultiplier: 1,
      });
      expect(() => budget.reserve(value)).toThrow();
      expect(budget.estimate()).toBe(0);
    },
  );
});
