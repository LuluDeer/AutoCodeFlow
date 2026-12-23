/**
 * DSK-04：系统通知的纯规则层（无 Electron / electron-log 依赖，可被
 * notifier-rules.selftest.ts 在裸 Node 下直接断言）。
 *
 * 三类通知事件：
 *  1) 任务终态（success / failed）——事件源是 executor-node 写入
 *     workDir/meta/<executionId>.json 的执行元数据（见 executor-node
 *     routes/execute.ts 的 writeExecMeta）。不解析日志文本：成功终态日志
 *     是 debug 级别（winston level=info 不输出），日志匹配不可靠，meta
 *     文件是结构化且可靠的终态信号。
 *  2) 执行器离线（offline）——事件源是 executor-process / heartbeat 的
 *     状态回调（既有主进程内部通道，不经 IPC）。
 *  3) （通知开关 notifyEnabled 的判断在 notifier.ts Electron 面完成。）
 *
 * 安全约束（BUG-12 复审先例对齐）：通知 body 只携带「任务名」这一项用户
 * 可见数据——errorMessage / token / 绝对路径一律不进通知（errorMessage
 * 来自任务进程输出，可能含敏感路径；token 从不出主进程）。任务名经过
 * sanitizeNotifyText 清洗（去控制字符、压单行、限长），R31 起再过同一道
 * 敏感特征闸 hasSensitiveTitleContent（命中整段回落 executionId）。
 */
import { isValidExecutionId } from './path-domain';

/** 任务终态事件（notifyTaskTerminal 的输入）。 */
export interface TaskTerminalEvent {
  executionId: string;
  taskName: string;
  status: 'success' | 'failed';
  /** 平台任务 id（可选）；通知合并键优先用它，缺失回落 executionId。 */
  taskId?: string;
}

/** 执行器状态字面量（与 executor-process.ExecutorStatus 同形；此处自定义
 *  避免拉入 Electron 依赖）。 */
export type ExecutorStatusLike = 'stopped' | 'pending' | 'online' | 'offline';

/** 通知正文中任务名的最大长度（超长截断加省略号）。 */
export const TASK_NAME_MAX_LEN = 40;

/**
 * 清洗通知文本：去掉控制字符（含换行——系统通知必须是单行，换行在
 * Windows toasts 上会被吞或显示为方框）、压缩空白、限长截断。
 * 非字符串 / 清洗后为空返回 null（调用方回落到默认文案）。
 */
