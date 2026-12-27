/**
 * Types, pure helpers, redaction utilities, and bilingual copy for the
 * Digital Employee Cross-Entity Activity Audit Replay Panel.
 *
 * Mirrors the backend contract under `apps/admin-api/src/modules/employee/activity-replay/`.
 * Kept outside `src/api/` so `src/api/employeeActivityReplay.ts` only performs
 * `export type` re-exports and introduces zero `check-web-type-drift` entries.
 */

export const ACTIVITY_REPLAY_LANES = [
  'trigger',
  'session',
  'tool',
  'approval',
  'memory',
  'audit',
] as const;

export type ActivityReplayLane = (typeof ACTIVITY_REPLAY_LANES)[number];

export const ACTIVITY_REPLAY_FRAME_STATUSES = [
  'ok',
  'warn',
  'error',
  'blocked',
] as const;

export type ActivityReplayFrameStatus =
  (typeof ACTIVITY_REPLAY_FRAME_STATUSES)[number];

export const ACTIVITY_REPLAY_EXPORT_FORMATS = ['markdown', 'json'] as const;

export type ActivityReplayExportFormat =
  (typeof ACTIVITY_REPLAY_EXPORT_FORMATS)[number];

export const ACTIVITY_REPLAY_SPEEDS = [1, 2, 4] as const;

export type ActivityReplaySpeed = (typeof ACTIVITY_REPLAY_SPEEDS)[number];

export const ACTIVITY_REPLAY_WINDOWS = ['24h', '7d', '14d', '30d'] as const;

export type ActivityReplayWindowPreset =
  (typeof ACTIVITY_REPLAY_WINDOWS)[number];

export type ActivityReplayStatusFilter =
  | 'all'
  | 'issues'
  | ActivityReplayFrameStatus;

export const PLAYBACK_CADENCE_MS: Record<ActivityReplaySpeed, number> = {
  1: 1200,
  2: 600,
  4: 300,
};

export const ACTIVITY_REPLAY_DEFAULT_LIMIT = 80;
export const ACTIVITY_REPLAY_EXPORT_LIMIT = 200;

export interface ActivityReplayFrame {
  eventId: string;
  lane: ActivityReplayLane;
  occurredAt: string;
  title: string;
  status: ActivityReplayFrameStatus;
  summary: string;
  entityId: string;
  sessionId?: string;
  correlationId?: string;
  metadata: Record<string, unknown>;
}

export interface ActivityReplayTimeline {
  employeeId: string;
  employeeName: string | null;
  from: string;
  to: string;
  laneCounts: Record<ActivityReplayLane, number>;
  totalFrames: number;
  nextCursor: string | null;
  frames: ActivityReplayFrame[];
  degradedLanes: ActivityReplayLane[];
  generatedAt: string;
}

export interface ActivityReplayQueryParams {
  from?: string;
  to?: string;
  lanes?: ReadonlyArray<ActivityReplayLane>;
  limit?: number;
  cursor?: string;
}

export interface ActivityReplayExportPayload {
  from?: string;
  to?: string;
  lanes?: ReadonlyArray<ActivityReplayLane> | string;
  format?: ActivityReplayExportFormat;
  limit?: number;
}

export interface ActivityReplayExportDossier {
  employeeId: string;
  filename: string;
  format: ActivityReplayExportFormat;
  content: string;
  contentSha256: string;
  frameCount: number;
  scrubbed: boolean;
  generatedAt: string;
}

export interface EmployeeActivityReplayPanelProps {
  employeeId: string;
  employeeName?: string;
}

export interface ActivityReplayCrossLink {
  kind: 'session' | 'approval' | 'execution' | 'audit' | 'memory' | 'trigger';
  label: string;
  value: string;
  href: string | null;
}

export interface ActivityReplayPayloadSlices {
  inputPreview: Record<string, unknown> | null;
  outputPreview: Record<string, unknown> | null;
  extraMetadata: Record<string, unknown> | null;
}

