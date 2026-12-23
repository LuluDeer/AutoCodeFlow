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
 * R258：停机取消产物收集时抛出的**明确 abort 结果**。
 *
 * 为什么不用裸 `AbortError`：调用方（execute-task-report）需要把「停机主动取消」
 * 与「收集/上传的普通 best-effort 失败」分开记日志；给一个稳定的 `code` 也让
 * 测试和上层不必依赖 Node/DOM 的实现细节。**只有传入 signal 并触发中止时才会
 * 抛出**——省略 signal 的历史调用路径仍然「绝不抛、返回清单」。
 *
 * 注：node 实现不落 tmp 文件（multipart 直接从源文件流式读），所以没有 tmp
 * 清理分支；abort 时清理的是源 ReadStream（fd）并取消在飞 fetch。
 */
export class ArtifactGatherAbortedError extends Error {
  readonly code = 'ARTIFACT_GATHER_ABORTED';

  constructor(executionId?: string) {
    super(
      executionId
        ? `artifacts: 收集/上传已中止（executionId=${executionId}）`
        : 'artifacts: 收集/上传已中止',
    );
    this.name = 'ArtifactGatherAbortedError';
  }
}

function isArtifactGatherAbortedError(err: unknown): err is ArtifactGatherAbortedError {
  return (
    err instanceof ArtifactGatherAbortedError ||
    (typeof err === 'object' &&
      err !== null &&
      (err as { name?: unknown }).name === 'ArtifactGatherAbortedError')
  );
}

/**
 * R259：auth.ts 的等待层在 signal abort 时抛出的明确取消错误（name=AbortError）。
 * 只取消「本调用方对共享 refreshInFlight 的等待」，底层 /token 仍在跑。
 */
function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * 唯一检查点原语：signal 已中止就抛明确的 abort 结果。
 *
 * 放在所有异步边界（入口、逐文件、逐 chunk、每次重试/failover 前）调用；
 * `signal` 省略时是零开销的空操作 —— 这是「默认参数向后兼容」的落点。
 */
function throwIfAborted(signal: AbortSignal | undefined, executionId?: string): void {
  if (signal?.aborted) throw new ArtifactGatherAbortedError(executionId);
}

/**
 * 可注入的时钟/随机/休眠钩子（ARTIFACT-RETRY）。
 *
 * 测试**不真等**：`jest` 侧把 `sleep` 换成记录器、把 `now` 换成假时钟即可断言
 * 「退避被调用了几次、每次多少 ms、总预算怎么算」。生产默认值逐字等价于改动前
 * 的行为（`setTimeout` / `Math.random` / `Date.now`）。
 *
 * 用模块级可变对象而不是函数参数：`gatherArtifacts` 的 4 参调用契约必须保持
 * 向后兼容（R258 只在末尾追加可选 `signal`；routes/execute.ts 与既有用例仍按
 * 4 参调用，行为逐字不变），而仓内既有测试写法也是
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
 * RT-01：以 O_NOFOLLOW 原子打开产物文件并 fstat 复核（isFile）。
 *
 * 旧实现 `stat` / `createReadStream(path)` 全程跟随符号链接：`artifacts/leak.txt`
 * 指向 workDir 外即可被哈希并上传。这里把「校验」与「打开」合成一步：
 *   · POSIX：`O_RDONLY | O_NOFOLLOW`（末级是 symlink 时内核返回 ELOOP），
 *     open 后 `fstat` 必须仍是普通文件；
 *   · Windows 无 O_NOFOLLOW：先 lstat 预检（已是 symlink 直接拒绝），open 后
 *     fstat 比对 dev/ino。该分支只能缩小、不能消除竞态窗口（平台残余边界）。
 * 调用方用该 fd 做 fstat 复核后立即 close；实际读流自身再带 O_NOFOLLOW 打开。
 */
interface OpenedArtifact {
  handle: fs.promises.FileHandle;
  stat: fs.Stats;
}

