export const HARMONY_DEVELOPMENT_RENDERER_URL = "http://127.0.0.1:5179/";

/** Set only by the explicit, local Harmony hot-reload launcher. */
export function harmonyDevelopmentRendererUrl(
  environment: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): string | undefined {
  return (platform === "openharmony" || platform === "ohos") &&
    environment.PATENT_WORKBENCH_TEST === "1" &&
    environment.PATENT_HARMONY_HOT_RELOAD_URL === HARMONY_DEVELOPMENT_RENDERER_URL
    ? HARMONY_DEVELOPMENT_RENDERER_URL
    : undefined;
}
