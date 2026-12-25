/**
 * W31-C1/C2/C3：执行器健康面的**只读投影**与 `/health/admin-status` 的**三态判定**
 * （纯函数 + 一个回环 HTTP 读取器；零 Electron 依赖，selftest 在裸 Node 下直接驱动）。
 *
 * ## 为什么要有这一层
 *
 * 执行器（`apps/executor-node` / `apps/executor-python`）的 `/health` 早就把
 * `cpuUsage` / `memUsage` / `diskUsage` / `runningTasks` / `maxConcurrentTasks` /
 * `workerStats` / `status` / `registrationConflict` 全算完了，桌面**一个都没读**
 * （r67 C2/C3）。此前桌面唯一的计数来自 `history:get` 的记录数与本地 ConfigStore：
 * 中台 `reload-config` 把上限热更到 8、桌面仍显示 4；`history:get` 首页挤出旧行时
 * 分子偏小。两条都不是权威面。
 *
 * 本模块是**投影**，不是新采集：
 *   · 白名单字段，逐字段归一（非法/越界/缺字段 → `null`，**绝不**降级成 0）；
 *   · 读取失败是**结构化结果**（`{ok:false, code, error}`），不抛异常——
 *     健康面失败不得让面板或状态页跟着失败；
 *   · 渲染层**不自己发 HTTP**：主进程读一次、经字面量 IPC 投影给渲染层
 *     （见 executor-health-ipc.ts），第二套真值源无处藏身。
 *
 * ## `null` 与 `0` 必须分开
 *
 * `null` = 「不可用 / 未上报」（Windows 上 statfs 根盘失败、python 没有该字段、
 * 旧 bundle 没有该键），`0` = 「确实是零」。把 `null` 渲染成 `0%` 是本条缺口
 * 最容易犯的错（执行器侧 `getDiskUsage()` 已经为此显式回 `null` 而不是 `-1`）。
 *
 * ## 已知边界（诚实登记）
 *
 *   · **python 侧正在对齐 canonical 键**（R67-C4 的 D-1/D-2：`cpuUsage` / `memUsage`
 *     为准，旧键 `cpu` / `mem` 保留一版；`status` 由 `'ok'` 改为 `'healthy'`）。
 *     过渡期两端可能各报一种 ⇒ 这里对 `cpu` / `mem` 做**同义键别名**（数值语义相同），
 *     但**不**把历史的 `status:'ok'` 映射成 `healthy`：`'ok'` 是旧的存活语义，映射
 *     过去等于把「资源未知」谎报成「资源健康」。
 *   · python 仍不报 `diskUsage` / `runningTasks` / `maxConcurrentTasks` / `workerStats`
 *     ⇒ 这四行如实 `null`（界面「指标不可用」），不臆造数字。
 *   · `registrationConflict` 只认 boolean：字符串 `'true'` 之类视为未上报。
 */

import * as http from 'node:http';

/** 任务 worker 池的投影（执行器 `taskWorkerManager.getStats()` 的聚合）。 */
export interface ExecutorWorkerStats {
  /** 池内条目数（`Record` 的键数；0 = 池空，**不是**不可用）。 */
  entries: number;
  /** 池内待跑任务合计。 */
  running: number;
  /** 池内排队任务合计。 */
  queueSize: number;
}

/**
 * `/health` 的白名单投影。
 *
 * 每个字段的 `null` 都表示「这一项没有可信值」——不可用、未上报、或值非法。
 * 渲染层据此显示「指标不可用」，不得当成 0。
 */
export interface ExecutorHealthProjection {
  /** CPU 占用（0–100）；null = 不可用。 */
  cpuUsage: number | null;
  /** 内存占用（0–100）；null = 不可用。 */
  memUsage: number | null;
  /** 系统盘占用（0–100）；null = 不可用（Windows statfs 根盘会失败）。 */
  diskUsage: number | null;
  /** 执行器自评的资源状态；null = 未上报/无法识别。 */
  status: 'healthy' | 'degraded' | null;
  /** 权威运行中任务数；null = 未上报。 */
  runningTasks: number | null;
  /** 权威并发上限；null = 未上报（<=0 也不可信）。 */
  maxConcurrentTasks: number | null;
  /** worker 池聚合；null = 未上报/形状非法。 */
  workerStats: ExecutorWorkerStats | null;
  /** `/token` 409 慢性冲突态三态：true / false / null=未上报。 */
  registrationConflict: boolean | null;
}

/** 回环读取的默认超时。刻意短：这是面板取数，不是运维探针（admin-status 用 3s）。 */
export const EXECUTOR_HEALTH_TIMEOUT_MS = 2500;
/** 只读回环，不发往中台。 */
export const EXECUTOR_HEALTH_HOST = '127.0.0.1';
export const EXECUTOR_HEALTH_PATH = '/health';

