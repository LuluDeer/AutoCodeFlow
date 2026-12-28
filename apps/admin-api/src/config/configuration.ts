import { parseAllowedOrigins } from "../common/utils/cors-origin.util";
import { buildPgSessionTimezoneOption } from "../common/utils/pg-session-timezone.util";
import { resolveRequestTimeoutMs } from "../common/utils/artifact-upload-timeout-contract.util";
import { EXECUTOR_PULL_WAIT_DEFAULT_MS } from "../common/utils/executor-pull-wait-contract.util";
import {
  parseOtlpHeaders,
  parseOtelTimeoutMs,
} from "../common/tracing/otel-tracing.options";

/**
 * DB_POOL_SIZE 解析 + fail-fast（最小值 2）。
 *
 * 为什么不是 1：`SystemConfigService.withAdvisoryLock` 会从连接池**独占一条
 * 连接**执行 `pg_advisory_lock`（session 级锁，回调返回前不归还）；而锁内回调
 * 的写（如 AI provider 注册表的 `upsert`）走服务仓储，需要**再借一条**池连接。
 * pool=1 时持锁 runner 占满唯一连接、锁内写等第二条连接 ⇒ 客户端连接池自锁：
 * 未配置 acquire timeout 时永久挂起；本仓库默认 `connectionTimeoutMillis=5000`
 * 时表现为约 5s 后 `timeout exceeded when trying to connect`（错误信息完全
 * 指不到根因）。宁可启动失败，也不要在运行期挂起/超时。
 *
 * 并发边界：每个执行中的 `withAdvisoryLock`（含在 PG 上等待同一把锁的请求）
 * 各占 1 条持锁连接，锁内写再占 1 条；N 个不同键最坏 ≈ 2N 条连接（同键等待
 * 者各占 1 条时约 N+1 条），池容量应按实际并发留余量（默认 20）。
 */
export function resolveDbPoolSize(raw: string | undefined): number {
  const poolSize = parseInt(raw || "20", 10);
  if (!Number.isInteger(poolSize) || poolSize < 2) {
    throw new Error(
      `[AutoFlow] DB_POOL_SIZE 必须 ≥ 2（当前值: ${raw ?? "未设置"}）。` +
        "配置注册表的 advisory lock 会独占 1 条数据库连接，锁内写还需 1 条；" +
        "pool=1 会在运行时连接池自锁（挂起，或 5s 后 timeout exceeded when trying to connect），故启动即拒绝。",
    );
  }
  return poolSize;
}

/** SEC-01: access token TTL 硬上限 24h（1d）。 */
export const JWT_EXPIRES_IN_MAX_MS = 24 * 60 * 60 * 1000;

const JWT_EXPIRES_IN_DURATION_RE = /^(\d+)(s|m|h|d)$/;

const JWT_EXPIRES_IN_UNIT_MS: Record<string, number> = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

/**
 * SEC-01: access token TTL（JWT_EXPIRES_IN）时长格式 + 上限校验。
 *
 * 支持 ms 风格后缀：s / m / h / d（如 30s、15m、1h、1d）。
 * 上限 24h（1d）——access token 寿命越长，登出 / 停用后的撤销窗口越大；
 * 更长 TTL 的需求应走 refresh 轮换，而不是把 access 令牌做成长效令牌。
 *
 * 返回毫秒数；格式非法或超限时抛 Error（调用方按环境决定 fail-fast 行为）。
 */
export function parseJwtExpiresIn(raw: string | undefined): number {
  const value = (raw ?? "").trim();
  const match = JWT_EXPIRES_IN_DURATION_RE.exec(value);
  if (!match) {
    throw new Error(
      `[AutoFlow] JWT_EXPIRES_IN 时长格式非法：'${raw}'（支持 15m / 1h / 1d 等 s/m/h/d 后缀）`,
    );
  }
  const amount = Number(match[1]);
  const ms = amount * JWT_EXPIRES_IN_UNIT_MS[match[2]];
  if (ms > JWT_EXPIRES_IN_MAX_MS) {
    throw new Error(
      `[AutoFlow] JWT_EXPIRES_IN 不得超过 24h（1d）；实际为 '${raw}'`,
    );
  }
  return ms;
}

/** Redis Sentinel / Cluster 节点地址。 */
export interface RedisEndpoint {
  host: string;
  port: number;
}

/**
 * 解析逗号分隔的 `host:port` 列表（`REDIS_SENTINEL_HOSTS` / `REDIS_CLUSTER_NODES`）。
 *
 * 支持 `host:port`（IPv4 / 主机名）与 `[::1]:port`（IPv6）；端口须为 1~65535 整数。
 * 防御性校验：非法条目逐条丢弃（单条手滑不让整台控制面启动失败），
 * 未设置 / 空串 / 全部非法 → `undefined`（视为未配置，不触发拓扑切换）。
 */
export function parseRedisEndpointList(
  raw: string | undefined,
): RedisEndpoint[] | undefined {
  if (typeof raw !== "string") return undefined;
  const endpoints: RedisEndpoint[] = [];
  for (const part of raw.split(",")) {
    const item = part.trim();
    if (!item) continue;
    let host = "";
    let portRaw = "";
    if (item.startsWith("[")) {
      const match = /^\[([0-9a-fA-F:.%]+)\]\s*:\s*(\S+)$/.exec(item);
      if (!match) continue;
      host = match[1];
      portRaw = match[2];
    } else {
      const colon = item.indexOf(":");
      if (colon <= 0 || item.indexOf(":", colon + 1) !== -1) continue;
      host = item.slice(0, colon).trim();
      portRaw = item.slice(colon + 1).trim();
    }
    if (!host || !/^\d+$/.test(portRaw)) continue;
    // 拒绝非主机名字符（URL/凭据/空白混入如 `evil.com/path`、`user@host`）
    if (/[\s/@?#]/.test(host)) continue;
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    endpoints.push({ host, port });
  }
  return endpoints.length > 0 ? endpoints : undefined;
}

/**
 * admin-api 视角的 PyPI registry **基址**（不含 `/simple/`）。
 *
 * 为什么需要这个函数而不是直接读一个 env：同一个上游在两侧的 URL 语义不同——
 *   · 执行器：`PYPI_REGISTRY_URL` 是 `pip --index-url` 语义，**带** `/simple/`；
 *   · admin：registry.controller 自己拼 `${base}/simple/`，**不能**带。
 * 直接复用会拼成 `/simple//simple/`（实测上游 404）。故：
 *   1. `ADMIN_PYPI_REGISTRY_URL` 显式给出基址时优先（部署方完全控制）；
 *   2. 否则从 `PYPI_REGISTRY_URL` 剥掉尾部 `/simple`（含 `/simple/`）派生；
 *   3. 都没有 → compose 内网服务名；容器外部署需显式设键。
 *
 * 空串视为「未设置」：`.env.example` 用 `PYPI_REGISTRY_URL=` 表达「回落官方源」，
 * 那是**执行器**的语义；admin 的列表代理没有「官方源」概念（它是私有仓管理面），
 * 空串时保持既有回退，避免把空 URL 拼成 `/simple/`。
 */
function resolveAdminPypiUrl(): string {
  const explicit = (process.env.ADMIN_PYPI_REGISTRY_URL || "").trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const shared = (process.env.PYPI_REGISTRY_URL || "").trim();
  if (shared) {
    return shared.replace(/\/+$/, "").replace(/\/simple$/, "");
  }
  return "http://localhost:8003";
}

/**
 * 配置读取规约（ARCH-27 配置中心收口）
 *
 * 1. 新增配置必须先在 app.module.ts 的 ConfigModule validationSchema（Joi）
 *    注册，再在本文件映射为配置对象；运行时消费方一律注入 ConfigService 并
 *    以 `configService.get("section.key")` 读取。
 * 2. 禁止在业务代码中直读 process.env —— .eslintrc.js 的
 *    no-restricted-properties 规则已封禁，违规会导致 lint 失败。
 * 3. 直读豁免清单（维护位置：.eslintrc.js overrides，每处带理由注释）：
 *    - 本文件（configuration.ts）：唯一合法的 env → 配置映射层（ConfigModule load）；
 *    - src/config/env.ts（getEnvVar）：模块求值期/无 DI 场景的唯一收口 util，
 *      背景是 W-22 前科 —— 装饰器参数求值早于 ConfigModule 生命周期，
 *      main.ts 已在 import app.module 前预载 .env（见 main.ts 头部注释）；
 *    - src/main.ts：bootstrap 预载段（W-22 修复现场，先于 DI 存在）；
 *    - 测试/spec 文件（spec 与 test 目录）：fixture 需直接操纵 env。
 * 4. Joi 未注册但本文件读取的 env 属于审计缺口，发现即补注册
 *    （ARCH-27 已补：LOGIN_THROTTLE_LIMIT、REQUEST_TIMEOUT_MS、
 *    INITIAL_ADMIN_PASSWORD/EMAIL、LOG_RETENTION_DAYS、API_BASE_URL、
 *    APP_PROTOCOL、DB_POOL_SIZE、EXECUTOR_HEARTBEAT_*、LOG_STORAGE_*、
 *    R-12: ADMIN_API_URL→app.adminApiUrl、NPM_REGISTRY_URL→registry.npm.url、
 *    METRICS_STREAM_*、EXECUTIONS_STREAM_IDLE_PING_MS）。
 */
/**
 * E-02（D-33 / D-34）：`TASK_LOG_READ_SCOPE_SUNSET` 的解析（ISO 日期 / 日期时间）。
 *
 * ## 为什么「解析失败按未配置」而不是启动失败
 *
 * SUNSET 是**治理提醒**（compat 档的截止日期），不是功能开关：一个手滑写成
 * `2026-13-01` 的日期不该让整台控制面起不来。解析失败 → `undefined`（等价
 * 未配置）+ 一条 `console.warn`，由启动检查按「未配置」处理（不打过期 error）。
 * 与之相对，`TASK_LOG_READ_SCOPE` 本身是**功能开关**，非法值由 Joi 直接拒绝
 * 启动（枚举校验），不会静默回落——两者的失败姿态刻意不同。
 *
 * ## 为什么必须严格 ISO 前缀校验
 *
 * `Date.parse` 对非 ISO 文本（`"2026-12-31 23:59"`、`"Dec 31 2026"`）在不同
 * 运行时/时区下行为不一致，甚至可能被本地时区解释。这里先按
 * `YYYY-MM-DD[THH:mm[:ss[.sss]][Z|±HH:mm]]` 校验，再 `Date.parse` 验证日历
 * 合法性（`2026-02-31` 会被 `Date.parse` 归一成 3 月，必须判非法）。
 *
 * 返回值统一为 `toISOString()` 形态（UTC），供启动检查直接 `Date.parse`；
 * 日期形态按 UTC 零点解释（`2026-12-31` = UTC 2026-12-31T00:00:00Z）。
 */
export function parseTaskLogReadSunset(
  raw: string | undefined,
): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
      value,
    );
  if (!match) {
    console.warn(
      `[AutoFlow] WARNING: TASK_LOG_READ_SCOPE_SUNSET="${raw}" 不是合法 ISO 日期/日期时间（如 2026-12-31 或 2026-12-31T23:59:59Z），按未配置处理`,
    );
    return undefined;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  const millis = Number((match[7] ?? "0").padEnd(3, "0"));
  const zone = match[8];
  let offsetMinutes = 0;
  if (zone && zone !== "Z") {
    const sign = zone.startsWith("-") ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    offsetMinutes =
      sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2)));
  }
  const localMs = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  // 日历合法性：Date.UTC 会把 2026-02-31 归一成 3 月，必须逐字段回读比对。
  const local = new Date(localMs);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    local.getUTCFullYear() !== year ||
    local.getUTCMonth() !== month - 1 ||
    local.getUTCDate() !== day ||
    local.getUTCHours() !== hour ||
    local.getUTCMinutes() !== minute ||
    local.getUTCSeconds() !== second
  ) {
    console.warn(
      `[AutoFlow] WARNING: TASK_LOG_READ_SCOPE_SUNSET="${raw}" 日历值非法（如 2026-02-31），按未配置处理`,
    );
    return undefined;
  }
  return new Date(localMs - offsetMinutes * 60_000).toISOString();
}

