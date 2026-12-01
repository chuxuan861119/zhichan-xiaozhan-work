/** Match the compact tablet dual-view chrome without changing document page settings. */
export const TABLET_DUAL_MIN_PANE_WIDTH = 240;
export const TABLET_DUAL_RULER_SPACE = 24;
export const TABLET_DUAL_RAIL_SPACE = 28;
export function fitTabletDualPane(
  paneWidth: number,
  pageWidth: number,
  chrome = 0,
  hasRuler = true,
) {
  const pageAvailableWidth = Math.max(
    0,
    paneWidth - chrome - (hasRuler ? TABLET_DUAL_RULER_SPACE : 0) - TABLET_DUAL_RAIL_SPACE - 1,
  );
  const fitScale = Math.min(1, pageAvailableWidth / pageWidth);
  return {
    initialRailSpace: "constrained" as const,
    pageAvailableWidth,
    fitScale,
    fitZoomPercent: Math.floor(fitScale * 100),
  };
}
