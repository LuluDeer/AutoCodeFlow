/**
 * C5 self-check：渲染进程崩溃恢复的**次数闸门**（node:assert，无测试框架）。
 * `renderer-crash-recovery.ts` 是纯模块（不 import electron），这里用注入的
 * 假时钟 / 假定时器逐值驱动真实实现；再对 `window-manager.ts` 的接线段做
 * 源码断言（旧行为「崩溃即无条件 loadPage」必须有判据能红）。
 * Run via: npm run test:main
 *
 * 覆盖（对齐 renderer-crash-recovery.ts 头注的闸门语义）：
 *  - `pruneRendererRecoveryAttempts` / `canRecoverRenderer` 的窗口边界
 *    （恰好 30s 算窗口外、未来时间戳与 NaN 不得凭空放行）；
 *  - 前 2 次（30s 内）崩溃分别 loadPage，第 3 次改载静态 fallback 且**不再**
 *    loadPage；
 *  - 超限的 warn 只发一次、文案明确「已停止自动恢复」并带次数；
 *  - 30s 窗口过后计数复位；`did-finish-load` 后稳定 30s 复位；稳定窗口之内
 *    再崩则重新计数（清零定时器被取消）；
 *  - fallback 页加载完成**不算**稳定加载（不清计数、不装清零定时器）；
 *  - fallback 页自身连崩有独立上限，超限后彻底不动（窗口保留）；
 *  - `dispose()` 之后一切事件空转、定时器被清；
 *  - fallback HTML 转义反证：含 `<script>` 的 reason 不产生可执行标签、
 *    retryUrl 无法从属性逃逸进脚本位置、无远程资源、空 retryUrl 置 disabled；
 *  - 接线断言：window-manager 用控制器、崩溃事件里不再直接 loadPage、
 *    两处注册（向导窗 / 主窗）都在、closed 清理由 dispose 承接。
 */
import * as assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import {
  MAX_RENDERER_RECOVERY_ATTEMPTS,
  RENDERER_RECOVERY_WINDOW_MS,
  RENDERER_STABLE_LOAD_MS,
  canRecoverRenderer,
  createRendererCrashRecovery,
  escapeRendererAttr,
  escapeRendererHtml,
  isRendererFallbackUrl,
  pruneRendererRecoveryAttempts,
  rendererCrashFallbackHtml,
  type RendererCrashRecovery,
} from './renderer-crash-recovery';

const SOURCE_DIR = path.join(__dirname, '..', 'src', 'main');
const ENTRY_URL = 'file:///opt/AutoCodeFlow/dist/renderer/index.html#status';
// 秒数 → 毫秒，让"窗口边界"的用例读起来是「29.999s / 30.000s」。
const sec = (n: number): number => Math.round(n * 1000);

