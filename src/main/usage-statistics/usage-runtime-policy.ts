import { isStartupIsolated } from "../settings/startup-service.js";

export function usageRuntimeAllowed(
  platform: string,
  packaged: boolean,
  argv: readonly string[] = process.argv,
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  // The Harmony HAP launcher owns this marker: vendor Electron returns false
  // for app.isPackaged even when its resources are installed inside a HAP.
  const installed =
    packaged || (isHarmonyPlatform(platform) && environment.PATENT_HARMONY_APP_PACKAGE === "1");
  return installed && !isStartupIsolated(platform, argv, environment);
}

import { isHarmonyPlatform } from "../../shared/platform.js";