export default () => ({
  app: {
    port: parseInt(process.env.PORT, 10) || 3105,
    nodeEnv: process.env.NODE_ENV || "development",
    protocol: process.env.APP_PROTOCOL || "http",
    // F-13（本轮审计）: 日志级别映射（Joi 已注册 LOG_LEVEL，此处补 ARCH-27
    // 收口）——main.ts 的 JSON logger 按此节构造 logLevels；缺省 info。
    logLevel: process.env.LOG_LEVEL || "info",
    // ARCH-27: 全局请求超时（REQUEST_TIMEOUT_MS）—— 此前由
    // timeout.interceptor 在模块求值期直读 process.env（W-22 风险模式），
    // 现注册后由拦截器经 ConfigService 读取，默认 30s。
    // R15 · task-58：解析改走 resolveRequestTimeoutMs()——它额外强制
    // 「严格小于客户端上传超时」，配错即拒绝启动（见该函数头注）。
    requestTimeoutMs: resolveRequestTimeoutMs(process.env.REQUEST_TIMEOUT_MS),
    // ARCH-27: 对外可达的基础 URL —— application.controller 生成 executor
    // 可拉取的 packageUrl 时 fail-fast 校验所需，此前未注册（审计缺口）。
    apiBaseUrl: process.env.API_BASE_URL || "",
    // R-12（DEEP_REVIEW 0ef3bbe）: 执行器可回连的 Admin API 对外基址。此前由
    // executor.service.getInstallCmd / executor-package.service.push 经
    // configService.get("ADMIN_API_URL") 裸读——既未在本文件映射也未在 Joi
    // 注册，靠 ConfigService 的 process.env 回退兜住；env 名 typo 时静默取空，
    // install-cmd / package-push 运行时才 503。现收编到 app 节：空 = 未配置，
    // 运行时在相关端点 fail-fast 503（行为不变）；Joi 注册后配置值若非法
    // （非 http(s) URL）启动即拒绝。
    adminApiUrl: process.env.ADMIN_API_URL || "",
    // ARCH-27: TRUST_PROXY 在此登记注册（Joi 已有 schema）。main.ts 仍在
    // bootstrap 期直读（豁免，见 main.ts 头部），注册用于文档化与后续收口。
    trustProxy: process.env.TRUST_PROXY === "true",
    // ARCH-27: OS/容器注入的进程标识（非部署配置，无需 Joi 注册；
    // metrics.instance.hostname 展示用，此前 metrics.service 直读 process.env）。
    hostname: process.env.HOSTNAME ?? "",
  },
  database: {
    host: process.env.DB_HOST || "localhost",
    port: parseInt(process.env.DB_PORT, 10) || 5432,
    username: process.env.DB_USERNAME || "postgres",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_DATABASE || "autocodeflow",
    poolSize: resolveDbPoolSize(process.env.DB_POOL_SIZE),
    // ARCH-006: synchronize 不再依赖 NODE_ENV 推断，改为显式 DB_SYNCHRONIZE 开关
    // （Joi 默认 "false"）；生产环境强制 false 并 warn，见文件尾的 fail-fast 校验块。
    // PERF-1（慢查询日志）：超过该毫秒数的语句由 TypeORM 记一条 warn
    // （`maxQueryExecutionTime`，见 buildTypeOrmDataSourceOptions）。默认
    // 1000ms——只捞真正值得看的慢查询；0 = 关闭（显式 opt-out）。刻意不随
    // `logging` 开关联动：logging 在 development 下是「每条 SQL 都打」，生产
    // 恒关，而慢查询是**生产**最需要的信号，两件事不能共用一个开关。
    slowQueryMs: parseInt(process.env.DB_SLOW_QUERY_MS || "1000", 10),
    // D 线可观测性:Prometheus 抓取令牌(可选)。设置后 /api/metrics 接受
    // Bearer <METRICS_SCRAPER_TOKEN>(恒时比较),未设置仍走 JWT。
    metricsScraperToken: process.env.METRICS_SCRAPER_TOKEN || undefined,
    synchronize:
      process.env.DB_SYNCHRONIZE === "true" &&
      process.env.NODE_ENV !== "production",
    // ARCH-24: 可选只读副本连接串（postgres://...）。空/未配置 = 读写分离
    // 关闭（默认，行为与旧版完全一致——单一连接形态）；配置后 TypeORM 以
    // replication 形态建立 master + slaves 连接池，SELECT 类读面
    // （find* / query builder getMany 等）按驱动内建路由走 slaves。
    // 迁移（migrationsRun / MigrationExecutor）恒走 master，不受影响。
    readReplicaUrl: process.env.DB_READ_REPLICA_URL || "",
  },
  // ARCH-004: 全局限流默认收紧为 60 次/分钟（原 100），可用环境变量覆盖
  throttle: {
    ttl: parseInt(process.env.THROTTLE_TTL || "60000", 10),
    limit: parseInt(process.env.THROTTLE_LIMIT || "60", 10),
    // N16 / ARCH-27: 登录路由限流（@Throttle 装饰器求值期约束见
    // auth.controller.ts 头部注释与 W-22 记录）。默认 20。
    loginLimit: parseInt(process.env.LOGIN_THROTTLE_LIMIT || "20", 10),
    // SEC-09: 全局限流总开关（false = ThrottlerModule 顶层 skipIf 全域旁路，
    // 灰度/排障逃生门；默认 true 保持限流生效）。运行期经 ConfigService 在
    // ThrottlerModule.forRootAsync 工厂内消费。
    enabled: process.env.THROTTLE_ENABLED !== "false",
    // SEC-09: 分域档位（装饰器求值期消费点在 src/config/throttle-profiles.ts，
    // W-22 豁免；此处双轨注册供运行时一致性检查与文档化，默认值须与
    // throttle-profiles.ts 的回退一致）。
    authLimit: parseInt(process.env.THROTTLE_AUTH_LIMIT || "10", 10),
    authTtl: parseInt(process.env.THROTTLE_AUTH_TTL || "60000", 10),
    opsLimit: parseInt(process.env.THROTTLE_OPS_LIMIT || "30", 10),
    opsTtl: parseInt(process.env.THROTTLE_OPS_TTL || "60000", 10),
    // FEAT-21: 任务 webhook 触发端（/webhooks/tasks/:taskId）独立档
    webhookLimit: parseInt(process.env.THROTTLE_WEBHOOK_LIMIT || "60", 10),
    webhookTtl: parseInt(process.env.THROTTLE_WEBHOOK_TTL || "60000", 10),
    // F1（2026-10-27 审计轮 #7）：回调面 per-IP 硬顶（次/分钟/来源 IP）。
    // 与上面各档的关系：那些档是 @nestjs/throttler 的**桶**（回调按
    // x-executor-address 分桶，见 B-2），而该头客户端可设 ⇒ 换头即换桶、
    // 聚合无上限；本值是一条与头无关的 IP 边界，在 body 解析之前生效
    // （middleware 见 src/common/middleware/ip-ceiling.middleware.ts）。
    // 默认 12000：100 台执行器 × 60/min = 6000/min，留 2 倍余量。
    callbackIpCeilingPerMinute: Math.max(
      1,
      parseInt(process.env.CALLBACK_IP_CEILING_PER_MINUTE || "12000", 10) ||
        12_000,
    ),
  },
  // SSE 日志流并发上限（进程内计数）：单 execution / 全局。
  // task.service.ts 读取本配置节；此前 sse 节从未注册，env 覆盖是死代码，现补齐。
  sse: {
    maxStreamsPerExecution: parseInt(
      process.env.SSE_MAX_STREAMS_PER_EXECUTION || "4",
      10,
    ),
    maxStreamsGlobal: parseInt(process.env.SSE_MAX_STREAMS_GLOBAL || "64", 10),
  },
  // UI-14 第一阶段：Dashboard 汇总流（GET /metrics/stream）——独立于日志流的
  // 并发上限与推送节奏。快照查询复用 /metrics/* 既有读面，interval 越小
  // DB 压力越大，默认 3s 仅够 Dashboard 级别客户端数（浏览器 Tab）。
  metricsStream: {
    maxStreamsGlobal: parseInt(
      process.env.METRICS_STREAM_MAX_GLOBAL || "32",
      10,
    ),
    intervalMs: parseInt(process.env.METRICS_STREAM_INTERVAL_MS || "3000", 10),
    idlePingMs: parseInt(
      process.env.METRICS_STREAM_IDLE_PING_MS || "15000",
      10,
    ),
  },
  // FEAT-16：执行列表终态推送流（GET /executions/stream）——事件驱动无固定
  // 数据帧节奏，静默期可能远超反代 proxy_read_timeout；idlePing 即注释帧
  // 周期（默认 30s，与 metrics/stream 的 15s 快照节奏相比事件流更安静）。
  executionsStream: {
    idlePingMs: parseInt(
      process.env.EXECUTIONS_STREAM_IDLE_PING_MS || "30000",
      10,
    ),
  },
  jwt: {
    // S4: fail-fast on weak/missing secrets — throw at startup rather than silently using defaults
    secret: (() => {
      const s = process.env.JWT_SECRET;
      if (!s || s === "default-secret-change-in-production" || s.length < 32) {
        if (process.env.NODE_ENV === "production") {
          throw new Error("生产环境必须将 JWT_SECRET 设置为强值（>=32 字符）");
        }
        return s || "default-secret-change-in-production";
      }
      return s;
    })(),
    refreshSecret: (() => {
      const s = process.env.JWT_REFRESH_SECRET;
      if (!s || s.length < 32) {
        if (process.env.NODE_ENV === "production") {
          throw new Error(
            "生产环境必须将 JWT_REFRESH_SECRET 设置为强值（>=32 字符）",
          );
        }
        return s || "default-refresh-secret-change-in-production";
      }
      return s;
    })(),
    expiresIn: (() => {
      const raw = process.env.JWT_EXPIRES_IN || "15m";
      try {
        // SEC-01: 格式 + ≤24h 上限校验；生产环境非法 / 超限 fail-fast。
        parseJwtExpiresIn(raw);
      } catch (err) {
        if (process.env.NODE_ENV === "production") {
          throw err;
        }
        // 非生产环境：非法值回退默认 15m，不阻塞本地开发。
        return "15m";
      }
      return raw;
    })(),
  },
  // AUTH-04: OIDC SSO（授权码模式，confidential client）。默认 disabled——
  // 不配置任何 OIDC_* env 的存量部署行为逐字节不变。
  oidc: {
    enabled: process.env.OIDC_ENABLED === "true",
    issuer: process.env.OIDC_ISSUER || "",
    clientId: process.env.OIDC_CLIENT_ID || "",
    clientSecret: process.env.OIDC_CLIENT_SECRET || "",
    // callback 全 URL：{API_BASE}/auth/oidc/callback，须与 IdP 注册一致
    redirectUri: process.env.OIDC_REDIRECT_URI || "",
    scopes: process.env.OIDC_SCOPES || "openid profile email",
    // 身份显示名来源声明；sub 恒为绑定主键
    usernameClaim: process.env.OIDC_USERNAME_CLAIM || "preferred_username",
    // R20（ADR-014 修订）: 组→角色映射，**仅在 JIT 自动建号时生效**——
    // 已绑定/存量账号的角色由平台管理员管理，IdP 侧组变化不会反向改写
    // （防提权打架）。空（默认）= 一律 USER，行为与 R16 一致。
    groupsClaim: process.env.OIDC_GROUPS_CLAIM || "groups",
    adminGroups: process.env.OIDC_ADMIN_GROUPS || "",
    // JIT 自动建号（默认关）：开启后未知用户首登自动建 USER 账号；
    // 关闭时仅允许「管理员预建同名账号 → 首登绑定」显式链路
    autoProvision: process.env.OIDC_AUTO_PROVISION === "true",
    // 颁发令牌后浏览器落地的完整 URL（#fragment 携带 token，不进服务器日志）
    webRedirectUrl:
      process.env.OIDC_WEB_REDIRECT_URL ||
      "http://localhost:5173/auth/sso/complete",
    // 同机/内网 IdP（如本机 Keycloak）需显式放行（云元数据仍恒拒）
    allowPrivateNetwork: process.env.OIDC_ALLOW_PRIVATE_NETWORK === "true",
  },
  redis: {
    host: process.env.REDIS_HOST || "localhost",
    port: parseInt(process.env.REDIS_PORT, 10) || 6379,
    password: process.env.REDIS_PASSWORD || undefined,
    // REDIS_DB: 逻辑库编号 0~15，默认 0；多应用共享同一 Redis 实例时隔离 keyspace
    db: parseInt(process.env.REDIS_DB || "0", 10) || 0,
    // ARCH-005: REDIS_TLS=true 时 ioredis/BullMQ 走 TLS 传输加密；
    // REDIS_TLS_REJECT_UNAUTHORIZED=false 仅建议在自签证书调试时使用（默认校验证书）。
    tls: process.env.REDIS_TLS === "true",
    tlsRejectUnauthorized:
      process.env.REDIS_TLS_REJECT_UNAUTHORIZED !== "false",
    // R51 / W14-1：个人自动化冷却窗可选 Redis 拓扑（未配置 = undefined = 单节点）。
    // 消费方优先级：clusterNodes > sentinelHosts > 单节点（其它消费者不受影响）。
    sentinelHosts: parseRedisEndpointList(process.env.REDIS_SENTINEL_HOSTS),
    sentinelName: process.env.REDIS_SENTINEL_NAME?.trim() || "mymaster",
    clusterNodes: parseRedisEndpointList(process.env.REDIS_CLUSTER_NODES),
  },
  // ARCH-001: CORS 显式白名单 —— 优先 CORS_ALLOWED_ORIGINS，兼容旧的 CORS_ORIGINS。
  // 为空时仅开发环境默认放行 http://localhost:* / http://127.0.0.1:*（见 main.ts）；
  // 私有/LAN 网段不再被自动放行，内网部署需显式配置。
  cors: {
    allowedOrigins: parseAllowedOrigins(
      process.env.CORS_ALLOWED_ORIGINS || process.env.CORS_ORIGINS,
    ),
  },
  ai: {
    provider: process.env.AI_PROVIDER || "disabled", // disabled | openai | ollama | qwen
    openaiApiKey: process.env.OPENAI_API_KEY || "",
    openaiModel: process.env.OPENAI_MODEL || "gpt-4o-mini",
    // F-6（审计）: openai 分支 max_tokens 提为可配（此前硬编码 500）。
    // 默认 500 零行为漂移——500 是给失败日志分析定的省成本档；更大的
    // 输出预算按部署调 OPENAI_MAX_TOKENS。DB 系统配置（ai.openaiMaxTokens）
    // 可进一步覆盖 env，解析兜底在 AiService（与 qwenMaxTokens 同款）。
    openaiMaxTokens:
      parseInt(process.env.OPENAI_MAX_TOKENS || "500", 10) || 500,
    ollamaHost: process.env.OLLAMA_HOST || "http://localhost:11434",
    ollamaModel: process.env.OLLAMA_MODEL || "llama3",
    // P1（agent-and-deployment）: Qwen / DashScope 多模态（文本 + 图片 + 视频理解）。
    // 走 OpenAI 兼容端点，故出站走与 openai 分支同一套 SSRF 守卫 + DNS pin。
    // maxTokens/timeout 独立于 openai 分支——多模态推理的令牌与延迟需求
    // 与「失败日志分析」（max_tokens=500）完全不同量级，刻意不共享。
    qwenApiKey: process.env.QWEN_API_KEY || "",
    qwenBaseUrl:
      process.env.QWEN_BASE_URL ||
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
    qwenModel: process.env.QWEN_MODEL || "qwen-vl-max",
    qwenMaxTokens: parseInt(process.env.QWEN_MAX_TOKENS || "4096", 10) || 4096,
    qwenTimeoutMs:
      parseInt(process.env.QWEN_TIMEOUT_MS || "120000", 10) || 120000,
    // ARCH-31（2026-09-13）: AI 出站私网豁免（语义见 app.module Joi 段注记）。
    // 默认 false 零行为变化——本地 Ollama（默认 localhost:11434）需显式开启。
    allowPrivateNetwork: process.env.AI_ALLOW_PRIVATE_NETWORK === "true",
    // 视频转 SOP（推理质量轮）：视频理解必须给模型一条**可达的直链**。
    // · mediaBaseUrl：对 provider 可达的 base（公网反代 / CDN / OSS），
    //   缺失即"视频转 SOP 不可用"（签发失败，明确拒绝而不是发无效链接）；
    // · mediaUrlSecret：签发短时签名 URL 的 HMAC 密钥（>=16 字符）。
    //   **不配置也能跑其它功能**，只是视频转 SOP 会被如实拒绝。
    // · mediaUrlTtlMs：有效期，默认 60 分钟（生成排队 + 下载都算在内）。
    mediaBaseUrl: process.env.AI_MEDIA_BASE_URL || "",
    mediaUrlSecret: process.env.AI_MEDIA_URL_SECRET || "",
    mediaUrlTtlMs:
      parseInt(process.env.AI_MEDIA_URL_TTL_MS || "3600000", 10) || 3600000,
    // 保留期（推理质量轮）：上传素材与会话消息都会持续沉淀，必须有人清。
    // 媒体默认 7 天（与执行器媒体一致）；会话 30 天（过程记录比素材值得多留）。
    mediaRetentionDays:
      parseInt(process.env.AI_MEDIA_RETENTION_DAYS || "7", 10) || 7,
    sessionRetentionDays:
      parseInt(process.env.AI_SESSION_RETENTION_DAYS || "30", 10) || 30,
  },
  // P2（agent-and-deployment）: 中台 Agent 运行时。
  // 预算是**代码层强制**的闸门（不靠 prompt 叮嘱模型节约）——见
  // agent-budget.service.ts。此处只做 env → 配置映射，逐次调用实时解析。
  agent: {
    policy: {
      // G4（OSS 对照审计）：四眼原则开关。默认 **false**（保持既有行为：
      // 任何 ADMIN 可处置任意审批单）——单人部署/POC 否则会被自己的审批卡死。
      // 置 true 后，发起人本人不能批准自己发起的会话的审批单（拒绝仍可，
      // 允许其撤销自己的请求）。
      blockSelfApproval: process.env.AGENT_BLOCK_SELF_APPROVAL === "true",
    },
    budget: {
      maxSteps: parseInt(process.env.AGENT_BUDGET_MAX_STEPS || "20", 10),
      maxTokens: parseInt(process.env.AGENT_BUDGET_MAX_TOKENS || "200000", 10),
      wallClockMs: parseInt(
        process.env.AGENT_BUDGET_WALL_CLOCK_MS || "1800000",
        10,
      ),
      maxToolCalls: parseInt(
        process.env.AGENT_BUDGET_MAX_TOOL_CALLS || "50",
        10,
      ),
    },
    // R213：观测调用的超时上界（判据文档 §3.1）。
    // 默认 5000ms = connectTimeout 的一半；0 ⇒ 不设超时（不推荐）。
    observationTimeoutMs: parseInt(
      process.env.AGENT_OBSERVATION_TIMEOUT_MS || "5000",
      10,
    ),
    // Wave 18（W18-core）：子代理并发闸门与超时回收的配置源。
    subagent: {
      maxConcurrent: parseInt(
        process.env.AGENT_SUBAGENT_MAX_CONCURRENT || "5",
        10,
      ),
      timeoutMs: parseInt(
        process.env.AGENT_SUBAGENT_TIMEOUT_MS || "900000",
        10,
      ),
    },
    // R279：收件箱「Agent 会话失败」小节的统计窗口（小时，默认 24）。
    // 为什么必须有窗口：收件箱是「今天要处理的」，不是全 history；无窗口时徽标
    // 会随部署时长无限增大 ⇒ 运营学会忽略它（判据见
    // docs/observability/agent-failed-session-criterion.md §2.2）。
    // 非法值/缺失 ⇒ 消费侧回落默认（resolveFailedWindowHours），不在本层校验：
    // 本层只做 env → 配置映射（与 mediaRetentionDays 同款形态）。
    failedSessionWindowHours: parseInt(
      process.env.AGENT_FAILED_SESSION_WINDOW_HOURS || "24",
      10,
    ),
    // 推理质量轮：上下文窗口（设计文档 02 §4.3 滑动窗口）。
    // 与预算**不同语义**：预算是会话快照（审计要回答"当时允许多少"），
    // 窗口每轮实时解析——换模型/调小窗口即刻生效，不追溯影响在跑的会话。
    context: {
      maxTokens: parseInt(process.env.AGENT_CONTEXT_MAX_TOKENS || "24000", 10),
      minRecentMessages: parseInt(
        process.env.AGENT_CONTEXT_MIN_RECENT_MESSAGES || "12",
        10,
      ),
    },
    // P4: 触发器。事件路径**先过聚合窗口**再起会话（防风暴——一次执行器
    // 下线会刷出几十条失败事件，逐条触发会让令牌成本与队列都爆炸）。
    trigger: {
      enabled: process.env.AGENT_TRIGGER_ENABLED !== "false",
      cronEnabled: process.env.AGENT_TRIGGER_CRON_ENABLED !== "false",
      windowMs: parseInt(process.env.AGENT_TRIGGER_WINDOW_MS || "300000", 10),
      threshold: parseInt(process.env.AGENT_TRIGGER_THRESHOLD || "3", 10),
    },
    // P4: 会话通知（设计文档 02 §7.2）。默认开——渠道未配置时各渠道自行
    // 跳过；「静默会话不通知」的策略在 AgentNotifyService 内部，不受此开关
    // 影响（关掉的只是「有事说话」那部分）。
    notify: {
      enabled: process.env.AGENT_NOTIFY_ENABLED !== "false",
    },
    // P6: 协作面随 poll 下发的策略（设计文档 11 §3.1）。执行器侧 P7 实现
    // min(本地, 中台) 合并；离线沿用最近一次缓存，不回落成无限制。
    collab: {
      sopPolicy: {
        permissionPolicy: process.env.AGENT_SOP_POLICY || "standard",
        allowedProfiles: (
          process.env.AGENT_SOP_POLICY_ALLOWED || "minimal,standard"
        )
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      },
      // P6 超时治理（11 §6）：领取 30min / 进度心跳 10min（建议值）。
      assignmentTtls: {
        claimTtlMs: parseInt(
          process.env.SOP_ASSIGNMENT_CLAIM_TTL_MS || "1800000",
          10,
        ),
        progressTtlMs: parseInt(
          process.env.SOP_ASSIGNMENT_PROGRESS_TTL_MS || "600000",
          10,
        ),
      },
    },
    // F-5b（ARCH-27 收口）: Agent 媒体（截图/录屏）保留天数——此前 Joi 已
    // 注册但本文件未映射，消费方（sop/agent-media-retention.service）裸读
    // "AGENT_MEDIA_RETENTION_DAYS" 绕过配置中心。默认 7（roadmap §11 决策值）；
    // 非法值回退 7，与消费方旧运行时回退逐字节一致。
    mediaRetentionDays: (() => {
      const n = parseInt(process.env.AGENT_MEDIA_RETENTION_DAYS || "7", 10);
      return Number.isFinite(n) && n > 0 ? n : 7;
    })(),
  },
  // Phase 3 最小主动闭环（数字员工主动汇报）：频率上限的唯一配置源。
  //
  // 默认「同一用户同一员工 24 小时内最多 1 条」——即计划 REV-03 的「每日一次 +
  // 异常即时」。异常即时类（工作项失败 / 预算超限 / 服务时限超时 / 审批逾期）
  // 默认**不**绕过上限；urgentBypass 是运营可调的加速档，不是默认行为。
  //
  // 非法值（空串 / NaN / ≤0）一律回落默认，消费侧（EmployeeProactiveReportService
  // 的 resolveLimits）也独立再兜一次——本层只做 env → 配置映射，不在启动期抛错
  // （与 mediaRetentionDays 同款形态）。
  employee: {
    proactive: {
      enabled: process.env.EMPLOYEE_PROACTIVE_ENABLED !== "false",
      windowHours: (() => {
        const n = parseInt(
          process.env.EMPLOYEE_PROACTIVE_WINDOW_HOURS || "24",
          10,
        );
        return Number.isFinite(n) && n > 0 ? n : 24;
      })(),
      maxPerWindow: (() => {
        const n = parseInt(
          process.env.EMPLOYEE_PROACTIVE_MAX_PER_WINDOW || "1",
          10,
        );
        return Number.isFinite(n) && n > 0 ? n : 1;
      })(),
      urgentBypass: process.env.EMPLOYEE_PROACTIVE_URGENT_BYPASS === "true",
    },
  },
  // ARCH-31（2026-09-13）: 事件订阅 webhook 出站私网豁免（订阅创建/更新校验
  // 与 outbox 派发前复核共用此开关）。默认 false 零行为变化。
  eventWebhook: {
    allowPrivateNetwork:
      process.env.EVENT_WEBHOOK_ALLOW_PRIVATE_NETWORK === "true",
  },
  executor: {
    heartbeatInterval:
      parseInt(process.env.EXECUTOR_HEARTBEAT_INTERVAL, 10) || 30000,
    heartbeatTimeoutMultiplier:
      parseInt(process.env.EXECUTOR_HEARTBEAT_TIMEOUT_MULTIPLIER, 10) || 3,
    /**
     * NETOPT-G P1-7（判死迟滞）：连续多少轮扫描命中超时才真正判 OFFLINE。
     *
     * 默认 2；置 1 可恢复修复前的"单次墙钟即判死"行为（回滚开关）。跨境链路
     * 单次心跳失败率约 4.5%，单轮判定会把链路抖动误判为执行器掉线——生产当天
     * 10 次判死里 9 次属此类误判。详见 executor.service 的
     * resolveStaleConfirmations()。
     */
    staleOfflineConfirmations:
      parseInt(process.env.EXECUTOR_STALE_OFFLINE_CONFIRMATIONS, 10) || 2,
    /**
     * 方案 b（协议 v8，接管自愈死锁修复 2026-10-26）：是否采信心跳载荷的
     * /token 409 冲突自报（`registrationConflict`）——true（默认）时，
     * 「冲突自报 + 心跳指纹与行已存真实指纹错位」的心跳**不刷新活性四列**
     * （status/offlineReason/consecutiveHeartbeatMisses/lastHeartbeat），
     * 让 sweep 照常判死、接管窗（5min）得以打开、E-1 CAS 收敛——修复
     * 「静态 token 心跳把指纹错位的冲突行保持 ONLINE、接管窗永不打开」的死锁。
     * 置 false 恢复 v7 语义（任何心跳都刷新活性）作为应急回滚；死锁会随之
     * 复现。判据实现见 ExecutorService.heartbeat 的 suppressLivenessAdoption。
     */
    honorHeartbeatConflictSelfReport:
      process.env.EXECUTOR_HONOR_HEARTBEAT_CONFLICT_SELF_REPORT !== "false",
    // EXE-VER-1: 执行器最低版本门禁 —— 空（默认）= 关闭，零行为变化。
    // 开启后 register 的 version 低于下限则 403；heartbeat 响应回显
    // minVersion/versionCompliant 供执行器侧漂移告警。比较语义见
    // modules/executor/version-compare.util.ts（畸形版本号放行不锁死）。
    minVersion: process.env.EXECUTOR_MIN_VERSION || "",
    // ADR-030（R14）：per-executor 令牌的**确定性派生**开关与派生密钥。
    // `tokenEpochMode` 默认 `off` —— 关着时 `issueToken`/`rotateToken` 走 R12 的
    // 「随机令牌 + 进程内串行器」路径，行为与今天**逐字节一致**（可完整回退）。
    // 开（`on`）后令牌 = HMAC(K, identity‖startupEpoch‖epoch)，轮换靠
    // `tokenRotationEpoch` 条件更新 —— 跨实例幂等成立（ADR-030 §4 ②′）。
    tokenEpochMode: process.env.EXECUTOR_TOKEN_EPOCH_MODE || "off",
    // 派生密钥；空 ⇒ 回落 `EXECUTOR_SECRET`（灰度可用；换密钥=全机队令牌立即失效，
    // 见 ADR-030 §5.4 与 PLAYBOOK §7.12 P2）。
    tokenDerivationSecret: process.env.EXECUTOR_TOKEN_DERIVATION_SECRET || "",
    // ARCH-32（ADR-015）：pull 派发长轮询参数。wait = /executors/pull 服务端
    // 等待窗口（须 < 反代 60s 读超时）；ttl = 队列载荷过期丢弃阈值（执行器
    // 长期不拉取时由既有 stale sweep 收敛执行行，队列只负责卫生丢弃）。
    // R17/task-67：默认值收敛到 executor-pull-wait-contract.util 的唯一来源，
    // 与 Joi default 不再各写一份字面量（跨端关系断言读同一常量）。
    pullWaitMs: parseInt(
      process.env.EXECUTOR_PULL_WAIT_MS ||
        String(EXECUTOR_PULL_WAIT_DEFAULT_MS),
      10,
    ),
    pullTtlMs: parseInt(process.env.EXECUTOR_PULL_TTL_MS || "900000", 10),
    // ARCH-33（ADR-016）：控制面命令队列的载荷过期阈值。默认 30min，**刻意
    // 长于任务载荷**（15min）：丢任务的后果是执行行卡住、由既有 stale sweep
    // 收敛；丢控制命令没有任何兜底——部署指令消失后 app_deployments 行会停在
    // DEPLOYING 直到 2 分钟的 cron sweep 才判失败，stop/uninstall 这类
    // best-effort 命令丢了连痕迹都没有。
    cmdTtlMs: parseInt(process.env.EXECUTOR_CMD_TTL_MS || "1800000", 10),
    // F-07（本轮审计）: 调度候选执行器池上限（selectLeastLoaded / dispatch 的
    // take 截断）。默认 500 与既有硬编码一致——超过上限的第 501+ 台执行器
    // 永远不进候选集；边缘计算数千台舰队可调大。service 层对非法值回退 500。
    candidatePoolSize: parseInt(
      process.env.EXECUTOR_CANDIDATE_POOL_SIZE || "500",
      10,
    ),
    /**
     * ARCH-35 P1（生产事故 2026-09-23）：部署归属偏好开关。
     *
     * 开启后 `dispatch()` 在**已按负载评分排序**的候选序列上做一次稳定分区：
     * 把「该应用确实正跑在这台」（`app_deployments.status='running'`）的执行器
     * 整体前置，组内保持原评分顺序；占坑仍按序逐个尝试，前置那台满了/离线了
     * 就自然降级回全机队。**默认 true**——这是修主因的开关，关掉等于回到
     * 「用户部署在 A、任务跑在 B」的事故行为。
     *
     * 为什么默认开（而非默认关、灰度再开）：本特性**不新增任何失败面**——
     * 它只改尝试顺序，不剔除任何候选（`partitionByDeploymentAffinity` 的
     * ordered 与入参同元素集）。无部署行 / 无 running / 单候选时逐字节等于
     * 旧行为，因此默认开的风险面仅为「任务更倾向落在应用已部署的那台」，
     * 这正是用户预期。置 false 可一行回滚。
     */
    preferDeployedExecutor: process.env.EXECUTOR_PREFER_DEPLOYED !== "false",
    // D-2（2026-11-03）：`EXECUTOR_SELECTION_AFFINITY_ENABLED` / `selectionAffinityEnabled`
    // 已**删除**——独立验收实测它是空转开关：`selectLeastLoaded` 的入参不含
    // affinity 字段、生产调用方是零参数调用 ⇒ 开与不开行为完全相同。
    // 留着会让运维以为「打开它就修好了 F-07」，而它什么都不做。
    // F-07 仍为**未修复**；真修复前置是把 affinity 接进选机入参（随 D-14 契约推进），
    // 届时再引入开关才有意义。详见 docs/archive/audits/2026-11-03-round1/ 的 D-2 裁决。
    /**
     * FEAT-22 方案 A v1（生产反馈 2026-09-30：once 部署 5 秒失效，webhook 任务
     * 漂移到非部署设备）：应用部署设备集合的派发约束模式。
     *
     * - `prefer`（默认）：ARCH-35 现行为——只有 `status='running'` 的部署行参与
     *   稳定分区软偏好，派不出去自动降级全机队，零新增失败面。存量部署零行为
     *   变化。
     * - `strict`：任务关联应用存在「用户显式指定过设备」的部署行
     *   （running/stopped/upgrading；failed 与在途 pending/deploying 不计入）
     *   时，候选集**收窄为该集合**——绕开 SQL Top-K 直接按集合查 ONLINE 设备
     *   （负载高的部署设备可能被 Top-K 截断挤掉，strict 不能容忍这个盲区），
     *   集合内仍走既有 group/tags/解释器过滤 + 负载评分 + 原子占坑链。集合全部
     *   不可派发（离线/满载/被过滤）→ 抛 DeploymentConstraintWaitError →
     *   processor 置 WAITING 排队（不烧重试预算，10s 唤醒 sweep 重试），
     *   **绝不静默换机**——这正是用户「部署到哪台就只在哪台跑」的直觉语义。
     *
     * 为什么默认 prefer 而非 strict：strict 对存量任务是有行为变化的硬约束
     * （存在部署行即收窄），直接默认会大面积改变派发落点；且 strict 依赖
     * 「删除部署行解除约束」的治理出口（DELETE /app-deployments/:id，仅终态行）
     * 已就位但需运维知晓。灰度路径：单实例置 EXECUTOR_DEPLOYMENT_POLICY=strict
     * 观测 dispatch.decision 的 deploymentConstraint 字段，再全量。
     *
     * 与 master 开关的关系：`preferDeployedExecutor=false` 时部署感知**整体
     * 下线**（软偏好与 strict 约束都不生效），deploymentPolicy 只在 master 开
     * 启时有意义。
     */
    deploymentPolicy:
      process.env.EXECUTOR_DEPLOYMENT_POLICY === "strict" ? "strict" : "prefer",
    // ARCH-27: SSRF 豁免开关在此统一注册 —— 运行时消费方
    // （safe-http.util.assertSafeExecutorUrl）经 ConfigService 读取，
    // 不再直读 process.env。
    allowPrivateNetwork: process.env.EXECUTOR_ALLOW_PRIVATE_NETWORK === "true",
    /**
     * SEC-2（2026-10-30，破坏性收口）：`GET /api/executors/artifact/executor-node.tar.gz`
     * 的**查询串 token 兼容开关**。
     *
     * 该端点默认**只**接受 `Authorization: Bearer <共享 token>`。此前还接受
     * `?token=<共享 token>` 兜底——查询串会进入 nginx/ALB access log、shell
     * history、`ps` 输出与 Referer，而这里用的是**机队共享令牌**：一条日志泄露
     * 就等于整支机队的安装通道泄露（仓库已在 SSE 面因同一理由撤掉同类通道，
     * 见 apps/admin-web/src/api/sse.ts:9-17）。
     *
     * 默认 **false**：置 true 才继续接受 `?token=`（按旧逻辑鉴权），且每次
     * 命中由 controller 打一条 warn（兼容模式，已计入安全欠账）。为什么默认关：
     * 迁移窗口不该以「口令出现在每条 access log 里」为代价，且仓库内
     * `scripts/install.sh:206` 早已用 `-H "Authorization: Bearer …"`，无
     * `?token=` 消费者——默认开只会把欠账永久化，不会救回任何调用方。
     */
    artifactQueryTokenCompat:
      process.env.EXECUTOR_ARTIFACT_QUERY_TOKEN_COMPAT === "true",
    // S-04: shared token executors must present; empty only allowed in dev (with warning)
    sharedToken: (() => {
      // SEC-04: read EXECUTOR_SECRET (matches docker-compose.yml injection key)
      const t =
        process.env.EXECUTOR_SECRET || process.env.EXECUTOR_SHARED_TOKEN || "";
      if (!t) {
        if (process.env.NODE_ENV === "production") {
          throw new Error("[AutoFlow] 生产环境必须设置 EXECUTOR_SECRET");
        }

        console.warn(
          "[AutoFlow] WARNING: EXECUTOR_SECRET is empty — executor auth is disabled (dev only)",
        );
      }
      return t;
    })(),
  },
  // P2: stale sweep 重试预算兑现开关。true（默认）时，sweep 赢得 RUNNING→
  // FAILED 条件 UPDATE 后，对重试预算未耗尽的执行创建新 PENDING execution
  // 并入队（re-enqueue 前 best-effort kill 原执行器进程）；false 恢复旧的
  // "只置 FAILED 不重试"行为。见 scheduler.service.recoverStaleExecutions。
  scheduler: {
    staleRecoveryRetryEnabled:
      process.env.STALE_RECOVERY_RETRY_ENABLED !== "false",
    // F-1（HA 审计）: 注册指纹对账周期——reload tick 每 N 轮做一次 DB 触发
    // 配置与本地注册表的指纹比对，漂移者重排（LB 把任务写请求打到 follower
    // 时，Leader 上的旧表达式定时器由对账自愈）。默认 5；0/负数/非整数在本
    // 层即回退默认值（对账是自愈路径，配置坏了不做「关闭」语义）。
    reconcileEvery: (() => {
      const n = parseInt(process.env.SCHEDULER_RECONCILE_EVERY || "5", 10);
      return Number.isInteger(n) && n > 0 ? n : 5;
    })(),
  },
  // FEAT-19: 出站 webhook 跨进程 outbox 开关（eventOutbox.enabled 节）。
  // true（默认）时 OutboundEventDispatcher 派发入口同步落 event_outbox 行，
  // OutboxDispatcher 启动 + 每 5s 扫描补投（跨进程重启不丢待投事件，
  // at-least-once）；false 回退纯进程内派发（FEAT-07 原行为）。
  eventOutbox: {
    enabled: process.env.EVENT_OUTBOX_ENABLED !== "false",
  },
  // TASK-SCOPE-01（本轮审计）：执行类写面（trigger/pause/resume）的归属口径开关。
  //
  // 背景：这三个端点是**唯一不做归属校验的写面**——`update`/`delete` 早就要求
  // 属主或 ADMIN，而「执行你的任务」此前对任何已登录用户开放（ADR-013 明确登记
  // 为「既有宽松语义，需产品拍板后才收紧」）。后果：能 list 到任务的人就能触发
  // 别人的生产任务（备份/部署/清理），也能 pause/resume 掉别人的定时任务。
  //
  // 取值（审计 E-P1-S1：默认从 `any` 翻为 `owner`，安全缺省）：
  //   - `owner`（**默认**）：未设置 TASK_OPERATE_SCOPE 时即收紧——仅 ADMIN、任务
  //     属主、或该项目内具备 editor 及以上角色者可 trigger/pause/resume；非成员
  //     按 403。此前默认 `any` 会让任何登录用户操作任意项目任务（E-P1-S1）。
  //   - `any`：运维显式设置 TASK_OPERATE_SCOPE=any 才回退旧宽松语义——任何已登录
  //     用户可操作任意任务（仍保留 AUTH-02 的 viewer 拒绝）。仅确有「全员可跑」
  //     需求的团队显式 opt-out。
  taskScope: {
    operate: process.env.TASK_OPERATE_SCOPE === "any" ? "any" : "owner",
    // E-02（D-33 / D-34）：**执行日志读面**的归属口径开关。
    //
    // 背景（第 279 轮真栈验收）：非属主 JWT 读他人执行日志返回 200。与
    // TASK_OPERATE_SCOPE 相反，读面**默认保持 compat**（逐字节保留现状），
    // 因为读面收紧会直接打断「同事互查日志」的既有工作流，必须先灰度。
    //
    //   · `compat`（**默认**，未设置即此档）：保持现状放行；非 ADMIN 且非
    //     属主/项目 editor 的跨主体读取会被计数 + 结构化 warn（D-34：没有
    //     埋点的 compat 等于永久豁免）。
    //   · `owner`：仅 ADMIN、任务属主（task.ownerUserId）、或任务所属项目的
    //     editor 及以上角色可读；其余 403 TASK_LOG_READ_FORBIDDEN；项目角色
    //     判定不可用 ⇒ 503 PROJECT_ROLE_UNAVAILABLE（可重试，不误导成 403）。
    //     API-Key 主体按其 key 属主 userId 判定，不享受 ADMIN 短路。
    //
    // SUNSET（`TASK_LOG_READ_SCOPE_SUNSET`，ISO 日期/日期时间）：compat 档的
    // 截止日期。过期后启动时 logger.error 明确提示切换 owner + 指标
    // `autoflow_task_log_read_scope_sunset_expired=1`（只提示，不阻断启动——
    // 配置错误不该让控制面起不来）。非法值按未配置处理并 warn（见
    // parseTaskLogReadSunset）。
    read: process.env.TASK_LOG_READ_SCOPE === "owner" ? "owner" : "compat",
    readSunset: parseTaskLogReadSunset(process.env.TASK_LOG_READ_SCOPE_SUNSET),
  },
  // N23: dedicated secret for per-execution callback tokens (HMAC key
  // material). Optional: falls back to the executor shared token when
  // unset — executor-node derives the same key from its own env, so both
  // sides must agree on whichever source is active.
  executionCallback: {
    secret: process.env.EXECUTION_CALLBACK_SECRET || "",
  },
  logStorage: {
    // 'db' keeps log lines in execution_log_lines (default);
    // 's3' stores one gzip object per execution (S3-compatible store, RustFS by default) and only the
    // object reference in the DB — see optimization-notes 2.6.
    driver: process.env.LOG_STORAGE_DRIVER || "db",
    bucket: process.env.LOG_STORAGE_BUCKET || "autoflow-logs",
    endpoint: process.env.LOG_STORAGE_ENDPOINT || "",
    accessKey: process.env.LOG_STORAGE_ACCESS_KEY || "",
    secretKey: process.env.LOG_STORAGE_SECRET_KEY || "",
    useSSL: process.env.LOG_STORAGE_USE_SSL === "true",
    region: process.env.LOG_STORAGE_REGION || "",
  },
  // R7: Prometheus 抓取端点（GET /api/metrics）开关。
  // enabled=false → 端点 404（多实例下避免重复抓取或安全收紧场景）；
  // defaultMetricsEnabled 控制是否挂载进程默认指标（CPU/内存/GC）。
  metrics: {
    prometheus: {
      enabled: process.env.METRICS_PROMETHEUS_ENABLED !== "false",
      defaultMetricsEnabled:
        process.env.METRICS_PROMETHEUS_DEFAULT_METRICS_ENABLED !== "false",
    },
  },
  // S5: optional Verdaccio service account used by the registry proxy
  // (modules/registry) when listing npm packages. registry-npm requires
  // authentication for every package pattern (`access: $authenticated`),
  // so without these credentials the admin npm package list stays empty
  // (anonymous 401 → []). A pre-issued token (NPM_REGISTRY_TOKEN) wins over
  // user/password login. All three are optional: unset keeps the previous
  // anonymous behavior.
  registry: {
    npm: {
      // R-12（DEEP_REVIEW 0ef3bbe）: Verdaccio registry 基址。此前
      // registry.controller 经 config.get("NPM_REGISTRY_URL") 裸读（其注释
      // 失实声称"registered as optional ... in the Joi schema"，实际仅注册了
      // TOKEN/USER/PASS 三个键）。现收编到 registry.npm.url；默认
      // http://localhost:4873 与旧 controller 回退逐字节一致。
      //
      // ## R207（2026-11-09，真机缺陷）：admin 侧改用**独立键**，与 PyPI 侧对称
      //
      // 此前 admin 直接复用 `NPM_REGISTRY_URL` —— 但那个键是**执行器语义**：
      // compose 用 `${NPM_REGISTRY_URL-http://registry-npm:4873}`（单横线）实现
      // 「显式置空 ⇒ 执行器回落 npmjs.com 官方源」的契约（见 docker-compose.yml
      // 的 B-2 注记）。于是 `.env` 里写 `NPM_REGISTRY_URL=`（一个**有意**的空串，
      // 表达"执行器用官方源"）时，admin 拿到的也是空串 ⇒ 回落下面的
      // `http://localhost:4873` —— 那是**容器自己**，registry-npm 是**另一个**
      // 容器（别名 `registry-npm:4873`）⇒ ECONNREFUSED ⇒ 控制台「包注册中心」
      // 页恒报 `REGISTRY_UPSTREAM_FAILED`（实测 2026-11-09 生产栈）。
      //
      // 与 PyPI 侧完全同型（那边早已用 `ADMIN_PYPI_REGISTRY_URL` 独立键解决，
      // 见下），只是 npm 侧漏了 ⇒ 本轮补齐、两侧对称。
      // 优先级：`ADMIN_NPM_REGISTRY_URL`（admin 专用基址）→ `NPM_REGISTRY_URL`
      // （兼容旧部署，容器外用户可能只设了它）→ 回退 localhost（既有行为）。
      url:
        process.env.ADMIN_NPM_REGISTRY_URL ||
        process.env.NPM_REGISTRY_URL ||
        "http://localhost:4873",
      token: process.env.NPM_REGISTRY_TOKEN || "",
      user: process.env.NPM_REGISTRY_USER || "",
      pass: process.env.NPM_REGISTRY_PASS || "",
    },
    pypi: {
      // 2026-10-23（真机缺陷）：`PYPI_REGISTRY_URL` 此前**只被 registry
      // controller 裸读**，而 compose 的 admin-api 服务块从没注入过它 →
      // 容器内恒回落 `http://localhost:8003`（指向容器自己）→
      // 「包注册中心」页面的 PyPI 列表**在所有 Docker 部署下必然 502**。
      // 单测显式注入了 env，所以一直是绿的（"mock 不等于能跑"又一次）。
      //
      // ⚠️ 语义冲突（别图省事让 admin 直接复用 PYPI_REGISTRY_URL）：
      // 执行器侧的 `PYPI_REGISTRY_URL` 是 **pip --index-url 语义**，值里带
      // `/simple/`（见 docker-compose.yml executor 段注释）；而 admin 的
      // controller 自己会拼 `${pypiUrl}/simple/`。共用同一变量会拼出
      // `/simple//simple/`（实测上游 404）。
      // 故 admin 侧优先读**独立键** `ADMIN_PYPI_REGISTRY_URL`（基址，不带
      // /simple/）；未设置时从 `PYPI_REGISTRY_URL` 剥掉尾部 `/simple` 派生，
      // 这样 compose 只维护一个变量也不会双拼。
      url: resolveAdminPypiUrl(),
    },
  },
  notification: {
    // ARCH-31/R17（2026-09-13）: 通知出站私网豁免——企业内网自建网关（内网
    // Alertmanager/IM 机器人代理）场景。默认 false 零行为变化；云元数据恒拒。
    // 五个 webhook 类渠道（wecom/dingtalk/slack/feishu/webhook）共用此开关；
    // email 通道走 SMTP 不经 HTTP SSRF 闸，不受影响。
    allowPrivateNetwork: process.env.NOTIF_ALLOW_PRIVATE_NETWORK === "true",
    wecomWebhook: process.env.WECOM_WEBHOOK || "",
    dingtalkWebhook: process.env.DINGTALK_WEBHOOK || "",
    slackWebhook: process.env.SLACK_WEBHOOK || "",
    // NF-05: 飞书自定义机器人 env 回退（URL + 可选加签 secret）。
    feishuWebhook: process.env.FEISHU_WEBHOOK || "",
    feishuSecret: process.env.FEISHU_SECRET || "",
    email: {
      host: process.env.EMAIL_HOST || "",
      port: parseInt(process.env.EMAIL_PORT, 10) || 465,
      secure: process.env.EMAIL_SECURE !== "false",
      user: process.env.EMAIL_USER || "",
      pass: process.env.EMAIL_PASS || "",
      from: process.env.EMAIL_FROM || "autocodeflow@noreply.com",
      to: process.env.EMAIL_TO || "",
    },
    // ARCH-31: 跨实例共享状态的读穿刷新周期（ms）——渠道配置与通知静默
    // 此前是纯进程内 Map，多实例下「只在接收写请求的那个实例生效」。写穿
    // DB 后各实例按周期读穿，一个周期内跨实例收敛（无需 Redis  pub/sub，
    // 静默/渠道配置都是低频人写、高频热读，TTL 收敛是收益/成本最优解）。
    channelConfigRefreshMs: parseInt(
      process.env.CHANNEL_CONFIG_REFRESH_MS || "15000",
      10,
    ),
    silenceRefreshMs: parseInt(process.env.SILENCE_REFRESH_MS || "15000", 10),
    // DEEP-AUDIT B·1.6: 失败通知聚合窗（分钟）——同 (taskId, failureReason)
    // 的失败在窗内聚合，窗到期发一条汇总（次数/原因分布/任务名），同窗 ≥5 条
    // 升级紧急措辞。0 = 关闭（回退逐条即时发送）。默认 10 分钟。
    failureDigestMinutes: parseInt(
      process.env.NOTIFICATION_FAILURE_DIGEST_MINUTES || "10",
      10,
    ),
  },
  // ARCH-27: 初次部署 admin 种子账号（users.service onModuleInit）。
  // 此前 users.service 直读 process.env（未注册，审计缺口）；现注册后经
  // ConfigService 读取。INITIAL_ADMIN_PASSWORD 生产弱值/短口令 fail-fast
  // （E-03，此前仅 console.warn，见文件尾）。
  initialAdmin: {
    password: process.env.INITIAL_ADMIN_PASSWORD || "",
    email: process.env.INITIAL_ADMIN_EMAIL || "admin@autoflow.local",
  },
  // ARCH-27: 执行日志保留天数（log-retention-cleanup.service，每日 cron
  // 分批清理 execution_log_lines）。此前该服务直读 process.env 且未注册
  // （审计缺口）；非法值回退逻辑保留在服务内（Joi 注册允许任意字符串）。
  logRetention: {
    days: parseInt(process.env.LOG_RETENTION_DAYS || "30", 10),
  },
  // Q7 执行记录保留（task_executions）。**这是硬删除**：每日 02:00 cron
  // （executor.service.cleanupOldRecords，仅 cron Leader 执行）按
  // `createdAt < now - days` 分批 DELETE 行，并连带回收该行的执行日志与 S3
  // 日志对象（driver=s3 时先 remove 对象再删行，防永久孤儿）。**没有归档表、
  // 删除不可逆**——需要留存的历史必须在到期前自行导出（见 docs/deployment.md
  // 「执行记录保留」段）。
  //
  // 为什么把它做成可配置（本键此前是**硬编码 90 天**）：
  //   · 运维需要一个**可见的旋钮**——磁盘/合规口径因部署而异，"改保留期必须改
  //     源码重新打包"意味着实际上没人能改；
  //   · 也让"保留多久"从隐含约定变成**显式配置**，与 LOG_RETENTION_DAYS /
  //     AGENT_MEDIA_RETENTION_DAYS / artifacts 的既有形态一致。
  // 缺省 90 与硬编码时期**逐字节等价**（部署行为不变）。
  // 非法值（NaN/≤0）回退 90——绝不让 0 或负数把 cutoff 推到未来而**删掉全部
  // 记录**（那是最危险的失败方向：配错一个字符就清库）。
  taskExecutionRetention: {
    days: (() => {
      const n = parseInt(process.env.TASK_EXECUTION_RETENTION_DAYS || "90", 10);
      return Number.isFinite(n) && n > 0 ? n : 90;
    })(),
  },
  // PERF-2（SystemConfig 读缓存）：config.service.ts 的 findOne 此前每次都打
  // 一次 DB（配置读面是全链路热路径——每次派发/回调/令牌校验都会读
  // executor.sharedToken）。此处给出进程内短 TTL 缓存窗口。
  //
  // 语义：**默认 1000ms**（一秒内合并重复读，人工改配置后最多 1s 可见）；
  // 0 = 关闭（逐字节回到未缓存的旧行为）。写入侧（upsert/batchUpsert/
  // remove/rollback）**恒**失效本地缓存，故同进程内改完立即可见——TTL 只
  // 约束「别的实例/绕过本服务的直接 SQL 改动」的收敛速度。
  // 多实例限制见 config.service.ts 的 systemConfigCache 注释（本轮不做
  // 跨实例 pub/sub）。
  systemConfig: {
    cacheTtlMs: parseInt(process.env.SYSTEM_CONFIG_CACHE_TTL_MS || "1000", 10),
  },
  // ARCH-22: execution_log_lines 按日分区的清理路径开关。默认 true——
  // 库已分区化（迁移 1789900000002）时清理走 DETACH PARTITION + 每日
  // 预建未来分区；false 回退 legacy 分批 DELETE 路径（schema 不回滚，
  // 重新开启无需迁移）。
  logPartition: {
    enabled: process.env.LOG_PARTITION_ENABLED !== "false",
  },
  // SEC-02: 任务级 secrets 落库加密的 key（KMS 语义：32 字节 hex/base64，
  // 短口令会被 sha-256 拉伸——建议 openssl rand -hex 32）。未配置时降级
  // 明文存储并 warn 一次（零破坏升级路径），见
  // common/utils/secret-crypto.util.service.ts。
  secrets: {
    key: process.env.SEC_SECRETS_KEY || "",
  },
  // OBS-02: Alertmanager webhook 入站鉴权 secret（POST /api/alerts/webhook
  // 的 HMAC-SHA256 over `${timestamp}.${rawBody}`）。未配置时端点 503 拒绝
  // （安全缺省——绝不退化为无鉴权接收，防告警伪造）。Alertmanager 侧配置
  // 样例见 docs/observability/README.md 的 OBS-02 段。
  alert: {
    webhookSecret: process.env.ALERT_WEBHOOK_SECRET || "",
  },
  // SEC-05: 上传面 zip bomb 防护阈值（common/utils/zip-guard.util.ts，在
  // application / executor-package 上传路径消费）。四项上限均可 env 调整，
  // 缺省即安全值；非法值由 Joi 拒绝（fail-fast）。
  zipGuard: {
    // 解压比上限：CD 声明的 uncompressed 总量 / compressed 总量 ≤ 100。
    maxRatio: parseInt(process.env.ZIP_MAX_RATIO || "100", 10),
    // 条目数上限。
    maxEntries: parseInt(process.env.ZIP_MAX_ENTRIES || "10000", 10),
    // 单文件解压后大小上限（512 MiB，2026-09-23 由 1 GiB 下调）。
    maxFileBytes: parseInt(
      process.env.ZIP_MAX_FILE_BYTES || String(512 * 1024 * 1024),
      10,
    ),
    // 全包声明解压总量上限（1 GiB，2026-09-23 由 2 GiB 下调）——比率上限
    // 无法约束绝对膨胀。
    maxTotalUncompressedBytes: parseInt(
      process.env.ZIP_MAX_TOTAL_BYTES || String(1024 * 1024 * 1024),
      10,
    ),
    // 嵌套 zip 积极探测层数（默认 1 层；更深层按其声明大小计入外层比率）。
    maxNestingDepth: parseInt(process.env.ZIP_MAX_NESTING_DEPTH || "1", 10),
    // 单个嵌套 zip 成员解压进堆的上限（64 MiB）。嵌套成员是唯一"CD 声明
    // 大小 → 真实堆分配"的路径，必须远小于 maxFileBytes，否则一条谎报尺寸
    // 的嵌套条目就能把进程撑到 OOM（2026-09-23 事故根因）。
    maxNestedInflateBytes: parseInt(
      process.env.ZIP_MAX_NESTED_INFLATE_BYTES || String(64 * 1024 * 1024),
      10,
    ),
  },
  // SEC-05: 可选 clamd（ClamAV 守护进程）病毒扫描钩子。默认关闭——零影响；
  // 开启后上传包流式 INSTREAM 送扫，**fail-closed**（扫描不可达/超时/异常
  // 一律拒绝包，安全缺省，见 clamd-scan.util.ts 头注）。
  clamd: {
    enabled: process.env.CLAMD_ENABLED === "true",
    host: process.env.CLAMD_HOST || "127.0.0.1",
    port: parseInt(process.env.CLAMD_PORT || "3310", 10),
    timeoutMs: parseInt(process.env.CLAMD_TIMEOUT_MS || "10000", 10),
  },
  // OBS-01 / F3a / F3b: OpenTelemetry 分布式追踪开关。默认 false——零开销零
  // 行为变化（TracingService 全方法短路：不产 span、不生成 traceparent、不加
  // 请求头、不加载 OTel SDK）。
  tracing: {
    enabled: process.env.OTEL_ENABLED === "true",
    // 仅 enabled 且 endpoint 非空时懒加载 OTel SDK 并外发 OTLP/HTTP；未配
    // endpoint 保持「进程内 span 日志」现状、不发起任何出站。可传基址
    // （自动补 /v1/traces）或完整 /v1/traces URL。
    otlpEndpoint:
      (process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "").trim() || undefined,
    // 采样口径（OTel 标准名）：always_on / always_off / traceidratio /
    // parentbased_always_on（默认）/ parentbased_always_off /
    // parentbased_traceidratio；ratio 由 OTEL_TRACES_SAMPLER_ARG（0~1）给出。
    tracesSampler:
      (process.env.OTEL_TRACES_SAMPLER || "parentbased_always_on")
        .trim()
        .toLowerCase() || "parentbased_always_on",
    tracesSamplerArg:
      (process.env.OTEL_TRACES_SAMPLER_ARG || "").trim() || undefined,
    // R35 platform-otlp-options：OTLP exporter 生产化配置。默认全部不配置 =
    // 与 R34 逐字一致（无 header/压缩/自定义超时，关闭上限 5000ms）。
    // otlpHeaders 的值是**秘密**（token/租户）：只透传给 exporter，绝不进
    // 日志、错误或 health 输出；解析失败条目静默丢弃（dropped 仅用于诊断）。
    otlpHeaders: parseOtlpHeaders(process.env.OTEL_EXPORTER_OTLP_HEADERS)
      .headers,
    // 只做 trim+lowercase，合法性交 runtime 校验：合法 none/gzip 透传
    // exporter；未知值由 runtime 告警（不含原值）并按 none 处理——不在
    // 配置层静默吞掉，否则「未知值可诊断」落空。绝不阻断启动。
    otlpCompression:
      (process.env.OTEL_EXPORTER_OTLP_COMPRESSION || "").trim().toLowerCase() ||
      undefined,
    // 单次 OTLP 导出超时；缺省/非法由 exporter 用 SDK 默认 10000ms。
    otlpTimeoutMs: parseOtelTimeoutMs(
      process.env.OTEL_EXPORTER_OTLP_TIMEOUT_MS,
    ),
    // forceFlush / shutdown 各自上限；缺省由 runtime 用 5000ms。
    shutdownTimeoutMs: parseOtelTimeoutMs(process.env.OTEL_SHUTDOWN_TIMEOUT_MS),
    // R36 platform-otlp-tls：OTLP/HTTPS TLS/mTLS 文件路径（OTel 标准名，只此
    // 三个通用变量）。配置层只 trim、不读盘：仅 enabled + endpoint 时 runtime
    // 首次建 exporter 才读 UTF-8 PEM；文件缺失/非法只告警（fail-safe，不阻断
    // 启动）并保持 Node 默认 CA 校验。空 = R35 行为（不传 httpAgentOptions）。
    otlpTlsCertificatePath:
      (process.env.OTEL_EXPORTER_OTLP_CERTIFICATE || "").trim() || undefined,
    otlpTlsClientCertificatePath:
      (process.env.OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE || "").trim() ||
      undefined,
    otlpTlsClientKeyPath:
      (process.env.OTEL_EXPORTER_OTLP_CLIENT_KEY || "").trim() || undefined,
  },
  // WIKI-OPT-1: 健康检查判定阈值与全量响应缓存（health.service 经
  // ConfigService 读取）。队列积压三项阈值与执行器在线比例下限此前
  // 硬编码于 checkQueue/checkExecutors，默认值与原硬编码一致（行为不变）；
  // cacheTtlMs 为 getFullHealth 短 TTL 缓存窗口，默认 0 = 关闭（与未缓存
  // 行为完全一致，live/ready 探针不受影响）。
  health: {
    queueFailedMax: parseInt(process.env.HEALTH_QUEUE_FAILED_MAX || "100", 10),
    queueDelayedMax: parseInt(
      process.env.HEALTH_QUEUE_DELAYED_MAX || "500",
      10,
    ),
    queueWaitingMax: parseInt(
      process.env.HEALTH_QUEUE_WAITING_MAX || "1000",
      10,
    ),
    executorOnlineRatioMin: parseFloat(
      process.env.HEALTH_EXECUTOR_ONLINE_RATIO_MIN || "0.5",
    ),
    cacheTtlMs: parseInt(process.env.HEALTH_CACHE_TTL_MS || "0", 10),
    // NETOPT-5④: 公开健康端点（未鉴权 GET /health）的独立短 TTL 缓存窗口，
    // 默认 5s；0 = 关闭。只缓存 {status, timestamp} 投影，不改变 getFullHealth
    // 缓存默认关闭的语义，详见 health.service 的 publicHealthCache 注释。
    publicCacheTtlMs: parseInt(
      process.env.HEALTH_PUBLIC_CACHE_TTL_MS || "5000",
      10,
    ),
    // PLAN-OBSERVABILITY §5.1（2026-10-17 优化计划轮）：磁盘 / 堆水位检查。
    // 两者只进 /health/detailed（需鉴权），**不进** /health/ready——就绪探针
    // 只管核心依赖，磁盘慢不该触发全站摘流量。阈值与 config/monitoring/
    // alerts.yml 里 AUTOFLOW_EXECUTOR_DISK_USAGE_* 的保守起点保持一致。
    diskUsageDegradedPercent: parseFloat(
      process.env.HEALTH_DISK_USAGE_DEGRADED_PERCENT || "85",
    ),
    diskUsageUnhealthyPercent: parseFloat(
      process.env.HEALTH_DISK_USAGE_UNHEALTHY_PERCENT || "95",
    ),
    heapUsedDegradedPercent: parseFloat(
      process.env.HEALTH_HEAP_USED_DEGRADED_PERCENT || "85",
    ),
    heapUsedUnhealthyPercent: parseFloat(
      process.env.HEALTH_HEAP_USED_UNHEALTHY_PERCENT || "95",
    ),
    // 探测路径，缺省由 health.service 回落 process.cwd()（admin-api 的
    // 日志与上传产物落盘处，即真正会被写满的那块盘）。
    diskCheckPath: process.env.HEALTH_DISK_CHECK_PATH || undefined,
  },
  // W17-1 统一职责分离：自批拦截策略（enforce 阻断 / warn 只审计）。
  sod: {
    selfApproval: process.env.SOD_SELF_APPROVAL ?? "enforce",
  },
});

