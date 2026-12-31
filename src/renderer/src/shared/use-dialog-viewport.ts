import { useEffect, useState } from "react";
import windowMetrics from "../../../../platforms/harmony/window-metrics.json";
import { isHarmonyPlatform } from "../../../shared/platform";

/** Desktop Chromium can retain layout height while the soft keyboard clips its visual viewport. */
export function useDialogViewport(open: boolean) {
  const [viewport, setViewport] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    if (!open || !window.visualViewport) return;
    const visual = window.visualViewport;
    const update = () => {
      const nativeInset = Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--harmony-content-inset-top"),
      );
      const nativeBottomInset =
        Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue(
            "--harmony-content-inset-bottom",
          ),
        ) || 0;
      const next =
        visual.height > 0 && (visual.height < window.innerHeight - 1 || visual.offsetTop > 0)
          ? {
              top: visual.offsetTop,
              // This runtime includes native chrome in VisualViewport height.
              // Tablets supply measured avoid areas; older adapters retain their
              // configured caption compensation until native metrics are available.
              height: Math.max(
                0,
                visual.height -
                  (isHarmonyPlatform()
                    ? Number.isFinite(nativeInset)
                      ? nativeInset + nativeBottomInset
                      : windowMetrics.captionHeight
                    : 0),
              ),
            }
          : null;
      setViewport((previous) =>
        previous?.height === next?.height && previous?.top === next?.top ? previous : next,
      );
    };
    update();
    visual.addEventListener("resize", update);
    visual.addEventListener("scroll", update);
    window.addEventListener("workbench-tablet-metrics", update);
    return () => {
      visual.removeEventListener("resize", update);
      visual.removeEventListener("scroll", update);
      window.removeEventListener("workbench-tablet-metrics", update);
    };
  }, [open]);
  return viewport;
}
