/**
 * R30 i18n 收尾文案：view-model 的导出/复制/排队/注入提示与 connection-api 的
 * 错误兜底。zh/en 同键集、`{n}` 占位符两侧一致；不编辑 local-agent/texts.ts。
 * 产品态统一走 getRendererLocale()；SSR/selftest 无 navigator 时按 zh（与 lt 同口径）。
 */
import { getRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

export const ZH = {
  'followup.failure.unknown': '未知错误',
  'followup.resume.waiting': '待恢复',
  'followup.resume.position': '待恢复（第 {0} 位）',
  'followup.inject.prefix': '参考工作区文件：{0}（{1}）',
  'followup.inject.notLoaded': '正文尚未载入，本次未注入',
  'followup.inject.readFailed': '读取失败，本次未注入',
  'followup.inject.binary': '二进制文件，未注入正文',
  'followup.inject.overLimit': '超出注入总量上限，本次未注入',
  'followup.inject.truncated': '，正文已截断',
  'followup.inject.injected': '已注入 {0} 字符{1}',
  'followup.copy.summary': '结论：{0}',
  'followup.copy.detail': '详情：{0}',
  'followup.copy.files': '产物清单：{0}',
  'followup.copy.none': '（无）',
  'followup.copy.error': '错误码/原因：{0}',
  'followup.report.title': '# 本地 Agent 会话报告',
  'followup.report.exportedAt': '- 导出时间：{0}',
  'followup.report.basicInfo': '## 基本信息',
  'followup.report.goal': '- 目标：{0}',
  'followup.report.status': '- 状态：{0}',
  'followup.report.createdAt': '- 创建时间：{0}',
  'followup.report.updatedAt': '- 更新时间：{0}',
  'followup.report.model': '- 模型：{0}',
  'followup.report.workspace': '- 工作区：{0}',
  'followup.report.conclusion': '## 结论',
  'followup.report.summary': '- 摘要：{0}',
  'followup.report.time': '- 时间：{0}',
  'followup.report.noConclusion': '（本次会话尚无终态结论）',
  'followup.report.timeline': '## 步骤时间线',
  'followup.report.tableHead': '| # | 时间 | 类型 | 摘要 | Tokens(P/C/T) · 成本 |',
  'followup.report.tableDivider': '| --- | --- | --- | --- | --- |',
  'followup.report.approvals': '## 审批',
  'followup.report.noApprovals': '（无审批记录）',
  'followup.report.approvalHead': '| 键 | 标题 | 状态 | 时间 | 详情 |',
  'followup.report.changes': '## 改动 diff',
  'followup.report.noChanges': '（无可审计的结构化改动）',
  'followup.report.before': '- 原文：',
  'followup.report.after': '- 新文：',
  'followup.report.empty': '（空）',
  'followup.report.truncated': '- 说明：diff 已按行截断。',
  'followup.report.redacted': '- 说明：含脱敏内容，展示非真实原文。',
  'followup.report.artifacts': '## 产物清单',
  'followup.report.error': '## 错误码 / 原因',
  'followup.report.none': '（无）',
  'followup.report.redactionNote': '> 脱敏说明：apiKey/token/secret 与绝对路径不会进入本报告；工作区仅记录目录名。',
  'followup.conn.bridgeMissing': '中台连接桥不可用：请更新执行器桌面端',
  'followup.conn.statusReadFailed': '连接状态读取失败',
  'followup.conn.probeFailed': '中台探活失败',
  'followup.conn.programListReadFailed': '本机程序列表读取失败',
  'followup.conn.programListNotArray': '中台程序列表响应不是数组，已拒绝展示',
  'followup.conn.deployedListInvalid': '本机部署程序列表响应非法',
  'followup.conn.deployedBridgeMissing': '本机部署程序桥不可用：请更新执行器桌面端',
  'followup.conn.deployedListReadFailed': '本机部署程序列表读取失败',
  'followup.conn.runningInvalid': '本机运行态响应非法',
  'followup.conn.runningBridgeMissing': '本机运行态桥不可用：请更新执行器桌面端',
  'followup.conn.runningReadFailed': '本机运行态读取失败',
  'followup.conn.executorStatusReadFailed': 'executor 状态读取失败',
  'followup.conn.logBridgeMissing': '本机日志桥不可用：请更新执行器桌面端',
  'followup.conn.logReadFailed': '本机程序日志读取失败',
  'followup.conn.controlInvalid': '本机程序启停响应非法',
  'followup.conn.startBridgeMissing': '本机程序启动桥不可用',
  'followup.conn.startFailed': '启动失败',
  'followup.conn.stopBridgeMissing': '本机程序停止桥不可用',
  'followup.conn.stopFailed': '停止失败',
  'followup.conn.copyBridgeMissing': '复制桥不可用',
  'followup.conn.copyFailed': '复制失败',
  'followup.conn.unknownState': '未知',
} satisfies Record<string, TextEntry>;

export const EN: Record<keyof typeof ZH, TextEntry> = {
  'followup.failure.unknown': 'Unknown error',
  'followup.resume.waiting': 'Waiting to resume',
  'followup.resume.position': 'Waiting to resume (position {0})',
  'followup.inject.prefix': 'Reference workspace file: {0} ({1})',
  'followup.inject.notLoaded': 'Content not loaded; not injected this run',
  'followup.inject.readFailed': 'Read failed; not injected this run',
  'followup.inject.binary': 'Binary file; content not injected',
  'followup.inject.overLimit': 'Exceeded the total injection limit; not injected this run',
  'followup.inject.truncated': ', content truncated',
  'followup.inject.injected': 'Injected {0} characters{1}',
  'followup.copy.summary': 'Conclusion: {0}',
  'followup.copy.detail': 'Details: {0}',
  'followup.copy.files': 'Artifacts: {0}',
  'followup.copy.none': '(none)',
  'followup.copy.error': 'Error code / cause: {0}',
  'followup.report.title': '# Local Agent Session Report',
  'followup.report.exportedAt': '- Exported at: {0}',
  'followup.report.basicInfo': '## Basic information',
  'followup.report.goal': '- Goal: {0}',
  'followup.report.status': '- Status: {0}',
  'followup.report.createdAt': '- Created: {0}',
  'followup.report.updatedAt': '- Updated: {0}',
  'followup.report.model': '- Model: {0}',
  'followup.report.workspace': '- Workspace: {0}',
  'followup.report.conclusion': '## Conclusion',
  'followup.report.summary': '- Summary: {0}',
  'followup.report.time': '- Time: {0}',
  'followup.report.noConclusion': '(No final conclusion in this session)',
  'followup.report.timeline': '## Step timeline',
  'followup.report.tableHead': '| # | Time | Type | Summary | Tokens (P/C/T) · Cost |',
  'followup.report.tableDivider': '| --- | --- | --- | --- | --- |',
  'followup.report.approvals': '## Approvals',
  'followup.report.noApprovals': '(No approval records)',
  'followup.report.approvalHead': '| Key | Title | Status | Time | Details |',
  'followup.report.changes': '## Changes (diff)',
  'followup.report.noChanges': '(No auditable structured changes)',
  'followup.report.before': '- Before:',
  'followup.report.after': '- After:',
  'followup.report.empty': '(empty)',
  'followup.report.truncated': '- Note: diff was truncated by line limit.',
  'followup.report.redacted': '- Note: contains redacted content; displayed text is not the original.',
  'followup.report.artifacts': '## Artifacts',
  'followup.report.error': '## Error code / cause',
  'followup.report.none': '(none)',
  'followup.report.redactionNote': '> Redaction note: apiKey/token/secret and absolute paths are excluded from this report; only the workspace directory name is recorded.',
  'followup.conn.bridgeMissing': 'Platform connection bridge unavailable; update the desktop executor',
  'followup.conn.statusReadFailed': 'Failed to read connection status',
  'followup.conn.probeFailed': 'Platform probe failed',
  'followup.conn.programListReadFailed': 'Failed to read local program list',
  'followup.conn.programListNotArray': 'Platform program list response is not an array; refused to display',
  'followup.conn.deployedListInvalid': 'Invalid local deployed-app list response',
  'followup.conn.deployedBridgeMissing': 'Local deployed-app bridge unavailable; update the desktop executor',
  'followup.conn.deployedListReadFailed': 'Failed to read local deployed-app list',
  'followup.conn.runningInvalid': 'Invalid local running-state response',
  'followup.conn.runningBridgeMissing': 'Local running-state bridge unavailable; update the desktop executor',
  'followup.conn.runningReadFailed': 'Failed to read local running state',
  'followup.conn.executorStatusReadFailed': 'Failed to read executor status',
  'followup.conn.logBridgeMissing': 'Local log bridge unavailable; update the desktop executor',
  'followup.conn.logReadFailed': 'Failed to read local program log',
  'followup.conn.controlInvalid': 'Invalid local app start/stop response',
  'followup.conn.startBridgeMissing': 'Local app start bridge unavailable',
  'followup.conn.startFailed': 'Start failed',
  'followup.conn.stopBridgeMissing': 'Local app stop bridge unavailable',
  'followup.conn.stopFailed': 'Stop failed',
  'followup.conn.copyBridgeMissing': 'Clipboard bridge unavailable',
  'followup.conn.copyFailed': 'Copy failed',
  'followup.conn.unknownState': 'Unknown',
};

export type FollowupTextKey = keyof typeof ZH;

export const FOLLOWUP_TEXTS_ZH = ZH;
export const FOLLOWUP_TEXTS_EN = EN;

/** 当前文案 locale：产品态取 getRendererLocale()，SSR/自检无 navigator 时按 zh。 */
export function followupLocale(): 'zh' | 'en' {
  return typeof navigator === 'undefined' ? 'zh' : getRendererLocale();
}

/** 显式 locale 版：selftest 固定语言时不必改 globalThis.navigator。 */
export function tFollowForLocale(
  locale: 'zh' | 'en',
  key: FollowupTextKey,
  ...args: (string | number | boolean)[]
): string {
  const table: Record<string, TextEntry> = locale === 'en' ? EN : ZH;
  const entry: TextEntry | undefined = table[key];
  if (entry == null) return key;
  if (typeof entry === 'function') return String(entry(...args));
  let result = entry;
  args.forEach((value, index) => { result = result.replace(`{${index}}`, String(value)); });
  return result;
}

export function tFollow(key: FollowupTextKey, ...args: (string | number | boolean)[]): string {
  return tFollowForLocale(followupLocale(), key, ...args);
}