function testPureFunctions(): void {
  // ── ① 窗口边界 ────────────────────────────────────────────────────────
  assert.strictEqual(pruneRendererRecoveryAttempts([], 1000).length, 0, '空数组');
  assert.deepStrictEqual(
    pruneRendererRecoveryAttempts([sec(1)], sec(1) + 1),
    [sec(1)],
    '窗口内保留（delta < 30s）',
  );
  assert.strictEqual(
    pruneRendererRecoveryAttempts([sec(1)], sec(1) + RENDERER_RECOVERY_WINDOW_MS).length,
    0,
    '恰好 30.000s 视为窗口外（"30 秒内"左闭右开）',
  );
  assert.strictEqual(
    pruneRendererRecoveryAttempts([sec(1)], sec(1) + RENDERER_RECOVERY_WINDOW_MS - 1).length,
    1,
    '29.999s 仍在窗口内',
  );
  assert.strictEqual(
    pruneRendererRecoveryAttempts([sec(1) + sec(5)], sec(1)).length,
    0,
    '未来时间戳（时钟回拨）不得空出额外自动重载名额',
  );
  assert.strictEqual(
    pruneRendererRecoveryAttempts([Number.NaN, sec(1)], sec(1)).length,
    1,
    'NaN 时间戳被丢弃',
  );

  // ── ② canRecoverRenderer：上限 2 ───────────────────────────────────────
  assert.strictEqual(canRecoverRenderer([], sec(1)), true, '无记录 → 可恢复');
  assert.strictEqual(canRecoverRenderer([sec(1)], sec(1) + sec(1)), true, '1 次 → 可恢复');
  assert.strictEqual(
    canRecoverRenderer([sec(1), sec(2)], sec(2) + sec(1)),
    false,
    `${MAX_RENDERER_RECOVERY_ATTEMPTS} 次（窗口内）→ 不可再自动恢复`,
  );
  assert.strictEqual(
    canRecoverRenderer([sec(1), sec(2)], sec(2) + RENDERER_RECOVERY_WINDOW_MS),
    true,
    '窗口外的旧记录不占名额 → 恢复',
  );
  assert.strictEqual(
    canRecoverRenderer([sec(1), sec(2), sec(3)], sec(3)),
    false,
    '3 次 → 不可恢复（超限后无论多少条都不可）',
  );
  assert.strictEqual(MAX_RENDERER_RECOVERY_ATTEMPTS, 2, '上限常量为 2（闸门口径）');
  assert.strictEqual(RENDERER_RECOVERY_WINDOW_MS, 30_000, '窗口常量为 30s（闸门口径）');

  // ── ③ URL 判定 ───────────────────────────────────────────────────────
  assert.strictEqual(isRendererFallbackUrl('data:text/html;charset=utf-8,xxx'), true, 'data: 是 fallback 页');
  assert.strictEqual(isRendererFallbackUrl(ENTRY_URL), false, 'file:// 入口页不是 fallback 页');
  assert.strictEqual(isRendererFallbackUrl('http://127.0.0.1:5173/#wizard'), false, 'dev 入口页不是 fallback 页');

  // ── ④ 转义函数本体 ────────────────────────────────────────────────────
  assert.strictEqual(escapeRendererHtml('<script>'), '&lt;script&gt;');
  assert.strictEqual(escapeRendererAttr('" onclick="'), '&quot; onclick=&quot;');
  assert.strictEqual(escapeRendererHtml('a\nb\tc'), 'a b c', '控制字符归一为空格');
}

interface Harness {
  readonly recovery: RendererCrashRecovery;
  readonly logs: string[];
  readonly fallbackHtmls: string[];
  readonly timers: Array<{ fn: () => void; ms: number; cancelled: boolean }>;
  pageLoads: number;
  setNow: (value: number) => void;
  /** 触发第 index 个（仍未被取消的）定时器。 */
  fire: (index?: number) => void;
  cancelledCount: () => number;
}

/** 假时钟 + 假定时器驱动的控制器（loadPage / loadFallback 只计数）。 */
function makeHarness(): Harness {
  const state = {
    now: sec(10),
    pageLoads: 0,
    fallbackHtmls: [] as string[],
    logs: [] as string[],
    timers: [] as Array<{ fn: () => void; ms: number; cancelled: boolean }>,
  };
  const recovery = createRendererCrashRecovery({
    label: 'status',
    retryUrl: ENTRY_URL,
    loadPage: () => {
      state.pageLoads += 1;
    },
    loadFallback: (html) => {
      state.fallbackHtmls.push(html);
    },
    log: { warn: (message) => state.logs.push(message) },
    now: () => state.now,
    schedule: (fn, ms) => {
      const timer = { fn, ms, cancelled: false };
      state.timers.push(timer);
      return timer;
    },
    cancel: (handle) => {
      const timer = handle as { cancelled: boolean };
      timer.cancelled = true;
    },
  });
  const harness: Harness = {
    recovery,
    get logs() {
      return state.logs;
    },
    get fallbackHtmls() {
      return state.fallbackHtmls;
    },
    get timers() {
      return state.timers;
    },
    get pageLoads() {
      return state.pageLoads;
    },
    set pageLoads(value: number) {
      state.pageLoads = value;
    },
    setNow: (value: number) => {
      state.now = value;
    },
    fire: (index = 0) => {
      const timer = state.timers[index];
      assert.ok(timer, `第 ${index} 个定时器不存在`);
      timer.fn();
    },
    cancelledCount: () => state.timers.filter((t) => t.cancelled).length,
  };
  return harness;
}

