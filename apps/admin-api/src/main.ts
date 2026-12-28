import { NestFactory, Reflector } from "@nestjs/core";
import {
  ClassSerializerInterceptor,
  INestApplication,
  Logger,
  ValidationPipe,
  VersioningType,
} from "@nestjs/common";
import { SwaggerModule, DocumentBuilder } from "@nestjs/swagger";
// API-I18N：Swagger UI 的中/英语言开关（英文来自 openapi.json 的 x-i18n-en）
import {
  buildSwaggerI18nScript,
  collectEntries,
} from "./common/i18n/swagger-i18n-toggle";
import { ConfigService } from "@nestjs/config";
import helmet from "helmet";
import compression from "compression";
import * as express from "express";
import * as path from "path";
// W-22 (windows-findings): some values are read at DECORATOR-EVAL time —
// notably auth.controller's @Throttle limit from process.env.LOGIN_THROTTLE_LIMIT
// (N16 documents it as env-configurable) — which runs when app.module is first
// imported, i.e. BEFORE ConfigModule's lifecycle applies the `.env` file.
// Load the env file here, before app.module enters the graph, so `.env` and a
// real process environment behave the same. (Import hoisting requires the
// module import below to be dynamic.)
import { config as loadEnvFile } from "dotenv";
import { installAsyncStdout } from "./common/utils/async-stdout.util";
import { shouldSkipEnvFile } from "./config/selftest-env";
import { executorPostureWarning } from "./config/executor-posture";
import { tokenDerivationPostureWarning } from "./config/token-derivation-posture";
import {
  resolveLogLevels,
  TracingConsoleLogger,
} from "./common/tracing/tracing-console-logger";
// R04（2026-11-05）自检 hermeticity：**这个** preload 才是 `.env` 的真正入口
// （ConfigModule 的 envFilePath 是第二条，两条都要受同一开关约束）。
//
// 为什么必须在这里也判：自检以 cwd=apps/admin-api 起子进程，而开发态
// `apps/admin-api/.env` 是指向仓库根 `.env` 的符号链接 ⇒ 这个 preload 会把
// 夹具没显式给的键全部注入（实测 133 个），把执行器认证打掉
// （`test:pull-dispatch` ④⑤ 401）⇒ 「本机红、CI 绿」。
// 未设置 `SELFTEST_SKIP_ENV_FILE=1` 时行为与引入开关前**逐字节一致**。
if (!shouldSkipEnvFile()) {
  loadEnvFile({ path: path.resolve(__dirname, "..", ".env") });
}
// INCIDENT-2026-10-28（P0-2）：stdout/stderr 异步化**必须挂在模块级顶层**。
//
// 为什么不能放进 bootstrap()：TS 编译为 CommonJS 后所有静态 import 提升为
// 文件顶部的 require()，它们**先于**任何模块级语句求值。放 bootstrap() 开头
// 意味着 app.module / configuration.ts 等模块的模块体求值期日志仍走同步写；
// 而 configuration.ts 的启动期校验会在配置错误时 throw 并触发 logFatal——
// 那恰恰是最需要可靠落盘的时刻。
//
// 为什么 import 必须在调用语句之前写：tsc 对 CommonJS 按源码顺序 emit，
// `installAsyncStdout_1 = require(...)` 不会提前到调用处之前，否则就是
// TDZ 崩溃（Cannot access before initialization）。
//
// 调用必须晚于 loadEnvFile：util 在调用期读取 LOG_ASYNC_STDOUT（W-22
// 模块求值期读取），.env 先落盘取值才正确。
//
// 安装后在「目标为普通文件」时才生效；管道/socket/journald 本就是异步写，
// 直接短路（不介入、不注册 exit 钩子）。详见 async-stdout.util.ts。
installAsyncStdout();
// R06（2026-11-05）升级期可操作告警 —— 放在**模块顶层**（与上面同一处）的理由：
//   · 时刻最早：早于迁移与 NestFactory.create，升级后**第一次重启**就能看到，不必等派发失败；
//   · 不撑大 `bootstrap()` 的函数体（体量棘轮按函数体长度算，注释与代码都会计入）。
// 背景：R05 把执行器出站姿态按契约收口（内网执行器必须显式开开关、同机回环恒拒），
// 对存量部署的症状是「每次派发都失败」而启动时毫无提示 ⇒ 这里点名变量 + 两条修法 +
// 指向 docs/UPGRADING.md；开关已开时函数返回 null ⇒ 零噪音。
const postureWarning = executorPostureWarning();
if (postureWarning) Logger.warn(postureWarning, "Bootstrap");
// R15（2026-11-05）：`EXECUTOR_TOKEN_EPOCH_MODE=on` 时的派生密钥姿态告警。
// 纯函数、模块顶层接线（与上面 R06 的 posture 告警同款），不撑大 bootstrap。
// 覆盖两种「打开开关但配置没配好」的静默退化：派生密钥为空（取令牌直接失败）、
// 回落成 EXECUTOR_SECRET（共享口令被复用为派生密钥）。手册：docs/operations.md。
const derivationWarning = tokenDerivationPostureWarning();
if (derivationWarning) Logger.warn(derivationWarning, "Bootstrap");
const importAppModule = async () => (await import("./app.module")).AppModule;
import { HttpExceptionFilter } from "./common/filters/http-exception.filter";
import { HttpMetricsInterceptor } from "./common/interceptors/http-metrics.interceptor";
import { ResponseInterceptor } from "./common/interceptors/response.interceptor";
import { TimeoutInterceptor } from "./common/interceptors/timeout.interceptor";
import { corsOriginValidator } from "./common/utils/cors-origin.util";
import { installShutdownForceExitGuard } from "./common/utils/shutdown-guard.util";
import { buildHelmetOptions } from "./common/utils/security-headers.util";
import { sseAwareCompressionFilter } from "./common/utils/sse-compression.util";
import { createUploadAuthMiddleware } from "./common/middleware/upload-auth.middleware";
import { createIpCeilingMiddleware } from "./common/middleware/ip-ceiling.middleware";
import { PrometheusMetricsService } from "./modules/metrics/prometheus-metrics.service";
import { TrafficLaneInterceptor } from "./modules/runtime-ops/traffic-lanes";
import { SystemConfigService } from "./modules/config/config.service";
import { UsersService } from "./modules/users/users.service";
import { DataSource, DataSourceOptions } from "typeorm";
import { runMigrationsWithAdvisoryLock } from "./common/utils/migration-runner.util";

