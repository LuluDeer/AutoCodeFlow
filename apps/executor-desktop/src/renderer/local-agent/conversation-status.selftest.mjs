/** D18：会话态状态条自检（纯投影 + 文案 + ConversationPane 源码接线）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`conversation-status selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let locale = 'zh';
const texts = loadTs(resolve(here, 'conversation-status-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
const helper = loadTs(resolve(here, 'conversation', 'status-strip.ts'));
const {
  conversationStatusOf,
  clipConversationGoal,
  CONVERSATION_STATUS_GOAL_MAX,
} = helper;

const step = (seq, kind, extra = {}) => ({ seq, kind, summary: '', timestamp: '2026-01-01T00:00:00.000Z', ...extra });
const sessionOf = (over = {}) => ({
  id: 's1', title: '标题回退', goal: '统一客户端设计系统与交互链路', status: 'running',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:01:00.000Z',
  model: 'm', steps: [step(1, 'user'), step(2, 'plan')], approvals: [], ...over,
});
const viewOf = (over = {}) => conversationStatusOf({
  session: sessionOf(over.session),
  steps: over.steps ?? sessionOf(over.session).steps,
  approvals: over.approvals ?? [],
  changedFiles: over.changedFiles ?? 0,
  stage: over.stage ?? { kind: 'plan' },
  t: texts.conversationStatusT,
});

// ① 运行中：goal 优先、阶段、计数、tone。
const running = viewOf({ changedFiles: 2, stage: { kind: 'plan' } });
eq(running.visible, true, '有 steps 且非 idle → 显示');
eq(running.goal, '统一客户端设计系统与交互链路', 'goal 字段优先于 title');
eq(running.stageLabel, '正在规划', '运行中阶段来自既有 deriveRunStage 的 kind');
eq(running.stageTone, 'accent', 'running 用 accent 状态点');
eq(running.changedFiles, 2, '改动数透传 completionCountsOf.changedFiles');
eq(running.pendingApprovals, 0, '无 pending 审批 → 0');

// ② 等待审批：warning tone + pending 计数只认 status=pending。
const waiting = viewOf({
  session: { status: 'waiting_approval' },
  stage: { kind: 'waiting_approval' },
  approvals: [{ status: 'pending' }, { status: 'pending' }, { status: 'granted' }, { status: 'denied' }],
});
eq(waiting.visible, true, '等待审批显示');
eq(waiting.stageLabel, '等待你的确认', '等待审批阶段文案');
eq(waiting.stageTone, 'warning', '等待审批用 warning 状态点');
eq(waiting.pendingApprovals, 2, '只数 pending，已决定不计');
eq(texts.conversationStatusT('conversationStatus.approvals', 2), '待审批 2', '待审批文案含数量');

// ③ 失败 / 成功 / 取消：终态阶段不依赖 deriveRunStage，tone 用语义色。
const failed = viewOf({ session: { status: 'failed' }, stage: null });
eq(failed.stageLabel, '已失败', '失败终态文案');
eq(failed.stageTone, 'danger', '失败用 danger');
const succeeded = viewOf({ session: { status: 'succeeded' }, stage: null });
eq(succeeded.stageLabel, '已完成', '成功终态文案');
eq(succeeded.stageTone, 'success', '成功用 success');
const cancelled = viewOf({ session: { status: 'cancelled' }, stage: null });
eq(cancelled.stageLabel, '已取消', '取消终态文案');
eq(cancelled.stageTone, 'neutral', '取消用 neutral');
const queued = viewOf({ session: { status: 'queued' }, stage: { kind: 'queued' } });
eq(queued.stageLabel, '排队等待', '排队阶段文案');
eq(queued.stageTone, 'info', '排队用 info');

// ④ 隐藏：空会话、idle、首启（无 steps）。
eq(viewOf({ steps: [] }).visible, false, '空 steps 不显示');
eq(viewOf({ session: { status: 'idle' } }).visible, false, 'idle 不显示');
eq(viewOf({ session: { status: 'idle', steps: [] }, steps: [] }).visible, false, '首启空态不显示');

// ⑤ goal 回退与截断：无 goal 用 title；两者都无则空串；长文折行压成一行 + 截断。
eq(clipConversationGoal(null), '', 'null → 空串');
eq(clipConversationGoal('  \n  '), '', '纯空白 → 空串');
eq(viewOf({ session: { goal: '' } }).goal, '标题回退', '无 goal 回退 title');
eq(viewOf({ session: { goal: '', title: '' } }).goal, '', 'goal/title 都无 → 空串（不造字段）');
const longGoal = `第一行\n第二行 ${'很长的内容'.repeat(40)}`;
const clipped = clipConversationGoal(longGoal);
eq([...clipped].length, CONVERSATION_STATUS_GOAL_MAX + 1, '截断长度 = 上限 + 省略号');
ok(clipped.endsWith('…'), '长目标以省略号收尾');
ok(!clipped.includes('\n'), '长目标不保留换行（单行 strip）');
eq(viewOf({ session: { goal: longGoal } }).goal, clipped, '投影调用截断 helper');

// ⑥ 计数：负数/NaN 不伪造，changedFiles 从 steps 派生口径由调用方保证。
eq(viewOf({ changedFiles: Number.NaN }).changedFiles, 0, 'NaN → 0');
eq(viewOf({ changedFiles: -3 }).changedFiles, 0, '负数 → 0');
eq(viewOf({ changedFiles: 2.9 }).changedFiles, 2, '小数截断');
eq(viewOf({ approvals: [] }).pendingApprovals, 0, '空审批 → 0');

// ⑦ 文案 zh/en 成对；插值与 locale 切换。
eq(Object.keys(texts.CONVERSATION_STATUS_TEXTS_ZH).sort(), Object.keys(texts.CONVERSATION_STATUS_TEXTS_EN).sort(), 'zh/en 键集一致');
eq(texts.conversationStatusT('conversationStatus.goalLabel'), '目标', '中文目标标签');
eq(texts.conversationStatusT('conversationStatus.changes', 3), '改动 3', '中文改动计数');
locale = 'en';
eq(texts.conversationStatusT('conversationStatus.goalLabel'), 'Goal', '英文目标标签');
eq(texts.conversationStatusT('conversationStatus.changes', 1), '1 file changed', '英文单数');
eq(texts.conversationStatusT('conversationStatus.changes', 3), '3 files changed', '英文复数');
eq(texts.conversationStatusT('conversationStatus.approvals', 1), '1 pending approval', '英文待审批单数');
eq(texts.conversationStatusT('conversationStatus.stage.waitingApproval'), 'Waiting for your approval', '英文等待审批阶段');
locale = 'zh';

// ⑧ 源码接线（W2）：状态投影进对话流内一行，不再是滚动区上方横幅；无新 props。
const paneSrc = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
const chromeSrc = readFileSync(resolve(here, 'components', 'ConversationFlowChrome.tsx'), 'utf8');
ok(paneSrc.includes("from '../conversation/status-strip'"), 'import 纯 helper');
ok(paneSrc.includes("from '../conversation-status-texts'"), 'import 本地文案');
ok(paneSrc.includes('conversationStatusOf({'), '调用纯投影');
ok(paneSrc.includes('changedFiles: completionCounts.changedFiles'), '改动数来自既有 completionCountsOf');
ok(paneSrc.includes('stage: deriveRunStage('), '阶段来自既有 deriveRunStage');
ok(!paneSrc.includes('wb-conversation-status-strip'), '顶部状态条横幅已移除');
ok(paneSrc.indexOf('<ConversationFlowLine') > paneSrc.indexOf('className="wb-conversation-scroll'),
  '状态行挂在对话流内（滚动区之后）');
ok(paneSrc.includes('status={statusStrip}'), '投影整体传给流内行');
ok(chromeSrc.includes('data-testid="wb-conversation-flow-line"'), '流内行 testid');
for (const id of ['wb-conversation-status-stage', 'wb-conversation-status-goal',
  'wb-conversation-status-changes', 'wb-conversation-status-approvals']) {
  ok(chromeSrc.includes(`data-testid="${id}"`), `流内行保留 ${id}`);
}
ok(chromeSrc.includes('statusView?.visible ? statusView : null'), '隐藏条件由投影 visible 控制');
ok(chromeSrc.includes('status.pendingApprovals > 0 ? ('), '待审批 0 不渲染定位入口');
ok(chromeSrc.includes('<StatusDot tone={status.stageTone} />'), '状态点 + 文案，不只靠颜色');
ok(chromeSrc.includes("conversationStatusT('conversationStatus.aria')"), '流内行有可读 aria-label');
ok(chromeSrc.includes('onClick={onLocateApprovals}'), '待审批可点定位（入口不丢）');
ok(!chromeSrc.includes('<Badge'), '流内行不搬大卡片/徽章字段');
ok(!chromeSrc.includes('data-testid="wb-turn"'), '不重复消息/审批卡');
const contract = paneSrc.slice(paneSrc.indexOf('export interface ConversationPaneProps'), paneSrc.indexOf('export default function ConversationPane'));
ok(!/statusStrip|conversationStatus/i.test(contract), 'ConversationPaneProps 不新增任何 prop');
ok(!/electronAPI|ipcRenderer/.test(chromeSrc), '流内行不新增 IPC');
const helperSrc = readFileSync(resolve(here, 'conversation', 'status-strip.ts'), 'utf8');
ok(!/\b(iteration|budget|phase)\s*[:=]/.test(helperSrc), '投影不伪造 iteration/budget/phase 字段');

console.log(`conversation-status selftest ok (${checks} checks)`);
