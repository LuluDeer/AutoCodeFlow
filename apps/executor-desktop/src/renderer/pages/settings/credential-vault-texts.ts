/**
 * R81-V2 设置页「凭据保险库诊断」只读卡片文案（zh/en 成对，按 locale 取表）。
 * 键名统一 `settings.credentialVault.` 前缀，避免与其它 *-texts.ts 表撞键。
 */
import type { RendererLocale } from '../../i18n';
import type { Translate } from './types';

const ZH: Record<string, string> = {
  'settings.credentialVault.title': '凭据保险库诊断',
  'settings.credentialVault.description': '只读查看本机凭据保险库的概览、凭据引用与可交付目标壁；不会取出或交付任何明文',
  'settings.credentialVault.refresh': '刷新',
  'settings.credentialVault.loading': '正在读取凭据保险库状态…',
  'settings.credentialVault.loadFailed': '读取失败：{0}',
  'settings.credentialVault.retry': '重试',
  'settings.credentialVault.unavailableTitle': '当前客户端未提供凭据保险库只读通道',
  'settings.credentialVault.unavailableDesc': '无法显示诊断信息（缺少 acfCredentialVault 只读桥）。更新或重启客户端后再试。',
  'settings.credentialVault.overviewAria': '凭据保险库概览',
  'settings.credentialVault.statCredentials': '凭据',
  'settings.credentialVault.statActiveUses': '在用使用',
  'settings.credentialVault.statEpoch': '本地世代',
  'settings.credentialVault.statSinks': '目标壁',
  'settings.credentialVault.credentialsTitle': '凭据引用（不含明文）',
  'settings.credentialVault.credentialsEmpty': '尚未登记凭据',
  'settings.credentialVault.credentialsAria': '凭据引用列表',
  'settings.credentialVault.credentialUpdatedAt': '更新于 {0}',
  'settings.credentialVault.sinksTitle': '已注册目标壁（未注册即不可交付）',
  'settings.credentialVault.sinksEmpty': '尚未注册目标壁 —— 保险库按 fail-closed 拒绝任何交付',
  'settings.credentialVault.sinksAria': '目标壁列表',
  'settings.credentialVault.lookupTitle': '按使用 ID 查询',
  'settings.credentialVault.lookupHint': '输入一次凭据使用的 useId，只读回显其状态与原因（不确定 / 已阻断会显示原因）',
  'settings.credentialVault.lookupLabel': '使用 ID',
  'settings.credentialVault.lookupPlaceholder': '例如 use_9f2c…',
  'settings.credentialVault.lookupAction': '查询',
  'settings.credentialVault.lookupLoading': '查询中…',
  'settings.credentialVault.lookupEmpty': '输入使用 ID 后点「查询」；本卡片不会交付或取出凭据',
  'settings.credentialVault.lookupInvalid': '使用 ID 格式不合法（字母数字开头，仅含字母数字与 . _ : @ -，最长 128）',
  'settings.credentialVault.lookupFailed': '查询失败：{0}',
  'settings.credentialVault.usesTitle': '最近使用（只读）',
  'settings.credentialVault.usesAria': '使用记录列表',
  'settings.credentialVault.usesEmpty': '暂无使用记录',
  'settings.credentialVault.usesUnavailable': '当前客户端未提供使用列表只读通道（旧版 preload），无法枚举使用记录',
  'settings.credentialVault.usesFailed': '读取使用列表失败：{0}',
  'settings.credentialVault.usesTruncated': '仅显示最近 {0} 条，共 {1} 条',
  'settings.credentialVault.usesTotal': '共 {0} 条',
  'settings.credentialVault.usesAttentionSummary': '需关注 {0} 条',
  'settings.credentialVault.useResultAria': '使用记录',
  'settings.credentialVault.detailCredential': '凭据引用',
  'settings.credentialVault.detailSink': '目标壁',
  'settings.credentialVault.detailActor': '操作者',
  'settings.credentialVault.detailSession': '会话',
  'settings.credentialVault.detailCreated': '创建时间',
  'settings.credentialVault.detailDelivered': '交付时间',
  'settings.credentialVault.detailSettled': '结算时间',
  'settings.credentialVault.detailOutcome': '结果',
  'settings.credentialVault.attention': '需关注',
  'settings.credentialVault.reason.uncertain': '不确定原因：{0}',
  'settings.credentialVault.reason.blocked': '阻断原因：{0}',
  'settings.credentialVault.reason.revoked': '撤销信号：{0}',
  'settings.credentialVault.reason.failed': '结果：{0}',
  'settings.credentialVault.reasonNoDetail': '未给出原因',
  'settings.credentialVault.state.claimed': '已认领',
  'settings.credentialVault.state.prepared': '已准备',
  'settings.credentialVault.state.pre_audited': '前置审计完成',
  'settings.credentialVault.state.submission_prepared': '提交已准备',
  'settings.credentialVault.state.submission_claimed': '提交已认领',
  'settings.credentialVault.state.submitted': '已提交',
  'settings.credentialVault.state.settled_ok': '已结算（成功）',
  'settings.credentialVault.state.settled_failed': '已结算（失败）',
  'settings.credentialVault.state.revoked': '已撤销',
  'settings.credentialVault.state.blocked': '已阻断',
  'settings.credentialVault.state.uncertain': '不确定（隔离中）',
  'settings.credentialVault.state.unknown': '未知状态',
};

