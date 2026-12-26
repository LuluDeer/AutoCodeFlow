/**
 * 企业级会话只读快照分享 API 客户端与纯辅助函数。
 *
 * 后端路由契约（与 `FEAT-SESSION-SHARE` 严格对齐；`client` 的 baseURL 已含 `/api`，响应拦截器已拆信封）：
 * - `POST   /api/agent/sessions/:sessionId/shares`
 *     → 兼容 `{ share: AgentSessionShareMetaDto, shareToken, sharePath, snapshotSha256 }` 与平铺格式
 * - `GET    /api/agent/sessions/:sessionId/shares`
 *     → 兼容 `{ sessionId, items: AgentSessionShareMetaDto[], total }` 与裸数组
 * - `DELETE /api/agent/sessions/shares/:shareId`
 *     → 兼容 `{ id, sessionId, status: 'revoked', revokedAt, alreadyRevoked }` 与 `{ revoked: true }`
 * - `GET    /api/agent/shared-sessions/:token`
 *     → `{ id, sessionId, tokenPrefix, title, note, visibility, status, viewCount, lastViewedAt, expiresAt, createdAt, snapshot, snapshotSha256, integrityVerified }`
 *
 * 类型策略：遵循 `check-web-type-drift` 守卫，所有契约接口定义在对应组件内，本文件仅做 `export type` 重导出。
 */
import { client } from './client';
import { downloadBlobSafely } from './sessionExport';
import type {
  CreateSessionSharePayload,
  CreatedSessionShare,
  RevokeSessionShareResponse,
  SessionShareExpiryPreset,
  SessionShareListResponse,
  SessionShareStatus,
  SessionShareSummary,
  SessionShareVisibility,
} from '../components/workbench/SessionShareModal';
import type {
  SharedSessionDeliverable,
  SharedSessionDetail,
  SharedSessionErrorKind,
  SharedSessionSnapshot,
  SharedSessionStep,
  SharedSessionToolCall,
} from '../pages/shared-session/SharedSessionViewPage';

export type {
  CreateSessionSharePayload,
  CreatedSessionShare,
  RevokeSessionShareResponse,
  SessionShareExpiryPreset,
  SessionShareListResponse,
  SessionShareStatus,
  SessionShareSummary,
  SessionShareVisibility,
  SharedSessionDeliverable,
  SharedSessionDetail,
  SharedSessionErrorKind,
  SharedSessionSnapshot,
  SharedSessionStep,
  SharedSessionToolCall,
};

/** 有效期预设映射到后端 `expiresInHours`（`never` 表示不传，永不过期）。 */
export const SESSION_SHARE_EXPIRY_HOURS: Record<SessionShareExpiryPreset, number | undefined> = {
  '1h': 1,
  '24h': 24,
  '7d': 24 * 7,
  '30d': 24 * 30,
  never: undefined,
};

/** 归一创建响应：同时兼容后端 `{ share, shareToken, sharePath, snapshotSha256 }` 嵌套格式与平铺格式。 */
export function normalizeCreatedSessionShare(raw: unknown): CreatedSessionShare {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const nested =
    root.share && typeof root.share === 'object' ? (root.share as Record<string, unknown>) : null;
  const meta = nested ?? root;

  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const optStr = (v: unknown): string | null => (typeof v === 'string' ? v : null);

  return {
    id: str(meta.id) || str(root.id),
    sessionId: str(meta.sessionId) || str(root.sessionId),
    shareToken: str(root.shareToken) || str(meta.shareToken),
    sharePath: optStr(root.sharePath) ?? optStr(meta.sharePath),
    tokenPrefix: str(meta.tokenPrefix) || str(root.tokenPrefix),
    title: optStr(meta.title) ?? optStr(root.title),
    note: optStr(meta.note) ?? optStr(root.note),
    visibility: (optStr(meta.visibility) ?? optStr(root.visibility)) || undefined,
    status: (optStr(meta.status) ?? optStr(root.status)) || undefined,
    snapshotSha256: str(root.snapshotSha256) || str(meta.snapshotSha256),
    expiresAt: optStr(meta.expiresAt) ?? optStr(root.expiresAt),
    revokedAt: optStr(meta.revokedAt) ?? optStr(root.revokedAt),
    viewCount: typeof meta.viewCount === 'number' ? meta.viewCount : undefined,
    lastViewedAt: optStr(meta.lastViewedAt) ?? optStr(root.lastViewedAt),
    createdAt: str(meta.createdAt) || str(root.createdAt),
  };
}

