import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { Readable } from 'stream';
import { logger } from './logger';
import { getAllAdminUrls, getCurrentAdminUrl, failover } from './admin-client';
import { getCurrentToken, forceTokenRefresh } from './middleware/auth';
import { executorAddressHeaderFor } from './callback';
// 日志注入：文件名来自磁盘目录项（POSIX 下可含 \n/\r/\x1b/\x00），
// 进单行日志前净化控制字符；JSON.stringify 分支本身已安全，保持不变。
import { sanitizeLogText } from './sanitize-log-text';

/**
 * FEAT-05: 执行产物（artifacts）收集与上传 —— executor-node 侧。
 *
 * 与 executor-python/artifacts.py 对等：任务把交付物写进工作目录下的
 * `artifacts/`，任务结束时收集清单 [{name,size,sha256}]，逐文件 multipart PUT
 * 上传到 admin `/api/executions/:execId/artifacts/:name`（机器鉴权，复用回调
 * 同一 token），清单随终态回调上报。artifacts 永远 best-effort —— 任何异常只
 * 记日志，绝不抛出、绝不阻塞任务终态。
 *
 * 上传体走 `createReadStream` + `Readable.toWeb` 的流式 multipart：旧实现
 * `fs.readFileSync` + `new Blob([buf])` 在 100MB 上限的单个产物上制造约
 * 2×文件大小的同步内存尖峰（Buffer + Blob 副本 + FormData 序列化），多产物
 * 并发时足以打爆桌面端渲染进程。现在整条链是常量内存的 stream。
 *
 * 发现 3（2026-12-01 运行时审计，本轮修复）：收集阶段分两块
 *   ① 哈希 —— `createHash` + `createReadStream` 异步流式（旧实现是
 *      `readSync` 整段同步，2GB 实测 1513ms 内事件循环零调度）；
 *   ② 上传 —— `ARTIFACT_UPLOAD_CONCURRENCY=4` 有界并发（旧实现串行），
 *      清单顺序仍由 `readdir().sort()` + 下标落位保证。
 * 两处都只改「怎么算/怎么发」，**不动产物阶段与终态回调的先后契约**：清单仍然
 * 在 `pushCallback` 之前算完并随回调上报（见 routes/execute.ts 的
 * collectTerminalArtifacts）。
 */

export const MAX_ARTIFACT_COUNT = 20;
export const MAX_ARTIFACT_SIZE = 100 * 1024 * 1024; // 100 MB
// 发现 3（executor-runtime.md 2026-12-01 第 4 节）：20 个产物上传原先**串行**，
// 单文件 60s 超时叠加 failover 重试 ⇒ 内网 4–40s、admin 不可达时上界
// 20×60s×尝试数，这段时间全在终态回调之前，admin 侧 execution 行一直是 running
//（stale sweep 有误判「跑完却失联」的风险）。改为有界并发后墙钟从
// Σt_i 降到 ≈ Σt_i/4。上限取 4：与审计建议一致，且远比单机出口带宽能吃的
// 并发温和（同时打开的文件句柄 + 4 条流式 multipart 连接）。
export const ARTIFACT_UPLOAD_CONCURRENCY = 4;
const HASH_CHUNK = 1024 * 1024; // 1 MiB，流式哈希分块

