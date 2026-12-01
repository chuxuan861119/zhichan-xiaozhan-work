import { useLayoutEffect } from "react";
import { isTabletLayout } from "../../shared/tablet-input";
import { usePatentFunctionRail } from "./function-rail-context";

/** Start each tablet CAD visit pinned; explicit changes remain usable during that visit. */
export function TabletCadRailEntry({ active }: { active: boolean }) {
  const { pin } = usePatentFunctionRail();
  useLayoutEffect(() => {
    if (!active) return;
    let applied = false;
    const apply = () => {
      if (applied || !isTabletLayout()) return;
      applied = true;
      pin();
    };
    apply();
    window.addEventListener("workbench-tablet-metrics", apply);
    return () => window.removeEventListener("workbench-tablet-metrics", apply);
  }, [active, pin]);
  return null;
}