// OPS-06 / ARCH-008: graceful-shutdown state shared with the process-level
// unhandledRejection handler below — bootstrap() assigns it once the app exists.
let runningApp: INestApplication | null = null;
let shuttingDown = false;

/**
 * F-13 收口：fatal 路径的日志出口 —— 统一走 Nest 的**静态** Logger。
 *
 * 为什么是静态方法：这几处都落在进程启动期/退出期，此刻 Nest 应用可能还没
 * 建好（bootstrap 早期）或正在关闭，按实例注入 LoggerService 不可靠；静态
 * 方法不经过 DI 容器，只需要静态实例引用即可，且在 app.useLogger() 之后仍
 * 由那个 JSON ConsoleLogger 输出，与其余日志同一条流（不再游离在裸文本）。
 *
 * 内容等价性（替换 console.error 时最容易丢的就是它，故显式钉住）：
 *  - Error   → 第二个参数就是 Nest 的 stack 位，原始调用链因此完整落进 JSON
 *              的 `stack` 字段（只传 message 会丢行号，排障时分不清抛出点）。
 *  - object  → 原样交给 Nest（ConsoleLogger 会 inspect / 收进 `params`），
 *              与 console.error 打印对象的行为一致；若在这里 String()，
 *              会退化成 "[object Object]"——把排障信息**反向删掉**。
 *  - 其他原始值 → String() 拼在消息后；分隔符与 console.error 的多参数口径
 *              一致（空格），日志正文逐字不变。
 */
function logFatal(message: string, detail?: unknown): void {
  if (detail instanceof Error) {
    Logger.error(`${message} ${detail.message}`, detail.stack, "Bootstrap");
    return;
  }
  if (detail === undefined) {
    Logger.error(message, "Bootstrap");
    return;
  }
  if (typeof detail === "object" && detail !== null) {
    // 交给 Nest inspect / params 收口（不 String()，否则丢内容）
    Logger.error(message, detail, "Bootstrap");
    return;
  }
  Logger.error(`${message} ${String(detail)}`, "Bootstrap");
}

/**
 * OPS-06 / ARCH-008: attempt a graceful shutdown instead of an abrupt
 * process.exit — lets enableShutdownHooks() drain in-flight requests, close
 * DB pools and flush Bull jobs. A hard 10 s timer guarantees the process still
 * exits non-zero (so the container orchestrator restarts it) if cleanup hangs.
 */
