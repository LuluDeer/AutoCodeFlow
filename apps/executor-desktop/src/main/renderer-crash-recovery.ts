/**
 * C5（UIAUD-B1-P1-1②）：渲染进程崩溃恢复的**次数闸门** —— 纯决策模块，
 * 不 import electron（可被 renderer-crash-recovery.selftest.ts 在裸 Node 下
 * 逐分支驱动；Electron 面在 window-manager.ts 接线，形态对齐 crash-guard.ts /
 * navigation-policy.ts 的"决策下沉"先例）。
 *
 * ## 为什么需要
 *
 * `window-manager.ts` 的 `installRendererCrashRecovery` 头注写着「重复崩溃则
 * 交回用户、主进程不做无限重载循环」，但代码是：
 *
 * ```ts
 * win.webContents.on('render-process-gone', () => { ... loadPage(win, page); });
 * ```
 *
 * 没有次数、没有时间窗、没有退避。**确定性**的渲染崩溃（坏 localStorage、
 * 坏状态里的单条数据、渲染依赖异常）会变成「崩 → reload → 崩」的无限循环：
 * 窗口反复闪白、CPU 占用高、用户看不到原因，日志里只有一行行重复的 warn。
 * 这是桌面壳最该守的稳定性边界之一。
 *
 * ## 闸门语义（本模块决定；window-manager 只提供 Electron 原语）
 *
 *  - **时间窗**：`RENDERER_RECOVERY_WINDOW_MS = 30s`；**上限**
 *    `MAX_RENDERER_RECOVERY_ATTEMPTS = 2`。即 30 秒内最多自动重载 2 次。
 *  - 第 3 次（窗口内）崩溃：**不再 `loadPage`**，改载静态 fallback 页，并
 *    `log.warn` 一次明确「已停止自动恢复」（带次数，不含路径/堆栈等敏感内容）。
 *  - **稳定加载**：`did-finish-load` 之后再等 `RENDERER_STABLE_LOAD_MS`（30s）
 *    没再崩 → 清空计数。加载后 30s 内又崩则重新计数（定时器由本次崩溃取消）。
 *  - **fallback 页是静态的、用户驱动**：页面里只有一段固定内联脚本从
 *    `data-retry` 属性读目标地址（`location.replace(this.dataset.retry)`），
 *    地址本身经属性转义 —— **不把任何未转义文本拼进 HTML/脚本位置**（理由是
 *    Chromium 给的 `details.reason` 虽然是固定枚举，但"上游是枚举"不是转义的
 *    理由；反证测试见 selftest）。fallback 页**没有任何远程资源**。
 *  - fallback 页自身再崩（罕见：静态页仍是同一个渲染进程）：只允许在同一个
 *    时间窗内重载静态页 `MAX_RENDERER_RECOVERY_ATTEMPTS` 次，再超则**什么都不做**
 *    （窗口保留、可手动重启应用），绝不回到"自动重载应用页"那条路。
 *  - `dispose()`：窗口销毁时清定时器并让后续事件全部空转（监听器与
 *    webContents 同寿命，但 `closed` 之后仍可能排到一次已排队的事件）。
 *
 * ## 与 workbench-window.ts 的关系
 *
 * 那个窗口加载的是**远端工作台地址**，fallback 页的重试 = 导航回工作台 URL，
 * 复用的是同一套 `data:` 页 + 用户驱动重试的形态（`workbenchFallbackHtml`）。
 * 本模块是**四页窗口**（向导窗 / status 主窗）的版本：它们的入口页是本地
 * `index.html`（dev 形态是 dev server），所以重试目标是**入口页本身**，
 * 由 `retryUrl` 注入（`window-manager` 用 `loadPage` 的同一份基址算出来，
 * 因此用户点「重新载入」过的是既有 `will-navigate` 白名单）。
 * **不复用 workbench 的 helper，也不改它的行为。**
 */

/** 崩溃计数的滑动窗口：窗口内最多自动重载 `MAX_RENDERER_RECOVERY_ATTEMPTS` 次。 */
export const RENDERER_RECOVERY_WINDOW_MS = 30_000;

/** 窗口内允许的自动重载次数上限（第 N+1 次崩溃改为静态 fallback 页）。 */
export const MAX_RENDERER_RECOVERY_ATTEMPTS = 2;

