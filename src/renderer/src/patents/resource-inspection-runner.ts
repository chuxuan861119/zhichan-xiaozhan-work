import type { CanonicalPatent } from "../../../shared/patent/model";
import {
  mergeResourceHealth,
  RESOURCE_HEALTH_RULE_ID,
  type ResourceHealthResult,
  resourceLocations,
} from "../../../shared/patent-inspection/resource-health";
import type {
  InspectionMode,
  PatentInspectionReport,
} from "../../../shared/patent-inspection/types";
export type InspectionProgress = "text" | "resources";

type Runner = {
  inspect(patent: CanonicalPatent, mode?: InspectionMode): Promise<PatentInspectionReport>;
  cancel(): void;
  dispose(): void;
};
export function withResourceInspection(
  base: Runner,
  check: (patent: CanonicalPatent, signal: AbortSignal) => Promise<ResourceHealthResult>,
) {
  let current: AbortController | null = null;
  const cancel = () => {
    current?.abort();
    current = null;
    base.cancel();
  };
  return {
    cancel,
    dispose: () => {
      cancel();
      base.dispose();
    },
    async inspect(
      patent: CanonicalPatent,
      mode: InspectionMode = "full",
      onProgress?: (stage: InspectionProgress) => void,
    ) {
      cancel();
      const controller = new AbortController();
      current = controller;
      try {
        onProgress?.("text");
        const report = await base.inspect(patent, mode);
        controller.signal.throwIfAborted();
        if (mode !== "full" || !resourceLocations(patent).size) return report;
        onProgress?.("resources");
        const fileDeadline = new AbortController();
        const fileSignal = AbortSignal.any([controller.signal, fileDeadline.signal]);
        const stop = () => rejectStopped?.(new Error("图片核验已停止。"));
        let rejectStopped: ((error: Error) => void) | undefined;
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const aborted = new Promise<never>((_, reject) => {
          rejectStopped = reject;
          fileSignal.addEventListener("abort", stop, { once: true });
          timeout = setTimeout(() => fileDeadline.abort(), 16_000);
        });
        try {
          const result = await Promise.race([check(patent, fileSignal), aborted]);
          controller.signal.throwIfAborted();
          return mergeResourceHealth(report, patent, result);
        } catch {
          controller.signal.throwIfAborted();
          if (fileDeadline.signal.aborted) {
            return {
              ...report,
              degradedRules: report.degradedRules.map((rule) =>
                rule.ruleId === RESOURCE_HEALTH_RULE_ID
                  ? { ...rule, message: "图片核验超时，已保留正文检查结果，请稍后重试。" }
                  : rule,
              ),
            };
          }
          return report;
        } finally {
          clearTimeout(timeout);
          fileSignal.removeEventListener("abort", stop);
        }
      } finally {
        if (current === controller) current = null;
      }
    },
  };
}
