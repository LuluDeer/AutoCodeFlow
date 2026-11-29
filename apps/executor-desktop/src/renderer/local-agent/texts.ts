/**
 * Round2 C-UI 新增文案（zh/en 成对）。
 *
 * workbench-texts.ts 由 A-UI 拥有，本切片不抢该文件；这里只放本地工作台
 * 新增的四组文案（能力解锁 / 文件上下文 / 工具结构化 / 审批粒度）。
 * 缺键时回退键名，与 i18n.createCfgTexts 的口径一致。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH: Record<string, TextEntry> = {
  'localWb2.capability.title': '中台能力',
  'localWb2.capability.connected': '已连接中台 · 可用中台模型、自动领取任务、自动留存执行证据',
  'localWb2.capability.connectedDetail': '任务交给中台统一编排，过程与结果自动留痕，团队随时可查。',
  'localWb2.capability.offline': '离线模式 · 连接中台后可解锁这些能力',
  'localWb2.capability.configure': '前往配置',
  'localWb2.model.relay': '中台模型（免本地配置）',
  'localWb2.model.relayDisabled': '未连接中台，中台模型不可用',
  'localWb2.files.title': '工作区文件上下文',
  'localWb2.files.refresh': '刷新文件',
  'localWb2.files.loading': '读取中…',
  'localWb2.files.empty': '工作区暂无可注入文件',
  'localWb2.files.unavailable': '当前桥版本不支持文件上下文注入',
  'localWb2.files.selected': '已选文件',
  'localWb2.files.remove': '移除该文件',
  'localWb2.files.preview': '文件内容预览',
  'localWb2.files.previewHint': '点击文件名查看内容（最多显示 4000 字）',
  'localWb2.files.previewError': '文件读取失败',
  'localWb2.approval.scope': '作用范围',
  'localWb2.approval.once': '仅这次',
  'localWb2.approval.session': '本会话',
  'localWb2.approval.workspace': '本工作区',
  'localWb2.approval.reason': '拒绝理由（可选，最多 500 字）',
  'localWb2.approval.grant2': '批准',
  'localWb2.approval.deny2': '拒绝',
  'localWb2.tool.input': '输入',
  'localWb2.tool.output': '输出',
  'localWb2.tool.running': '执行中',
  'localWb2.tool.ok': '成功',
  'localWb2.tool.error': '失败',
  'localWb2.tool.noOutput': '（无输出）',
  // edit 结构化 diff：结构化展示替换片段，供用户审查 agent 到底改了什么。
  'localWb2.diff.view': '查看变更',
  'localWb2.diff.content': '变更内容',
  'localWb2.diff.truncated': '仅显示前 40 行',
  'localWb2.diff.redacted': '含敏感内容已脱敏，展示非真实原文',
  'localWb2.diff.before': '原文',
  'localWb2.diff.after': '新文',
  // 终态结论：assistant step 用业务词，不再显示「助手」这种过程术语。
  'localWb.step.assistant': '结论',
  'localWb2.conclusion.details': '结论详情',
  // 陈旧态收敛：失败提示 + 重新发起（与 main 侧 STALE_SESSION_ERROR 同口径）。
  'localWb2.relaunch.button': '重新发起',
  'localWb2.recovery.interrupted': '执行器已重启，任务中断，请重新发起。',
  'localWb2.recovery.stalled': '任务可能已中断（长时间无更新），可重新发起。',
  // Round21 权限档位提示：新建会话区告知 minimal/非法档位跑不了，并可一键切到 standard。
  'localWb2.exec.offHint': '当前权限档位不允许执行代码，任务会失败',
  'localWb2.exec.enableStandard': '启用沙箱执行（standard）',
  'localWb2.exec.enableFailed': '启用沙箱执行失败',
};

const EN: Record<string, TextEntry> = {
  'localWb2.capability.title': 'Platform capabilities',
  'localWb2.capability.connected': 'Platform connected · central models, auto task pickup and automatic evidence retention are ready',
  'localWb2.capability.connectedDetail': 'Tasks are coordinated centrally, with every step and result retained for the team to review.',
  'localWb2.capability.offline': 'Offline · connect to the platform to unlock these capabilities',
  'localWb2.capability.configure': 'Open config',
  'localWb2.model.relay': 'Central model (no local setup)',
  'localWb2.model.relayDisabled': 'Platform not connected; central models are unavailable',
  'localWb2.files.title': 'Workspace file context',
  'localWb2.files.refresh': 'Refresh files',
  'localWb2.files.loading': 'Loading…',
  'localWb2.files.empty': 'No injectable files in the workspace',
  'localWb2.files.unavailable': 'This bridge version does not support file context',
  'localWb2.files.selected': 'Selected files',
  'localWb2.files.remove': 'Remove this file',
  'localWb2.files.preview': 'File preview',
  'localWb2.files.previewHint': 'Click a file name to preview (first 4000 chars)',
  'localWb2.files.previewError': 'File read failed',
  'localWb2.approval.scope': 'Scope',
  'localWb2.approval.once': 'This time only',
  'localWb2.approval.session': 'This session',
  'localWb2.approval.workspace': 'This workspace',
  'localWb2.approval.reason': 'Rejection reason (optional, max 500 chars)',
  'localWb2.approval.grant2': 'Grant',
  'localWb2.approval.deny2': 'Deny',
  'localWb2.tool.input': 'Input',
  'localWb2.tool.output': 'Output',
  'localWb2.tool.running': 'Running',
  'localWb2.tool.ok': 'OK',
  'localWb2.tool.error': 'Error',
  'localWb2.tool.noOutput': '(no output)',
  // Structured edit diff: inspect exactly what the agent replaced.
  'localWb2.diff.view': 'View changes',
  'localWb2.diff.content': 'Changed content',
  'localWb2.diff.truncated': 'First 40 lines only',
  'localWb2.diff.redacted': 'Sensitive content redacted — not the literal on-disk text',
  'localWb2.diff.before': 'Before',
  'localWb2.diff.after': 'After',
  // Terminal conclusion: business wording for the assistant step, not a process term.
  'localWb.step.assistant': 'Result',
  'localWb2.conclusion.details': 'Result details',
  // Stale-state recovery: interruption hint + relaunch (matches main STALE_SESSION_ERROR).
  'localWb2.relaunch.button': 'Relaunch',
  'localWb2.recovery.interrupted': 'The executor restarted and the task was interrupted. Please relaunch.',
  'localWb2.recovery.stalled': 'This task may have been interrupted (no updates for a while). You can relaunch it.',
  // Round21 permission-profile hint: warn about minimal/invalid profiles before creating a session.
  'localWb2.exec.offHint': 'The current permission profile does not allow code execution; the task will fail',
  'localWb2.exec.enableStandard': 'Enable sandbox execution (standard)',
  'localWb2.exec.enableFailed': 'Failed to enable sandbox execution',
};

/** 与 createCfgTexts 同口径：缺键回退键名；SSR/selftest 无 navigator 时按 zh。 */
export function lt(key: string, ...args: (string | number | boolean)[]): string {
  const locale = typeof navigator === 'undefined' ? 'zh' : resolveRendererLocale(() => navigator.language);
  const entry = (locale === 'en' ? EN : ZH)[key];
  if (entry == null) return key;
  return typeof entry === 'function' ? String(entry(...args)) : entry;
}