/**
 * ARCH-24: TypeORM DataSource 配置构造（纯函数，供 app.module 的
 * TypeOrmModule.forRootAsync 工厂与单测共用）。
 *
 * 读写分离形态（二选一，TypeORM 同一配置对象里 replication 与
 * url/host+port 拆字段互斥）：
 *  - db.readReplicaUrl 为空（默认）→ 沿用既有 host/port/username/...
 *    单连接拆字段形态，产物无 replication 字段，行为与旧版逐字节一致；
 *  - db.readReplicaUrl 非空 → replication 形态 { master: {...}, slaves:
 *    [replicaUrl] }。master 沿用拆字段凭据，slave 用 `url` 单字段——
 *    PostgresDriver.createPool 对两种凭据形态等价支持（credentials.url →
 *    pg connectionString）。仅 replica 的 ssl/额外参数经由 URL query 传递，
 *    master 侧 extra（连接池）两端共享（createPool 把 options.extra 合入
 *    每个连接池）。
 *
 * 路由语义（TypeORM 0.3 内建，无需业务代码参与）：
 *  - SELECT 读面（SelectQueryBuilder.obtainQueryRunner →
 *    DataSource.defaultReplicationModeForReads → "slave"）走 slaves；
 *  - 写面（save/update/delete、QueryBuilder.execute 非查询、事务、
 *    entityManager/repo 默认 "master" 模式）走 master；
 *  - 迁移（migrationsRun → MigrationExecutor → createQueryRunner()
 *    默认 master）恒走 master。
 *
 * PERF-1（慢查询日志）：`maxQueryExecutionTime` 是 TypeORM 的**顶层**选项
 * （不是 `extra`），PostgresQueryRunner 每条语句实测耗时后与它比较，超阈值
 * 调 `logger.logQuerySlow()`。两条容易踩的事实（已核对 typeorm 源码）：
 *  1. `query-slow` 在 AbstractLogger.isLogEnabledFor 里**恒返回 true**——与
 *     `logging` 数组无关。故 development（logging=true）与 production
 *     （logging=false）都会打慢查询，这正是我们要的；关闭只能靠把阈值设成
 *     0（`if (maxQueryExecutionTime && ...)` 的短路）。
 *  2. 默认 logger（AdvancedConsoleLogger）把它打到 `PlatformTools.logWarn`，
 *     而 Nest 的 ConsoleLogger 已 patch console.*（main.ts），故日志与其他
 *     warn 同形（含 traceId 上下文），无需自造 logger 类。
 * 注意：慢查询日志含**完整 SQL 文本**（参数值由 TypeORM 单独打印），排障
 * 必需；如需脱敏请改 logger 而非本配置。
 */
