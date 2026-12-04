import { Logger } from "@nestjs/common";
import { LOG_TRUNCATION_MARKER } from "./log-truncation-marker.util";
import { Between } from "typeorm";
import type { DataSource, Repository } from "typeorm";

import { ExecutionLogLine } from "./entities/execution-log-line.entity";
import { TaskExecution } from "./entities/task-execution.entity";
import { levelOfLine } from "./log-level.util";
import { AppError } from "../../common/errors/app-error";
import { MAX_LOG_BYTES, S3LogStorage } from "./log-storage/s3-log-storage";

/**
 * T2-B4 第三刀：**执行日志读面与写入**协作者。
 *
 * ## 这一刀搬了什么（4 个方法）
 *
 * | 成员 | 改前 `task.service.ts` 行号 | 说明 |
 * |---|---|---|
 * | `storeLogLines` | `:4844-4925`（82 行） | 写入执行日志行；**含自己的 `dataSource.transaction`（`:4910`）** |
 * | `appendLogChunk` | `:4945-4986`（42 行） | 追加一段日志（**public**，被 `execution-callback.controller.ts:421` 直调）；**含自己的 transaction（`:4973`）** |
 * | `persistCallbackLogsIfMissing` | `:5367-5407`（41 行） | 回调日志缺失时补写（**无自己的事务**） |
 * | `hasStreamedLogLines` | `:5415-5417`（3 行） | 是否已有实时流式日志行（纯读） |
 *
 * ## ⚠️ 事务边界（本刀的关键约束）
 *
 * `storeLogLines`（tx `:4910`）与 `appendLogChunk`（tx `:4973`）**各有自己的
 * 事务，且互不调用**（实测：`appendLogChunk` **不调** `storeLogLines`，反之亦然
 * ⇒ 二者不是嵌套事务链，而是两条独立的事务路径）。
 * ⇒ 搬入协作者后，**两个事务体整体在同一 owner 内**，没有被拆到两处。
 *
 * `persistCallbackLogsIfMissing` **无自己的事务**（它只调 `storeLogLines` /
 * `hasStreamedLogLines` / `backfillFullLogsFromExecutor`）⇒ 随簇搬迁无事务风险。
 *
 * ## ⚠️ assign 覆写仍然有效（本刀最关键的一条）
 *
 * 既有 spec 用**赋值式覆写**隔离副作用（不是 spy）：
 *   · `execution-attempt-seq.spec.ts:576` `service.storeLogLines = jest.fn(...)`
 *   · `execution-attempt-seq.spec.ts:577` `service.hasStreamedLogLines = jest.fn(...)`
 *   · `failure-classification.consumer-e2e.spec.ts:171` / `:172` 同款
 *
 * 覆写打在 **Facade 的属性**上。若协作者内部直调**自己的** `storeLogLines`，
 * 覆写就**打不到** ⇒ 隔离性**静默丢失**（测试仍绿但断言变弱——比变红危险）。
 *
 * ⇒ 做法：**Facade 保留同名方法（转发到本类）**，而**协作者内部一律经
 * `deps.storeLogLines` / `deps.hasStreamedLogLines` 回调调用 Facade 的转发方法**
 * ⇒ 覆写打在 Facade 的转发方法上 ⇒ **覆写仍然生效**（真正的写入不会发生）。
 *
 * ⚠️ 这与「实现必须留 Facade」**不同**：留 Facade 的是「**被覆写的那个属性**」，
 * 不是「全部实现」——真正的写入逻辑在本类里。
 *
 * ## 注入面（**窄签名**）
 *
 * | 成员 | 留 Facade 的理由 | 谁在用它 |
 * |---|---|---|
 * | `storeLogLines` | **被既有 spec 赋值式覆写**（4 处，见上）⇒ Facade 保留同名转发方法，覆写仍生效 | 本类的 `persistCallbackLogsIfMissing` + Facade 的 `handleCallback` 注入面 |
 * | `hasStreamedLogLines` | **被既有 spec 赋值式覆写**（3 处）⇒ 同上 | 本类的 `persistCallbackLogsIfMissing` + Facade 的注入面 |
 * | `backfillFullLogsFromExecutor` | **被既有 spec spy 在 private 上**（`task.service.spec.ts:5751`/`:5796`）⇒ 留 Facade | 本类的 `persistCallbackLogsIfMissing` |
 */

/**
 * 按**字节**封顶的 LRU（命中刷新顺序）。
 *
 * C3（`docs/archive/audits/2026-12-01-optimization/api-perf.md`）：进程内日志缓存此前
 * 按**条数**封顶（64 条），病态上限 = 64 × 单对象最大体积（≈6.4 GB）——条数
 * 不是体积，等于没有帽。改成按字节封顶后，病态峰值就是 `maxBytes` 本身。
 */
export class ByteBoundedLruCache<V> {
  private readonly entries = new Map<string, { value: V; bytes: number }>();
  private totalBytes = 0;

  constructor(
    private readonly maxBytes: number,
    private readonly measure: (value: V) => number,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  /** 当前占用字节（与 `maxBytes` 同单位）。 */
  get bytes(): number {
    return this.totalBytes;
  }

  get(key: string): V | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    // LRU：读命刷新顺序（Map 的插入序即淘汰序）⇒ 删后重插
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.value;
  }

