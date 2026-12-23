/**
 * R31 折叠头自检（纯投影 + 文案 + 开合缓存 + ConversationPane 源码接线）。
 *
 * 覆盖：
 *  ① 耗时扣除审批等待：无审批 / 单段 / 跨多段 / 重叠合并 / 审批在跨度外 /
 *    审批 createdAt 恰等于 step 时间戳 / 等待不越界（clamp 0）/
 *    时间不可解析回退 null（step 与 approval 两侧）。
 *  ② conversationTurnGroups 投影：activity 新字段 failedCount / cancelledCount /
 *    pendingApprovalCount / latencyMs，approval 归组不变。
 *  ③ 失败 / 取消计数：互斥、只认结构化 toolPart.status === 'error'、取消按文本标记。
 *  ④ zh/en 文案：失败/取消/待审批计数键集成对、插值、单复数。
 *  ⑤ 开合状态 LRU：按 (sessionId, disclosure) 区分、跨会话保留、最近使用保留、
 *    上限淘汰、非法 key 安全、默认单例。
 *  ⑥ 源码接线：ConversationPane 读缓存（无组件内 turnActivityOpen）、折叠头展示
 *    三个计数、turn-units 不新增静态 import（旧 selftest 严格依赖注入仍绿）。
 *
 * 验收边界：单测 / 内存替身（AGENTS.md §4.4 级别 2），不是真 Electron 渲染验证。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

function loadTs(file, deps = {}) {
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
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`fold-latency selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// turn-units.ts 必须保持零运行时依赖（旧 selftest 严格注入表只给了空 deps）。
const turnUnits = loadTs(resolve(here, 'turn-units.ts'));
const foldLatency = loadTs(resolve(here, 'fold-latency.ts'), { './turn-units': turnUnits });
const { conversationTurnGroups } = turnUnits;
const { foldLatencyOf, foldLatencyMs, foldOutcomeCountsOf, isCancelledStep } = foldLatency;
const {
  createFoldDisclosureCache,
  foldDisclosureCache,
  foldDisclosureCacheKey,
  FOLD_DISCLOSURE_CACHE_LIMIT,
} = foldLatency;

// ── 时间夹具 ────────────────────────────────────────────────────────────────
const BASE = Date.parse('2026-12-20T00:00:00.000Z');
const at = (seconds) => new Date(BASE + seconds * 1000).toISOString();
const step = (seq, kind, second, extra = {}) => ({
  seq, kind, summary: `step-${seq}`, timestamp: at(second), ...extra,
});
const tool = (seq, second, status, output = '', extra = {}) => step(seq, 'tool', second, {
  toolPart: { tool: 'local.tool', status, ...(output ? { output } : {}) }, ...extra,
});
const approval = (key, createdAt, status = 'granted') => ({ key, title: 'a', detail: '', createdAt, status });

// ── ① 耗时扣除审批等待 ──────────────────────────────────────────────────────
{
  // 无审批：原样墙钟跨度（10s）。
  const none = foldLatencyOf([step(1, 'tool', 0), step(2, 'tool', 10)], []);
  eq(none.latencyMs, 10_000, '无审批 → 墙钟跨度');
  eq(none.wallMs, 10_000, 'wallMs 记录墙钟跨度');
  eq(none.approvalWaitMs, 0, '无审批 → 等待 0');
  eq(foldLatencyMs([step(1, 'tool', 0), step(2, 'tool', 10)]), 10_000, 'foldLatencyMs 便捷入口');

  // 单段审批：0→10→70→80，createdAt=11，下一个 step=70，扣 59s。
  const singleSteps = [step(1, 'tool', 0), step(2, 'tool', 10), step(3, 'tool', 70), step(4, 'verify', 80)];
  const single = foldLatencyOf(singleSteps, [approval('a1', at(11))]);
  eq(single.wallMs, 80_000, '单段：墙钟 80s');
  eq(single.approvalWaitMs, 59_000, '单段：等待 59s（createdAt 11 → 下一个 step 70）');
  eq(single.latencyMs, 21_000, '单段：80 − 59 = 21s');
  eq(foldLatencyMs(singleSteps, [approval('a1', at(11))]), 21_000, 'foldLatencyMs 与 foldLatencyOf 一致');

  // 跨多段审批：两段等待分别扣，总扣 59s + 49s = 108s。
  const multiSteps = [
    step(1, 'tool', 0), step(2, 'tool', 10), step(3, 'tool', 70),
    step(4, 'tool', 80), step(5, 'tool', 130), step(6, 'verify', 140),
  ];
  const multi = foldLatencyOf(multiSteps, [approval('a1', at(11)), approval('a2', at(81))]);
  eq(multi.approvalWaitMs, 108_000, '跨多段：59s + 49s');
  eq(multi.latencyMs, 32_000, '跨多段：140 − 108 = 32s');

  // 重叠审批区间合并只扣一次：11 与 20 都指向 step 70 → 并集 [11,70] = 59s。
  const overlapSteps = [step(1, 'tool', 0), step(2, 'tool', 10), step(3, 'tool', 70)];
  const overlap = foldLatencyOf(overlapSteps, [approval('a1', at(11)), approval('a2', at(20))]);
  eq(overlap.approvalWaitMs, 59_000, '重叠审批区间并集只扣一次');
  eq(overlap.latencyMs, 11_000, '重叠不重复扣（70 − 59）');

  // 审批 createdAt 恰等于某个 step 时间戳：等待从该时刻起算，终点是下一个 step。
  const boundary = foldLatencyOf(
    [step(1, 'tool', 0), step(2, 'tool', 10), step(3, 'tool', 70)],
    [approval('a1', at(10))],
  );
  eq(boundary.approvalWaitMs, 60_000, 'createdAt == step.timestamp：等待从该 step 起算');
  eq(boundary.latencyMs, 10_000, 'createdAt == step.timestamp：70 − 60 = 10s');

  // 审批完全落在跨度外：createdAt 晚于末 step（含 pending）→ 不扣。
  const after = foldLatencyOf(
    [step(1, 'tool', 0), step(2, 'tool', 10)],
    [approval('a1', at(20), 'pending')],
  );
  eq(after.approvalWaitMs, 0, '审批在跨度之后（pending）→ 不扣');
  eq(after.latencyMs, 10_000, '审批在跨度之后 → 墙钟');

  // createdAt 早于首 step：下一个 step 就是首 step → 无重叠。
  const before = foldLatencyOf(
    [step(1, 'tool', 10), step(2, 'tool', 20)],
    [approval('a1', at(0))],
  );
  eq(before.approvalWaitMs, 0, '审批早于 activity → 不扣');
  eq(before.latencyMs, 10_000, '审批早于 activity → 墙钟');

  // 等待不越界：只有一步，等待覆盖整个跨度 → clamp 0，不出现负数。
  const clamped = foldLatencyOf([step(1, 'tool', 0)], [approval('a1', at(0))]);
  eq(clamped.latencyMs, 0, '等待扣到 0 为止，不出现负数');

  // 时间不可解析回退：step timestamp 不可解析 → null。
  const badStep = foldLatencyOf([step(1, 'tool', 0), { ...step(2, 'tool', 10), timestamp: 'not-a-date' }], []);
  eq(badStep.latencyMs, null, 'step timestamp 不可解析 → latencyMs null');
  eq(badStep.wallMs, null, 'step timestamp 不可解析 → wallMs null');

  // 时间不可解析回退：approval.createdAt 不可解析 → null（无法判定是否含等待）。
  const badApproval = foldLatencyOf(
    [step(1, 'tool', 0), step(2, 'tool', 10)],
    [approval('a1', '')],
  );
  eq(badApproval.latencyMs, null, 'approval.createdAt 不可解析 → latencyMs null');

  // 末早于首 → null。
  eq(foldLatencyOf([step(1, 'tool', 10), step(2, 'tool', 0)], []).latencyMs, null, '末早于首 → null');

  // 空 steps → null（不抛）。
  eq(foldLatencyOf([], []).latencyMs, null, '空 steps → null');
  eq(foldLatencyOf(null, null).latencyMs, null, 'null 输入安全');
}

// ── ② conversationTurnGroups 投影 + ③ 失败/取消计数 ─────────────────────────
{
  const steps = [
    step(1, 'user', 0),
    step(2, 'plan', 1),
    tool(3, 2, 'error', '用户取消'),
    tool(4, 60, 'error', 'boom'),
    tool(5, 70, 'ok', 'fine'),
    step(6, 'assistant', 80),
  ];
  const approvals = [approval('p1', at(65), 'pending')];
  const groups = conversationTurnGroups(steps, approvals);
  eq(groups.length, 1, '一组 turn');
  const activity = groups[0].units.find((unit) => unit.kind === 'activity');
  ok(activity, '存在 activity unit');
  eq(activity.failedCount, 1, 'failedCount 只计非取消的结构化错误');
  eq(activity.cancelledCount, 1, 'cancelledCount 计用户取消标记的 error step');
  eq(activity.pendingApprovalCount, 1, 'pending 审批归到 activity（折叠头待审批计数）');
  eq(activity.latencyMs, 64_000, 'activity latencyMs = (70−1) − (70−65) = 64s');
  eq(groups[0].approvals.length, 1, 'approval 归组不变');

  // 取消/失败互斥：无 error → 两个计数都为 0；running/ok 不计。
  const clean = conversationTurnGroups([
    step(1, 'user', 0),
    tool(2, 1, 'ok', 'fine'),
    tool(3, 2, 'running', '用户取消'),
  ], []);
  const cleanActivity = clean[0].units.find((unit) => unit.kind === 'activity');
  eq(cleanActivity.failedCount, 0, 'ok/running 不计失败');
  eq(cleanActivity.cancelledCount, 0, 'ok/running 不计取消（只认结构化 error）');

  // 纯函数：counts + isCancelledStep。
  const counts = foldOutcomeCountsOf([
    tool(1, 1, 'error', '用户取消'),
    tool(2, 2, 'error', 'cancelled'),
    tool(3, 3, 'error', 'boom'),
    tool(4, 4, 'ok', 'ok'),
    tool(5, 5, 'running', ''),
    tool(6, 6, 'error', 'request aborted due to timeout'),
  ]);
  eq(counts, { failedCount: 2, cancelledCount: 2 }, 'foldOutcomeCountsOf 互斥分类（超时 aborted 不算取消）');
  eq(isCancelledStep(tool(1, 1, 'error', '用户取消')), true, '用户取消 → cancelled');
  eq(isCancelledStep(tool(2, 2, 'error', 'boom')), false, '普通错误 → failed');
  eq(isCancelledStep(tool(3, 3, 'ok', '用户取消')), false, 'status=ok 不因文本计取消');
  eq(isCancelledStep(tool(4, 4, 'error', 'request aborted due to timeout')), false, '超时 aborted 不误判为用户取消');

  // 任一 approval.createdAt 不可解析：无法判定它属于哪个 activity 的跨度 → 保守全局回退 null。
  const unreliable = conversationTurnGroups([
    step(1, 'user', 0), tool(2, 1, 'ok'), step(3, 'assistant', 10),
    step(4, 'user', 20), tool(5, 21, 'ok'),
  ], [approval('bad', 'nope')]);
  const firstAct = unreliable[0].units.find((u) => u.kind === 'activity');
  const secondAct = unreliable[1].units.find((u) => u.kind === 'activity');
  eq(firstAct.latencyMs, null, '任一 approval.createdAt 不可解析 → 所有 activity latency 回退 null（保守）');
  eq(secondAct.latencyMs, null, '不可解析审批所在 group 的 activity 也回退 null');

  // 多个 pending 审批 + 无审批：计数为 0。
  const noPending = conversationTurnGroups(steps, []);
  eq(noPending[0].units.find((u) => u.kind === 'activity').pendingApprovalCount, 0, '无 pending → 0');
}

// ── ④ zh/en 文案 ────────────────────────────────────────────────────────────
{
  const texts = loadTs(resolve(here, '..', 'texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  eq(Object.keys(texts.ZH).sort(), Object.keys(texts.EN).sort(), 'texts.ts zh/en 键集成对');
  for (const key of ['localWb4.execution.failedCount', 'localWb4.execution.cancelledCount', 'localWb4.execution.pendingCount']) {
    ok(Object.prototype.hasOwnProperty.call(texts.ZH, key), `ZH 含 ${key}`);
    ok(Object.prototype.hasOwnProperty.call(texts.EN, key), `EN 含 ${key}`);
  }
  eq(texts.ltForLocale('zh', 'localWb4.execution.failedCount', 2), '失败 2', 'zh 失败计数');
  eq(texts.ltForLocale('en', 'localWb4.execution.failedCount', 1), '1 failed', 'en 失败计数');
  eq(texts.ltForLocale('zh', 'localWb4.execution.cancelledCount', 1), '取消 1', 'zh 取消计数');
  eq(texts.ltForLocale('en', 'localWb4.execution.cancelledCount', 2), '2 cancelled', 'en 取消计数');
  eq(texts.ltForLocale('zh', 'localWb4.execution.pendingCount', 3), '待审批 3', 'zh 待审批计数（无「项」后缀）');
  eq(texts.ltForLocale('en', 'localWb4.execution.pendingCount', 1), '1 pending approval', 'en 待审批单数');
  eq(texts.ltForLocale('en', 'localWb4.execution.pendingCount', 2), '2 pending approvals', 'en 待审批复数');
}

// ── ⑤ 开合状态 LRU 缓存 ─────────────────────────────────────────────────────
{
  ok(Number.isFinite(FOLD_DISCLOSURE_CACHE_LIMIT) && FOLD_DISCLOSURE_CACHE_LIMIT > 0, '缓存上限为正数');
  const cache = createFoldDisclosureCache(2);
  eq(cache.get('s1', 'turn-0:activity-0'), undefined, '未缓存 → undefined（回落默认规则）');

  cache.set('s1', 'turn-0:activity-0', true);
  eq(cache.get('s1', 'turn-0:activity-0'), true, '写入后可读');
  cache.set('s2', 'turn-0:activity-0', false);
  eq(cache.get('s2', 'turn-0:activity-0'), false, '同 disclosure 不同 session 互不污染');
  eq(cache.get('s1', 'turn-0:activity-0'), true, '切回原会话仍保留开合状态');
  eq(cache.size, 2, 'size 记录条数');

  // 最近使用（get）过的 s1 留下，淘汰最久未用的 s2。
  cache.set('s1', 'turn-0:activity-1', true);
  eq(cache.size, 2, '超上限后仍为 limit');
  eq(cache.has('s2', 'turn-0:activity-0'), false, '超上限淘汰最久未用（s2）');
  eq(cache.get('s1', 'turn-0:activity-0'), true, '最近使用过的 s1 条目保留');
  eq(cache.get('s1', 'turn-0:activity-1'), true, '新条目保留');

  // 覆盖写不增长。
  cache.set('s1', 'turn-0:activity-0', false);
  eq(cache.size, 2, '覆盖写不增加条数');
  eq(cache.get('s1', 'turn-0:activity-0'), false, '覆盖写生效');

  // 非法 key 安全。
  cache.set('', 'x', true);
  cache.set('s1', '', true);
  eq(cache.size, 2, '空 sessionId/disclosure 不写入');
  eq(cache.get('', 'x'), undefined, '空 sessionId 读取 → undefined');
  eq(cache.has('', 'x'), false, '空 sessionId has → false');

  cache.clear();
  eq(cache.size, 0, 'clear 清空');

  // 默认单例：按 (sessionId, disclosure) 缓存，跨会话保留；上限 500 不会无限涨。
  foldDisclosureCache.clear();
  foldDisclosureCache.set('session-A', 'turn-0:activity-0', true);
  foldDisclosureCache.set('session-B', 'turn-0:activity-0', false);
  eq(foldDisclosureCache.get('session-A', 'turn-0:activity-0'), true, '默认缓存 session-A 保留');
  eq(foldDisclosureCache.get('session-B', 'turn-0:activity-0'), false, '默认缓存 session-B 独立');
  eq(foldDisclosureCacheKey('s', 'd'), 's\u0000d', 'key 由 sessionId + 分隔符 + disclosure 组成');
  for (let i = 0; i < FOLD_DISCLOSURE_CACHE_LIMIT + 20; i += 1) {
    foldDisclosureCache.set(`bulk-${i}`, 'turn-0:activity-0', i % 2 === 0);
  }
  eq(foldDisclosureCache.size, FOLD_DISCLOSURE_CACHE_LIMIT, '默认缓存条数不超过上限');
  ok(!foldDisclosureCache.has('session-A', 'turn-0:activity-0'), '超出上限后旧会话条目被淘汰');
  foldDisclosureCache.clear();
}

// ── ⑥ 源码接线 ──────────────────────────────────────────────────────────────
{
  const paneSrc = readFileSync(resolve(here, '..', 'components', 'ConversationPane.tsx'), 'utf8');
  ok(paneSrc.includes('foldDisclosureCache.get(activeSession.id, activityKey)'), 'ConversationPane 读 window-local 缓存');
  ok(paneSrc.includes('foldDisclosureCache.set(activeSession.id, activityKey, !activityExpanded)'), 'ConversationPane 写缓存');
  ok(!paneSrc.includes('turnActivityOpen'), 'ConversationPane 不再用组件内 turnActivityOpen state');
  ok(paneSrc.includes('unit.cancelledCount'), '折叠头用 unit.cancelledCount');
  ok(paneSrc.includes('unit.pendingApprovalCount'), '折叠头用 unit.pendingApprovalCount');
  ok(paneSrc.includes("lt('localWb4.execution.failedCount'"), '折叠头失败计数走 texts 表');
  ok(paneSrc.includes("lt('localWb4.execution.cancelledCount'"), '折叠头取消计数走 texts 表');
  ok(paneSrc.includes("lt('localWb4.execution.pendingCount'"), '折叠头待审批计数走 texts 表');
  ok(paneSrc.includes('data-testid="wb-turn-activity-cancelled"'), '取消徽标有固定 testid');
  ok(paneSrc.includes('data-testid="wb-turn-activity-pending"'), '保留 wb-turn-activity-pending');
  ok(paneSrc.includes('unit.pendingApprovalCount > 0'), 'pending 计数条件独立于展开状态');
  ok(paneSrc.includes('<StepGroupRow'), 'W4：组头呈现走 StepGroupRow 人话摘要');
  ok(!paneSrc.includes('unit.kinds.map'), 'W4：组头不再拼 kind 列表');
  ok(paneSrc.includes('open={activityExpanded}'), 'W4：StepGroupRow 受控于 foldDisclosureCache 展开态');
  ok(paneSrc.includes('actionsForStep='), 'W4：回滚/分叉菜单经 actionsForStep 保留');

  const turnUnitsSrc = readFileSync(resolve(here, 'turn-units.ts'), 'utf8');
  ok(!turnUnitsSrc.includes("from './fold-latency'"), 'turn-units 不静态 import fold-latency（旧 selftest 依赖注入不破）');
  ok(existsSync(resolve(here, 'fold-latency.ts')), 'fold-latency.ts 存在');
  ok(foldLatency.foldLatencyOf === turnUnits.foldLatencyOf, 'fold-latency re-export 同源实现');
}

console.log(`fold-latency selftest ok (${checks} checks)`);