function testGate(): void {
  // ── ⑤ 前 2 次自动重载，第 3 次改载 fallback ────────────────────────────
  const h = makeHarness();
  h.setNow(sec(10));
  assert.strictEqual(h.recovery.onCrash('crashed', 133), 'recovered', '第 1 次崩溃 → 自动重载入口页');
  assert.strictEqual(h.pageLoads, 1, '第 1 次确实调了 loadPage');
  h.setNow(sec(11));
  assert.strictEqual(h.recovery.onCrash('crashed', 133), 'recovered', '第 2 次崩溃 → 仍自动重载');
  assert.strictEqual(h.pageLoads, 2, '第 2 次确实调了 loadPage');

  h.setNow(sec(12));
  const thirdLoadsBefore = h.pageLoads;
  assert.strictEqual(h.recovery.onCrash('crashed', 133), 'fallback', '第 3 次崩溃 → 静态 fallback 页');
  assert.strictEqual(h.pageLoads, thirdLoadsBefore, '第 3 次**不再**自动 loadPage（无限重载循环的反证）');
  assert.strictEqual(h.fallbackHtmls.length, 1, '第 3 次载入了一次 fallback 页');
  assert.strictEqual(h.recovery.isFallbackActive(), true, '控制器已知停在 fallback 页');

  const stopLog = h.logs.filter((line) => line.includes('已停止自动恢复'));
  assert.strictEqual(stopLog.length, 1, '超限的「已停止自动恢复」warn 恰好一次');
  assert.ok(stopLog[0].includes('3 crashes'), `warn 必须带次数: ${stopLog[0]}`);
  assert.ok(stopLog[0].includes('status'), 'warn 必须带窗口标签');
  assert.ok(
    stopLog[0].includes('reason=crashed') && stopLog[0].includes('exitCode=133'),
    'warn 必须带崩溃原因/退出码（但不含路径与堆栈）',
  );
  assert.ok(
    !stopLog[0].includes('file://') && !/at .*\.ts/.test(stopLog[0]),
    `warn 不得含绝对路径/堆栈: ${stopLog[0]}`,
  );
  assert.ok(
    h.fallbackHtmls[0].includes('已停止自动恢复'),
    'fallback 页本身也明确说明已停止自动恢复',
  );
  assert.ok(
    h.fallbackHtmls[0].includes(escapeRendererHtml('crashed')),
    'fallback 页展示转义后的 reason',
  );

  // 停在 fallback 页时再崩：只重载静态页，绝不回应用页；stop warn 不重复刷。
  h.setNow(sec(13));
  assert.strictEqual(h.recovery.onCrash('crashed', 133), 'fallback', 'fallback 页再崩 → 重载静态页');
  assert.strictEqual(h.pageLoads, 2, 'fallback 页再崩**仍然**不 loadPage');
  assert.strictEqual(h.fallbackHtmls.length, 2, '静态页被重载一次');
  assert.strictEqual(h.logs.filter((line) => line.includes('已停止自动恢复')).length, 1,
    '重复落在 fallback 分支不重复发 stop warn');
  h.setNow(sec(14));
  assert.strictEqual(
    h.recovery.onCrash('crashed', 133),
    'fallback',
    `静态页第 ${MAX_RENDERER_RECOVERY_ATTEMPTS} 次重载仍在上限内`,
  );
  assert.strictEqual(h.fallbackHtmls.length, 3, '静态页第二次重载');
  h.setNow(sec(15));
  assert.strictEqual(h.recovery.onCrash('crashed', 133), 'ignored', '静态页连崩超限 → 彻底不动');
  assert.strictEqual(h.pageLoads, 2, '彻底停手后仍不 loadPage');
  assert.strictEqual(h.fallbackHtmls.length, 3, '彻底停手后不再载任何页面（窗口保留）');
  // 第二级停手是**另一条**坏消息，不能被第一级「已停止自动恢复」吞掉。
  const fallbackStop = h.logs.filter((line) => line.includes('fallback page itself crashed'));
  assert.strictEqual(fallbackStop.length, 1, '静态页连崩必须单独 warn 一次');
  assert.ok(fallbackStop[0].includes('已停止自动恢复'), '第二级日志同样明确已停止自动恢复');

  // ── ⑥ 30s 窗口过后计数复位 ────────────────────────────────────────────
  const later = makeHarness();
  const t0 = sec(20);
  later.setNow(t0);
  assert.strictEqual(later.recovery.onCrash('crashed'), 'recovered');
  later.setNow(t0 + sec(1));
  assert.strictEqual(later.recovery.onCrash('crashed'), 'recovered');
  later.setNow(t0 + sec(2));
  assert.strictEqual(later.recovery.onCrash('crashed'), 'fallback', '窗口内第 3 次 → fallback');
  // 窗口滑过：旧的三条全部出窗，回去仍走自动重载。
  // 滑动窗口是按**最后一次**崩溃算的：从 t0+2s 再走过 30s 才算清空。
  later.setNow(t0 + sec(2) + RENDERER_RECOVERY_WINDOW_MS + 1);
  assert.strictEqual(later.recovery.attemptCountInWindow(), 0, '30s 后窗口内计数为 0');
  // 但用户还停在 fallback 页（没点「重新载入」）：窗口过期**不等于**可以自动回
  // 应用页——那正是本闸门要拦的循环，所以这里仍只重载静态页。
  assert.strictEqual(
    later.recovery.onCrash('crashed'),
    'fallback',
    '停在 fallback 页时即使窗口过期也不自动回应用页',
  );
  // 用户点「重新载入」→ 真实入口页加载完成（非 data:）→ 闸门按新的窗口重新计数。
  later.recovery.onStableLoad(ENTRY_URL);
  assert.strictEqual(later.recovery.isFallbackActive(), false, '回到入口页后退出 fallback 态');
  assert.strictEqual(later.recovery.onCrash('crashed'), 'recovered', '窗口清空后 → 重新自动重载');
}