  /** `bytes` 可显式给出，避免调用方已经算过体积时再扫一遍大字符串。 */
  set(key: string, value: V, bytes?: number): void {
    const prev = this.entries.get(key);
    if (prev) {
      this.entries.delete(key);
      this.totalBytes -= prev.bytes;
    }
    const size = bytes ?? this.measure(value);
    this.entries.set(key, { value, bytes: size });
    this.totalBytes += size;
    while (this.totalBytes > this.maxBytes) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      const victim = this.entries.get(oldest.value);
      this.entries.delete(oldest.value);
      if (victim) this.totalBytes -= victim.bytes;
    }
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}

/**
 * LOG-HARDEN：S3 append 的「已知前页内容」进程内兜底缓存。
 *
 * 多页回填的 append 路径是「读旧对象 → 拼新页 → put」：一旦 s3GetExistingLog
 * 瞬时失败返回 null，旧实现会把 content 退化成本页并 put ⇒ 前几页被整页覆盖
 * 且零痕迹。缓存只记住本进程上一次成功 put/replace 的完整内容，作为读失败时
 * 的第二事实源。
 *
 * C3：封顶从「64 条」改为**按字节 LRU**（`S3_LOG_CONTENT_CACHE_MAX_BYTES`，
 * 默认 256 MiB）。单条内容本身 ≤ `MAX_LOG_BYTES`（100 MiB，背填循环的帽），
 * 所以正常路径不会被自己的条目挤掉；只有并发背填很多 execution 时才淘汰。
 */
export const S3_LOG_CONTENT_CACHE_MAX_BYTES = 256 * 1024 * 1024;

const S3_LOG_CONTENT_CACHE = new ByteBoundedLruCache<string>(
  S3_LOG_CONTENT_CACHE_MAX_BYTES,
  (content) => Buffer.byteLength(content, "utf8"),
);

function rememberS3Content(
  executionId: string,
  content: string,
  bytes?: number,
): void {
  S3_LOG_CONTENT_CACHE.set(executionId, content, bytes);
}

/**
 * C3：一次背填的**进程内累积器**。
 *
 * ## 为什么需要它
 *
 * 全量背填按页追加（`MAX_PAGES=200` / `PAGE_LIMIT=2000`）。改前每页都
 * `storeLogLines(..., {append:true})`，而 S3 模式的 append 是
 * 「GET 同一对象 → 内存拼接 → gzip → PUT 同一 key」⇒ 第 P 页要重传前 P 页
 * 全部内容，累计写入量 ∝ P²/2（100 页 ≈ 100× 放大，作者注释已自陈 O(P²)）。
 *
 * 过渡解（审计报告方案 2）：本次背填的累计字节留在内存（单 execution 受
 * `MAX_LOG_BYTES` 帽约束），**最后一次 PUT 全量** ⇒ 写入量 O(P)、PUT 次数 1。
 * 结构性解（每页独立对象 + manifest）不在本轮：它会改对象键语义，进而要改
 * 读面、保留期清理与既有集成用例（见下方兼容矩阵）。
 *
 * ## 兼容矩阵（对象布局**未变**，这是本解的取舍核心）
 *
 * | 面 | 是否需要改 | 说明 |
 * |---|---|---|
 * | 写面 `storeLogLines` | 改（本文件） | `session` 令牌存在时只累积，不 PUT |
 * | 背填循环 `backfillLogPages` | 改（本文件） | begin → 逐页 append → flush 一次 PUT |
 * | 读面 `execution-log-read.collaborator.ts`（REST/SSE 两处 S3 分支） | **零改动** | 仍按 `exec.logObjectKey` 单对象 `getStream()` 顺序解压 → 分页/续传 |
 * | 保留期清理 `s3-log-object-retention.service.ts` | **零改动** | 仍按 `logObjectKey` 单值 `remove()` + 守卫清指针 |
 * | 旧对象（改前写入的单对象） | **仍可读** | 键、gzip 格式、明文按 `\n` 分行三者均未变 |
 * | 日志行格式 / 分页契约 | **零改动** | 行号仍是 0-based 绝对行号，`fromLine`/`nextCursor` 语义不变 |
 *
 * 若将来真要做「每页独立对象 + manifest」，必须同时改：读面（按 manifest
 * 顺序拼接多对象）、保留期清理（删 manifest 及其全部 shard）、以及
 * `logObjectKey` 的取值语义（单值列改为 manifest 键）——三者缺一即产生
 * 「读不全」或「删不净」。
 *
 * ## 并发竞态（同一 execution 的两次背填）
 *
 * 累积器按 `executionId` 唯一，`beginLogBackfill` 用**单调令牌**抢占：新会话
 * 递增令牌并替换累积器，旧会话此后每一页都拿到 `superseded` ⇒ **整页丢弃**
 * （不写 S3、不写 DB），`flushLogBackfill` 也返回 `superseded`。
 * ⇒ 同一对象永远只被一个会话写过，**不会出现两页交错拼接的混杂对象**；
 * 代价是旧会话的已累计内容被丢弃——两次背填抓的是执行器上同一份全量日志，
 * 后者是前者的超集，故最终内容正确（幂等）。
 */