/**
 * ARTIFACT-RETRY（2026-12-02，与 executor-python/artifacts.py 同一套语义）：
 * 产物上传对 **429 / 503** 做**有界退避重试**，仍在终态回调之前完成。
 *
 * 为什么需要：上一轮（ARTIFACT-THROTTLE）把 429 从「静默丢弃」改成「warn 后
 * 丢弃」，但**丢弃本身没变**。而 429 恰恰是唯一「等一会儿就好」的一档——admin
 * 的 `ARTIFACT_UPLOAD_THROTTLE_LIMIT`（默认 600/min/执行器）在 4 路并发收尾、
 * 或多台执行器共用桶身份时会被瞬时打满；一次不加退避的 PUT 撞上去，产物就永久
 * 丢了（任务成功、下载 404）。503 同理（admin 侧滚动重启 / 上游短暂不可用）。
 *
 * 边界（这些数字就是契约，测试逐条断言）：
 *   - **只重试 429/503**。其它 4xx（400 非法名/id、401 token 轮换、403 无权限、
 *     sha 不符…）是**确定性**的：重试只会把同样的拒绝重复三遍，白白推迟回调。
 *   - **最多 3 次尝试**（1 次首发 + 2 次重试）。
 *   - 指数退避 ±20% jitter：200ms → 600ms（`RETRY_JITTER_RATIO` 与 admin 侧
 *     `retry-backoff.util.ts` 同口径，避免多执行器「整齐地」同时重试形成
 *     二次尖峰）。
 *   - **重试开销 ≤10s/文件**（退避 + 重试请求），但**首请求仍是原本的 60s**：
 *     预算从「第一次决定重试」那一刻开始计时，不覆盖首请求 —— 100MB 产物在
 *     20Mbps 链路要 ≈40s，把首请求也夹进 10s 会把「原本能传完的大产物」变成
 *     必丢（那是回归，不是预算生效）。故单文件墙钟上界 =
 *     **首请求 60s + 重试阶段 10s**，且只有撞上 429/503 才会进入重试阶段。
 *   - `Retry-After`（秒或 HTTP-date）存在时**优先**于本地退避；解析失败则忽略。
 *     admin 说「再等 2s」比我们猜的 200ms 更权威，且能避免在桶还没回血时又撞一次。
 *   - **429 重试耗尽 ⇒ 维持「跳过 + warn」语义**（尽力而为铁律），**不抛、不
 *     failover**：限流桶按执行器/地址分，换一台 admin 不会让同一个桶回血。
 *   - **503 重试耗尽 ⇒ 回到既有 failover**（再试备用地址）：503 是**端点级**
 *     瞬时故障，备用 admin 是另一台机器、另一套桶，与 429 不是一回事。这条
 *     既有语义在 `__tests__/artifacts-streaming.spec.ts` 里已被验收，不能被
 *     重试吞掉。
 *   - **预算耗尽 ⇒ 不再发任何请求**（任何状态）：剩下的是终态回调的时间。
 *   - 尝试次数按**端点**计：重试 = 同一请求打同一端点（3 次上限落在同一地址），
 *     failover 不是重试（不消耗主地址额度）。真正的墙钟上界只有 `deadline`。
 *
 * 与「上传顺序 / 有界并发 4 / 背压 / 回调前完成」的关系（全部不变）：
 * 重试发生在 `uploadOne` 内部、仍在同一个 worker 的信号量槽位里 —— 并发度不会
 * 因为「重试中的请求」被放大（每个 worker 同一时刻只有 1 个在飞请求），清单顺序
 * 仍由 `runBounded` 的下标落位决定，整段依旧在 `pushCallback` 之前完成。
 *
 * ## 为什么 429 与 503 不对称（评审要点）
 *
 * 两档状态码共用同一套「3 次尝试 / 200→600ms±20% / 10s 重试预算 / Retry-After
 * 优先」的重试机器，**差别只在预算与次数耗尽之后做什么**，因为它们的故障域不同：
 *
 *   - **429 = 限流，桶跟着执行器走**。admin 侧 `ExecutorAwareThrottlerGuard` 的桶键
 *     是 `executor:{x-executor-address}`（见 ARTIFACT-THROTTLE）。也就是说：把请求
 *     换到备用 admin 地址，**同一执行器仍落进同一个键**，桶早已告罄 —— failover
 *     只会再打一次注定被拒的请求，然后把重试额度一起烧掉。429 唯一有效的动作是
 *     **等**（Retry-After 优先，其次本地退避），等到次数/预算耗尽就是真的还没回血
 *     ⇒ 跳过 + 一条 warn（把「该调哪个旋钮」写进日志）。
 *   - **503 = 端点级不可用**。故障域是「这一台 admin」（滚动重启、连接池耗尽、
 *     单机过载），备用地址是**另一台机器、另一套桶、另一份连接池**，所以 503 在
 *     重试耗尽后回到**既有 failover**（每端点各 3 次尝试、各自退避）才是正确动作。
 *     这条语义不是新加的善意，而是上一轮已验收的既有契约
 *     （`__tests__/artifacts-streaming.spec.ts`：b.txt 主地址 503 后仍试了备用地址），
 *     重试不得把它吞掉。
 *
 * 一句话：**429 等（换地址无用），503 换（换地址有用）**。两者都不会抛异常、
 * 都不会越过预算继续发请求，也都只留一条 warn。
 */
export const ARTIFACT_RETRY_MAX_ATTEMPTS = 3;
/**
 * 退避基准表（ms）：第 1 次失败后 200ms，第 2 次失败后 600ms（×3 增长 ——
 * 与产品口径「200ms / 600ms ±20%」逐字对应；超出表长的尝试按 2 倍继续外推，
 * 目前不可能触发，因为总尝试数上限就是 3）。表比公式更好审计：评审时能直接
 * 对着时间线核对，而不用心算 2^n。
 */
