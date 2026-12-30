/**
 * R92-F3 · 审批范围（scope）的一句话摘要（R6 范式）。
 *
 * 背景：审批单上有 `scope`（`once` = 仅本次放行；`session` = 本会话同参免审），
 * 但审批列表此前只在处置后的回执里用固定文案提过一嘴，没有「这一单的权限范围
 * 到底是什么」的一句话说明。本模块把 scope 归一成一句人话，并做与 R6 同型的
 * 输出守卫：
 *   · `sanitize`：控制字符折叠、空白折叠；
 *   · **限长返回 null 而不是截断**——半句范围比没有范围更危险；
 *   · 未知 / 缺省 scope → null（调用方不展示，不当成 `once` 猜）。
 *
 * 纯函数：不读时间、不碰 DOM；`t` 由调用方注入（不在此文件回落 i18n 单例，避免动态键调用点）。
 */
/** 审批范围：与 admin-api `agent_approvals.scope` 的取值域一致。 */
export type ApprovalScopeKind = 'once' | 'session';

/** 摘要文本长度上限（字符）。超限返回 null，不截断。 */
export const APPROVAL_SCOPE_SUMMARY_MAX_CHARS = 120;

/** 工具名长度上限（字符）。超限无法安全摘要 → 整条返回 null。 */
export const APPROVAL_SCOPE_TOOL_MAX_CHARS = 64;

/** 摘要里参数摘要（argsDigest）只显示前 8 位，与审批列表的短码口径一致。 */
export const APPROVAL_SCOPE_DIGEST_PREFIX = 8;

/** 摘要函数读取的审批单字段（都可缺省：旧单 / 旧后端不带）。 */
export interface ApprovalScopeFacts {
  scope?: string | null;
  toolName?: string | null;
  argsDigest?: string | null;
}

/** i18n 插值 t：由调用方注入（组件传 useTranslation 的 t；测试传 i18n.t）。
 *  不在此文件内回落 i18n 单例——那会引入动态键调用点（静态不可判）。 */
type TFunc = import('i18next').TFunction;

/** 归一 scope 取值：只认 `once` / `session`（大小写与空白容错），其余一律 null。 */
export function normalizeApprovalScopeKind(scope: unknown): ApprovalScopeKind | null {
  if (typeof scope !== 'string') return null;
  const normalized = scope.trim().toLowerCase();
  if (normalized === 'once' || normalized === 'session') return normalized;
  return null;
}

/**
 * 文本净化 + 限长：控制字符折成空格、连续空白折叠、首尾 trim。
 * 空串或超限 → null（不做截断）。
 */
export function sanitizeApprovalScopeText(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  if (!Number.isFinite(maxChars) || maxChars <= 0) return null;
  const cleaned = value
    // eslint-disable-next-line no-control-regex -- 净化控制字符是归一目的
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  if (cleaned.length > maxChars) return null;
  return cleaned;
}

/** 参数摘要只接受 8–64 位十六进制串，返回前 8 位短码；其它形状（坏值/空）→ null。 */
export function approvalScopeDigestShort(digest: unknown): string | null {
  if (typeof digest !== 'string') return null;
  const normalized = digest.trim().toLowerCase();
  if (!/^[0-9a-f]{8,64}$/.test(normalized)) return null;
  return normalized.slice(0, APPROVAL_SCOPE_DIGEST_PREFIX);
}

/**
 * 一句话审批范围摘要。
 *
 *   · scope = `once`    → 「仅本次放行 · <tool>」
 *   · scope = `session` → 「本会话同参免审 · <tool>（参数摘要 xxxxxxxx）」
 *   · scope 缺省 / 未知（含旧单 null）→ null（调用方不展示，不猜 `once`）
 *   · 工具名存在但超限 → null（宁可不展示，不展示一个会误导的半句）
 *   · 摘要长度超过 limitChars → null（不截断）
 */
export function summarizeApprovalScope(
  facts: ApprovalScopeFacts | null | undefined,
  limitChars: number,
  t: TFunc,
): string | null {
  if (!facts) return null;
  if (!Number.isFinite(limitChars) || limitChars <= 0) return null;
  const kind = normalizeApprovalScopeKind(facts.scope);
  if (kind === null) return null;
  const rawTool = typeof facts.toolName === 'string' ? facts.toolName.trim() : '';
  const tool = rawTool ? sanitizeApprovalScopeText(rawTool, APPROVAL_SCOPE_TOOL_MAX_CHARS) : null;
  if (rawTool && tool === null) return null;
  const digest = approvalScopeDigestShort(facts.argsDigest);
  let text: string;
  if (kind === 'session') {
    text = tool
      ? digest
        ? t('agents.approvalScope.sessionWithDigest', { tool, digest })
        : t('agents.approvalScope.session', { tool })
      : t('agents.approvalScope.sessionGeneric');
  } else {
    text = tool ? t('agents.approvalScope.once', { tool }) : t('agents.approvalScope.onceGeneric');
  }
  if (text.length > limitChars) return null;
  return text;
}
