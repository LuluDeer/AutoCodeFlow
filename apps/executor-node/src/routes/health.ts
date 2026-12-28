import { Router, Request, Response } from 'express';
import { z } from 'zod';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import * as http from 'http';
import * as https from 'https';
import { config, EXECUTOR_VERSION, PROTOCOL_VERSION } from '../config';
import { getCurrentAdminUrl } from '../admin-client';
import { runningCount } from '../scheduler';
import { taskWorkerManager } from '../task-worker';
import { getExecutorAuthToken } from './logs';
import {
  getAdminStatus,
  getHeartbeatState,
  isRegistrationConflictActive,
  recordHeartbeat,
  setAdminApiReachable,
} from '../heartbeat-state';
import { isExecutorShuttingDown } from '../shutdown-state';
import { isExecutorDraining } from '../drain-state';
// A3-C：就绪探针出参必经生成的协议 schema（契约不再只是被测试引用的产物）。
import {
  AdminStatusSchema,
  HealthReadyResponseSchema,
  HealthStatusSchema,
} from '../generated/protocol.schemas';

/**
 * A3-C：/health/ready 的载荷必须满足 executor-protocol 的 HealthReadyResponse
 * （status ∈ ready/not_ready）。构造方就是本文件，校验失败 = 服务端把探针形状
 * 改漂移了，直接 500 让 K8s/LB 与监控看见，而不是静默发出一个 LB 无法理解的状态。
 */
function sendReady(
  res: Response,
  code: 200 | 503,
  payload: { status: 'ready' | 'not_ready'; reason?: string; [k: string]: unknown },
): void {
  const checked = HealthReadyResponseSchema.safeParse(payload);
  if (!checked.success) {
    const where = checked.error.issues[0]?.path.join('.') || '(root)';
    throw new Error(
      `readiness 响应违反 executor-protocol 协议，位置 ${where}：` +
        checked.error.issues[0]?.message,
    );
  }
  res.status(code).json(payload);
}

/**
 * R67-C4（Wave31）：`/health` 与 `/health/admin-status` 的**出站自校验**。
 *
 * 与 {@link sendReady} 同一条纪律：构造方就是本文件，形状漂移（改字段名 / 多一个
 * 键 / 少一个必填键 / 状态枚举多出第四种取值）必须在这里抛错变成 500，而不是
 * 静默发出一个桌面解析不了的载荷。
 *
 * 为什么这两条以前没有：`/health` 与 `/health/admin-status` 一直是裸 `res.json`，
 * 而 `/health/admin-status` 恰恰是桌面**在线/离线判定的唯一结构化判据**
 * （executor-desktop main/executor-process.ts 的 applyAdminStatus 轮询它）——
 * 它是桌面最依赖的执行器端点，却恰好是唯一没有契约兜底的端点。一旦改字段名，
 * 桌面会静默退回日志文本正则匹配（executor-process.ts 明写这是要消灭的形态）。
 *
 * 两个 schema 的严格度不同，是刻意对齐**两端实现**：
 *   · `HealthStatus` 是 looseObject（两端各有对方没有的可选键，见协议 D-1..D-4）；
 *   · `AdminStatus` 是 strictObject（两端都恰好发这 10 个键，多一个即漂移）。
 */
export function sendCheckedPayload(
  res: Response,
  payload: Record<string, unknown>,
  schema: z.ZodType,
  endpoint: string,
  schemaName: string,
): void {
  const checked = schema.safeParse(payload);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    const where = issue ? issue.path.join('.') || '(root)' : '(root)';
    throw new Error(
      `${endpoint} 响应违反 executor-protocol 的 ${schemaName}，位置 ${where}：${issue?.message ?? '未知'}`,
    );
  }
  res.json(payload);
}

// Re-exported for existing importers; the state lives in heartbeat-state.
export { recordHeartbeat };

export function buildAdminHealthPath(adminUrl: URL): string {
  const basePath = adminUrl.pathname.replace(/\/+$/, '');
  if (!basePath || basePath === '/') return '/api/health';
  if (basePath.endsWith('/api')) return `${basePath}/health`;
  return `${basePath}/api/health`;
}