export const ARTIFACT_RETRY_DELAYS_MS: readonly number[] = [200, 600];
/** 表首项（=「首次重试」的基准延迟），保留给调用方/日志引用。 */
export const ARTIFACT_RETRY_BASE_DELAY_MS = ARTIFACT_RETRY_DELAYS_MS[0];
/** 抖动幅度 ±20%（与 apps/admin-api/src/modules/task/retry-backoff.util.ts 同口径）。 */
export const ARTIFACT_RETRY_JITTER_RATIO = 0.2;
/** 单文件总预算（ms），**含**请求时间；超出即放弃该产物。 */
export const ARTIFACT_RETRY_BUDGET_MS = 10_000;
/** 单次 PUT 的硬超时（ms）；实际生效值再被剩余预算夹小。
 *
 *  R14/task-53：与 executor-python 的 `ARTIFACT_UPLOAD_TIMEOUT_SECONDS`（60.0）
 *  统一——两端打的是**同一个** `PUT /api/executions/:id/artifacts/:name`，
 *  同一套 100MB 上限 / 3 次尝试 / 10s 重试预算，语义逐字等价，60s 是两侧共同
 *  的正确答案（不是「为了整齐」）。这个值必须**严格大于** admin 侧的请求死线
 *  `REQUEST_TIMEOUT_MS`（默认 30s，TimeoutInterceptor 含 multer 解析）：服务端
 *  先裁决、客户端后兜底，才不会在服务端正要回 201/408 的同一刻把请求 abort 掉。
 *  守卫见 `apps/executor-python/tests/test_cross_runtime_constant_parity.py` 与
 *  本包 `cross-runtime-constants.spec.ts`；R16/task-63 起两者同时读 admin 的
 *  `artifact-upload-timeout-contract.util.ts`，把 node/python/admin 钉成三方同值。 */
export const ARTIFACT_UPLOAD_TIMEOUT_MS = 60_000;
/** 可重试状态码：只有这两档是「等一会儿可能就好」的。 */
export const ARTIFACT_RETRYABLE_STATUSES: readonly number[] = [429, 503];

/**
 * 可注入的时钟/随机/休眠钩子（ARTIFACT-RETRY）。
 *
 * 测试**不真等**：`jest` 侧把 `sleep` 换成记录器、把 `now` 换成假时钟即可断言
 * 「退避被调用了几次、每次多少 ms、总预算怎么算」。生产默认值逐字等价于改动前
 * 的行为（`setTimeout` / `Math.random` / `Date.now`）。
 *
 * 用模块级可变对象而不是函数参数：`gatherArtifacts` 的对外签名必须保持不变
 * （routes/execute.ts 与既有 16 条用例都在调它），而仓内既有测试写法也是
 * 「替换模块级/全局钩子」(见 artifacts.spec.ts 的 `global.fetch = fetchMock`、
 * `jest.spyOn(AbortSignal, 'timeout')`)。
 */
export interface ArtifactRetryHooks {
  sleep: (ms: number) => Promise<void>;
  random: () => number;
  now: () => number;
}

export const artifactRetryHooks: ArtifactRetryHooks = {
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  random: () => Math.random(),
  now: () => Date.now(),
};

/** 429/503 是唯一可重试的档位（见 ARTIFACT-RETRY 边界）。 */
export function isRetryableArtifactStatus(status: number): boolean {
  return ARTIFACT_RETRYABLE_STATUSES.includes(status);
}

/**
 * 解析 `Retry-After` 头（RFC 9110）：delta-seconds 或 HTTP-date。
 *
 * 返回毫秒延迟；**解析失败返回 null**（调用方退回本地指数退避），过去的日期
 * 返回 0（= 立即重试，服务端已明确「现在可以了」）。负数 / 非有限 / 空值是
 * 解析失败，不是「立即」。秒数上限夹到 24h，避免一个畸形头把 `delay` 变成
 * `Infinity` 之后在预算比较里静默出错。
 *
 * HTTP-date 只接受 RFC 9110 规定的 IMF-fixdate 形状（服务端实际只会发这种）。
 * 不用「`Date.parse` 能吃下就收」：`Date.parse('1.5')` 会被 JS 解释成 2001-01-05
 * （合法的非 ISO 松解析），`'-1'` 解释成公元前 1 年 —— 一个畸形的限流头就能凭空
 * 造出 30 年延迟，把「10s 预算」直接判死。
 */
const IMF_FIXDATE_RE =
  /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