/** 百分比上限（越界一律判不可用，不钳到 100——坏数据不该被画成「满载」）。 */
const PERCENT_MAX = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 0–100 的有限数字；其余（NaN/Infinity/负/越界/非数字）→ null。 */
function toPercent(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  if (raw < 0 || raw > PERCENT_MAX) return null;
  return raw;
}

/** 非负整数计数；小数向下取整（执行器报的是整数，脏值不放大）。 */
function toCount(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null;
  return Math.floor(raw);
}

/** 三态布尔：只有真正的 `true` / `false` 才算上报（缺席 = null 未上报）。 */
export function parseRegistrationConflict(raw: unknown): boolean | null {
  if (raw === true) return true;
  if (raw === false) return false;
  return null;
}

/** 执行器自评状态；`ok`（python 的存活语义）**不**映射成 healthy。 */
function toHealthStatus(raw: unknown): 'healthy' | 'degraded' | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (value === 'healthy') return 'healthy';
  if (value === 'degraded' || value === 'unhealthy') return 'degraded';
  return null;
}

/** 同义键取值：node 用 `cpuUsage`/`memUsage`，python 用 `cpu`/`mem`（数值语义相同）。 */
function pickKey(record: Record<string, unknown>, primary: string, alias?: string): unknown {
  if (primary in record) return record[primary];
  return alias ? record[alias] : undefined;
}

/** `workerStats: Record<task, {running, queueSize}>` → 聚合；非对象 → null。 */
function toWorkerStats(raw: unknown): ExecutorWorkerStats | null {
  if (!isRecord(raw)) return null;
  const keys = Object.keys(raw);
  let running = 0;
  let queueSize = 0;
  for (const key of keys) {
    const item = raw[key];
    if (!isRecord(item)) continue; // 坏条目不计入合计，但条目数如实保留
    running += toCount(item.running) ?? 0;
    queueSize += toCount(item.queueSize) ?? 0;
  }
  return { entries: keys.length, running, queueSize };
}

/** 空投影（读取失败/未取到时用：全部 null，绝不冒充 0）。 */
export function emptyExecutorHealthProjection(): ExecutorHealthProjection {
  return {
    cpuUsage: null,
    memUsage: null,
    diskUsage: null,
    status: null,
    runningTasks: null,
    maxConcurrentTasks: null,
    workerStats: null,
    registrationConflict: null,
  };
}

/**
 * `/health` 载荷 → 白名单投影（**永不抛错**）。
 *
 * 非对象载荷、缺字段、类型不对、越界值一律归 `null`；未在白名单里的键（
 * `address` / `tokenValid` / `timestamp` / `lastHeartbeat` …）**不透出**——
 * 面板和状态页要的是资源与并发，不是把这台机器的地址再复制一份到界面上。
 */
export function projectExecutorHealthPayload(raw: unknown): ExecutorHealthProjection {
  if (!isRecord(raw)) return emptyExecutorHealthProjection();
  return {
    cpuUsage: toPercent(pickKey(raw, 'cpuUsage', 'cpu')),
    memUsage: toPercent(pickKey(raw, 'memUsage', 'mem')),
    diskUsage: toPercent(raw.diskUsage),
    status: toHealthStatus(raw.status),
    runningTasks: toCount(raw.runningTasks),
    maxConcurrentTasks: toCount(raw.maxConcurrentTasks),
    workerStats: toWorkerStats(raw.workerStats),
    registrationConflict: parseRegistrationConflict(raw.registrationConflict),
  };
}

/** 读取失败的结构化原因（渲染层只判 `ok`，文案留在面板的固定键上）。 */
export type ExecutorHealthFailureCode =
  | 'port-invalid'
  | 'timeout'
  | 'unreachable'
  | 'http-error'
  | 'bad-payload';

export interface ExecutorHealthFailure {
  ok: false;
  code: ExecutorHealthFailureCode;
  error: string;
}

export interface ExecutorHealthReadOk {
  ok: true;
  data: ExecutorHealthProjection;
}

export type ExecutorHealthReadResult = ExecutorHealthReadOk | ExecutorHealthFailure;

export interface ExecutorHealthFetchTarget {
  host: string;
  port: number;
  path: string;
  timeoutMs: number;
}

export interface ExecutorHealthHttpResponse {
  status: number;
  body: string;
}

/**
 * 可注入的取值器（selftest 用假 fetcher 覆盖超时/坏 JSON/非 200，
 * 不必真起执行器进程；真实实现见 `loopbackHealthFetcher`）。
 */
export type ExecutorHealthFetcher = (
  target: ExecutorHealthFetchTarget,
) => Promise<ExecutorHealthHttpResponse>;