async function openArtifactNoFollow(absPath: string): Promise<OpenedArtifact> {
  const constants = fs.constants as typeof fs.constants | undefined;
  const noFollow = typeof constants?.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
  const flags = (typeof constants?.O_RDONLY === 'number' ? constants.O_RDONLY : 0) | noFollow;

  let before: fs.Stats | undefined;
  if (noFollow === 0) {
    before = await fs.promises.lstat(absPath);
    if (before.isSymbolicLink() || !before.isFile()) {
      throw Object.assign(new Error(`artifacts: 非普通文件 ${absPath}`), { code: 'EINVAL' });
    }
  }

  const handle = await fs.promises.open(absPath, flags);
  try {
    const st = await handle.stat();
    if (!st.isFile()) {
      throw Object.assign(new Error(`artifacts: 非普通文件 ${absPath}`), { code: 'EINVAL' });
    }
    if (noFollow === 0 && before && (before.dev !== st.dev || before.ino !== st.ino)) {
      throw Object.assign(new Error(`artifacts: 打开期间文件被替换 ${absPath}`), {
        code: 'EINVAL',
      });
    }
    return { handle, stat: st };
  } catch (err) {
    await handle.close().catch(() => undefined);
    throw err;
  }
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
 *
 * RT-01：读流自身以 O_NOFOLLOW 打开（不再跟随末级软链）。注意 Node 的
 * fs.createReadStream 即使 autoClose:false 也会在 destroy 时关闭传入的 fd，
 * 所以这里用路径 + flags 让流拥有自己的 fd，不与 FileHandle 双重 close。
 */
function noFollowReadFlags(): number {
  const constants = fs.constants as typeof fs.constants | undefined;
  const noFollow = typeof constants?.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
  return (typeof constants?.O_RDONLY === 'number' ? constants.O_RDONLY : 0) | noFollow;
}

async function sha256OfFile(file: string, signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal);
  const h = crypto.createHash('sha256');
  const stream = fs.createReadStream(file, {
    flags: noFollowReadFlags() as unknown as string,
    highWaterMark: HASH_CHUNK,
  });
  // R258：停机要**立即**停下哈希，而不是等下一个 1MiB chunk 自然到达。
  // destroy 无 error ⇒ for-await 结束，再由下一行 throwIfAborted 转成明确 abort。
  const onAbort = (): void => {
    stream.destroy();
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    for await (const chunk of stream) {
      throwIfAborted(signal);
      h.update(chunk as Buffer);
    }
    // abort 恰好发生在「最后一个 chunk 之后、循环退出前」时这里兜底。
    throwIfAborted(signal);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    // 提前 return / 抛错（读取中文件被删、abort）时停止读取并释放流自己的 fd。
    stream.destroy();
  }
  return h.digest('hex');
}

/**
 * 扫描 <workDir>/artifacts/（仅顶层普通文件），返回待上传项（best-effort）。
 *
 * R258：可选 `signal` 在目录扫描、逐文件 stat、逐 chunk 哈希处设检查点；
 * 中止时立即抛出 `ArtifactGatherAbortedError`，不再处理后续文件。省略 signal
 * 时逐字保持历史的 best-effort 行为（单文件失败只 warn 并跳过）。
 */
