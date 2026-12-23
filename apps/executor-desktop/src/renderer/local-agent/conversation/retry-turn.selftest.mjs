/** 失败轮次「重试本轮（新分支）」自测：目标推导、禁用原因、双语文案与源码接线。 */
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
    throw new Error(`retry-turn selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const { conversationTurnGroups } = loadTs('turn-units.ts');
const { retryTurnTargetOf, retryTurnStateOf } = loadTs('retry-turn.ts', {
  './turn-units': { conversationTurnGroups },
});

// ① 缺省 / 无 user step / 无合法 stepId 都返回 null，不抛错。
eq(retryTurnTargetOf(null), null, 'null steps → null');
eq(retryTurnTargetOf(undefined), null, 'undefined steps → null');
eq(retryTurnTargetOf([]), null, '空 steps → null');
eq(retryTurnTargetOf([
  { seq: 1, kind: 'tool', summary: 'read', timestamp: '2026-01-01T00:00:00.000Z' },
  { seq: 2, kind: 'assistant', summary: 'done', timestamp: '2026-01-01T00:00:01.000Z' },
]), null, '没有 user step → null');
eq(retryTurnTargetOf([
  { seq: 1, kind: 'user', summary: 'q', timestamp: '2026-01-01T00:00:00.000Z' },
]), null, '旧会话 user step 无 stepId → null');

// ② 多轮取最近一轮的 user step；乱序输入按 seq 判定。
const userStep = (seq, id) => ({
  seq,
  stepId: id,
  kind: 'user',
  summary: `q${seq}`,
  timestamp: `2026-01-01T00:00:${String(seq).padStart(2, '0')}.000Z`,
});
const toolStep = (seq) => ({
  seq,
  kind: 'tool',
  summary: 'run',
  timestamp: `2026-01-01T00:01:${String(seq).padStart(2, '0')}.000Z`,
});
eq(
  retryTurnTargetOf([userStep(1, 'st-old'), toolStep(2), userStep(3, 'st-new'), toolStep(4)]),
  'st-new',
  '多轮取最近一轮 user stepId',
);
eq(
  retryTurnTargetOf([userStep(3, 'st-new'), toolStep(4), userStep(1, 'st-old'), toolStep(2)]),
  'st-new',
  '输入乱序不影响「最近」判定',
);

// ③ 坏值 / 软删除：跳过非法 stepId，不把软删除步当锚点。
const bad = [undefined, null, 123, '', '   ', '\n\t', 'x'.repeat(65)];
for (const value of bad) {
  eq(retryTurnTargetOf([userStep(1, value)]), null, `坏 stepId ${JSON.stringify(value)} → null`);
}
eq(
  retryTurnTargetOf([
    userStep(1, 'st-good'),
    userStep(2, '   '),
    userStep(3, { bad: true }),
    userStep(4, '   '),
  ]),
  'st-good',
  '跳过坏值并回退到最近合法 user stepId',
);
eq(
  retryTurnTargetOf([
    userStep(1, 'st-good'),
    { ...userStep(2, 'st-deleted'), deletedAt: '2026-01-02T00:00:00.000Z' },
    { ...userStep(3, 'st-hidden'), deleted: true },
  ]),
  'st-good',
  '软删除 user step 不参与分叉锚点',
);

// ④ approvals 只做归组，不改输入；坏 approvals 不炸树。
const steps = [userStep(1, 'st-a'), toolStep(2), userStep(3, 'st-b'), toolStep(4)];
const approvals = [
  { key: 'a1', title: 'p', detail: '', status: 'granted', createdAt: '2026-01-01T00:01:00.000Z' },
];
const frozenSteps = Object.freeze(steps.map((step) => Object.freeze({ ...step })));
const frozenApprovals = Object.freeze(approvals.map((item) => Object.freeze({ ...item })));
eq(retryTurnTargetOf(frozenSteps, frozenApprovals), 'st-b', 'approvals 存在时仍取最近一轮');
eq(retryTurnTargetOf(frozenSteps, null), 'st-b', 'approvals=null 安全降级');
eq(retryTurnTargetOf(frozenSteps, { bad: true }), 'st-b', '坏 approvals 安全降级');
eq(frozenSteps.length, 4, '输入 steps 未被改动');
eq(frozenApprovals.length, 1, '输入 approvals 未被改动');

// ⑤ 禁用原因枚举：step 锚点 + bridge + busy 合成，不发 IPC。
eq(retryTurnStateOf('st-a', { bridgeOk: true, busy: false }), { targetStepId: 'st-a', reason: 'ready' }, '可点');
eq(retryTurnStateOf(null, { bridgeOk: true, busy: false }), { targetStepId: null, reason: 'no-step' }, '无锚点禁用');
eq(retryTurnStateOf('st-a', { bridgeOk: false, busy: false }), { targetStepId: 'st-a', reason: 'no-bridge' }, '缺桥禁用');
eq(retryTurnStateOf('st-a', { bridgeOk: true, busy: true }), { targetStepId: 'st-a', reason: 'busy' }, '忙时禁用');

// ⑥ 双语文案：zh/en 键集一致，禁用原因可读。
let locale = 'zh';
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
const texts = loadTs('../conversation-retry-texts.ts', {
  '../i18n': { resolveRendererLocale: () => locale },
});
eq(Object.keys(texts.ZH).sort(), Object.keys(texts.EN).sort(), 'zh/en 键集一致');
locale = 'zh';
eq(texts.tRetryTurn('retryTurn.action'), '重试本轮（新分支）', '中文 CTA 文案');
eq(texts.retryTurnReasonText('no-bridge'), '当前执行器版本不支持分叉，请更新桌面端', '中文禁用原因');
locale = 'en';
eq(texts.tRetryTurn('retryTurn.action'), 'Retry turn (new branch)', '英文 CTA 文案');
eq(texts.retryTurnReasonText('busy'), 'Working, please wait', '英文禁用原因');
locale = 'zh';

// ⑦ 源码接线：新按钮挂到失败卡、复用 handleFork/forkSession，不新增 props、不伪造同会话重试。
const pane = readFileSync(resolve(here, '..', 'components', 'ConversationPane.tsx'), 'utf8');
ok(pane.includes("from '../conversation/retry-turn'"), 'ConversationPane 导入 retry-turn helper');
ok(pane.includes("from '../conversation-retry-texts'"), 'ConversationPane 导入独立文案');
ok(pane.includes('retryTurnTargetOf(steps, approvals)'), '从当前 steps/approvals 推导目标');
ok(pane.includes('data-testid="wb-retry-turn"'), '按钮 testid 固定');
ok(pane.includes('disabled={retryTurn.reason !== \'ready\'}'), '非 ready 原因禁用');
ok(pane.includes('title={retryTurnDisclosure}'), 'title 暴露原因');
ok(pane.includes("aria-label={`${tRetryTurn('retryTurn.action')}。${retryTurnDisclosure}`}"), 'aria 含动作与原因');
ok(pane.includes('void handleFork(retryTurn.targetStepId)'), '点击复用现有 handleFork');
ok(pane.includes('await api.forkSession({ id: activeSession.id, targetStepId: stepId })'), 'handleFork 仍走 forkSession');
ok(pane.includes('data-testid="wb-retry-turn-feedback"') && pane.includes('role="status"'), '成功后有 aria-live 反馈');
ok(!/onRetryTurn\s*\??:/.test(pane), '未新增 ConversationPaneProps');
ok(!/retryTurn[\s\S]{0,400}?sendMessage/.test(pane), '重试入口不伪造同会话原位重发');

console.log(`retry-turn selftest passed (${checks} checks)`);
