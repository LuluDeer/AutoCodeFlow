/**
 * 本地 Agent 会话 / 审批 channel（从 dev-mock-api.ts 抽出）。
 */

import type { Listener, MockSession } from './mock-data';
import type { MockChannelDeps } from './channel-deps';
import { resolveChannelAliases } from './channel-deps';
import { createMockProviders } from './local-agent-channels-parts';
import { computeSha256Hex } from '../utils/workstation-playbooks';

/** R93：dev-mock 审批规则指纹（与 main/local-agent/approval-facts.ts 同算法；renderer 无 nodeIntegration，用纯 JS SHA-256）。 */
export const MOCK_APPROVAL_RULE_FINGERPRINT_RE = /^[0-9a-f]{16}$/;

export interface MockApprovalRule {
  tool: string;
  /** SHA-256(tool.trim() + '\n' + 归一化 detail) 前 16 位；旧按 tool 名的规则无此字段，读取即丢弃。 */
  fingerprint: string;
  decision: 'grant' | 'deny';
  scope: 'session' | 'workspace';
}

export function normalizeMockApprovalDetail(detail: string): string {
  return detail.replace(/\r\n?/g, '\n').trim();
}

export function deriveMockApprovalRuleFingerprint(tool: string, detail: string): string {
  const canonical = tool.trim() + '\n' + normalizeMockApprovalDetail(detail);
  return computeSha256Hex(canonical).slice(0, 16);
}

/** 与 main/local-agent/session-store.ts normalizeApprovalRule 同口径：无 16 位十六进制指纹即拒。 */
export function normalizeMockApprovalRule(raw: unknown): MockApprovalRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const tool = typeof r.tool === 'string' ? r.tool.trim().slice(0, 120) : '';
  if (!tool || (r.decision !== 'grant' && r.decision !== 'deny')) return null;
  const fingerprint = typeof r.fingerprint === 'string' && MOCK_APPROVAL_RULE_FINGERPRINT_RE.test(r.fingerprint)
    ? r.fingerprint
    : '';
  if (!fingerprint) return null;
  const scope: MockApprovalRule['scope'] = r.scope === 'workspace' ? 'workspace' : 'session';
  return { tool, fingerprint, decision: r.decision, scope };
}

interface MockForkPayload {
  id?: unknown;
  targetStepId?: unknown;
  messageOverride?: unknown;
}

/** dev-mock 里子会话的额外真实字段（主进程同名投影）。 */
type MockSessionWithSub = MockSession & {
  parentId?: string;
  originStepId?: string;
  permissionMode?: unknown;
  approvalRules?: MockApprovalRule[];
};

/**
 * dev-mock 审批处置（与 main/local-agent/service.ts 同口径）：
 * 缺省/非法 scope 归一为 once；deny 且 reason 非空才回写 approval.reason；
 * session/workspace 且审批项有 tool/ruleFingerprint 时按精确参数指纹覆盖 approvalRules；
 * 旧按 tool 名存的规则（无 16 位十六进制 fingerprint）读取即丢弃，不静默放大权限。
 */
function applyMockApprovalDecision(
  s: MockSession,
  input: { key: string; decision: 'grant' | 'deny'; scope?: unknown; reason?: unknown },
): void {
  const scope = input.scope === 'session' || input.scope === 'workspace' ? input.scope : 'once';
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 2_000) : '';
  let tool = '';
  let detail = '';
  let ruleFingerprint = '';
  for (const a of s.approvals) {
    if (a.key !== input.key) continue;
    a.status = input.decision === 'grant' ? 'granted' : 'denied';
    a.scope = scope;
    if (input.decision === 'deny' && reason) a.reason = reason;
    if (typeof a.tool === 'string' && a.tool) tool = a.tool;
    if (typeof a.detail === 'string') detail = a.detail;
    if (typeof a.ruleFingerprint === 'string' && MOCK_APPROVAL_RULE_FINGERPRINT_RE.test(a.ruleFingerprint)) {
      ruleFingerprint = a.ruleFingerprint;
    }
  }
  if (!ruleFingerprint && tool) ruleFingerprint = deriveMockApprovalRuleFingerprint(tool, detail);
  if (ruleFingerprint) {
    for (const a of s.approvals) if (a.key === input.key) a.ruleFingerprint = ruleFingerprint;
  }
  if (scope === 'once' || !tool || !ruleFingerprint) return;
  const session = s as MockSessionWithSub;
  const existing = (Array.isArray(session.approvalRules) ? session.approvalRules : [])
    .map((rule) => normalizeMockApprovalRule(rule))
    .filter((rule): rule is MockApprovalRule => rule !== null);
  const rules = existing.filter((rule) => rule.fingerprint !== ruleFingerprint);
  rules.push({ tool, fingerprint: ruleFingerprint, decision: input.decision === 'grant' ? 'grant' : 'deny', scope });
  session.approvalRules = rules;
}