export async function collectArtifacts(
  workDir: string,
  signal?: AbortSignal,
): Promise<CollectedArtifact[]> {
  throwIfAborted(signal);
  const dir = artifactsDirFor(workDir);
  let entries: string[];
  let dirStat: fs.Stats;
  try {
    // RT-01：必须直接 lstat artifacts 根 —— stat 会跟随「整个 artifacts 目录是
    // symlink」到 workDir 外。symlink 或任何非目录一律拒绝（返回 []）。
    const st = await fs.promises.lstat(dir);
    throwIfAborted(signal);
    if (st.isSymbolicLink() || !st.isDirectory()) return [];
    dirStat = st;
    // 排序是 MAX_ARTIFACT_COUNT 截断的确定性来源：异步化不得改变顺序。
    entries = (await fs.promises.readdir(dir)).sort();
    throwIfAborted(signal);
  } catch (err) {
    if (signal?.aborted || isArtifactGatherAbortedError(err)) {
      throw new ArtifactGatherAbortedError();
    }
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
    // 每处理下一个文件前检查：停机后不再对剩余文件做 stat/哈希。
    throwIfAborted(signal);
    if (items.length >= MAX_ARTIFACT_COUNT) {
      logger.warn(`artifacts: 超过 ${MAX_ARTIFACT_COUNT} 上限，跳过其余文件`);
      break;
    }
    const abs = path.join(dir, name);
    try {
      // RT-01：lstat 不跟随末级软链；symlink 的 isFile() 为 false，自然跳过、不告警。
      const st = await fs.promises.lstat(abs);
      throwIfAborted(signal);
      if (!st.isFile()) continue;
      if (st.size > MAX_ARTIFACT_SIZE) {
        logger.warn(`artifacts: 跳过超限文件 ${sanitizeLogText(name)} (${st.size} bytes)`);
        continue;
      }
      if (!SAFE_NAME_RE.test(name)) {
        logger.warn(`artifacts: 跳过非法文件名 ${JSON.stringify(name)}`);
        continue;
      }
      // RT-01：lstat 通过后仍可能被换成 symlink —— 以 O_NOFOLLOW 打开并用
      // fstat 复核 isFile / size，复核后立即 close；随后的哈希流自己也带
      // O_NOFOLLOW（软链被换入时内核 ELOOP，读不到 workDir 外）。
      const opened = await openArtifactNoFollow(abs);
      const fst = opened.stat;
      await opened.handle.close().catch(() => undefined);
      throwIfAborted(signal);
      if (fst.size > MAX_ARTIFACT_SIZE) {
        logger.warn(`artifacts: 跳过超限文件 ${sanitizeLogText(name)} (${fst.size} bytes)`);
        continue;
      }
      // 打开后复核 artifacts 根身份：根在扫描窗口内被换成 symlink 时拒绝（缩小
      // lstat 根 → open 文件之间父目录被替换的窗口；非原子，见残余说明）。
      const dirNow = await fs.promises.lstat(dir);
      if (
        dirNow.isSymbolicLink() ||
        !dirNow.isDirectory() ||
        dirNow.dev !== dirStat.dev ||
        dirNow.ino !== dirStat.ino
      ) {
        continue;
      }
      throwIfAborted(signal);
      const sha256 = await sha256OfFile(abs, signal);
      items.push({ name, size: fst.size, sha256, absPath: abs });
    } catch (err) {
      // abort 不是「单文件失败，跳过继续」——必须让整个收集立即停下。
      if (signal?.aborted || isArtifactGatherAbortedError(err)) {
        throw new ArtifactGatherAbortedError();
      }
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
  signal?: AbortSignal,
): ReadableStream<Uint8Array> {
  const header = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${name}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
  // RT-01：上传阶段同样 O_NOFOLLOW 打开（软链在收集后被换入 → ELOOP，上传失败）。
  const file = fs.createReadStream(filePath, {
    flags: noFollowReadFlags() as unknown as string,
  });
  // R258：停机 abort 时立刻 destroy 源文件流 —— fetch 收到 abort 后会取消
  // body，即使某些运行时没有及时 cancel，这里也不会继续读文件。
  const onAbort = (): void => {
    file.destroy();
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const body = Readable.from(
    (async function* () {
      yield header;
      for await (const chunk of file) {
        // 上传体的逐 chunk 检查点：停止后续读取/写出。
        throwIfAborted(signal);
        yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      }
      throwIfAborted(signal);
      yield footer;
    })(),
    { objectMode: false },
  );
  // 消费者取消（60s 超时 / fetch 抛错 / 停机 abort）或出错时立即释放文件句柄。
  body.on('close', () => {
    signal?.removeEventListener('abort', onAbort);
    file.destroy();
  });
  body.on('error', () => {
    signal?.removeEventListener('abort', onAbort);
    file.destroy();
  });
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
  signal?: AbortSignal,
): Promise<PutResult> {
  throwIfAborted(signal, executionId);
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
    // 顺序与改动前一致：先建 body 流，再建超时信号。
    const body = multipartStream(item.absPath, item.name, boundary, signal);
    // ARTIFACT-RETRY：超时信号**不是**写死的 60s —— 调用方按「剩余预算」传入，
    // 保证单文件（含重试）不越过 ARTIFACT_RETRY_BUDGET_MS。
    const timeoutSignal = AbortSignal.timeout(Math.max(1, Math.round(timeoutMs)));
    // R258：把调用方（停机）signal 与单次请求超时**合并**。AbortSignal.any 在
    // 任一子信号触发时 abort，因此停机能销毁在飞 fetch（连接与请求体流一并停），
    // 而 60s/剩余预算超时的既有语义保持不变。
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const resp = await fetch(url, {
      method: 'PUT',
      headers,
      body: body as any,
      // Node fetch 要求带流式 body 时显式声明 duplex。
      duplex: 'half',
      signal: requestSignal,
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
    // 停机 abort：抛出明确结果，让 uploadOne/runBounded 停止后续尝试与文件；
    // 不把它降级成 status=0（那会触发 failover，继续打别的 admin）。
    if (signal?.aborted || isArtifactGatherAbortedError(err)) {
      throw new ArtifactGatherAbortedError(executionId);
    }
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
  signal?: AbortSignal,
): Promise<PutResult & { token: string | null }> {
  throwIfAborted(signal, executionId);
  // 每次尝试都重建 boundary + stream —— fetch 失败后原 stream 不可复用。
  const first = await putArtifact(
    base,
    executionId,
    item,
    token,
    makeBoundary(),
    timeoutFor(),
    signal,
  );
  if (first.ok || !first.authFailed) return { ...first, token };
  // 401 = per-executor token 被中台轮换：强制刷新一次并原地址重试
  // （与 admin-client.request 的 401 自愈同语义；预算内仍要做，否则一次轮换
  // 就能让整批产物全丢）。
  // R259：把 signal 传给 forceTokenRefresh 的**等待层** —— abort 时立即放弃
  // 等待；但底层共享 `refreshInFlight`（心跳、回调、admin-client 共用同一个
  // /token promise）不会被取消，其它调用方继续复用。abort 后不再发第二个 PUT。
  throwIfAborted(signal, executionId);
  const fresh = await forceTokenRefresh(signal);
  throwIfAborted(signal, executionId);
  if (!fresh || sameToken(fresh, token)) return { ...first, token };
  const healed = await putArtifact(
    base,
    executionId,
    item,
    fresh,
    makeBoundary(),
    timeoutFor(),
    signal,
  );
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

/**
 * 可被 abort 的退避等待：保留 `artifactRetryHooks.sleep` 的测试注入（不真等），
 * 同时让停机 signal 能立刻打断重试间隙，而不是白等满 200/600ms。
 */
async function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  if (!signal) return artifactRetryHooks.sleep(ms);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      reject(new ArtifactGatherAbortedError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    artifactRetryHooks.sleep(ms).then(
      () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

async function uploadOne(
  primaryAdminUrl: string,
  executionId: string,
  item: CollectedArtifact,
  token: string | null,
  onFailover: () => void = failover,
  signal?: AbortSignal,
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
    throwIfAborted(signal, executionId);
    let currentToken = token;
    const urls = candidateAdminUrls(primaryAdminUrl);
    for (let i = 0; i < urls.length; i++) {
      // 每个端点 / 文件尝试前都检查：停机后不再发起新的 PUT。
      throwIfAborted(signal, executionId);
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
        throwIfAborted(signal, executionId);
        if (attempts >= ARTIFACT_RETRY_MAX_ATTEMPTS) break;
        attempts += 1;
        lastAttempts = attempts;
        const result = await putAttempt(
          urls[i],
          executionId,
          item,
          currentToken,
          timeoutForAttempt,
          signal,
        );
        // putArtifact 已把 abort 抛成明确错误；这里再兜一层「signal 在
        // 请求返回后才 abort」的窄窗口，避免继续重试/failover。
        throwIfAborted(signal, executionId);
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
            await sleepUnlessAborted(delayMs, signal);
            throwIfAborted(signal, executionId);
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
    // 停机 abort 不是「单文件失败」：向上抛，停止整批上传（不再处理剩余文件）。
    if (signal?.aborted || isArtifactGatherAbortedError(err)) {
      throw new ArtifactGatherAbortedError(executionId);
    }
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
  signal?: AbortSignal,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (items.length === 0) return results;
  const width = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  const runners = Array.from({ length: width }, async () => {
    for (;;) {
      // R258：每个 worker 取下一项之前检查 —— abort 后不再启动新文件。
      throwIfAborted(signal);
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  try {
    await Promise.all(runners);
  } catch (err) {
    // 任一 worker abort/抛错后，等在飞 worker 全部收尾再向上抛：避免
    // gather 已返回而其它文件的请求还在后台跑（这正是本轮要消灭的形态）。
    await Promise.allSettled(runners);
    throw err;
  }
  throwIfAborted(signal);
  return results;
}

/**
 * 收集 + 上传，返回入库清单（仅上传成功项）；adminBaseUrl 缺省则返回 []。
 *
 * `signal` 是 R258 新增的**可选**取消信号（第 5 参，省略时行为与历史逐字相同）：
 * 中止时在入口/逐文件/逐 chunk/每次请求前停下，销毁在飞 fetch 与文件流，并抛出
 * `ArtifactGatherAbortedError`——不是普通 best-effort 失败，调用方必须能区分。
 */
export async function gatherArtifacts(
  executionId: string,
  workDir: string,
  adminBaseUrl: string | null | undefined,
  token: string | null,
  signal?: AbortSignal,
): Promise<ArtifactManifestEntry[]> {
  throwIfAborted(signal, executionId);
  if (!adminBaseUrl) return [];
  if (!isSafeExecutionId(executionId)) {
    logger.warn(`artifacts: 拒绝为非法 executionId ${JSON.stringify(executionId)} 上传`);
    return [];
  }
  let items: CollectedArtifact[];
  try {
    items = await collectArtifacts(workDir, signal);
  } catch (err) {
    if (signal?.aborted || isArtifactGatherAbortedError(err)) {
      throw new ArtifactGatherAbortedError(executionId);
    }
    logger.warn(`artifacts: 收集异常: ${String(err)}`);
    return [];
  }
  throwIfAborted(signal, executionId);
  if (items.length === 0) return [];
  // 优选 admin-client 当前地址（failover 状态）；调用方传入的地址作兜底。
  const primary = getCurrentAdminUrl() || adminBaseUrl;
  // R259：getCurrentToken 可能因 admin 不可达等满 /token 的重试预算（最长约
  // 60s）。把 signal 传给 auth.ts 的**等待层**：abort 时只放弃本批对共享
  // refreshInFlight 的等待（底层刷新仍继续，心跳/回调等其它调用方复用），
  // gather 立即以 ArtifactGatherAbortedError 结束，绝不进入任何 PUT。
  throwIfAborted(signal, executionId);
  let effectiveToken = token;
  if (effectiveToken === null) {
    try {
      effectiveToken = await getCurrentToken(signal);
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        throw new ArtifactGatherAbortedError(executionId);
      }
      // 与历史语义一致：token 获取失败是 best-effort，继续按无 token 上传
      //（getCurrentToken 正常失败路径返回 null，不会走到这里；防御其它异常）。
      logger.warn(`artifacts: 获取 token 异常（继续按无 token 尝试）: ${String(err)}`);
    }
  }
  throwIfAborted(signal, executionId);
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
  const outcomes = await runBounded(
    items,
    ARTIFACT_UPLOAD_CONCURRENCY,
    (item) =>
      uploadOne(primary, executionId, item, effectiveToken, noteFailover, signal).catch((err) => {
        if (signal?.aborted || isArtifactGatherAbortedError(err)) {
          throw new ArtifactGatherAbortedError(executionId);
        }
        logger.warn(`artifacts: 上传 ${item.name} 抛出（跳过）: ${String(err)}`);
        return false;
      }),
    signal,
  );
  throwIfAborted(signal, executionId);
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