function testStableLoad(): void {
  // ── ⑦ did-finish-load 后稳定 30s 才清计数 ─────────────────────────────
  const h = makeHarness();
  h.setNow(sec(10));
  assert.strictEqual(h.recovery.onCrash('crashed'), 'recovered', '第 1 次崩溃 → 重载');
  h.setNow(sec(20));
  h.recovery.onStableLoad(ENTRY_URL);
  assert.strictEqual(h.timers.length, 1, '真实页加载完成 → 装一个清零定时器');
  assert.strictEqual(h.timers[0].ms, RENDERER_STABLE_LOAD_MS, '清零定时器 = 30s（稳定加载口径）');

  h.setNow(sec(20) + RENDERER_STABLE_LOAD_MS);
  h.fire(0);
  assert.strictEqual(h.recovery.attemptCountInWindow(), 0, '稳定 30s 到点 → 计数清空');
  assert.strictEqual(h.recovery.onCrash('crashed'), 'recovered', '复位后再崩 → 重新自动重载');

  // ── ⑧ 加载后 30s 内又崩：定时器被取消、计数重新累计 ────────────────────
  const g = makeHarness();
  g.setNow(sec(30));
  assert.strictEqual(g.recovery.onCrash('crashed'), 'recovered');
  assert.strictEqual(g.recovery.attemptCountInWindow(), 1);
  g.recovery.onStableLoad(ENTRY_URL); // t=30s 加载完成，30s 后（60s）才清
  assert.strictEqual(g.cancelledCount(), 0, '此时定时器还在等');
  g.setNow(sec(35));
  assert.strictEqual(g.recovery.onCrash('crashed'), 'recovered', '稳定窗口内的第 2 次崩溃仍自动重载');
  assert.strictEqual(g.cancelledCount(), 1, '崩溃必须撤掉待触发的清零定时器（否则计数会被错误清零）');
  assert.strictEqual(g.recovery.attemptCountInWindow(), 2, '计数重新累计为 2');
  g.setNow(sec(36));
  assert.strictEqual(g.recovery.onCrash('crashed'), 'fallback', '加载后 30s 内的第 3 次 → fallback');

  // ── ⑨ fallback 页加载完成不算「恢复到应用」 ────────────────────────────
  const d = makeHarness();
  d.setNow(sec(40));
  d.recovery.onCrash('crashed');
  d.recovery.onCrash('crashed');
  d.setNow(sec(41));
  assert.strictEqual(d.recovery.onCrash('crashed'), 'fallback');
  const timersBefore = d.timers.length;
  d.recovery.onStableLoad('data:text/html;charset=utf-8,%3Cdiv%3E');
  assert.strictEqual(d.timers.length, timersBefore, 'fallback 页的 did-finish-load 不得装清零定时器');
  assert.strictEqual(d.recovery.isFallbackActive(), true, '停 fallback 页的状态保持');
  assert.strictEqual(d.recovery.attemptCountInWindow(), 3, 'fallback 页静置不会把闸门重新打开');
}