export function createEmptyLaneCounts(): Record<ActivityReplayLane, number> {
  return {
    trigger: 0,
    session: 0,
    tool: 0,
    approval: 0,
    memory: 0,
    audit: 0,
  };
}

export function isFailureFrame(
  frame: Pick<ActivityReplayFrame, 'status'>,
): boolean {
  return frame.status === 'error' || frame.status === 'blocked';
}

function parseTimestampMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Sorts frames chronologically ascending (oldest -> newest) for left-to-right
 * forensic filmstrip playback, using eventId as a deterministic tiebreaker.
 */
export function sortFramesChronologically(
  frames: ReadonlyArray<ActivityReplayFrame>,
): ActivityReplayFrame[] {
  return [...frames].sort((a, b) => {
    const diff = parseTimestampMs(a.occurredAt) - parseTimestampMs(b.occurredAt);
    if (diff !== 0) return diff;
    return a.eventId.localeCompare(b.eventId);
  });
}

/**
 * Merges incoming frames (e.g. older cursor pages) into existing frames,
 * deduplicating by `eventId` and preserving chronological ascending order.
 */
export function mergeReplayFrames(
  existing: ReadonlyArray<ActivityReplayFrame>,
  incoming: ReadonlyArray<ActivityReplayFrame>,
): ActivityReplayFrame[] {
  const map = new Map<string, ActivityReplayFrame>();
  for (const frame of existing) {
    map.set(frame.eventId, frame);
  }
  for (const frame of incoming) {
    map.set(frame.eventId, frame);
  }
  return sortFramesChronologically(Array.from(map.values()));
}

/**
 * Finds the next `error` or `blocked` frame index after `currentIndex`,
 * wrapping around to index 0 so repeated jumps cycle across all failures.
 */
export function findNextErrorIndex(
  frames: ReadonlyArray<ActivityReplayFrame>,
  currentIndex: number,
): number {
  if (frames.length === 0) return -1;
  const start =
    currentIndex >= 0 && currentIndex < frames.length ? currentIndex + 1 : 0;
  for (let i = start; i < frames.length; i += 1) {
    if (isFailureFrame(frames[i])) return i;
  }
  const wrapEnd = Math.min(start, frames.length);
  for (let i = 0; i < wrapEnd; i += 1) {
    if (isFailureFrame(frames[i])) return i;
  }
  return -1;
}

export function computeWindowRange(
  preset: ActivityReplayWindowPreset,
  nowMs = Date.now(),
): { from: string; to: string } {
  const days =
    preset === '24h' ? 1 : preset === '7d' ? 7 : preset === '30d' ? 30 : 14;
  const to = new Date(nowMs);
  const from = new Date(nowMs - days * 24 * 60 * 60 * 1000);
  return { from: from.toISOString(), to: to.toISOString() };
}

export function extractFrameLatencyMs(
  frame: ActivityReplayFrame,
): number | null {
  const meta = frame.metadata ?? {};
  const candidates = [meta.durationMs, meta.latencyMs, meta.elapsedMs];
  for (const raw of candidates) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      return raw;
    }
  }
  if (
    typeof meta.startedAt === 'string' &&
    typeof meta.finishedAt === 'string'
  ) {
    const start = Date.parse(meta.startedAt);
    const end = Date.parse(meta.finishedAt);
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      return end - start;
    }
  }
  if (
    typeof meta.endedAt === 'string' &&
    typeof frame.occurredAt === 'string'
  ) {
    const start = Date.parse(frame.occurredAt);
    const end = Date.parse(meta.endedAt);
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      return end - start;
    }
  }
  return null;
}