export function parseRetryAfterMs(
  value: string | null | undefined,
  nowMs: number = artifactRetryHooks.now(),
): number | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  // ① delta-seconds（只接受非负整数，拒绝 "1.5" / "2s" 这类非规范值）
  if (/^\d+$/.test(raw)) {
    const secs = Number(raw);
    if (!Number.isFinite(secs)) return null;
    return Math.min(secs, 24 * 3600) * 1000;
  }
  // ② HTTP-date（仅 IMF-fixdate）
  if (!IMF_FIXDATE_RE.test(raw)) return null;
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, at - nowMs);
}

/**
 * 第 `attempt` 次尝试失败后的延迟（ms）。纯函数，随机源可注入。
 *
 * `attempt` 是**刚失败的那次**的序号（1 起）：attempt=1 ⇒ 200ms±20%，
 * attempt=2 ⇒ 600ms±20%。`retryAfterMs` 非 null 时直接用它（服务端权威值），
 * 只夹到非负整数。
 */
export function artifactRetryDelayMs(
  attempt: number,
  retryAfterMs: number | null = null,
  random: () => number = artifactRetryHooks.random,
): number {
  if (retryAfterMs !== null && Number.isFinite(retryAfterMs)) {
    return Math.max(0, Math.round(retryAfterMs));
  }
  const effective = Number.isFinite(attempt) && attempt >= 1 ? Math.floor(attempt) : 1;
  const idx = Math.min(effective, ARTIFACT_RETRY_DELAYS_MS.length) - 1;
  // 表内取字面值；表外用最后一格 × 2^(溢出次数) 继续外推（当前不可达）。
  const base =
    ARTIFACT_RETRY_DELAYS_MS[idx] *
    Math.pow(2, Math.max(0, effective - ARTIFACT_RETRY_DELAYS_MS.length));
  // 随机源理论上 ∈ [0,1)，但注入值不受控 —— 先夹取再映射，保证结果严格落在
  // [base*(1-ratio), base*(1+ratio)] 闭区间（与 retry-backoff.util.ts 同写法）。
  const clamped = Math.min(Math.max(random(), 0), 1);
  const factor = 1 + (clamped * 2 - 1) * ARTIFACT_RETRY_JITTER_RATIO;
  return Math.round(base * factor);
}
const ART_DIR_NAME = 'artifacts';
// 与 admin SAFE_ARTIFACT_NAME_RE 对齐：裸文件名、字母数字开头、仅 [A-Za-z0-9._-]。
const SAFE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
// 与 python artifacts.py SAFE_EXECUTION_ID_RE / admin executionId 生成口径对齐。
// `#` / `?` / `/` 会让 URL 静默错位，必须在拼路径段之前拒绝。
export const SAFE_EXECUTION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isSafeExecutionId(id: string): boolean {
  return typeof id === 'string' && SAFE_EXECUTION_ID_RE.test(id);
}

export interface CollectedArtifact {
  name: string;
  size: number;
  sha256: string;
  absPath: string;
}

export interface ArtifactManifestEntry {
  name: string;
  size: number;
  sha256: string;
}

export function artifactsDirFor(workDir: string): string {
  return path.join(workDir, ART_DIR_NAME);
}

/**
 * 异步流式 sha256（发现 3）。
 *
 * 旧实现 `openSync` + `readSync` 循环 + `digest` 是**整段同步**的：20×100MB=2GB
 * 实测 1513ms，期间事件循环一拍都跑不了（10ms 定时器只跑 19 拍）——node 执行器
 * 是单线程，这 1.5s 里所有并发任务（默认 10 路）的 stdout/stderr、kill 端点、
 * 心跳、回调 flush 全部停摆。
 *
 * 现在每次 `for await` 都让出事件循环（底层是 libuv 的异步 read），内存上限只有一个
 * chunk 大小；哈希算法与输出（hex 小写）与旧实现逐字一致。
 */
async function sha256OfFile(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  const stream = fs.createReadStream(file, { highWaterMark: HASH_CHUNK });
  try {
    for await (const chunk of stream) {
      h.update(chunk as Buffer);
    }
  } finally {
    // 提前 return / 抛错（读取中文件被删等）时释放 fd；正常读完时 destroy 是 no-op。
    stream.destroy();
  }
  return h.digest('hex');
}