export interface LogBackfillAccumulator {
  executionId: string;
  /** 会话令牌（单调递增，用于抢占与「旧会话作废」判定）。 */
  token: number;
  lines: string[];
  bytes: number;
  /** 已被单 execution 帽或进程预算挤出 ⇒ 后续页走老路径（读 S3 续写）。 */
  released: boolean;
}

/** 背填累积器的**进程级**总字节预算，默认 256 MiB（跨 execution 求和）。 */
export const LOG_BACKFILL_ACCUMULATOR_BUDGET_BYTES = 256 * 1024 * 1024;
/** 单次背填最多翻多少页（40 万行上限，与改前 `MAX_PAGES` 一致）。 */
export const LOG_BACKFILL_MAX_PAGES = 200;
/** 每页请求行数（与改前 `PAGE_LIMIT` 一致；执行器可返回更小的页）。 */
export const LOG_BACKFILL_PAGE_LINES = 2000;

const BACKFILL_ACCUMULATORS = new Map<string, LogBackfillAccumulator>();
let backfillEpoch = 0;
let accumulatorBytes = 0;

/** 背填一页的取数回调（出站 HTTP 留在 Facade：token/SSRF 属执行器调用面）。 */
export interface LogBackfillPage {
  lines: string[];
  /** 执行器自报的总行数；缺失/非正 ⇒ 以「本页不足一页」收口。 */
  totalLines: number | null;
}

/** 一次背填的结局（供 Facade 打日志/判定成败）。 */
export interface LogBackfillOutcome {
  /** 已持久化（或已累积待 flush）的行数。 */
  persisted: number;
  /** 收口原因：页耗尽 / 页数上限 / 字节上限 / 首页为空。 */
  stop: "exhausted" | "page-cap" | "byte-cap" | "empty";
}

/** `flushLogBackfill` 的落盘结局。 */
export type LogBackfillFlushResult = "s3" | "db" | "empty" | "superseded";

/** 一页明文（含行间 `\n`）的字节数，用于帽与预算记账。 */
function linesBytes(lines: string[]): number {
  let bytes = 0;
  for (const line of lines) bytes += Buffer.byteLength(line, "utf8") + 1;
  return bytes;
}

/** 测试隔离：清空两个进程内缓存（模块级状态跨用例共享）。 */
export function __resetLogStorageCachesForTest(): void {
  S3_LOG_CONTENT_CACHE.clear();
  BACKFILL_ACCUMULATORS.clear();
  accumulatorBytes = 0;
  backfillEpoch = 0;
}

/** 注入回调面（**窄签名**）。 */
export interface ExecutionLogDeps {
  /** 数据源（两个事务体）。 */
  dataSource: DataSource;
  /** 执行记录仓库（`appendLogChunk` 的存在性校验 / `storeLogLines` 的指针收回）。 */
  execRepo: Repository<TaskExecution>;
  /** 日志行仓库（`hasStreamedLogLines` 的计数）。 */
  logLineRepo: Repository<ExecutionLogLine>;
  /** 日志（**必须是 Facade 的实例**——既有 spec spy 的是它）。 */
  logger: Logger;
  /**
   * S3/MinIO 日志后端解析（Facade 的 `resolveS3Storage`）。
   *
   * **留 Facade 的理由**：它持有 `configService` 与两个**缓存字段**
   * （`s3LogStorage` / `s3StorageResolved`）——那是 Facade 的运行态，不该被
   * 搬进协作者（否则两份缓存会各写各的）。
   */
  resolveS3Storage: () => S3LogStorage | null;
  /**
   * 读 S3 上已存在的日志内容（Facade 的 `s3GetExistingLog`）。
   *
   * **留 Facade 的理由**：同上是 Facade 的 S3 运行态；且它**带 warn 语义**
   *（S3 故障时 warn 一次，「append 回退可能丢前几页」）——留在 Facade 可复用
   * 既有日志口径。
   */
  s3GetExistingLog: (
    s3: S3LogStorage,
    executionId: string,
  ) => Promise<string | null>;
  /**
   * 写入日志行（**Facade 的同名转发方法**）。
   *
   * ⚠️ 必须是 **Facade 的**（不是本类的）：既有 spec 对它做**赋值式覆写**
   * （`execution-attempt-seq.spec.ts:576` 等 4 处）⇒ 经它调用，覆写才生效。
   */
  storeLogLines: (
    executionId: string,
    logs: string | string[],
    startLineNumber?: number,
    opts?: { append?: boolean; session?: number },
  ) => Promise<void>;
  /** 是否已有实时流式日志行（**Facade 的同名转发方法**——同样被赋值式覆写）。 */
  hasStreamedLogLines: (executionId: string) => Promise<boolean>;
  /** 从执行器回填完整日志（**留 Facade**：被既有 spec spy 在 private 上）。 */
  backfillFullLogsFromExecutor: (
    execution: TaskExecution & { executorAddress?: string | null },
    executorAddress: string,
  ) => Promise<boolean>;
}