/**
 * 「稳定加载」判定：`did-finish-load` 之后再活这么久没崩，才认为这次加载是
 * 稳的、可以清空计数。与滑动窗口同值（30s）是刻意的——同一量尺既衡量"多久内
 * 的崩溃算一场"，也衡量"活多久算恢复成功"。
 */
export const RENDERER_STABLE_LOAD_MS = 30_000;

/** fallback 页里允许展示的 reason / label 最大长度（防超长文本撑破页面）。 */
export const RENDERER_FALLBACK_TEXT_MAX = 200;

/**
 * 修剪崩溃时间戳：只保留 `[now - 窗口, now]` 内的记录（`now - at === 窗口`
 * 视为**窗口外**——"30 秒内"是左闭右开；未来时间戳（时钟回拨）也丢掉，
 * 否则一次回拨就能凭空多出几次自动重载）。
 */
export function pruneRendererRecoveryAttempts(
  attempts: readonly number[],
  now: number,
): number[] {
  const kept: number[] = [];
  for (const at of attempts) {
    if (!Number.isFinite(at)) continue;
    const delta = now - at;
    if (delta < 0 || delta >= RENDERER_RECOVERY_WINDOW_MS) continue;
    kept.push(at);
  }
  return kept;
}

/**
 * 是否还允许再自动重载一次。入参是**此前**已记录的崩溃时间戳（不含本次）：
 * 窗口内已有 `MAX_RENDERER_RECOVERY_ATTEMPTS` 条 ⇒ 返回 false（本次要走 fallback）。
 */
export function canRecoverRenderer(attempts: readonly number[], now: number): boolean {
  return pruneRendererRecoveryAttempts(attempts, now).length < MAX_RENDERER_RECOVERY_ATTEMPTS;
}