export const buildTypeOrmDataSourceOptions = (config: {
  database: {
    host: string;
    port: number;
    username: string;
    password: string;
    database: string;
    poolSize: number;
    readReplicaUrl?: string;
    /**
     * PERF-1：慢查询阈值（毫秒）。>0 = 记录超过该耗时的语句；0/负数/未定义
     * = 关闭（与未引入该选项的旧行为逐字节一致）。
     */
    slowQueryMs?: number;
  };
  app: { nodeEnv: string };
}): Record<string, unknown> => {
  // PERF-1: 归一化——非法值（NaN / 负数 / undefined）一律视为关闭，避免把
  // 脏值透给 TypeORM 造成「看起来配了其实没生效」的静默失效。
  const slowQueryMs = config.database.slowQueryMs;
  const maxQueryExecutionTime =
    typeof slowQueryMs === "number" &&
    Number.isFinite(slowQueryMs) &&
    slowQueryMs > 0
      ? slowQueryMs
      : 0;

  const common = {
    entities: [__dirname + "/../**/*.entity{.ts,.js}"],
    migrations: [__dirname + "/../migrations/*{.ts,.js}"],
    // 第四轮审计（A2）: 迁移互斥收口——migrationsRun 自动迁移没有任何跨实例
    // 互斥，HA --scale admin-api=2 双副本同时 boot 会竞跑同一条 pending 迁移链
    // （migrations 表 SELECT-then-INSERT 竞窗 + DDL 并发）。现恒为 false，迁移
    // 改由 bootstrap（main.ts，生产/测试路径）在 NestFactory.create **之前**
    // 以独立 bootstrap DataSource 显式执行，外层 pg_advisory_lock 互斥（见
    // common/utils/migration-runner.util.ts；锁拿不到轮询等待，finally 释放）；
    // CLI 路径走 migration-lock-cli.ts 同键包裹。development 沿用旧行为：
    // 不自动迁移，靠 CLI 显式跑（main.ts 以同一 nodeEnv 条件门禁）。
    migrationsRun: false,
    // 与 data-source.ts（CLI 迁移路径）同因：TypeORM 1.x 把迁移事务默认模式
    // 从 "each" 改成 "all"，且 "all" 下禁止迁移实例覆盖 transaction
    // （ForbiddenTransactionModeOverrideError）——1790000000022 的 CONCURRENTLY
    // 建索引与 1789900000002 的事务外守卫式 SQL 都依赖 per-migration 覆盖。
    // 空库 + migrationsRun 启动（CI e2e / 新环境自举）时 pending 链必触发该错。
    migrationsTransactionMode: "each",
    synchronize: false,
    logging: config.app.nodeEnv === "development",
    // PERF-1（慢查询日志）: 顶层选项（非 extra），0 = 关闭。详见函数头注。
    maxQueryExecutionTime,
    extra: {
      max: config.database.poolSize,
      // F-10（本轮审计）: 保底空闲连接（poolSize/4，至少 1）。此前只配 max，
      // 低负载时全部连接 idle 超时（30s）关闭，突发流量首批发请求需重新建连
      // （PG ~50-100ms）造成延迟抖动；min 让池内常驻保底连接，冷启动毛刺消失。
      // 读写分离形态下 master/slaves 池共享同一 extra（PostgresDriver.createPool
      // 把 options.extra 合入每个连接池），两端同时受益。
      min: Math.max(1, Math.floor(config.database.poolSize / 4)),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      // L-4: per-statement hard timeout (30s) via pg connection option — fails
      // slow/blocked queries instead of pinning a pooled connection forever.
      statement_timeout: 30000,
      // R12 · task-47：把 PG **会话时区钉成进程时区**。
      //
      // 56 个 naive `timestamp` 列上并存两种写入口径：`DEFAULT now()` 写**会话**
      // 墙钟、pg 驱动的 `Date` 参数绑定写**进程**墙钟。会话与进程不同区时
      // （本机实测 UTC 会话 vs Asia/Shanghai 进程），同一瞬间写进两列读回相差
      // **28,800,000 ms** ⇒ 任何跨列/跨口径的时间比较方向随机器时区翻转。
      // 钉成进程时区后 A/B 两口径合一，且**不改任何业务语义**（`setHours(0,0,0,0)`
      // 的日界、`@Cron` 的服务端默认时区都仍按进程时区）。详见该 util 头注。
      options: buildPgSessionTimezoneOption(),
    },
  };

  // 读写分离关闭（默认）：与旧版一致的单 url 拆字段形态。
  if (!config.database.readReplicaUrl) {
    return {
      type: "postgres",
      host: config.database.host,
      port: config.database.port,
      username: config.database.username,
      password: config.database.password,
      database: config.database.database,
      ...common,
    };
  }

  // 读写分离开启：master 保留拆字段凭据，slaves 用连接串。
  return {
    type: "postgres",
    replication: {
      master: {
        host: config.database.host,
        port: config.database.port,
        username: config.database.username,
        password: config.database.password,
        database: config.database.database,
      },
      // TypeORM 类型面 slaves 声明为凭据对象数组，但 PostgresDriver 等价
      // 支持字符串形式的 { url }（createPool: connectionString: url）——
      // 运行时合法，此处收窄断言；单测钉住产物形态。
      slaves: [config.database.readReplicaUrl],
    },
    ...common,
  } as Record<string, unknown>;
};

