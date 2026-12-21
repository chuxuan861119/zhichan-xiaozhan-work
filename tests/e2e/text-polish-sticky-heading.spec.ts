import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test.use({ channel: "msedge", headless: true });

test("long final answers and the next waiting status share one transcript scroll area", async ({
  page,
}) => {
  const appCss = await readFile("src/renderer/src/app/app.css", "utf8");
  const polishCss = await readFile(
    "src/renderer/src/patents/ai-correction/text-polish-panel.css",
    "utf8",
  );
  const thinkingCss = await readFile(
    "src/renderer/src/patents/ai-correction/ai-thinking-feedback.css",
    "utf8",
  );
  await page.setContent(`<style>${appCss}\n${polishCss}\n${thinkingCss}</style>
    <div class="text-polish-panel" style="width:395px"><div class="text-polish-conversation">
      <div class="text-polish-conversation__messages" style="height:500px;flex:none" role="log">
        <article class="text-polish-conversation__message is-assistant">
          <div class="assistant-reply-body">${"<p class='assistant-prose-paragraph'>最终回答中的段落。</p>".repeat(90)}</div>
        </article>
        <section class="ai-thinking-feedback"><div class="ai-thinking-feedback__status"><strong role="status">正在处理</strong><small>已等待 2 秒</small></div></section>
      </div>
    </div></div>`);
  const log = page.getByRole("log");
  const answer = log.locator(".assistant-reply-body");
  const status = log.getByRole("status");
  await expect(answer.locator("p")).toHaveCount(90);
  expect(await answer.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
  await expect(answer.locator("p").first()).toBeInViewport();
  await expect(status).not.toBeInViewport();
  await log.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(status).toBeInViewport();
  await expect(answer.locator("p").last()).toBeInViewport();
  await expect(answer.locator("p").first()).not.toBeInViewport();
});