export class ExecutionLog {
  private readonly deps: ExecutionLogDeps;

  constructor(deps: ExecutionLogDeps) {
    this.deps = deps;
  }

  /**
   * Persist detailed execution logs (idempotent on retry).
   * DB driver: delete stale lines then bulk-insert in chunks (replace), or
   * plain bulk-insert when `append` is set (multi-page backfill pages 2+).
   * R4-P2: the delete + chunked inserts run inside ONE transaction, for both
   * append and replace modes — previously a mid-insert failure (connection
   * blip, constraint violation) left the execution with its old rows already
   * deleted and only a partial page persisted. Any failure now rolls the
   * whole call back, so the pre-call rows survive untouched.
   * S3 driver (LOG_STORAGE_DRIVER=s3, optimization-notes 2.6): one gzip
   * object per execution; the DB keeps only the object reference, and any
   * upload failure falls back to DB rows so the log viewer keeps working.
   * NOTE (kept as-is by design): the S3 path spans two stores (object
   * storage + Postgres rows/pointer) and cannot share one transaction —
   * cross-storage consistency is out of scope here. The failure window is
   * bounded and benign: S3-put-then-DB-delete means the exec row already
   * points at the fresh object (viewers read S3, stale DB rows are inert);
   * the reverse order would risk a dangling pointer, hence delete-after-put.
   * R4-P1: append=true extends the existing store instead of replacing it —
   * backfill calls this once per page and a replace per page would leave
   * only the last page behind for any log longer than one page.
   */
  async storeLogLines(
    executionId: string,
    logs: string | string[],
    startLineNumber = 0,
    opts: { append?: boolean; session?: number } = {},
  ): Promise<void> {
    const lines = typeof logs === "string" ? logs.split("\n") : logs;
    const append = opts.append === true;
    const s3 = this.deps.resolveS3Storage();
    // C3：背填会话存在时**只累积、不落盘**（本次背填的最后一次 flush 全量 PUT）。
    // 累积器已被挤出/超帽 ⇒ `legacy`，本页照旧走下面的读-改-写路径（内容完整，
    // 只是这一页多一次 GET），因此降级不会丢行。
    if (s3 && opts.session !== undefined) {
      const deferred = await this.deferBackfillPage(
        s3,
        executionId,
        opts.session,
        lines,
      );
      if (deferred !== "legacy") return;
    }
    // BUG-06 修复：S3 失败回退时的内容并集与指针收回。
    // existing 在 try 外声明——append 模式在 put 前读取的既有内容是回退
    // 路径唯一能拿到的"此前页面"，put 失败后必须并入 DB 回退，否则：
    // - append：本页落 DB 成孤儿行（exec 行仍指 S3，S3 优先读取面永远
    //   看不到它们）；
    // - replace：旧 DB 行 + 旧 S3 对象都在，事务重写 DB 后指针仍指旧
    //   对象，读取面永远看到 STALE 内容。
    // 两种场景都在回退事务成功后把 exec 行指针收回 db，使 DB 恢复自洽；
    // 残留的旧 S3 对象成为惰性垃圾（键按 executionId 确定性复用，后续
    // 一次成功的 storeLogLines 会覆盖它），跨存储一致性边界见方法头注。
    let existing: string | null = null;
    let s3Failed = false;
    if (s3) {
      try {
        let content = lines.join("\n");
        if (append) {
          try {
            existing = await this.deps.s3GetExistingLog(s3, executionId);
          } catch {
            existing = null;
          }
          // 读失败时退到本进程缓存的「上一次成功写入的完整内容」，避免把
          // 前几页覆盖成只有本页；两者都没有 ⇒ 拒绝 put，走 DB append 回退
          // （按 startLineNumber 追加，不删既有行）。
          const prior =
            existing !== null && existing.length > 0
              ? existing
              : S3_LOG_CONTENT_CACHE.get(executionId);
          if (prior && prior.length > 0) {
            content = `${prior}\n${content}`;
          } else {
            throw new Error("S3 既有日志内容不可得——拒绝 append，避免覆盖前页");
          }
        }
        const key = await s3.put(executionId, content);
        rememberS3Content(executionId, content);
        if (!append) {
          await this.deps.logLineRepo.delete({ executionId });
        }
        await this.deps.execRepo.update(executionId, {
          logStorage: "s3",
          logObjectKey: key,
        });
        return;
      } catch (err: unknown) {
        s3Failed = true;
        this.deps.logger.warn(
          `S3 log upload failed for execution ${executionId} (${err instanceof Error ? err.message : String(err)}) — falling back to DB log lines`,
        );
      }
    }
    // append 回退且此前内容在 S3：全量改写（existing + 本页），行号归零
    const mergeExisting = append && s3Failed && existing !== null;
    const fallbackLines =
      mergeExisting && existing !== null
        ? [...existing.split("\n"), ...lines]
        : lines;
    const fallbackReplace = !append || mergeExisting;
    const fallbackStart = mergeExisting ? 0 : startLineNumber;
    await this.writeDbLogLines(
      executionId,
      fallbackLines,
      fallbackStart,
      fallbackReplace,
    );
    if (s3Failed) {
      // 事务成功后收回指针（顺序不可换：先改指针再写行会闪出"无行可读"窗口）
      await this.deps.execRepo.update(executionId, {
        logStorage: "db",
        logObjectKey: null,
      });
    }
  }