const EN: Record<string, string> = {
  'settings.credentialVault.title': 'Credential vault diagnostics',
  'settings.credentialVault.description': 'Read-only view of the local credential vault: overview, credential references and declared sinks. Never reads or delivers any plaintext.',
  'settings.credentialVault.refresh': 'Refresh',
  'settings.credentialVault.loading': 'Reading credential vault status…',
  'settings.credentialVault.loadFailed': 'Read failed: {0}',
  'settings.credentialVault.retry': 'Retry',
  'settings.credentialVault.unavailableTitle': 'This client does not expose the read-only credential vault channels',
  'settings.credentialVault.unavailableDesc': 'Diagnostics are unavailable (acfCredentialVault read-only bridge missing). Update or restart the client and try again.',
  'settings.credentialVault.overviewAria': 'Credential vault overview',
  'settings.credentialVault.statCredentials': 'Credentials',
  'settings.credentialVault.statActiveUses': 'Active uses',
  'settings.credentialVault.statEpoch': 'Local epoch',
  'settings.credentialVault.statSinks': 'Sinks',
  'settings.credentialVault.credentialsTitle': 'Credential references (no plaintext)',
  'settings.credentialVault.credentialsEmpty': 'No credentials registered yet',
  'settings.credentialVault.credentialsAria': 'Credential reference list',
  'settings.credentialVault.credentialUpdatedAt': 'Updated {0}',
  'settings.credentialVault.sinksTitle': 'Declared sinks (none declared means nothing can be delivered)',
  'settings.credentialVault.sinksEmpty': 'No sinks declared — the vault fails closed and delivers nothing',
  'settings.credentialVault.sinksAria': 'Sink list',
  'settings.credentialVault.lookupTitle': 'Look up a use by ID',
  'settings.credentialVault.lookupHint': 'Enter a credential use id to read its state and reason (uncertain / blocked uses show their reason)',
  'settings.credentialVault.lookupLabel': 'Use ID',
  'settings.credentialVault.lookupPlaceholder': 'e.g. use_9f2c…',
  'settings.credentialVault.lookupAction': 'Look up',
  'settings.credentialVault.lookupLoading': 'Looking up…',
  'settings.credentialVault.lookupEmpty': 'Enter a use id and press Look up; this card never delivers or reads a credential',
  'settings.credentialVault.lookupInvalid': 'Invalid use id (start with a letter or digit; letters, digits and . _ : @ - only; up to 128 chars)',
  'settings.credentialVault.lookupFailed': 'Lookup failed: {0}',
  'settings.credentialVault.usesTitle': 'Recent uses (read-only)',
  'settings.credentialVault.usesAria': 'Use list',
  'settings.credentialVault.usesEmpty': 'No uses recorded yet',
  'settings.credentialVault.usesUnavailable': 'This client does not expose the read-only use list channel (older preload); uses cannot be enumerated',
  'settings.credentialVault.usesFailed': 'Failed to read the use list: {0}',
  'settings.credentialVault.usesTruncated': 'Showing the latest {0} of {1} uses',
  'settings.credentialVault.usesTotal': '{0} uses',
  'settings.credentialVault.usesAttentionSummary': '{0} need attention',
  'settings.credentialVault.useResultAria': 'Use record',
  'settings.credentialVault.detailCredential': 'Credential ref',
  'settings.credentialVault.detailSink': 'Sink',
  'settings.credentialVault.detailActor': 'Actor',
  'settings.credentialVault.detailSession': 'Session',
  'settings.credentialVault.detailCreated': 'Created',
  'settings.credentialVault.detailDelivered': 'Delivered',
  'settings.credentialVault.detailSettled': 'Settled',
  'settings.credentialVault.detailOutcome': 'Outcome',
  'settings.credentialVault.attention': 'Needs attention',
  'settings.credentialVault.reason.uncertain': 'Uncertain reason: {0}',
  'settings.credentialVault.reason.blocked': 'Blocked reason: {0}',
  'settings.credentialVault.reason.revoked': 'Revocation signal: {0}',
  'settings.credentialVault.reason.failed': 'Outcome: {0}',
  'settings.credentialVault.reasonNoDetail': 'No reason recorded',
  'settings.credentialVault.state.claimed': 'Claimed',
  'settings.credentialVault.state.prepared': 'Prepared',
  'settings.credentialVault.state.pre_audited': 'Pre-audited',
  'settings.credentialVault.state.submission_prepared': 'Submission prepared',
  'settings.credentialVault.state.submission_claimed': 'Submission claimed',
  'settings.credentialVault.state.submitted': 'Submitted',
  'settings.credentialVault.state.settled_ok': 'Settled (ok)',
  'settings.credentialVault.state.settled_failed': 'Settled (failed)',
  'settings.credentialVault.state.revoked': 'Revoked',
  'settings.credentialVault.state.blocked': 'Blocked',
  'settings.credentialVault.state.uncertain': 'Uncertain (quarantined)',
  'settings.credentialVault.state.unknown': 'Unknown state',
};

const TABLES: Record<RendererLocale, Record<string, string>> = { zh: ZH, en: EN };

function interpolate(text: string, args: (string | number | boolean)[]): string {
  return text.replace(/\{(\d+)\}/g, (_match, index: string) => String(args[Number(index)] ?? ''));
}

/** 只解析本表；未登记键原样返回键名（与 storage-usage-texts 同款局部文案层）。 */
export function createCredentialVaultTexts(locale: RendererLocale): Translate {
  const own = TABLES[locale] ?? ZH;
  return (key, ...args) => {
    const value = own[key];
    return typeof value === 'string' ? interpolate(value, args) : key;
  };
}

export function hasCredentialVaultKey(locale: RendererLocale, key: string): boolean {
  return typeof (TABLES[locale] ?? ZH)[key] === 'string';
}

/** 供自检比对 zh/en 键集是否逐项一致。 */
export function credentialVaultTextKeys(locale: RendererLocale): string[] {
  return Object.keys(TABLES[locale] ?? ZH).sort();
}
