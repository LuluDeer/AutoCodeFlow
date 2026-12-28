#!/usr/bin/env node
/**
 * 文档截图采集器（docs/assets/screenshots 的生成器）
 *
 * 为什么要有它：文档里的截图此前是手工截的，每次 IA/页面重构就整批过期，
 * 而「过期但看起来正常」的截图比没有截图更误导。这个脚本把截图变成**可复现产物**：
 * 起好真栈（admin-api + admin-web），一条命令重拍全部 admin-web 页面，zh/en 双语。
 *
 * 用法：
 *   node scripts/capture-docs-screenshots.mjs \
 *     --base-url http://localhost:5176 \
 *     --api-url http://localhost:3105 \
 *     --username admin --password '***' \
 *     [--only dashboard,sops] [--lang zh,en] [--out docs/assets/screenshots]
 *
 * 前置：
 *   1) PostgreSQL + Redis 可用（`make infra-up` 或根 compose），admin-api 已起；
 *   2) admin-web 已起（`npm run dev`，默认 5176）；
 *   3) 演示数据已灌（`npm run demo:seed ...`），否则详情页无内容；
 *   4) Playwright Chromium 已安装（`npx playwright install chromium`）。
 *
 * 说明：
 *   - 登录走真实 API（POST /api/auth/login），把 token 注入 localStorage 的
 *     `autoflow-auth`（zustand persist 同款结构），user 由页面自己拉 /auth/profile；
 *   - 语言通过 localStorage `autoflow-lang` 切换（i18n 的唯一来源键）；
 *   - 详情页 id 从 API 现取第一条，避免写死 uuid；
 *   - 截图后建议 `pngquant --quality=78-96 --force --ext .png` 压缩（仓库既有口径）。
 */
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// Playwright 只装在 apps/admin-web（仓库不做 hoisting，ARCH-20），
// 所以按该包的 package.json 解析，而不是根 node_modules。
const here = path.dirname(fileURLToPath(import.meta.url));
const reqFromWeb = createRequire(path.join(here, "..", "apps", "admin-web", "package.json"));
const { chromium } = reqFromWeb("@playwright/test");

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  const k = process.argv[i];
  const v = process.argv[i + 1];
  if (k?.startsWith("--")) args.set(k.slice(2), v);
}
const baseUrl = args.get("base-url") || process.env.ACF_WEB_URL || "http://localhost:5176";
const apiUrl = args.get("api-url") || process.env.ACF_API_URL || "http://localhost:3105";
const username = args.get("username") || process.env.ACF_USERNAME || "admin";
const password = args.get("password") || process.env.ACF_PASSWORD;
const outDir = args.get("out") || "docs/assets/screenshots";
const langs = (args.get("lang") || "zh,en").split(",").map((s) => s.trim());
const only = (args.get("only") || "").split(",").map((s) => s.trim()).filter(Boolean);

if (!password) {
  console.error("[shots] 缺 --password（或 ACF_PASSWORD）");
  process.exit(2);
}

const VIEWPORT = { width: 1760, height: 1100 };

