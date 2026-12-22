/**
 * Plan 批准自测：显示/隐藏矩阵、标记持久化与坏值、幂等、纯文本有界、真实 send 链接线。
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

function loadTs(rel, deps = {}) {
  const file = resolve(here, rel);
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
    throw new Error(`plan-approval selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function fakeStorage(initial = null) {
  const map = new Map();
  if (typeof initial === 'string') map.set('acf.localAgent.planApprovals.v1', initial);
  let failWrites = false;
  return {
    map,
    failWrites: () => { failWrites = true; },
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      if (failWrites) throw new Error('quota');
      map.set(key, String(value));
    },
  };
}

const planStepsMod = loadTs('planSteps.ts');
const approval = loadTs('plan-approval.ts', { './planSteps': planStepsMod });
const {
  PLAN_APPROVAL_STORAGE_KEY,
  PLAN_APPROVAL_SEND_TEXT,
  PLAN_APPROVAL_CONTEXT_MAX,
  PLAN_APPROVAL_INJECTED_MAX,
  isPlanApprovalVisible,
  hasPlanApproval,
  markPlanApproved,
  planApprovalSnippet,
  planApprovalPlanBody,
  planApprovalInjectedMessage,
  mergeInjectedMessages,
  commitPlanApproval,
} = approval;

const step = { id: 'plan-1-abc', text: '真实步骤', state: 'pending' };
const base = { sessionId: 's1', permissionMode: 'plan', status: 'idle', step, approved: false };

// ① 显示矩阵：仅 plan 模式 + 非活跃 + 有最新 plan step + 未批准。
eq(isPlanApprovalVisible(base), true, '默认可显示');
for (const status of ['running', 'queued', 'waiting_approval']) {
  eq(isPlanApprovalVisible({ ...base, status }), false, `${status} 活跃态不显示`);
}
for (const status of ['idle', 'succeeded', 'failed', 'cancelled']) {
  eq(isPlanApprovalVisible({ ...base, status }), true, `${status} 非活跃态显示`);
}
eq(isPlanApprovalVisible({ ...base, permissionMode: 'guarded' }), false, '非 plan 模式不显示');
eq(isPlanApprovalVisible({ ...base, permissionMode: undefined }), false, '缺省权限不显示');
eq(isPlanApprovalVisible({ ...base, approved: true }), false, '已批准不显示');
eq(isPlanApprovalVisible({ ...base, step: null }), false, '无 plan step 不显示');
eq(isPlanApprovalVisible({ ...base, step: { ...step, id: '' } }), false, '坏 step id 不显示');
eq(isPlanApprovalVisible({ ...base, sessionId: '' }), false, '坏 session id 不显示');

// ② 持久化：按 session 隔离、坏值回落、写失败不抛。
const storage = fakeStorage();
eq(hasPlanApproval('s1', step.id, storage), false, '空存储未批准');
eq(markPlanApproved('s1', step.id, storage), true, '首次写入成功');
eq(hasPlanApproval('s1', step.id, storage), true, '同会话可读回');
eq(hasPlanApproval('s2', step.id, storage), false, '不同会话隔离');
eq(markPlanApproved('s1', step.id, storage), true, '重复写入仍成功（幂等）');
eq(JSON.parse(storage.getItem(PLAN_APPROVAL_STORAGE_KEY)).s1.length, 1, '重复写入不产生重复项');
for (const bad of ['', 'null', '[]', '42', '{', '{"s1":"x"}', '{"s1":["",42,"plan-ok"]}']) {
  const badStorage = fakeStorage(bad);
  eq(hasPlanApproval('s1', 'plan-ok', badStorage), bad === '{"s1":["",42,"plan-ok"]}', `坏值 ${bad} 安全回落`);
  eq(markPlanApproved('s1', step.id, badStorage), true, `坏值 ${bad} 可恢复写入`);
  eq(hasPlanApproval('s1', step.id, badStorage), true, `坏值 ${bad} 写后可回读`);
}
eq(markPlanApproved('s1', step.id, null), false, '空 storage 不写');
eq(markPlanApproved('', step.id, storage), false, '空 session 不写');
eq(markPlanApproved('s1', '', storage), false, '空 step 不写');
const failing = fakeStorage();
failing.failWrites();
eq(markPlanApproved('s1', step.id, failing), false, '写异常吞掉并返回 false');

// ③ 文本：只用真实 detail/summary，有界截断，无伪造。
eq(planApprovalSnippet(null), '', '空 step 无摘要');
eq(planApprovalSnippet({ detail: '  ', summary: '' }), '', '空白无摘要');
eq(planApprovalSnippet({ detail: ' 真实\n 计划 ', summary: 'S' }), '真实 计划', '优先 detail 且折行');
eq(planApprovalSnippet({ detail: '', summary: '真实摘要' }), '真实摘要', 'detail 缺失回退 summary');
eq(planApprovalSnippet({ text: 'PlanStep 文本', detail: 'D', summary: 'S' }), 'PlanStep 文本', 'PlanStep.text 优先（组件实际传入形状）');
eq(planApprovalSnippet({ text: '  ', detail: 'D' }), 'D', '空 text 回退 detail');
eq(planApprovalSnippet({ detail: 'x'.repeat(500) }).length, 241, '超过上限截断为 240 字 + 省略号');
ok(!planApprovalSnippet({ detail: 'x'.repeat(500) }).includes('完整计划'), '不伪造完整计划');

// ③b 批准后注入下一轮模型：正文来自真实 plan step 的 text（parsePlanSteps），不是 entry 候选串。
eq(planApprovalInjectedMessage(null), '', '空 step 无注入');
eq(planApprovalInjectedMessage({ detail: '  ', summary: '' }), '', '无计划正文返回空串（旧行为发送）');
const planBody = '1. 修复 A\n2. 验证 B';
const planInjected = planApprovalInjectedMessage({ detail: planBody, summary: '第 1 轮完成规划' });
ok(planInjected.includes('1. 修复 A') && planInjected.includes('2. 验证 B'),
  '注入含真实 plan step 的 text 全文且保留换行');
ok(!planInjected.includes('第 1 轮完成规划'), '有 detail 时不拼造 summary');
ok(planApprovalInjectedMessage({ detail: '  ', summary: '1. 真实摘要\n2. 第二步' }).includes('真实摘要'),
  'detail 空白回退 summary 并同样按 plan step 解析');
ok(planApprovalInjectedMessage({ text: '验证结果' }).includes('验证结果'), 'PlanStep.text 形状可直接注入');
eq(planApprovalInjectedMessage({ detail: 'python main.py — notes' }), '', 'entry 候选串不是计划正文，不注入');
eq(planApprovalInjectedMessage({ detail: 'node main.js — write file then verify' }), '', 'entry 候选串（node）同样不注入');
eq(planApprovalPlanBody({ detail: planBody }), '1. 修复 A\n2. 验证 B', '正文由全部真实 plan step.text 编号组成');

// 完整正文：200 条 step、> 2000 字，一条不丢，不再截断到 2000。
const manySteps = Array.from({ length: 200 }, (_, i) => `${i + 1}. 步骤 ${i + 1} ${'x'.repeat(20)}`).join('\n');
const fullPlan = planApprovalInjectedMessage({ detail: manySteps });
ok(fullPlan.includes('1. 步骤 1 ') && fullPlan.includes('200. 步骤 200 '), '完整正文注入：首尾 step 都在');
ok(fullPlan.length > 2000, '正文超过 2000 字仍完整注入，不再截断到 2000');
ok(!fullPlan.includes('计划正文已截断'), '未超过上限时不带截断标记');

// 超长显式截断（UTF-16 预算，不切代理对）。
const longPlan = planApprovalInjectedMessage({ detail: `1. ${'x'.repeat(30000)}` });
ok(longPlan.length <= PLAN_APPROVAL_CONTEXT_MAX, '超长计划截断到 ≤20000 字');
ok(longPlan.includes('计划正文已截断'), '超长计划带显式截断标记');
ok(longPlan.includes('x'.repeat(1000)), '截断保留前段真实正文');
ok(!longPlan.includes('x'.repeat(30000)), '截断不保留完整超长正文');
eq(PLAN_APPROVAL_CONTEXT_MAX, 20_000, '与主进程 injectedMessages 单条上限一致');
const emojiPlan = planApprovalInjectedMessage({ detail: `1. ${'😀'.repeat(15000)}` });
ok(emojiPlan.length <= PLAN_APPROVAL_CONTEXT_MAX && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(emojiPlan),
  '截断不把代理对切半');

// ③c 与既有文件注入合并：保序、去重（幂等）、过滤坏值、与主进程契约同界；
// 附加注入（计划正文）预留槽位，50 条 base 也挤不掉，省略有可见说明。
const fileInjected = '参考工作区文件：a.ts（已注入 10 字符）\n<workspace-file path="a.ts">\nlet a = 1;\n</workspace-file>';
const merged = mergeInjectedMessages([fileInjected], [planInjected]);
eq(merged, [fileInjected, planInjected], '既有文件注入与计划正文合并，保序');
eq(mergeInjectedMessages(merged, [planInjected]), merged, '重复合并幂等（不重复追加计划）');
eq(mergeInjectedMessages([fileInjected, fileInjected, '', 42], [planInjected, planInjected]), merged,
  '过滤空值/非字符串并去重');
eq(mergeInjectedMessages([fileInjected], []), [fileInjected], '无计划正文时与原文件注入一致');
eq(mergeInjectedMessages([fileInjected], ['']), [fileInjected], '空计划注入不改变既有文件注入');
eq(mergeInjectedMessages(undefined, [planInjected]), [planInjected], '无文件注入也可合并');
const fileSnap = [fileInjected];
const extraSnap = [planInjected];
mergeInjectedMessages(fileSnap, extraSnap);
eq([fileSnap, extraSnap], [[fileInjected], [planInjected]], '合并不改入参');
const clippedInjected = mergeInjectedMessages([], ['y'.repeat(30000)])[0];
eq(clippedInjected.length, PLAN_APPROVAL_CONTEXT_MAX, '合并单条同样有界');
ok(clippedInjected.includes('注入内容已截断'), '合并超长单条显式标记截断');
eq(mergeInjectedMessages(Array.from({ length: 60 }, (_, i) => `m${i}`), ['extra']).length,
  PLAN_APPROVAL_INJECTED_MAX, '合并后仍遵守主进程 ≤50 条上限');
const fiftyBase = Array.from({ length: 50 }, (_, i) => `m${i}`);
const fiftyMerged = mergeInjectedMessages(fiftyBase, [planInjected]);
eq(fiftyMerged.length, PLAN_APPROVAL_INJECTED_MAX, '50 条 base + plan 仍 ≤50');
ok(fiftyMerged.includes(planInjected), '50 条 base 时 plan 正文仍在');
ok(!fiftyMerged.includes('m49'), '为 plan 预留槽位，挤掉 base 末条');
ok(fiftyMerged.some((m) => m.includes('上限未发送')), 'base 被挤掉有可见省略说明');
const sixtyMerged = mergeInjectedMessages(Array.from({ length: 60 }, (_, i) => `n${i}`), ['extra']);
ok(sixtyMerged.includes('extra'), '60 条 base 时 extra 仍在');
ok(sixtyMerged.some((m) => m.includes('另有') && m.includes('上限')), '省略条数可见告知');

// ③d 批准提交顺序：成功 send 才 mark；失败回滚模式并释放锁（可重试，不锁死）。
{
  const lock = new Set();
  const calls = [];
  const okCommit = await commitPlanApproval({
    inFlight: lock,
    lockKey: 's1:plan-1',
    setMode: async (mode) => { calls.push(`mode:${mode}`); return true; },
    send: async () => { calls.push('send'); return true; },
    markApproved: () => { calls.push('mark'); return true; },
  });
  eq(okCommit, true, '成功提交返回 true');
  eq(calls, ['mode:guarded', 'send', 'mark'], '成功顺序：切 guarded → send → 才 mark');
  ok(lock.has('s1:plan-1'), '成功后保留内存锁');
  const repeat = await commitPlanApproval({
    inFlight: lock,
    lockKey: 's1:plan-1',
    setMode: async () => { calls.push('mode:again'); return true; },
    send: async () => { calls.push('send:again'); return true; },
    markApproved: () => { calls.push('mark:again'); return true; },
  });
  eq(repeat, false, '锁在时重复批准直接返回');
  eq(calls.length, 3, '重复批准不再 send / mark');
}
{
  const lock = new Set();
  const calls = [];
  const res = await commitPlanApproval({
    inFlight: lock,
    lockKey: 's2:plan-1',
    setMode: async (mode) => { calls.push(`mode:${mode}`); return true; },
    send: async () => { calls.push('send'); return false; },
    markApproved: () => { calls.push('mark'); return true; },
  });
  eq(res, false, 'send 失败 → 未批准');
  eq(calls, ['mode:guarded', 'send', 'mode:plan'], 'send 失败回滚到 plan 模式');
  eq(lock.has('s2:plan-1'), false, 'send 失败释放内存锁（可重试，不锁死）');
  const retry = await commitPlanApproval({
    inFlight: lock,
    lockKey: 's2:plan-1',
    setMode: async (mode) => { calls.push(`retry-mode:${mode}`); return true; },
    send: async () => { calls.push('retry-send'); return true; },
    markApproved: () => { calls.push('retry-mark'); return true; },
  });
  eq(retry, true, '失败后可重试成功');
  eq(calls.slice(3), ['retry-mode:guarded', 'retry-send', 'retry-mark'], '重试仍走 send 成功后才 mark');
}
{
  const lock = new Set();
  const calls = [];
  const res = await commitPlanApproval({
    inFlight: lock,
    lockKey: 's3:plan-1',
    setMode: async (mode) => { calls.push(`mode:${mode}`); return mode === 'plan'; },
    send: async () => { calls.push('send'); return true; },
    markApproved: () => { calls.push('mark'); return true; },
  });
  eq(res, false, '切 guarded 失败 → 不发送');
  eq(calls, ['mode:guarded'], '切 guarded 失败不发消息、不标记');
  eq(lock.has('s3:plan-1'), false, '切模式失败也释放锁');
}
{
  const lock = new Set();
  const calls = [];
  const res = await commitPlanApproval({
    inFlight: lock,
    lockKey: 's4:plan-1',
    setMode: async (mode) => { calls.push(`mode:${mode}`); return true; },
    send: async () => { calls.push('send'); throw new Error('boom'); },
    markApproved: () => { calls.push('mark'); return true; },
  });
  eq(res, false, 'send 抛错 → 未批准');
  ok(!calls.includes('mark'), 'send 抛错不 mark');
  eq(calls[calls.length - 1], 'mode:plan', 'send 抛错回滚 plan 模式');
  eq(lock.has('s4:plan-1'), false, 'send 抛错释放锁');
}
{
  const lock = new Set();
  let marks = 0;
  const res = await commitPlanApproval({
    inFlight: lock,
    lockKey: 's5:plan-1',
    setMode: async () => true,
    send: async () => true,
    markApproved: () => { marks += 1; return false; },
  });
  eq(res, false, '写标记失败返回 false');
  eq(marks, 1, '写标记失败只尝试一次');
  ok(lock.has('s5:plan-1'), '已成功发送后保留锁，避免重复发送');
}

// ④ 文案成对：zh/en 键集一致且都能解析。
let locale = 'zh';
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
const texts = loadTs('plan-approval-texts.ts', { '../../i18n': { resolveRendererLocale: () => locale } });
eq(Object.keys(texts.PLAN_APPROVAL_ZH).sort(), Object.keys(texts.PLAN_APPROVAL_EN).sort(), 'zh/en 键集一致');
eq(texts.planApprovalT('plan.approval.accept'), '批准并继续', '中文可解析');
locale = 'en';
eq(texts.planApprovalT('plan.approval.accept'), 'Approve & continue', '英文可解析');
locale = 'zh';

// ⑤ 组件：显示态有四个 testid，按钮带 aria-label/title，点击转发。
const React = (await import('react')).default;
function loadCard() {
  return loadTs('../components/PlanApprovalCard.tsx', {
    react: { __esModule: true, default: React, ...React },
    '../../ui': { cn: (...parts) => parts.filter(Boolean).join(' ') },
    '../conversation/planSteps': {},
    '../conversation/plan-approval': { planApprovalSnippet, PLAN_APPROVAL_SEND_TEXT },
    '../conversation/plan-approval-texts': { planApprovalT: texts.planApprovalT },
  }).default;
}
const Card = loadCard();
let accepted = 0;
let dismissed = 0;
const tree = Card({ step: { ...step, detail: '真实计划' }, onAccept: () => { accepted += 1; }, onDismiss: () => { dismissed += 1; } });
function findAll(node, id, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const child of node) findAll(child, id, out); return out; }
  if (node.props?.['data-testid'] === id) out.push(node);
  if (node.props?.children) findAll(node.props.children, id, out);
  return out;
}
for (const id of ['wb-plan-approval', 'wb-plan-approval-text', 'wb-plan-approval-accept', 'wb-plan-approval-dismiss']) {
  eq(findAll(tree, id).length, 1, `${id} 存在且唯一`);
}
const accept = findAll(tree, 'wb-plan-approval-accept')[0];
const dismiss = findAll(tree, 'wb-plan-approval-dismiss')[0];
ok(accept.props['aria-label'] && accept.props.title, '批准按钮有 aria-label/title');
ok(dismiss.props['aria-label'] && dismiss.props.title, '暂缓按钮有 aria-label/title');
accept.props.onClick();
dismiss.props.onClick();
eq([accepted, dismissed], [1, 1], '点击转发到回调');

// ⑥ 真实 send 链接线（源码级）：批准必须经 setPermissionMode + send(固定文本, 计划注入)，不得直接 call api。
const controllerSrc = readFileSync(resolve(here, '../components/useLocalWorkbenchController.ts'), 'utf8');
const sendBlock = controllerSrc.slice(controllerSrc.indexOf('async function send('), controllerSrc.indexOf('async function approvePlan('));
const approveBlock = controllerSrc.slice(controllerSrc.indexOf('async function approvePlan('), controllerSrc.indexOf('async function cancel('));
ok(/async function send\(\s*overrideText\?: string,\s*extraInjectedMessages: readonly string\[\] = \[\],?\s*\): Promise<boolean>/.test(controllerSrc),
  'send 支持 overrideText + 附加注入并返回是否成功');
ok(/return await runAction\(/.test(sendBlock), 'send 把真实 send 成败回传给 approvePlan');
ok(/attachmentInjectedMessages\(stagedAttachments\)/.test(sendBlock) && /buildInjectedMessages\(fileCtx\.selectedPaths\)/.test(sendBlock),
  'send 合并附件正文 + 既有文件注入');
ok(/mergeInjectedMessages\([\s\S]*?extraInjectedMessages,?\s*\)/.test(sendBlock),
  'send 把计划正文作为 extra 交给 merge（预留槽位）');
ok(/queueRuntimeRef\.current\?\.enqueue\(id, text, injectedMessages\)/.test(controllerSrc),
  '活跃态入队同样携带合并后的 injectedMessages');
ok(/api\.sendMessage\(\{ id, message: text, injectedMessages \}\)/.test(controllerSrc), 'send 仍走真实 api.sendMessage');
ok(/void send\(overrideText, extraInjectedMessages\)/.test(controllerSrc), '失败重试保留附加注入');
ok(/commitPlanApproval\(\{/.test(approveBlock), 'approvePlan 经统一提交顺序（锁→guarded→send→mark）');
ok(/setMode: async \(mode\) => \{/.test(approveBlock) && /return setPermissionMode\(mode\)/.test(approveBlock),
  '批准先切回 guarded 并知道成败');
ok(/approvedPlanInjected = planApprovalInjectedMessage\(step\)/.test(controllerSrc), '批准时保留该 plan step 的真实正文');
ok(/const extraInjected = approvedPlanInjected \? \[approvedPlanInjected\] : \[\];/.test(controllerSrc),
  '无计划正文时附加注入为空，仍按旧行为发送');
ok(/send: \(\) => send\(PLAN_APPROVAL_CONTINUE_TEXT, extraInjected\)/.test(approveBlock),
  '批准经 send 发送固定文本并附带计划正文注入（不塞进可见消息）');
ok(/markApproved: \(\) => markPlanApproved\(id, approvedStepId, planStorage\)/.test(approveBlock),
  'markApproved 只在 commitPlanApproval 的 send 成功后调用');
ok(!/markPlanApproved\(id, approvedStepId/.test(approveBlock.slice(0, approveBlock.indexOf('commitPlanApproval({'))),
  'approvePlan 不再先写已批准标记');
ok(/planApprovalInFlightRef\.current/.test(approveBlock), 'controller 内存锁防重复批准');
ok(/inFlight: planApprovalInFlightRef\.current/.test(approveBlock), '提交顺序复用 controller 内存锁');
eq(PLAN_APPROVAL_SEND_TEXT, '已批准，请按计划执行', '固定文本精确匹配');
const paneSrc = readFileSync(resolve(here, '../components/ConversationPane.tsx'), 'utf8');
ok(/onApprovePlan\?: \(\) => void/.test(paneSrc), 'pane 有 onApprovePlan 契约');
ok(/onAccept=\{\(\) => \{[\s\S]*?onApprovePlan\(\);[\s\S]*?\}\}/.test(paneSrc), 'pane onAccept 直接调 controller.approvePlan');
ok(!/markPlanApproved\(/.test(paneSrc), 'pane 不再预写已批准标记（controller send 成功后才写）');
ok(!/planApprovalBusy/.test(paneSrc), 'pane 不再用永久 busy 状态锁死失败后的重试');
const renderSrc = readFileSync(resolve(here, '../../pages/LocalWorkbenchRender.tsx'), 'utf8');
ok(/onApprovePlan: \(\) => \{ void c\.approvePlan\(\); \}/.test(renderSrc), '组合层接 controller.approvePlan');

// ⑦ 主进程落盘侧（源码级）：plan detail 不再静默截断到 2000，runtime 产出真实计划正文。
const runnerSrc = readFileSync(resolve(here, '../../../main/local-agent/runner.ts'), 'utf8');
ok(!/detail:\s*candidate\.slice\(0,\s*2_000\)/.test(runnerSrc), 'runner 不再把 plan detail 静默截断到 2000');
ok(/planDetailMax\s*=\s*20_000/.test(runnerSrc) && /计划正文已截断/.test(runnerSrc),
  'runner plan detail 上限 20k 且带显式截断标记');
const runtimeSrc = readFileSync(resolve(here, '../../../main/agent/runtime.ts'), 'utf8');
const planBodySrc = readFileSync(resolve(here, '../../../main/agent/plan-body.ts'), 'utf8');
const planSource = runtimeSrc + '\n' + planBodySrc;
ok(/planBodySection\(/.test(runtimeSrc), 'runtime plan handler 经 plan-body 组装计划正文段');
ok(/parsed\.plan/.test(planSource), 'runtime plan handler 消费 LLM 的 plan 字段');
ok(/## 实施计划/.test(planSource), 'runtime plan handler 返回真实计划正文段');
const serviceSrc = readFileSync(resolve(here, '../../../main/local-agent/service.ts'), 'utf8');
ok(/已批准的计划正文：/.test(serviceSrc) && /planInjected/.test(serviceSrc),
  'service injectedMessages 归一化优先保留计划正文');

console.log(`plan-approval selftest passed (${checks} checks)`);