/** 兼容后端返回裸数组 `SessionShareSummary[]` 或 `{ sessionId, items, total }` 包装对象。 */
export function normalizeSessionShareList(raw: unknown): SessionShareSummary[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : [];
  return list.filter(
    (entry): entry is SessionShareSummary =>
      entry !== null && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string',
  );
}

/** 创建会话只读快照分享链接（`POST /api/agent/sessions/:sessionId/shares`）。 */
export async function createSessionShare(
  sessionId: string,
  payload: CreateSessionSharePayload = {},
  signal?: AbortSignal,
): Promise<CreatedSessionShare> {
  const trimmedSessionId = sessionId.trim();
  const body: CreateSessionSharePayload = {};

  if (
    typeof payload.expiresInHours === 'number' &&
    Number.isFinite(payload.expiresInHours) &&
    payload.expiresInHours > 0
  ) {
    body.expiresInHours = Math.trunc(payload.expiresInHours);
  }
  const trimmedNote = typeof payload.note === 'string' ? payload.note.trim() : '';
  if (trimmedNote) {
    body.note = trimmedNote;
  }
  const trimmedTitle = typeof payload.title === 'string' ? payload.title.trim() : '';
  if (trimmedTitle) {
    body.title = trimmedTitle;
  }
  if (typeof payload.includeToolOutputs === 'boolean') {
    body.includeToolOutputs = payload.includeToolOutputs;
  }
  if (payload.visibility === 'authenticated_team' || payload.visibility === 'private_link') {
    body.visibility = payload.visibility;
  }

  const raw = await client.post<unknown>(
    `/agent/sessions/${encodeURIComponent(trimmedSessionId)}/shares`,
    body,
    signal ? { signal } : undefined,
  );
  return normalizeCreatedSessionShare(raw);
}

