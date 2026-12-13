/**
 * 「撤销这次改动」的独立文案 + renderer 侧桥调用门禁。
 * 刻意不碰既有 texts.ts / texts-session.ts / texts-connect.ts：
 * 那份由其他 agent 维护，这里只服务本切片。
 */
import { resolveRendererLocale } from '../i18n';

export type RevertReason =
  | 'changed_since_diff'
  | 'redacted'
  | 'path_outside_workspace'
  | 'file_missing'
  | 'read_failed'
  | 'write_failed'
  | 'invalid_input'
  /** renderer 本地判据：桥缺失 / 会话 id 缺失，未发起任何 IPC。 */
  | 'bridge_unavailable';

export type RevertKey =
  | 'revert.button'
  | 'revert.busy'
  | 'revert.ok'
  | 'revert.fail.title'
  | 'revert.fail.changed_since_diff'
  | 'revert.fail.redacted'
  | 'revert.fail.path_outside_workspace'
  | 'revert.fail.file_missing'
  | 'revert.fail.read_failed'
  | 'revert.fail.write_failed'
  | 'revert.fail.invalid_input'
  | 'revert.fail.bridge_unavailable'
  | 'revert.disabled.title'
  | 'change.entry.count'
  | 'change.entry.view'
  | 'change.entry.noCheckpoint'
  | 'change.entry.unsupported'
  | 'revert.summary.title'
  | 'revert.summary.empty'
  | 'revert.summary.seq'
  // checkpoint 回退：与时间线/会话rail共用同一份独立文案表，zh/en 键集必须一致。
  | 'rewind.title'
  | 'rewind.checkpoint.title'
  | 'rewind.checkpoint.empty'
  | 'rewind.checkpoint.noId'
  | 'rewind.button'
  | 'rewind.picker.title'
  | 'rewind.scope.workspace'
  | 'rewind.scope.both'
  | 'rewind.scope.conversation'
  | 'rewind.confirm'
  | 'rewind.cancel'
  | 'rewind.busy'
  | 'rewind.ok.workspace'
  | 'rewind.ok.session'
  | 'rewind.fail.title'
  | 'rewind.fail.bridge_unavailable'
  | 'rewind.fail.invalid_input'
  | 'rewind.fail.step_not_found'
  | 'rewind.fail.step_change_missing'
  | 'rewind.fail.changed_since_checkpoint'
  | 'rewind.fail.path_outside_workspace'
  | 'rewind.fail.redacted'
  | 'rewind.fail.write_failed'
  | 'rewind.fail.read_failed'
  | 'rewind.fail.file_missing'
  | 'rewind.fail.session_create_failed'
  | 'rewind.fail.item'
  | 'rewind.disabled.title'
  | 'rewind.fork.badge'
  | 'rewind.fork.from'
  // 信息架构收敛：step 行内单一操作菜单 + 副作用明示 + 只读镜像摘要。
  | 'ia.action.menu'
  | 'ia.action.fork.label'
  | 'ia.action.fork.detail'
  | 'ia.action.rewind.label'
  | 'ia.action.rewind.detail'
  | 'ia.action.revert.label'
  | 'ia.action.revert.detail'
  | 'ia.action.disabled'
  | 'ia.approvals.count'
  | 'ia.approvals.none'
  | 'ia.revert.summary.readonly';