  /**
   * DB 侧落行（唯一的事务体）：replace 先删后插，append 只插；每 500 行一批。
   *
   * 抽成私有方法而不是在调用点各写一份：C3 之后有**三个**调用方
   * （`storeLogLines` 的回退、`flushAccumulator` 的回退、`flushLogBackfill`
   * 的「配置中途关掉 S3」分支），三份复制会漂移；同时保证
   * `dataSource.transaction` 的调用点仍只有 **2 处**（本方法 + `appendLogChunk`），
   * 既有结构断言（`execution-log.collaborator.spec.ts` ⑤）仍然成立。
   */
  private async writeDbLogLines(
    executionId: string,
    lines: string[],
    startLineNumber: number,
    replace: boolean,
  ): Promise<void> {
    const entities = lines.map((content, i) =>
      this.deps.logLineRepo.create({
        executionId,
        lineNumber: startLineNumber + i,
        content,
        // OBS-03: 每行推断级别落库（levelOfLine 纯文本推断——执行器侧
        // stdout/stderr 已合流，回调不带流来源，无更强信号可用）；
        // 推断不到为 null = 未知级别，level 过滤查询不返回。
        level: levelOfLine(content),
      }),
    );
    const CHUNK = 500;
    await this.deps.dataSource.transaction(async (manager) => {
      if (replace) {
        await manager.delete(ExecutionLogLine, { executionId });
      }
      for (let i = 0; i < entities.length; i += CHUNK) {
        await manager.save(ExecutionLogLine, entities.slice(i, i + CHUNK));
      }
    });
  }

  /**
   * C3：背填累积器的进程级总字节预算（按 `ExecutionLog` 类覆盖，测试可注入
   * 小预算以验证淘汰路径）。
   */
  static backfillAccumulatorBudgetBytes = LOG_BACKFILL_ACCUMULATOR_BUDGET_BYTES;

  /**
   * C3：开启一次全量背填会话。
   *
   * 返回**会话令牌**；`null` = S3 未启用 ⇒ 调用方不要传 `session`，逐页
   * `storeLogLines` 直接落 DB（DB 路径本来就是 O(P) 的批量插入，无写放大）。
   *
   * 同一 execution 已有在途会话时**抢占**：旧令牌即刻作废（其后续页
   * 全部 `superseded` 丢弃），避免两个背填交错拼进同一对象。
   */
  beginLogBackfill(executionId: string): number | null {
    if (!this.deps.resolveS3Storage()) return null;
    const prev = BACKFILL_ACCUMULATORS.get(executionId);
    if (prev) {
      accumulatorBytes = Math.max(0, accumulatorBytes - prev.bytes);
      prev.lines = [];
      prev.released = true;
    }
    const token = ++backfillEpoch;
    BACKFILL_ACCUMULATORS.set(executionId, {
      executionId,
      token,
      lines: [],
      bytes: 0,
      released: false,
    });
    return token;
  }