function asNonEmptyStr(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function matchesFrameFilters(
  frame: ActivityReplayFrame,
  activeLanes: ReadonlySet<ActivityReplayLane>,
  statusFilter: ActivityReplayStatusFilter,
  rawQuery: string,
): boolean {
  if (!activeLanes.has(frame.lane)) return false;

  if (statusFilter === 'issues') {
    if (!isFailureFrame(frame)) return false;
  } else if (statusFilter !== 'all' && frame.status !== statusFilter) {
    return false;
  }

  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;

  const meta = frame.metadata ?? {};
  const haystackParts: string[] = [
    frame.eventId,
    frame.lane,
    frame.status,
    frame.title,
    frame.summary,
    frame.entityId,
    frame.sessionId ?? '',
    frame.correlationId ?? '',
    asNonEmptyStr(meta.toolName) ?? '',
    asNonEmptyStr(meta.action) ?? '',
    asNonEmptyStr(meta.resource) ?? '',
    asNonEmptyStr(meta.approvalKey) ?? '',
    asNonEmptyStr(meta.triggerSource) ?? '',
    asNonEmptyStr(meta.rawStatus) ?? '',
    asNonEmptyStr(meta.username) ?? '',
    asNonEmptyStr(meta.skipReason) ?? '',
    asNonEmptyStr(meta.outcome) ?? '',
  ];

  if (Array.isArray(meta.tags)) {
    for (const tag of meta.tags) {
      if (typeof tag === 'string') haystackParts.push(tag);
    }
  }

  return haystackParts.join(' ').toLowerCase().includes(query);
}

const SENSITIVE_KEY_RE =
  /(pass(word|wd)?|secret|token|api[-_]?key|auth(orization)?|cookie|credential|private[-_]?key|access[-_]?key|refresh[-_]?key|session[-_]?key|bearer|signature)/i;

const SECRET_VALUE_PATTERNS: ReadonlyArray<RegExp> = [
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{12,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

export function redactStringForClientFallback(text: string): string {
  let out = text;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]');
  }
  return out;
}

export function redactValueForClientFallback(
  value: unknown,
  depth = 0,
): unknown {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactStringForClientFallback(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactValueForClientFallback(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactValueForClientFallback(val, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

const INPUT_KEYS_BY_LANE: Record<ActivityReplayLane, ReadonlySet<string>> = {
  trigger: new Set(['triggerId', 'triggerSource', 'input', 'args', 'params']),
  session: new Set([
    'kind',
    'triggerSource',
    'createdBy',
    'parentSessionId',
    'input',
    'prompt',
  ]),
  tool: new Set([
    'toolName',
    'tier',
    'stepId',
    'toolCallId',
    'approvalId',
    'input',
    'args',
    'argsPreview',
    'params',
  ]),
  approval: new Set([
    'approvalKey',
    'toolName',
    'scope',
    'requiredApprovers',
    'input',
    'argsPreview',
  ]),
  memory: new Set([
    'scope',
    'kind',
    'sensitivity',
    'sourceType',
    'sourceId',
    'sourceThreadId',
    'tags',
  ]),
  audit: new Set(['action', 'resource', 'resourceId', 'username', 'input']),
};

const OUTPUT_KEYS_BY_LANE: Record<ActivityReplayLane, ReadonlySet<string>> = {
  trigger: new Set([
    'rawStatus',
    'durationMs',
    'skipReason',
    'resultRef',
    'endedAt',
    'output',
    'error',
  ]),
  session: new Set([
    'rawStatus',
    'totalSteps',
    'totalToolCalls',
    'totalTokensIn',
    'totalTokensOut',
    'startedAt',
    'finishedAt',
    'output',
    'error',
  ]),
  tool: new Set([
    'rawStatus',
    'durationMs',
    'resultTruncated',
    'stateChangedAt',
    'output',
    'result',
    'error',
  ]),
  approval: new Set([
    'rawStatus',
    'cosignStatus',
    'decidedBy',
    'decidedAt',
    'consumedAt',
    'revokedBy',
    'revokedAt',
    'output',
  ]),
  memory: new Set([
    'rawStatus',
    'outcome',
    'importance',
    'accessCount',
    'vitality',
    'updatedAt',
    'output',
  ]),
  audit: new Set(['result', 'detail', 'output', 'error']),
};

export function sliceFrameMetadata(
  frame: ActivityReplayFrame,
): ActivityReplayPayloadSlices {
  const scrubbed = redactValueForClientFallback(frame.metadata ?? {}) as Record<
    string,
    unknown
  >;
  const inputKeys = INPUT_KEYS_BY_LANE[frame.lane];
  const outputKeys = OUTPUT_KEYS_BY_LANE[frame.lane];

  const inputObj: Record<string, unknown> = {};
  const outputObj: Record<string, unknown> = {};
  const extraObj: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(scrubbed)) {
    if (val === undefined || val === null) continue;
    if (inputKeys.has(key)) {
      inputObj[key] = val;
    } else if (outputKeys.has(key)) {
      outputObj[key] = val;
    } else {
      extraObj[key] = val;
    }
  }

  return {
    inputPreview: Object.keys(inputObj).length > 0 ? inputObj : null,
    outputPreview: Object.keys(outputObj).length > 0 ? outputObj : null,
    extraMetadata: Object.keys(extraObj).length > 0 ? extraObj : null,
  };
}

export function extractFrameCrossLinks(
  frame: ActivityReplayFrame,
  employeeId: string,
  copy: ActivityReplayCopy,
): ActivityReplayCrossLink[] {
  const links: ActivityReplayCrossLink[] = [];
  const seen = new Set<string>();
  const meta = frame.metadata ?? {};

  const pushLink = (link: ActivityReplayCrossLink) => {
    const key = `${link.kind}:${link.value}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push(link);
  };

  const sessionId =
    asNonEmptyStr(frame.sessionId) ??
    (frame.lane === 'session' ? asNonEmptyStr(frame.entityId) : null);
  if (sessionId) {
    pushLink({
      kind: 'session',
      label: copy.linkSession,
      value: sessionId,
      href: `/agent-sessions?sessionId=${encodeURIComponent(sessionId)}`,
    });
  }

  const approvalId =
    asNonEmptyStr(meta.approvalId) ??
    (frame.lane === 'approval' ? asNonEmptyStr(frame.entityId) : null);
  if (approvalId) {
    pushLink({
      kind: 'approval',
      label: copy.linkApproval,
      value: approvalId,
      href: `/inbox?approvalId=${encodeURIComponent(approvalId)}`,
    });
  }

  const executionId =
    asNonEmptyStr(meta.executionId) ??
    asNonEmptyStr(meta.resultRef);
  if (executionId && executionId !== sessionId) {
    pushLink({
      kind: 'execution',
      label: copy.linkExecution,
      value: executionId,
      href: `/executions?ref=${encodeURIComponent(executionId)}`,
    });
  }

  const triggerId =
    asNonEmptyStr(meta.triggerId) ??
    (frame.lane === 'trigger' ? asNonEmptyStr(frame.entityId) : null);
  if (triggerId) {
    pushLink({
      kind: 'trigger',
      label: copy.linkTrigger,
      value: triggerId,
      href: `/employees/${encodeURIComponent(employeeId)}?tab=usage`,
    });
  }

  if (frame.lane === 'memory') {
    const memId = asNonEmptyStr(frame.entityId);
    if (memId) {
      pushLink({
        kind: 'memory',
        label: copy.linkMemory,
        value: memId,
        href: `/employees/${encodeURIComponent(employeeId)}?tab=roleMemories`,
      });
    }
  }

  if (frame.lane === 'audit') {
    const auditId = asNonEmptyStr(frame.entityId);
    if (auditId) {
      pushLink({
        kind: 'audit',
        label: copy.linkAudit,
        value: auditId,
        href: '/audit',
      });
    }
  }

  return links;
}

export function buildClientFallbackExportDossier(params: {
  employeeId: string;
  employeeName?: string | null;
  from: string;
  to: string;
  format: ActivityReplayExportFormat;
  frames: ReadonlyArray<ActivityReplayFrame>;
}): ActivityReplayExportDossier {
  const generatedAt = new Date().toISOString();
  const stamp = generatedAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const shortEmp = params.employeeId.slice(0, 8) || 'employee';
  const ext = params.format === 'json' ? 'json' : 'md';
  const filename = `activity-replay-${shortEmp}-${stamp}-redacted.${ext}`;

  const scrubbedFrames = sortFramesChronologically(params.frames).map(
    (frame) => ({
      eventId: frame.eventId,
      lane: frame.lane,
      occurredAt: frame.occurredAt,
      status: frame.status,
      title: redactStringForClientFallback(frame.title),
      summary: redactStringForClientFallback(frame.summary),
      entityId: frame.entityId,
      ...(frame.sessionId ? { sessionId: frame.sessionId } : {}),
      ...(frame.correlationId ? { correlationId: frame.correlationId } : {}),
      metadata: redactValueForClientFallback(frame.metadata),
    }),
  );

  let content: string;
  if (params.format === 'json') {
    content = JSON.stringify(
      {
        employeeId: params.employeeId,
        employeeName: params.employeeName ?? null,
        from: params.from,
        to: params.to,
        scrubbed: true,
        source: 'client-redacted-fallback',
        generatedAt,
        frameCount: scrubbedFrames.length,
        frames: scrubbedFrames,
      },
      null,
      2,
    );
  } else {
    const lines: string[] = [
      '# Digital Employee Activity Audit Replay (Redacted Fallback)',
      '',
      `- Employee ID: \`${params.employeeId}\``,
      ...(params.employeeName ? [`- Employee Name: ${params.employeeName}`] : []),
      `- Window: \`${params.from}\` -> \`${params.to}\``,
      `- Frame Count: ${scrubbedFrames.length}`,
      `- Scrubbed: true`,
      `- Generated At: \`${generatedAt}\``,
      '',
      '## Chronological Events',
      '',
    ];
    for (const frame of scrubbedFrames) {
      lines.push(
        `### [${frame.occurredAt}] (${frame.lane.toUpperCase()} / ${frame.status.toUpperCase()}) ${frame.title}`,
      );
      lines.push(`- Event ID: \`${frame.eventId}\``);
      lines.push(`- Entity ID: \`${frame.entityId}\``);
      if (frame.sessionId) lines.push(`- Session ID: \`${frame.sessionId}\``);
      if (frame.correlationId) {
        lines.push(`- Correlation ID: \`${frame.correlationId}\``);
      }
      if (frame.summary) lines.push(`- Summary: ${frame.summary}`);
      lines.push('```json');
      lines.push(JSON.stringify(frame.metadata, null, 2));
      lines.push('```');
      lines.push('');
    }
    content = lines.join('\n');
  }

  return {
    employeeId: params.employeeId,
    filename,
    format: params.format,
    content,
    contentSha256: 'client-fallback-redacted',
    frameCount: scrubbedFrames.length,
    scrubbed: true,
    generatedAt,
  };
}

export const ACTIVITY_REPLAY_COPY = {
  zh: {
    title: '跨实体活动审计回放',
    subtitle: '按时间轴关联触发、会话、工具执行、审批策略、记忆与审计事件，支持逐帧回放与脱敏取证导出',
    window24h: '近 24 小时',
    window7d: '近 7 天',
    window14d: '近 14 天',
    window30d: '近 30 天',
    refreshBtn: '刷新',
    exportJsonBtn: '导出 JSON',
    exportMdBtn: '导出 Markdown',
    exportSuccess: (filename: string, count: number) =>
      `已导出脱敏取证包 ${filename}（${count} 条事件）`,
    exportFallbackNotice: (filename: string) =>
      `服务端导出暂不可用，已下载前端脱敏兜底档案 ${filename}`,
    exportChecksumLabel: '脱敏校验',
    scrubbedBadge: '已脱敏',
    loadFail: '加载活动回放时间轴失败',
    degradedTitle: '部分活动泳道已降级',
    degradedDesc: (lanes: string) =>
      `以下数据源表暂不可用，其余泳道正常回放：${lanes}`,
    laneLabels: {
      trigger: '触发与调度',
      session: '会话 / 对话',
      tool: '工具与执行',
      approval: '审批 / 策略',
      memory: '记忆与知识',
      audit: '审计 / 异常',
    } as Record<ActivityReplayLane, string>,
    statusLabels: {
      ok: '正常',
      warn: '告警',
      error: '失败',
      blocked: '阻断',
    } as Record<ActivityReplayFrameStatus, string>,
    filterAllLanes: '全部泳道',
    statusFilterAll: '全部状态',
    statusFilterIssues: '异常/阻断',
    searchPlaceholder: '搜索标题、摘要、工具名、关联 ID 或实体 ID',
    searchAriaLabel: '搜索活动回放事件',
    playBtn: '播放',
    pauseBtn: '暂停',
    prevBtn: '上一帧',
    nextBtn: '下一帧',
    speedLabel: '倍速',
    jumpNextErrorBtn: '跳转下一异常',
    noErrorsInRange: '当前筛选范围无失败或阻断事件',
    scrubberAriaLabel: '活动回放时间轴进度条',
    framePosition: (index: number, total: number) =>
      `第 ${index} / ${total} 帧`,
    issuesCountBadge: (count: number) => `${count} 处异常`,
    shortcutsHint: '快捷键：←/→ 切帧 · Space 播放/暂停 · Shift+E 下一异常',
    swimlaneHeading: '多泳道取证胶片轨',
    chronologicalHint: '按时间正序回放（左旧右新）',
    streamHeading: '时间序事件流',
    loadOlderBtn: '加载更早事件',
    loadingOlderBtn: '加载中…',
    inspectorHeading: '帧详情检视器',
    inspectorEmpty: '选择时间轴中的任意事件以检视脱敏上下文与关联链路',
    fieldEventId: '事件 ID',
    fieldEntityId: '实体 ID',
    fieldSessionId: '会话 ID',
    fieldCorrelationId: '关联 ID',
    fieldOccurredAt: '发生时间',
    fieldLatency: '耗时',
    fieldCrossLinks: '跨实体跳转',
    fieldSummary: '脱敏摘要',
    fieldInputPreview: '脱敏输入 / 上下文预览',
    fieldOutputPreview: '脱敏输出 / 裁决结果',
    fieldExtraMeta: '其他脱敏元数据',
    noPreviewData: '无额外结构化字段',
    linkSession: '会话',
    linkApproval: '审批单',
    linkExecution: '执行记录',
    linkTrigger: '触发记录',
    linkMemory: '角色记忆',
    linkAudit: '审计日志',
    emptyTitle: '当前时间窗口内暂无活动事件',
    emptyDesc: '可切换更长时间范围，或待该数字员工产生会话、工具调用与审批活动后再回放',
    emptyFilteredTitle: '没有匹配当前筛选条件的事件',
    emptyFilteredDesc: '请放宽泳道、状态筛选或清空搜索词',
    resetFiltersBtn: '重置筛选',
    totalEventsMetric: (shown: number, total: number) =>
      shown === total ? `共 ${total} 条事件` : `显示 ${shown} / ${total} 条事件`,
  },
  en: {
    title: 'Cross-Entity Activity Audit Replay',
    subtitle:
      'Correlate triggers, sessions, tool executions, policy approvals, memory updates, and audit events on one scrubbable forensic filmstrip',
    window24h: '24h',
    window7d: '7d',
    window14d: '14d',
    window30d: '30d',
    refreshBtn: 'Refresh',
    exportJsonBtn: 'Export JSON',
    exportMdBtn: 'Export Markdown',
    exportSuccess: (filename: string, count: number) =>
      `Exported redacted dossier ${filename} (${count} events)`,
    exportFallbackNotice: (filename: string) =>
      `Server export unavailable; downloaded client-redacted fallback ${filename}`,
    exportChecksumLabel: 'Verified',
    scrubbedBadge: 'Redacted',
    loadFail: 'Failed to load activity audit replay timeline',
    degradedTitle: 'Some activity lanes degraded',
    degradedDesc: (lanes: string) =>
      `The following lane tables are unavailable; remaining lanes are shown: ${lanes}`,
    laneLabels: {
      trigger: 'Trigger / Schedule',
      session: 'Session / Conversation',
      tool: 'Tool & Execution',
      approval: 'Approval / Policy',
      memory: 'Memory & Knowledge',
      audit: 'Audit / Error',
    } as Record<ActivityReplayLane, string>,
    statusLabels: {
      ok: 'OK',
      warn: 'Warn',
      error: 'Error',
      blocked: 'Blocked',
    } as Record<ActivityReplayFrameStatus, string>,
    filterAllLanes: 'All lanes',
    statusFilterAll: 'All',
    statusFilterIssues: 'Errors / Blocked',
    searchPlaceholder: 'Search title, summary, tool, correlation ID, or entity ID',
    searchAriaLabel: 'Search activity replay events',
    playBtn: 'Play',
    pauseBtn: 'Pause',
    prevBtn: 'Previous event',
    nextBtn: 'Next event',
    speedLabel: 'Speed',
    jumpNextErrorBtn: 'Jump to Next Error',
    noErrorsInRange: 'No failed or blocked events in the current filter',
    scrubberAriaLabel: 'Activity replay timeline scrubber',
    framePosition: (index: number, total: number) =>
      `Event ${index} of ${total}`,
    issuesCountBadge: (count: number) => `${count} issues`,
    shortcutsHint: 'Keys: Left/Right step · Space play/pause · Shift+E next error',
    swimlaneHeading: 'Multi-Lane Forensic Filmstrip',
    chronologicalHint: 'Chronological playback (oldest to newest)',
    streamHeading: 'Chronological Event Stream',
    loadOlderBtn: 'Load Older Events',
    loadingOlderBtn: 'Loading...',
    inspectorHeading: 'Event Inspector',
    inspectorEmpty:
      'Select any event on the filmstrip to inspect redacted payloads and cross-entity links',
    fieldEventId: 'Event ID',
    fieldEntityId: 'Entity ID',
    fieldSessionId: 'Session ID',
    fieldCorrelationId: 'Correlation ID',
    fieldOccurredAt: 'Timestamp',
    fieldLatency: 'Latency',
    fieldCrossLinks: 'Cross-Entity Links',
    fieldSummary: 'Redacted Summary',
    fieldInputPreview: 'Redacted Input / Context',
    fieldOutputPreview: 'Redacted Output / Decision',
    fieldExtraMeta: 'Additional Redacted Metadata',
    noPreviewData: 'No structured fields recorded',
    linkSession: 'Session',
    linkApproval: 'Approval',
    linkExecution: 'Execution',
    linkTrigger: 'Trigger',
    linkMemory: 'Memory',
    linkAudit: 'Audit Log',
    emptyTitle: 'No activity events in this time window',
    emptyDesc:
      'Expand the time window or wait for this digital employee to record sessions, tool calls, or policy events',
    emptyFilteredTitle: 'No events match your active filters',
    emptyFilteredDesc: 'Relax lane or status filters or clear the search query',
    resetFiltersBtn: 'Reset Filters',
    totalEventsMetric: (shown: number, total: number) =>
      shown === total
        ? `${total} events`
        : `Showing ${shown} of ${total} events`,
  },
} as const;

export type ActivityReplayCopy =
  | (typeof ACTIVITY_REPLAY_COPY)['zh']
  | (typeof ACTIVITY_REPLAY_COPY)['en'];
