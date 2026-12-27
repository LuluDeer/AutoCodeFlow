// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1661 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * INNOV-9 · 桌面端极速自然语言意图路由引擎（Desktop Natural-Language Intent Router）。
 *
 * 定位：在桌面端命令栏（Command Center）提供零 Token、零网络请求、纯本地毫秒级的
 * 中/英自然语言意图识别与结构化参数提取，覆盖 16 类真实研发/运维自动化、SOP、数字员工、
 * 高危审批、运行简报、值班交接、全局急停与本地工作台意图；无命中时返回
 * `fallbackToDigitalEmployee` 建议，将原话直接路由给数字员工对话。
 *
 * 设计约束：
 *   1. 纯函数、零外部依赖、零网络调用、可由 Vite 渲染层与裸 Node ESM 自检直接加载；
 *   2. 严格词边界匹配英文词元 + 轻量词形还原，避免 `approval` 误命中 `app` 或 `login` 误命中 `log`；
 *   3. 主信号（strongPhrases / comboSignals）与加分信号（boostSignals）严格分层，
 *      通用动词或单字绝不会单独触发误匹配；
 *   4. 高危/状态变更动作（全局急停、停止/重启/卸载本地服务、发布 SOP、故障应急剧本）
 *      一律强制标注 `requiresConfirmation: true`；
 *   5. 严禁 OA 场景（请假/报销/考勤/薪资等）误入工程运维审批路由。
 */

export type DesktopTabTarget =
  | 'workbench'
  | 'status'
  | 'logs'
  | 'history'
  | 'apps'
  | 'console'
  | 'config'
  | 'employee';

export type ConcreteIntentId =
  | 'query_failed_executions'
  | 'emergency_kill_switch'
  | 'open_pending_approvals'
  | 'generate_shift_handover'
  | 'check_system_health'
  | 'compare_executions'
  | 'view_ops_briefing'
  | 'manage_sop_workflows'
  | 'open_digital_employee'
  | 'open_local_workbench'
  | 'search_executor_logs'
  | 'manage_local_apps'
  | 'run_workstation_playbook'
  | 'configure_models_and_mcp'
  | 'inspect_connected_devices'
  | 'browse_execution_history';

export type FallbackIntentId = 'fallbackToDigitalEmployee';

export type IntentId = ConcreteIntentId | FallbackIntentId;

export type IntentActionKind =
  | 'navigate'
  | 'query'
  | 'action'
  | 'dangerous-action'
  | 'playbook'
  | 'fallback';

export type IntentLocale = 'zh' | 'en';

export type IntentParamValue = string | number | boolean | readonly string[];

export type ExtractedIntentParams = Record<string, IntentParamValue>;

export interface TimeRangeParams {
  readonly timeRange: string;
  readonly windowHours: number;
}

export interface NormalizedQuery {
  readonly raw: string;
  readonly cleaned: string;
  readonly lower: string;
  readonly compact: string;
  readonly locale: IntentLocale;
  readonly enTokens: readonly string[];
  readonly enTokenSet: ReadonlySet<string>;
  readonly enStemSet: ReadonlySet<string>;
  readonly enRawPhraseText: string;
  readonly enStemPhraseText: string;
}

export interface IntentMatch {
  readonly intentId: IntentId;
  readonly confidence: number;
  readonly titleZh: string;
  readonly titleEn: string;
  readonly descriptionZh: string;
  readonly descriptionEn: string;
  readonly targetRoute: string;
  readonly targetTab: DesktopTabTarget;
  readonly actionKind: IntentActionKind;
  readonly extractedParams: ExtractedIntentParams;
  readonly requiresConfirmation: boolean;
  readonly fallbackToDigitalEmployee: boolean;
  readonly matchedSignals: readonly string[];
}

export interface RouteIntentOptions {
  /** 返回最大条数，默认 3，合法范围 [1, 5]。 */
  readonly maxResults?: number;
  /** 命中最低置信度阈值，默认 0.38，合法范围 [0.1, 0.95]。 */
  readonly minConfidence?: number;
}

export interface IntentCatalogEntry {
  readonly intentId: ConcreteIntentId;
  readonly titleZh: string;
  readonly titleEn: string;
  readonly descriptionZh: string;
  readonly descriptionEn: string;
  readonly defaultRoute: string;
  readonly targetTab: DesktopTabTarget;
  readonly defaultActionKind: Exclude<IntentActionKind, 'fallback'>;
  readonly defaultRequiresConfirmation: boolean;
}

export const FALLBACK_INTENT_ID: FallbackIntentId = 'fallbackToDigitalEmployee';
export const DEFAULT_MAX_RESULTS = 3;
export const MAX_ALLOWED_RESULTS = 5;
export const DEFAULT_MIN_CONFIDENCE = 0.38;
export const MAX_QUERY_LENGTH = 512;

const MAX_EXTRACTED_EXECUTION_IDS = 5;
const FALLBACK_CONFIDENCE = 0.2;

// ── 1. 文本规范化与英文词形还原 ────────────────────────────────────────────────

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]+/g;
const WHITESPACE_RE = /\s+/g;
const FULLWIDTH_ASCII_RE = /[\uff01-\uff5e]/g;
const EN_WORD_RE = /[a-z0-9]+/g;

const EN_STEM_MAP: Readonly<Record<string, string>> = {
  // 名词复数与高频变形
  approvals: 'approval',
  approved: 'approve',
  approving: 'approve',
  executions: 'execution',
  executed: 'execute',
  executing: 'execute',
  tasks: 'task',
  jobs: 'job',
  runs: 'run',
  running: 'run',
  agents: 'agent',
  employees: 'employee',
  sessions: 'session',
  logs: 'log',
  logging: 'log',
  errors: 'error',
  failures: 'failure',
  failed: 'fail',
  failing: 'fail',
  crashes: 'crash',
  crashed: 'crash',
  crashing: 'crash',
  timeouts: 'timeout',
  apps: 'app',
  applications: 'app',
  services: 'service',
  deployments: 'deployment',
  deployed: 'deploy',
  deploying: 'deploy',
  releases: 'release',
  released: 'release',
  sops: 'sop',
  workflows: 'workflow',
  playbooks: 'playbook',
  briefings: 'briefing',
  summaries: 'summary',
  reports: 'report',
  handovers: 'handover',
  handoffs: 'handoff',
  devices: 'device',
  nodes: 'node',
  executors: 'executor',
  capabilities: 'capability',
  models: 'model',
  providers: 'provider',
  plugins: 'plugin',
  skills: 'skill',
  hooks: 'hook',
  commands: 'command',
  shortcuts: 'shortcut',
  hotkeys: 'hotkey',
  keybindings: 'keybinding',
  settings: 'setting',
  preferences: 'preference',
  configs: 'config',
  configurations: 'config',
  configurationset: 'config',
  memories: 'memory',
  archives: 'archive',
  archived: 'archive',
  alerts: 'alert',
  metrics: 'metric',
  diagnostics: 'diagnostic',
  // 动词时态
  paused: 'pause',
  pausing: 'pause',
  stopped: 'stop',
  stopping: 'stop',
  halted: 'halt',
  halting: 'halt',
  suspended: 'suspend',
  suspending: 'suspend',
  frozen: 'freeze',
  freezing: 'freeze',
  aborted: 'abort',
  aborting: 'abort',
  resumed: 'resume',
  resuming: 'resume',
  unpaused: 'unpause',
  compared: 'compare',
  comparing: 'compare',
  comparison: 'compare',
  diffing: 'diff',
  diffs: 'diff',
  checked: 'check',
  checking: 'check',
  inspected: 'inspect',
  inspecting: 'inspect',
  generated: 'generate',
  generating: 'generate',
  created: 'create',
  creating: 'create',
  exported: 'export',
  exporting: 'export',
  opened: 'open',
  opening: 'open',
  showing: 'show',
  listed: 'list',
  listing: 'list',
  viewing: 'view',
  searched: 'search',
  searching: 'search',
  tailing: 'tail',
  streaming: 'stream',
  following: 'follow',
  restarted: 'restart',
  restarting: 'restart',
  reloaded: 'reload',
  reloading: 'reload',
  started: 'start',
  starting: 'start',
  launched: 'launch',
  launching: 'launch',
  uninstalled: 'uninstall',
  uninstalling: 'uninstall',
  validated: 'validate',
  validating: 'validate',
  verified: 'verify',
  verifying: 'verify',
  published: 'publish',
  publishing: 'publish',
  assigned: 'assign',
  assigning: 'assign',
  dispatched: 'dispatch',
  dispatching: 'dispatch',
  configured: 'configure',
  configuring: 'configure',
  switched: 'switch',
  switching: 'switch',
  toggled: 'toggle',
  toggling: 'toggle',
  // 领域别名归一
  handoff: 'handover',
  oncall: 'oncall',
  incidents: 'incident',
  reimbursements: 'reimbursement',
  expenses: 'expense',
  vacations: 'vacation',
  leaves: 'leave',
};

const KEEP_TRAILING_S = new Set([
  'status',
  'ops',
  'logs',
  'apps',
  'sops',
  'focus',
  'alias',
  'tls',
  'https',
  'dns',
  'k8s',
  'redis',
  'postgres',
  'prometheus',
  'process',
  'access',
  'success',
  'progress',
  'this',
  'previous',
]);

function stemEnToken(token: string): string {
  const mapped = EN_STEM_MAP[token];
  if (mapped) return mapped;
  if (
    token.length >= 4 &&
    token.endsWith('s') &&
    !token.endsWith('ss') &&
    !token.endsWith('us') &&
    !token.endsWith('is') &&
    !KEEP_TRAILING_S.has(token)
  ) {
    return token.slice(0, -1);
  }
  return token;
}

