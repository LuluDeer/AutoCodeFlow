/**
 * N-06①/②：agent-worker 子进程的路径与环境解析（纯函数，可自检）。
 *
 * worker 是纯 Node 子进程（主进程以 `process.execPath` + `ELECTRON_RUN_AS_NODE=1`
 * spawn，见 agent-worker-process.ts），零 electron import——本模块与其余路径
 * 决策一样把决策逻辑与 Electron 运行时注入分离（同 uv-paths.ts 的纪律）。
 *
 * 落点契约（与 scripts/bundle-agent-worker.cjs / electron-builder.yml extraResources
 * 三方对齐，改一处必须同步另两处）：
 *   打包态  <process.resourcesPath>/agent-worker/dist/index.js
 *   dev 态  <app.getAppPath()>/resources/agent-worker/dist/index.js
 * 浏览器目录（N-06②，ACF_BUNDLE_PLAYWRIGHT=1 时发布包非空）：
 *   打包态  <process.resourcesPath>/playwright/
 * dev 态不注入 PLAYWRIGHT_BROWSERS_PATH（沿用 playwright 默认缓存，
 * ~/.cache/ms-playwright 等），与开发期 `npx playwright install` 行为一致。
 *
 * T3（运行时按需下载，路径 B）：打包态在「随包目录」之后还有**第二候选**——
 *   <userData>/runtime/playwright/            ← registry 根（RuntimeProvisioner 落点的上级）
 *   └ <revision>/<file>                       ← 实际文件（runtime-target-dir 契约）
 * 顺序刻意是「随包优先」：`ACF_BUNDLE_PLAYWRIGHT=1` 重新出包就回到旧形态，
 * 不需要回退代码（docs/plan/desktop-package-slimming.md §3.3「回滚」）。两段
 * 候选共存，下载成功后经 spawn env 重算 + worker 重启生效。
 */

import * as fs from 'fs';
import * as path from 'path';

export interface AgentWorkerPathInput {
  isPackaged: boolean;
  /** Electron 运行时注入：process.resourcesPath（dev 态为 node_modules/electron/dist）。 */
  resourcesPath: string;
  /** Electron 运行时注入：app.getAppPath()（dev 态指向 apps/executor-desktop）。 */
  appPath: string;
  /**
   * T3：按需下载得到的 **registry 根**（`<userData>/runtime/playwright`，即
   * RuntimeProvisioner 落点 `<userData>/runtime/playwright/<revision>` 的上级）。
   *
   * spawn env 必须**同步**算出，所以这个值是「本进程内已经下载成功」的同步快照，
   * 由 index.ts 在每次 spawn 前从 provisioner 现取；null / 缺省 = 尚未下载成功
   * （此时只用随包目录，行为与改动前逐字一致）。
   */
  provisionedBrowsersRoot?: string | null;
}

/** agent-worker bundle 入口绝对路径。 */
export function resolveAgentWorkerEntry(input: AgentWorkerPathInput): string {
  if (input.isPackaged) {
    return path.join(input.resourcesPath, 'agent-worker', 'dist', 'index.js');
  }
  return path.join(input.appPath, 'resources', 'agent-worker', 'dist', 'index.js');
}

/**
 * 打包态的 Playwright 浏览器目录（**两段候选**）；都不可用时返回 null——调用方
 * 不注入 env，playwright 沿用默认缓存。
 *
 *   1. `<resourcesPath>/playwright`    随包分发（旧形态，回滚路径）；
 *   2. `input.provisionedBrowsersRoot` 按需下载（T3，registry 根）。
 *
 * dev 态恒 null（沿用 playwright 默认缓存，与开发期 `npx playwright install`
 * 行为一致）——这也是「按需下载只发生在打包态」的闸：开发机不该因为点了一下
 * 能力就偷偷下 96 MB。
 * 「存在性判定」可注入以便自检，生产用 fs.existsSync；坏符号链接/权限不足
 * 可能抛，此时继续找下一个候选而不是让整条路径解析失败。
 */
export function resolveAgentBrowsersPath(
  input: AgentWorkerPathInput,
  existsFn: (p: string) => boolean = (p) => fs.existsSync(p),
): string | null {
  if (!input.isPackaged) return null;
  const candidates = [path.join(input.resourcesPath, 'playwright')];
  const provisioned = (input.provisionedBrowsersRoot ?? '').trim();
  if (provisioned) candidates.push(provisioned);
  for (const dir of candidates) {
    try {
      if (existsFn(dir)) return dir;
    } catch {
      /* 继续下一个候选 */
    }
  }
  return null;
}

/**
 * worker spawn 环境。ELECTRON_RUN_AS_NODE 恒设（process.execPath 是 Electron
 * 二进制，该开关让它以纯 Node 运行我们的 worker 脚本）；PLAYWRIGHT_BROWSERS_PATH
 * 仅在打包态且随包浏览器目录存在时注入——**必须在任何 playwright require 之前**
 * 由 worker 应用（worker 在 init 消息处理时设置，首个 tick 才可能触达 playwright）。
 */
export function buildAgentWorkerSpawnEnv(
  input: AgentWorkerPathInput,
  baseEnv: NodeJS.ProcessEnv = process.env,
  existsFn: (p: string) => boolean = (p) => fs.existsSync(p),
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' };
  const browsersPath = resolveAgentBrowsersPath(input, existsFn);
  if (browsersPath !== null) env.PLAYWRIGHT_BROWSERS_PATH = browsersPath;
  return env;
}