function testDispose(): void {
  // ── ⑩ 窗口销毁后的空转 ────────────────────────────────────────────────
  const h = makeHarness();
  h.setNow(sec(10));
  h.recovery.onStableLoad(ENTRY_URL);
  assert.strictEqual(h.timers.length, 1);
  h.recovery.dispose();
  assert.strictEqual(h.cancelledCount(), 1, 'dispose 必须清掉稳定加载定时器');
  const loadsAfterDispose = h.pageLoads;
  h.setNow(sec(11));
  assert.strictEqual(h.recovery.onCrash('crashed'), 'ignored', 'dispose 之后崩溃不动作');
  assert.strictEqual(h.pageLoads, loadsAfterDispose, 'dispose 之后不 loadPage');
  assert.strictEqual(h.fallbackHtmls.length, 0, 'dispose 之后不载 fallback 页');
  assert.strictEqual(h.logs.length, 0, 'dispose 之后不再写日志');
  h.recovery.onStableLoad(ENTRY_URL);
  assert.strictEqual(h.timers.length, 1, 'dispose 之后 onStableLoad 不装新定时器');
  // 已排队的旧定时器回调到点：也不得改动状态（闭包里再判 disposed）。
  h.fire(0);
  assert.strictEqual(h.recovery.attemptCountInWindow(), 0);
}

