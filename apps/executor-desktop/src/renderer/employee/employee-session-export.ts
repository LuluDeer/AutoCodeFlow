/**
 * 员工会话导出（C8）：纯函数 view-model + Markdown/JSON 渲染 + Blob 下载。
 *
 * ## 为什么分两层
 *
 *  · **view-model 纯函数**（`employeeSessionView`）把 `SessionDetailView`（+ 调用方
 *    另取的审批/产物）折成一份可序列化的导出视图。它不碰 DOM、不碰 React、不读
 *    任何全局，node 直接可跑 ⇒ 脱敏与段落顺序能被真正断言，而不是"看起来对"。
 *  · **薄下载层**（`downloadEmployeeSessionExport`）只做 Blob + anchor，直接复用
 *    `local-agent/api.ts` 的 `downloadMarkdownFile` / `downloadJsonFile`（同仓先例，
 *    不另写一份 blob 代码）。无 DOM 环境（主进程 / selftest）返回 `ok:false`
 *    而不是抛错——与 `downloadMarkdownFile` 的既有语义一致。
 *
 * ## 默认脱敏（本文件的第一性约束）
 *
 * 员工会话是**工作证据**，会被贴进工单、发给同事 ⇒ 导出物天然离开本机边界，
 * 因此默认必须脱敏，且脱敏规则本身要是纯函数、可反证：
 *
 *  · 本机绝对路径（`C:\…`、`D:/…`、`/Users/…`、`/home/…`、`/private/…`、
 *    `\\server\share`、`file://…`）→ `[本机路径已隐藏]`
 *  · 凭据（`sk-*`、`ghp_*`、`xox?-*`、`AKIA*`、JWT、`Bearer …`、PEM 私钥块、
 *    `api_key=/token=/password=…`、`?sig=…` 查询串）→ `[凭据已隐藏]`
 *  · 员工人设原文（`detail.employee.persona`）**整段不导出**，只保留名字；
 *    正文里出现的同一段原文也一并抹掉 → `[人设原文已隐藏]`
 *  · 产物 `downloadUrl` 是签名直链（本身就是凭据）⇒ 永不导出，只给
 *    `hasDownloadUrl: boolean`。
 *
 * `redact: false` 是给"我自己要原文"的调试/内部用途留的口子，默认不开；反证
 * 测试正是靠它证明"输入里有敏感串、默认导出里没有"。
 *
 * ## 边界
 *
 * 本文件不改 `texts.ts` / `SessionPane.tsx` / `model.ts`：不新增 i18n 键，按钮文案
 * 由调用方注入（见 `employee-session-export-button.tsx`）。这里的中文只出现在
 * **导出文档正文**，不属于 UI 文案表。
 */
import { downloadJsonFile, downloadMarkdownFile } from '../local-agent/api';
import type { SessionDetailView, SessionStepView } from './model';

// ── 占位符（导出物里唯一允许出现的"已隐藏"标记）────────────────────────────

export const PATH_PLACEHOLDER = '[本机路径已隐藏]';
export const SECRET_PLACEHOLDER = '[凭据已隐藏]';
export const PERSONA_PLACEHOLDER = '[人设原文已隐藏]';

/** 人设原文按行抹除；过短的行（"你是…"）会误伤正常文本，所以设下限。 */
const MIN_PERSONA_LINE = 6;

// ── 导出输入（`SessionDetailView` 结构上可直接传入）────────────────────────

/**
 * 审批决定。`expired`（C9）与 `pending` 刻意分开：前者是「有人申请、系统按 TTL
 * 收口」的**结论**，后者是「还在等人」。合成一个值会让导出文档把
 * 「没人处理、已过期」写成「待决」，读者会以为还有人在等这件事。
 */
export type EmployeeSessionExportDecision = 'grant' | 'deny' | 'pending' | 'expired';
export type EmployeeSessionExportScope = 'once' | 'session';
export type EmployeeSessionExportFormat = 'markdown' | 'json';

/**
 * 审批行。`PendingApprovalView` 结构上可直接传入（多出的 approvalKey/sessionId
 * 被忽略——审批键是内部技术标识，不写进给同事看的文档）。
 */