/** 当前是否停在 fallback 页（`data:` URL —— 与入口页 `file://` / dev http 可区分）。 */
export function isRendererFallbackUrl(url: string): boolean {
  return typeof url === 'string' && url.startsWith('data:');
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

/** 文本节点转义（同时吃掉控制字符：换行/制表符不该改变页面结构）。 */
export function escapeRendererHtml(value: string): string {
  return String(value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[&<>"'`]/g, (c) => HTML_ESCAPES[c] ?? c);
}

/** 属性值转义：比文本节点多守一层（属性里的引号就是逃逸出口）。 */
export function escapeRendererAttr(value: string): string {
  return escapeRendererHtml(value);
}

export interface RendererFallbackPageInput {
  /** 窗口标签（`wizard` / `status`），只用于页面上的定位与日志，不含敏感信息。 */
  label: string;
  /** `details.reason`（Electron 固定枚举，但一律按不可信文本转义后展示）。 */
  reason: string;
  /** `details.exitCode`。 */
  exitCode?: number;
  /** 窗口内累计崩溃次数（含本次）。 */
  attemptCount: number;
  /** 用户点「重新载入」时的目标：应用入口页 URL（含页签 hash）。 */
  retryUrl?: string;
}

/**
 * 静态 fallback 页（`data:text/html` 内容）。约束：
 *  - `reason` / `label` 只出现在**文本节点**里且经 `escapeRendererHtml`；
 *  - 目标地址只出现在 `data-retry` **属性**里且经 `escapeRendererAttr`，
 *    脚本位置是**固定字面量**（`location.replace(this.dataset.retry)`），
 *    不做任何字符串插值 —— 地址里有引号也只能变成 `&quot;`；
 *  - 无远程资源、无 `<script>` 标签（只有那一个固定内联处理器）。
 */
export function rendererCrashFallbackHtml(input: RendererFallbackPageInput): string {
  const reason = typeof input.reason === 'string' && input.reason.length > 0 ? input.reason : 'unknown';
  const label = typeof input.label === 'string' && input.label.length > 0 ? input.label : 'renderer';
  const safeReason = escapeRendererHtml(reason.slice(0, RENDERER_FALLBACK_TEXT_MAX));
  const safeLabel = escapeRendererHtml(label.slice(0, RENDERER_FALLBACK_TEXT_MAX));
  const exitCode = Number.isFinite(input.exitCode) ? String(input.exitCode) : '—';
  const attempts = Number.isFinite(input.attemptCount) ? Math.max(1, Math.floor(input.attemptCount)) : 1;
  const retry = typeof input.retryUrl === 'string' ? input.retryUrl : '';
  const safeRetry = escapeRendererAttr(retry);
  const disabled = safeRetry.length > 0 ? '' : ' disabled';
  return `<!doctype html><html lang="zh"><meta charset="utf-8">
<title>界面渲染进程异常 / Renderer stopped</title>
<style>
body{font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;padding:40px;background:#f5f6f8;color:#0f172a}
h1{font-size:20px;margin:0 0 12px}
p{margin:0 0 10px;max-width:640px}
.meta{color:#475569}
button{padding:8px 16px;font-size:14px;cursor:pointer;margin-top:8px}
button[disabled]{cursor:default;opacity:.6}
</style>
<div role="alert">
<h1>界面渲染进程异常 / Renderer stopped</h1>
<p>窗口 / window：<span class="meta">${safeLabel}</span> · 原因 / reason：<span class="meta">${safeReason}</span> · 退出码 / exit code：<span class="meta">${exitCode}</span> · 30 秒内崩溃次数 / crashes in 30s：<span class="meta">${attempts}</span></p>
<p><strong>已停止自动恢复 / automatic recovery stopped.</strong> 自动重载会让这个窗口反复闪退又闪回，所以停在这里。</p>
<p>点击「重新载入」回到应用。若再次出现本页，说明崩溃是确定性的：请重启应用，或查看用户数据目录 logs/ 下当日日志后再反馈。</p>
<button type="button" data-retry="${safeRetry}" onclick="location.replace(this.dataset.retry)"${disabled}>重新载入 / Reload</button>
</div></html>`;
}

/** 控制器需要的最小日志面（`log.warn`；不注入 `info` 以免噪声）。 */
export interface RendererCrashLog {
  warn: (message: string) => void;
}

export interface RendererCrashRecoveryDeps {
  /** 重载**真实入口页**（由 window-manager 提供，内部已判 `isDestroyed`）。 */
  loadPage: () => void;
  /** 加载**静态 fallback 页**（入参是完整 HTML；由 window-manager 拼 `data:` URL）。 */
  loadFallback: (html: string) => void;
  /** 日志（通常是 `log.warn`）。 */
  log: RendererCrashLog;
  /** 用户点「重新载入」的目标 URL（入口页，含页签 hash）。 */
  retryUrl: string;
  /** 窗口标签，进日志与 fallback 页（`wizard` / `status`）。 */
  label?: string;
  /** 时钟注入（默认 `Date.now`）。 */
  now?: () => number;
  /** 定时器注入（默认 `setTimeout` + `unref`；selftest 注入手动触发）。 */
  schedule?: (fn: () => void, ms: number) => unknown;
  /** 取消定时器（默认 `clearTimeout`）。 */
  cancel?: (handle: unknown) => void;
}

/** `onCrash` 的结果：自检与接线断言都靠它区分三条路。 */
export type RendererCrashAction = 'recovered' | 'fallback' | 'ignored';

export interface RendererCrashRecovery {
  /** 渲染进程消失。返回本次实际采取的动作。 */
  onCrash: (reason: string, exitCode?: number) => RendererCrashAction;
  /** 页面加载完成（`did-finish-load`，传 `webContents.getURL()`）。 */
  onStableLoad: (url?: string) => void;
  /** 窗口销毁：清定时器，此后一切事件空转。 */
  dispose: () => void;
  /** 仅供自检：窗口内仍在计数内的崩溃次数。 */
  attemptCountInWindow: () => number;
  /** 仅供自检：当前是否停在 fallback 页。 */
  isFallbackActive: () => boolean;
}

export function createRendererCrashRecovery(
  deps: RendererCrashRecoveryDeps,
): RendererCrashRecovery {
  const now = deps.now ?? (() => Date.now());
  const schedule = deps.schedule ?? ((fn: () => void, ms: number): unknown => {
    const timer = setTimeout(fn, ms);
    (timer as { unref?: () => void }).unref?.();
    return timer;
  });
  const cancel = deps.cancel ?? ((handle: unknown): void => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  });
  const label = deps.label ?? 'renderer';
  const retryUrl = deps.retryUrl ?? '';

  let attempts: number[] = [];
  let fallbackReloads: number[] = [];
  let stableTimer: unknown = null;
  let fallbackActive = false;
  let stopAdvised = false;
  // 「连静态页都停不住」是**第二级**停手，要自己一行人话日志：与第一级共用
  // 一个 flag 会让这次真正的坏消息被前一条「已停止自动恢复」吞掉。
  let fallbackStopAdvised = false;
  let disposed = false;

  const clearStableTimer = (): void => {
    if (stableTimer !== null) {
      cancel(stableTimer);
      stableTimer = null;
    }
  };

  const warnOnce = (message: string): void => {
    if (stopAdvised) return;
    stopAdvised = true;
    deps.log.warn(message);
  };

  const warnFallbackStopOnce = (message: string): void => {
    if (fallbackStopAdvised) return;
    fallbackStopAdvised = true;
    deps.log.warn(message);
  };

  const fallbackHtmlFor = (reason: string, exitCode: number | undefined, count: number): string =>
    rendererCrashFallbackHtml({ label, reason, exitCode, attemptCount: count, retryUrl });

  return {
    onCrash(reason, exitCode) {
      if (disposed) return 'ignored';
      // 崩溃之后这次加载不再是"稳定"的：先撤掉待触发的清零定时器（这正是
      // 「did-finish-load 后 30s 内又崩要重新计数」的实现点）。
      clearStableTimer();
      const at = now();
      const detail = `reason=${reason} exitCode=${exitCode ?? 'n/a'}`;

      if (fallbackActive) {
        // 已在静态 fallback 页：绝不自动回应用页（那正是本闸门要拦的循环）。
        const reloads = pruneRendererRecoveryAttempts(fallbackReloads, at);
        if (reloads.length >= MAX_RENDERER_RECOVERY_ATTEMPTS) {
          warnFallbackStopOnce(
            `Renderer crash recovery (${label}): 已停止自动恢复 / auto-recovery stopped — ` +
              `fallback page itself crashed ${reloads.length + 1}× within ` +
              `${Math.round(RENDERER_RECOVERY_WINDOW_MS / 1000)}s (${detail}). ` +
              '窗口保留 / window left as-is; relaunch the app to recover.',
          );
          return 'ignored';
        }
        fallbackReloads = [...reloads, at];
        deps.log.warn(
          `Renderer crash recovery (${label}): fallback page crashed, reloading it ` +
            `(${fallbackReloads.length}/${MAX_RENDERER_RECOVERY_ATTEMPTS}, ${detail})`,
        );
        deps.loadFallback(fallbackHtmlFor(reason, exitCode, attempts.length + 1));
        return 'fallback';
      }

      const prior = pruneRendererRecoveryAttempts(attempts, at);
      attempts = [...prior, at];
      if (canRecoverRenderer(prior, at)) {
        deps.log.warn(
          `Renderer crash recovery (${label}): auto reload ${attempts.length}/` +
            `${MAX_RENDERER_RECOVERY_ATTEMPTS} (${detail})`,
        );
        deps.loadPage();
        return 'recovered';
      }

      // 超限：交回用户 —— 停在这里，明确说明"不再自动恢复"。
      fallbackActive = true;
      fallbackReloads = [];
      warnOnce(
        `Renderer crash recovery (${label}): 已停止自动恢复 / auto-recovery stopped after ` +
          `${attempts.length} crashes within ${Math.round(RENDERER_RECOVERY_WINDOW_MS / 1000)}s ` +
          `(${detail}). Showing the static fallback page; reload is user-driven.`,
      );
      deps.loadFallback(fallbackHtmlFor(reason, exitCode, attempts.length));
      return 'fallback';
    },

    onStableLoad(url) {
      if (disposed) return;
      clearStableTimer();
      // fallback 页加载完成不算"恢复到应用"：不清计数，也不装清零定时器
      // （否则静置 30s 就会把闸门重新打开）。
      if (typeof url === 'string' && isRendererFallbackUrl(url)) {
        fallbackActive = true;
        return;
      }
      fallbackActive = false;
      stableTimer = schedule(() => {
        stableTimer = null;
        if (disposed) return;
        attempts = [];
        fallbackReloads = [];
        stopAdvised = false;
        fallbackStopAdvised = false;
      }, RENDERER_STABLE_LOAD_MS);
    },

    dispose() {
      disposed = true;
      clearStableTimer();
    },

    attemptCountInWindow() {
      return pruneRendererRecoveryAttempts(attempts, now()).length;
    },

    isFallbackActive() {
      return fallbackActive;
    },
  };
}