export function buildAdminHealthRequestOptions(adminUrl: URL) {
  const isHttps = adminUrl.protocol === 'https:';
  return {
    hostname: adminUrl.hostname,
    port: adminUrl.port || (isHttps ? 443 : 80),
    path: buildAdminHealthPath(adminUrl),
    method: 'GET',
    timeout: 3000,
  };
}

/**
 * Resolve the primary admin-api URL to probe for health/readiness:
 *  1. `getCurrentAdminUrl()` — active HA replica from `admin-client` (respects
 *     `ADMIN_API_URLS` and live failover state);
 *  2. `config.adminApiUrls[0]` — configured `ADMIN_API_URLS` before `initAdminClients`;
 *  3. `config.adminApiUrlExternal` — explicit external callback/public URL;
 *  4. `config.adminApiUrlInternal` -> `config.adminApiUrl` -> localhost fallback.
 */
export function resolveAdminHealthUrl(): URL {
  const current = getCurrentAdminUrl();
  const configuredHaUrl = Array.isArray(config.adminApiUrls)
    ? config.adminApiUrls.find((u) => typeof u === 'string' && u.trim().length > 0)
    : undefined;
  const raw =
    current ||
    configuredHaUrl ||
    config.adminApiUrlExternal ||
    config.adminApiUrlInternal ||
    config.adminApiUrl ||
    'http://localhost:3000';
  return new URL(raw);
}