async function gracefulFatalShutdown(reason: unknown): Promise<void> {
  logFatal("[FATAL]", reason);
  if (shuttingDown) return; // 递归信号（close 期间的 rejection）不重复触发
  shuttingDown = true;
  const forceExit = setTimeout(() => {
    logFatal("[FATAL] Graceful shutdown timed out after 10s — forcing exit(1)");
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  try {
    await runningApp?.close();
  } catch (closeErr) {
    logFatal("[FATAL] Error during graceful shutdown:", closeErr);
  }
  process.exit(1);
}

/**
 * 第四轮审计（A2）: 生产迁移互斥——migrationsRun 自动迁移已关闭
 * （configuration.ts），迁移改在 NestFactory.create **之前**执行：
 *  - 顺序依据：旧 migrationsRun 在 TypeORM 模块初始化期跑迁移，早于其他
 *    模块的 onModuleInit（users.service 初始管理员种子等 DB 写入）——本函数
 *    置于 bootstrap 最前，保住「先迁移、后种子/调度」的既有时序契约；
 *  - 互斥依据：pg_advisory_lock（固定常量键，migration-runner.util.ts）——
 *    HA `--scale admin-api=2` 双副本同时 boot 时后到者轮询等待，先到者跑完
 *    （其余副本 runMigrations 发现无 pending 即 no-op）；
 *  - 形态依据：用**独立 bootstrap DataSource**（buildTypeOrmDataSourceOptions
 *    同一构造）跑完即 destroy，随后 Nest app 再建自己的连接池——避免
 *    「NestFactory.create 先完成全部模块初始化（含 DB 种子）再补迁移」的
 *    时序倒挂；双重建连的成本是启动期一次额外的池初始化（毫秒级），可接受。
 *  - development 沿用旧行为：不自动迁移（与旧 migrationsRun 条件逐字一致），
 *    由开发者显式跑 npm run migration:run（migration-lock-cli.ts 同键带锁）。
 */
async function runBootstrapMigrations(): Promise<void> {
  // configuration 也须动态 import：静态 import 会在顶部 loadEnvFile() 之前
  // 求值其 production fail-fast 块（W-22 同款时序问题，见 importAppModule 注释）。
  const configurationModule = await import("./config/configuration");
  const cfg = configurationModule.default();
  if (cfg.app.nodeEnv === "development") return;

  const bootstrapDs = new DataSource(
    // buildTypeOrmDataSourceOptions 的公开返回面刻意是 Record<string, unknown>
    // （replication.slaves 字符串形态运行时合法但不在官方类型面，见
    // configuration.ts 尾部收窄断言注释）——与 DataSourceOptions 无重叠，
    // TS2352 下须经 unknown 中转；产物形状由 configuration.spec 钉住。
    configurationModule.buildTypeOrmDataSourceOptions({
      database: {
        host: cfg.database.host,
        port: cfg.database.port,
        username: cfg.database.username,
        password: cfg.database.password,
        database: cfg.database.database,
        poolSize: cfg.database.poolSize,
        readReplicaUrl: cfg.database.readReplicaUrl,
      },
      app: { nodeEnv: cfg.app.nodeEnv },
    }) as unknown as DataSourceOptions,
  );
  await bootstrapDs.initialize();
  try {
    await runMigrationsWithAdvisoryLock(bootstrapDs);
  } finally {
    await bootstrapDs.destroy().catch((): undefined => undefined);
  }
}

async function bootstrap() {
  // SEC-02 / ARCH-001 / ARCH-27: production CORS 白名单校验（显式配置、
  // 禁 localhost、合法 http(s) URL）已统一收编到 configuration.ts 的
  // fail-fast 块 —— 在 ConfigModule 初始化（NestFactory.create 内）抛出，
  // 仍早于 app.listen，bootstrap().catch 会以非零码退出。此处不再直读
  // process.env 重复实现同一校验。

  // 第四轮审计（A2）: 先跑带 advisory lock 互斥的生产迁移，再创建 Nest 应用
  // （时序/互斥/形态依据见 runBootstrapMigrations 头注）。
  await runBootstrapMigrations();

  // W-22: dynamic require so app.module (and its controllers' @Throttle
  // decorators reading process.env at class-definition time) evaluates AFTER
  // loadEnvFile() above has populated process.env from `.env`.
  // R282：停机强制关闭 HTTP 连接。Nest ExpressAdapter 只有在 forceCloseConnections
  // 时才 track sockets；缺省 false 时 closeOpenConnections() 是空操作，任何
  // keep-alive 客户端（PULL 长轮询/SSE/浏览器轮询）都能让 httpServer.close()
  // 无限等一个新的 active request（实测：在线 PULL 执行器在线时 SIGTERM 必
  // 15s ShutdownGuard 强退）。该选项只影响 HTTP socket 的 close 行为，不改
  // Nest 停机顺序：onModuleDestroy → beforeApplicationShutdown → httpAdapter.close
  // → onApplicationShutdown 仍逐段先跑完。
  const app = await NestFactory.create(await importAppModule(), {
    forceCloseConnections: true,
  });
  // OPS-06 / ARCH-008: expose the app instance to the fatal-signal handlers
  // below so they can trigger a graceful close instead of an abrupt exit.
  runningApp = app;

  // ARCH-27: 配置统一经 ConfigService 读取 —— 以下 bootstrap 逻辑
  // （helmet/trust-proxy/CORS/swagger/port）全部改用 configuration.ts
  // 注册的配置节，不再直读 process.env。
  const configService = app.get(ConfigService);

  // A4（第三轮审计·低）：THROTTLE_ENABLED=false 是全局旁路逃生门（app.module
  // ThrottlerModule 的顶层 skipIf）——它关掉的**包括登录与任务 webhook 等敏感
  // 面**的限流，不只是普通 API。误配（或忘配回 true）时攻击面直接暴露且无
  // 任何日志线索，故启动时 loud warn：多行 + 显式警示语，让运维在启动日志里
  // 一眼可见。skipIf 每请求重读 ConfigService，运行期改回 true 即生效（新请求），
  // 本告警只陈述启动时刻的配置。
  if (configService.get<boolean>("throttle.enabled") === false) {
    Logger.warn(
      "------------------------------------------------------------------",
      "Bootstrap",
    );
    Logger.warn(
      "[SECURITY] 限流已全域关闭（THROTTLE_ENABLED=false，含登录/webhook 等敏感面），仅限受控环境（本地调试/压测）使用！",
      "Bootstrap",
    );
    Logger.warn(
      "------------------------------------------------------------------",
      "Bootstrap",
    );
  }

  // P2: the execution callback batch legitimately exceeds the 1 MB global
  // cap (100 items × up to 512 KB of logs each) — parse that route with a
  // dedicated larger limit first; body-parser skips already-parsed bodies.
  // R-08（DEEP_REVIEW 0ef3bbe）：verify 里直接引用 body-parser 的 buf，不再
  // Buffer.from 拷贝一份——该路由上限 55MB，此前每请求峰值内存 = 解析对象 +
  // 55MB rawBody 副本 ×2。buf 不会被 body-parser 复用/改写，引用安全。
  // F1（2026-10-27 审计轮 #7）：per-IP 硬顶，必须注册在 55MB parser **之前**——
  // 超限请求根本不进入解析。为什么需要它：回调的 60/min 是按
  // x-executor-address 分桶的（B-2 为 NAT 后多执行器而改），而该头客户端可设，
  // 换头即换桶 ⇒ 聚合速率无上限；而这条路由是全仓唯一的 55MB 预认证解析面。
  // 额度按正常机队留 2 倍余量（100 台 × 60/min = 6000/min），可用
  // CALLBACK_IP_CEILING_PER_MINUTE 调整；多副本时是每副本独立计数。
  app.use(
    "/api/executions/callback",
    createIpCeilingMiddleware({
      limit:
        configService.get<number>("throttle.callbackIpCeilingPerMinute") ??
        12_000,
      label: "executions/callback",
    }),
  );

  app.use(
    "/api/executions/callback",
    express.json({
      limit: "55mb",
      verify: (req: express.Request & { rawBody?: Buffer }, _res, buf) => {
        req.rawBody = buf;
      },
    }),
  );

  // Agent LLM relay may carry inline screenshots (base64). Only authenticated
  // executor tokens reach this route; cap at 16MB (4 images × 3MB base64 +
  // prompt) so a full-screen PNG does not get rejected by the 1MB global cap.
  app.use("/api/agent-collab/llm", express.json({ limit: "16mb" }));

  // S-11: cap JSON body size to 1 MB to prevent oversized-payload DoS
  app.use(
    express.json({
      limit: "1mb",
      verify: (req: express.Request & { rawBody?: Buffer }, _res, buf) => {
        req.rawBody = Buffer.from(buf);
      },
    }),
  );
  // O-3（SEC-NEW）: extended:false —— 表单体用 querystring 解析（非 qs 嵌套
  // 对象）。本项目无任何端点依赖嵌套表单；API 均为 JSON（rawBody 校验在上）。
  // qs 原型污染虽已由 override qs@^6.16.0 修复，仍按纵深防御收窄解析面。
  app.use(express.urlencoded({ limit: "1mb", extended: false }));

  // SEC-08: security headers via helmet — production CSP explicitly tightened
  // (per-directive rationale in security-headers.util.ts), dev keeps CSP off
  // for Swagger UI inline scripts. Deployment-shape basis (surveyed 2026-09-08):
  // admin-web is a separate nginx-hosted Vite artifact (different origin from
  // this API), production Swagger is disabled (ARCH-007 below), SSE streams are
  // same-origin so `connect-src 'self'` covers them — a strict API-side CSP
  // breaks nothing. HSTS/Referrer-Policy are pinned explicitly for production.
  const isProductionEnv =
    configService.get<string>("app.nodeEnv") === "production";
  app.use(helmet(buildHelmetOptions(isProductionEnv)));

  // O-22: gzip HTTP responses for JSON/HTML payloads. SSE responses MUST be
  // excluded — a never-ending text/event-stream cannot be buffered into a gzip
  // block, and compressing it would break per-line flushing.
  // P1-1a（nginx-sse 生产事故根治）：旧的 filter 只按路径排除 /logs/stream，
  // 漏掉了后来的 /metrics/stream 与 /executions/stream —— text/event-stream 在
  // mime-db 中是 compressible，默认 filter 放行 gzip 后 res.write 进 zlib deflate，
  // 小帧滞留 zlib 内部缓冲（不满 16KB chunkSize 且无人 flush 就永不落 socket），
  // 心跳/快照帧全部被吞 → nginx 60s proxy_read_timeout upstream timed out。
  // 现改为按响应 content-type 豁免（writeHead 时 Content-Type 已由 SSE 控制器
  // setHeader，时序依据与 /logs/stream 路径兜底见 sse-compression.util.ts 头注），
  // 未来任何 SSE 路由自动豁免；其余请求仍走 compression 默认判定链。
  // 判定谓词抽在 common/utils/sse-compression.util.ts（单测直接测它，不 import
  // 本文件——顶层有 dotenv 副作用）。
  app.use(
    compression({
      filter: sseAwareCompressionFilter,
    }),
  );

  // F-6: trust proxy is OPT-IN. Unconditional `trust proxy = 1` made req.ip
  // (throttler tracker, audit IP) follow the client-supplied X-Forwarded-For
  // chain when admin-api is reached directly, letting an attacker rotate the
  // rate-limit key per request. Enable TRUST_PROXY=true only when a trusted
  // reverse proxy (nginx / load balancer) actually fronts this instance and
  // overwrites XFF.
  if (configService.get<boolean>("app.trustProxy")) {
    app.getHttpAdapter().getInstance().set("trust proxy", 1);
  }

  // S10 / ARCH-001: CORS — explicit whitelist only via CORS_ALLOWED_ORIGINS
  // (falls back to legacy CORS_ORIGINS). The old isLanOrigin() auto-allow for
  // private/LAN networks (localhost / 10.x / 192.168.x / 172.16-31.x) was
  // removed: any host on a shared network could previously issue cross-site
  // requests. LAN deployments must now list their origins explicitly.
  // When no whitelist is configured, development defaults to http://localhost:*
  // and http://127.0.0.1:* only (see isOriginAllowed).
  // '*' + credentials is rejected by browsers so we use a callback instead.
  // ARCH-27: 白名单取自 configuration.ts cors.allowedOrigins（同一份
  // fail-fast 校验结果），生产 URL 合法性校验也在配置层完成。
  // F-40（UIUX 审计 P1-1）：拒绝从裸 Error（冒泡成 500「服务器内部错误」）改为
  // corsOriginValidator 里的 AppError——规范 403 + CORS_ORIGIN_NOT_ALLOWED 封套。
  const allowedOrigins = configService.get<string[]>("cors.allowedOrigins");
  const isDevelopment =
    configService.get<string>("app.nodeEnv") !== "production";

  app.enableCors({
    origin: corsOriginValidator(allowedOrigins, isDevelopment),
    methods: "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
    credentials: true,
    // R1-2（2026-12-02）：跨域（VITE_API_URL_EXTERNAL 场景）下浏览器默认隐藏
    // 自定义响应头，前端读不到列表截断信号 ⇒ 提示静默消失。显式 expose 后
    // 同源/跨域两条路径行为一致；X-Trace-Id 同批补上（排障一直在用它）。
    exposedHeaders: [
      "X-Result-Truncated",
      "X-Result-Limit",
      "X-Trace-Id",
      "X-Audit-Recorded",
      // W41-E：审计导出完整性头（sha256 摘要 / 是否截断 / 导出总行数），跨域调用方要能读到。
      "X-Audit-Digest",
      "X-Audit-Truncated",
      "X-Audit-Total-Count",
    ],
  });

  // OPS-03 / OBS3-07：Trace-Id 中间件在 AppModule 装配——它只做「生成/回显
  // X-Trace-Id + 写 req.traceId」，5xx/22P02 日志行用它做请求关联。
  // **不做**跨服务透传：曾经配套的 TraceService/TraceModule 从未被任何模块
  // import（死代码），已删除；出站请求不带 X-Trace-Id。若将来要做真正的
  // 跨进程追踪，走 app.module 里 opentelemetry 开关 + W3C traceparent，
  // 而不是恢复那套没人调用的 ALS 服务。

  // ARCH-002: Serve uploaded packages as static files — behind authentication.
  // Previously /uploads was fully public: anyone knowing the filename could
  // download application packages (potentially sensitive code/config).
  // Now every request must present either:
  //  - an admin user JWT (same jwt.secret / type=access rules as JwtStrategy), or
  //  - the executor shared token (verifyExecutorToken), so executor-node can
  //    still fetch `packageUrl` machine-to-machine.
  // Public download whitelist: PUBLIC_UPLOAD_PREFIXES in
  // common/middleware/upload-auth.middleware.ts is intentionally EMPTY today —
  // no consumer of /uploads is anonymous by design. If a genuinely public
  // sub-path is needed later (e.g. webhook-delivered receipts), add its prefix
  // there rather than re-opening the whole directory.
  const uploadsPath = path.join(process.cwd(), "uploads");
  app.use(
    "/uploads",
    createUploadAuthMiddleware(
      app.get(ConfigService),
      app.get(SystemConfigService),
      [],
      app.get(UsersService),
    ),
    express.static(uploadsPath),
  );

  // Global prefix
  app.setGlobalPrefix("api");

  // F-04（本轮审计）: 版本化机制就绪——URI 型版本化，**刻意不设 defaultVersion**。
  // 若设 defaultVersion='1'，全部既有路由会被重写为 /api/v1/*，一次性破坏
  // admin-web / acf-cli / mcp-server / executor-node（/executors/pull、
  // /executions/callback、/uploads 等机器对机器路径）等所有存量消费方。
  // 不带 defaultVersion 时，无 @Version 的路由保持原路径（VERSION_NEUTRAL，
  // 行为逐字节不变，已核对 @nestjs/core route-path-factory：version 为空时
  // 跳过版本前缀拼接）；未来破坏性变更从 @Version('2') 的新路由平滑引入，
  // 老消费方继续打 /api/v1 语义（旧路径）直到收敛。
  app.enableVersioning({ type: VersioningType.URI });

  // F-13（本轮审计）: 全局结构化 JSON 日志——NestJS 11 ConsoleLogger 原生
  // `json: true`（零新依赖、零调用点改动）：单行 JSON
  // `{level, pid, timestamp, message, context?, stack?}`，ELK/Loki 可直接索引，
  // 取代默认人类可读文本（[Nest] 12345 - ...）。级别按 LOG_LEVEL 映射
  //（error/warn/info/debug/verbose，Joi 已注册、configuration.ts app.logLevel
  // 已映射，见 F-13 配置段）。注意：main.ts 里**已不再有裸 console 调用**——
  // fatal 路径（gracefulFatalShutdown / bootstrap().catch）统一走静态
  // Logger.error（见文件头 logFatal 的注释：静态方法不依赖 DI，启动期和
  // 退出期都安全），因此同样落在本 JSON logger 的输出流里。
  // F4：改用 TracingConsoleLogger——JSON 形状/级别过滤完全沿用父类，仅在
  // 请求 ALS 上下文内顶层追加 traceId（X-Trace-Id，不是 W3C OTEL traceId）。
  // 级别映射抽到 resolveLogLevels（size-caps：bootstrap 主体只减不增）。
  const logLevels = resolveLogLevels(configService.get<string>("app.logLevel"));
  app.useLogger(
    new TracingConsoleLogger("Bootstrap", {
      json: true,
      colors: false,
      logLevels,
    }),
  );

  // Global pipes
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      // N13: reject requests that contain extra fields not declared in the DTO
      // so callers get a 400 instead of silent field stripping
      forbidNonWhitelisted: true,
    }),
  );

  // Global filters
  app.useGlobalFilters(new HttpExceptionFilter());

  // Global interceptors
  // ClassSerializerInterceptor must come before ResponseInterceptor so that
  // @Exclude() fields are stripped before the response wrapper runs.
  // ARCH-27: TimeoutInterceptor reads app.requestTimeoutMs via ConfigService
  // (no more module-load-time process.env read).
  // HTTP RED（本轮新增）：最先安装，让 finalize() 落在整条拦截器链的**外层**
  // ——此时 ClassSerializerInterceptor 的字段裁剪与 ResponseInterceptor 的信封
  // 包装都已跑完，读到的 statusCode 就是真正写回客户端的那个。服务实例从
  // 容器取（MetricsModule 已导出 PrometheusMetricsService），埋点只写该服务
  // 的进程内快照，与 /api/metrics 抓取端点解耦。
  app.useGlobalInterceptors(
    new HttpMetricsInterceptor(app.get(PrometheusMetricsService)),
    app.get(TrafficLaneInterceptor),
    new TimeoutInterceptor(app.get(Reflector), app.get(ConfigService)),
    new ClassSerializerInterceptor(app.get(Reflector)),
    new ResponseInterceptor(),
  );

  // ARCH-007: production environments skip building
  // the OpenAPI document entirely (saves startup work, and hardcoded server
  // URLs can never leak via logs/debug output of the doc object).
  if (configService.get<string>("app.nodeEnv") !== "production") {
    const config = new DocumentBuilder()
      .setTitle("AutoFlow Admin API")
      .setDescription(
        `
## AutoFlow Admin API Documentation

AutoFlow is a modern workflow automation platform providing task orchestration, execution management, and monitoring.

### Authentication

- **JWT Token**: Bearer Token authentication
- **Obtain token**: via \`POST /api/auth/login\`
- **Token format**: \`Bearer <token>\`

### API Structure

| Module | Path prefix | Description |
|--------|-------------|-------------|
| Auth | /api/auth | Login, logout, token refresh |
| Users | /api/users | User management |
| Tasks | /api/tasks | Task management, triggering, execution |
| Executors | /api/executors | Executor management, config, monitoring |
| Notification | /api/notification | Notification channel config |
| Config | /api/config | System configuration |
| Audit | /api/audit | Audit logs |
| Metrics | /api/metrics | Performance metrics |
| Health | /api/health | Health checks |

### Error Response Format

\`\`\`json
{
  "code": 400,
  "message": "Error description",
  "data": null,
  "timestamp": "2024-01-01T12:00:00Z",
  "path": "/api/tasks"
}
\`\`\`

> 字段说明（与 \`common/filters/http-exception.filter.ts\` 的实际输出逐字段一致，
> F-05 本轮已对齐）：
> - \`code\`：HTTP 状态码（与成功响应包的 \`code\` 同语义）；
> - \`data\`：校验失败时为错误详情数组（如 DTO 校验错误），其余为 \`null\`；
> - \`timestamp\` / \`path\`：发生时间 / 请求路径，便于追踪。
> 注意：响应包**没有** \`statusCode\` / \`error\` 字段（旧版 Swagger 文档曾描述
> NestJS 默认错误形状，与全局过滤器的实际输出不符，消费方按 \`code\` 取状态码）。

### Success Response Format

\`\`\`json
{
  "code": 200,
  "message": "success",
  "data": {}
}
\`\`\`

### Paginated Response Format

> 与 \`common/dto/pagination.dto.ts\` 的 \`paginate()\` **逐字段一致**：请求侧是
> \`page\` / \`pageSize\`（\`limit\` 不存在，\`forbidNonWhitelisted\` 会直接 400），
> 响应侧同时下发 \`list\` 与 \`items\`（双键为兼容存量消费方，CLI/MCP 读 \`list\`）。

\`\`\`json
{
  "code": 200,
  "message": "success",
  "data": {
    "list": [],
    "items": [],
    "total": 100,
    "page": 1,
    "pageSize": 20,
    "totalPages": 5
  }
}
\`\`\`

### Notes

1. All endpoints require authentication unless explicitly marked as public
2. Request parameters must conform to DTO definitions
3. Sensitive fields (passwords, secrets) are redacted in responses
4. Swagger docs are not exposed in production
    `,
      )
      .setVersion("1.0.0")
      .setContact(
        "AutoFlow Team",
        "https://github.com/autocodeflow",
        "support@autocodeflow.io",
      )
      .setLicense(
        "MIT License",
        "https://github.com/autocodeflow/autocodeflow/blob/main/LICENSE",
      )
      .addBearerAuth(
        { type: "http", scheme: "bearer", bearerFormat: "JWT" },
        "JWT",
      )
      .addSecurityRequirements("JWT")
      .addServer("http://localhost:3105", "Local development")
      .build();

    const document = SwaggerModule.createDocument(app, config, {
      deepScanRoutes: true,
    });

    // SEC-06: only expose Swagger UI in non-production environments
    //
    // API-I18N：把「中/英」语言开关注入文档页。
    // 英文由 scripts/api-i18n/inject-openapi-en.mjs 以 `x-i18n-en` 扩展键写入
    // openapi.json（说明见该脚本头注）。这里只做**展示层**切换：不动
    // description 本身，故"复制 curl / 下载 JSON"拿到的仍是原始文档。
    const i18nEntries = collectEntries(document);
    SwaggerModule.setup("api/docs", app, document, {
      swaggerOptions: {
        persistAuthorization: true,
        tagsSorter: "alpha",
        operationsSorter: "method",
        defaultModelsExpandDepth: -1,
      },
      customSiteTitle: "AutoFlow Admin API",
      customJsStr:
        i18nEntries.length > 0
          ? buildSwaggerI18nScript(i18nEntries)
          : undefined,
    });
  }

  // ARCH-27: 端口取自 configuration.ts app.port（PORT 经 Joi 校验）。
  const port = configService.get<number>("app.port") ?? 3105;
  const logger = new Logger("Bootstrap");
  // OPS-05: graceful shutdown — lets K8s/docker stop drain in-flight requests before exit
  app.enableShutdownHooks();
  // OPS-P3b: 信号停机兜底——enableShutdownHooks 的正常路径会等 worker.close()
  // 排空 in-flight job，极端时挂死到 K8s SIGKILL。收到 SIGTERM/SIGINT/SIGBREAK
  // 后 arm 一个 15s 强制 exit(1) 定时器（unref，正常排空完成不阻止退出），
  // 与 fatal 路径 gracefulFatalShutdown 的 10s 硬超时互补。
  installShutdownForceExitGuard();
  // R-08 (windows-findings): on Windows taskkill cannot deliver SIGTERM to a
  // console app; Ctrl+Break surfaces as SIGBREAK. Route it through the same
  // shutdown hooks so a manually stopped admin-api drains cleanly.
  // No-op on POSIX (the event never fires there).
  process.on("SIGBREAK", () => {
    void app.close();
  });
  await app.listen(port);
  logger.log(`Application is running on: http://localhost:${port}`);
  if (configService.get<string>("app.nodeEnv") !== "production") {
    logger.log(`Swagger docs: http://localhost:${port}/api/docs`);
  }
}