  /**
   * C3：**背填分页循环**（从 Facade 的 `backfillFullLogsFromExecutor` 搬来）。
   *
   * 搬进来的理由：一页一页写对象的写放大只在「S3 是否启用 / 对象键 / 读取面
   * 帽」这组事实上才有意义，而这组事实的唯一 owner 是本协作者；出站 HTTP
   * （执行器 token / SSRF 守卫 / axios 配置）仍留在 Facade，用 `fetchPage`
   * 回调注入。Facade 的 private 方法名不变 ⇒ 既有 `jest.spyOn` 覆盖不变。
   *
   * 语义与改前逐条对齐：
   *   · 页 0 replace、后续页 append（`storeLogLines` 的行号重编号不变）；
   *   · 页数帽 200、每页 2000 行、累计明文超 `MAX_LOG_BYTES` 即停（改前同帽）；
   *   · 首次取到空页 / `totalLines` 缺失 / 已取满 ⇒ 正常收口；
   *   · 任一步抛错 ⇒ 释放累积器（不留半截内存）后**原样抛出**（Facade 的
   *     catch 决定「保留截断回调日志」的旧语义）。
   */
  async backfillLogPages(
    executionId: string,
    fetchPage: (fromLine: number, limit: number) => Promise<LogBackfillPage>,
  ): Promise<LogBackfillOutcome> {
    // ALLOW: 背填令牌只在本协作者内流转，Facade 不持有该状态，故直接调用
    const token = this.beginLogBackfill(executionId);
    let fromLine = 0;
    let persisted = 0;
    let totalBytes = 0;
    let stop: LogBackfillOutcome["stop"] = "exhausted";
    try {
      for (let page = 0; page < LOG_BACKFILL_MAX_PAGES; page++) {
        const { lines, totalLines } = await fetchPage(
          fromLine,
          LOG_BACKFILL_PAGE_LINES,
        );
        if (lines.length === 0) break;
        // R4-P1：页 0 replace、后续页 append（replace 会删掉前几页）。行号由
        // storeLogLines 按全局偏移重编号，DB 行号 = 绝对位置。
        await this.deps.storeLogLines(executionId, lines, fromLine, {
          append: page > 0,
          ...(token !== null ? { session: token } : {}),
        });
        persisted += lines.length;
        fromLine += lines.length;
        totalBytes += linesBytes(lines);
        // rt-2 残差（字节帽）：页数有帽但累计字节此前无帽——累计超帽时停止
        // 背填，宁可少背一段可诊断的日志，也不写一个读取面（getStream 的
        // MAX_LOG_BYTES cap）拒读的「黑洞对象」。
        if (totalBytes > MAX_LOG_BYTES) {
          this.deps.logger.warn(
            `Backfill for execution ${executionId} exceeded MAX_LOG_BYTES ` +
              `(${MAX_LOG_BYTES}); stopping at ${persisted} line(s) instead of ` +
              `writing an object the read path refuses (rt-2)`,
          );
          stop = "byte-cap";
          break;
        }
        if (
          typeof totalLines !== "number" ||
          totalLines <= 0 ||
          fromLine >= totalLines
        ) {
          break;
        }
        if (page === LOG_BACKFILL_MAX_PAGES - 1) stop = "page-cap";
      }
      if (persisted === 0) {
        stop = "empty";
        // ALLOW: 抢占/失败路径的收口点在同一协作者内，避免 Facade 反调
        this.abortLogBackfill(executionId, token);
        return { persisted, stop };
      }
    } catch (err) {
      // ALLOW: 异常收口与正常收口同属本协作者，跨 Facade 反而要复制令牌
      this.abortLogBackfill(executionId, token);
      throw err;
    }
    // 一次 PUT 收口：S3 落对象 + 指针；失败则整段回退 DB（内容还在内存里）
    // ALLOW: 收口 PUT 依赖本协作者独占的令牌，Facade 层无法拦截该调用
    await this.flushLogBackfill(executionId, token);
    return { persisted, stop };
  }

  /**
   * C3：把本次背填累计的内容**一次性**写成一个 S3 对象（或整段回退 DB）。
   *
   * 返回值：`s3` = 单对象写入成功；`db` = PUT 失败/配置中途关掉 S3，全量回退；
   * `empty` = 没有待落盘内容（会话已被 flush 或本就没走累积路径）；
   * `superseded` = 本会话已被同 execution 的更新会话抢占（它的内容由后者负责）。
   */
  async flushLogBackfill(
    executionId: string,
    token: number | null,
  ): Promise<LogBackfillFlushResult> {
    if (token === null) return "empty";
    const acc = BACKFILL_ACCUMULATORS.get(executionId);
    if (!acc) return "empty";
    if (acc.token !== token) return "superseded";
    if (acc.lines.length === 0) {
      BACKFILL_ACCUMULATORS.delete(executionId);
      accumulatorBytes = Math.max(0, accumulatorBytes - acc.bytes);
      return "empty";
    }
    const s3 = this.deps.resolveS3Storage();
    if (!s3) {
      // 背填期间被切成非 s3 驱动：内存里的全量内容不能丢 ⇒ 整段回退 DB。
      const lines = this.detachAccumulator(executionId, acc);
      await this.writeDbLogLines(executionId, lines, 0, true);
      await this.deps.execRepo.update(executionId, {
        logStorage: "db",
        logObjectKey: null,
      });
      return "db";
    }
    return this.flushAccumulator(executionId, acc, s3);
  }

  /** 放弃一次背填（取到空页 / 抛错）：释放内存，不落盘、不动指针。 */
  abortLogBackfill(executionId: string, token: number | null): void {
    if (token === null) return;
    const acc = BACKFILL_ACCUMULATORS.get(executionId);
    if (!acc || acc.token !== token) return;
    BACKFILL_ACCUMULATORS.delete(executionId);
    accumulatorBytes = Math.max(0, accumulatorBytes - acc.bytes);
    acc.lines = [];
  }

  /**
   * 累积本页（不落盘）。返回 `legacy` 表示「本页请按老路径处理」：累积器已被
   * 单 execution 帽挤出或进程预算淘汰，此时本页走读-改-写仍能保证内容完整。
   */
  private async deferBackfillPage(
    s3: S3LogStorage,
    executionId: string,
    token: number,
    lines: string[],
  ): Promise<"deferred" | "superseded" | "legacy"> {
    const acc = BACKFILL_ACCUMULATORS.get(executionId);
    if (!acc || acc.released) return "legacy";
    if (acc.token !== token) return "superseded";
    const bytes = linesBytes(lines);
    acc.lines.push(...lines);
    acc.bytes += bytes;
    accumulatorBytes += bytes;
    if (acc.bytes > MAX_LOG_BYTES) {
      // 单 execution 的累积越过读侧硬帽：先把已累计内容整体落盘（仍是一次
      // PUT），随后释放累积器 ⇒ 后续页回老路径继续追加，内容不丢。
      this.deps.logger.warn(
        `Backfill accumulator for execution ${executionId} exceeded MAX_LOG_BYTES ` +
          `(${MAX_LOG_BYTES}); flushing ${acc.lines.length} line(s) now and ` +
          `falling back to read-modify-write for the remaining pages (C3)`,
      );
      await this.flushAccumulator(executionId, acc, s3);
      return "deferred";
    }
    await this.enforceAccumulatorBudget(s3, executionId);
    return "deferred";
  }