export interface EmployeeSessionExportApproval {
  toolName: string;
  /** 缺省视为 pending（调用方通常拿的是"待我处理"列表）。 */
  decision?: EmployeeSessionExportDecision | null;
  scope?: EmployeeSessionExportScope | null;
  reason?: string | null;
  preview?: string | null;
  createdAt?: string | null;
  decidedAt?: string | null;
  /** C9：处置人（谁批/拒的）。缺省表示「未记录」，不假设是当前用户。 */
  decidedBy?: string | null;
}

/** 产物行。`EmployeeArtifactView` 结构上可直接传入。 */
export interface EmployeeSessionExportArtifact {
  name: string;
  executionId?: string | null;
  contentType?: string | null;
  sizeBytes?: number | null;
  createdAt?: string | null;
  /** 签名直链：只用于判定 hasDownloadUrl，**永不**进导出正文。 */
  downloadUrl?: string | null;
}

/**
 * 会话详情视图：在既有 `SessionDetailView` 上补导出需要的可选字段。
 * 用类型别名交叉（interface 不能 extend 索引访问类型 `SessionDetailView['session']`）。
 */
export type EmployeeSessionExportSession = SessionDetailView['session'] & {
  createdAt?: string | null;
  updatedAt?: string | null;
  lastActiveAt?: string | null;
};

export interface EmployeeSessionExportDetail extends Omit<SessionDetailView, 'session'> {
  session: EmployeeSessionExportSession;
  /** 员工身份：只导出 name；persona 原文永不导出（仅用于正文抹除）。 */
  employee?: { name?: string | null; persona?: string | null } | null;
  approvals?: EmployeeSessionExportApproval[] | null;
  artifacts?: EmployeeSessionExportArtifact[] | null;
}

export interface EmployeeSessionExportOptions {
  /** 默认 true；false 仅用于内部调试与脱敏反证测试。 */
  redact?: boolean;
  /** 导出时刻（ISO 8601）；测试注入固定值以获得稳定输出。 */
  exportedAt?: string;
}

// ── 导出视图（Markdown 与 JSON 共用的唯一事实源）───────────────────────────

export interface EmployeeSessionExportMessage {
  index: number;
  seq: number;
  role: string;
  roleLabel: string;
  text: string;
  at: string | null;
}

export interface EmployeeSessionExportApprovalRow {
  toolName: string;
  decision: EmployeeSessionExportDecision;
  decisionLabel: string;
  scope: EmployeeSessionExportScope | null;
  scopeLabel: string;
  reason: string;
  preview: string;
  createdAt: string | null;
  decidedAt: string | null;
  /** C9：处置人；空串 = 未记录（渲染层给占位，不编造用户名）。 */
  decidedBy: string;
}

export interface EmployeeSessionExportArtifactRow {
  name: string;
  executionId: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string | null;
  hasDownloadUrl: boolean;
}

export interface EmployeeSessionExportView {
  format: 'auto-code-flow-employee-session';
  version: 1;
  exportedAt: string;
  redaction: { enabled: boolean; replacements: number };
  session: {
    id: string;
    status: string;
    statusLabel: string;
    title: string;
    summary: string;
    errorMessage: string;
    waitingFor: string;
    createdAt: string | null;
    updatedAt: string | null;
    lastActiveAt: string | null;
    childrenCount: number;
  };
  /** 只有名字；人设原文不在此结构中存在。 */
  employee: { name: string | null };
  messages: EmployeeSessionExportMessage[];
  approvals: EmployeeSessionExportApprovalRow[];
  artifacts: EmployeeSessionExportArtifactRow[];
}

// ── 脱敏（纯函数）──────────────────────────────────────────────────────────

/**
 * 本机路径：Windows 盘符 / UNC / POSIX 常见本机根 / file:// URL。
 * 字符类刻意排除引号与空白，避免把整段正文一起吞掉；末尾标点在 replacer 里
 * 原样保留（`…/a.ts，` 只抹路径、留逗号）。
 */
const PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/[^\s"'`<>|（）【】，。；：]*/gi,
  // `\b` 前缀：`https://…` 里的 `s:/` 不算盘符（否则会把正常 URL 误抹成占位符）。
  /\b[A-Za-z]:[\\/][^\s"'`<>|（）【】，。；：]*/g,
  /\\\\[^\s"'`<>|\\]+\\[^\s"'`<>|]*/g,
  /\/(?:Users|home|root|private|var\/folders|Volumes|mnt|opt|srv)\/[^\s"'`<>|（）【】，。；：]*/g,
];

/** 凭据：常见前缀、Bearer、JWT、PEM 私钥块、`key=value` 形态与签名查询串。 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{10,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|pwd|token|secret)\s*[:=]\s*["']?[^\s"',;]{6,}/gi,
  /[?&](?:sig|signature|token|access_token|api_key|key)=[^\s&"'#]+/gi,
];

export interface EmployeeSessionRedactOptions {
  /** 默认 true。 */
  redact?: boolean;
  /** 需要整段抹除的原文（员工人设）；按行切分后逐行处理。 */
  personaTexts?: readonly (string | null | undefined)[];
}

interface RedactContext {
  enabled: boolean;
  personaLines: readonly string[];
}

function personaLinesOf(personaTexts: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const raw of personaTexts) {
    if (typeof raw !== 'string') continue;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length < MIN_PERSONA_LINE) continue;
      if (seen.has(trimmed)) continue;
      seen.add(trimmed);
      lines.push(trimmed);
    }
  }
  // 长行优先：否则短行先被替换，长行就再也匹配不到了。
  return lines.sort((a, b) => b.length - a.length);
}

function redactWithCount(value: string, ctx: RedactContext): { text: string; count: number } {
  if (!ctx.enabled || value === '') return { text: value, count: 0 };
  let text = value;
  let count = 0;

  // ① 人设原文：字面量整段替换（不用正则，避免元字符转义问题）。
  for (const line of ctx.personaLines) {
    if (!text.includes(line)) continue;
    const parts = text.split(line);
    count += parts.length - 1;
    text = parts.join(PERSONA_PLACEHOLDER);
  }

  // ② 本机路径：保留末尾标点。
  const stripPath = (pattern: RegExp): void => {
    text = text.replace(pattern, (match: string) => {
      const trailing = /[.,;:!?]+$/.exec(match)?.[0] ?? '';
      const core = trailing ? match.slice(0, -trailing.length) : match;
      if (core === '') return match;
      count += 1;
      return PATH_PLACEHOLDER + trailing;
    });
  };
  for (const pattern of PATH_PATTERNS) stripPath(pattern);

  // ③ 凭据。
  const stripSecret = (pattern: RegExp): void => {
    text = text.replace(pattern, () => {
      count += 1;
      return SECRET_PLACEHOLDER;
    });
  };
  for (const pattern of SECRET_PATTERNS) stripSecret(pattern);

  return { text, count };
}

/** 单串脱敏入口（纯函数）：默认开启，`redact:false` 原样返回。 */
export function redactExportText(
  value: string | null | undefined,
  options: EmployeeSessionRedactOptions = {},
): string {
  const text = typeof value === 'string' ? value : '';
  if (text === '' || options.redact === false) return text;
  const ctx: RedactContext = {
    enabled: true,
    personaLines: personaLinesOf(options.personaTexts ?? []),
  };
  return redactWithCount(text, ctx).text;
}

// ── 展示用标签（导出文档正文，不是 UI 文案表）──────────────────────────────

const ROLE_LABELS: Record<string, string> = {
  user: '用户',
  assistant: '助手',
  tool: '工具',
  system: '系统',
  developer: '系统',
};

const STATUS_LABELS: Record<string, string> = {
  pending: '待开始',
  queued: '排队中',
  running: '进行中',
  in_progress: '进行中',
  waiting_approval: '等待审批',
  waiting_input: '等待输入',
  succeeded: '成功',
  failed: '失败',
  aborted: '已中止',
  canceled: '已取消',
  cancelled: '已取消',
  budget_exceeded: '超出预算',
  unknown: '未知',
};

const DECISION_LABELS: Record<EmployeeSessionExportDecision, string> = {
  grant: '批准',
  deny: '拒绝',
  pending: '待决',
  expired: '已超时',
};

const SCOPE_LABELS: Record<EmployeeSessionExportScope, string> = {
  once: '仅此一次',
  session: '本会话',
};

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function optionalStr(value: unknown): string | null {
  const text = str(value).trim();
  return text === '' ? null : text;
}