function readPngDimensions(filePath) {
  const buf = readFileSync(filePath);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) {
    throw new Error(`不是合法 PNG: ${filePath}`);
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

async function login() {
  const res = await fetch(`${apiUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const body = await res.json().catch(() => ({}));
  const data = body?.data ?? body;
  if (!res.ok || !data?.accessToken) {
    throw new Error(`登录失败 ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  }
  return { token: data.accessToken, refreshToken: data.refreshToken ?? null };
}

async function pickIds() {
  const out = {};
  const call = async (path) => {
    const res = await fetch(`${apiUrl}${path}`, {
      headers: { Authorization: `Bearer ${globalThis.__token}` },
    });
    const body = await res.json().catch(() => ({}));
    return body?.data ?? body;
  };
  // 列表端点形状不统一：/tasks 是 {items, total}，/executors 是裸数组；
  // 执行没有顶层列表端点，只能从任务下钻（/tasks/:id/executions）。
  const itemsOf = (v) => (Array.isArray(v) ? v : (v?.items ?? v?.data ?? []));
  const firstOf = (v) => itemsOf(v)[0];
  let tasks = [];
  try {
    tasks = itemsOf(await call("/api/tasks?page=1&pageSize=10"));
    const scheduled = tasks.find((t) => t?.triggerType && t.triggerType !== "manual");
    out.taskId = (scheduled ?? tasks[0])?.id;
  } catch {}
  try {
    out.executorId = firstOf(await call("/api/executors?page=1&pageSize=1"))?.id;
  } catch {}
  // 优先从全局执行列表选一条 status === 'success' 且有日志的记录，避免详情页拍到空日志
  try {
    const allExecs = itemsOf(await call("/api/tasks/executions/all?page=1&pageSize=30"));
    const successes = allExecs.filter((e) => e?.id && e?.taskId && e?.status === "success");
    for (const ex of successes) {
      try {
        const logRes = await call(`/api/tasks/${ex.taskId}/executions/${ex.id}/logs?fromLine=0&limit=5`);
        const lines = Array.isArray(logRes?.lines)
          ? logRes.lines
          : Array.isArray(logRes)
            ? logRes
            : typeof logRes?.logs === "string" && logRes.logs.trim()
              ? [logRes.logs]
              : [];
        if (lines.length > 0) {
          out.executionId = ex.id;
          out.executionTaskId = ex.taskId;
          break;
        }
      } catch {}
    }
    if (!out.executionId && successes[0]) {
      out.executionId = successes[0].id;
      out.executionTaskId = successes[0].taskId;
    }
  } catch {}
  if (!out.executionId) {
    for (const t of tasks) {
      if (!t?.id) continue;
      try {
        const execs = firstOf(await call(`/api/tasks/${t.id}/executions?page=1&pageSize=1`));
        if (execs?.id) {
          out.executionId = execs.id;
          out.executionTaskId = execs.taskId ?? t.id;
          break;
        }
      } catch {}
    }
  }
  return out;
}

function shots(ids) {
  return [
    { file: "dashboard", path: "/dashboard", wait: "main" },
    { file: "tasks", path: "/tasks", wait: "table, [role=table]" },
    { file: "task-detail", path: ids.taskId ? `/tasks/${ids.taskId}` : "/tasks", wait: "main" },
    { file: "executions", path: "/executions", wait: "table, [role=table]" },
    {
      file: "execution-detail",
      path: ids.executionId
        ? `/tasks/${ids.executionTaskId}/executions/${ids.executionId}`
        : "/executions",
      wait: "main",
    },
    { file: "executors", path: "/executors", wait: "main" },
    {
      file: "executor-detail",
      path: ids.executorId ? `/executors/${ids.executorId}` : "/executors",
      wait: "main",
    },
    { file: "applications", path: "/applications", wait: "main" },
    { file: "sops", path: "/sops", wait: "main" },
    { file: "task-templates", path: "/task-templates", wait: "main" },
    { file: "notifications", path: "/notifications", wait: "main" },
    { file: "audit", path: "/audit", wait: "main" },
    { file: "workbench", path: "/workbench", wait: '[data-testid="workbench-page"]' },
    {
      file: "workbench-cockpit",
      path: "/workbench?view=cockpit",
      wait: '[data-testid="cockpit-main"]',
      // 打开驾驶舱后经真实下拉选择第一位员工，既保持员工名展示完整，也渲染真实分身台账行。
      afterLoad: async (page) => {
        const select = page.locator('[data-testid="cockpit-clone-employee"]');
        if (!(await select.isVisible().catch(() => false))) return;
        await select.click();
        const option = page.locator(".ant-select-dropdown:visible .ant-select-item-option").first();
        if (await option.isVisible({ timeout: 3000 }).catch(() => false)) {
          await option.click();
          await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
        } else {
          await page.keyboard.press("Escape").catch(() => {});
        }
      },
    },
    { file: "employees", path: "/employees", wait: "table, [role=table], .ant-empty" },
    { file: "orchestration-graphs", path: "/orchestration-graphs", wait: '[data-testid="orch-list-content"]' },
    { file: "ops-briefing", path: "/ops-briefing", wait: "main" },
    { file: "automation-rules", path: "/automation-rules", wait: "main" },
    { file: "runbook-packs", path: "/runbook-packs", wait: "main" },
    { file: "guardrails", path: "/guardrails", wait: '[data-testid="guardrails-page"], main' },
    { file: "approval-center", path: "/approval-center", wait: "main" },
    { file: "shift-roster", path: "/shift-roster", wait: "main" },
    { file: "knowledge-base", path: "/knowledge-base", wait: "main" },
    { file: "incident-war-room", path: "/incident-war-room", wait: "main" },
  ];
}

async function waitForPageSettled(page) {
  // 等待字体就绪与常见加载骨架/Spinner 退场（非致命：最长 10s）
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const busy = await page
      .evaluate(() => {
        const selectors = [
          ".ant-spin-spinning",
          ".ant-skeleton",
          '[data-testid="page-skeleton"]',
          '[aria-busy="true"]',
        ];
        return selectors.some((sel) =>
          Array.from(document.querySelectorAll(sel)).some((el) => {
            const style = window.getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
          }),
        );
      })
      .catch(() => false);
    if (!busy) break;
    await page.waitForTimeout(250);
  }
}