/** 扫描 <workDir>/artifacts/（仅顶层普通文件），返回待上传项（best-effort）。 */
export async function collectArtifacts(workDir: string): Promise<CollectedArtifact[]> {
  const dir = artifactsDirFor(workDir);
  let entries: string[];
  try {
    const st = await fs.promises.stat(dir);
    if (!st.isDirectory()) return [];
    // 排序是 MAX_ARTIFACT_COUNT 截断的确定性来源：异步化不得改变顺序。
    entries = (await fs.promises.readdir(dir)).sort();
  } catch (err) {
    // ENOENT：没有产物目录是正常情况（旧 existsSync 分支同语义，不告警）。
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    logger.warn(
      `artifacts: 无法读取 ${sanitizeLogText(dir)}: ${sanitizeLogText(String(err))}`,
    );
    return [];
  }

  const items: CollectedArtifact[] = [];
  for (const name of entries) {
    if (items.length >= MAX_ARTIFACT_COUNT) {
      logger.warn(`artifacts: 超过 ${MAX_ARTIFACT_COUNT} 上限，跳过其余文件`);
      break;
    }
    const abs = path.join(dir, name);
    try {
      const st = await fs.promises.stat(abs);
      if (!st.isFile()) continue;
      if (st.size > MAX_ARTIFACT_SIZE) {
        logger.warn(`artifacts: 跳过超限文件 ${sanitizeLogText(name)} (${st.size} bytes)`);
        continue;
      }
      if (!SAFE_NAME_RE.test(name)) {
        logger.warn(`artifacts: 跳过非法文件名 ${JSON.stringify(name)}`);
        continue;
      }
      items.push({ name, size: st.size, sha256: await sha256OfFile(abs), absPath: abs });
    } catch (err) {
      logger.warn(`artifacts: 处理 ${sanitizeLogText(name)} 失败: ${sanitizeLogText(String(err))}`);
    }
  }
  return items;
}

function apiBase(adminBaseUrl: string): string {
  const base = adminBaseUrl.replace(/\/+$/, '');
  return base.endsWith('/api') ? base : `${base}/api`;
}

/** 生成 multipart 边界（只含 RFC 2046 允许的字符）。 */
function makeBoundary(): string {
  return `----AutoFlowArtifact${crypto.randomBytes(16).toString('hex')}`;
}

/**
 * 构造常量内存的 multipart/form-data 请求体。文件句柄在流结束时
 * 由 createReadStream 自己释放；fetch 抛错时 cancel() 触发 destroy。
 *
 * 发现 3 附带修：旧实现用 `new Readable({read(){}})` + `body.push()`，**忽略
 * push() 的返回 false**（无背压）——消费端（网络）比磁盘慢时整份文件会被
 * 缓冲进内存，100MB 单文件就是 100MB 堆占用。串行上传时这是 1×，改成 4 路
 * 并发后立刻变 4×。现在改用 `Readable.from(asyncGenerator)`：拉取式、天然
 * 背压，4 路并发下的内存量级是「4 × highWaterMark」，与文件大小无关。
 */
function multipartStream(
  filePath: string,
  name: string,
  boundary: string,
): ReadableStream<Uint8Array> {
  const header = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${name}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
  const file = fs.createReadStream(filePath);
  const body = Readable.from(
    (async function* () {
      yield header;
      for await (const chunk of file) {
        yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      }
      yield footer;
    })(),
    { objectMode: false },
  );
  // 消费者取消（60s 超时 / fetch 抛错）或出错时立即释放文件句柄。
  body.on('close', () => file.destroy());
  body.on('error', () => file.destroy());
  return Readable.toWeb(body) as ReadableStream<Uint8Array>;
}

/** 候选 admin 地址：当前 + 全部（去重，保序），用于自愈失败后的 failover。 */
function candidateAdminUrls(primary: string): string[] {
  const all = [...new Set([primary, ...getAllAdminUrls()].filter(Boolean))];
  return all.length ? all : [primary];
}

/**
 * 日志里对执行器地址脱敏（ARTIFACT-THROTTLE）。
 *
 * 地址本身不是密钥，但它含内网主机名/端口，且**桶键就是它**——日志的用途是
 * 「运维能把一条 429 归到某台执行器」，不是「把全部内网拓扑抄进日志」。保留
 * 首 2 / 尾 2 字符足以在「同一批日志内」区分执行器，跨批关联可用完整值在
 * admin 侧限流存储里查。无值（旧配置）时记 `<none>`，它本身就是有意义的信号：
 * 说明该请求会退回 IP 桶。
 */
export function maskExecutorAddress(address: string | undefined): string {
  if (!address) return '<none>';
  if (address.length <= 4) return '***';
  return `${address.slice(0, 2)}***${address.slice(-2)}`;
}

/** 本执行器的限流桶身份（脱敏后可进日志）；与请求头取自同一表达式。 */
function maskedExecutorAddress(): string {
  return maskExecutorAddress(executorAddressHeaderFor()['x-executor-address']);
}

interface PutResult {
  ok: boolean;
  status: number;
  authFailed: boolean;
  /** `Retry-After` 原始值（429/503 时优先用它，缺失为 null）。 */
  retryAfter: string | null;
}

