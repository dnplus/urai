import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeFixture } from "../../lib/fixture.ts";
import { base, create, ready, remove } from "./support.ts";

for (const count of [14, 26]) test(`a 7:7 TF tie with ${count} available conversations reaches the correct card`, async ({ page }) => {
  const home = mkdtempSync(join(tmpdir(), "urai-redraw-"));
  const root = join(home, ".codex/sessions");
  const digest = join(home, "digest.json"), summary = join(home, "summary.json");
  const paths = ["--summary", summary, "--digest", digest];
  const collect = (args: string[], input = "") => execFileSync("python3", ["public/collector/collect.py", ...args], {
    env: { ...process.env, HOME: home, CODEX_HOME: "", CLAUDE_CONFIG_DIR: "" }, encoding: "utf8", input,
  });
  try {
    await ready(page);
    const session = await create(page, "補抽測試");
    const script = await (await page.request.get("/collector/collect.py")).body();
    const hash = createHash("sha256").update(script).digest("hex");
    expect(script.equals(readFileSync("public/collector/collect.py"))).toBe(true);
    expect((await page.locator(".instruction-box").inputValue()).includes(hash)).toBe(true);
    expect(await (await page.request.get("/collector/SKILL.md")).text()).toContain("collect.py draw");
    const stamp = new Date(Date.now() - 86400000);
    mkdirSync(root, { recursive: true });
    for (let i = 0; i < count; i++) {
      const log = join(root, i + ".jsonl");
      const turns = ["建立測試案例 " + i, "已建立初稿。", "再調整一次。"];
      writeFileSync(log, turns.map((text, index) => JSON.stringify({
        timestamp: stamp.toISOString(), type: "response_item",
        payload: { type: "message", role: index === 1 ? "assistant" : "user", content: [{ type: "text", text }] },
      })).join("\n"));
      utimesSync(log, stamp, stamp);
    }
    collect(["scan", "--from", new Date(stamp.getTime() - 86400000).toISOString(), "--to", new Date().toISOString(),
      "--tz", "UTC", "--sources", "codex", "--tokscale", "off", "--out", digest]);
    const { observedPeriod, coverage, metrics, systemEvidence, candidates } = JSON.parse(readFileSync(digest, "utf8"));
    const tasks = candidates.map((c: { date: string }, i: number) => ({
      id: "T" + String(i + 1).padStart(3, "0"), date: c.date, source: "codex", context: "build",
      axes: { EI: "E", SN: "S", TF: i < 7 ? "T" : i < 14 ? "F" : "unclear", JP: "P" },
    }));
    writeFileSync(summary, JSON.stringify({ ...makeFixture(session.nickname), observedPeriod, coverage, metrics, systemEvidence, tasks }));
    const draw = (...args: string[]) => collect(["draw", ...paths, ...args]).trim();
    if (count === 26) {
      expect(draw()).toBe("draw=R25 axes=TF");
      expect(draw("--answer", "R25", "build", "TF=unclear")).toBe("draw=R26 axes=TF");
      expect(draw("--answer", "R26", "build", "TF=T")).toBe("draw=ready");
    } else expect(draw()).toBe("draw=ready");
    expect(collect(["submit", "--origin", base, "--session", session.id, ...paths], session.writeToken + "\n")).toContain("http 201");
    await expect(page.locator(".card-code")).toHaveText(count === 26 ? "ESTP" : "ES?P");
    await expect(page.locator(".card-title")).toHaveText(count === 26 ? "即刻實驗者" : "顯影中的搭檔");
    if (count === 26) {
      await expect(page.locator(".card-code .lean-letter")).toHaveText("T");
      await expect(page.locator(".card-front")).toHaveAttribute("data-art", /estp/);
    }
    await page.locator(".report-details > summary").click();
    await expect(page.locator(".axis-finding").nth(2)).toContainText(count === 26 ? "看證據" : "還沒定向");
    await expect(page.locator(".report-content")).toContainText("自動補抽");
    await page.screenshot({ path: `evidence/final-card/redraw-${count}.png`, fullPage: true, animations: "disabled" });
    await remove(page);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