function probeAdminHealthUrl(adminUrl: URL): Promise<boolean> {
  return new Promise((resolve) => {
    const reqOptions = buildAdminHealthRequestOptions(adminUrl);
    const requestImpl = adminUrl.protocol === 'https:' ? https.request : http.request;
    const req = requestImpl(reqOptions, (res) => {
      res.resume();
      resolve(res.statusCode !== undefined && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end();
  });
}

export async function checkAdminApi(): Promise<boolean> {
  let primaryUrl: URL;
  try {
    primaryUrl = resolveAdminHealthUrl();
  } catch {
    return false;
  }
  if (await probeAdminHealthUrl(primaryUrl)) {
    return true;
  }
  // If ADMIN_API_URL_EXTERNAL is explicitly configured and differs from the
  // probed URL (e.g. startup initialized admin-client from internal default),
  // probe it as a secondary check so external-only deployments report ready.
  const externalRaw = config.adminApiUrlExternal?.trim();
  if (externalRaw) {
    try {
      const externalUrl = new URL(externalRaw);
      if (externalUrl.href !== primaryUrl.href) {
        return await probeAdminHealthUrl(externalUrl);
      }
    } catch {
      return false;
    }
  }
  return false;
}

export const healthRouter = Router();

// E-20（DEEP_REVIEW 0ef3bbe）：node /health 旧实现用 os.loadavg()[0] 报 CPU
// —— loadavg 在 Windows 恒为 [0,0,0]，导致 CPU 指标恒 0、degraded 判定在 Windows
// 上失真。改为对 os.cpus() 累计 times 做相邻采样差分得到真实 CPU 占用百分比
// （跨平台，Windows/Linux/macOS 一致），与 python /health 用的 psutil.cpu_percent()
// 口径对齐。首次调用无基线返回 0（不告警），第二次起有真实差分。
let prevCpuSample: { busy: number; total: number } | null = null;

/** Reset the CPU sampling baseline (test hook — mirrors
 *  scheduler's resetVersionDriftWarnStateForTest). */
export function resetCpuSampleForTest(): void {
  prevCpuSample = null;
}

export function sampleCpuPercent(readCpus: () => os.CpuInfo[] = os.cpus): number {
  let user = 0;
  let sys = 0;
  let idle = 0;
  for (const c of readCpus()) {
    user += c.times.user;
    sys += c.times.sys;
    idle += c.times.idle;
  }
  const busy = user + sys;
  const total = busy + idle;
  if (prevCpuSample === null) {
    prevCpuSample = { busy, total };
    return 0;
  }
  const dTotal = total - prevCpuSample.total;
  const dBusy = busy - prevCpuSample.busy;
  prevCpuSample = { busy, total };
  if (dTotal <= 0) return 0;
  return Math.min(100, (dBusy / dTotal) * 100);
}

// E-20（DEEP_REVIEW 0ef3bbe）：statfsSync('/') 在 Windows 可能失败（根盘符解析
// 差异），旧实现 catch 返回 -1 并依赖调用方特判。改为显式返回 null，响应里
// 直接上报 null（而非 -1/缺省），让运维/监控明确「指标不可用」而非误读为「0% 占用」。
function getDiskUsage(): number | null {
  try {
    // statfsSync fields: blocks (total), bfree/bavail (free blocks)
    const stats = fs.statfsSync(process.platform === 'win32' ? process.cwd().split(path.sep)[0] + path.sep : '/');
    if (!stats.blocks) return null;
    const used = (stats.blocks - stats.bavail) / stats.blocks;
    return used * 100;
  } catch {
    return null;
  }
}

healthRouter.get('/health', async (_req: Request, res: Response) => {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const cpuUsage = sampleCpuPercent();
  const memUsage = ((totalMem - freeMem) / totalMem) * 100;
  const diskUsage = getDiskUsage();

  // Check admin-api connectivity and update cached state
  const reachable = await checkAdminApi();
  setAdminApiReachable(reachable);

  // E-20（DEEP_REVIEW 0ef3bbe）：diskUsage 为 null（Windows 等无法 statfs 根盘）
  // 时不参与 degraded 判定，避免「指标不可用」被误判成「磁盘爆满」。
  const diskOk = diskUsage === null || diskUsage < 90;
  const isHealthy = cpuUsage < 80 && memUsage < 80 && diskOk;

  const payload: Record<string, unknown> = {
    status: isHealthy ? 'healthy' : 'degraded',
    appName: config.appName,
    address: config.executorAddress,
    cpuUsage: Math.round(cpuUsage * 100) / 100,
    memUsage: Math.round(memUsage * 100) / 100,
    diskUsage: diskUsage === null ? null : Math.round(diskUsage * 100) / 100,
    runningTasks: runningCount(),
    maxConcurrentTasks: config.maxConcurrentTasks,
    workerStats: taskWorkerManager.getStats(),
    adminApiReachable: reachable,
    tokenValid: !!getExecutorAuthToken(),
    // P1-1: /token 409 慢性冲突态——自最近一次 409 起持续至成功取回 token。
    // 旧实现下该场景完全静默（静态 token 心跳照常 201），运维只能靠翻执行器
    // 日志的「fetchToken failed: 409」发现；现 health 面直接可见。
    registrationConflict: isRegistrationConflictActive(),
    draining: isExecutorDraining(),
    lastHeartbeat: getHeartbeatState().lastHeartbeatTime,
    timestamp: new Date().toISOString(),
  };
  sendCheckedPayload(res, payload, HealthStatusSchema, '/health', 'HealthStatus');
});

healthRouter.get('/health/live', (_req: Request, res: Response) => {
  res.status(200).send('OK');
});

/**
 * F-2（中台↔执行器深度审查）：结构化 admin 连通性视图，供桌面客户端
 * （executor-desktop）语义解析，替代对 executor-node stdout/stderr 日志文案的
 * 正则匹配（'Registered to admin-api' / 'Heartbeat succeeded' 等——日志一经
 * i18n/重构即让桌面状态推断静默失效，托盘显示「在线」但执行器实际已离线）。
 *
 * 判定契约（desktop 侧按此消费）：
 * - `registration === 'failed'` 或 `heartbeatStatus === 'failed'` → 离线
 *   （admin 面不可达/注册被拒，即便本地 /health/live 存活）；
 * - `heartbeatStatus === 'ok'` → 在线（admin 面心跳已确认）；
 * - `unknown`（启动早期或从未成功）→ 维持现状，不得据「未知」降级为离线。
 *
 * 本端点**不**做网络探测（/health 与 /health/ready 的 checkAdminApi 才探）；
 * 它只回读主循环已写入的心跳/注册状态，是纯读端点（廉价、可高频轮询）。
 */
healthRouter.get('/health/admin-status', (_req: Request, res: Response) => {
  const { registration, heartbeatStatus, lastHeartbeatTime, adminApiReachable } =
    getAdminStatus();
  const payload: Record<string, unknown> = {
    registered: registration === 'registered',
    registration,
    heartbeatStatus,
    lastHeartbeatTime,
    adminApiReachable,
    // P1-1: /token 409 冲突态（与 /health 同源，桌面结构化消费）。
    registrationConflict: isRegistrationConflictActive(),
    executorVersion: EXECUTOR_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    uptimeSec: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  };
  sendCheckedPayload(res, payload, AdminStatusSchema, '/health/admin-status', 'AdminStatus');
});

// E-20（DEEP_REVIEW 0ef3bbe）：就绪探针规范路径统一为 /health/ready（与 admin-api
// /api/health/ready、executor-python 同步新增的 /health/ready 对齐）；python 旧路径
// /health/readiness 保留为 deprecated alias 一个版本。CPU 判定同样改用跨平台
// sampleCpuPercent()，不再用 Windows 恒 0 的 os.loadavg()[0]。
healthRouter.get('/health/ready', readyHandler);

// R67-C5（Wave31）：**探针路径对称**。python 早于规范路径发布了 `/health/readiness`
// （E-20 的遗留 alias）；而 node 此前只有规范路径 `/health/ready` ⇒ 任何「同一套
// 探针宿主管两种执行器」的场景里，按容器惯例写成 /health/readiness 的存量配置在
// node 上 404。很多探针实现把 404 读成「路径错」直接判死（不是「不健康」），既
// 没有 ready/not_ready 语义可看，也不会有正确的告警。
//
// 这里补的是 **deprecated alias**：与 /health/ready **同一个 handler**（绝不复制
// 判定逻辑，只登记第二个路径），保留一版；删除时与 python 侧同批，并同步删掉
// protocol.json 的 readiness.probePaths.deprecatedAliases 条目。
healthRouter.get('/health/readiness', readyHandler);
healthRouter.get('/ready', readyHandler);

/**
 * 就绪探针的唯一实现（`/health/ready` 与 `/health/readiness` 共用）。
 *
 * 以函数声明形式放在注册点之后是刻意的（函数声明会提升）：`/health/ready` 的
 * 注册行保持原样不动，而 scripts/check-handwritten-copies.mjs 的
 * `health-status-enum` 条目正是从 `healthRouter.get('/health/ready'` 起扫到文件尾
 * 收集 `status: <引号字面量>` 的集合——把判定体挪到注册行**之前**会让那个集合
 * 变空，守卫会判「抽不到 ⇒ 结构红」。
 */
async function readyHandler(_req: Request, res: Response): Promise<void> {
  // NETOPT-C P3: drain 窗口内探活不得认为可接流——停机中一律 not_ready（LB
  // 摘流），与 admin-api /api/health/ready 对等语义。
  if (isExecutorShuttingDown()) {
    sendReady(res, 503, { status: 'not_ready', reason: '执行器正在停机' });
    return;
  }
  if (isExecutorDraining()) {
    sendReady(res, 503, { status: 'not_ready', reason: '执行器正在排空' });
    return;
  }
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const cpuUsage = sampleCpuPercent();
  const memUsage = ((totalMem - freeMem) / totalMem) * 100;

  // A3（executor-protocol）：判定维度与 python 侧对齐为「资源 + admin 连通性」。
  // 此前 node 只看资源、python 只看 admin 连通性——各缺一块：node 在 admin 不可达
  // 时照样报 ready（回调发不出去却继续接任务），python 在 CPU 打满时照样报 ready。
  // 状态码与 payload 形状三方统一（ready→200 / not_ready→503，见 protocol.json）。
  const reachable = await checkAdminApi();
  setAdminApiReachable(reachable);

  if (!reachable) {
    let healthPath = '/api/health';
    try {
      healthPath = buildAdminHealthPath(resolveAdminHealthUrl());
    } catch {
      // Invalid URL — keep default path string for readiness reason.
    }
    sendReady(res, 503, {
      status: 'not_ready',
      reason: `admin-api 不可达（${healthPath}）`,
    });
  } else if (cpuUsage >= 90 || memUsage >= 90) {
    sendReady(res, 503, { status: 'not_ready', reason: '资源占用过高' });
  } else {
    sendReady(res, 200, { status: 'ready' });
  }
}