export function sanitizeNotifyText(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  // 先压缩空白（\t/\n 在 \s 内，先折叠成单空格），再剥掉 \s 覆盖不到的
  // 其余控制字符（\u0000-\u0008 等）与零宽/方向控制符——顺序反了会把
  // \t 直接剥掉而不是折叠为空格（selftest 'tab collapses to space' 守卫）。
  const cleaned = raw
    .replace(/\s+/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
    .trim();
  if (!cleaned) return null;
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(maxLen - 1, 0))}…`;
}

/**
 * R30/R31：通知正文敏感特征闸（锁屏可见面）。任一命中即整段丢弃，由调用方
 * 回退通用文案 / executionId——不返回删改后的部分内容，也不赌脱敏残留。
 * 覆盖：凭据（sk-/Bearer/Basic/token=/api_key=/password=/常见密钥前缀/
 * JWT/长随机串/私钥头）、任意位置的绝对路径（POSIX/Windows/UNC/~，含引号
 * 与中文前缀）、URL、控制字符（含换行/零宽/方向控制）。
 * R31：任务终态 taskName 与本地会话标题 / 失败原因共用同一道闸。
 * 注意检查完整原始文本（截断前），避免敏感串藏在 40 字截断线之后。
 */
const TITLE_CONTROL_CHAR_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const TITLE_URL_RE = /:\/\/|\b(?:https?|ftp|file|wss?|ssh|git|mailto):|\bwww\./i;
// 任意斜杠/反斜杠都按路径整段丢弃：POSIX/Windows/UNC/~、引号/中文前缀粘连、
// 协议相对 URL、相对路径全部覆盖（失败原因清洗同口径，宁枉勿纵）。
const TITLE_PATH_RE = /[\\/]/;
const TITLE_TILDE_PATH_RE = /~[^\s]/;
const TITLE_CREDENTIAL_ASSIGN_RE =
  /(?:api[ _-]?key|apikey|access[ _-]?key|private[ _-]?key|client[ _-]?secret|secret|token|password|passwd|pwd|credential|authorization)\s*[:=：]/i;
const TITLE_AUTH_SCHEME_RE = /\bbearer\b|\bbasic\s+[A-Za-z0-9._~+/=-]{2,}/i;
const TITLE_KEY_PREFIX_RE =
  /(?:^|[^A-Za-z0-9])(?:sk|rk)[-_]|(?:^|[^A-Za-z0-9])(?:gh[pousr]_|github_pat_|glpat-|xox[baprs]-)|(?:^|[^A-Za-z0-9])(?:npm|pypi)[_-][A-Za-z0-9_-]{12,}|\beyJ[A-Za-z0-9._-]{4,}|\bAKIA[0-9A-Z]{12,}|\bAIza[0-9A-Za-z_-]{16,}/i;
const TITLE_PRIVATE_KEY_RE = /-----BEGIN\b|\bPRIVATE KEY\b/i;
const TITLE_LONG_RANDOM_RE = /[A-Za-z0-9_+/=-]{24,}/;

export function hasSensitiveTitleContent(raw: string): boolean {
  if (TITLE_CONTROL_CHAR_RE.test(raw)) return true;
  // NFKC：全角字母/数字/标点（如 ｓｋ－、／Users、：）先归一化再匹配，防止
  // 用全角字符绕过；只用于判定，返回值仍是原始清洗文本。
  const probe = raw.normalize('NFKC');
  return (
    TITLE_URL_RE.test(probe) ||
    TITLE_PATH_RE.test(probe) ||
    TITLE_TILDE_PATH_RE.test(probe) ||
    TITLE_CREDENTIAL_ASSIGN_RE.test(probe) ||
    TITLE_AUTH_SCHEME_RE.test(probe) ||
    TITLE_KEY_PREFIX_RE.test(probe) ||
    TITLE_PRIVATE_KEY_RE.test(probe) ||
    TITLE_LONG_RANDOM_RE.test(probe)
  );
}

/**
 * 从 meta JSON（executor-node writeExecMeta 的 merge 产物）提取任务终态事件。
 * 只认终态 status（success / failed）；running 或缺失返回 null（开始不通知）。
 * executionId 必须通过白名单字符集校验（^[A-Za-z0-9_-]+$，与 path-domain /
 * admin-api 心跳同一规则）——它将被用于通知展示与日志，绝不能携带任意文本。
 * taskName 缺失/非法，或 R31 敏感闸命中（完整原文、NFKC、截断前）时回落
 * executionId（终态通知永不因缺名而丢失）。
 */
export function summarizeExecMeta(raw: unknown): TaskTerminalEvent | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const meta = raw as Record<string, unknown>;
  const status = meta.status;
  if (status !== 'success' && status !== 'failed') return null;
  if (!isValidExecutionId(meta.executionId)) return null;
  const executionId = meta.executionId as string;
  const rawTaskName = meta.taskName;
  const taskName =
    typeof rawTaskName === 'string' && !hasSensitiveTitleContent(rawTaskName)
      ? sanitizeNotifyText(rawTaskName, TASK_NAME_MAX_LEN) ?? executionId
      : executionId;
  const taskId = typeof meta.taskId === 'string' && isValidExecutionId(meta.taskId) ? meta.taskId : undefined;
  return taskId ? { executionId, taskName, status, taskId } : { executionId, taskName, status };
}

/**
 * 任务状态转移是否应发出通知。prev 是本进程内上次见到的该 executionId
 * 状态（undefined = 首次见到）。
 *  - 任何来源 → success / failed：通知（含 undefined 首见——桌面端启动后
 *    第一次观察到的终态也值得提醒）；
 *  - 同状态重复（success→success / failed→failed）：去重不通知；
 *  - 其余（理论上不会出现的翻转）按「终态即报」处理，宁可多报不漏报。
 */
export function shouldNotifyTaskTransition(
  prev: string | undefined,
  next: 'success' | 'failed',
): boolean {
  return prev !== next;
}

/** knownFiles 增量水位线的防膨胀上限（超过后裁到 META_KNOWN_RETAIN）。 */
export const META_KNOWN_LIMIT = 1000;
/** knownFiles 裁剪后的保留量。 */
export const META_KNOWN_RETAIN = 500;

/** 一轮扫描中解析出的 meta 文件项（raw 已是 JSON.parse 产物）。 */
export interface MetaScanItem {
  file: string;
  raw: unknown;
}

/** 应弹出通知的终态事件。 */
export interface NotifyCandidate {
  file: string;
  event: TaskTerminalEvent;
}

/** decideScan 的决策输出。 */
export interface ScanDecision {
  toNotify: NotifyCandidate[];
  newSeen: Map<string, string>;
  newKnown: Map<string, number>;
}

/**
 * NETOPT-G P1-1: 水位线决策纯函数——P2-F3 通知风暴的回归锁。notifier.ts
 * 只负责 readdir/readFile/new Notification，全部决策在此，裸 Node selftest
 * 可逐语义断言（把决策与 Electron 解耦是"接线对、断言空"主线的收尾）。
 *
 * 语义锁（selftest 钉死）：
 *  - silentFirstScan：只推进水位线、零通知（桌面重启/切 workDir 后首扫静默
 *    追平，旧任务不轰炸）；
 *  - normal：首见 success/failed 通知；同 id 同状态去重（shouldNotifyTaskTransition）；
 *  - knownFiles 防膨胀**只裁 known、绝不裁 seen**（P2-F3：两表同节奏裁剪会让
 *    被裁 executionId 下轮被当 fresh 重读、prev=undefined → 一次轮询突发约
 *    500 条重复系统通知，且每新增任务周期性复发）；
 *  - seenStatus 的回收走 pruneSeenByLiveFiles（按磁盘存在性懒清），与本决策
 *    分离——被清 id 的 meta 文件已不存在、下轮不会重读，无风暴面。
 */
export function decideScan(
  items: MetaScanItem[],
  seen: ReadonlyMap<string, string>,
  known: ReadonlyMap<string, number>,
  silentFirstScan: boolean,
): ScanDecision {
  const newSeen = new Map(seen);
  let newKnown = new Map(known);
  const toNotify: NotifyCandidate[] = [];
  for (const item of items) {
    const event = summarizeExecMeta(item.raw);
    if (!event) continue; // running / 非法 / 缺字段——不入集合，下轮重看
    if (silentFirstScan) {
      newSeen.set(event.executionId, event.status);
      newKnown.set(item.file, Date.now());
      continue;
    }
    const prev = newSeen.get(event.executionId);
    if (!shouldNotifyTaskTransition(prev, event.status)) {
      // 该 executionId 已通知过（同状态）——文件已定稿，记住后不再重扫
      newKnown.set(item.file, Date.now());
      continue;
    }
    newSeen.set(event.executionId, event.status);
    newKnown.set(item.file, Date.now());
    toNotify.push({ file: item.file, event });
  }
  if (newKnown.size > META_KNOWN_LIMIT) {
    newKnown = new Map(Array.from(newKnown.entries()).slice(-META_KNOWN_RETAIN));
  }
  return { toNotify, newSeen, newKnown };
}

/**
 * seenStatus 按本轮磁盘存在性懒清：executionId 对应的 meta 文件
 * （`<id>.json`，executor-node writeExecMeta 命名）不在 liveFileNames 中 →
 * 删除死条目（history:clear / meta TTL 清扫后回收；executionId 为平台 UUID
 * 唯一、文件不重写同名，故懒清无漏报面）。与 knownFiles 裁剪不同步——绝不
 * 因"表太大"裁 seen（P2-F3 语义）。
 */
export function pruneSeenByLiveFiles(
  seen: ReadonlyMap<string, string>,
  liveFileNames: ReadonlySet<string>,
): Map<string, string> {
  const pruned = new Map<string, string>();
  for (const [id, status] of seen) {
    if (liveFileNames.has(`${id}.json`)) pruned.set(id, status);
  }
  return pruned;
}

/**
 * 执行器状态转移是否应发出离线通知。规则：仅 next==='offline' 且
 * prev 非 offline、非 stopped 时通知。
 *  - online→offline：运行中掉线，必报；
 *  - pending→offline：启动失败，必报；
 *  - stopped→offline：执行器本来就没在跑（用户手动停止后 health 残留），
 *    不打扰；
 *  - undefined→offline：本进程从未记录过状态（正常启动流程先经过
 *    pending；直接收到 offline 说明来源异常），保守不报避免误扰；
 *  - 其余任何转换（online/pending/stopped 之间、进入 online 等）一律
 *    不通知——托盘图标已表达这些状态。
 */
export function shouldNotifyExecutorStatus(
  prev: ExecutorStatusLike | undefined,
  next: ExecutorStatusLike,
): boolean {
  if (next !== 'offline') return false;
  return prev !== undefined && prev !== 'offline' && prev !== 'stopped';
}

/**
 * 同类通知合并窗口（ms）：同一任务（同 taskId / 回落 executionId + 终态）
 * 在该窗口内的连续终态通知合并到同一条原生通知上更新正文，而不是连弹多条。
 * 窗口写死 5s（产品裁决），不暴露成可配置项。
 */
export const NOTIFY_COALESCE_WINDOW_MS = 5_000;

/** HH:MM（24h）格式闸；分钟数解析失败返回 null（fail-open：坏时间不静默吞通知）。 */
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** 解析 `HH:MM` 为当日分钟数（0–1439）；非法 / 非字符串返回 null。 */
export function parseHhmmMinutes(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = HHMM_RE.exec(value.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * 当前时刻是否落在静默时段内。
 *
 *  - 起止任一非法 → false（fail-open：宁可多报，不把坏配置变成静默吞通知）；
 *  - 起止相等 → 空区间，false；
 *  - start < end：白天区间 `[start, end)`；
 *  - start > end：跨夜区间（昨晚 start 之后 或 今天 end 之前）。
 * 判定只用本地时的 时:分，不跨日期比较。
 */
export function inQuietHours(now: Date, start: unknown, end: unknown): boolean {
  const startMin = parseHhmmMinutes(start);
  const endMin = parseHhmmMinutes(end);
  if (startMin === null || endMin === null) return false;
  if (startMin === endMin) return false;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  if (startMin < endMin) return nowMin >= startMin && nowMin < endMin;
  return nowMin >= startMin || nowMin < endMin;
}

/**
 * 距上次同 key 通知是否仍在合并窗口内（可复用同一条原生通知更新）。
 * `lastAtMs` 缺省 / 负间隔一律不复用。
 */
export function shouldReuseCoalesce(
  lastAtMs: number,
  nowMs: number,
  windowMs: number = NOTIFY_COALESCE_WINDOW_MS,
): boolean {
  const delta = nowMs - lastAtMs;
  return delta >= 0 && delta <= windowMs;
}

/**
 * 合并键：同一任务 + 同一终态视为同类。taskId 优先（同一任务的多次执行），
 * 缺省回落 executionId；都缺省退化成纯终态键（极端容错，不抛错）。
 */
export function notifyCoalesceKey(input: {
  taskId?: unknown;
  executionId?: unknown;
  status: unknown;
}): string {
  const id =
    typeof input.taskId === 'string' && input.taskId.trim() !== '' ? input.taskId.trim()
    : typeof input.executionId === 'string' && input.executionId.trim() !== '' ? input.executionId.trim()
    : '';
  return `${String(input.status ?? '')}:${id}`;
}

/**
 * T1：任务通知的点击深链白名单（主进程侧）。事件只提供 executionId / taskId /
 * taskName / status 四个安全元数据字段；这里再收一次形状和长度，映射成
 * switch-tab 载荷的 history* 字段。**幂等**：window-manager 会对已经归一过的
 * history* 载荷再调一次（双道白名单），因此两种形态都要认。未知字段
 * （errorMessage / token / 路径等）根本不读；无有效字段时返回 null。
 */
export interface HistoryNotificationLink {
  executionId?: string;
  taskId?: string;
  taskName?: string;
  status?: 'success' | 'failed' | 'running';
}

export interface HistorySwitchPayload {
  tab: 'history';
  historyExecutionId?: string;
  historyTaskQuery?: string;
  historyStatusFilter?: 'success' | 'failed' | 'running';
}

const HISTORY_LINK_FIELD_MAX = 256;

export function normalizeHistoryNotificationLink(raw: unknown): HistorySwitchPayload | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const field = (key: string): string | undefined => {
    const value = src[key];
    return typeof value === 'string' && value.trim() !== '' && value.length <= HISTORY_LINK_FIELD_MAX
      ? value.trim()
      : undefined;
  };
  // 原始事件字段优先；已是 history* 载荷时原样收窄（window-manager 二次归一）。
  const executionId = field('executionId') ?? field('historyExecutionId');
  const taskId = field('taskId');
  const taskName = field('taskName') ?? field('historyTaskQuery');
  const rawStatus = src.status ?? src.historyStatusFilter;
  const status = ['success', 'failed', 'running'].includes(String(rawStatus))
    ? rawStatus as 'success' | 'failed' | 'running'
    : undefined;
  const payload: HistorySwitchPayload = { tab: 'history' };
  if (executionId) payload.historyExecutionId = executionId;
  if (taskName || taskId) payload.historyTaskQuery = taskName ?? taskId;
  if (status) payload.historyStatusFilter = status;
  return Object.keys(payload).length > 1 ? payload : null;
}

/**
 * NETOPT-G P1-5（离线误报迟滞）：把「执行器是否真的掉线」从单点快照升级为
 * 带迟滞的判定。
 *
 * ## 为什么需要（生产实证）
 *
 * 桌面端原本用 `/health/admin-status` 的单点 `heartbeatStatus === 'failed'`
 * 直接判离线（executor-process.ts applyAdminStatus → notifyStatus('offline')
 * → notifier 弹系统通知）。而 `heartbeatStatus` 是**最近一次**心跳的结果
 * （heartbeat-state.ts 的 recordHeartbeat），一次瞬时抖动立刻把它置 failed。
 *
 * 生产日志（executor-2026-09-22.log）实测：全天 86 次"执行器离线"通知中，
 * **72 次发生在某次心跳失败后的 0.0 秒内**。而中台的真实判死阈值是
 * `heartbeatInterval × 3 = 90s`（admin-api executor.service.ts
 * markStaleOffline）——也就是说这些"离线"绝大多数在中台侧根本没发生，
 * 执行器一直是在线的。用户被一天 86 次无意义的弹窗打扰，且掩盖了真实故障。
 *
 * ## 判定口径（与中台阈值对齐）
 *
 * 只有**同时**满足下列之一才判离线：
 *  - 连续 `OFFLINE_CONSECUTIVE_FAILURES` 次心跳失败（吸收单次抖动）；或
 *  - 距上次成功心跳超过 `OFFLINE_SILENCE_MS`（90s，与中台
 *    heartbeatInterval×3 同源）——覆盖"一次失败后长时间没有结果"的场景。
 *
 * 心跳成功即立刻清零计数并判在线（恢复不做迟滞：宁可早报恢复，也不要让
 * 托盘长期显示离线）。
 *
 * 纯函数 + 显式传入 state，便于单测穷举；调用方（notifier）持有 state。
 */
export const OFFLINE_CONSECUTIVE_FAILURES = 3;
export const OFFLINE_SILENCE_MS = 90_000;

export interface HeartbeatHysteresisState {
  /** 连续失败次数（成功即清零）。 */
  consecutiveFailures: number;
  /** 上次**成功**心跳的时刻（ms epoch）；从未成功过为 null。 */
  lastSuccessAt: number | null;
}

export function initialHeartbeatHysteresisState(): HeartbeatHysteresisState {
  return { consecutiveFailures: 0, lastSuccessAt: null };
}

/**
 * 用一次心跳结果推进状态，并返回是否应判离线。
 *
 * `nowMs` 显式传入以便测试注入时间（生产传 Date.now()）。
 */
export function advanceHeartbeatHysteresis(
  state: HeartbeatHysteresisState,
  outcome: 'ok' | 'failed' | 'unknown',
  nowMs: number,
): { offline: boolean; state: HeartbeatHysteresisState } {
  if (outcome === 'ok') {
    // 恢复：立刻清零并判在线（不做恢复迟滞）。
    return {
      offline: false,
      state: { consecutiveFailures: 0, lastSuccessAt: nowMs },
    };
  }

  if (outcome === 'unknown') {
    // 启动早期 / 端点不可用：不得据此判离线（与既有"维持现状"语义一致），
    // 但也不推进失败计数。
    return { offline: false, state };
  }

  const consecutiveFailures = state.consecutiveFailures + 1;
  const silentTooLong =
    state.lastSuccessAt !== null && nowMs - state.lastSuccessAt > OFFLINE_SILENCE_MS;
  const offline =
    consecutiveFailures >= OFFLINE_CONSECUTIVE_FAILURES || silentTooLong;

  return { offline, state: { consecutiveFailures, lastSuccessAt: state.lastSuccessAt } };
}
