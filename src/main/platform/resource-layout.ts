import { join } from "node:path";
import { isNetworkAiAvailable } from "../../shared/platform.js";

export function harnessRunner(
  isPackaged: boolean,
  platform: string,
  resourcesPath: string,
  outputPath: string,
  developmentNode: string | null,
) {
  if (!isNetworkAiAvailable(platform)) return undefined;
  const root = isPackaged ? resourcesPath : outputPath;
  const binary = platform === "win32" ? "node.exe" : "node";
  return {
    node: !isPackaged && developmentNode ? developmentNode : join(root, "cli/runtime", binary),
    dir: join(root, "harness"),
  };
}

/** Harmony's installed Electron runtime reports isPackaged=false and cwd="/". */
export function usesInstalledResources(isPackaged: boolean, platform: string): boolean {
  return isPackaged || platform === "openharmony" || platform === "ohos";
}

export function drawingRuntimeRoot(
  isPackaged: boolean,
  platform: string,
  resourcesPath: string,
  applicationPath: string,
): string {
  return join(
    usesInstalledResources(isPackaged, platform) ? resourcesPath : applicationPath,
    "resources",
    "drawing-converter",
  );
}