  /**
   * 把累积器整体写成一个对象（ok）或整段回退 DB（fail）——两条路径都**先摘除
   * 累积器**再写，保证并发 flush/淘汰对同一 execution 只会发生一次。
   */
  private async flushAccumulator(
    executionId: string,
    acc: LogBackfillAccumulator,
    s3: S3LogStorage,
  ): Promise<"s3" | "db"> {
    const bytes = acc.bytes;
    const lines = this.detachAccumulator(executionId, acc);
    const content = lines.join("\n");
    try {
      const key = await s3.put(executionId, content);
      rememberS3Content(executionId, content, bytes);
      // replace 语义：背填是权威全量 ⇒ 陈旧 DB 行清掉（改前由 page 0 的
      // replace 承担，现在推迟到唯一的这次 PUT 之后）。
      await this.deps.logLineRepo.delete({ executionId });
      await this.deps.execRepo.update(executionId, {
        logStorage: "s3",
        logObjectKey: key,
      });
      return "s3";
    } catch (err: unknown) {
      this.deps.logger.warn(
        `S3 log upload failed for execution ${executionId} (${err instanceof Error ? err.message : String(err)}) — falling back to DB log lines (full backfill)`,
      );
      // BUG-06 同款：全量回退（内容并集已在内存里，不需要再读对象）
      await this.writeDbLogLines(executionId, lines, 0, true);
      await this.deps.execRepo.update(executionId, {
        logStorage: "db",
        logObjectKey: null,
      });
      return "db";
    }
  }

  /** 摘除累积器并归还预算（返回它的行数组，调用方负责落盘）。 */
  private detachAccumulator(
    executionId: string,
    acc: LogBackfillAccumulator,
  ): string[] {
    BACKFILL_ACCUMULATORS.delete(executionId);
    accumulatorBytes = Math.max(0, accumulatorBytes - acc.bytes);
    const lines = acc.lines;
    acc.lines = [];
    acc.bytes = 0;
    return lines;
  }

  /**
   * 进程预算淘汰：总累积字节超过 `backfillAccumulatorBudgetBytes` 时，把
   * **最老**的其它会话先落盘并释放（`released=true` ⇒ 它的后续页回老路径，
   * 内容仍完整，只是那一页多一次 GET）。
   *
   * 为什么不直接丢内存：丢内存会让该 execution 的 S3 对象停在半截（甚至
   * 一页都没落），后续页的读-改-写会读到 null 而拒绝写 —— 那就成了丢日志。
   */
  private async enforceAccumulatorBudget(
    s3: S3LogStorage,
    currentExecutionId: string,
  ): Promise<void> {
    const budget = ExecutionLog.backfillAccumulatorBudgetBytes;
    while (accumulatorBytes > budget) {
      let victim: LogBackfillAccumulator | null = null;
      for (const entry of BACKFILL_ACCUMULATORS.values()) {
        if (entry.executionId === currentExecutionId) continue;
        if (!victim || entry.token < victim.token) victim = entry;
      }
      // 只剩自己：不淘汰自己（自己的增长受单 execution 帽约束，见 deferBackfillPage）
      if (!victim) return;
      victim.released = true;
      this.deps.logger.warn(
        `Backfill accumulator budget (${budget} bytes) exceeded: flushing ` +
          `execution ${victim.executionId} (${victim.lines.length} line(s)) ` +
          `early; its remaining pages fall back to read-modify-write (C3)`,
      );
      try {
        await this.flushAccumulator(victim.executionId, victim, s3);
      } catch (err: unknown) {
        // flushAccumulator 已尽力回退 DB；这里只保证预算记账不悬挂
        if (BACKFILL_ACCUMULATORS.get(victim.executionId) === victim) {
          this.detachAccumulator(victim.executionId, victim);
        }
        this.deps.logger.warn(
          `Backfill accumulator eviction failed for execution ${victim.executionId} (${
            err instanceof Error ? err.message : String(err)
          })`,
        );
      }
    }
  }