/** 摘要投影补子会话锚点：保持 createLocalAgentChannels 主函数体不越体量上限。 */
function summaryWithParentId(
  base: (s: MockSession) => Record<string, unknown>,
  s: MockSession,
): Record<string, unknown> {
  const summary = base(s);
  const parentId = (s as MockSessionWithSub).parentId;
  if (typeof parentId === 'string' && parentId.trim()) summary.parentId = parentId;
  const originStepId = (s as MockSessionWithSub).originStepId;
  if (typeof originStepId === 'string' && originStepId.trim()) summary.originStepId = originStepId;
  return summary;
}

/** dev-mock 正文检索：与真实 service 同口径（软删跳过、20/160 上限、只扫 steps 与标题/目标）。 */
function mockSearchHits(
  sessions: Record<string, MockSession>,
  raw: unknown,
): Array<{ sessionId: string; title: string; snippet: string }> {
  const query = typeof raw === 'string' ? raw.trim() : '';
  if (!query || Array.from(query).length > 200) return [];
  const needle = query.toLowerCase();
  const hits: Array<{ sessionId: string; title: string; snippet: string }> = [];
  for (const s of Object.values(sessions ?? {})) {
    if (!s || s.deletedAt || hits.length >= 20) continue;
    const lines: string[] = [];
    for (const extra of [s.goal, s.title]) {
      if (typeof extra === 'string' && extra.trim()) lines.push(extra);
    }
    for (const step of Array.isArray(s.steps) ? s.steps : []) {
      if (!step) continue;
      for (const text of [step.summary, step.detail]) {
        if (typeof text === 'string' && text.trim()) lines.push(text);
      }
    }
    const matched = lines.find((line) => line.toLowerCase().includes(needle));
    if (!matched) continue;
    const clean = matched.replace(/\s+/g, ' ');
    const idx = clean.toLowerCase().indexOf(needle);
    const start = Math.max(0, idx - 48);
    const end = Math.min(clean.length, idx + query.length + 80);
    const snippet = `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
    hits.push({
      sessionId: s.id,
      title: s.title || s.id,
      snippet: Array.from(snippet).slice(0, 160).join(''),
    });
  }
  return hits;
}

/** 来源步骤校验独立成纯函数：让 createLocalAgentChannels 主函数体不越行数上限。 */
function resolveMockSubsessionOrigin(
  parentId: string,
  parent: MockSessionWithSub | undefined,
  rawOriginStepId: unknown,
): { ok: true; originStepId: string } | { ok: false; error: string } {
  if (rawOriginStepId !== undefined && rawOriginStepId !== null && typeof rawOriginStepId !== 'string') {
    return { ok: false, error: parentId ? '来源步骤不存在' : 'invalid_input' };
  }
  const originStepId = typeof rawOriginStepId === 'string' ? rawOriginStepId.trim() : '';
  if (!originStepId) return { ok: true, originStepId: '' };
  if (Array.from(originStepId).length > 128) return { ok: false, error: '来源步骤不存在' };
  if (!parentId) return { ok: false, error: 'invalid_input' };
  if (!parent || !Array.isArray(parent.steps) || !parent.steps.some((step) => step.stepId === originStepId)) {
    return { ok: false, error: '来源步骤不存在' };
  }
  return { ok: true, originStepId };
}

/** dev-mock 的 Git 变更条目（与 renderer WorkspaceGitFileEntry 同形）。 */
export interface MockGitWriteEntry {
  path: string;
  status: string;
  staged: boolean;
}

export interface MockGitWriteState {
  isGitRepo: boolean;
  branch: string;
  branches: string[];
  remotes: string[];
  upstream: string;
  ahead: number;
  behind: number;
  entries: MockGitWriteEntry[];
  commits: Array<{
    commit: string;
    message: string;
    summary: string;
    auditStepId: string;
    target?: string;
  }>;
}

export interface MockGitWriteResult {
  action: 'stage' | 'unstage' | 'commit' | 'push' | 'switchBranch';
  paths?: string[];
  commit?: string;
  target?: string;
  summary: string;
  auditStepId: string;
  auditOk: boolean;
}

const MOCK_GIT_DEFAULT_ENTRIES: readonly MockGitWriteEntry[] = [
  { path: 'src/index.ts', status: 'M', staged: true },
  { path: 'src/utils/format.ts', status: 'M', staged: false },
  { path: 'src/components/GitStatusPane.tsx', status: '?', staged: false },
];

/** dev-mock 固定暴露的本地分支列表；UI picker 只能从该列表读取真实分支。 */
const MOCK_GIT_DEFAULT_BRANCHES: readonly string[] = ['develop', 'main', 'r12-feature'];

/** dev-mock 固定暴露的远程列表；显式 push selector 只能从该列表读取真实远程。 */
const MOCK_GIT_DEFAULT_REMOTES: readonly string[] = ['origin'];

/**
 * 模块级 per-session Git 内存表：dev-mock-api 的 getWorkspaceGitStatus 与
 * local-agent-channels 的 gitWrite 共用同一份状态（不执行任何真实 git 命令）。
 */
const mockGitStates = new Map<string, MockGitWriteState>();
let mockGitAuditSeq = 0;

/**
 * R14：dev-mock 的 Git 写权限与 getConfig/saveConfig 共用同一份 configState。
 * createLocalAgentChannels 装配时注入读取器（state.configState.gitWriteEnabled）；
 * 未经装配（纯函数单测）时按默认 true 处理，与主进程 ConfigStore 默认值一致。
 */
let mockGitWritesEnabledSource: (() => boolean) | null = null;

export function mockGitWritesEnabled(): boolean {
  return mockGitWritesEnabledSource ? mockGitWritesEnabledSource() : true;
}

export function getMockGitState(sessionId: string): MockGitWriteState {
  let git = mockGitStates.get(sessionId);
  if (!git) {
    git = {
      isGitRepo: true,
      branch: 'develop',
      branches: [...MOCK_GIT_DEFAULT_BRANCHES],
      remotes: [...MOCK_GIT_DEFAULT_REMOTES],
      upstream: 'origin/main',
      ahead: 2,
      behind: 0,
      entries: MOCK_GIT_DEFAULT_ENTRIES.map((entry) => ({ ...entry })),
      commits: [],
    };
    mockGitStates.set(sessionId, git);
  }
  return git;
}

export function resetMockGitState(): void {
  mockGitStates.clear();
  mockGitAuditSeq = 0;
}

/** 读取当前会话的 mock Git 状态快照（dirtyCount 始终由真实 entries 推导）。 */
export function readMockWorkspaceGitStatus(input?: {
  workspaceRoot?: string;
  sessionId?: string;
}): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
  if (!sessionId) return { ok: false, error: '缺少会话 ID' };
  const git = getMockGitState(sessionId);
  if (!git.isGitRepo) return { ok: false, error: '当前工作区不是 Git 仓库' };
  return {
    ok: true,
    data: {
      isGitRepo: true,
      branch: git.branch,
      branches: [...git.branches],
      remotes: [...git.remotes],
      upstream: git.upstream,
      dirtyCount: git.entries.length,
      ahead: git.ahead,
      behind: git.behind,
      writesEnabled: mockGitWritesEnabled(),
      entries: git.entries.map((entry) => ({ ...entry })),
    },
  };
}

/** 生成 40 位小写十六进制 mock commit sha（确定性、无加密依赖）。 */
function mockGitCommitHash(seed: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i += 1) {
    const c = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  let out = '';
  for (let i = 0; i < 5; i += 1) {
    h1 = Math.imul(h1 ^ (h2 >>> (i * 3)), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (h1 >>> (i * 5)), 0xc2b2ae35) >>> 0;
    out += h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }
  return out.slice(0, 40);
}

/**
 * 模拟 Git 写操作对 per-session 状态的影响：
 * stage: 未暂存 → 已暂存；unstage: 已暂存 → 未暂存；
 * commit: 清空已暂存条目、生成 40 位 sha / 7 位短 hash 摘要、ahead+1。
 * push: 默认按 upstream；也接受无 upstream 时成对的 {remote, branch}，校验白名单后
 *   target = remote/branch，模拟 ahead → 0，记审计摘要，不动工作树。
 * switchBranch: 只接受 sessionId + action + branch，校验 branch 在本地列表内，更新 per-session branch，
 *   返回 target/summary/audit；不执行真实 git、不自动 stash、不 force。
 */
export function applyMockGitWrite(
  rawInput: unknown,
): { ok: true; data: MockGitWriteResult } | { ok: false; error: string } {
  const input = rawInput !== null && typeof rawInput === 'object'
    ? (rawInput as Record<string, unknown>)
    : {};
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
  if (!sessionId) return { ok: false, error: '缺少会话 ID' };
  if (!mockGitWritesEnabled()) return { ok: false, error: 'Git 写操作已在设置中关闭' };
  const action = input.action;
  if (action !== 'stage' && action !== 'unstage' && action !== 'commit'
    && action !== 'push' && action !== 'switchBranch') {
    return { ok: false, error: '不支持的 Git 写操作' };
  }
  const git = getMockGitState(sessionId);
  if (!git.isGitRepo) return { ok: false, error: '当前工作区不是 Git 仓库' };

  if (action === 'switchBranch') {
    const extraKeys = Object.keys(input).filter((key) => (
      key !== 'sessionId' && key !== 'action' && key !== 'branch'
    ));
    if (extraKeys.length > 0) {
      return { ok: false, error: `switchBranch 不接受额外字段：${extraKeys.join(', ')}` };
    }
    const branch = typeof input.branch === 'string' ? input.branch.trim() : '';
    if (!branch) return { ok: false, error: '目标分支不能为空' };
    if (!git.branches.includes(branch)) {
      return { ok: false, error: `目标分支不在本地分支列表：${branch}` };
    }
    mockGitAuditSeq += 1;
    const summary = `Git 切换分支：${branch}`;
    const auditStepId = `mock-audit-${mockGitAuditSeq}`;
    git.branch = branch;
    return { ok: true, data: { action, target: branch, summary, auditStepId, auditOk: true } };
  }

  if (action === 'push') {
    const extraKeys = Object.keys(input).filter((key) => (
      key !== 'sessionId' && key !== 'action' && key !== 'remote' && key !== 'branch'
    ));
    if (extraKeys.length > 0) {
      return { ok: false, error: `push 不接受额外字段：${extraKeys.join(', ')}` };
    }
    const hasRemote = input.remote !== undefined;
    const hasBranch = input.branch !== undefined;
    if (hasRemote !== hasBranch) {
      return { ok: false, error: 'remote 与 branch 必须同时提供' };
    }
    let target = '';
    if (hasRemote && hasBranch) {
      const remote = typeof input.remote === 'string' ? input.remote.trim() : '';
      const branch = typeof input.branch === 'string' ? input.branch.trim() : '';
      if (!remote || !branch) {
        return { ok: false, error: 'remote 与 branch 必须同时提供' };
      }
      if (!git.remotes.includes(remote)) {
        return { ok: false, error: `远程不在可用列表：${remote}` };
      }
      if (!git.branches.includes(branch)) {
        return { ok: false, error: `目标分支不在本地分支列表：${branch}` };
      }
      target = `${remote}/${branch}`;
    } else {
      target = git.upstream.trim();
      if (!target) return { ok: false, error: '未配置上游分支，无法推送' };
    }
    mockGitAuditSeq += 1;
    const seq = mockGitAuditSeq;
    const summary = `Git 推送：${target}`;
    const auditStepId = `mock-audit-${seq}`;
    git.ahead = 0;
    git.commits.push({ commit: '', message: '', summary, auditStepId, target });
    return { ok: true, data: { action, target, summary, auditStepId, auditOk: true } };
  }

  if (action === 'commit') {
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    if (!message) return { ok: false, error: '提交消息不能为空' };
    if (message.length > 200) return { ok: false, error: '提交消息不能超过 200 字' };
    const staged = git.entries.filter((entry) => entry.staged);
    if (staged.length === 0) return { ok: false, error: '没有已暂存的变更可提交' };
    const paths = staged.map((entry) => entry.path);
    mockGitAuditSeq += 1;
    const seq = mockGitAuditSeq;
    const commit = mockGitCommitHash(`${sessionId}:${seq}:${message}`);
    const summary = `Git 提交：${commit.slice(0, 7)}`;
    const auditStepId = `mock-audit-${seq}`;
    git.entries = git.entries.filter((entry) => !entry.staged);
    git.ahead += 1;
    git.commits.push({ commit, message, summary, auditStepId });
    return { ok: true, data: { action, paths, commit, summary, auditStepId, auditOk: true } };
  }

  const rawPaths = input.paths;
  if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
    return { ok: false, error: '请选择要操作的路径' };
  }
  const paths: string[] = [];
  for (const item of rawPaths) {
    if (typeof item !== 'string' || !item.trim()) return { ok: false, error: '路径不能为空' };
    const path = item.trim();
    if (!paths.includes(path)) paths.push(path);
  }
  if (paths.length > 100) return { ok: false, error: '一次最多操作 100 个路径' };

  for (const path of paths) {
    const hit = git.entries.find((entry) => entry.path === path);
    if (!hit) return { ok: false, error: `路径不存在：${path}` };
  }
  for (const path of paths) {
    const hit = git.entries.find((entry) => entry.path === path);
    if (hit) hit.staged = action === 'stage';
  }
  mockGitAuditSeq += 1;
  const summary = action === 'stage'
    ? `Git 暂存：${paths.length} 个文件`
    : `Git 取消暂存：${paths.length} 个文件`;
  return {
    ok: true,
    data: { action, paths, summary, auditStepId: `mock-audit-${mockGitAuditSeq}`, auditOk: true },
  };
}

/**
 * dev-mock 的 forkSession 走真实桥的调用约定：renderer 传的是 payload 对象
 * `{ id, targetStepId, messageOverride? }`（不是位置参数）。复制到目标步前缀、
 * 编辑时替换该 user step 的 summary/detail、生成新 id 会话；原会话保持只读。
 * 成功后按真实事件形状广播 status/done，控制器会像主进程事件一样自动选中新 fork。
 */
function forkMockSession(
  state: Record<string, MockSession>,
  clone: <T>(v: T) => T,
  emitAgent: (ev: unknown) => void,
  rawInput: unknown,
): { ok: true; data: MockSession } | { ok: false; error: string } {
  const payload: MockForkPayload =
    typeof rawInput === 'string'
      ? { id: rawInput }
      : rawInput !== null && typeof rawInput === 'object'
        ? (rawInput as MockForkPayload)
        : {};
  const src = typeof payload.id === 'string' ? state[payload.id] : undefined;
  if (!src) return { ok: false, error: '会话不存在' };
  const target = typeof payload.targetStepId === 'string' ? payload.targetStepId.trim() : '';
  if (!target) return { ok: false, error: '目标步骤不能为空' };
  const targetIndex = src.steps.findIndex((s) => s.stepId === target);
  if (targetIndex < 0) return { ok: false, error: '目标步骤不存在' };
  let edited: string | undefined;
  if (payload.messageOverride !== undefined) {
    edited = typeof payload.messageOverride === 'string' ? payload.messageOverride.trim() : '';
    if (!edited) return { ok: false, error: '消息不能为空' };
    if (edited.length > 20_000) return { ok: false, error: '消息过长' };
    if (src.steps[targetIndex].kind !== 'user') return { ok: false, error: '只能编辑用户消息' };
  }
  const steps = clone(src.steps.slice(0, targetIndex + 1));
  if (edited !== undefined) {
    steps[targetIndex] = { ...steps[targetIndex], summary: edited.slice(0, 300), detail: edited };
  }
  const cutoff = String(steps[steps.length - 1]?.timestamp ?? src.updatedAt);
  const approvals = (src.approvals ?? [])
    .filter((a) => String(a.createdAt ?? '') <= cutoff)
    .map((a) => clone(a));
  const firstUserIndex = src.steps.findIndex((s) => s.kind === 'user');
  const stamp = new Date().toISOString();
  const nextId = `${src.id}-fork-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const next: MockSession = {
    ...clone(src),
    id: nextId,
    title: `分支自 ${src.title || String(src.goal ?? '').slice(0, 40)}`.slice(0, 80),
    ...(edited !== undefined && targetIndex === firstUserIndex ? { goal: edited } : {}),
    status: 'running',
    createdAt: stamp,
    updatedAt: stamp,
    steps,
    approvals,
  };
  delete next.deletedAt;
  delete next.error;
  state[nextId] = next;
  emitAgent({ sessionId: nextId, type: 'status', session: clone(next) });
  setTimeout(() => {
    const s = state[nextId];
    if (!s || s.status !== 'running') return;
    s.steps.push({
      seq: s.steps.length + 1,
      stepId: `a-${Date.now()}`,
      kind: 'assistant',
      summary: `已按编辑后的消息「${edited ?? s.goal}」从该步分支重跑完成（预览模式）。`,
      timestamp: new Date().toISOString(),
      usage: { promptTokens: 1800, completionTokens: 88, totalTokens: 1888 },
    });
    s.status = 'succeeded';
    s.updatedAt = new Date().toISOString();
    emitAgent({ sessionId: nextId, type: 'done', session: clone(s) });
  }, 450);
  return { ok: true, data: clone(next) };
}

/**
 * R20：dev-mock 文件树夹具。默认只有原 3 条；`showHidden === true` 才追加隐藏文件，
 * 与主进程契约同口径（缺字段 / 旧桥 / 坏值都按 false 降级）。
 * 抽到模块级是为了不把 `createLocalAgentChannels` 的函数体推过 size-cap 上限。
 */
const MOCK_WORKSPACE_FILES = [
  { path: 'apps/executor-desktop/src/renderer/App.tsx', size: 14200 },
  { path: 'apps/executor-desktop/src/renderer/styles/globals.css', size: 4100 },
  { path: 'apps/executor-desktop/src/renderer/pages/LocalWorkbench.tsx', size: 12800 },
];
const MOCK_HIDDEN_WORKSPACE_FILES = [
  { path: '.env', size: 96 },
  { path: '.github/config.yml', size: 340 },
];
export function mockWorkspaceFileList(showHidden: boolean): typeof MOCK_WORKSPACE_FILES {
  return showHidden === true
    ? [...MOCK_WORKSPACE_FILES, ...MOCK_HIDDEN_WORKSPACE_FILES]
    : [...MOCK_WORKSPACE_FILES];
}

/** R29：从同一份夹具派生单层目录懒加载结果（dev 预览与主进程契约同形）。 */
export function mockWorkspaceDirListing(
  relDir: string,
  showHidden: boolean,
): { ok: true; data: { entries: Array<{ name: string; path: string; type: 'file' | 'dir'; size?: number }>; truncated: boolean; total: number } } | { ok: false; error: string } {
  const rawDir = typeof relDir === 'string' ? relDir.trim().replace(/\\/g, '/') : '';
  if (rawDir.startsWith('/') || /^[A-Za-z]:\//.test(rawDir)) return { ok: false, error: 'absolute path not allowed' };
  const dir = rawDir.replace(/\/+$/g, '');
  if (dir.split('/').some((seg) => seg === '.' || seg === '..')) {
    return { ok: false, error: 'invalid relative directory' };
  }
  const files = mockWorkspaceFileList(showHidden);
  const entries: Array<{ name: string; path: string; type: 'file' | 'dir'; size?: number }> = [];
  const seen = new Set<string>();
  const addDir = (path: string, name: string): void => {
    if (seen.has(path)) return;
    seen.add(path);
    entries.push({ name, path, type: 'dir' });
  };
  for (const file of files) {
    const parts = file.path.split('/');
    if (dir === '') {
      if (parts.length === 1) entries.push({ name: parts[0], path: file.path, type: 'file', size: file.size });
      else addDir(parts[0], parts[0]);
      continue;
    }
    if (file.path === dir || !file.path.startsWith(`${dir}/`)) continue;
    const rest = file.path.slice(dir.length + 1).split('/');
    if (rest.length === 1) entries.push({ name: rest[0], path: file.path, type: 'file', size: file.size });
    else addDir(`${dir}/${rest[0]}`, rest[0]);
  }
  if (dir !== '' && entries.length === 0) return { ok: false, error: 'directory not found' };
  entries.sort((a, b) => a.name.localeCompare(b.name));
  return { ok: true, data: { entries, truncated: false, total: entries.length } };  // mutation-residue-ok: dev-mock 夹具固定返回形状，不代表生产派生逻辑
}

function createMockWorkspaceDirChannels(): { listWorkspaceDir: (rawInput?: unknown) => unknown } {
  return {
    listWorkspaceDir: async (rawInput?: unknown) => mockWorkspaceDirListing(
      typeof (rawInput as { relDir?: unknown } | null | undefined)?.relDir === 'string'
        ? (rawInput as { relDir: string }).relDir
        : '',
      (rawInput as { showHidden?: boolean } | null | undefined)?.showHidden === true,
    ),
  };
}

/** R28 集成：renderer api.readWorkspaceFile 以 payload 对象调用；旧 DEV mock 只接字符串。 */
function readMockWorkspaceFilePath(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  const rec = raw && typeof raw === 'object' ? raw as { path?: unknown; relPath?: unknown } : null;
  if (typeof rec?.path === 'string' && rec.path.trim()) return rec.path.trim();
  return typeof rec?.relPath === 'string' ? rec.relPath.trim() : '';
}

export function createLocalAgentChannels(deps: MockChannelDeps): Record<string, unknown> {
  const {
    state,
    clone,
    toSummary: baseToSummary,
    emitAgent,
    agentListeners,
  } = resolveChannelAliases(deps);

  const mockProviders = createMockProviders();
  mockGitWritesEnabledSource = () => state.configState.gitWriteEnabled !== false;

  return {
    listSessions: async (opts?: { includeDeleted?: boolean }) => {
      const list = Object.values(state.sessions)
      .filter((s) => opts?.includeDeleted || !s.deletedAt)
      .map((s) => summaryWithParentId(baseToSummary, s))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      return { ok: true, data: list };
    },
    searchSessions: async (raw: unknown) => ({ ok: true, data: mockSearchHits(state.sessions, raw) }),
    getSession: async (id: string) => ({
      ok: true,
      data: state.sessions[id] ? clone(state.sessions[id]) : null,
    }),
    createSession: async (input?: {
      goal?: string;
      workspaceRoot?: string;
      model?: string;
      parentId?: string;
      originStepId?: unknown;
    }) => {
      const parentId = typeof input?.parentId === 'string' ? input.parentId.trim().slice(0, 128) : '';
      const parent: MockSessionWithSub | undefined = parentId ? state.sessions[parentId] : undefined;
      if (parentId && (!parent || parent.deletedAt)) return { ok: false, error: '父会话不存在或已删除' };
      const origin = resolveMockSubsessionOrigin(parentId, parent, input?.originStepId);
      if (!origin.ok) return { ok: false, error: origin.error };
      const id = `sess-${Date.now()}`, goal = input?.goal?.trim() || '新建本地任务会话';
      const created = {
        id,
        ...(parentId ? { parentId } : {}),
        ...(origin.originStepId ? { originStepId: origin.originStepId } : {}),
        title: goal.slice(0, 32),
        goal,
        workspaceRoot: parent?.workspaceRoot
          ? parent.workspaceRoot
          : input?.workspaceRoot ? input.workspaceRoot.split('/').pop() || 'AutoCodeFlow' : 'AutoCodeFlow',
        workspaceHash: 'a3f9c2',
        status: 'running',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        model: parent?.model || input?.model || 'claude-sonnet-4-6',
        ...(parent?.permissionMode ? { permissionMode: clone(parent.permissionMode) } : {}),
        ...(Array.isArray(parent?.approvalRules) && parent.approvalRules.length
          ? { approvalRules: clone(parent.approvalRules) }
          : {}),
        steps: [
          {
            seq: 1,
            stepId: `u-${Date.now()}`,
            kind: 'user',
            summary: goal,
            timestamp: new Date().toISOString(),
          },
        ],
        approvals: [],
      };
      state.sessions[id] = created;
      setTimeout(() => {
        const s = state.sessions[id];
        if (!s || s.status !== 'running') return;
        s.steps.push({
          seq: s.steps.length + 1,
          stepId: `a-${Date.now()}`,
          kind: 'assistant',
          summary: `已收到任务「${goal}」。当前在预览模式中，你可以继续发送消息、查看右侧 Inspector 或切换其他会话体验完整交互。`,
          timestamp: new Date().toISOString(),
          usage: { promptTokens: 1200, completionTokens: 96, totalTokens: 1296 },
        });
        // 子会话是真实后台会话：预览模式不自动宣告完成，保持 running 直到用户取消或继续交互。
        // 这与主进程真实 createSession 的活跃语义一致，也让后台工作徽标/取消路径可验证。
        if (!parentId) s.status = 'succeeded';
        s.updatedAt = new Date().toISOString();
        emitAgent({ sessionId: id, type: parentId ? 'step' : 'done', session: clone(s) });
      }, 450);
      return { ok: true, data: clone(created) };
    },
    sendMessage: async (input: { id: string; message: string }) => {
      const s = state.sessions[input.id];
      if (!s) return { ok: false, error: 'Session not found' };
      s.steps.push({
        seq: s.steps.length + 1,
        stepId: `u-${Date.now()}`,
        kind: 'user',
        summary: input.message,
        timestamp: new Date().toISOString(),
      });
      s.status = 'running';
      s.updatedAt = new Date().toISOString();
      const snapshot = clone(s);
      emitAgent({ sessionId: s.id, type: 'step', session: snapshot });

      setTimeout(() => {
        if (s.status !== 'running') return;
        s.steps.push({
          seq: s.steps.length + 1,
          stepId: `a-${Date.now()}`,
          kind: 'assistant',
          summary: `已处理你的指令：「${input.message}」。\n\n所有变更已同步到本地工作区，当前构建与类型检查均保持通过。`,
          timestamp: new Date().toISOString(),
          usage: { promptTokens: 2840, completionTokens: 118, totalTokens: 2958 },
        });
        s.status = 'succeeded';
        s.updatedAt = new Date().toISOString();
        emitAgent({ sessionId: s.id, type: 'done', session: clone(s) });
      }, 450);

      return { ok: true, data: snapshot };
    },
    cancel: async (id: string) => {
      const s = state.sessions[id];
      if (s) {
        s.status = 'cancelled';
        emitAgent({ sessionId: id, type: 'status', session: clone(s) });
      }
      return { ok: true, data: s ? clone(s) : null };
    },
    decideApproval: async (input: {
      id: string;
      key: string;
      decision: 'grant' | 'deny';
      scope?: unknown;
      reason?: unknown;
    }) => {
      const s = state.sessions[input.id];
      if (!s) return { ok: false, error: 'Session not found' };
      applyMockApprovalDecision(s, input);
      s.status = 'succeeded';
      s.updatedAt = new Date().toISOString();
      s.steps.push({
        seq: s.steps.length + 1,
        stepId: `appr-res-${Date.now()}`,
        kind: 'assistant',
        summary:
          input.decision === 'grant'
            ? '审批已通过：已执行 `npm run typecheck:renderer && npm run build:renderer`，构建产物已更新（0 错误，147ms）。'
            : '审批已拒绝：已取消该构建命令的执行。',
        timestamp: new Date().toISOString(),
      });
      const updated = clone(s);
      emitAgent({ sessionId: s.id, type: 'done', session: updated });
      return { ok: true, data: updated };
    },
    renameSession: async (input: { id: string; title: string }) => {
      if (state.sessions[input.id]) {
        state.sessions[input.id].title = input.title;
        state.sessions[input.id].updatedAt = new Date().toISOString();
      }
      return { ok: true, data: state.sessions[input.id] ? clone(state.sessions[input.id]) : null };
    },
    // 信封与主进程 service.ts 一致：softDelete/delete/purge → { deleted }，restore → { restored }。
    softDeleteSession: async (id: string) => {
      if (state.sessions[id]) state.sessions[id].deletedAt = new Date().toISOString();
      return { ok: true, data: { deleted: Boolean(state.sessions[id]) } };
    },
    restoreSession: async (id: string) => {
      const had = Boolean(state.sessions[id]);
      if (state.sessions[id]) delete state.sessions[id].deletedAt;
      return { ok: true, data: { restored: had } };
    },
    deleteSession: async (id: string) => {
      const had = Boolean(state.sessions[id]);
      delete state.sessions[id];
      return { ok: true, data: { deleted: had } };
    },
    purgeSession: async (id: string) => {
      const had = Boolean(state.sessions[id]);
      delete state.sessions[id];
      return { ok: true, data: { deleted: had } };
    },
    exportSession: async () => ({ ok: true, data: { canceled: true } }),
    forkSession: async (input?: unknown) => forkMockSession(state.sessions, clone, emitAgent, input),
    revertFile: async () => ({ ok: true, data: { reverted: true } }),
    rewindToCheckpoint: async () => ({ ok: true, data: { rewound: true } }),
    readRecentWorkspaces: async () => ({
      ok: true,
      data: ['/Users/zou/project/AutoCodeFlow', '/Users/zou/project/invoice-worker'],
    }),
    probeLocalProviders: async () => ({ ok: true, data: [] }),
    getConnectionStatus: async () => ({
      ok: true,
      data: {
        state: 'connected',
        reason: 'ok',
        message: '已连接中台',
        checkedAt: new Date().toISOString(),
        baseUrlMasked: 'https://acf.internal.example.com',
        version: '1.12.4',
      },
    }),
    probeConnection: async () => ({
      ok: true,
      data: {
        state: 'connected',
        reason: 'ok',
        message: '延迟 24ms',
        checkedAt: new Date().toISOString(),
        baseUrlMasked: 'https://acf.internal.example.com',
        version: '1.12.4',
      },
    }),
    listLocalPrograms: async () => ({ ok: true, data: [] }),
    localAgentListDeployedApps: async () => ({ ok: true, data: clone(state.appEntries) }),
    localAgentGetRunningApps: async () => ({ ok: true, data: clone(state.runningApps) }),
    localAgentReadAppLog: async () => ({ ok: true, data: { lines: ['Server ready on :18001'], totalLines: 1 } }),
    localAgentStartApp: async () => ({ ok: true, data: true }),
    localAgentStopApp: async () => ({ ok: true, data: true }),
    ...createMockWorkspaceDirChannels(),
    listWorkspaceFiles: async (rawInput?: unknown) => ({
      ok: true, data: mockWorkspaceFileList((rawInput as { showHidden?: boolean } | null | undefined)?.showHidden === true),
    }),
    readWorkspaceFile: async (raw: unknown) => {
      const path = readMockWorkspaceFilePath(raw);
      return { ok: true, data: { path, content: `// Preview of ${path}\nexport const ready = true;\n` } };
    },
    revealWorkspacePath: async () => ({ ok: true, data: true }),
    pickWorkspace: async () => ({ ok: true, data: '/Users/zou/project/AutoCodeFlow' }),
    getProviders: async () => ({
      ok: true,
      data: mockProviders,
    }),
    saveProvider: async (input?: { id?: string; config?: Record<string, unknown> }) => {
      if (input?.id && input.config) {
        const cfg = input.config;
        const idx = mockProviders.findIndex((p) => p.id === input.id);
        const existing = idx >= 0 ? mockProviders[idx] : null;
        const next = {
          id: input.id,
          label: typeof cfg.label === 'string' && cfg.label ? cfg.label : (existing?.label ?? input.id),
          model: typeof cfg.model === 'string' && cfg.model ? cfg.model : (existing?.model ?? ''),
          models: Array.isArray(cfg.models) ? cfg.models.map(String) : existing?.models,
          modelConfigs: (cfg.modelConfigs as Record<string, unknown> | undefined) ?? existing?.modelConfigs,
          apiFormat: (cfg.apiFormat as 'openai-completions' | 'openai-responses' | 'anthropic-messages' | undefined) ?? existing?.apiFormat ?? 'openai-completions',
          baseUrlMasked: typeof cfg.baseUrl === 'string' && cfg.baseUrl ? cfg.baseUrl : (existing?.baseUrlMasked ?? ''),
          apiKeyMasked: Boolean(cfg.apiKey) || Boolean(existing?.apiKeyMasked),
          apiKeyPlaintext: false,
          contextWindow: typeof cfg.contextWindow === 'number' ? cfg.contextWindow : existing?.contextWindow,
          temperature: typeof cfg.temperature === 'number' ? cfg.temperature : existing?.temperature,
          maxTokens: typeof cfg.maxTokens === 'number' ? cfg.maxTokens : existing?.maxTokens,
          reasoningEffort: (typeof cfg.reasoningEffort === 'string' ? cfg.reasoningEffort : undefined) ?? existing?.reasoningEffort,
          supportsVision: typeof cfg.supportsVision === 'boolean' ? cfg.supportsVision : existing?.supportsVision,
          supportsTools: typeof cfg.supportsTools === 'boolean' ? cfg.supportsTools : existing?.supportsTools,
          timeoutMs: typeof cfg.timeoutMs === 'number' ? cfg.timeoutMs : existing?.timeoutMs,
          headers: (cfg.headers as Record<string, string> | undefined) ?? existing?.headers,
          enabled: true,
        };
        if (idx >= 0) mockProviders[idx] = next;
        else mockProviders.push(next);
      }
      return { ok: true, data: { saved: true } };
    },
    testProvider: async (input?: { id?: string; baseUrl?: string }) => {
      const providerBaseUrl = mockProviders.find((p) => p.id === input?.id)?.baseUrlMasked;
      const target = input?.baseUrl || (typeof providerBaseUrl === 'string' ? providerBaseUrl : '') || '';
      if (!target) {
        return { ok: true, data: { ok: false, latencyMs: 0, message: '请先填写 Base URL' } };
      }
      const isAnthropic = target.includes('anthropic');
      return {
        ok: true,
        data: {
          ok: true,
          latencyMs: isAnthropic ? 142 : 18,
          message: isAnthropic ? '连接成功，发现 3 个可用模型' : '连接成功，发现 2 个可用模型',
          models: isAnthropic
            ? ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5']
            : ['qwen3-32b', 'qwen2.5-coder:14b'],
        },
      };
    },
    gitWrite: async (rawInput: unknown) => {
      if (state.configState.gitWriteEnabled === false) {
        return { ok: false, error: 'Git 写操作已在设置中关闭' };
      }
      const input = rawInput !== null && typeof rawInput === 'object'
        ? (rawInput as Record<string, unknown>)
        : {};
      const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
      if (!sessionId) return { ok: false, error: '缺少会话 ID' };
      if (!state.sessions[sessionId]) return { ok: false, error: '会话不存在' };
      return applyMockGitWrite(input);
    },
    onLocalAgentEvent: (cb: Listener<unknown>) => {
      agentListeners.add(cb);
      return () => agentListeners.delete(cb);
    },
  };
}