const ZH: Record<RevertKey, string> = {
  'revert.button': '撤销这次改动',
  'revert.busy': '撤销中…',
  'revert.ok': '已撤销，文件恢复到改动前',
  'revert.fail.title': '撤销失败：',
  'revert.fail.changed_since_diff': '文件在 diff 之后已被改动，未覆盖你的编辑',
  'revert.fail.redacted': '变更含脱敏内容，无法安全撤销',
  'revert.fail.path_outside_workspace': '路径越界，未写入任何文件',
  'revert.fail.file_missing': '文件已不存在',
  'revert.fail.read_failed': '读取文件失败',
  'revert.fail.write_failed': '写回文件失败',
  'revert.fail.invalid_input': '撤销参数不合法',
  'revert.fail.bridge_unavailable': '桥不可用（或当前会话上下文缺失），请更新执行器',
  'revert.disabled.title': '当前变更不可安全撤销（已脱敏 / 已截断 / 桥不可用）',
  'change.entry.count': '本次改动了 {0} 个文件',
  'change.entry.view': '查看',
  'change.entry.noCheckpoint': '该步骤不可回退（旧会话缺少步骤 ID）',
  'change.entry.unsupported': '当前构建不支持撤销',
  'revert.summary.title': '本会话改动',
  'revert.summary.empty': '本会话暂无可撤销改动',
  'revert.summary.seq': '第 {0} 步 · {1}',
  'rewind.title': '回退到 checkpoint',
  'rewind.checkpoint.title': '可回退节点',
  'rewind.checkpoint.empty': '当前会话没有可安全回退的文件改动',
  'rewind.checkpoint.noId': '旧会话步骤缺少 ID，无法回退到此处',
  'rewind.button': '回退到此处',
  'rewind.picker.title': '选择回退范围',
  'rewind.scope.workspace': '仅文件',
  'rewind.scope.both': '对话+文件',
  'rewind.scope.conversation': '仅对话',
  'rewind.confirm': '确认回退',
  'rewind.cancel': '取消',
  'rewind.busy': '回退中…',
  'rewind.ok.workspace': '已恢复 {0} 处改动',
  'rewind.ok.session': '已创建新会话并切换',
  'rewind.fail.title': '回退失败：',
  'rewind.fail.bridge_unavailable': '回退通道不可用（请更新执行器）',
  'rewind.fail.invalid_input': '回退参数不合法',
  'rewind.fail.step_not_found': '目标步骤不存在或已被清理',
  'rewind.fail.step_change_missing': '目标步骤没有可恢复的文件改动',
  'rewind.fail.changed_since_checkpoint': '工作区文件在该节点之后已被改动',
  'rewind.fail.path_outside_workspace': '路径越界，未写入任何文件',
  'rewind.fail.redacted': '变更含脱敏内容，无法安全回退',
  'rewind.fail.write_failed': '写回文件失败',
  'rewind.fail.read_failed': '读取文件失败',
  'rewind.fail.file_missing': '文件已不存在',
  'rewind.fail.session_create_failed': '新建会话失败',
  'rewind.fail.item': '第 {0} 步 {1}：{2}',
  'rewind.disabled.title': '当前节点不可回退（桥不可用 / 旧会话无步骤 ID）',
  'rewind.fork.badge': '分支',
  'rewind.fork.from': '分支自 {0}',
  'ia.action.menu': '⋯ 操作',
  'ia.action.fork.label': '从这里重试',
  'ia.action.fork.detail': '副作用：复制历史开新会话，不改当前文件',
  'ia.action.rewind.label': '回退到此处',
  'ia.action.rewind.detail': '副作用：选范围回退，会改文件+对话',
  'ia.action.revert.label': '撤销这次改动',
  'ia.action.revert.detail': '副作用：仅恢复这一个文件',
  'ia.action.disabled': '当前步骤不可用',
  'ia.approvals.count': '待处理审批 {0} 项 · 在时间线统一处置',
  'ia.approvals.none': '无待处理审批',
  'ia.revert.summary.readonly': '只读清单 · 回退/撤销请到时间线 step 行内「⋯ 操作」',
};

const EN: Record<RevertKey, string> = {
  'revert.button': 'Undo this change',
  'revert.busy': 'Undoing…',
  'revert.ok': 'Reverted — file restored to its previous content',
  'revert.fail.title': 'Undo failed: ',
  'revert.fail.changed_since_diff': 'File changed since the diff — your edits were not overwritten',
  'revert.fail.redacted': 'Change contains redacted content — cannot revert safely',
  'revert.fail.path_outside_workspace': 'Path outside workspace — nothing was written',
  'revert.fail.file_missing': 'File no longer exists',
  'revert.fail.read_failed': 'Failed to read the file',
  'revert.fail.write_failed': 'Failed to write the file back',
  'revert.fail.invalid_input': 'Invalid revert request',
  'revert.fail.bridge_unavailable': 'Bridge unavailable (or no session context) — update the executor',
  'revert.disabled.title': 'This change cannot be reverted safely (redacted / truncated / bridge unavailable)',
  'change.entry.count': 'Changed {0} file(s)',
  'change.entry.view': 'View',
  'change.entry.noCheckpoint': 'This step cannot be rewound (legacy step has no ID)',
  'change.entry.unsupported': 'Undo is not supported in this build',
  'revert.summary.title': 'Changes in this session',
  'revert.summary.empty': 'No revert-able changes in this session',
  'revert.summary.seq': 'Step {0} · {1}',
  'rewind.title': 'Rewind to checkpoint',
  'rewind.checkpoint.title': 'Rewind points',
  'rewind.checkpoint.empty': 'No safely rewind-able file changes in this session',
  'rewind.checkpoint.noId': 'Legacy step has no ID — rewind unavailable',
  'rewind.button': 'Rewind here',
  'rewind.picker.title': 'Choose rewind scope',
  'rewind.scope.workspace': 'Files only',
  'rewind.scope.both': 'Conversation + files',
  'rewind.scope.conversation': 'Conversation only',
  'rewind.confirm': 'Confirm rewind',
  'rewind.cancel': 'Cancel',
  'rewind.busy': 'Rewinding…',
  'rewind.ok.workspace': 'Restored {0} file change(s)',
  'rewind.ok.session': 'New session created and selected',
  'rewind.fail.title': 'Rewind failed: ',
  'rewind.fail.bridge_unavailable': 'Rewind bridge unavailable — update the executor',
  'rewind.fail.invalid_input': 'Invalid rewind request',
  'rewind.fail.step_not_found': 'Target step missing or pruned',
  'rewind.fail.step_change_missing': 'Target step has no recoverable file change',
  'rewind.fail.changed_since_checkpoint': 'Workspace files changed after this checkpoint',
  'rewind.fail.path_outside_workspace': 'Path outside workspace — nothing was written',
  'rewind.fail.redacted': 'Change contains redacted content — cannot rewind safely',
  'rewind.fail.write_failed': 'Failed to write the file back',
  'rewind.fail.read_failed': 'Failed to read the file',
  'rewind.fail.file_missing': 'File no longer exists',
  'rewind.fail.session_create_failed': 'Failed to create a new session',
  'rewind.fail.item': 'Step {0} {1}: {2}',
  'rewind.disabled.title': 'This point cannot be rewound (bridge unavailable / legacy step has no ID)',
  'rewind.fork.badge': 'Branch',
  'rewind.fork.from': 'Forked from {0}',
  'ia.action.menu': '⋯ Actions',
  'ia.action.fork.label': 'Retry from here',
  'ia.action.fork.detail': 'Side effect: copies history into a new session; current files untouched',
  'ia.action.rewind.label': 'Rewind here',
  'ia.action.rewind.detail': 'Side effect: choose a scope; rewrites files and conversation',
  'ia.action.revert.label': 'Undo this change',
  'ia.action.revert.detail': 'Side effect: restores only this one file',
  'ia.action.disabled': 'Unavailable for this step',
  'ia.approvals.count': '{0} pending approval(s) · handled in the timeline',
  'ia.approvals.none': 'No pending approvals',
  'ia.revert.summary.readonly': 'Read-only list · use the ⋯ Actions menu on a timeline step',
};