/** 回环端口合法性（运行时依赖层已用既有的 normalizeHeartbeatPort 兜默认端口）。 */
export function normalizeLoopbackPort(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const port = Math.round(raw);
  if (port < 1 || port > 65535) return null;
  return port;
}

function failure(code: ExecutorHealthFailureCode, error: string): ExecutorHealthFailure {
  return { ok: false, code, error };
}

/** 错误 → 结构化原因（只按消息分类，不解析平台错误码：两平台文案不同）。 */
function classifyFetchError(raw: unknown): ExecutorHealthFailure {
  const message = raw instanceof Error && raw.message ? raw.message : String(raw ?? '');
  const lower = message.toLowerCase();
  if (lower.includes('timeout') || lower.includes('timedout')) {
    return failure('timeout', message || 'timeout');
  }
  return failure('unreachable', message || 'unreachable');
}

/**
 * 回环 GET `/health` 并投影。
 *
 * 失败路径一律返回结构化结果（端口非法 / 超时 / 连不上 / 非 2xx / 坏 JSON），
 * **不抛**：健康面取数失败必须能被面板显示成「指标不可用」，而不是把页面炸掉。
 */
export async function readExecutorHealth(options: {
  port: unknown;
  timeoutMs?: number;
  /** 注入假 fetcher（selftest）；缺省走回环 http。 */
  fetch?: ExecutorHealthFetcher;
}): Promise<ExecutorHealthReadResult> {
  const port = normalizeLoopbackPort(options.port);
  if (port === null) return failure('port-invalid', '执行器端口不可用');
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : EXECUTOR_HEALTH_TIMEOUT_MS;

  let response: ExecutorHealthHttpResponse;
  try {
    response = await (options.fetch ?? loopbackHealthFetcher)({
      host: EXECUTOR_HEALTH_HOST,
      port,
      path: EXECUTOR_HEALTH_PATH,
      timeoutMs,
    });
  } catch (err: unknown) {
    return classifyFetchError(err);
  }

  if (!Number.isFinite(response.status) || response.status < 200 || response.status >= 300) {
    return failure('http-error', `HTTP ${String(response.status)}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body) as unknown;
  } catch {
    return failure('bad-payload', '响应不是合法 JSON');
  }
  if (!isRecord(parsed)) return failure('bad-payload', '响应不是对象');
  return { ok: true, data: projectExecutorHealthPayload(parsed) };
}

/** 真实取值器：127.0.0.1 回环 GET，短超时，读完即销毁（不挂连接池）。 */
export function loopbackHealthFetcher(target: ExecutorHealthFetchTarget): Promise<ExecutorHealthHttpResponse> {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { hostname: target.host, port: target.port, path: target.path, timeout: target.timeoutMs },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
          // 防御：执行器不该回大载荷；超过 256KB 视为坏响应（避免面板取数把内存吃掉）。
          if (body.length > 262144) {
            req.destroy();
            reject(new Error('payload too large'));
          }
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        res.on('error', (err: Error) => reject(err));
      },
    );
    req.on('error', (err: Error) => reject(err));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`timeout after ${target.timeoutMs}ms`));
    });
  });
}

/**
 * `/health/admin-status` 的**三态判定**（C1）。
 *
 * 只回答两个事实，判定规则本身留在 `ExecutorProcess.applyAdminStatus`（迟滞状态在
 * 那边）：`verdict`（要不要推进在线/离线）+ `conflict`（409 三态）。
 *
 * 关键语义（r67 C1 原文）：`heartbeatStatus` 表示「最近一次心跳的结果」，而 409
 * 冲突场景恰恰是**心跳成功、令牌取不到**（静态 token 心跳照常 201）。所以
 * `registrationConflict === true` **不得**改动 verdict 的在线判定（它只在面板/
 * 托盘显形）；`undefined` / 非 boolean **不得**被当成 false 而把状态降级。
 */
export interface AdminStatusDecision {
  /** 'online' / 'failed' = 推进对应判定；null = 维持现状（不降级、不越权断言在线）。 */
  verdict: 'online' | 'failed' | null;
  /** 冲突三态：true / false / null（键缺席或非 boolean = 未上报）。 */
  conflict: boolean | null;
}

export function decideAdminStatus(data: unknown): AdminStatusDecision | null {
  if (!isRecord(data)) return null;
  const conflict = parseRegistrationConflict(data.registrationConflict);
  if (data.heartbeatStatus === 'ok') return { verdict: 'online', conflict };
  // 与既有实现逐字同一判据（大小写不敏感会改变行为，故保持严格相等）。
  if (data.heartbeatStatus === 'failed' || data.registration === 'failed') {
    return { verdict: 'failed', conflict };
  }
  return { verdict: null, conflict };
}