async function putArtifact(
  base: string,
  executionId: string,
  item: CollectedArtifact,
  token: string | null,
  boundary: string,
  timeoutMs: number = ARTIFACT_UPLOAD_TIMEOUT_MS,
): Promise<PutResult> {
  const url =
    `${apiBase(base)}/executions/${encodeURIComponent(executionId)}` +
    `/artifacts/${encodeURIComponent(item.name)}?sha256=${item.sha256}`;
  const headers: Record<string, string> = {
    // ARTIFACT-THROTTLE：admin 侧 `ExecutorAwareThrottlerGuard` 把产物上传
    // 认作机器面（路由白名单已登记），桶键 = `executor:{该头}`。不带它 ⇒ 退回
    // 出口 IP 桶，同 NAT 后多台执行器收尾时叠加触顶 ⇒ 429 ⇒ 产物静默丢弃。
    // 值走 `callback.ts` 的 `executorAddressHeaderFor()`（与回调同一个出站口、
    // 同一个表达式：executorAddressPublic || executorAddress），不另写一份。
    // 该头**只影响限流桶**，不进被管应用 env。
    ...executorAddressHeaderFor(),
    'Content-Type': `multipart/form-data; boundary=${boundary}`,
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  try {
    const resp = await fetch(url, {
      method: 'PUT',
      headers,
      body: multipartStream(item.absPath, item.name, boundary) as any,
      // Node fetch 要求带流式 body 时显式声明 duplex。
      duplex: 'half',
      // ARTIFACT-RETRY：这里**不是**写死的 60s —— 调用方按「剩余预算」传入，
      // 保证单文件（含重试）不越过 ARTIFACT_RETRY_BUDGET_MS。
      signal: AbortSignal.timeout(Math.max(1, Math.round(timeoutMs))),
    } as RequestInit);
    return {
      ok: resp.ok,
      status: resp.status,
      authFailed: resp.status === 401,
      // 测试桩返回的假响应可能没有 headers —— 可选链兜底，别让「读头」把
      // best-effort 的上传变成异常。
      retryAfter:
        typeof (resp as { headers?: Headers }).headers?.get === 'function'
          ? (resp as { headers: Headers }).headers.get('retry-after')
          : null,
    };
  } catch (err) {
    logger.warn(`artifacts: 上传 ${item.name} 失败: ${String(err)}`);
    return { ok: false, status: 0, authFailed: false, retryAfter: null };
  }
}

/**
 * 单次「尝试」= 1 次 PUT（401 时附带一次 token 自愈重发）。返回**最终**状态。
 *
 * 抽出来是因为 ARTIFACT-RETRY 的重试循环要复用同一段 401 自愈语义，而 401 自愈
 * 本身不是「重试」：它是凭据轮换后的等价请求，语义与改动前逐字一致。
 */

/** 恒定时间比较两个 token（长度不同直接 false；空值不等）。 */
function sameToken(a: string | null, b: string | null): boolean {
  if (!a || !b) return a === b;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

async function putAttempt(
  base: string,
  executionId: string,
  item: CollectedArtifact,
  token: string | null,
  timeoutFor: () => number,
): Promise<PutResult & { token: string | null }> {
  // 每次尝试都重建 boundary + stream —— fetch 失败后原 stream 不可复用。
  const first = await putArtifact(base, executionId, item, token, makeBoundary(), timeoutFor());
  if (first.ok || !first.authFailed) return { ...first, token };
  // 401 = per-executor token 被中台轮换：强制刷新一次并原地址重试
  // （与 admin-client.request 的 401 自愈同语义；预算内仍要做，否则一次轮换
  // 就能让整批产物全丢）。
  const fresh = await forceTokenRefresh();
  if (!fresh || sameToken(fresh, token)) return { ...first, token };
  const healed = await putArtifact(base, executionId, item, fresh, makeBoundary(), timeoutFor());
  return { ...healed, token: fresh };
}

/** 最终失败（跳过）时的唯一一条 warn：含状态码、尝试次数、execId、脱敏地址。 */
function warnArtifactSkipped(
  item: CollectedArtifact,
  executionId: string,
  status: number,
  attempts: number,
): void {
  logger.warn(
    `artifacts: 上传 ${item.name} 返回 HTTP ${status}（跳过，不阻塞回调）` +
      ` attempt=${attempts}/${ARTIFACT_RETRY_MAX_ATTEMPTS}` +
      ` execId=${executionId} x-executor-address=${maskedExecutorAddress()}` +
      (status === 429
        ? '; 429=限流桶被打满 ⇒ 该产物已丢弃：检查 admin 侧 ARTIFACT_UPLOAD_THROTTLE_LIMIT' +
          '（默认 600/min/执行器）与该路由的机器面白名单登记'
        : ''),
  );
}

async function uploadOne(
  primaryAdminUrl: string,
  executionId: string,
  item: CollectedArtifact,
  token: string | null,
  onFailover: () => void = failover,
): Promise<boolean> {
  // 重试预算的计时器**不在文件开头启动**：首个请求必须保留它原本的 60s。
  // 100MB 产物在 20Mbps 链路要约 40s —— 改前能传完；若把「首请求 + 退避 + 重试」
  // 混算进 10s，大产物会被 abort 在 10s，那是真回归（不是「预算生效」）。
  // 预算只在「第一次因 429/503 决定重试」的那一刻开始计时，因此
  //   **单文件墙钟上界 = 首请求 60s + 重试阶段 10s**（且只有撞上 429/503 才进入
  //   重试阶段；正常成功/确定性 4xx 仍是单次请求）。
  let retryDeadline: number | null = null;
  const timeoutForAttempt = (): number => {
    if (retryDeadline === null) return ARTIFACT_UPLOAD_TIMEOUT_MS;
    const remaining = retryDeadline - artifactRetryHooks.now();
    return Math.max(1, Math.min(ARTIFACT_UPLOAD_TIMEOUT_MS, remaining));
  };
  let lastStatus = 0;
  // 最后一次失败的地址用了多少次尝试（只用于日志）。
  let lastAttempts = 0;
  // 「这条产物已经 warn 过」—— 保证一次跳过只留一条 warn（中间重试全是 debug），
  // 现场不用在 5 行重复日志里找真正的那一条。
  let warned = false;
  try {
    let currentToken = token;
    const urls = candidateAdminUrls(primaryAdminUrl);
    for (let i = 0; i < urls.length; i++) {
      // 尝试次数按**端点**计（一个 admin 地址 = 一个端点）：
      //   - 重试的是「同一个请求打同一个端点」，所以上限 3 次尝试（2 次重试）
      //     逐字落在**一个地址**上；
      //   - failover 不是重试：换地址是既有机制（备用 admin 是另一台机器、
      //     另一套桶），它的每次请求同样受 3 次上限约束，但**不消耗**主地址的
      //     额度 —— 否则 2 台 admin 的部署里 503 永远试不到备用地址，把上一轮
      //     已验收的 failover 语义（__tests__/artifacts-streaming.spec.ts）改坏。
      //   - 真正的墙钟上界由 `deadline`（10s/文件，含请求时间）兜住，因此
      //     「端点 × 3 次」不会把回调推得更远。
      let attempts = 0;
      for (;;) {
        if (attempts >= ARTIFACT_RETRY_MAX_ATTEMPTS) break;
        attempts += 1;
        lastAttempts = attempts;
        const result = await putAttempt(urls[i], executionId, item, currentToken, timeoutForAttempt);
        currentToken = result.token;
        lastStatus = result.status;
        if (result.ok) return true;

        if (isRetryableArtifactStatus(result.status)) {
          // 第一次需要重试时才开始计时（见 timeoutForAttempt 上方注释）：
          // 预算只覆盖「退避 + 重试请求」，不覆盖首请求。
          if (retryDeadline === null) {
            retryDeadline = artifactRetryHooks.now() + ARTIFACT_RETRY_BUDGET_MS;
          }
          const delayMs = artifactRetryDelayMs(
            attempts,
            parseRetryAfterMs(result.retryAfter, artifactRetryHooks.now()),
          );
          const exhausted = attempts >= ARTIFACT_RETRY_MAX_ATTEMPTS;
          // 预算按「现在 + 这次要睡的」判：睡下去就已经越界 ⇒ 不如立刻放弃，
          // 把剩下的时间留给终态回调（铁律：绝不阻塞回调）。
          const overBudget = artifactRetryHooks.now() + delayMs > retryDeadline;
          if (!exhausted && !overBudget) {
            logger.debug(
              `artifacts: 上传 ${item.name} 返回 HTTP ${result.status}，` +
                `第 ${attempts}/${ARTIFACT_RETRY_MAX_ATTEMPTS} 次尝试失败，` +
                `${delayMs}ms 后重试 execId=${executionId}`,
            );
            await artifactRetryHooks.sleep(delayMs);
            continue;
          }
          // 预算耗尽：任何状态都不再发请求（剩下的是回调的时间）。
          // 429 耗尽：限流桶按执行器/地址分，换 admin 不会让同一个桶回血 ⇒ 直接跳过。
          if (overBudget || result.status === 429) {
            warnArtifactSkipped(item, executionId, result.status, attempts);
            warned = true;
            return false;
          }
          // 503 耗尽：端点级瞬时故障 ⇒ 沿用既有 failover（试备用地址）。
          logger.debug(
            `artifacts: 上传 ${item.name} 在 ${maskedExecutorAddress()} 连续 HTTP 503，` +
              `尝试下一个 admin 地址 execId=${executionId}`,
          );
          break;
        }

        // 确定性 4xx（非法名/id、sha 不符、403）failover 无意义。401 不在此列：
        // 它已经被 putAttempt 的 token 自愈发过一轮，仍 401 ⇒ 尝试备用地址
        // （语义与改动前逐字一致）。
        if (result.status >= 400 && result.status < 500 && result.status !== 401) {
          warnArtifactSkipped(item, executionId, result.status, attempts);
          warned = true;
          return false;
        }
        // 网络错（status=0，putArtifact 已 warn）/ 非 429/503 的 5xx ⇒ 尝试备用地址。
        logger.debug(
          `artifacts: 上传 ${item.name} 在 ${maskedExecutorAddress()} 失败` +
            `（HTTP ${result.status || 'network'}），尝试下一个 admin 地址`,
        );
        break;
      }
      if (i < urls.length - 1) {
        onFailover();
      }
    }
    // 走到这里说明所有地址/尝试都用尽且没成功。网络错已经在 putArtifact 里
    // warn 过（status=0），不重复刷屏；其余情况补一条「跳过」留痕。
    if (!warned && lastStatus !== 0) {
      warnArtifactSkipped(item, executionId, lastStatus, lastAttempts);
    }
    return false;
  } catch (err) {
    logger.warn(`artifacts: 上传 ${item.name} 失败: ${String(err)}`);
    return false;
  }
}

/**
 * 有界并发映射，**结果按输入下标落位**（并发不改变清单顺序）。
 *
 * 用固定的 width 个 worker 轮流从游标取下一项，而不是 `Promise.all` 一次
 * 起全量：在飞请求数恒 ≤ width，admin 侧看到的瞬时压力可控，失败也不会因为
 * 「全量同时超时」把 20 个 60s 超时叠成一份尖峰。
 */
async function runBounded<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (items.length === 0) return results;
  const width = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  const runners = Array.from({ length: width }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/** 收集 + 上传，返回入库清单（仅上传成功项）；adminBaseUrl 缺省则返回 []。 */
export async function gatherArtifacts(
  executionId: string,
  workDir: string,
  adminBaseUrl: string | null | undefined,
  token: string | null,
): Promise<ArtifactManifestEntry[]> {
  if (!adminBaseUrl) return [];
  if (!isSafeExecutionId(executionId)) {
    logger.warn(`artifacts: 拒绝为非法 executionId ${JSON.stringify(executionId)} 上传`);
    return [];
  }
  let items: CollectedArtifact[];
  try {
    items = await collectArtifacts(workDir);
  } catch (err) {
    logger.warn(`artifacts: 收集异常: ${String(err)}`);
    return [];
  }
  if (items.length === 0) return [];
  // 优选 admin-client 当前地址（failover 状态）；调用方传入的地址作兜底。
  const primary = getCurrentAdminUrl() || adminBaseUrl;
  const effectiveToken = token ?? (await getCurrentToken());
  // failover() 轮换的是**全局** currentIndex。串行上传时一批最多轮换一次；改成
  // 并发后 4 个 worker 会同时命中同一台坏地址、各自 failover() 一次，2 台 admin
  // 下偶数次轮换等于「原地打转」——全局指针仍指向坏地址，后续心跳/回调继续踩。
  // 故按「每批至多轮换一次」记账：语义（主地址失败要切走）不变，只是不让并发
  // worker 把它轮空。
  let failoverNoted = false;
  const noteFailover = (): void => {
    if (failoverNoted) return;
    failoverNoted = true;
    failover();
  };
  const outcomes = await runBounded(items, ARTIFACT_UPLOAD_CONCURRENCY, (item) =>
    uploadOne(primary, executionId, item, effectiveToken, noteFailover).catch((err) => {
      logger.warn(`artifacts: 上传 ${item.name} 抛出（跳过）: ${String(err)}`);
      return false;
    }),
  );
  const manifest: ArtifactManifestEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    if (!outcomes[i]) continue;
    const item = items[i];
    manifest.push({ name: item.name, size: item.size, sha256: item.sha256 });
  }
  if (manifest.length) {
    logger.info(`artifacts: 已上传 ${manifest.length} 个产物 for ${executionId}`);
  }
  return manifest;
}