/** 查询会话历史分享记录（`GET /api/agent/sessions/:sessionId/shares`）。 */
export async function listSessionShares(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionShareListResponse> {
  const trimmedSessionId = sessionId.trim();
  const raw = await client.get<unknown>(
    `/agent/sessions/${encodeURIComponent(trimmedSessionId)}/shares`,
    signal ? { signal } : undefined,
  );
  const items = normalizeSessionShareList(raw);
  const rawObj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  return {
    sessionId: typeof rawObj?.sessionId === 'string' ? rawObj.sessionId : trimmedSessionId,
    items,
    total: typeof rawObj?.total === 'number' ? rawObj.total : items.length,
  };
}

/** 吊销指定分享链接（`DELETE /api/agent/sessions/shares/:shareId`）。 */
export async function revokeSessionShare(
  shareId: string,
  signal?: AbortSignal,
): Promise<RevokeSessionShareResponse> {
  const trimmedShareId = shareId.trim();
  const raw = await client.delete<unknown>(
    `/agent/sessions/shares/${encodeURIComponent(trimmedShareId)}`,
    signal ? { signal } : undefined,
  );
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const status = typeof rec.status === 'string' ? rec.status : undefined;
  const revoked = status === 'revoked' || rec.revoked !== false;
  return {
    revoked,
    id: typeof rec.id === 'string' ? rec.id : trimmedShareId,
    sessionId: typeof rec.sessionId === 'string' ? rec.sessionId : undefined,
    status: status ?? (revoked ? 'revoked' : undefined),
    revokedAt: typeof rec.revokedAt === 'string' ? rec.revokedAt : null,
    alreadyRevoked: typeof rec.alreadyRevoked === 'boolean' ? rec.alreadyRevoked : undefined,
  };
}

/**
 * 按分享 token 读取只读快照（`GET /api/agent/shared-sessions/:token`）。
 * 使用 `skipGlobalToast: true`，由页面级空/过期/吊销/404 视图统一呈现清晰状态。
 */
export async function getSharedSession(
  token: string,
  signal?: AbortSignal,
): Promise<SharedSessionDetail> {
  const trimmedToken = token.trim();
  return client.get<SharedSessionDetail>(
    `/agent/shared-sessions/${encodeURIComponent(trimmedToken)}`,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
}

/** 拼装可分享的完整浏览器访问 URL（优先复用后端合法相对 `sharePath`，避免路由前缀漂移）。 */
export function buildSessionShareUrl(
  shareToken: string,
  pathPrefix = '/shared-sessions',
  origin?: string,
  sharePath?: string | null,
): string {
  const cleanPrefix = `/${pathPrefix.replace(/^\/+|\/+$/g, '')}`;
  const trimmedSharePath = typeof sharePath === 'string' ? sharePath.trim() : '';
  const safeRelativePath =
    cleanPrefix === '/shared-sessions' &&
    trimmedSharePath.startsWith('/') &&
    !trimmedSharePath.startsWith('//')
      ? trimmedSharePath
      : `${cleanPrefix}/${encodeURIComponent(shareToken.trim())}`;

  const resolvedOrigin =
    origin !== undefined
      ? origin.replace(/\/+$/, '')
      : typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/+$/, '')
        : '';
  return resolvedOrigin ? `${resolvedOrigin}${safeRelativePath}` : safeRelativePath;
}

/** 统一推导单条分享记录的生命周期状态：已吊销 > 已过期 > 生效中。 */
export function resolveSessionShareStatus(
  share: Pick<SessionShareSummary, 'status' | 'revokedAt' | 'expiresAt'>,
  nowMs: number = Date.now(),
): SessionShareStatus {
  const explicit = typeof share.status === 'string' ? share.status.trim().toLowerCase() : '';
  if (explicit === 'revoked' || Boolean(share.revokedAt)) {
    return 'revoked';
  }
  if (explicit === 'expired') {
    return 'expired';
  }
  if (share.expiresAt) {
    const expMs = Date.parse(share.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      return 'expired';
    }
  }
  return 'active';
}

/**
 * 从拦截器解包后的错误对象中识别共享快照访问失败的具体语义。
 * 后端过期与吊销均返回 HTTP 410，优先按 `errorCode`/文案区分 `revoked` 与 `expired`，
 * 无细分提示的 410 归类为 `gone`（友好提示「已过期或已被吊销」）。
 */
export function classifySharedSessionError(err: unknown): SharedSessionErrorKind {
  if (!err || typeof err !== 'object') {
    return 'generic';
  }
  const record = err as Record<string, unknown>;
  const response =
    record.response && typeof record.response === 'object'
      ? (record.response as Record<string, unknown>)
      : null;
  const responseData =
    response?.data && typeof response.data === 'object'
      ? (response.data as Record<string, unknown>)
      : null;

  const statusCandidate =
    record.__status ?? response?.status ?? record.statusCode ?? record.status ?? responseData?.statusCode;
  const status = typeof statusCandidate === 'number' ? statusCandidate : undefined;

  const codeText = String(record.errorCode ?? responseData?.errorCode ?? '').toLowerCase();
  const msgCandidate = record.message ?? responseData?.message ?? record.error ?? '';
  const msgText = (
    Array.isArray(msgCandidate) ? msgCandidate.join(' ') : String(msgCandidate ?? '')
  ).toLowerCase();
  const combined = `${codeText} ${msgText}`;

  if (combined.includes('revok') || combined.includes('吊销') || combined.includes('撤销')) {
    return 'revoked';
  }
  if (combined.includes('expir') || combined.includes('过期')) {
    return 'expired';
  }
  if (status === 410) {
    return 'gone';
  }
  if (
    status === 404 ||
    combined.includes('not_found') ||
    combined.includes('not found') ||
    combined.includes('不存在')
  ) {
    return 'not_found';
  }
  if (status === 403 || combined.includes('forbidden')) {
    return 'forbidden';
  }
  if (status === 401) {
    return 'unauthorized';
  }
  return 'generic';
}

/** 兼容提取快照标题（顶层 `title` → `snapshot.title` → `snapshot.session.title`）。 */
export function extractSnapshotTitle(detail: SharedSessionDetail): string | null {
  return (
    detail.title?.trim() ||
    detail.snapshot?.title?.trim() ||
    detail.snapshot?.session?.title?.trim() ||
    null
  );
}

/** 兼容提取快照所属数字员工名称（`snapshot.employeeName` → `snapshot.employee.employeeName`）。 */
export function extractSnapshotEmployeeName(
  snapshot: SharedSessionSnapshot | undefined,
): string | null {
  return snapshot?.employeeName?.trim() || snapshot?.employee?.employeeName?.trim() || null;
}

/** 兼容提取快照内全部工具调用摘要（顶层 `toolCalls` + 各步骤 `step.toolCalls` + `orphanToolCalls`）。 */
export function extractSnapshotToolCalls(
  snapshot: SharedSessionSnapshot | undefined,
): SharedSessionToolCall[] {
  if (!snapshot) return [];
  const collected: SharedSessionToolCall[] = [];
  const seenIds = new Set<string>();

  const pushUnique = (tc: SharedSessionToolCall) => {
    if (!tc || typeof tc !== 'object') return;
    if (tc.id) {
      if (seenIds.has(tc.id)) return;
      seenIds.add(tc.id);
    }
    collected.push(tc);
  };

  if (Array.isArray(snapshot.toolCalls)) {
    snapshot.toolCalls.forEach(pushUnique);
  }
  if (Array.isArray(snapshot.steps)) {
    snapshot.steps.forEach((step) => {
      if (Array.isArray(step?.toolCalls)) {
        step.toolCalls.forEach(pushUnique);
      }
    });
  }
  if (Array.isArray(snapshot.orphanToolCalls)) {
    snapshot.orphanToolCalls.forEach(pushUnique);
  }
  return collected;
}

/** 将单个工具调用条目格式化为清晰的 Markdown 摘要（兼容 `summary` 与 `argsText`/`outputText`/`errorMessage`）。 */
export function formatToolCallMarkdown(
  tc: SharedSessionToolCall,
  lang: 'zh' | 'en' = 'zh',
): string {
  const isEn = lang === 'en';
  if (tc.summary?.trim()) {
    return tc.summary.trim();
  }
  const sections: string[] = [];
  if (tc.errorMessage?.trim()) {
    sections.push(`**${isEn ? 'Error' : '错误'}**: ${tc.errorMessage.trim()}`);
  }
  if (tc.argsText?.trim()) {
    sections.push(`**${isEn ? 'Arguments (Redacted)' : '入参（已脱敏）'}**\n\n\`\`\`json\n${tc.argsText.trim()}\n\`\`\``);
  }
  if (tc.outputText?.trim()) {
    sections.push(`**${isEn ? 'Output (Redacted)' : '输出（已脱敏）'}**\n\n\`\`\`text\n${tc.outputText.trim()}\n\`\`\``);
  }
  if (sections.length === 0 && tc.outputIncluded === false) {
    return isEn
      ? '_Tool arguments and outputs were omitted by snapshot privacy settings._'
      : '_创建快照时未包含工具入参与输出正文，仅保留脱敏元数据。_';
  }
  return sections.join('\n\n');
}

/** 兼容提取交付物显示名称（`label` → `display` → `path`）。 */
export function extractDeliverableLabel(
  item: SharedSessionDeliverable,
  index: number,
): string {
  return item.label?.trim() || item.display?.trim() || item.path?.trim() || `#${index + 1}`;
}

function formatRoleHeading(role: string | undefined, isEn: boolean): string {
  const normalized = (role ?? '').trim().toLowerCase();
  if (normalized === 'user') return isEn ? 'User' : '用户';
  if (normalized === 'assistant') return isEn ? 'Assistant' : '数字员工';
  if (normalized === 'tool') return isEn ? 'Tool' : '工具';
  if (normalized === 'system') return isEn ? 'System' : '系统';
  return role?.trim() || (isEn ? 'Step' : '步骤');
}

/** 将只读快照组装为结构化、自包含的 Markdown 文档，供一键导出。 */
export function buildSharedSessionMarkdown(
  detail: SharedSessionDetail,
  lang: 'zh' | 'en' = 'zh',
): string {
  const isEn = lang === 'en';
  const title =
    extractSnapshotTitle(detail) || (isEn ? 'Shared Session Snapshot' : '会话只读快照');
  const employeeName = extractSnapshotEmployeeName(detail.snapshot);
  const lines: string[] = [];

  lines.push(`# ${title}`);
  lines.push('');
  lines.push(
    isEn
      ? '> Auto-redacted immutable read-only session snapshot.'
      : '> 已自动脱敏的不可变会话只读快照。',
  );
  lines.push('');
  lines.push(isEn ? '## Snapshot Metadata' : '## 快照元信息');
  lines.push('');
  lines.push(`- ${isEn ? 'Share ID' : '分享标识'}: \`${detail.id}\``);
  lines.push(`- ${isEn ? 'Session ID' : '会话标识'}: \`${detail.sessionId}\``);
  if (employeeName) {
    lines.push(`- ${isEn ? 'Digital Employee' : '数字员工'}: ${employeeName}`);
  }
  lines.push(`- ${isEn ? 'Created At' : '创建时间'}: ${detail.createdAt || '-'}`);
  lines.push(
    `- ${isEn ? 'Expires At' : '过期时间'}: ${
      detail.expiresAt ? detail.expiresAt : isEn ? 'Never' : '永不过期'
    }`,
  );
  lines.push(`- ${isEn ? 'View Count' : '浏览次数'}: ${detail.viewCount ?? 0}`);
  lines.push(`- SHA-256: \`${detail.snapshotSha256 || '-'}\``);
  lines.push(
    `- ${isEn ? 'Integrity Check' : '完整性校验'}: ${
      detail.integrityVerified
        ? isEn
          ? 'Verified'
          : '已通过校验'
        : isEn
          ? 'Failed'
          : '未通过校验'
    }`,
  );
  if (detail.note?.trim()) {
    lines.push(`- ${isEn ? 'Note' : '分享备注'}: ${detail.note.trim()}`);
  }

  const steps = Array.isArray(detail.snapshot?.steps) ? detail.snapshot.steps : [];
  lines.push('');
  lines.push(
    isEn ? `## Conversation Timeline (${steps.length})` : `## 对话步骤时间线（${steps.length}）`,
  );
  lines.push('');
  if (steps.length === 0) {
    lines.push(isEn ? '_No conversation steps recorded._' : '_暂无对话步骤记录。_');
  } else {
    steps.forEach((step, idx) => {
      const seq = typeof step.seq === 'number' ? step.seq : idx + 1;
      const roleLabel = formatRoleHeading(step.role, isEn);
      const timeSuffix = step.createdAt ? ` · ${step.createdAt}` : '';
      const body =
        step.content?.trim() ||
        step.summary?.trim() ||
        (step.toolOutputOmitted
          ? isEn
            ? '_Tool output omitted._'
            : '_工具输出正文已省略。_'
          : isEn
            ? '_Empty content_'
            : '_无正文内容_');
      lines.push(`### #${seq} ${roleLabel}${timeSuffix}`);
      lines.push('');
      lines.push(body);
      lines.push('');
    });
  }

  const toolCalls = extractSnapshotToolCalls(detail.snapshot);
  if (toolCalls.length > 0) {
    lines.push(
      isEn ? `## Tool Call Summary (${toolCalls.length})` : `## 工具调用摘要（${toolCalls.length}）`,
    );
    lines.push('');
    toolCalls.forEach((tc, idx) => {
      const name = tc.toolName?.trim() || `tool-${idx + 1}`;
      const status = tc.status?.trim() || '-';
      const body =
        formatToolCallMarkdown(tc, lang) ||
        (isEn ? '_No summary available._' : '_暂无脱敏摘要。_');
      lines.push(`### ${idx + 1}. \`${name}\` (${status})`);
      lines.push('');
      lines.push(body);
      lines.push('');
    });
  }

  const deliverables = Array.isArray(detail.snapshot?.deliverables)
    ? detail.snapshot.deliverables
    : [];
  if (deliverables.length > 0) {
    lines.push(
      isEn
        ? `## Deliverables (${deliverables.length})`
        : `## 交付物清单（${deliverables.length}）`,
    );
    lines.push('');
    deliverables.forEach((item, idx) => {
      const label = extractDeliverableLabel(item, idx);
      const pathPart = item.path?.trim() ? ` — \`${item.path.trim()}\`` : '';
      lines.push(`- **${label}**${pathPart}`);
      if (item.summary?.trim()) {
        lines.push(`  - ${item.summary.trim()}`);
      }
    });
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

/** 将只读快照导出为本地 `.md` 文件并触发安全浏览器下载。 */
export function exportSharedSessionMarkdown(
  detail: SharedSessionDetail,
  lang: 'zh' | 'en' = 'zh',
): string {
  const markdown = buildSharedSessionMarkdown(detail, lang);
  const shortId = (detail.sessionId || detail.id || 'snapshot').trim().slice(0, 24);
  return downloadBlobSafely(
    markdown,
    `shared-session-${shortId}.md`,
    'text/markdown; charset=utf-8',
  );
}