  /**
   * RT-LOG: Append a real-time chunk of log lines from an actively running execution.
   * Persists into ExecutionLogLine so streamExecutionLogs pushes them immediately via SSE.
   * Idempotent per (executionId, lineNumber).
   */
  async appendLogChunk(
    executionId: string,
    fromLine: number,
    lines: string[],
  ): Promise<{ count: number }> {
    if (!Array.isArray(lines) || lines.length === 0) {
      return { count: 0 };
    }
    const exec = await this.deps.execRepo.findOne({
      where: { id: executionId },
      select: { id: true, status: true },
    });
    if (!exec) {
      throw new AppError("TASK_EXECUTION_NOT_FOUND", {
        executionId,
      });
    }

    const toLine = fromLine + lines.length;

    const CHUNK = 500;
    await this.deps.dataSource.transaction(async (manager) => {
      // 单调保护：先读已落库的同号行，再逐行做显式冲突判定。
      // 旧实现无条件 delete 整个 [fromLine,toLine) 再覆写 ⇒ 迟到/乱序的旧
      // chunk 会把较新 chunk 已落库的行盖回旧内容（"日志倒退"）。
      const existing = await manager.find(ExecutionLogLine, {
        where: { executionId, lineNumber: Between(fromLine, toLine - 1) },
      });
      const byLine = new Map<number, string>();
      for (const row of existing) byLine.set(row.lineNumber, row.content);

      const toInsert: ExecutionLogLine[] = [];
      const conflicts: number[] = [];
      for (let i = 0; i < lines.length; i++) {
        const lineNumber = fromLine + i;
        const content = lines[i];
        const prev = byLine.get(lineNumber);
        if (prev === undefined) {
          toInsert.push(
            this.deps.logLineRepo.create({
              executionId,
              lineNumber,
              content,
              level: levelOfLine(content),
            }),
          );
        } else if (prev !== content) {
          // first-write-wins：同号不同内容 = 旧 chunk 迟到。保留较新行，
          // 只记录冲突；重传的同内容 chunk 视为幂等成功（不写也不报）。
          conflicts.push(lineNumber);
        }
      }
      if (conflicts.length > 0) {
        this.deps.logger.warn(
          `Ignored ${conflicts.length} stale log line(s) for execution ${executionId} ` +
            `(lineNumber ${conflicts[0]}..${conflicts[conflicts.length - 1]}) — first-write-wins`,
        );
      }
      for (let i = 0; i < toInsert.length; i += CHUNK) {
        await manager.save(ExecutionLogLine, toInsert.slice(i, i + CHUNK));
      }
    });

    return { count: lines.length };
  }

  /**
   * 改动3：重复回调日志补写闭环。
   *
   * 背景：winner 分支的日志持久化在终态 UPDATE 之后——若 storeLogLines 抛错，
   * item 返回 success:false → 执行器重试整批 → 重试落入 affected=0 分支并在此
   * 提前返回，跳过日志持久化 → 该执行日志永久丢失。
   *
   * 因此在 affected=0 分支：当回调带 logs 且该 execution 的 logStorage /
   * logObjectKey 仍为空（说明上一次 winner 未成功写入日志）时，补做一次持久化
   * 再返回。无需区分是否 winner——storeLogLines 的 replace 语义本身幂等；持久化
   * 失败仅 logger.warn，不改变重复回调既有的 success:true 幂等语义。
   */
  async persistCallbackLogsIfMissing(
    execution: TaskExecution,
    cb: {
      executionId: string;
      logs?: string;
      executorAddress?: string;
    },
  ): Promise<void> {
    const logStoreMissing = !execution.logStorage && !execution.logObjectKey;
    if (!cb.logs || !logStoreMissing) return;
    try {
      let stored = false;
      if (LOG_TRUNCATION_MARKER.test(cb.logs)) {
        stored = await this.deps.backfillFullLogsFromExecutor(
          execution,
          execution.executorAddress || cb.executorAddress || "",
        );
      }
      if (!stored) {
        // RT-LOG: 若本次执行已经通过实时流落了行，回调里的**截断**日志
        // （执行器内存里只留了头尾）会把完整流式日志整体覆盖掉——用户看到
        // 的日志反而比执行中更少（storeLogLines 的 replace 语义先 delete
        // 再写，正是覆盖点）。故「已有落库行 且 回调日志截断」时跳过写入，
        // 保留实时流的成果；其余情形（无既有行、或回调日志是未截断的全量）
        // 一律照常写入，既有语义不变。
        //
        // 判据取「已落行数」而非「有无 S3 指针」：S3 回填失败（stored=false）
        // 时既有行就是实时流的全部成果，同样不能丢。
        const keepStreamed =
          LOG_TRUNCATION_MARKER.test(cb.logs) &&
          // ⚠️ 必须经 `deps`（Facade 的转发方法）——既有 spec 对
          // `hasStreamedLogLines` 做**赋值式覆写**（`execution-attempt-seq.spec.ts:577`
          // 等 3 处）⇒ 直调本类会让覆写打不到 ⇒ 隔离性静默丢失。
          (await this.deps.hasStreamedLogLines(cb.executionId));
        if (!keepStreamed) {
          await this.deps.storeLogLines(cb.executionId, cb.logs);
        }
      }
    } catch (err: unknown) {
      this.deps.logger.warn(
        `Failed to backfill missing logs for execution ${cb.executionId} on duplicate callback (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }

  /**
   * RT-LOG: 该执行是否已有落库日志行。
   *
   * 只用于「回调日志是截断形态时是否允许覆盖既有行」这一个判定——非截断
   * 回调日志仍照常走 storeLogLines 的 replace 语义（它是权威全量）。
   */
  async hasStreamedLogLines(executionId: string): Promise<boolean> {
    return (await this.deps.logLineRepo.count({ where: { executionId } })) > 0;
  }
}