// M3: fail-fast in production for critical secrets that have known weak defaults
if (process.env.NODE_ENV === "production") {
  // B-3（SEC-NEW）: registry 出站强制 https —— NPM_REGISTRY_URL /
  // PYPI_REGISTRY_URL 若配 http，其 Basic Auth/token 会明文上网。仅 loopback
  // （localhost / 127.0.0.1 / ::1）允许 http（本地 Verdaccio 默认 4873、
  // registry-pypi 默认 8003 即 http 回环）。URL 内嵌凭据同样拒绝——凭据应
  // 走 NPM_REGISTRY_TOKEN / NPM_REGISTRY_USER / NPM_REGISTRY_PASS / REGISTRY_PASS
  // 独立键，避免经日志/错误回显泄漏。
  //
  // 2026-10-23（真机缺陷，本守卫把 compose 部署**整个打死**）：
  // compose 形态的 registry 地址是**服务名**（http://registry-npm:4873），
  // 既不 https 也不是 loopback → 本校验直接 throw，admin-api 启动即崩溃重启。
  // 也就是说：修好「键没注入」之后，部署反而彻底起不来——两个缺陷叠加。
  //
  // 语义澄清（这才是 B-3 真正要防的）：威胁是**凭据经公网明文传输**。
  // Docker 桥接网内的服务名流量不出宿主，与 loopback 同档。故补一个显式
  // opt-in `REGISTRY_ALLOW_PRIVATE_NETWORK=true`（与 NOTIF_ALLOW_PRIVATE_NETWORK /
  // EXECUTOR_ALLOW_PRIVATE_NETWORK 同族先例），由 compose 注入；
  // 默认 false ⇒ 容器外/公网部署的既有姿态逐字节不变。
  const allowPrivateRegistry =
    process.env.REGISTRY_ALLOW_PRIVATE_NETWORK === "true";
  const registryUrls: ReadonlyArray<readonly [string, string]> = [
    ["NPM_REGISTRY_URL", process.env.NPM_REGISTRY_URL ?? ""],
    ["PYPI_REGISTRY_URL", process.env.PYPI_REGISTRY_URL ?? ""],
    // admin 侧的两个基址同属 registry 出站面，凭据同样走 Basic
    ["ADMIN_NPM_REGISTRY_URL", process.env.ADMIN_NPM_REGISTRY_URL ?? ""],
    ["ADMIN_PYPI_REGISTRY_URL", process.env.ADMIN_PYPI_REGISTRY_URL ?? ""],
  ];
  for (const [name, raw] of registryUrls) {
    if (!raw) continue;
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new Error(`[AutoFlow] ${name} 不是合法的 URL：${raw}`);
    }
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const isLoopback =
      host === "localhost" || host === "127.0.0.1" || host === "::1";
    // 单标签主机名（无点）= Docker/compose 服务名或内网短名，公网不可解析。
    const isServiceName = !host.includes(".") && !host.includes(":");
    const httpAllowed = isLoopback || (allowPrivateRegistry && isServiceName);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && httpAllowed)) {
      throw new Error(
        `[AutoFlow] 生产环境 ${name} 必须使用 https://（仅 localhost/127.0.0.1 允许 http；` +
          `内网服务名需显式设置 REGISTRY_ALLOW_PRIVATE_NETWORK=true）；实际为 '${u.protocol}//${host}'`,
      );
    }
    if (u.username || u.password) {
      throw new Error(
        `[AutoFlow] ${name} 的 URL 不得内嵌凭据 — 请改用 NPM_REGISTRY_USER/NPM_REGISTRY_PASS 或 REGISTRY_PASS`,
      );
    }
  }

  const weakValues = new Set([
    "autocodeflow123",
    "change-this-secret-in-production",
    "change-me-in-production",
    "postgres",
    "",
    "admin123",
    "password",
    "secret",
    "changeme",
    "change-me-at-least-32-chars-in-production",
    "change-me-refresh-secret-at-least-32-chars",
    "change-me-executor-shared-secret",
    "change-me-pypi-password",
    "change-me-pypi-api-key",
    "change_me_to_a_random_secret_32chars",
    "change_me_to_another_random_secret_32chars",
    "change_me_to_a_random_token_16chars",
    "change_me_immediately",
  ]);

  // Validate database password
  const dbPassword = process.env.DB_PASSWORD ?? "";
  if (weakValues.has(dbPassword) || dbPassword.length < 16) {
    throw new Error(
      "[AutoFlow] 生产环境必须将 DB_PASSWORD 设置为强值（>=16 字符，且不能是弱默认值）",
    );
  }

  // Validate JWT secrets
  const jwtSecret = process.env.JWT_SECRET ?? "";
  if (weakValues.has(jwtSecret) || jwtSecret.length < 32) {
    throw new Error(
      "[AutoFlow] 生产环境必须将 JWT_SECRET 设置为强值（>=32 字符，且不能是弱默认值）",
    );
  }

  const jwtRefreshSecret = process.env.JWT_REFRESH_SECRET ?? "";
  if (weakValues.has(jwtRefreshSecret) || jwtRefreshSecret.length < 32) {
    throw new Error(
      "[AutoFlow] 生产环境必须将 JWT_REFRESH_SECRET 设置为强值（>=32 字符，且不能是弱默认值）",
    );
  }

  // SEC-01: access token TTL 格式（s/m/h/d 后缀）+ ≤24h（1d）上限；非法 / 超限启动即拒绝。
  parseJwtExpiresIn(process.env.JWT_EXPIRES_IN || "15m");

  // Validate executor secret
  const executorSecret =
    process.env.EXECUTOR_SECRET || process.env.EXECUTOR_SHARED_TOKEN || "";
  if (weakValues.has(executorSecret) || executorSecret.length < 16) {
    throw new Error(
      "[AutoFlow] 生产环境必须将 EXECUTOR_SECRET 设置为强值（>=16 字符，且不能是弱默认值）",
    );
  }

  // SEC-04: 任务 secrets / webhookSecret / AI apiKey 落库加密 key —— 生产必填。
  // 缺 key 时加密层退化为明文落库（凭据还可能被派发进任务 env），不允许在生产静默发生。
  // 非生产环境保持既有降级路径（明文 + 每进程一条 warn），零破坏升级。
  const secSecretsKey = process.env.SEC_SECRETS_KEY ?? "";
  if (!secSecretsKey) {
    throw new Error(
      "[AutoFlow] 生产环境必须设置 SEC_SECRETS_KEY（openssl rand -hex 32），" +
        "否则任务 secrets / webhookSecret / AI apiKey 将明文落库",
    );
  }

  // ARCH-001: production 必须配置显式 CORS 白名单。优先 CORS_ALLOWED_ORIGINS；
  // 未设置新变量时回退校验旧的 CORS_ORIGINS（保持向后兼容）。
  const corsAllowed = parseAllowedOrigins(
    process.env.CORS_ALLOWED_ORIGINS || process.env.CORS_ORIGINS,
  );
  if (corsAllowed.length === 0) {
    throw new Error(
      "[AutoFlow] 生产环境必须显式设置 CORS_ALLOWED_ORIGINS 为生产来源",
    );
  }
  // ALLOW_LOOPBACK_CORS（显式 opt-in）: 本地 demo / 纯 loopback 部署需要
  // http://localhost:8088 这类来源，但生产守则默认禁止。只有显式设为 "true"
  // 才放行；默认行为不变（仍 fail-fast）。远程/公网部署不要打开。
  const allowLoopbackCors = process.env.ALLOW_LOOPBACK_CORS === "true";
  if (
    !allowLoopbackCors &&
    corsAllowed.some((o) => o.includes("localhost") || o.includes("127.0.0.1"))
  ) {
    throw new Error(
      "[AutoFlow] 生产环境的 CORS_ALLOWED_ORIGINS 不得包含 localhost/127.0.0.1（本地 demo 可显式设置 ALLOW_LOOPBACK_CORS=true）",
    );
  }

  // SEC-02 / ARCH-27 收编: production 下每个 CORS origin 必须是合法的
  // http(s) URL —— 此前该校验在 main.ts bootstrap 内直读 env 重复实现，
  // 现收编到配置层（fail-fast 时点从 NestFactory.create 前移至 ConfigModule
  // 初始化，仍在监听端口之前），main.ts 保留复核注释。
  for (const origin of corsAllowed) {
    if (!origin.startsWith("https://") && !origin.startsWith("http://")) {
      throw new Error(
        `CORS_ALLOWED_ORIGINS 来源 "${origin}" 必须以 http:// 或 https:// 开头`,
      );
    }
    try {
      new URL(origin);
    } catch {
      throw new Error(`CORS_ALLOWED_ORIGINS 来源 "${origin}" 不是合法的 URL`);
    }
  }

  // ARCH-006: production 显式请求 DB_SYNCHRONIZE=true 时 fail-fast，
  // 防止不受控的 schema 修改；synchronize 一律走 migrations。
  if (process.env.DB_SYNCHRONIZE === "true") {
    throw new Error(
      "[AutoFlow] 生产环境禁止 DB_SYNCHRONIZE=true — 请改用数据库迁移",
    );
  }

  // E-03: INITIAL_ADMIN_PASSWORD 弱值 fail-fast —— 仅在该值存在时校验。
  // 未设置（空串）放行，与 users.service「未设置即跳过初始管理员种子」的
  // 既有行为兼容（此时不创建 admin 账号）；一旦设置了弱口令（含 compose
  // 曾内置的缺省 Admin@123456 与 .env.example 旧占位 change_me_immediately）
  // 或短口令（<8 字符）则拒绝启动，防止新部署以可预测口令暴露在可路由网络。
  const initialAdminPassword = process.env.INITIAL_ADMIN_PASSWORD ?? "";
  if (initialAdminPassword.length > 0) {
    const weakAdminPasswords = new Set([
      ...weakValues,
      "Admin@123456", // docker-compose.yml 旧缺省口令
      "12345678",
    ]);
    if (
      weakAdminPasswords.has(initialAdminPassword) ||
      initialAdminPassword.length < 8
    ) {
      throw new Error(
        "[AutoFlow] 生产环境必须将 INITIAL_ADMIN_PASSWORD 设置为强值（>=8 字符，且不能是弱值/已知默认值）— 不设置可跳过初始管理员种子创建",
      );
    }
  }
}
