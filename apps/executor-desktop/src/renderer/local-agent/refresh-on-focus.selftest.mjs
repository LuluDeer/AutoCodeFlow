/**
 * H8/I7：Inspector 文件树 / Git 自动刷新自检。
 * 入口：node src/renderer/local-agent/refresh-on-focus.selftest.mjs（apps/executor-desktop 下）。
 * 纯函数真执行 + 源码接线断言；不依赖 DOM / 浏览器。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };

function loadTs(file) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    throw new Error(`refresh-on-focus selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const R = loadTs(resolve(here, 'refresh-on-focus.ts'));
const GAP = R.REFRESH_ON_FOCUS_MIN_GAP_MS;
const POLL = R.REFRESH_VISIBLE_POLL_INTERVAL_MS;

// ① 常量：8s 防抖、30s 可见轮询。
eq(GAP, 8000, '最小间隔 8s');
eq(POLL, 30000, '可见轮询 30s');
ok(POLL > GAP, '轮询周期大于防抖间隔');

// ② shouldRefreshOnFocus 间隔边界。
{
  eq(R.shouldRefreshOnFocus(1000, 0, GAP), true, '首次 lastAt=0 允许刷新');
  eq(R.shouldRefreshOnFocus(1000, 1000, GAP), false, '同刻不刷新');
  eq(R.shouldRefreshOnFocus(1000 + GAP - 1, 1000, GAP), false, '差 1ms 不刷新');
  eq(R.shouldRefreshOnFocus(1000 + GAP, 1000, GAP), true, '恰好等于间隔允许');
  eq(R.shouldRefreshOnFocus(1000 + GAP + 1, 1000, GAP), true, '超过间隔允许');
  eq(R.shouldRefreshOnFocus(500, 1000, GAP), false, '时间倒流不刷新');
  eq(R.shouldRefreshOnFocus(1000, 1000, 0), true, 'minGap=0 允许');
  eq(R.shouldRefreshOnFocus(Number.NaN, 0, GAP), false, 'NaN now 不刷新');
  eq(R.shouldRefreshOnFocus(1000, Number.NaN, GAP), false, 'NaN lastAt 不刷新');
  eq(R.shouldRefreshOnFocus(1000, 0, Number.NaN), false, 'NaN minGap 不刷新');
}

// ③ isRefreshableSubview：tree/git 允许，diff/隐藏/离屏/未知拒绝。
{
  eq(R.isRefreshableSubview('tree', 'visible'), true, 'tree + visible 允许');
  eq(R.isRefreshableSubview('git', 'visible'), true, 'git + visible 允许');
  eq(R.isRefreshableSubview('diff', 'visible'), false, 'diff 不轮询');
  eq(R.isRefreshableSubview('tree', 'hidden'), false, '窗口隐藏不刷新');
  eq(R.isRefreshableSubview('git', 'hidden'), false, 'git 隐藏不刷新');
  eq(R.isRefreshableSubview('tree', 'prerender'), false, '离屏 prerender 不刷新');
  eq(R.isRefreshableSubview('git', undefined), false, '未知可见性不刷新');
  eq(R.isRefreshableSubview(undefined, 'visible'), false, '未知子视图不刷新');
  eq(R.isRefreshableSubview(null, 'visible'), false, 'null 子视图不刷新');
  eq(R.isRefreshableSubview('tree', null), false, 'null 可见性不刷新');
}

// ④ RefreshGate：首次申请成功即更新 lastAt；在途/间隔内拒绝；force 只绕间隔不绕单飞。
{
  const gate = R.createRefreshGate(0);
  eq(gate, { lastAt: 0, inFlight: false }, 'createRefreshGate 初始形状');
  eq(R.tryBeginRefresh(gate, 1000, GAP), true, '首次申请成功');
  eq(gate.lastAt, 1000, '申请成功立即更新 lastAt');
  eq(gate.inFlight, true, '申请成功置 inFlight');
  eq(R.tryBeginRefresh(gate, 2000, GAP), false, '在途时拒绝');
  eq(R.tryBeginRefresh(gate, 2000, GAP, true), false, 'force 不能绕过在途单飞');
  eq(gate.lastAt, 1000, '被拒绝不更新 lastAt');
  R.finishRefresh(gate);
  eq(gate.inFlight, false, 'finishRefresh 释放单飞');
  eq(R.tryBeginRefresh(gate, 1000 + GAP - 1, GAP), false, '间隔内拒绝');
  eq(R.tryBeginRefresh(gate, 1000 + GAP, GAP), true, '间隔到允许');
  eq(gate.lastAt, 1000 + GAP, '再次成功更新 lastAt');
  R.finishRefresh(gate);
  eq(R.tryBeginRefresh(gate, 1000 + GAP + 10, GAP, true), true, '手动 force 绕过间隔');
  eq(gate.lastAt, 1000 + GAP + 10, 'force 也更新 lastAt');
  R.finishRefresh(gate);
  eq(R.tryBeginRefresh(null, 1, GAP), false, '无 gate 拒绝');
  eq(R.tryBeginRefresh(gate, Number.NaN, GAP, true), false, 'NaN 时间拒绝');
  R.markRefresh(gate, 5000);
  eq(gate.lastAt, 5000, 'markRefresh 更新 lastAt');
  eq(R.tryBeginRefresh(gate, 5000 + 100, GAP), false, 'markRefresh 后间隔内拒绝');
}

// ⑤ 事件风暴模拟：focus + visibilitychange + 30s 轮询同刻到达只发一次；失败后释放单飞。
{
  const gate = R.createRefreshGate(0);
  let requests = 0;
  const request = (now, force = false) => {
    if (!R.tryBeginRefresh(gate, now, GAP, force)) return false;
    requests += 1;
    // 模拟异步请求：此刻仍在途，立即 finish 也因 lastAt 更新挡住间隔内事件。
    R.finishRefresh(gate);
    return true;
  };
  eq(request(30_000), true, '首轮 focus 发出请求');
  eq(request(30_000), false, '同刻 visibilitychange 被防抖');
  eq(request(30_000), false, '同刻轮询被防抖');
  eq(request(35_000), false, '5s 后再次 focus 仍被防抖');
  eq(request(38_000), true, '8s 后允许');
  eq(request(38_000), false, '同刻重复事件被防抖');
  eq(requests, 2, '整段风暴只发 2 次请求');
  eq(request(50_000, true), true, '手动刷新 force 不被防抖吞掉');
  eq(requests, 3, '手动刷新保留');
  // 轮询周期 30s > 8s，稳定期每次轮询都应放行。
  eq(request(80_000), true, '30s 轮询允许');
  eq(request(110_000), true, '下一轮 30s 轮询允许');
  eq(requests, 5, '轮询稳定推进');
}

// ⑥ 源码接线断言：FilesContent 与 useWorkspaceFileContext。
{
  const inspector = readFileSync(resolve(here, 'components', 'InspectorFilesContent.tsx'), 'utf8');
  const hook = readFileSync(resolve(here, 'components', 'useWorkspaceFileContext.ts'), 'utf8');

  ok(inspector.includes("from '../refresh-on-focus'"), 'SessionInspector 引入 refresh-on-focus');
  ok(inspector.includes('window.addEventListener(\'focus\''), 'FilesContent 监听 window focus');
  ok(inspector.includes("document.addEventListener('visibilitychange'"), 'FilesContent 监听 visibilitychange');
  ok(inspector.includes('window.setInterval(') && inspector.includes('REFRESH_VISIBLE_POLL_INTERVAL_MS'), 'FilesContent 30s 可见轮询');
  ok(inspector.includes('isRefreshableSubview(current, document.visibilityState)'), 'FilesContent 按子视图 + 可见性判定');
  ok(inspector.includes('tryBeginRefresh(autoRefreshGateRef.current'), 'FilesContent 使用防抖 gate');
  ok(inspector.includes('finishRefresh(autoRefreshGateRef.current)'), 'FilesContent 释放 gate');
  ok(inspector.includes("if (current === 'git') loadGitStatus();"), 'git 子视图刷新走 loadGitStatus');
  ok(inspector.includes('else onRefreshFilesRef.current();'), 'tree 子视图刷新走 onRefreshFiles');
  ok(inspector.includes('gitRefreshingRef.current'), 'Git 请求单飞闸存在');
  ok(inspector.includes('if (gitRefreshingRef.current) return undefined;'), 'Git 在途跳过');
  ok(inspector.includes('markRefresh(autoRefreshGateRef.current, Date.now())'), '手动刷新保留并推进防抖窗口');
  ok(inspector.includes('onRefreshFiles();') && inspector.includes('loadGitStatus();'), '手动刷新原有分支保留');
  ok(inspector.includes('if (subView === \'diff\') return undefined;'), 'diff 子视图仍不发 Git 请求');
  ok(inspector.includes('window.removeEventListener(\'focus\''), 'FilesContent 卸载移除 focus 监听');
  ok(inspector.includes('document.removeEventListener(\'visibilitychange\''), 'FilesContent 卸载移除 visibilitychange 监听');
  ok(inspector.includes('window.clearInterval(timer)'), 'FilesContent 卸载清理定时器');
  ok(!inspector.includes('showToast') && !inspector.includes('useToast'), 'FilesContent 不新增 toast');

  ok(hook.includes("from '../refresh-on-focus'"), 'useWorkspaceFileContext 引入 refresh-on-focus');
  ok(hook.includes('window.addEventListener(\'focus\''), 'hook 监听 window focus');
  ok(hook.includes("document.addEventListener('visibilitychange'"), 'hook 监听 visibilitychange');
  ok(hook.includes('isRefreshableView(document.visibilityState)'), 'hook 仅可见时刷新');
  ok(hook.includes('tryBeginRefresh(focusRefreshGateRef.current'), 'hook 使用防抖 gate');
  ok(hook.includes('finishRefresh(focusRefreshGateRef.current)'), 'hook 释放 gate');
  ok(hook.includes('mountedRef.current'), 'hook 卸载后不 setState');
  ok(hook.includes('refreshInFlightRef.current'), 'hook 文件刷新单飞');
  ok(hook.includes('initialLoadingRef.current'), 'hook 初始加载期间不并发刷新');
  ok(hook.includes('refreshSeqRef.current'), 'hook 会话切换作废旧刷新');
  ok(hook.includes('const terminal = event.type === \'done\' || event.session?.status === \'succeeded\';'), 'done 事件刷新语义未改');
  ok(hook.includes('if (!terminal || refreshedOnDoneRef.current) return;'), 'done 只刷新一次语义未改');
  ok(hook.includes('window.removeEventListener(\'focus\''), 'hook 卸载移除 focus 监听');
  ok(hook.includes('document.removeEventListener(\'visibilitychange\''), 'hook 卸载移除 visibilitychange 监听');
  ok(!hook.includes('setInterval'), 'hook 不做额外轮询');
  ok(!hook.includes('showToast'), 'hook 不新增 toast');
  ok(hook.includes('setFilesError(ipcErrorMessage(err))'), '失败保留现有错误提示');
}

console.log(`refresh-on-focus selftest passed (${checks} checks)`);