// OPS-06: ensure startup errors are logged and process exits non-zero so
// container orchestration (K8s, Docker) can detect and restart the container.
// ARCH-008: unhandledRejection no longer calls process.exit(1) directly — that
// bypassed enableShutdownHooks() and could corrupt in-flight work (DB pools,
// Bull job states). We log a fatal error, then close the app gracefully with a
// 10 s hard-timeout fallback (gracefulFatalShutdown) that still exits(1) so
// orchestration restarts the container.
process.on("unhandledRejection", (reason: unknown) => {
  // NestJS catches most errors, but background tasks or event emitters can
  // still produce unhandled rejections — treat them as fatal after cleanup.
  void gracefulFatalShutdown(
    `Unhandled promise rejection: ${reason instanceof Error ? reason.stack : reason}`,
  );
});

// ARCH-008: uncaughtException — the process is in an undefined state by
// definition (Node.js guidance: an uncaught exception is not safely
// recoverable), so we keep exiting, but still drain gracefully first via the
// same 10 s-timeout helper. Anything thrown during shutdown forces exit(1).
process.on("uncaughtException", (err: Error) => {
  void gracefulFatalShutdown(
    `Uncaught exception: ${err?.stack ?? String(err)}`,
  );
});

bootstrap().catch((err: unknown) => {
  logFatal("[FATAL] Bootstrap failed:", err);
  process.exit(1);
});