async function main() {
  const { token, refreshToken } = await login();
  globalThis.__token = token;
  const ids = await pickIds();
  console.log("[shots] ids:", JSON.stringify(ids));

  const browser = await chromium.launch();
  const list = shots(ids).filter((s) => !only.length || only.includes(s.file));
  let ok = 0;
  let fail = 0;

  const summary = [];

  for (const lang of langs) {
    mkdirSync(path.join(outDir, lang), { recursive: true });
    const ctx = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      colorScheme: "light",
      locale: lang === "zh" ? "zh-CN" : "en-US",
    });
    await ctx.addInitScript(
      ([t, rt, l]) => {
        localStorage.setItem(
          "autoflow-auth",
          JSON.stringify({
            state: { token: t, refreshToken: rt, user: null, _hasHydrated: true, profileError: null },
            version: 0,
          }),
        );
        localStorage.setItem("autoflow-lang", l);
        localStorage.setItem(
          "autoflow-theme",
          JSON.stringify({ state: { mode: "light" }, version: 0 }),
        );
        localStorage.removeItem("i18nextLng");
      },
      [token, refreshToken, lang],
    );
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.warn(`[shots] pageerror: ${e.message}`));

    for (const s of list) {
      const url = `${baseUrl}${s.path}`;
      const target = `${outDir}/${lang}/${s.file}.png`;
      try {
        await page.goto(url, { waitUntil: "networkidle", timeout: 45000 });
        if (new URL(page.url()).pathname.startsWith("/login")) {
          throw new Error(`被重定向到登录页 (${page.url()})`);
        }
        // 等骨架屏/加载态退场：优先等目标选择器，再等待 spinner/skeleton 消失与图表动画稳定
        try {
          await page.waitForSelector(s.wait, { timeout: 15000 });
        } catch {
          await page.waitForTimeout(1500);
        }
        await waitForPageSettled(page);
        if (typeof s.afterLoad === "function") {
          await s.afterLoad(page);
          await waitForPageSettled(page);
        }
        // 隐藏仅在 dev 模式出现的调试浮球（TanStack Query Devtools 的开关），
        // 否则每张图右下角都挂一个与产品无关的圆钮。
        await page.addStyleTag({
          content: ".tsqd-open-btn-container{display:none!important}",
        });
        await page.waitForTimeout(1000);
        await page.screenshot({ path: target, fullPage: false });
        const { width, height } = readPngDimensions(target);
        if (width !== VIEWPORT.width || height !== VIEWPORT.height) {
          throw new Error(`尺寸不符: 实测 ${width}x${height}，期望 ${VIEWPORT.width}x${VIEWPORT.height}`);
        }
        const bytes = statSync(target).size;
        const kb = (bytes / 1024).toFixed(1);
        summary.push({ lang, file: s.file, width, height, bytes });
        ok += 1;
        console.log(`[shots] ✓ ${lang}/${s.file}.png  ${width}x${height}  ${kb}KB  ${s.path}`);
      } catch (e) {
        fail += 1;
        console.warn(`[shots] ✗ ${lang}/${s.file}.png  ${s.path}: ${e.message}`);
      }
    }
    await ctx.close();
  }

  await browser.close();
  if (summary.length) {
    const maxItem = summary.reduce((a, b) => (b.bytes > a.bytes ? b : a), summary[0]);
    const totalKb = (summary.reduce((acc, s) => acc + s.bytes, 0) / 1024).toFixed(1);
    console.log(
      `[shots] summary: ${summary.length} files, total ${totalKb}KB, max=${maxItem.lang}/${maxItem.file}.png (${(maxItem.bytes / 1024).toFixed(1)}KB)`,
    );
  }
  console.log(`[shots] done: ${ok} ok / ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error("[shots] fatal:", e.message);
  process.exit(2);
});