function testFallbackHtml(): void {
  // ── ⑪ 反证：含 <script> 的 reason 不得变成可执行标签 ───────────────────
  const evil = rendererCrashFallbackHtml({
    label: 'status',
    reason: '</div><script>alert(1)</script>',
    exitCode: 133,
    attemptCount: 3,
    retryUrl: ENTRY_URL,
  });
  assert.strictEqual(/<script[\s>]/i.test(evil), false, 'reason 里的 <script> 不得产生 script 标签');
  assert.ok(!evil.includes('</script>'), 'reason 里的 </script> 也不得原样出现');
  assert.ok(
    evil.includes('&lt;/div&gt;&lt;script&gt;alert(1)&lt;/script&gt;'),
    'reason 必须整体转义后作为文本出现',
  );
  // 标签只允许来自我们自己的固定模板：统计开标签个数即可确认没有"注入的标签"。
  const openTags = evil.match(/<(?!\/)\w+/g) ?? [];
  const allowedTags = new Set([
    '<html', '<meta', '<title', '<style', '<div', '<h1', '<p', '<span', '<strong', '<button',
  ]);
  for (const tag of openTags) {
    assert.ok(allowedTags.has(tag), `fallback 页出现了非模板标签 ${tag}（注入面）`);
  }
  // 只数**带引号的属性**（`onclick="`）：reason 里若要出现 "onclick=" 只能以
  // `onclick=&quot;` 这种转义形态，不算属性。
  assert.strictEqual((evil.match(/onclick="/g) ?? []).length, 1, '页面里只有模板自带的那一个内联处理器');
  assert.ok(evil.includes('onclick="location.replace(this.dataset.retry)"'), '重载处理器是固定字面量（无插值）');
  assert.ok(!evil.includes('alert(1)"'), 'reason 无法进入属性/脚本位置');

  // ── ⑫ 反证：retryUrl 无法从属性逃逸 ───────────────────────────────────
  const breakout = rendererCrashFallbackHtml({
    label: 'status',
    reason: 'crashed',
    exitCode: 1,
    attemptCount: 2,
    retryUrl: 'junk" onclick="alert(1)" data-x="',
  });
  assert.ok(
    !breakout.includes('onclick="alert(1)"'),
    '属性里的引号必须被转义（否则 retryUrl 能注入处理器）',
  );
  assert.strictEqual((breakout.match(/onclick="/g) ?? []).length, 1, '逃逸失败：仍只有一个模板处理器');
  assert.strictEqual((breakout.match(/onclick=&quot;/g) ?? []).length, 1, '注入的 onclick= 只剩转义文本形态');
  assert.ok(breakout.includes('&quot; onclick=&quot;alert(1)&quot;'), '注入文本只能以转义文本形态留在属性值里');
  assert.strictEqual((breakout.match(/<script[\s>]/i) ?? []).length, 0, '无 script 标签');

  // ── ⑬ 无远程资源 / 本地静态 ──────────────────────────────────────────
  const local = rendererCrashFallbackHtml({
    label: 'wizard',
    reason: 'oom',
    exitCode: 9,
    attemptCount: 2,
    retryUrl: 'file:///opt/AutoCodeFlow/dist/renderer/index.html#wizard',
  });
  assert.strictEqual(/(?:https?|ftp):\/\//i.test(local), false, 'fallback 页不得引用任何远程资源');
  assert.ok(!local.includes('<link'), '不得引外部样式');
  assert.ok(!local.includes('<img'), '不得引图片资源');
  assert.ok(local.includes('data-retry="file:///opt/AutoCodeFlow/dist/renderer/index.html#wizard"'), '重试目标写进 data-retry');
  assert.ok(local.includes('crashes in 30s'), '页面标出 30 秒窗口口径');
  assert.ok(local.includes('>2<'), '页面展示窗口内崩溃次数');
  assert.ok(local.includes('>9<'), '页面展示退出码');
  assert.ok(local.includes('oom'), '页面展示 reason');
  assert.ok(local.includes('wizard'), '页面展示窗口标签');

  // ── ⑭ 空 retryUrl → 按钮 disabled（不给用户一个点了没反应的按钮）───────
  const empty = rendererCrashFallbackHtml({
    label: 'status', reason: 'crashed', exitCode: 1, attemptCount: 1, retryUrl: '',
  });
  assert.ok(/disabled>重新载入/.test(empty), '空 retryUrl 必须置 disabled');
  assert.ok(empty.includes('data-retry=""'), '空 retryUrl 不伪造地址');
  assert.ok(!empty.includes('&quot;'), '空输入不产生引号残留');

  // ── ⑮ 缺字段照样出页面（不让 fallback 自身抛错）────────────────────────
  const degraded = rendererCrashFallbackHtml({
    label: '', reason: '', attemptCount: Number.NaN,
  });
  assert.ok(degraded.includes('unknown'), '空 reason → 文案回退 unknown');
  assert.ok(degraded.includes('renderer'), '空 label → 文案回退 renderer');
  assert.ok(degraded.includes('—'), '未知 exitCode → 占位符');
}

function testWiring(): void {
  const wm = readFileSync(path.join(SOURCE_DIR, 'window-manager.ts'), 'utf-8');

  // ── ⑯ 控制器接线 ──────────────────────────────────────────────────────
  assert.ok(/from '\.\/renderer-crash-recovery'/.test(wm), 'window-manager 必须 import 崩溃恢复纯模块');
  assert.ok(wm.includes('createRendererCrashRecovery('), '必须用控制器（而不是内联计数）');
  assert.ok(wm.includes('recovery.onCrash(details.reason, details.exitCode)'), '崩溃事件必须交给控制器决策');
  assert.ok(wm.includes('recovery.onStableLoad(win.webContents.getURL())'), '稳定加载必须带当前 URL（区分 fallback 页）');
  assert.ok(wm.includes("win.once('closed', () => recovery.dispose())"), '窗口 closed 必须清理定时器/状态');
  assert.ok(wm.includes('retryUrl: rendererPageUrl(page)'), '重试目标必须与首次加载同一基址');
  assert.ok(
    wm.includes('data:text/html;charset=utf-8,${encodeURIComponent(html)}'),
    'fallback 页必须是本地 data: HTML（无远程地址）',
  );

  // ── ⑰ 反证：崩溃事件里不得再无条件 loadPage ───────────────────────────
  const goneStart = wm.indexOf("win.webContents.on('render-process-gone'");
  const stableStart = wm.indexOf("win.webContents.on('did-finish-load'", goneStart);
  assert.ok(goneStart >= 0, '找不到 render-process-gone 监听');
  assert.ok(stableStart > goneStart, '找不到紧邻的 did-finish-load 监听（切片锚点）');
  const crashListener = wm.slice(goneStart, stableStart);
  assert.ok(
    !crashListener.includes('loadPage(win, page)'),
    '旧行为反证：崩溃监听里不得再有无条件 loadPage(win, page)（应经控制器）',
  );
  assert.ok(!crashListener.includes('loadURL('), '崩溃监听里不得内联 loadURL（fallback 走注入原语）');
  assert.ok(crashListener.includes('if (win.isDestroyed()) return;'), '动作前必须先判窗口已销毁');
  assert.ok(
    /recovery\.onCrash\(/.test(crashListener),
    '崩溃监听必须落到 recovery.onCrash（不是旁路分支）',
  );

  // 两个原语各自也再判销毁（事件可能排在已 closed 的窗后面）。
  const primitives = wm.slice(
    wm.indexOf('function installRendererCrashRecovery'),
    wm.indexOf('\nfunction hardenWindow', goneStart),
  );
  assert.ok(
    (primitives.match(/if \(!win\.isDestroyed\(\)\)/g) ?? []).length >= 2,
    'loadPage / loadFallback 两个注入原语都必须判 isDestroyed',
  );

  // ── ⑱ 两处注册（向导窗 / 主窗）都必须经过同一个闸门 ───────────────────
  assert.ok(
    wm.includes("installRendererCrashRecovery(this.wizardWindow, 'wizard', 'wizard')"),
    '向导窗必须装崩溃恢复',
  );
  assert.ok(
    wm.includes("installRendererCrashRecovery(this.statusWindow, 'status', initialTab)"),
    '主窗（status 四页）必须装崩溃恢复',
  );
  assert.strictEqual(
    (wm.match(/installRendererCrashRecovery\(this\./g) ?? []).length,
    2,
    '注册点恰好两处（不多不少）',
  );

  // ── ⑲ 头注承诺不得再与代码相反 ────────────────────────────────────────
  // 这段头注在 `rendererPageUrl` 之前（installRendererCrashRecovery 上方的是
  // fallback 页那句短注释），按标记取才不会观察到隔壁的块。
  const docStart = wm.indexOf('/**\n * UIAUD-B1-P1-1 / C5');
  assert.ok(docStart >= 0, '找不到崩溃恢复的头注块');
  const doc = wm.slice(docStart, wm.indexOf('function rendererPageUrl', docStart));
  assert.ok(!doc.includes('这里没有 data: fallback 页'), '头注不得再声称"没有 fallback 页"');
  assert.ok(doc.includes('MAX_RENDERER_RECOVERY_ATTEMPTS') || doc.includes('30s 内最多自动重载 2 次'),
    '头注必须写明闸门口径');
  // 中文在注释里会跨行折行（「已停止」/「自动恢复」被换行切开），按词而不是
  // 按整句判，避免判据被排版变化骗过。
  assert.ok(
    doc.includes('已停止') && doc.includes('自动恢复'),
    '头注必须写明超限后「已停止自动恢复」的行为',
  );
  assert.ok(doc.includes('fallback'), '头注必须写明超限后改载 fallback 页');
}

function main(): void {
  console.log('renderer-crash-recovery.selftest');
  testPureFunctions();
  console.log('  ok ①②③④ 纯函数：窗口边界 / 上限 / URL 判定 / 转义');
  testGate();
  console.log('  ok ⑤ 前 2 次 loadPage、第 3 次 fallback、stop warn 一次且带次数');
  console.log('  ok ⑥ 30s 窗口过后计数复位');
  testStableLoad();
  console.log('  ok ⑦⑧⑨ 稳定加载 30s 复位 / 窗口内再崩重新计数 / fallback 页不算稳定加载');
  testDispose();
  console.log('  ok ⑩ dispose 之后空转且清定时器');
  testFallbackHtml();
  console.log('  ok ⑪⑫⑬⑭⑮ fallback HTML 转义反证 / 无远程资源 / disabled / 缺字段');
  testWiring();
  console.log('  ok ⑯⑰⑱⑲ 接线：用控制器、事件里无无条件 loadPage、两处注册、头注不再反向');
  console.log('renderer-crash-recovery.selftest: all assertions passed');
}

main();