function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

export function employeeSessionStatusLabel(status: string): string {
  return STATUS_LABELS[status] ?? (status === '' ? STATUS_LABELS.unknown : status);
}

function statusText(status: string): string {
  const label = employeeSessionStatusLabel(status);
  const code = status.trim() === '' ? 'unknown' : status;
  return label === code ? code : `${label}（${code}）`;
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function decisionOf(value: unknown): EmployeeSessionExportDecision {
  // 非法/未知决定一律回落 pending（历史读面会给「未知状态」，这里不猜）。
  return value === 'grant' || value === 'deny' || value === 'expired' ? value : 'pending';
}

function scopeOf(value: unknown): EmployeeSessionExportScope | null {
  return value === 'once' || value === 'session' ? value : null;
}

// ── view-model ────────────────────────────────────────────────────────────

/**
 * 导出视图（纯函数）。消息按 `seq` 升序（同 seq 保持入参顺序）；审批/产物保持
 * 入参顺序。空会话（无消息/无审批/无产物）返回空数组而不是 null，渲染层再给
 * 占位文案——这样 JSON 消费者不必处理 null。
 */
export function employeeSessionView(
  detail: EmployeeSessionExportDetail | null | undefined,
  options: EmployeeSessionExportOptions = {},
): EmployeeSessionExportView {
  const enabled = options.redact !== false;
  const session = detail?.session ?? null;
  const ctx: RedactContext = {
    enabled,
    personaLines: enabled ? personaLinesOf([detail?.employee?.persona ?? null]) : [],
  };
  let replacements = 0;
  const clean = (value: string | null | undefined): string => {
    const text = str(value);
    if (text === '') return '';
    const result = redactWithCount(text, ctx);
    replacements += result.count;
    return result.text;
  };
  /** 同 optionalStr，但先过脱敏：时间戳/姓名等可选字段也不允许把原串带出本机。 */
  const cleanOptional = (value: unknown): string | null => optionalStr(clean(str(value)));

  const steps: SessionStepView[] = Array.isArray(detail?.steps) ? [...detail.steps] : [];
  steps.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

  const messages: EmployeeSessionExportMessage[] = steps.map((step, index) => {
    const role = str(step.role) || 'assistant';
    const body = str(step.content).trim() !== '' ? str(step.content) : str(step.summary);
    return {
      index: index + 1,
      seq: Number.isFinite(step.seq) ? step.seq : 0,
      role,
      roleLabel: roleLabel(role),
      text: clean(body),
      at: cleanOptional(step.createdAt),
    };
  });

  const approvals = (Array.isArray(detail?.approvals) ? detail.approvals : []).map((row) => {
    const decision = decisionOf(row.decision);
    const scope = scopeOf(row.scope);
    return {
      toolName: clean(str(row.toolName)),
      decision,
      decisionLabel: DECISION_LABELS[decision],
      scope,
      scopeLabel: scope ? SCOPE_LABELS[scope] : '（未记录）',
      reason: clean(str(row.reason)),
      preview: clean(str(row.preview)),
      createdAt: cleanOptional(row.createdAt),
      decidedAt: cleanOptional(row.decidedAt),
      decidedBy: clean(str(row.decidedBy)),
    };
  });

  const artifacts = (Array.isArray(detail?.artifacts) ? detail.artifacts : []).map((row) => ({
    name: clean(str(row.name)),
    executionId: clean(str(row.executionId)),
    contentType: clean(str(row.contentType)),
    sizeBytes: Number.isFinite(row.sizeBytes) ? Number(row.sizeBytes) : 0,
    createdAt: cleanOptional(row.createdAt),
    // 签名直链本身是凭据：只留"有没有"，不留值。
    hasDownloadUrl: str(row.downloadUrl).trim() !== '',
  }));

  const status = clean(str(session?.status) || 'unknown');
  const childrenCount = Number.isFinite(detail?.childrenCount)
    ? Number(detail?.childrenCount)
    : 0;

  return {
    format: 'auto-code-flow-employee-session',
    version: 1,
    exportedAt: str(options.exportedAt) || new Date().toISOString(),
    redaction: { enabled, replacements },
    session: {
      id: clean(str(session?.id)),
      status: clean(status),
      statusLabel: employeeSessionStatusLabel(status),
      title: clean(str(session?.title)),
      summary: clean(str(session?.summary)),
      errorMessage: clean(str(session?.errorMessage)),
      waitingFor: clean(str(session?.waitingFor)),
      createdAt: cleanOptional(session?.createdAt),
      updatedAt: cleanOptional(session?.updatedAt),
      lastActiveAt: cleanOptional(session?.lastActiveAt),
      childrenCount,
    },
    employee: { name: cleanOptional(detail?.employee?.name) },
    messages,
    approvals,
    artifacts,
  };
}

/** 结构化 JSON 导出：直接返回可序列化视图（`JSON.stringify` 无需再加工）。 */
export function employeeSessionJson(
  detail: EmployeeSessionExportDetail | null | undefined,
  options: EmployeeSessionExportOptions = {},
): EmployeeSessionExportView {
  return employeeSessionView(detail, options);
}

// ── Markdown 渲染 ─────────────────────────────────────────────────────────

const NO_MESSAGES = '（本会话没有消息）';
const NO_APPROVALS = '（无审批记录）';
const NO_ARTIFACTS = '（无产物）';
const NOT_RECORDED = '（未记录）';

function headingOf(view: EmployeeSessionExportView): string {
  const title = view.session.title.trim();
  if (title !== '') return title;
  const short = view.session.id.slice(0, 8);
  return short === '' ? '员工会话' : `员工会话 ${short}`;
}

function renderApprovalLines(row: EmployeeSessionExportApprovalRow): string[] {
  const lines: string[] = [
    `- 决定：${row.decisionLabel}（${row.decision}）· 作用域：${row.scopeLabel}${
      row.scope ? `（${row.scope}）` : ''
    }`,
  ];
  if (row.reason !== '') lines.push(`  - 理由：${row.reason}`);
  if (row.preview !== '') lines.push(`  - 影响预览：${row.preview}`);
  if (row.createdAt) lines.push(`  - 申请时间：${row.createdAt}`);
  if (row.decidedAt) lines.push(`  - 决定时间：${row.decidedAt}`);
  // 谁批的：审批是「人替系统看一眼」的证据，缺了操作者的导出文档追不了责。
  if (row.decidedBy !== '') lines.push(`  - 处置人：${row.decidedBy}`);
  return lines;
}

function renderArtifactLine(row: EmployeeSessionExportArtifactRow): string {
  const parts = [`执行 ID：${row.executionId === '' ? NOT_RECORDED : row.executionId}`];
  parts.push(formatSize(row.sizeBytes));
  if (row.contentType !== '') parts.push(row.contentType);
  if (row.createdAt) parts.push(row.createdAt);
  return `- ${row.name === '' ? NOT_RECORDED : row.name} · ${parts.join(' · ')}`;
}

/**
 * Markdown 文档：标题 → 概要（会话 id/员工/状态/时间）→ 对话 → 审批 → 产物 →
 * 状态。段落顺序是硬契约（有测试钉住），因为读者按"先看结论、再追证据"阅读。
 */
export function renderEmployeeSessionMarkdown(view: EmployeeSessionExportView): string {
  const lines: string[] = [];
  lines.push(`# ${headingOf(view)}`);
  lines.push('');
  lines.push(`- 会话 ID：\`${view.session.id === '' ? NOT_RECORDED : view.session.id}\``);
  lines.push(`- 员工：${view.employee.name ?? NOT_RECORDED}`);
  lines.push(`- 状态：${statusText(view.session.status)}`);
  lines.push(`- 创建时间：${view.session.createdAt ?? NOT_RECORDED}`);
  if (view.session.lastActiveAt) lines.push(`- 最后活跃：${view.session.lastActiveAt}`);
  lines.push(`- 导出时间：${view.exportedAt}`);
  lines.push('');

  lines.push('## 对话');
  lines.push('');
  if (view.messages.length === 0) {
    lines.push(NO_MESSAGES);
  } else {
    for (const message of view.messages) {
      const time = message.at ? ` · ${message.at}` : '';
      lines.push(`### ${message.index}. ${message.roleLabel}${time}`);
      lines.push('');
      lines.push(message.text === '' ? '（空）' : message.text);
      lines.push('');
    }
  }
  lines.push('');

  lines.push('## 审批');
  lines.push('');
  if (view.approvals.length === 0) {
    lines.push(NO_APPROVALS);
  } else {
    for (const [index, row] of view.approvals.entries()) {
      lines.push(`### ${index + 1}. ${row.toolName === '' ? NOT_RECORDED : row.toolName}`);
      lines.push(...renderApprovalLines(row));
      lines.push('');
    }
  }
  lines.push('');

  lines.push('## 产物');
  lines.push('');
  if (view.artifacts.length === 0) {
    lines.push(NO_ARTIFACTS);
  } else {
    for (const row of view.artifacts) lines.push(renderArtifactLine(row));
  }
  lines.push('');

  lines.push('## 状态');
  lines.push('');
  lines.push(`- 状态：${statusText(view.session.status)}`);
  if (view.session.waitingFor !== '') lines.push(`- 等待中：${view.session.waitingFor}`);
  if (view.session.errorMessage !== '') lines.push(`- 错误：${view.session.errorMessage}`);
  if (view.session.summary !== '') lines.push(`- 摘要：${view.session.summary}`);
  lines.push(`- 消息数：${view.messages.length}`);
  lines.push(`- 审批数：${view.approvals.length}`);
  lines.push(`- 产物数：${view.artifacts.length}`);
  lines.push(`- 子会话：${view.session.childrenCount}`);

  if (view.redaction.enabled) {
    lines.push('');
    lines.push('---');
    lines.push('');
    lines.push(
      `> 由 AutoCodeFlow 执行器导出。默认脱敏：本机路径、凭据与员工人设原文已隐藏（共 ${view.redaction.replacements} 处）。`,
    );
  }

  return `${lines.join('\n')}\n`;
}

/** Markdown 导出入口（纯函数，不落盘）。 */
export function employeeSessionMarkdown(
  detail: EmployeeSessionExportDetail | null | undefined,
  options: EmployeeSessionExportOptions = {},
): string {
  return renderEmployeeSessionMarkdown(employeeSessionView(detail, options));
}

// ── 文件名与下载 ──────────────────────────────────────────────────────────

/**
 * 文件名纯函数：`employee-session-<id8>.md|.json`。
 * id 只留 `[A-Za-z0-9_-]`（会话 id 是 uuid，正常情况无损），空则回落 `session`
 * ——文件名里不允许出现路径分隔符或点，避免 `../` 之类被带进保存对话框。
 */
export function employeeSessionExportFileName(
  sessionId: string | null | undefined,
  format: EmployeeSessionExportFormat = 'markdown',
): string {
  const id8 = str(sessionId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8) || 'session';
  return `employee-session-${id8}.${format === 'json' ? 'json' : 'md'}`;
}

function canDownloadInRenderer(): boolean {
  const g = globalThis as unknown as {
    document?: unknown;
    Blob?: unknown;
    URL?: { createObjectURL?: unknown };
  };
  return (
    Boolean(g.document) &&
    typeof g.Blob === 'function' &&
    typeof g.URL?.createObjectURL === 'function'
  );
}

export interface EmployeeSessionExportResult {
  ok: boolean;
  filename: string;
  format: EmployeeSessionExportFormat;
}

/**
 * 下载入口：Markdown 走 `downloadMarkdownFile`（返回布尔，直接透传），JSON 走
 * `downloadJsonFile`（返回 void，因此先判能力，无 DOM 就不静默空转、明确 ok:false）。
 */
export function downloadEmployeeSessionExport(
  detail: EmployeeSessionExportDetail | null | undefined,
  format: EmployeeSessionExportFormat = 'markdown',
  options: EmployeeSessionExportOptions = {},
): EmployeeSessionExportResult {
  const filename = employeeSessionExportFileName(detail?.session?.id ?? '', format);
  if (format === 'json') {
    if (!canDownloadInRenderer()) return { ok: false, filename, format };
    downloadJsonFile(filename, employeeSessionJson(detail, options));
    return { ok: true, filename, format };
  }
  const ok = downloadMarkdownFile(filename, employeeSessionMarkdown(detail, options));
  return { ok, filename, format };
}