function toHalfWidthAscii(text: string): string {
  return text
    .replace(/\u3000/g, ' ')
    .replace(FULLWIDTH_ASCII_RE, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

export function detectQueryLocale(text: string): IntentLocale {
  return CJK_CHAR_RE.test(text) ? 'zh' : 'en';
}

export function normalizeIntentQuery(raw: string): NormalizedQuery {
  const safeRaw = typeof raw === 'string' ? raw : '';
  const stripped = safeRaw
    .replace(CONTROL_CHAR_RE, ' ')
    .replace(WHITESPACE_RE, ' ')
    .trim()
    .slice(0, MAX_QUERY_LENGTH);

  const halfWidth = toHalfWidthAscii(stripped);
  // 兼容命令中心 `>` 操作前缀（例如 `> 紧急暂停所有任务`），但保留 `#1234` 执行编号。
  const cleaned = halfWidth.startsWith('>') ? halfWidth.slice(1).trim() : halfWidth;
  const lower = cleaned.toLowerCase();
  const compact = lower.replace(/[\s\-_/.,;:!?，。；：！？、（）()[\]【】"'`“”‘’]+/g, '');
  const locale = detectQueryLocale(cleaned);

  const rawMatches = lower.match(EN_WORD_RE) ?? [];
  const stemmed = rawMatches.map(stemEnToken);

  return {
    raw: stripped,
    cleaned,
    lower,
    compact,
    locale,
    enTokens: rawMatches,
    enTokenSet: new Set(rawMatches),
    enStemSet: new Set(stemmed),
    enRawPhraseText: rawMatches.length > 0 ? ` ${rawMatches.join(' ')} ` : ' ',
    enStemPhraseText: stemmed.length > 0 ? ` ${stemmed.join(' ')} ` : ' ',
  };
}

// ── 2. 通用实体与参数抽取器 ────────────────────────────────────────────────────

const ZH_SMALL_NUMBERS: Readonly<Record<string, number>> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  十二: 12,
  二十四: 24,
};

function parseSmallNumber(raw: string): number | null {
  if (/^\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return ZH_SMALL_NUMBERS[raw] ?? null;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

const ZH_HOURS_RE =
  /(?:最近|近|过去|前)?\s*(\d{1,3}|二十四|十二|[一二两三四五六七八九十])\s*个?小时(?:内|以内)?/;
const EN_HOURS_RE =
  /(?:(?:last|past|recent)\s+(\d{1,3})\s*(?:hours?|hrs?|h)\b|\b(\d{1,3})\s*(?:hours?|hrs?)\b|\b(\d{1,3})h\b)/i;
const ZH_DAYS_RE =
  /(?:最近|近|过去|前)?\s*(\d{1,2}|[一二两三四五六七])\s*天(?:内|以内)?/;
const EN_DAYS_RE =
  /(?:(?:last|past|recent)\s+(\d{1,2})\s*(?:days?|d)\b|\b(\d{1,2})\s*days?\b|\b(\d{1,2})d\b)/i;

export function extractTimeRangeParams(text: string): TimeRangeParams | null {
  const normalized = toHalfWidthAscii(String(text ?? '')).toLowerCase();
  if (!normalized.trim()) return null;

  // 1) 明确小时数优先（例如「今天最近6小时」→ 6h）
  const zhHours = ZH_HOURS_RE.exec(normalized);
  if (zhHours?.[1]) {
    const n = parseSmallNumber(zhHours[1]);
    if (n !== null) {
      const clamped = clampInt(n, 1, 168);
      return { timeRange: `last_${clamped}h`, windowHours: clamped };
    }
  }
  const enHours = EN_HOURS_RE.exec(normalized);
  const enHoursRaw = enHours?.[1] ?? enHours?.[2] ?? enHours?.[3];
  if (enHoursRaw) {
    const n = parseSmallNumber(enHoursRaw);
    if (n !== null) {
      const clamped = clampInt(n, 1, 168);
      return { timeRange: `last_${clamped}h`, windowHours: clamped };
    }
  }

  // 2) 明确天数
  const zhDays = ZH_DAYS_RE.exec(normalized);
  if (zhDays?.[1]) {
    const n = parseSmallNumber(zhDays[1]);
    if (n !== null) {
      const clampedDays = clampInt(n, 1, 7);
      return { timeRange: `last_${clampedDays}d`, windowHours: clampedDays * 24 };
    }
  }
  const enDays = EN_DAYS_RE.exec(normalized);
  const enDaysRaw = enDays?.[1] ?? enDays?.[2] ?? enDays?.[3];
  if (enDaysRaw) {
    const n = parseSmallNumber(enDaysRaw);
    if (n !== null) {
      const clampedDays = clampInt(n, 1, 7);
      return { timeRange: `last_${clampedDays}d`, windowHours: clampedDays * 24 };
    }
  }

  // 3) 语义时间词（昨晚优先于昨天）
  if (
    normalized.includes('昨晚') ||
    normalized.includes('昨天晚上') ||
    normalized.includes('昨夜') ||
    normalized.includes('夜班') ||
    /\blast\s+night\b/.test(normalized) ||
    /\bovernight\b/.test(normalized)
  ) {
    return { timeRange: 'last_night', windowHours: 12 };
  }
  if (
    normalized.includes('刚才') ||
    normalized.includes('刚刚') ||
    /\bjust\s+now\b/.test(normalized) ||
    /\b(?:last|past)\s+hour\b/.test(normalized)
  ) {
    return { timeRange: 'last_1h', windowHours: 1 };
  }
  if (
    normalized.includes('今天') ||
    normalized.includes('今日') ||
    normalized.includes('当天') ||
    normalized.includes('日报') ||
    /\btoday\b/.test(normalized) ||
    /\bdaily\b/.test(normalized)
  ) {
    return { timeRange: 'today', windowHours: 24 };
  }
  if (
    normalized.includes('昨天') ||
    normalized.includes('昨日') ||
    /\byesterday\b/.test(normalized)
  ) {
    return { timeRange: 'yesterday', windowHours: 24 };
  }
  if (
    normalized.includes('本周') ||
    normalized.includes('这周') ||
    normalized.includes('近一周') ||
    normalized.includes('过去一周') ||
    normalized.includes('周报') ||
    /\b(?:this|last|past)\s+week\b/.test(normalized) ||
    /\bweekly\b/.test(normalized)
  ) {
    return { timeRange: 'this_week', windowHours: 168 };
  }
  if (
    normalized.includes('最近') ||
    normalized.includes('近期') ||
    /\brecent(?:ly)?\b/.test(normalized) ||
    /\blatest\b/.test(normalized)
  ) {
    return { timeRange: 'recent', windowHours: 24 };
  }
  return null;
}

const PREFIXED_EXEC_ID_RE =
  /\b(?:(?:exec|run|task|job)[-_][a-z0-9][a-z0-9_-]{0,47}|(?:exec|run|task|job)\d{1,12})\b/gi;
const HASH_EXEC_ID_RE = /(?:^|[\s,，(（])#(\d{1,12})\b/g;
const UUID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

export function extractExecutionIds(text: string): string[] {
  const source = toHalfWidthAscii(String(text ?? ''));
  if (!source.trim()) return [];
  const found: string[] = [];
  const seen = new Set<string>();

  const pushId = (id: string): void => {
    const key = id.toLowerCase();
    if (!id || seen.has(key) || found.length >= MAX_EXTRACTED_EXECUTION_IDS) return;
    seen.add(key);
    found.push(id);
  };

  for (const match of source.matchAll(UUID_RE)) {
    pushId(match[0]);
  }
  for (const match of source.matchAll(PREFIXED_EXEC_ID_RE)) {
    pushId(match[0]);
  }
  for (const match of source.matchAll(HASH_EXEC_ID_RE)) {
    if (match[1]) pushId(`#${match[1]}`);
  }
  return found;
}

const LIMIT_ZH_RE = /(?:最近|前|最多|查|看)\s*(\d{1,3})\s*(?:条|个|次)/;
const LIMIT_EN_RE = /\b(?:top|last|latest|limit)\s+(\d{1,3})\b/i;

function extractLimitParam(text: string): number | null {
  const normalized = toHalfWidthAscii(text);
  const zh = LIMIT_ZH_RE.exec(normalized);
  if (zh?.[1]) {
    const n = Number.parseInt(zh[1], 10);
    if (Number.isFinite(n) && n > 0) return clampInt(n, 1, 100);
  }
  const en = LIMIT_EN_RE.exec(normalized);
  if (en?.[1]) {
    const n = Number.parseInt(en[1], 10);
    if (Number.isFinite(n) && n > 0) return clampInt(n, 1, 100);
  }
  return null;
}

const COMPARE_COUNT_ZH_RE = /(?:对比|比较)\s*([两二三四五]|\d)\s*(?:次|个)/;
const COMPARE_COUNT_EN_RE = /\b(?:compare|diff)\s+(two|three|four|five|[2-5])\b/i;
const EN_WORD_COUNT: Readonly<Record<string, number>> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
};

function extractCompareCount(text: string, executionIds: readonly string[]): number {
  if (executionIds.length >= 2) return Math.min(MAX_EXTRACTED_EXECUTION_IDS, executionIds.length);
  const normalized = toHalfWidthAscii(text).toLowerCase();
  const zh = COMPARE_COUNT_ZH_RE.exec(normalized);
  if (zh?.[1]) {
    const n = parseSmallNumber(zh[1]);
    if (n !== null && n >= 2) return clampInt(n, 2, MAX_EXTRACTED_EXECUTION_IDS);
  }
  const en = COMPARE_COUNT_EN_RE.exec(normalized);
  if (en?.[1]) {
    const n = EN_WORD_COUNT[en[1]] ?? parseSmallNumber(en[1]);
    if (n !== null && n >= 2) return clampInt(n, 2, MAX_EXTRACTED_EXECUTION_IDS);
  }
  return 2;
}

const QUOTED_SEARCH_RE = /["'「『“]([^"'」』”\n]{1,64})["'」』”]/;
const KNOWN_LOG_TOKENS_RE =
  /\b(OOM|OOMKilled|CrashLoopBackOff|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|SIGKILL|SIGTERM|502|503|504|timeout|panic|exception)\b/i;
const EXPLICIT_FOR_TERM_RE = /\b(?:for|containing|matching)\s+([a-z0-9._:-]{2,48})\b/i;
const ZH_SEARCH_TERM_RE = /(?:里|中|包含|关键词)\s*(?:的)?\s*([A-Za-z0-9._:-]{2,48})/;

function extractLogSearchTerm(text: string): string | null {
  const quoted = QUOTED_SEARCH_RE.exec(text);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  const known = KNOWN_LOG_TOKENS_RE.exec(text);
  if (known?.[1]) return known[1];
  const zhTerm = ZH_SEARCH_TERM_RE.exec(text);
  if (zhTerm?.[1]) return zhTerm[1];
  const enTerm = EXPLICIT_FOR_TERM_RE.exec(text);
  if (enTerm?.[1]) return enTerm[1];
  return null;
}

// ── 3. 信号匹配原语与 OA 隔离守卫 ──────────────────────────────────────────────

interface TermGroup {
  readonly zh?: readonly string[];
  readonly en?: readonly string[];
}

interface SignalPhrase {
  readonly tag: string;
  readonly zh?: readonly string[];
  readonly en?: readonly string[];
  readonly weight: number;
}

interface ComboSignal {
  readonly tag: string;
  readonly anyA: TermGroup;
  readonly anyB: TermGroup;
  readonly anyC?: TermGroup;
  readonly weight: number;
}

function matchesEnTerm(q: NormalizedQuery, rawTerm: string): boolean {
  const term = rawTerm.toLowerCase().trim();
  if (!term) return false;
  if (!term.includes(' ')) {
    const stemmed = stemEnToken(term);
    return q.enTokenSet.has(term) || q.enStemSet.has(stemmed);
  }
  const words = term.split(/\s+/);
  const rawNeedle = ` ${words.join(' ')} `;
  if (q.enRawPhraseText.includes(rawNeedle)) return true;
  const stemNeedle = ` ${words.map(stemEnToken).join(' ')} `;
  if (q.enStemPhraseText.includes(stemNeedle)) return true;
  const compactTerm = words.join('');
  if (compactTerm.length >= 7 && q.compact.includes(compactTerm)) return true;
  return false;
}

function matchesTermGroup(q: NormalizedQuery, group: TermGroup): boolean {
  if (group.zh) {
    for (const term of group.zh) {
      if (q.lower.includes(term) || q.compact.includes(term)) return true;
    }
  }
  if (group.en) {
    for (const term of group.en) {
      if (matchesEnTerm(q, term)) return true;
    }
  }
  return false;
}

/**
 * 严禁 OA 场景误入工程自动化路由（如「请假审批」「报销审批」「考勤打卡」等）。
 * 命中后对易冲突的工程意图施加高额惩罚，避免产生 OA 误导推荐。
 */
const OA_EXCLUSION_GROUP: TermGroup = {
  zh: [
    '请假',
    '年假',
    '病假',
    '事假',
    '调休',
    '报销',
    '差旅',
    '考勤',
    '打卡',
    '薪资',
    '工资',
    '绩效考核',
    '入职审批',
    '离职审批',
    '加班费',
    '用章',
    '合同盖章',
    'oa',
  ],
  en: [
    'pto',
    'vacation',
    'sick leave',
    'annual leave',
    'reimbursement',
    'expense report',
    'expense claim',
    'payroll',
    'salary',
    'timesheet',
    'attendance',
    'hr approval',
    'leave request',
    'travel request',
  ],
};

// ── 4. 16 类真实桌面端与控制面自动化意图规则定义 ──────────────────────────────

interface IntentEvalContext {
  readonly q: NormalizedQuery;
  readonly timeRange: TimeRangeParams | null;
  readonly executionIds: readonly string[];
  readonly limit: number | null;
  readonly isOaQuery: boolean;
}

interface IntentRuleResolution {
  readonly targetRoute?: string;
  readonly actionKind?: Exclude<IntentActionKind, 'fallback'>;
  readonly requiresConfirmation?: boolean;
  readonly titleZh?: string;
  readonly titleEn?: string;
  readonly extractedParams: ExtractedIntentParams;
  /** 可选结构化主信号加分（例如检测到 2 个执行 ID 时直接强化对比意图）。 */
  readonly extraPrimaryScore?: number;
  /** 可选额外加分信号（仅在主信号命中时生效）。 */
  readonly extraBoostScore?: number;
  /** 可选额外惩罚分数。 */
  readonly extraPenaltyScore?: number;
  readonly extraSignals?: readonly string[];
}

interface IntentRule {
  readonly intentId: ConcreteIntentId;
  readonly priority: number;
  readonly titleZh: string;
  readonly titleEn: string;
  readonly descriptionZh: string;
  readonly descriptionEn: string;
  readonly defaultRoute: string;
  readonly targetTab: DesktopTabTarget;
  readonly defaultActionKind: Exclude<IntentActionKind, 'fallback'>;
  readonly defaultRequiresConfirmation: boolean;
  readonly blockOa?: boolean;
  readonly strongPhrases: readonly SignalPhrase[];
  readonly comboSignals: readonly ComboSignal[];
  readonly boostSignals: readonly SignalPhrase[];
  readonly negativeSignals?: readonly SignalPhrase[];
  readonly resolve: (ctx: IntentEvalContext) => IntentRuleResolution;
}

function snapHandoverWindowHours(rawHours: number | null, text: string): 8 | 12 | 24 {
  if (rawHours !== null) {
    if (rawHours <= 8) return 8;
    if (rawHours <= 12) return 12;
    return 24;
  }
  const lower = text.toLowerCase();
  if (lower.includes('夜班') || lower.includes('昨晚') || /\bnight\b|\bovernight\b/.test(lower)) {
    return 12;
  }
  if (lower.includes('今天') || lower.includes('今日') || lower.includes('全天') || /\btoday\b|\bdaily\b/.test(lower)) {
    return 24;
  }
  return 8;
}

type SettingsViewId =
  | 'general'
  | 'appearance'
  | 'shortcuts'
  | 'models'
  | 'agent'
  | 'mcp'
  | 'plugins'
  | 'skills'
  | 'commands'
  | 'hooks'
  | 'connection'
  | 'system';

function resolveSettingsView(q: NormalizedQuery): { view: SettingsViewId; theme?: 'dark' | 'light' | 'system' } {
  if (matchesTermGroup(q, { zh: ['mcp', '工具服务'], en: ['mcp', 'tool server'] })) {
    return { view: 'mcp' };
  }
  if (matchesTermGroup(q, { zh: ['大模型', '模型', '供应商', '密钥'], en: ['model', 'llm', 'provider', 'api key', 'apikey'] })) {
    return { view: 'models' };
  }
  if (matchesTermGroup(q, { zh: ['快捷键', '热键'], en: ['shortcut', 'hotkey', 'keybinding'] })) {
    return { view: 'shortcuts' };
  }
  if (matchesTermGroup(q, { zh: ['深色', '暗黑', '夜间'], en: ['dark', 'dark mode', 'dark theme'] })) {
    return { view: 'appearance', theme: 'dark' };
  }
  if (matchesTermGroup(q, { zh: ['浅色', '亮色', '日间'], en: ['light', 'light mode', 'light theme'] })) {
    return { view: 'appearance', theme: 'light' };
  }
  if (matchesTermGroup(q, { zh: ['主题', '外观'], en: ['theme', 'appearance'] })) {
    return { view: 'appearance' };
  }
  if (matchesTermGroup(q, { zh: ['插件'], en: ['plugin'] })) {
    return { view: 'plugins' };
  }
  if (matchesTermGroup(q, { zh: ['技能'], en: ['skill'] })) {
    return { view: 'skills' };
  }
  if (matchesTermGroup(q, { zh: ['钩子'], en: ['hook'] })) {
    return { view: 'hooks' };
  }
  if (matchesTermGroup(q, { zh: ['斜杠命令', '命令模板'], en: ['slash command', 'command template'] })) {
    return { view: 'commands' };
  }
  if (matchesTermGroup(q, { zh: ['中台地址', '连接设置', '服务器地址', '代理'], en: ['connection', 'endpoint', 'proxy', 'server url'] })) {
    return { view: 'connection' };
  }
  if (matchesTermGroup(q, { zh: ['本地代理', 'agent设置', '执行代理'], en: ['local agent', 'agent config', 'agent setting'] })) {
    return { view: 'agent' };
  }
  if (matchesTermGroup(q, { zh: ['诊断包', '自动更新', '存储空间'], en: ['diagnostic', 'updater', 'storage'] })) {
    return { view: 'system' };
  }
  return { view: 'general' };
}

type BuiltinPlaybookId = 'morning-oncall' | 'pre-release-gate' | 'incident-warroom' | 'eod-handover' | 'custom';

function resolvePlaybookId(q: NormalizedQuery): BuiltinPlaybookId {
  if (matchesTermGroup(q, { zh: ['晨间', '早班', '值班巡检', '开场体检'], en: ['morning', 'morning oncall', 'oncall patrol'] })) {
    return 'morning-oncall';
  }
  if (matchesTermGroup(q, { zh: ['发布前', '上线前', '门禁自检', '发布门禁'], en: ['pre release', 'release gate', 'precheck'] })) {
    return 'pre-release-gate';
  }
  if (matchesTermGroup(q, { zh: ['故障应急', '应急止血', '战情', '止血剧本'], en: ['incident', 'warroom', 'war room', 'outage'] })) {
    return 'incident-warroom';
  }
  if (matchesTermGroup(q, { zh: ['交班收尾', '收尾交付', '交班剧本'], en: ['eod', 'end of day', 'handover playbook'] })) {
    return 'eod-handover';
  }
  return 'custom';
}

const INTENT_RULES: readonly IntentRule[] = [
  // 1. 全局急停 / 紧急暂停所有任务与数字员工（最高安全优先级）
  {
    intentId: 'emergency_kill_switch',
    priority: 100,
    titleZh: '全局急停 / 暂停所有自动化任务',
    titleEn: 'Global Kill-Switch / Pause All Automation',
    descriptionZh: '触发或查看全局 Kill-Switch 熔断开关，立即暂停任务派发与数字员工运行（需二次确认）',
    descriptionEn: 'Trigger or toggle the global Kill-Switch to immediately halt tasks and digital employees (confirmation required)',
    defaultRoute: 'acf://console/kill-switch',
    targetTab: 'console',
    defaultActionKind: 'dangerous-action',
    defaultRequiresConfirmation: true,
    strongPhrases: [
      { tag: 'phrase:emergency-pause-zh', zh: ['紧急暂停', '一键急停', '全局急停', '全局熔断', '紧急停止', '紧急熔断', '全部暂停', '暂停全部', '停止所有任务', '暂停所有任务', '暂停所有员工', '停止所有执行', '解除熔断', '恢复全局运行'], weight: 0.84 },
      { tag: 'phrase:kill-switch', zh: ['killswitch', '急停开关', '熔断开关'], en: ['kill switch', 'killswitch', 'emergency stop', 'emergency pause', 'circuit breaker', 'freeze all', 'halt all', 'pause all', 'stop all', 'suspend all'], weight: 0.84 },
    ],
    comboSignals: [
      {
        tag: 'combo:stop+scope',
        anyA: { zh: ['暂停', '停止', '急停', '熔断', '冻结', '中止', '中断', '拉闸', '拦截'], en: ['pause', 'stop', 'halt', 'freeze', 'suspend', 'abort', 'kill'] },
        anyB: { zh: ['所有', '全部', '全局', '紧急', '立刻', '马上', '一键'], en: ['all', 'global', 'emergency', 'urgent', 'everything', 'entire'] },
        weight: 0.78,
      },
      {
        tag: 'combo:stop+agents-or-tasks',
        anyA: { zh: ['暂停', '急停', '熔断', '冻结', '拉闸'], en: ['pause', 'halt', 'freeze', 'suspend', 'kill'] },
        anyB: { zh: ['任务', '执行', '数字员工', '员工', '自动化'], en: ['agent', 'employee', 'task', 'execution', 'automation', 'workflow'] },
        weight: 0.68,
      },
      {
        tag: 'combo:resume+killswitch',
        anyA: { zh: ['恢复', '解除', '关闭', '取消'], en: ['resume', 'unpause', 'release', 'deactivate', 'disable'] },
        anyB: { zh: ['熔断', '急停', '全局暂停', 'kill switch'], en: ['kill switch', 'killswitch', 'global pause', 'circuit breaker'] },
        weight: 0.76,
      },
    ],
    boostSignals: [
      { tag: 'boost:urgent', zh: ['紧急', '立刻', '马上', '止血', '应急'], en: ['emergency', 'urgent', 'immediately', 'now'], weight: 0.08 },
      { tag: 'boost:target', zh: ['所有', '全部', '全局', '任务', '数字员工'], en: ['all', 'global', 'agent', 'task', 'execution'], weight: 0.08 },
    ],
    resolve: ({ q }) => {
      const isResume = matchesTermGroup(q, {
        zh: ['恢复', '解除', '取消暂停', '放开'],
        en: ['resume', 'unpause', 'release', 'deactivate', 'disable'],
      });
      const mentionsAgents = matchesTermGroup(q, { zh: ['数字员工', '员工'], en: ['agent', 'employee'] });
      const mentionsTasks = matchesTermGroup(q, { zh: ['任务', '执行', '流水线'], en: ['task', 'execution', 'job', 'workflow'] });
      const mentionsGlobal = matchesTermGroup(q, { zh: ['全局', '一键', '所有', '全部'], en: ['global', 'everything'] });

      let scope: 'global' | 'agents' | 'tasks' = 'global';
      if (mentionsAgents && !mentionsTasks) {
        scope = 'agents';
      } else if (mentionsTasks && !mentionsAgents && !mentionsGlobal) {
        scope = 'tasks';
      }

      const urgent = matchesTermGroup(q, {
        zh: ['紧急', '急停', '熔断', '立刻', '马上', '应急', '拉闸'],
        en: ['emergency', 'urgent', 'kill', 'halt', 'freeze', 'pause', 'stop'],
      });

      return {
        titleZh: isResume ? '解除全局熔断 / 恢复自动化运行' : '全局急停 / 暂停所有自动化任务',
        titleEn: isResume ? 'Release Kill-Switch / Resume Automation' : 'Global Kill-Switch / Pause All Automation',
        requiresConfirmation: true,
        actionKind: 'dangerous-action',
        extractedParams: {
          operation: isResume ? 'resume' : 'pause',
          scope,
          urgent,
        },
      };
    },
  },

  // 2. 查询失败/异常/超时执行任务
  {
    intentId: 'query_failed_executions',
    priority: 92,
    titleZh: '查询失败 / 异常执行任务',
    titleEn: 'Query Failed / Errored Executions',
    descriptionZh: '跳转到执行历史并筛选失败或超时记录，自动带入时间范围与条数过滤',
    descriptionEn: 'Open Execution History filtered to failed or timed-out runs with extracted time window',
    defaultRoute: 'acf://history?status=failed',
    targetTab: 'history',
    defaultActionKind: 'query',
    defaultRequiresConfirmation: false,
    blockOa: true,
    strongPhrases: [
      { tag: 'phrase:failed-tasks-zh', zh: ['失败的任务', '失败任务', '失败的执行', '失败执行', '失败记录', '报错的任务', '报错任务', '异常任务', '超时任务', '超时的任务', '最近失败', '昨晚失败'], weight: 0.80 },
      { tag: 'phrase:failed-tasks-en', en: ['failed task', 'failed execution', 'failed run', 'failed job', 'errored task', 'errored execution', 'recent failure', 'timeout task', 'timed out task'], weight: 0.80 },
    ],
    comboSignals: [
      {
        tag: 'combo:fail+task',
        anyA: { zh: ['失败', '报错', '出错', '异常', '崩溃', '超时', '挂了'], en: ['fail', 'failure', 'error', 'crash', 'timeout', 'broken'] },
        anyB: { zh: ['任务', '执行', '记录', '流水线', '作业', '跑批'], en: ['task', 'execution', 'job', 'run', 'pipeline', 'workflow'] },
        weight: 0.72,
      },
      {
        tag: 'combo:query+fail+time',
        anyA: { zh: ['查', '看', '搜', '列', '排查', '找'], en: ['show', 'list', 'find', 'check', 'query', 'view', 'inspect'] },
        anyB: { zh: ['失败', '报错', '超时', '故障记录'], en: ['fail', 'failure', 'timeout'] },
        anyC: { zh: ['昨晚', '昨天', '今天', '最近', '小时', '天'], en: ['night', 'overnight', 'yesterday', 'today', 'recent', 'last', 'hour', 'day'] },
        weight: 0.66,
      },
    ],
    boostSignals: [
      { tag: 'boost:query-verb', zh: ['查', '看', '列出', '筛选', '排查', '找'], en: ['show', 'list', 'find', 'query', 'check', 'view', 'filter'], weight: 0.06 },
      { tag: 'boost:history', zh: ['历史', '记录', '归因'], en: ['history', 'record', 'triage'], weight: 0.06 },
    ],
    negativeSignals: [
      { tag: 'neg:compare', zh: ['对比', '比较', '差异'], en: ['compare', 'diff', 'versus'], weight: 0.28 },
      { tag: 'neg:log-tail', zh: ['实时日志', '跟踪日志', '日志中心'], en: ['tail log', 'live log', 'executor log'], weight: 0.35 },
    ],
    resolve: ({ q, timeRange, executionIds, limit }) => {
      const isTimeout = matchesTermGroup(q, { zh: ['超时'], en: ['timeout'] }) &&
        !matchesTermGroup(q, { zh: ['失败', '报错'], en: ['fail', 'error'] });
      const params: ExtractedIntentParams = {
        status: isTimeout ? 'timeout' : 'failed',
      };
      if (timeRange) {
        params.timeRange = timeRange.timeRange;
        params.windowHours = timeRange.windowHours;
      }
      if (limit !== null) {
        params.limit = limit;
      }
      if (executionIds.length > 0) {
        params.executionIds = executionIds;
      }
      return {
        extractedParams: params,
        extraBoostScore: timeRange ? 0.08 : 0,
        extraSignals: timeRange ? [`param:timeRange=${timeRange.timeRange}`] : undefined,
      };
    },
  },

  // 3. 打开待审批队列（高危命令/执行放行，非 OA）
  {
    intentId: 'open_pending_approvals',
    priority: 90,
    titleZh: '打开待审批队列（高危操作放行）',
    titleEn: 'Open Pending Approvals Queue',
    descriptionZh: '直达中台操作台「审批」标签页，处理待放行的高危命令与执行审批单',
    descriptionEn: 'Navigate to Platform Console Approvals tab to review pending high-risk command approvals',
    defaultRoute: 'acf://console/approvals',
    targetTab: 'console',
    defaultActionKind: 'navigate',
    defaultRequiresConfirmation: false,
    blockOa: true,
    strongPhrases: [
      { tag: 'phrase:pending-approvals-zh', zh: ['待审批', '审批队列', '审批列表', '审批单', '待放行', '卡在审批', '高危审批', '执行审批'], weight: 0.82 },
      { tag: 'phrase:pending-approvals-en', en: ['pending approval', 'approval queue', 'approval list', 'open approval', 'show approval', 'command approval', 'waiting approval'], weight: 0.82 },
    ],
    comboSignals: [
      {
        tag: 'combo:action+approval',
        anyA: { zh: ['打开', '查看', '看', '查', '处理', '放行', '驳回', '有没有', '待'], en: ['open', 'show', 'view', 'list', 'check', 'review', 'pending', 'waiting'] },
        anyB: { zh: ['审批', '放行单', '确认单'], en: ['approval', 'approve'] },
        weight: 0.72,
      },
    ],
    boostSignals: [
      { tag: 'boost:pending', zh: ['待', '未处理', '临期', '高危', '命令', '放行'], en: ['pending', 'waiting', 'queue', 'command', 'risk'], weight: 0.08 },
      { tag: 'boost:open', zh: ['打开', '查看', '进入', '前往'], en: ['open', 'show', 'go', 'view'], weight: 0.06 },
    ],
    resolve: ({ q }) => {
      let status: 'pending' | 'approved' | 'rejected' | 'expired' = 'pending';
      if (matchesTermGroup(q, { zh: ['已通过', '已批准'], en: ['approved'] })) {
        status = 'approved';
      } else if (matchesTermGroup(q, { zh: ['已拒绝', '已驳回'], en: ['rejected', 'denied'] })) {
        status = 'rejected';
      } else if (matchesTermGroup(q, { zh: ['已过期', '临期', '超时审批'], en: ['expired'] })) {
        status = 'expired';
      }
      return {
        extractedParams: {
          consoleSection: 'approvals',
          status,
        },
      };
    },
  },

  // 4. 生成值班交接单（带 SHA-256 防篡改摘要）
  {
    intentId: 'generate_shift_handover',
    priority: 89,
    titleZh: '生成值班交接单（SHA-256 存证）',
    titleEn: 'Generate Shift Handover Packet',
    descriptionZh: '汇总值班窗口内的未结失败、待审批项与活跃会话，生成防篡改值班交接单',
    descriptionEn: 'Compile unresolved failures, pending approvals, and active sessions into a tamper-evident handover packet',
    defaultRoute: 'acf://console/handover',
    targetTab: 'console',
    defaultActionKind: 'action',
    defaultRequiresConfirmation: false,
    blockOa: true,
    strongPhrases: [
      { tag: 'phrase:handover-zh', zh: ['值班交接单', '交班交接单', '交接单', '交班报告', '值班交接', '交接摘要', '交班摘要'], weight: 0.84 },
      { tag: 'phrase:handover-en', en: ['shift handover', 'oncall handover', 'handover packet', 'handover report', 'handover summary', 'generate handover', 'eod handover'], weight: 0.84 },
    ],
    comboSignals: [
      {
        tag: 'combo:gen+handover',
        anyA: { zh: ['生成', '导出', '创建', '做一份', '整理', '写'], en: ['generate', 'create', 'export', 'build', 'prepare', 'make'] },
        anyB: { zh: ['交接', '交班', '值班单'], en: ['handover', 'shift'] },
        weight: 0.74,
      },
    ],
    boostSignals: [
      { tag: 'boost:action', zh: ['生成', '导出', '创建', '值班', '交班', '存证', 'sha'], en: ['generate', 'create', 'export', 'oncall', 'shift', 'digest', 'sha256'], weight: 0.08 },
    ],
    negativeSignals: [
      { tag: 'neg:playbook-explicit', zh: ['剧本', '一键跑剧本'], en: ['playbook'], weight: 0.25 },
    ],
    resolve: ({ q, timeRange }) => {
      const windowHours = snapHandoverWindowHours(timeRange?.windowHours ?? null, q.cleaned);
      return {
        extractedParams: {
          windowHours,
          includeDigest: true,
          lang: q.locale,
        },
        extraBoostScore: timeRange ? 0.05 : 0,
      };
    },
  },

  // 5. 对比两次执行记录（Execution Diff）
  {
    intentId: 'compare_executions',
    priority: 88,
    titleZh: '对比两次执行差异（Execution Diff）',
    titleEn: 'Compare Two Executions (Execution Diff)',
    descriptionZh: '并排对比多次执行的退出码、耗时、变更摘要与日志差异，快速定位回归原因',
    descriptionEn: 'Side-by-side diff of execution runs across exit status, latency, artifacts, and logs',
    defaultRoute: 'acf://history?view=compare',
    targetTab: 'history',
    defaultActionKind: 'query',
    defaultRequiresConfirmation: false,
    strongPhrases: [
      { tag: 'phrase:compare-exec-zh', zh: ['对比两次执行', '比较两次执行', '执行对比', '执行差异', '对比执行', '比较执行', '对比两次任务', '比较两次任务'], weight: 0.84 },
      { tag: 'phrase:compare-exec-en', en: ['compare execution', 'compare two execution', 'execution diff', 'diff execution', 'compare run', 'diff run', 'compare two run'], weight: 0.84 },
    ],
    comboSignals: [
      {
        tag: 'combo:compare+exec',
        anyA: { zh: ['对比', '比较', '比对', '对照', '差异', 'diff'], en: ['compare', 'diff', 'versus', 'vs'] },
        anyB: { zh: ['执行', '任务', '运行', '两次', '上次', '这次', '记录'], en: ['execution', 'run', 'task', 'job', 'two', 'previous', 'latest'] },
        weight: 0.74,
      },
    ],
    boostSignals: [
      { tag: 'boost:diff-detail', zh: ['两次', '差异', '回归', '排查'], en: ['two', 'difference', 'regression', 'between'], weight: 0.08 },
    ],
    resolve: ({ q, executionIds }) => {
      const hasCompareVerb = matchesTermGroup(q, {
        zh: ['对比', '比较', '比对', '对照', '差异', 'diff'],
        en: ['compare', 'diff', 'versus', 'vs'],
      });
      const compareCount = extractCompareCount(q.cleaned, executionIds);
      const params: ExtractedIntentParams = {
        mode: 'diff',
        compareCount,
      };
      if (executionIds.length > 0) {
        params.executionIds = executionIds;
      }
      const extraPrimary = hasCompareVerb && executionIds.length >= 2 ? 0.78 : 0;
      const extraBoost = executionIds.length >= 2 ? 0.1 : 0;
      return {
        extractedParams: params,
        extraPrimaryScore: extraPrimary,
        extraBoostScore: extraBoost,
        extraSignals: executionIds.length >= 2 ? [`param:executionIds=${executionIds.length}`] : undefined,
      };
    },
  },

  // 6. 查看运行简报 / 运维态势摘要（Ops Briefing）
  {
    intentId: 'view_ops_briefing',
    priority: 87,
    titleZh: '查看运行简报 / 运维态势摘要',
    titleEn: 'View Ops Briefing & Runtime Summary',
    descriptionZh: '查看指定时间窗口内的执行成功率、异常波动、临期审批与健康评分汇总',
    descriptionEn: 'Inspect execution success rate, failure spikes, pending approvals, and health score for the time window',
    defaultRoute: 'acf://console/briefing',
    targetTab: 'console',
    defaultActionKind: 'query',
    defaultRequiresConfirmation: false,
    strongPhrases: [
      { tag: 'phrase:briefing-zh', zh: ['运行简报', '运维简报', '执行简报', '每日简报', '今日简报', '态势摘要', '值班简报', '运行日报', '运维日报'], weight: 0.84 },
      { tag: 'phrase:briefing-en', en: ['ops briefing', 'operational briefing', 'daily briefing', 'runtime briefing', 'runtime summary', 'ops summary', 'today briefing'], weight: 0.84 },
    ],
    comboSignals: [
      {
        tag: 'combo:view+briefing',
        anyA: { zh: ['看', '查', '拉取', '打开', '今日', '今天', '24小时', '每日', '本周'], en: ['show', 'view', 'open', 'get', 'pull', 'today', 'daily', '24h', 'weekly'] },
        anyB: { zh: ['简报', '态势汇总', '成功率汇总', '运行概览'], en: ['briefing', 'digest', 'ops report', 'success rate'] },
        weight: 0.74,
      },
    ],
    boostSignals: [
      { tag: 'boost:ops', zh: ['今天', '今日', '24小时', '运维', '运行', '汇总', '看'], en: ['today', 'daily', 'ops', 'runtime', 'summary', 'show', 'view'], weight: 0.08 },
    ],
    negativeSignals: [
      { tag: 'neg:handover', zh: ['交接单', '交班'], en: ['handover', 'shift'], weight: 0.30 },
    ],
    resolve: ({ q, timeRange }) => {
      const windowHours = clampInt(timeRange?.windowHours ?? 24, 1, 168);
      return {
        extractedParams: {
          windowHours,
          timeRange: timeRange?.timeRange ?? 'today',
          lang: q.locale,
        },
        extraBoostScore: timeRange ? 0.06 : 0,
      };
    },
  },

  // 7. 检查系统与本机执行器健康状态
  {
    intentId: 'check_system_health',
    priority: 86,
    titleZh: '检查系统与本机执行器健康状态',
    titleEn: 'Check System & Executor Health',
    descriptionZh: '打开状态监控总览，核验本机执行器守护进程、监听端口、心跳延迟与资源健康态',
    descriptionEn: 'Open Status Overview to inspect local executor daemon health, heartbeat latency, and runtime metrics',
    defaultRoute: 'acf://status',
    targetTab: 'status',
    defaultActionKind: 'query',
    defaultRequiresConfirmation: false,
    strongPhrases: [
      { tag: 'phrase:health-zh', zh: ['系统健康', '健康检查', '健康状态', '健康体检', '运行体检', '执行器健康', '执行器状态', '状态监控', '心跳延迟', '节点健康'], weight: 0.82 },
      { tag: 'phrase:health-en', en: ['system health', 'health check', 'executor health', 'executor status', 'daemon status', 'node heartbeat', 'check health', 'status monitor'], weight: 0.82 },
    ],
    comboSignals: [
      {
        tag: 'combo:check+health',
        anyA: { zh: ['检查', '查', '看', '核验', '诊断', '监控', '体检'], en: ['check', 'inspect', 'show', 'view', 'diagnose', 'monitor', 'verify'] },
        anyB: { zh: ['健康', '心跳', '在线状态', '守护进程', '运行状态'], en: ['health', 'healthy', 'heartbeat', 'daemon', 'uptime'] },
        weight: 0.74,
      },
      {
        tag: 'combo:executor+online',
        anyA: { zh: ['执行器', '本机节点', '守护进程'], en: ['executor', 'daemon', 'node'] },
        anyB: { zh: ['在线', '正常', '活着', '状态', '心跳', '端口'], en: ['online', 'alive', 'status', 'heartbeat', 'port', 'ready'] },
        weight: 0.70,
      },
    ],
    boostSignals: [
      { tag: 'boost:check', zh: ['检查', '核验', '状态', '心跳', '系统', '本机'], en: ['check', 'inspect', 'system', 'local', 'heartbeat', 'status'], weight: 0.08 },
    ],
    negativeSignals: [
      { tag: 'neg:playbook', zh: ['剧本'], en: ['playbook'], weight: 0.25 },
    ],
    resolve: ({ q }) => {
      const isGlobal = matchesTermGroup(q, { zh: ['系统', '全局', '集群'], en: ['system', 'all', 'cluster'] });
      return {
        extractedParams: {
          includeHeartbeat: true,
          scope: isGlobal ? 'all' : 'local-executor',
        },
      };
    },
  },

  // 8. 启动工作站情景自动化剧本（INNOV-2 联动）
  {
    intentId: 'run_workstation_playbook',
    priority: 85,
    titleZh: '启动工作站情景自动化剧本',
    titleEn: 'Run Workstation Automation Playbook',
    descriptionZh: '一键编排执行晨间巡检、发布门禁、故障应急止血或交班交付多步剧本',
    descriptionEn: 'Launch multi-step automation playbooks for on-call patrol, pre-release gate, incident war-room, or handover',
    defaultRoute: 'acf://workbench/playbooks',
    targetTab: 'workbench',
    defaultActionKind: 'playbook',
    defaultRequiresConfirmation: false,
    strongPhrases: [
      { tag: 'phrase:playbook-zh', zh: ['自动化剧本', '情景剧本', '工作站剧本', '晨间值班巡检', '晨间巡检', '发布前门禁自检', '发布门禁', '故障应急止血', '应急止血剧本', '交班收尾剧本'], weight: 0.84 },
      { tag: 'phrase:playbook-en', en: ['morning oncall', 'pre release gate', 'release gate playbook', 'incident warroom', 'incident war room', 'handover playbook', 'run playbook', 'workstation playbook'], weight: 0.84 },
    ],
    comboSignals: [
      {
        tag: 'combo:run+playbook',
        anyA: { zh: ['运行', '执行', '启动', '跑', '打开', '触发'], en: ['run', 'start', 'launch', 'execute', 'trigger', 'open'] },
        anyB: { zh: ['剧本', '巡检剧本', '应急剧本', '门禁自检'], en: ['playbook', 'warroom', 'oncall patrol'] },
        weight: 0.78,
      },
    ],
    boostSignals: [
      { tag: 'boost:playbook-scene', zh: ['巡检', '门禁', '止血', '交班', '一键'], en: ['oncall', 'release', 'incident', 'handover', 'automation'], weight: 0.08 },
    ],
    resolve: ({ q }) => {
      const playbookId = resolvePlaybookId(q);
      const isEmergencyPlaybook = playbookId === 'incident-warroom';
      return {
        requiresConfirmation: isEmergencyPlaybook,
        actionKind: isEmergencyPlaybook ? 'dangerous-action' : 'playbook',
        extractedParams: {
          playbookId,
        },
      };
    },
  },

  // 9. 管理 SOP 编排、静态门禁校验与发布
  {
    intentId: 'manage_sop_workflows',
    priority: 84,
    titleZh: '管理 SOP 编排与门禁校验',
    titleEn: 'Manage SOP Workflows & Gate Checks',
    descriptionZh: '打开中台操作台 SOP 面板，查看流程编排、执行静态校验或发布新版本',
    descriptionEn: 'Open Platform Console SOP panel to browse workflows, run static gate validation, or publish updates',
    defaultRoute: 'acf://console/sops',
    targetTab: 'console',
    defaultActionKind: 'navigate',
    defaultRequiresConfirmation: false,
    strongPhrases: [
      { tag: 'phrase:sop-zh', zh: ['sop列表', 'sop编排', 'sop校验', 'sop静态校验', '发布sop', '标准作业流程', 'sop门禁'], weight: 0.82 },
      { tag: 'phrase:sop-en', en: ['sop list', 'sop workflow', 'validate sop', 'publish sop', 'open sop', 'sop gate', 'standard operating procedure'], weight: 0.82 },
    ],
    comboSignals: [
      {
        tag: 'combo:action+sop',
        anyA: { zh: ['打开', '查看', '校验', '检查', '发布', '指派', '分配', '编辑', '运行'], en: ['open', 'show', 'list', 'view', 'validate', 'check', 'lint', 'publish', 'assign', 'edit', 'manage'] },
        anyB: { zh: ['sop', '作业流程'], en: ['sop'] },
        weight: 0.76,
      },
    ],
    boostSignals: [
      { tag: 'boost:sop-ops', zh: ['静态', '门禁', '校验', '发布', '流程', '指派'], en: ['static', 'gate', 'validate', 'publish', 'workflow', 'assign'], weight: 0.08 },
    ],
    resolve: ({ q }) => {
      let operation: 'list' | 'validate' | 'publish' | 'assign' = 'list';
      if (matchesTermGroup(q, { zh: ['发布', '上线'], en: ['publish', 'release', 'deploy'] })) {
        operation = 'publish';
      } else if (matchesTermGroup(q, { zh: ['校验', '静态', '门禁', '检查'], en: ['validate', 'lint', 'verify', 'gate', 'check'] })) {
        operation = 'validate';
      } else if (matchesTermGroup(q, { zh: ['指派', '分配', '绑定'], en: ['assign'] })) {
        operation = 'assign';
      }
      const isPublish = operation === 'publish';
      return {
        actionKind: isPublish ? 'dangerous-action' : operation === 'list' ? 'navigate' : 'action',
        requiresConfirmation: isPublish,
        extractedParams: {
          consoleSection: 'sops',
          operation,
        },
      };
    },
  },

  // 10. 检索本地执行器日志 / 实时追踪日志流
  {
    intentId: 'search_executor_logs',
    priority: 83,
    titleZh: '检索执行器日志 / 实时追踪日志流',
    titleEn: 'Search & Tail Executor Logs',
    descriptionZh: '切换到日志中心，按关键字或错误级别检索本地执行器日志并支持实时追踪',
    descriptionEn: 'Open Logs Center to search executor logs by severity/keyword or tail live log streams',
    defaultRoute: 'acf://logs',
    targetTab: 'logs',
    defaultActionKind: 'query',
    defaultRequiresConfirmation: false,
    strongPhrases: [
      { tag: 'phrase:logs-zh', zh: ['执行器日志', '日志中心', '实时日志', '错误日志', '报错日志', '查日志', '看日志', '搜日志', '日志检索', '追踪日志', '跟踪日志'], weight: 0.82 },
      { tag: 'phrase:logs-en', en: ['executor log', 'error log', 'tail log', 'live log', 'search log', 'view log', 'check log', 'open log', 'log file', 'log stream'], weight: 0.82 },
    ],
    comboSignals: [
      {
        tag: 'combo:action+log',
        anyA: { zh: ['查', '看', '搜', '检索', '打开', '追踪', '跟踪', '实时', '过滤'], en: ['search', 'tail', 'view', 'check', 'open', 'show', 'inspect', 'filter', 'grep', 'live', 'follow'] },
        anyB: { zh: ['日志'], en: ['log'] },
        weight: 0.72,
      },
    ],
    boostSignals: [
      { tag: 'boost:log-detail', zh: ['错误', '报错', '告警', '实时', '跟踪', '执行器', 'oom'], en: ['error', 'warn', 'live', 'tail', 'executor', 'timeout', 'oom'], weight: 0.08 },
    ],
    negativeSignals: [
      { tag: 'neg:conceptual-qa', zh: ['解释', '原理', '为什么', '什么是', '怎么优化', 'wal', 'binlog', 'redo'], en: ['explain', 'why', 'what is', 'how does', 'wal', 'binlog'], weight: 0.65 },
    ],
    resolve: ({ q, timeRange }) => {
      let level: 'error' | 'warn' | 'all' = 'all';
      if (matchesTermGroup(q, { zh: ['错误', '报错', '异常', '崩溃', 'oom'], en: ['error', 'fatal', 'exception', 'panic', 'crash', 'oom', 'timeout'] })) {
        level = 'error';
      } else if (matchesTermGroup(q, { zh: ['警告', '告警'], en: ['warn', 'warning'] })) {
        level = 'warn';
      }
      const tail = matchesTermGroup(q, { zh: ['实时', '跟踪', '追踪', '监听'], en: ['tail', 'live', 'follow', 'stream'] });
      const searchTerm = extractLogSearchTerm(q.cleaned);
      const params: ExtractedIntentParams = {
        level,
        tail,
      };
      if (searchTerm) params.searchTerm = searchTerm;
      if (timeRange) {
        params.timeRange = timeRange.timeRange;
        params.windowHours = timeRange.windowHours;
      }
      return {
        extractedParams: params,
        extraBoostScore: searchTerm ? 0.05 : 0,
      };
    },
  },

  // 11. 管理本地部署应用与常驻服务
  {
    intentId: 'manage_local_apps',
    priority: 82,
    titleZh: '管理本地部署应用与服务',
    titleEn: 'Manage Local Deployed Apps & Services',
    descriptionZh: '前往本地应用页查看已部署服务状态，或执行启停、重启、卸载等生命周期操作',
    descriptionEn: 'Open Local Apps to inspect deployed services or run start/stop/restart lifecycle operations',
    defaultRoute: 'acf://apps',
    targetTab: 'apps',
    defaultActionKind: 'navigate',
    defaultRequiresConfirmation: false,
    strongPhrases: [
      { tag: 'phrase:apps-zh', zh: ['本地应用', '已部署应用', '部署应用', '本地服务', '应用列表', '重启本地服务', '重启应用', '停止应用', '卸载应用'], weight: 0.82 },
      { tag: 'phrase:apps-en', en: ['local app', 'deployed app', 'app list', 'open app', 'restart app', 'stop app', 'uninstall app', 'local service', 'deployed service'], weight: 0.82 },
    ],
    comboSignals: [
      {
        tag: 'combo:lifecycle+app',
        anyA: { zh: ['查看', '打开', '列出', '重启', '停止', '启动', '卸载', '管理'], en: ['list', 'show', 'open', 'view', 'restart', 'stop', 'start', 'uninstall', 'manage', 'reload'] },
        anyB: { zh: ['应用', '部署产物', '常驻服务', '本地服务'], en: ['app', 'deployment', 'service'] },
        weight: 0.72,
      },
    ],
    boostSignals: [
      { tag: 'boost:app-meta', zh: ['本地', '部署', '版本', '服务', '运行中'], en: ['local', 'deploy', 'release', 'running', 'service'], weight: 0.08 },
    ],
    negativeSignals: [
      { tag: 'neg:global-killswitch', zh: ['全局熔断', '紧急暂停所有', '一键急停'], en: ['kill switch', 'pause all', 'stop all'], weight: 0.45 },
    ],
    resolve: ({ q }) => {
      let operation: 'list' | 'restart' | 'stop' | 'start' | 'uninstall' = 'list';
      if (matchesTermGroup(q, { zh: ['卸载', '删除应用'], en: ['uninstall', 'remove'] })) {
        operation = 'uninstall';
      } else if (matchesTermGroup(q, { zh: ['重启', '重新启动'], en: ['restart', 'reload', 'reboot'] })) {
        operation = 'restart';
      } else if (matchesTermGroup(q, { zh: ['停止', '停掉', '下线', '关闭服务'], en: ['stop', 'shutdown'] })) {
        operation = 'stop';
      } else if (matchesTermGroup(q, { zh: ['启动', '拉起'], en: ['start', 'launch'] })) {
        operation = 'start';
      }
      const isDangerous = operation === 'stop' || operation === 'restart' || operation === 'uninstall';
      return {
        actionKind: isDangerous ? 'dangerous-action' : operation === 'start' ? 'action' : 'navigate',
        requiresConfirmation: isDangerous,
        extractedParams: {
          operation,
        },
      };
    },
  },

  // 12. 打开数字员工协作台 / 派活 / 会话管理
  {
    intentId: 'open_digital_employee',
    priority: 81,
    titleZh: '打开数字员工协作台',
    titleEn: 'Open Digital Employees Workspace',
    descriptionZh: '切换到数字员工模式，查看员工会话、任务板进度、记忆归档或向数字员工派活',
    descriptionEn: 'Switch to Digital Employees mode to view sessions, task boards, memories, or dispatch new assignments',
    defaultRoute: 'acf://employee',
    targetTab: 'employee',
    defaultActionKind: 'navigate',
    defaultRequiresConfirmation: false,
    blockOa: true,
    strongPhrases: [
      { tag: 'phrase:employee-zh', zh: ['数字员工', '员工协作台', '员工会话', '员工任务板', '给员工派活', '派活给数字员工'], weight: 0.80 },
      { tag: 'phrase:employee-en', en: ['digital employee', 'employee session', 'employee desk', 'employee taskboard', 'open employee', 'dispatch employee', 'dispatch digital employee'], weight: 0.80 },
    ],
    comboSignals: [
      {
        tag: 'combo:action+employee',
        anyA: { zh: ['打开', '查看', '切换', '派活', '派发', '联系', '找'], en: ['open', 'show', 'view', 'dispatch', 'assign', 'talk', 'chat', 'list'] },
        anyB: { zh: ['数字员工', '值守员工', '运维员工', '员工会话'], en: ['employee', 'digital agent'] },
        weight: 0.72,
      },
    ],
    boostSignals: [
      { tag: 'boost:emp-sub', zh: ['任务板', '会话', '派活', '归档', '记忆', '发件箱'], en: ['taskboard', 'session', 'dispatch', 'archive', 'memory', 'outbox'], weight: 0.08 },
    ],
    negativeSignals: [
      { tag: 'neg:kill-switch', zh: ['暂停所有', '暂停全部', '紧急暂停', '一键急停', '熔断'], en: ['pause all', 'stop all', 'kill switch', 'freeze all', 'halt all'], weight: 0.70 },
    ],
    resolve: ({ q }) => {
      let section: 'desk' | 'sessions' | 'taskboard' | 'archive' | 'memories' | 'outbox' | 'dispatch' = 'desk';
      if (matchesTermGroup(q, { zh: ['任务板', '看板', '进度'], en: ['taskboard', 'board'] })) {
        section = 'taskboard';
      } else if (matchesTermGroup(q, { zh: ['归档'], en: ['archive'] })) {
        section = 'archive';
      } else if (matchesTermGroup(q, { zh: ['记忆', '知识'], en: ['memory'] })) {
        section = 'memories';
      } else if (matchesTermGroup(q, { zh: ['外发', '发件箱'], en: ['outbox'] })) {
        section = 'outbox';
      } else if (matchesTermGroup(q, { zh: ['派活', '派发', '指派'], en: ['dispatch', 'assign'] })) {
        section = 'dispatch';
      } else if (matchesTermGroup(q, { zh: ['会话', '对话'], en: ['session', 'chat'] })) {
        section = 'sessions';
      }
      return {
        actionKind: section === 'dispatch' ? 'action' : 'navigate',
        extractedParams: { section },
      };
    },
  },

  // 13. 打开本地工作台 / 新建本地 AI 会话 / 终端
  {
    intentId: 'open_local_workbench',
    priority: 80,
    titleZh: '打开本地工作台 / 新建 AI 会话',
    titleEn: 'Open Local Workbench / New Session',
    descriptionZh: '切换到本地 AI 工作台，新建本地编程与排障会话或展开内置终端',
    descriptionEn: 'Switch to Local AI Workbench to start a new coding/triage session or toggle the integrated terminal',
    defaultRoute: 'acf://workbench',
    targetTab: 'workbench',
    defaultActionKind: 'navigate',
    defaultRequiresConfirmation: false,
    strongPhrases: [
      { tag: 'phrase:wb-zh', zh: ['本地工作台', '打开工作台', '新建会话', '新建本地会话', '新开会话', '工作台终端', '底部终端'], weight: 0.80 },
      { tag: 'phrase:wb-en', en: ['local workbench', 'open workbench', 'new workbench session', 'new session', 'new coding session', 'toggle terminal', 'open terminal'], weight: 0.80 },
    ],
    comboSignals: [
      {
        tag: 'combo:action+workbench',
        anyA: { zh: ['打开', '切换', '进入', '新建', '开个', '启动'], en: ['open', 'go', 'switch', 'new', 'start', 'create', 'toggle'] },
        anyB: { zh: ['工作台', '本地会话', '内置终端', '编程会话'], en: ['workbench', 'terminal', 'coding session'] },
        weight: 0.72,
      },
    ],
    boostSignals: [
      { tag: 'boost:wb-sub', zh: ['新建', '会话', '终端', '本地', '工作区'], en: ['new', 'session', 'terminal', 'local', 'workspace'], weight: 0.08 },
    ],
    negativeSignals: [
      { tag: 'neg:playbook', zh: ['剧本'], en: ['playbook'], weight: 0.35 },
    ],
    resolve: ({ q }) => {
      let action: 'open' | 'new-session' | 'toggle-terminal' = 'open';
      if (matchesTermGroup(q, { zh: ['新建', '新开', '创建'], en: ['new', 'create', 'start'] })) {
        action = 'new-session';
      } else if (matchesTermGroup(q, { zh: ['终端', '命令行'], en: ['terminal', 'shell'] })) {
        action = 'toggle-terminal';
      }
      return {
        actionKind: action === 'open' ? 'navigate' : 'action',
        extractedParams: { action },
      };
    },
  },

  // 14. 配置模型供应商、MCP 服务、技能插件与系统设置
  {
    intentId: 'configure_models_and_mcp',
    priority: 79,
    titleZh: '打开系统设置（模型 / MCP / 连接 / 外观）',
    titleEn: 'Open Settings (Models / MCP / Connection / Theme)',
    descriptionZh: '直达系统设置对应子视图，配置大模型供应商、MCP 服务、快捷键、主题外观或中台连接',
    descriptionEn: 'Navigate directly to Settings sub-views for LLM providers, MCP servers, shortcuts, appearance, or console connection',
    defaultRoute: 'acf://config/general',
    targetTab: 'config',
    defaultActionKind: 'navigate',
    defaultRequiresConfirmation: false,
    strongPhrases: [
      { tag: 'phrase:settings-zh', zh: ['系统设置', '打开设置', '偏好设置', '模型配置', '配置模型', '大模型配置', 'mcp配置', 'mcp服务', '快捷键设置', '切换深色主题', '切换浅色主题', '深色主题', '浅色主题', '中台连接设置', '中台地址'], weight: 0.80 },
      { tag: 'phrase:settings-en', en: ['open setting', 'system setting', 'configure model', 'configure llm', 'llm model', 'model provider', 'mcp setting', 'mcp server', 'api key', 'dark theme', 'light theme', 'switch theme', 'edit shortcut', 'connection setting'], weight: 0.80 },
    ],
    comboSignals: [
      {
        tag: 'combo:action+settings-topic',
        anyA: { zh: ['打开', '配置', '修改', '编辑', '切换', '设置', '检查'], en: ['open', 'configure', 'edit', 'change', 'switch', 'set', 'manage', 'check'] },
        anyB: { zh: ['大模型', '模型供应商', 'mcp', '快捷键', '热键', '外观', '主题', '插件', '技能', '钩子', '中台连接', '偏好'], en: ['model', 'llm', 'provider', 'mcp', 'shortcut', 'hotkey', 'theme', 'appearance', 'plugin', 'skill', 'hook', 'setting', 'preference', 'connection'] },
        weight: 0.72,
      },
    ],
    boostSignals: [
      { tag: 'boost:cfg', zh: ['设置', '配置', '密钥', '供应商', '深色', '浅色'], en: ['setting', 'config', 'key', 'provider', 'dark', 'light'], weight: 0.08 },
    ],
    negativeSignals: [
      { tag: 'neg:howto-code', zh: ['怎么写', '帮我写', '为什么', '解释', 'dockerfile', 'nginx', 'kubernetes'], en: ['how to write', 'write a', 'explain', 'why', 'dockerfile', 'nginx', 'kubernetes'], weight: 0.65 },
    ],
    resolve: ({ q }) => {
      const { view, theme } = resolveSettingsView(q);
      const params: ExtractedIntentParams = { settingsView: view };
      if (theme) params.theme = theme;
      return {
        targetRoute: `acf://config/${view}`,
        extractedParams: params,
      };
    },
  },

  // 15. 查看我的设备与本机节点能力
  {
    intentId: 'inspect_connected_devices',
    priority: 78,
    titleZh: '查看我的设备与节点能力',
    titleEn: 'Inspect Connected Devices & Node Capabilities',
    descriptionZh: '前往中台操作台「我的设备」视图，核验已绑定桌面设备、节点能力与个人节点状态',
    descriptionEn: 'Open Platform Console Devices tab to inspect paired desktop devices and personal node capabilities',
    defaultRoute: 'acf://console/devices',
    targetTab: 'console',
    defaultActionKind: 'query',
    defaultRequiresConfirmation: false,
    strongPhrases: [
      { tag: 'phrase:devices-zh', zh: ['我的设备', '设备列表', '设备绑定', '节点能力', '个人节点', '本机节点能力'], weight: 0.82 },
      { tag: 'phrase:devices-en', en: ['my device', 'connected device', 'paired device', 'node capability', 'personal node', 'device list'], weight: 0.82 },
    ],
    comboSignals: [
      {
        tag: 'combo:view+device',
        anyA: { zh: ['查看', '打开', '检查', '列出', '管理'], en: ['show', 'view', 'open', 'inspect', 'list', 'check'] },
        anyB: { zh: ['设备', '节点能力', '个人节点'], en: ['device', 'capability'] },
        weight: 0.72,
      },
    ],
    boostSignals: [
      { tag: 'boost:device-meta', zh: ['绑定', '在线', '能力', '个人节点', '本机'], en: ['paired', 'connected', 'capability', 'node', 'my'], weight: 0.08 },
    ],
    resolve: () => ({
      extractedParams: {
        consoleSection: 'devices',
      },
    }),
  },

  // 16. 浏览执行历史与按执行 ID 定位
  {
    intentId: 'browse_execution_history',
    priority: 75,
    titleZh: '查看执行历史记录',
    titleEn: 'Browse Execution History',
    descriptionZh: '打开执行历史页检索历史运行记录，或根据执行 ID 直接深链定位详情',
    descriptionEn: 'Open Execution History to browse past runs or deep-link directly to an execution ID',
    defaultRoute: 'acf://history',
    targetTab: 'history',
    defaultActionKind: 'navigate',
    defaultRequiresConfirmation: false,
    strongPhrases: [
      { tag: 'phrase:history-zh', zh: ['执行历史', '历史记录', '历史执行', '执行记录', '运行记录'], weight: 0.80 },
      { tag: 'phrase:history-en', en: ['execution history', 'run history', 'task history', 'past execution', 'execution record'], weight: 0.80 },
    ],
    comboSignals: [
      {
        tag: 'combo:open+history',
        anyA: { zh: ['打开', '查看', '看', '查', '定位'], en: ['open', 'show', 'view', 'browse', 'check', 'find', 'inspect'] },
        anyB: { zh: ['执行历史', '历史执行', '执行详情', '任务历史'], en: ['history', 'execution'] },
        weight: 0.68,
      },
    ],
    boostSignals: [
      { tag: 'boost:hist', zh: ['详情', '记录', '列表'], en: ['detail', 'record', 'list'], weight: 0.06 },
    ],
    negativeSignals: [
      { tag: 'neg:compare-hist', zh: ['对比', '比较', '差异'], en: ['compare', 'diff'], weight: 0.25 },
      { tag: 'neg:fail-hist', zh: ['失败', '报错', '超时'], en: ['fail', 'failure', 'timeout'], weight: 0.22 },
    ],
    resolve: ({ q, timeRange, executionIds, limit }) => {
      const params: ExtractedIntentParams = {};
      if (executionIds.length > 0) {
        params.executionIds = executionIds;
      }
      if (timeRange) {
        params.timeRange = timeRange.timeRange;
        params.windowHours = timeRange.windowHours;
      }
      if (limit !== null) {
        params.limit = limit;
      }
      if (matchesTermGroup(q, { zh: ['运行中', '正在跑', '进行中'], en: ['running', 'active'] })) {
        params.status = 'running';
      } else if (matchesTermGroup(q, { zh: ['成功', '通过'], en: ['success', 'succeeded', 'passed'] })) {
        params.status = 'success';
      }

      const singleId = executionIds.length === 1 ? executionIds[0] : null;
      const targetRoute = singleId
        ? `acf://history?execution=${encodeURIComponent(singleId)}`
        : 'acf://history';

      // 若输入明确含单个执行 ID（如「查 exec-8848 详情」），直接激活定位能力
      const extraPrimary = singleId && !matchesTermGroup(q, { zh: ['对比', '比较'], en: ['compare', 'diff'] })
        ? 0.78
        : 0;

      return {
        targetRoute,
        actionKind: singleId ? 'query' : 'navigate',
        extractedParams: params,
        extraPrimaryScore: extraPrimary,
        extraSignals: singleId ? [`param:executionId=${singleId}`] : undefined,
      };
    },
  },
];

/** 对外暴露的只读意图目录，便于 UI 提示、帮助文档或测试断言枚举全部支持能力。 */
export const INTENT_CATALOG: readonly IntentCatalogEntry[] = Object.freeze(
  INTENT_RULES.map((rule) =>
    Object.freeze<IntentCatalogEntry>({
      intentId: rule.intentId,
      titleZh: rule.titleZh,
      titleEn: rule.titleEn,
      descriptionZh: rule.descriptionZh,
      descriptionEn: rule.descriptionEn,
      defaultRoute: rule.defaultRoute,
      targetTab: rule.targetTab,
      defaultActionKind: rule.defaultActionKind,
      defaultRequiresConfirmation: rule.defaultRequiresConfirmation,
    }),
  ),
);

// ── 5. 兜底匹配构造与核心评分路由函数 ──────────────────────────────────────────

export function isFallbackToDigitalEmployee(match: IntentMatch): boolean {
  return match.intentId === FALLBACK_INTENT_ID || match.fallbackToDigitalEmployee === true;
}

export function createFallbackDigitalEmployeeMatch(
  rawQuery: string,
  locale?: IntentLocale,
): IntentMatch {
  const safePrompt = typeof rawQuery === 'string'
    ? rawQuery.replace(CONTROL_CHAR_RE, ' ').replace(WHITESPACE_RE, ' ').trim().slice(0, MAX_QUERY_LENGTH)
    : '';
  const detectedLocale = locale ?? detectQueryLocale(safePrompt);
  return {
    intentId: FALLBACK_INTENT_ID,
    confidence: FALLBACK_CONFIDENCE,
    titleZh: '发送给数字员工处理',
    titleEn: 'Ask Digital Employee',
    descriptionZh: '未命中本地快捷意图，将原话直接路由给数字员工对话协同处理',
    descriptionEn: 'No local quick intent matched — route your prompt directly to a Digital Employee conversation',
    targetRoute: 'acf://employee/chat',
    targetTab: 'employee',
    actionKind: 'fallback',
    extractedParams: {
      prompt: safePrompt,
      rawQuery: safePrompt,
      locale: detectedLocale,
    },
    requiresConfirmation: false,
    fallbackToDigitalEmployee: true,
    matchedSignals: ['fallback:digital-employee'],
  };
}

interface ScoredCandidate {
  readonly match: IntentMatch;
  readonly priority: number;
  readonly signalCount: number;
}

function evaluateRule(rule: IntentRule, ctx: IntentEvalContext): ScoredCandidate | null {
  const { q, isOaQuery } = ctx;
  const matchedSignals: string[] = [];
  const primaryHits: number[] = [];

  for (const phrase of rule.strongPhrases) {
    if (matchesTermGroup(q, phrase)) {
      primaryHits.push(phrase.weight);
      matchedSignals.push(phrase.tag);
    }
  }

  for (const combo of rule.comboSignals) {
    const okA = matchesTermGroup(q, combo.anyA);
    const okB = okA && matchesTermGroup(q, combo.anyB);
    const okC = okB && (combo.anyC ? matchesTermGroup(q, combo.anyC) : true);
    if (okC) {
      primaryHits.push(combo.weight);
      matchedSignals.push(combo.tag);
    }
  }

  const resolution = rule.resolve(ctx);
  if (resolution.extraPrimaryScore && resolution.extraPrimaryScore > 0) {
    primaryHits.push(resolution.extraPrimaryScore);
  }
  if (resolution.extraSignals) {
    for (const sig of resolution.extraSignals) matchedSignals.push(sig);
  }

  // 主信号未命中时绝不靠通用 boost 词激活
  if (primaryHits.length === 0) return null;

  primaryHits.sort((a, b) => b - a);
  const topPrimary = primaryHits[0] ?? 0;
  const secondPrimary = primaryHits[1] ?? 0;
  const primaryScore = Math.min(0.90, topPrimary + secondPrimary * 0.16);

  let boostScore = resolution.extraBoostScore ?? 0;
  for (const boost of rule.boostSignals) {
    if (matchesTermGroup(q, boost)) {
      boostScore += boost.weight;
      matchedSignals.push(boost.tag);
    }
  }
  boostScore = Math.min(0.18, boostScore);

  let penaltyScore = resolution.extraPenaltyScore ?? 0;
  if (rule.blockOa && isOaQuery) {
    penaltyScore += 0.90;
  }
  if (rule.negativeSignals) {
    for (const neg of rule.negativeSignals) {
      if (matchesTermGroup(q, neg)) {
        penaltyScore += neg.weight;
      }
    }
  }

  const rawConfidence = Math.max(0, Math.min(0.99, primaryScore + boostScore - penaltyScore));
  const confidence = Math.round(rawConfidence * 100) / 100;

  return {
    priority: rule.priority,
    signalCount: matchedSignals.length,
    match: {
      intentId: rule.intentId,
      confidence,
      titleZh: resolution.titleZh ?? rule.titleZh,
      titleEn: resolution.titleEn ?? rule.titleEn,
      descriptionZh: rule.descriptionZh,
      descriptionEn: rule.descriptionEn,
      targetRoute: resolution.targetRoute ?? rule.defaultRoute,
      targetTab: rule.targetTab,
      actionKind: resolution.actionKind ?? rule.defaultActionKind,
      extractedParams: resolution.extractedParams,
      requiresConfirmation: resolution.requiresConfirmation ?? rule.defaultRequiresConfirmation,
      fallbackToDigitalEmployee: false,
      matchedSignals,
    },
  };
}

/**
 * 零 Token 本地毫秒级自然语言意图路由器。
 *
 * - 空串 / 纯空白输入返回 `[]`；
 * - 命中一条或多条工程自动化意图时，按 `confidence` 降序返回 Top-3（可通过 `options.maxResults` 调整）；
 * - 若所有候选均低于阈值，则返回包含 `fallbackToDigitalEmployee` 的单元素数组，
 *   附带完整原话供命令栏一键转交数字员工处理。
 */
export function routeNaturalLanguageIntent(
  query: string,
  options?: RouteIntentOptions,
): IntentMatch[] {
  const q = normalizeIntentQuery(query);
  if (!q.cleaned) return [];

  const maxResults = clampInt(
    options?.maxResults ?? DEFAULT_MAX_RESULTS,
    1,
    MAX_ALLOWED_RESULTS,
  );
  const rawThreshold = options?.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const minConfidence = Number.isFinite(rawThreshold)
    ? Math.min(0.95, Math.max(0.1, rawThreshold))
    : DEFAULT_MIN_CONFIDENCE;

  const ctx: IntentEvalContext = {
    q,
    timeRange: extractTimeRangeParams(q.cleaned),
    executionIds: extractExecutionIds(q.cleaned),
    limit: extractLimitParam(q.cleaned),
    isOaQuery: matchesTermGroup(q, OA_EXCLUSION_GROUP),
  };

  const candidates: ScoredCandidate[] = [];
  for (const rule of INTENT_RULES) {
    const scored = evaluateRule(rule, ctx);
    if (scored && scored.match.confidence >= minConfidence) {
      candidates.push(scored);
    }
  }

  if (candidates.length === 0) {
    return [createFallbackDigitalEmployeeMatch(q.raw, q.locale)];
  }

  candidates.sort((a, b) => {
    if (b.match.confidence !== a.match.confidence) {
      return b.match.confidence - a.match.confidence;
    }
    if (b.signalCount !== a.signalCount) {
      return b.signalCount - a.signalCount;
    }
    if (b.priority !== a.priority) {
      return b.priority - a.priority;
    }
    return a.match.intentId.localeCompare(b.match.intentId);
  });

  return candidates.slice(0, maxResults).map((entry) => entry.match);
}
