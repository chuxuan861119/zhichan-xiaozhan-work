// @vitest-environment node
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { createHarnessPreview } from "../../src/main/ai-correction/harness-preview";

const dir = resolve("tools/harness-p0");
const installed = existsSync(resolve(dir, "node_modules/@deepseek-ai/dsh-agent"));
const cases = [
  "valid",
  "unread",
  "stale",
  "wrong document",
  "duplicate",
  "second batch",
  "read only",
  "consent cancelled",
  "invalid response",
] as const;
test.runIf(installed).each(cases)(
  "real Harness revision gate: %s",
  async (scenario) => {
    const rows = Array.from({ length: scenario === "second batch" ? 17 : 1 }, (_, index) => ({
      text: "原词。",
      focus: { from: 0, to: 2 },
      blockId: randomUUID(),
      part: 0,
      structure: "正文",
      block: index + 1,
    }));
    let calls = 0;
    const activity: string[] = [];
    const harness = createHarnessPreview({ dir, node: process.execPath }, async (_, request) => {
      calls++;
      if (scenario === "consent cancelled") {
        request.onConsentChange?.(true);
        throw Object.assign(new Error("private"), { code: "AI_UPLOAD_CANCELLED" });
      }
      if (scenario === "invalid response") return { choices: [] };
      const ids = calls <= 3 ? rows.slice(0, 16) : rows.slice(16);
      const reading = calls % 3 === 1 && scenario !== "unread";
      const confirm = calls % 3 === 0;
      const addresses = ids.map(({ block }) => ({ document: 1, block }));
      const updates = addresses.map(({ block }) => ({
        document: scenario === "wrong document" ? 2 : 1,
        block,
        original: scenario === "stale" || calls === 5 ? "错误" : "原词",
        text: "新词",
      }));
      if (scenario === "duplicate") updates.push(updates[0]!);
      const args = reading ? addresses : confirm ? [{ summary: "已复核" }] : [{ updates }];
      return {
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              content: null,
              reasoning_content: "校验",
              tool_calls: args.map((arg, i) => ({
                id: "call" + calls + "_" + i,
                type: "function",
                function: {
                  name: reading ? "read" : confirm ? "confirm_edits" : "propose_edits",
                  arguments: JSON.stringify(arg),
                },
              })),
            },
          },
        ],
      };
    });
    const result = harness({
      edit: scenario !== "read only",
      signal: new AbortController().signal,
      limit: 50000,
      profile: {
        profileId: randomUUID(),
        providerId: "deepseek",
        model: "deepseek-chat",
        baseUrl: "https://api.deepseek.com",
        displayName: "测试",
      },
      apiKey: "local-only",
      question: "替换选中文字",
      history: [],
      remainingTime: () => 12000,
      checkRevision() {},
      onReasoning() {},
      onActivity(label) {
        activity.push(label);
      },
      snapshot: {
        bookKind: "description",
        scope: "selection",
        blocks: rows,
        activeTitle: "说明书",
        references: [],
      },
    });
    if (scenario === "consent cancelled" || scenario === "invalid response") {
      await expect(result).rejects.toThrow(
        scenario === "consent cancelled" ? "已取消发送" : "模型返回",
      );
      if (scenario === "consent cancelled") expect(activity.at(-1)).toContain("等待您确认");
      expect(calls).toBe(1);
      return;
    }
    if (scenario === "valid")
      await expect(result).resolves.toMatchObject({
        kind: "answer",
        documentEdits: [
          { blockId: rows[0]!.blockId, originalText: "原词。", replacement: "新词。" },
        ],
      });
    else await expect(result).rejects.toThrow();
    expect(calls).toBe(scenario === "second batch" ? 5 : scenario === "valid" ? 3 : 2);
  },
  20000,
);