export function tRevert(key: RevertKey, ...args: Array<string | number>): string {
  const locale = typeof navigator === 'undefined' ? 'zh' : resolveRendererLocale(() => navigator.language);
  const text = (locale === 'en' ? EN : ZH)[key] ?? key;
  return text.replace(/\{(\d+)\}/g, (_m, i: string) => {
    const value = args[Number(i)];
    return value === undefined ? '' : String(value);
  });
}

/** 错误码 → 用户可见的具体原因；未知码一律 invalid_input，绝不吞成「成功」。 */
export function revertErrorText(reason: RevertReason, locale?: 'zh' | 'en'): string {
  const key = `revert.fail.${reason}` as RevertKey;
  const table = (locale ?? (typeof navigator !== 'undefined' && resolveRendererLocale(() => navigator.language) === 'en' ? 'en' : 'zh')) === 'en' ? EN : ZH;
  return table[key] ?? table['revert.fail.invalid_input'];
}

/**
 * checkpoint 回退失败原因上屏：已知码走双语文案，未知码**原样显示**（绝不吞成成功或空串）。
 * 与 revertErrorText 同口径，但 rewind 的 failed[] 可能带服务层新增码，故留原文兜底。
 */
export function rewindFailureText(reason: string, locale?: 'zh' | 'en'): string {
  const raw = typeof reason === 'string' && reason.trim() ? reason.trim() : 'invalid_input';
  const resolved = locale ?? (typeof navigator !== 'undefined' && resolveRendererLocale(() => navigator.language) === 'en' ? 'en' : 'zh');
  const table = resolved === 'en' ? EN : ZH;
  return table[`rewind.fail.${raw}` as RevertKey] ?? raw;
}

/** 桥输入：只带定位符，绝不回传展示用 before/after（那条链路已脱敏）。 */
export interface RevertRequest {
  sessionId: string;
  seq: number;
}

export type RevertReply = { ok: true } | { ok: false; error: RevertReason };

interface RevertBridge {
  revertFile?: (input: RevertRequest) => Promise<RevertReply>;
}

/** 局部类型断言访问新通道；不修改 electron-api.d.ts / api.ts。 */
export function getRevertBridge(): RevertBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { electronAPI?: RevertBridge }).electronAPI ?? null;
}

export function hasRevertBridge(): boolean {
  return typeof getRevertBridge()?.revertFile === 'function';
}

/** 把 IPC 返回归一成稳定 {ok, reason}；throw / 畸形返回不吞成成功。 */
export async function callRevertFile(input: RevertRequest): Promise<{ ok: true } | { ok: false; reason: RevertReason }> {
  const bridge = getRevertBridge();
  if (typeof bridge?.revertFile !== 'function') return { ok: false, reason: 'bridge_unavailable' };
  if (!input || typeof input.sessionId !== 'string' || input.sessionId === ''
    || !Number.isFinite(input.seq) || input.seq < 1) {
    return { ok: false, reason: 'invalid_input' };
  }
  try {
    const reply = await bridge.revertFile({ sessionId: input.sessionId, seq: Math.floor(input.seq) });
    if (reply?.ok === true) return { ok: true };
    const raw = reply && typeof reply === 'object' ? (reply as { error?: unknown }).error : undefined;
    const known: RevertReason[] = [
      'changed_since_diff', 'redacted', 'path_outside_workspace',
      'file_missing', 'read_failed', 'write_failed', 'invalid_input',
    ];
    return { ok: false, reason: known.includes(raw as RevertReason) ? raw as RevertReason : 'invalid_input' };
  } catch {
    return { ok: false, reason: 'bridge_unavailable' };
  }
}
