import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository, LessThan, In, Raw } from "typeorm";
import { Cron } from "@nestjs/schedule";
import { AuditLog } from "./entities/audit-log.entity";
// ARCH-31 §5: cron 维护任务统一 Leader 门禁（@Optional——既有单测直接 new
// 装配时 gate 缺席 → null → 门禁不生效，先例同 TracingService）。
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
// rt-5（CRON-GUARD）：@Cron 方法体的顶层异常闸（全仓唯一实现）
import { guardedCron } from "../../common/utils/cron-guard.util";
// NETOPT-8④: 分批 DELETE 循环的轮数/墙钟双闸（LOG-RETENTION-01 回移植）
import { cappedBatchedDelete } from "../../common/utils/capped-batched-delete.util";
// §2.1 keyset 游标：`audit_logs.id` 是 integer（**不是** uuid），故用整型游标
// 解码器——前半段（base64url / ISO 时间 + 日历回读）与 uuid 版**共用同一份**
// 实现（splitCursorPayload），只有 id 判据不同。
import {
  decodeNumericKeysetCursor,
  nextNumericKeysetCursor,
} from "../../common/utils/keyset-cursor.util";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  AGENT_SESSION_GRANT_AUDIT_RESOURCE,
  AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
} from "../../common/constants/agent-audit-actions";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import {
  AUDIT_RESOURCE_ID_PATTERN,
  AUDIT_SCOPED_RESOURCES,
} from "./dto/audit-query.dto";
import { ProjectMember } from "../project/entities/project-member.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { Task } from "../task/entities/task.entity";
import { TaskExecution } from "../task/entities/task-execution.entity";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import {
  computeAuditRowHash,
  fetchLatestAuditRowHash,
} from "./audit-hash-chain.util";

/**
 * W11-4（参考库候选 #7）：有明确归属判据的 8 类资源。
 *
 * 对这 8 类，单资源审计读面按「对该资源可见即可读」放行；其余 resource
 * **fail-closed**（仅全局 ADMIN），不猜归属。
 */
const AUDIT_OWNED_RESOURCES: readonly string[] = AUDIT_SCOPED_RESOURCES;

/**
 * SEC-10: append-only 语义开关——迁移 1790000000006 给 audit_logs 加了
 * BEFORE UPDATE OR DELETE 触发器（RAISE EXCEPTION）。retention 清理
 * （cleanupOldAuditLogs）是唯一的合法批量 DELETE：放行机制 = 事务内
 * `SET LOCAL app.bypass_audit_guard = 'on'`（触发器读会话 GUC 放行，
 * 事务提交即失效）。绕过面收敛为：能直连 DB 且显式开启该 GUC 的进程；
 * 应用代码中唯一放行点就是本服务的清理任务。
 */
const AUDIT_GUARD_BYPASS_SQL = `SET LOCAL app.bypass_audit_guard = 'on'`;

/** NETOPT-1②: retention 分批大小（对齐 executor.service R-09 metrics 模式）。 */
const AUDIT_RETENTION_BATCH_SIZE = 5000;

/** A-9: CSV 导出行上限（达上限即追加截断注释行，保持「有痕截断」）。 */
export const AUDIT_EXPORT_ROW_CAP = 10_000;

/** task-33：批量入口每 500 行一条多行 INSERT（对齐 outbound 死信批量的分块）。 */
const AUDIT_BATCH_CHUNK = 500;

/**
 * API-09（本轮体验审查）：把用户输入安全地放进 **ILIKE 模式串**。
 *
 * 两个问题一起修：
 *
 * ① **LIKE 元字符未转义**（真实缺陷）。`username` 过滤此前直接拼
 *    `` `%${input}%` ``。而 ILIKE 里 `%` 是"任意字符"、`_` 是"任意单字符"
 *    ——运维搜一个真的含下划线的用户名（如 `zhang_san`）时，输入里那个 `_`
 *    会被当成通配符，**匹配到 `zhangXsan` 这类无关账号**；搜 `%` 则匹配全部。
 *    结果集看起来"能用"，只是多了些不该有的行——用户很难察觉，会据此得出
 *    错误的审计结论（"这个账号在这次操作里出现过"）。转义后 `%`/`_` 才表示
 *    字面量，符合用户在搜索框里的直觉。
 *
 * ② **`action` 的白名单过严**（体验缺陷）。原实现要求 `^[a-zA-Z0-9_.\-\s]+$`，
 *    否则 400 "Invalid action parameter"。但注入风险早已由**绑定参数**消除
 *    （值从不拼进 SQL），该白名单只剩副作用：用户输入中文、`:`、`/`
 *    （如想按 `task.updateGlue` 之外的自然描述搜）直接吃 400，看到的是英文
 *    技术报错而非"没有匹配"。故放宽为"仅限制长度"，并靠转义保证字面量语义。
 *
 * `escapeLikePattern` 用反斜杠转义 `\` `%` `_`；PG 的 LIKE 默认以 `\` 为
 * 转义字符，故无需额外 ESCAPE 子句。反斜杠必须**先**转义（否则会把后面刚加
 * 的转义符再转一次）。
 */
export function escapeLikePattern(input: string): string {
  return input.replace(/\\/g, "\\\\").replace(/[%_]/g, "\\$&");
}

export interface AuditLogPayload {
  userId?: number;
  username?: string;
  action: string;
  resource?: string;
  resourceId?: string;
  detail?: Record<string, any>;
  ip?: string;
  result?: "success" | "failure";
}

/**
 * 审计域的**过滤条件集合**（不含分页参数）。
 *
 * 抽成具名类型而不是在三处各写一遍内联字面量：`findAll` / `exportCsv` /
 * `findAllByKeyset` 的入参必须**结构完全一致**，否则"CSV 与列表同滤"这条
 * 承诺在类型层面就无法被 `tsc` 守住（少一个字段只会静默不过滤）。
 */
/**
 * task-33：批量入口的**逐条失败**记录。
 *
 * `index` 是该项在**入参数组**里的下标（不是分块内的下标）——调用方据此把
 * 失败精确对回自己的业务对象（哪张工单 / 哪台执行器），而不是只知道"批里错了几条"。
 */
export interface AuditBatchFailure {
  index: number;
  payload: AuditLogPayload;
  error: unknown;
}

/** task-33：`logBatch` 的返回契约。`written + failures.length === entries.length` 恒成立。 */
export interface AuditLogBatchResult {
  /** 真正落库的条数。 */
  written: number;
  /** 未落库的条目（已逐条 logger.error 留痕，见 logBatch 头注）。 */
  failures: AuditBatchFailure[];
}

export interface AuditFilterOptions {
  /**
   * 动作的**等值**过滤（`log.action = :action`，走 btree 快路径）。
   *
   * R6：值域来自 `GET /audit/actions`（DB 侧 DISTINCT 的有限集合，实体上
   * `action` 是 NOT NULL 的点分标识），下拉选中的就是**精确值**——没有理由
   * 再按子串下发。理由与索引细节见 `applyAuditFilters` 的 action 段。
   */
  action?: string;
  /**
   * 动作的**显式模糊**过滤（`log.action ILIKE '%…%'`）——只有调用方明确要
   * "子串检索"时才用（审计页的自由文本框，见 applyAuditFilters 的 action 段）。
   *
   * 与 `action` 同时出现时本字段优先（模糊是更强的显式意图）。
   * 注意：本列**没有** trigram 索引（`pg_trgm` 目前只给 `tasks.name` 建过，
   * 见迁移 1790000000201），故这条路径按不可索引实现已知——它是「能力保留」，
   * 不是「快路径」。
   */
  actionLike?: string;
  resource?: string;
  resourceId?: string;
  username?: string;
  startTime?: string;
  endTime?: string;
  userId?: number;
  result?: "success" | "failure";
}

/**
 * R302：撤销历史列表 `limit` 钳制（1..50）。
 *
 * 与 `clampPageSize` 同口径：非有限数（NaN / ±Infinity / 字符串）视同未传，
 * 回落默认 20，不抛 400；小数按 `Math.trunc` 截断。越界安全回落：`<1` → 1，
 * `>50` → 50。
 */
function clampAgentGrantRevocationLimit(raw: unknown): number {
  const n =
    typeof raw === "number" && Number.isFinite(raw) ? Math.trunc(raw) : 20;
  return Math.min(50, Math.max(1, n));
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    @InjectRepository(AuditLog)
    private readonly repo: Repository<AuditLog>,
    private readonly dataSource: DataSource,
    // ARCH-31 §5: 多实例下 @Cron 维护任务仅 cron Leader 执行（@Global 恒提供）。
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    // W11-4：单资源归属判定所需的四张表。@Optional 置尾——既有单测直接
    // `new AuditService(repo, dataSource)` / TestingModule 只注册 AuditLog 的
    // 装配不受影响；缺席时非 ADMIN 的单资源读面 fail-closed（403），
    // 不会因缺注入而误放行。生产 AuditModule 统一注册上述实体。
    @Optional()
    @InjectRepository(Task)
    private readonly taskRepo?: Repository<Task> | null,
    @Optional()
    @InjectRepository(TaskExecution)
    private readonly executionRepo?: Repository<TaskExecution> | null,
    @Optional()
    @InjectRepository(ProjectMember)
    private readonly projectMemberRepo?: Repository<ProjectMember> | null,
    @Optional()
    @InjectRepository(EmployeeGrant)
    private readonly employeeGrantRepo?: Repository<EmployeeGrant> | null,
  ) {}

  /**
   * SEC-10: the only sanctioned bulk-DELETE path for audit rows (Q7
   * retention). Runs inside a transaction with the session GUC
   * `app.bypass_audit_guard = 'on'` so the append-only trigger
   * (migration 1790000000006) lets the rows go; everything else —
   * UPDATE/DELETE from any other path — hits the trigger's exception.
   *
   * NETOPT-1②: 原实现是**单个** bypass 事务包一条无界 DELETE——峰值行数下
   * 是长事务（锁表 + WAL 风暴）。改分批：每批先取一批 victim id，再在
   * **各自的** bypass 事务内按 id 删除（放行语义不变，仍只有本路径能删）；
   * 单批不足批大小即停。批大小对齐 executor.service R-09 metrics 模式。
   * NETOPT-8④: 循环收口改走公共 cappedBatchedDelete——LOG-RETENTION-01
   * 轮数/墙钟双闸（affected 恒返满批时旧 `do..while` 永不终止，已实测 OOM）。
   */
  private async retentionDelete(cutoff: Date): Promise<number> {
    return cappedBatchedDelete({
      batchSize: AUDIT_RETENTION_BATCH_SIZE,
      logLabel: "Q7 audit",
      logger: this.logger,
      executeBatch: () =>
        this.dataSource.transaction(async (em) => {
          await em.query(AUDIT_GUARD_BYPASS_SQL);
          const auditRepo = em.getRepository(AuditLog);
          const victims = await auditRepo.find({
            select: { id: true },
            where: { createdAt: LessThan(cutoff) },
            order: { id: "ASC" },
            take: AUDIT_RETENTION_BATCH_SIZE,
          });
          if (victims.length === 0) return 0;
          const result = await auditRepo.delete({
            id: In(victims.map((v) => v.id)),
          });
          return result.affected ?? 0;
        }),
    });
  }

  async log(payload: AuditLogPayload): Promise<void> {
    const prevHash = await fetchLatestAuditRowHash(this.repo);
    const result = payload.result ?? "success";
    const rowHash = computeAuditRowHash(prevHash, { ...payload, result });
    const entry = this.repo.create({
      ...payload,
      result,
      prevHash,
      rowHash,
    });
    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
    await this.repo.save(entry);
  }

  /**
   * task-33：审计的**批量 INSERT 入口**（append-only 语义与 `log` 逐条等价）。
   *
   * ## 为什么需要它
   * 69 个 `log` 调用点里有 3 处在循环里逐条写（`sop.service` 的 unclaimed /
   * stalled / stuck 扫描、`executor.service` 的 cleanup_skipped）。W=300 时那是
   * 300 条串行 `INSERT`，一次 cron 扫描就是 300 个往返。
   *
   * ## 为什么这个公开方法是安全的（SEC-10 契约评审结论）
   * 白名单断言守的是**「有没有第二个写/删入口」**，不是"方法个数"：
   *   · 本方法只 `repo.insert`（INSERT），**不含** update/delete/softRemove/
   *     restore，也不碰 `app.bypass_audit_guard`（bypass 仍只属于 retentionDelete）；
   *   · 它写入的行与 `log` **逐列同构**（同一 `AuditLogPayload`、同一
   *     `result ?? "success"` 默认），不新增可写列 ⇒ 不扩大可篡改面。
   * 上述两点由 `audit-append-only.spec.ts` 的**源码级断言**逐条钉住（不是注释承诺）。
   *
   * ## 为什么用 `insert` 而不是 `save`
   * ① `save` 是「整行回写」形态，会命中 ADR-026 判据 D 的基线（审计是纯创建路径，
   *    本不该占那个额度）；② 与 `outbound-event-dispatcher` 的死信批量同款，
   *    保持全仓「批量创建走 insert」的一致写法。
   *
   * ## 时间戳 / id 生成规则**不变**
   * `createdAt` 与 `id` 都由**数据库**填充（`DEFAULT now()` / `SERIAL`），与 `log`
   * 完全一致——两者都不在入参里，也都不由客户端生成。
   * 唯一如实登记的差异：同一条多行 `INSERT` 里的行共享同一个 `now()`
   * （语句/事务时间），而逐条 `log` 的 `now()` 相差微秒级。审计列表按
   * `createdAt DESC, id DESC` 排序，`id` 仍是确定的次级键 ⇒ 展示顺序不变。
   *
   * ## 失败语义：**部分失败**的明确契约
   * · 本方法**从不 reject**（与 `log` 的"抛出、由调用方 fail-open"是两套契约：
   *   批量的失败信息必须能按条回指，用返回值而不是异常表达）；
   * · 每 500 行一条多行 INSERT；某块失败 ⇒ **逐条回退重试**，一条坏行绝不
   *   吞掉同块其余行（同 outbound 死信批量）；
   * · 最终仍未落库的条目进 `failures`（带**入参下标**，调用方可精确对回业务
   *   对象），并逐条 `logger.error` 留痕——静默吞掉等于审计形同虚设；
   * · 恒有 `written + failures.length === payloads.length`。
   */
  async logBatch(
    payloads: readonly AuditLogPayload[],
  ): Promise<AuditLogBatchResult> {
    const failures: AuditBatchFailure[] = [];
    if (payloads.length === 0) return { written: 0, failures };
    let written = 0;
    let prevHash = await fetchLatestAuditRowHash(this.repo);
    for (let i = 0; i < payloads.length; i += AUDIT_BATCH_CHUNK) {
      const chunk = payloads.slice(i, i + AUDIT_BATCH_CHUNK);
      const entries = this.createEntries(chunk, prevHash);
      try {
        await this.repo.insert(entries);
        prevHash = entries[entries.length - 1]?.rowHash ?? prevHash;
        written += chunk.length;
      } catch (err) {
        // 整块失败 → 逐条回退：一条坏行不得吞掉同块其余行。
        // 块级失败本身也要留痕：它说明"批量路径坏了"，与"某一行数据坏"是两件事。
        this.logger.error(
          `audit batch chunk failed (n=${chunk.length}, offset=${i}), falling back to per-row: ${err instanceof Error ? err.message : String(err)}`,
        );
        for (let j = 0; j < chunk.length; j += 1) {
          const payload = chunk[j];
          try {
            const singleEntries = this.createEntries([payload], prevHash);
            await this.repo.insert(singleEntries);
            prevHash = singleEntries[0]?.rowHash ?? prevHash;
            written += 1;
          } catch (rowErr) {
            failures.push({ index: i + j, payload, error: rowErr });
            this.logger.error(
              `audit batch write failed: action=${payload.action} resource=${payload.resource ?? "-"} resourceId=${payload.resourceId ?? "-"} index=${i + j} err=${rowErr instanceof Error ? rowErr.message : String(rowErr)}`,
            );
          }
        }
      }
    }
    return { written, failures };
  }

  /** `log` / `logBatch` 共用的建行逻辑（`result` 缺省 success，顺次链式计算 `prevHash` / `rowHash`）。 */
  private createEntries(
    payloads: readonly AuditLogPayload[],
    initialPrevHash: string | null = null,
  ): AuditLog[] {
    let prevHash = initialPrevHash;
    return this.repo.create(
      payloads.map((p) => {
        const result = p.result ?? "success";
        const rowHash = computeAuditRowHash(prevHash, { ...p, result });
        const row = { ...p, result, prevHash, rowHash };
        prevHash = rowHash;
        return row;
      }),
    );
  }

  /**
   * Q7: Daily at 2:05am, clean up audit logs older than 180 days
   *
   * rt-5（CRON-GUARD）：**顶层异常闸**。cron 回调不 await 返回的 Promise，
   * 方法体裸奔时一次瞬态 DB 错误（bypass 事务里 SET LOCAL / 分批 DELETE 任一
   * 次 reject）即 unhandledRejection → main.ts 的 gracefulFatalShutdown →
   * 整实例 exit(1)。异常改由 guardedCron 兜住（warn + 下一拍重试，retention
   * 幂等）。**就地闭包而不抽 Body 方法**：audit-append-only.spec 用
   * `Object.getOwnPropertyNames(AuditService.prototype)` 断言「公开方法面 =
   * { log, findAll, exportCsv, cleanupOldAuditLogs }，无其他写删入口」——
   * 抽出新原型方法会迫使那条 SEC-10 断言放宽白名单，等于为了修 cron 闸去
   * 削弱一条更贵的守卫。
   */
  @Cron("0 5 2 * * *")
  async cleanupOldAuditLogs(): Promise<void> {
    await guardedCron("audit.cleanupOldAuditLogs", this.logger, async () => {
      // ARCH-31 §5: 多实例下仅 cron Leader 执行（详见 LeaderGateService）
      if (this.leaderGate && !this.leaderGate.isLeader) return;
      const oneEightyDaysAgo = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000);
      // SEC-10: 走 bypass 事务（append-only 触发器唯一放行点），替代原
      // 直连 repo.delete（迁移 1790000000006 后会被触发器拒绝）。
      const affected = await this.retentionDelete(oneEightyDaysAgo);
      if (affected > 0) {
        // Log the cleanup itself — but don't create an audit log entry to avoid recursion
        this.logger.log(
          `Q7 Cleanup: removed ${affected} audit logs older than 180 days`,
        );
      }
    });
  }

  /**
   * Export audit logs as CSV.
   * Applies the same filters as findAll but streams all matching rows (no pagination cap).
   * Returns a CSV string with headers.
   */
  async exportCsv(options: AuditFilterOptions): Promise<string> {
    const qb = this.repo
      .createQueryBuilder("log")
      // A-8: 同事务批量写的时间戳常碰撞（PG 默认微秒精度下同批行同值），
      // 仅按 createdAt 排序翻页会重复/丢行——补 id 次级键保证全序（findAll 同改）。
      .orderBy("log.createdAt", "DESC")
      .addOrderBy("log.id", "DESC");

    // §2.1（审计域收口）：过滤条件**全部**经这一个方法下发。
    // 改造前这里在本方法内联了 action/resource/resourceId/userId 四条谓词，
    // findAll 里**又抄了一遍同样四条**（只有后四条走 applyExtraFilters）——
    // 见 applyAuditFilters 的头注（那是 R4 P1-2 "两条路径同一过滤集" 承诺的
    // 真实漏点：改一处忘另一处不会被任何断言发现）。
    this.applyAuditFilters(qb, options);

    // Cap export at 10 000 rows; select raw columns only to avoid loading
    // entities and the heavy jsonb `detail` column into memory
    const rows = await qb
      .select("log.id", "id")
      .addSelect("log.userId", "userId")
      .addSelect("log.username", "username")
      .addSelect("log.action", "action")
      .addSelect("log.resource", "resource")
      .addSelect("log.resourceId", "resourceId")
      .addSelect("log.result", "result")
      .addSelect("log.ip", "ip")
      .addSelect("log.createdAt", "createdAt")
      .limit(AUDIT_EXPORT_ROW_CAP)
      .getRawMany();

    // S8: CSV formula injection. Spreadsheet apps (Excel, LibreOffice,
    // Google Sheets) interpret cells whose text starts with = + - @ (and
    // tab/CR variants) as formulas when a CSV is opened, so a value like
    // `=HYPERLINK(...)` recorded in an audit field would execute on export
    // open. Defense per OWASP "CSV Injection": prefix such cells with a
    // single quote, which is the only mitigation that is honored safely by
    // both Excel and Google Sheets (a leading apostrophe is rendered as
    // literal text and is not itself displayed). The quote is applied
    // BEFORE RFC 4180 quoting so commas/quotes/newlines still escape
    // correctly on top of it.
    const FORMULA_CHARS = /^[=+\-@\t\r]/;
    const escape = (v: unknown) => {
      if (v === null || v === undefined) return "";
      let s = String(v);
      if (FORMULA_CHARS.test(s)) {
        s = `'${s}`;
      }
      if (s.includes(",") || s.includes('"') || s.includes("\n")) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };

    const header =
      "id,userId,username,action,resource,resourceId,result,ip,createdAt";
    const lines = rows.map((r) =>
      [
        r.id,
        r.userId ?? "",
        r.username ?? "",
        r.action,
        r.resource ?? "",
        r.resourceId ?? "",
        r.result ?? "",
        r.ip ?? "",
        r.createdAt?.toISOString() ?? "",
      ]
        .map(escape)
        .join(","),
    );
    // A-9: 达到行上限时在导出末尾追加注释行——「no pagination cap」的承诺
    // 以「有痕截断」兑现：打开 CSV 的运维能看见截断发生，而不是把 10 000 行
    // 误当全量。`#` 前缀不在 S8 公式字符集内，表格软件按文本/注释处理。
    const truncatedMarker =
      rows.length >= AUDIT_EXPORT_ROW_CAP
        ? [`# truncated at ${AUDIT_EXPORT_ROW_CAP} rows`]
        : [];
    return [header, ...lines, ...truncatedMarker].join("\n");
  }

  async findAll(
    options: AuditFilterOptions & {
      page?: number;
      pageSize?: number;
      /**
       * §2.1：**可选**不透明游标。语义与 task 域三个端点逐条一致：
       * 省略 → OFFSET 分支（响应**逐字节不变**，连 `nextCursor` 这个键都不出现）；
       * 传入（含空串，表示 keyset 起点）→ keyset 分支并**追加** `nextCursor`。
       */
      cursor?: string;
    },
  ): Promise<{ data: AuditLog[]; total: number; nextCursor?: string | null }> {
    // §2.1：不带 cursor 时下面一行都不执行，旧路径**逐字节不变**。
    if (options.cursor !== undefined && options.cursor !== null) {
      return this.findAllByKeyset(options, options.cursor);
    }

    const { page, pageSize } = options;
    const qb = this.repo
      .createQueryBuilder("log")
      // A-8: createdAt 同值碰撞（同事务批量写）下仅按时间排序会让翻页重复/
      // 丢行——补 id 次级键保证确定性全序（exportCsv 同改）。
      .orderBy("log.createdAt", "DESC")
      .addOrderBy("log.id", "DESC");

    // 过滤条件：与 exportCsv / keyset 分支**共用同一份**装配（见 applyAuditFilters）。
    this.applyAuditFilters(qb, options);

    // PAGINATION-BOUNDS: DTO 的 @Min/@Max 只守 HTTP 入口；内部调用方
    // （agent 工具 list_audit_logs 直调本方法、脚本等）不受 class-validator
    // 约束。口径统一在 pagination-bounds.util（page 1..10000 / pageSize 1..100，
    // 非有限数视同未传）。
    const safePage = clampPage(page);
    const safePageSize = clampPageSize(pageSize);

    // R6：COUNT 与页查询**并行**（改造前 `getManyAndCount()` 是串行的）。
    //
    // typeorm 1.1.3 的 `getManyAndCount()`（SelectQueryBuilder.js:919-949）先
    // `await executeEntitiesAndRawResults()` 取实体，**再** `await
    // executeCountQuery()`——两次往返排成一条链。带 action/username 过滤时两边
    // 都是 Seq Scan（见 applyAuditFilters），于是每页的墙钟 = 页扫描 + COUNT 扫描
    // 相加；而两者互不依赖，没有任何理由串行。
    //
    // 关键在**clone 的时机**：`countQb` 必须在 `skip/take` 之前取。
    //   · 正确性：`countQb` 只带 WHERE（过滤器），没有分页 ⇒ `getCount()` 算的是
    //     **同过滤条件下的真实总数**，与旧 `getManyAndCount` 的 total 同值同量纲。
    //     （即便 clone 放在 skip/take 之后，typeorm 的 `executeCountQuery` 也会
    //     剥掉 offset/limit/skip/take——但那样 correction 就依赖 typeorm 内部
    //     实现细节，此处不依赖。）
    //   · 安全性：`getCount()` 会写 `this.expressionMap.queryEntity`，与并发的
    //     `getMany()` 抢**同一个**可变对象（下面 keyset 分支的老注释担心的正是
    //     这个）；`clone()` 给出独立的 expressionMap，两条并发查询互不踩。
    const countQb = qb.clone();
    const [data, total] = await Promise.all([
      qb
        .skip((safePage - 1) * safePageSize)
        .take(safePageSize)
        .getMany(),
      countQb.getCount(),
    ]);
    return { data, total };
  }

  /**
   * R67-A1：GET /audit/actions 的数据源——**去重后的 action 列表**。
   *
   * 解决的问题不是"能不能筛"，而是"**筛得到吗**"：审计动作已有 61 个（19 个域），
   * 页面上的 action 过滤器长期是自由文本输入框，用户必须**先知道**动作名（还得分
   * 大小写/点号写法）才能筛。能筛，但只有把名字背下来的管理员能用。
   *
   * ## 为什么是 DB 侧 DISTINCT，而不是把行拉回来再 new Set()
   *
   * audit_logs 是**只增表**（180 天 retention 之外不删），量级与部署时长成正比。
   * 取 distinct 的朴素写法（find 全表 → Set）会把整张表连同 jsonb 的 detail 列搬进
   * 内存，只为了取几十个字符串——既是 O(表) 内存，也是把 DB 往网络里倒灌。
   * 故 DISTINCT 与 ORDER BY **都下推到 SQL**，返回值只有"动作种数"那么几行。
   *
   * ## 成本与索引现状（先查实体/迁移，不靠猜）
   *
   * 本表**已有** action 索引，本端点无需新迁移：
   *   · idx_audit_logs_action（单列 action，迁移 1717473142683-AddPerformanceIndexes）；
   *   · idx_audit_logs_action_created_at（action + createdAt 复合索引，迁移
   *     1790000000022，为「按 action 过滤 + createdAt DESC 排序」而建，见实体 @Index）。
   *
   * 所以 SELECT DISTINCT action FROM audit_logs ORDER BY action 可以走
   * **index-only scan**（只读索引页、不回表），再对已按 action 排好序的索引输出做
   * Unique/Group：成本约 O(action 索引大小)，与表行宽（detail jsonb、ip 等）无关；
   * 排序也由索引顺序免费获得，不需要额外 Sort 节点。
   *
   * 但仍要正视：它**是**一次全索引扫描，不是 O(1)。故本方法只被 GET /audit/actions
   * 消费（页面首屏一次），**绝不**进列表查询路径；若要再压成本，正确方向是给该端点
   * 加短 TTL 缓存（动作集合变化极慢），而不是把它塞进 findAll。
   *
   * ## 顺序与形状
   *
   * 按 action 字母序返回（下拉直接照序渲染，前端不用再排）；非字符串/空串行被丢弃
   * ——action 列在实体上是 NOT NULL，但历史数据与手工修库不能假设干净，一个 null
   * 混进下拉会让前端选项渲染直接崩掉。响应形状见 AuditActionsDto（{ actions }）。
   */
  async listDistinctActions(): Promise<string[]> {
    const rows = await this.repo
      .createQueryBuilder("log")
      .select("log.action", "action")
      // DISTINCT 下推（PG: SELECT DISTINCT）——不是 JS 侧去重，见方法头注。
      .distinct(true)
      // 排序键与 select 列同源：PG 对 SELECT DISTINCT 要求 ORDER BY 表达式出现在
      // select 列表里，而 log.action 正是被 select 的那一列，故合法。
      .orderBy("log.action", "ASC")
      .getRawMany<{ action: string | null }>();

    return rows
      .map((row) => row.action)
      .filter(
        (action): action is string =>
          typeof action === "string" && action.length > 0,
      );
  }

  /**
   * R302：某会话内「撤销会话级免审授权」的审计记录（长期事实源，按时间倒序）。
   *
   * 背景：撤销历史此前只能靠「按键回读 `/audit`」（action 过滤后再在结果里
   * 筛 sessionId）。事实源是 append-only 的 `audit_logs`，**不依赖**
   * `agent_approvals` 行的保留期——审批单终态行被清理 / 收敛后，撤销留痕仍在。
   *
   * ## 谓词与部分表达式索引的配对（迁移 1790000000219）
   *
   *   · `action = :action AND resource = :resource` 先钉住「撤销审计行」这一小
   *     子集；部分索引 `WHERE action = 'agent.session_grant.revoke'` 把非撤销行
   *     排除在索引体量之外；
   *   · `detail->>'sessionId' = :sessionId` 用 jsonb 表达式提取列匹配（`Raw`
   *     算子，`sessionId` 走绑定参数，不拼进 SQL 字面量）。索引定义
   *     `ON ((detail->>'sessionId'))` 的表达式列与本谓词**逐字对齐**（同一
   *     jsonb `->>'sessionId'` 提取路径、等值操作符），PG 才能走索引定位，而不是
   *     逐行解码 `detail` jsonb。谓词表达式或操作符一旦与索引定义漂移，索引会
   *     静默失效（退化成 Seq Scan），改动两侧必须一起改。
   *
   * ## 为什么不用 GIN
   *
   * 本例是等值前缀（sessionId 精确匹配）+ 时间排序，不是包含查询（`@>`）或模糊
   * 检索；btree 表达式索引一次定位、配合 `createdAt DESC` 序扫描，体量与写入
   * 维护成本都比 GIN 低。GIN 更适合 `detail` 任意键 containment / trigram 检索
   * （先例：迁移 1790000000203 的 username trigram），本场景用不上。
   *
   * ## 为什么用 `repo.find({ ... })` 而不是链式 QueryBuilder（防回归）
   *
   * 既有守卫 `audit-action-labels` 规则②：任何 callee 文本含 `/audit/i` 的调用，
   * 会收集其全部字符串字面量实参，再按 action 码正则过滤。QueryBuilder 链式
   * 表达式（`.createQueryBuilder("audit_logs").orderBy("log.createdAt", ...)`）
   * 整条链在 `getText()` 里同现，`"log.createdAt"` / `"log.id"` 这类列名字面量
   * 会被守卫误判成 action 码而红。`repo.find({ where, order, take })` 是纯对象
   * 传参，链文本里不再出现 `x.y` 列名字面量，避开该误判。**不要**把本方法改回
   * 含 `audit` 字样的链式 QueryBuilder。
   *
   * `limit` 钳制到 1..50：非法 / 越界安全回落（`<1` → 1，`>50` → 50，
   * NaN / 非有限数 → 20），不向调用方抛 400——沿用本仓「非法深链安全回落」契约。
   */
  async listAgentSessionGrantRevocations(
    sessionId: string,
    limit?: number,
  ): Promise<AuditLog[]> {
    const safeLimit = clampAgentGrantRevocationLimit(limit);
    return this.repo.find({
      where: {
        action: AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
        resource: AGENT_SESSION_GRANT_AUDIT_RESOURCE,
        detail: Raw((alias) => `${alias} ->> 'sessionId' = :sessionId`, {
          sessionId,
        }),
      },
      order: { createdAt: "DESC", id: "DESC" },
      take: safeLimit,
    });
  }

  /**
   * §2.1（推广到 `GET /audit`）keyset 分支：`(createdAt, id)` 行值比较翻页。
   *
   * ## 为什么与 task 域三个端点用**完全一样**的谓词
   *
   * 唯一差别是 `audit_logs.id` 的类型。已实测（真 PG，`information_schema`）：
   *
   *     audit_logs."createdAt"        timestamp without time zone, precision 6
   *     audit_logs.id                 integer（`nextval('audit_logs_id_seq')`）
   *
   * 时间列与 `task_executions."createdAt"` **逐字段相同**（都是微秒精度），故那套
   * "毫秒半开区间会漏行"的论证对本表逐字成立；唯一需要换的是 id 的判据
   * （`decodeNumericKeysetCursor`，见其注释）。
   *
   * 实测佐证（本机 autoflow_test，同毫秒 4 行、id 与微秒**反序**、取 id=3 那一行
   * 做游标）：
   *   行值比较 `(createdAt, id) < (SELECT c."createdAt", c.id ...)` → `[4]` ✅
   *   毫秒半开区间                                                → `[1, 2]` ❌
   * 即半开区间既**漏掉** 4（时间上在游标之后，但 id 4 > 3 被判"不满足"），又
   * **返回了** 1、2（游标之前的行，翻页原地打转）。构造见
   * `audit-keyset-pagination.spec.ts` 的"id 与微秒反序"用例。
   *
   * ## 与 OFFSET 分支唯一的有意差异
   *
   * `pageSize` **不**在这里再 `Math.min(…, 100)` 一次：`applyAuditFilters` 不含
   * 分页，`safePageSize` 是 OFFSET 分支的局部量。这里改用同一套上限（见下），
   * 保证两条路径对 `pageSize=9999` 给出同样大的页。
   *
   * ## 索引现状（db-2 残差**已补**：迁移 1790000000082）
   *
   * keyset 的谓词是 `(createdAt, id) < (…)` + `ORDER BY createdAt DESC, id DESC`。
   * `audit_logs` 上**已有**与排序**同形**的 `(createdAt, id)` 复合索引：
   *   · `idx_audit_logs_created_at_id`（`("createdAt" DESC, "id" DESC)`，迁移
   *     1790000000082，实体同名 `@Index` 声明；先例是 task 域的
   *     `idx_tasks_created_at_id`，迁移 1790000000075）。
   *
   * 于是本方法与 OFFSET 分支（`findAll`）/ `exportCsv` 的**双键排序同形**：三处都是
   * `createdAt DESC, id DESC`，ORDER BY 直接由索引序满足（无 Sort 节点），
   * `(createdAt, id) < (…)` 的游标谓词退化成索引上的一个位置——一次 index scan
   * 就落在续页起点，**同刻多行也不再逐行回表过滤**（旧单列索引时代的最后一点
   * 成本）。注意 DESC 双键是必需的：`id` 作为并列决胜键必须与首列同向，否则
   * 元组比较无法用同一索引序满足。
   *
   * 仍未收敛（不在本轮，属索引/存储优化而非正确性）：
   *   · `idx_audit_logs_created_at`（单列 createdAt，迁移 1717473142683）已被上面的
   *     复合索引前缀覆盖，可择机在独立迁移里 DROP（本轮只加不删，避免同批混入破坏性
   *     DDL）；
   *   · `idx_audit_logs_action_created_at`（action + createdAt，迁移 1790000000022）
   *     仍只在按 action 过滤时才可能被选中，保留不动。
   */
  private async findAllByKeyset(
    options: AuditFilterOptions & { pageSize?: number },
    rawCursor: string,
  ): Promise<{ data: AuditLog[]; total: number; nextCursor: string | null }> {
    // 空串 = 调用方显式声明的 keyset 起点（与 task 域三端点同款约定）；
    // 非空则必须是合法游标，否则 400 —— 绝不降级到 OFFSET 分支（那会造成
    // "带着坏游标反复拿回第 1 页、每次都是 200"的翻页死循环）。
    const cursor =
      rawCursor === "" ? null : decodeNumericKeysetCursor(rawCursor);

    // PAGINATION-BOUNDS: 同 OFFSET 分支——keyset 只消费 pageSize，仍要钳
    // 下界/NaN（负数 LIMIT 会被 PG 拒绝），上限与 OFFSET 分支共用同一 util（100）。
    const safePageSize = clampPageSize(options.pageSize);

    const qb = this.repo
      .createQueryBuilder("log")
      // 排序键与游标元组必须同源（createdAt DESC, id DESC），否则"继续"的
      // 起点与结果集排序不符，翻页会漏/重。
      .orderBy("log.createdAt", "DESC")
      .addOrderBy("log.id", "DESC");

    // 过滤条件：与 OFFSET / exportCsv 共用同一份装配（单份真值源，杜绝漂移）。
    this.applyAuditFilters(qb, options);

    // total 必须在**加游标谓词之前**取。
    //
    // typeorm 1.1.3 的 `getCount()` → `executeCountQuery()` 做的是
    // `this.clone().orderBy().groupBy().offset(undefined).limit(undefined)
    // .skip(undefined).take(undefined)`——**只剥分页，WHERE 全部保留**
    // （node_modules/typeorm/query-builder/SelectQueryBuilder.js:1863-1874）。
    // 故"先 andWhere(游标) 再 getCount"算出来的是**剩余条数**：它随翻页单调
    // 递减，与 OFFSET 分支的 total（真实总数）不是一个量纲，调用方拿它算
    // totalPages / 显示「共 N 条」会每翻一页少一截。
    //
    // 本方法此前正是那种写法，且注释反着写（声称"不含游标下界"）；单测里
    // getCount 桩恒按"无游标条件"返回，缺陷于是被 mock 掩盖——mock 比生产
    // "更正确"，正是 ADR-008 记过的坑。`task.service.findAllByKeyset` 早前修过
    // 同一个坑（其注释点名了这个 mock 陷阱），此处与之对齐。
    //
    // R6：满足"在游标之前"的手段从"先跑一次 COUNT"换成 **clone 快照**——
    // 快照里只有过滤器、没有游标谓词，于是 total 仍是真实总数，而 COUNT 与页
    // 查询可以**并行**（改造前是 count → 页 的串行链，每页墙钟 = 两次扫描相加）。
    // 快照也顺手解决了下面老注释担心的"同一个 qb 并发不安全"：`getCount()` 会
    // 写 `expressionMap.queryEntity`，但写的是快照自己的 expressionMap。
    const countQb = qb.clone();

    if (cursor) {
      // 元组游标——**行值比较**，游标那一行的精确 (createdAt, id) 由子查询按
      // 主键从库里取回（含微秒）。论证见 task.service.getExecutionsByKeyset 头注；
      // 本表的实测结论见本方法头注。
      //
      // 子查询里的 `$1` 是**字符串**，由 PG 按 `integer` 解析（`'42'::integer`
      // 合法）；这是刻意的——载荷保持字符串可容纳超过 2^53 的序列值而不丢精度
      // （见 decodeNumericKeysetCursor）。
      //
      // 游标行被并发删除时：子查询无行 → 行值比较得 NULL → WHERE 为假 → 本页为
      // 空（调用方看到 `nextCursor: null` 即视为翻完）。这是**安全地提前结束**，
      // 不会错行/重复。审计日志虽为 append-only，但 180 天 retention 会真删行。
      qb.andWhere(
        `(log."createdAt", log.id) < (
           SELECT c."createdAt", c.id FROM audit_logs c WHERE c.id = :cursorId
         )`,
        { cursorId: cursor.id },
      );
    }

    // 多取一行：用"有没有第 N+1 行"判断 hasMore，避免额外的 exists 查询。
    qb.take(safePageSize + 1);

    // R6：COUNT 与页查询**并行**（两次查询互不依赖）。
    //
    // 不再像改造前那样"顺序执行（不 Promise.all 同一个 qb）"——那时候的顾虑是
    // getCount 会改写 expressionMap.queryEntity、与并发的 getMany 抢同一个可变
    // 对象；`countQb` 是**独立快照**，共享的可变状态已经不存在。两条查询各用各的
    // 连接（pg 池默认 10），峰值并发 2。
    //
    // 一致性面（与改造前**相同**，不是新引入的）：两条语句不在同一事务/快照里，
    // 并发的 insert 可能让 total 与当页差一行；旧 `getManyAndCount` 同样是两条
    // 独立语句、同样没有事务包裹。审计表 append-only，这个漂移窗口与之前一致。
    const [rows, total] = await Promise.all([qb.getMany(), countQb.getCount()]);

    const hasMore = rows.length > safePageSize;
    const data = hasMore ? rows.slice(0, safePageSize) : rows;
    return {
      data,
      total,
      // 还有下一页 → 用本页最后一行编游标；否则显式 null（末页标记）。
      // 注意 `null` 与"键不出现"是两种语义：keyset 分支的末页必须**出现**该键。
      nextCursor: hasMore ? nextNumericKeysetCursor(data) : null,
    };
  }

  /**
   * 审计域过滤条件的**唯一真值源**：`findAll`（OFFSET）、`findAllByKeyset`、
   * `exportCsv` 三条路径全部经此装配。
   *
   * ## 为什么必须收成一份（本轮发现的真实漂移源）
   *
   * 改造前的形态是**两处各写一份**：
   *   · `findAll` 内联 action / resource / resourceId / userId 四条谓词；
   *   · `exportCsv` 内联**同样四条**（逐字复制，注释都跟着抄）；
   *   · 另有一个 `applyExtraFilters` 只装 username / startTime / endTime / result。
   *
   * 也就是说"R4 P1-2 两条路径同一过滤集"这条承诺，实际只有**后四条**真的共用
   * 一份实现，前四条靠两段复制粘贴维持一致。这不会立刻出错，但它让"改一处忘
   * 另一处"变成纯靠自觉——例如给 action 的 LIKE 转义再多转一个字符，或给
   * resourceId 的长度上限从 100 调到 80，只要漏改一侧，**列表与 CSV 会静默
   * 返回不同的行集**，而两边都不报错。这正是 `GET /tasks/executions/all` 那边
   * `applyAllExecutionsFilters` 已经收口掉的同一个问题。
   *
   * 收口后，"两条路径发出同一组谓词"成为可断言的事实：spec 里对同一组过滤参数
   * 分别走 findAll / exportCsv / keyset，逐条比对 `andWhere` 的 `(sql, params)`
   * 序列。
   *
   * ## 安全
   *
   * 全部值都是**绑定参数**（`andWhere(sql, { … })`），从不拼进 SQL 文本；
   * LIKE 元字符经 `escapeLikePattern` 转义；超长 needle 在绑定前截断。
   */
  private applyAuditFilters(
    qb: import("typeorm").SelectQueryBuilder<AuditLog>,
    options: AuditFilterOptions,
  ): void {
    const { action, resource, resourceId, userId } = options;

    // 时间窗一致性闸：startTime <= endTime（闭区间，与 artifacts.listArtifactRows
    // 同款 400 语义）。修复前 startTime>endTime 会生成 `createdAt >= late AND
    // createdAt <= early` 这种永假谓词，findAll / exportCsv / findAllByKeyset 三条
    // 路径全部**静默返回空结果**，用户会误以为「这个时间段没有审计日志」。
    // 这里在三条路径共用的唯一装配点 fail-closed，错误可见且不查库。
    // 比较口径与下游一致：ISO 8601 串解析成 UTC 瞬时再比毫秒数；非法串由 DTO 的
    // @IsCalendarDate 拦截，这里不额外扩大语义（Invalid Date 不参与比较）。
    if (options.startTime && options.endTime) {
      const fromMs = new Date(options.startTime).getTime();
      const toMs = new Date(options.endTime).getTime();
      if (!Number.isNaN(fromMs) && !Number.isNaN(toMs) && fromMs > toMs) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "startTime 不能晚于 endTime",
        });
      }
    }

    // ── action：等值快路径（R6）────────────────────────────────────────────
    //
    // 值域是**有限枚举**：`GET /audit/actions`（本文件 listDistinctActions，
    // 库里去重后几十个动作）就是审计页下拉的数据源，UI 提交的是**精确动作名**。
    // 改造前这里无条件下发 `ILIKE '%x%'`，代价是：
    //
    //   · 前导通配 `%` 让 **btree 完全不可用**——`idx_audit_logs_action`
    //     （迁移 1717473142683）与 `idx_audit_logs_action_created_at`
    //     （迁移 1790000000022，正是为「action 过滤 + createdAt DESC 排序」
    //     而建的复合索引）都只能退化成 Seq Scan；而本表最宽的 `detail` jsonb
    //     每次 seq scan 都要回表解码，行数又随部署时长线性增长（append-only +
    //     180 天保留）。无过滤时 `(createdAt,id)` 索引仍然好用，所以这是
    //     **筛选路径专属**成本——恰恰是审计页的主要用法。
    //   · `action` 是 NOT NULL 的点分标识（`task.trigger`），子串语义对下拉
    //     选值没有增量：用户选 `auth.login` 时并不期待 `auth.login` 之外的行
    //     混进来。
    //
    // 故：**等值** → `log.action = :action`。等值能用 btree 是因为比较有确定
    // 的左边界（索引键唯一可比）：`= `退化成一次索引定位，配合
    // `action+createdAt` 复合索引还能同时满足 `ORDER BY createdAt DESC`，无
    // Sort 节点。而**模糊**用不了：LIKE/ILIKE 只有在模式串**没有前导通配**
    // （`x%`）时才能被 btree 当范围扫描用；`%x%` 的前缀不可知 ⇒ 没有可定位
    // 的左边界 ⇒ 等值/前缀定位能力全部失效，只能逐行求值。这类查询需要
    // trigram（`gin (action gin_trgm_ops)`，先例见迁移 1790000000201 给
    // `tasks.name` 建的那条）；**本列没有 trigram 索引**，所以模糊路径现在就
    // 是 Seq Scan。它被收进**显式的** `actionLike`：保留"子串检索"这条能力
    // （审计页的自由文本输入需要它），但不再让每一个下拉选值都替它付账。
    //
    // 截断/trim 与改造前一致：等值也截到 100 字符（防 DoS——超长 query
    // string 不该整段进 PG 的比较），`trim` 保持"多打了尾随空格仍能筛到"。
    const exactAction = action?.trim().slice(0, 100);
    const fuzzyAction = options.actionLike?.trim().slice(0, 100);
    if (fuzzyAction) {
      // 显式模糊：API-09 的转义规矩照旧（`%`/`_` 按字面量），与 username 同款。
      qb.andWhere("log.action ILIKE :actionLike", {
        actionLike: `%${escapeLikePattern(fuzzyAction)}%`,
      });
    } else if (exactAction) {
      qb.andWhere("log.action = :action", { action: exactAction });
    }

    if (resource) qb.andWhere("log.resource = :resource", { resource });

    // AUTH-05: (resource, resourceId) 成对过滤。resourceId 走**精确匹配**
    // （值是 opaque uuid/整数 id，部分匹配只会带来意外命中）；DTO 字段是普通
    // 字符串，但绑定前仍截断到 100 字符，避免超长 query string 直达 PG。
    if (resourceId) {
      qb.andWhere("log.resourceId = :resourceId", {
        resourceId: resourceId.slice(0, 100),
      });
    }

    if (userId) qb.andWhere("log.userId = :userId", { userId });

    // result 筛选（success/failure）：IsIn 白名单在 DTO 层兜住非法值。
    if (options.result) {
      qb.andWhere("log.result = :result", { result: options.result });
    }
    if (options.username) {
      // API-09：转义 LIKE 元字符，使 `_` / `%` 按字面量匹配（见
      // escapeLikePattern 的注释——未转义时搜 `zhang_san` 会命中 `zhangXsan`）。
      //
      // R6：用户名**没有枚举端点**（不像 action 有 `GET /audit/actions`），
      // 而审计页的 operator 框是自由文本、语义就是"子串找人"
      // （`apps/admin-web/src/pages/audit/index.tsx` 的 Input → `username`），
      // 故这里**保持 ILIKE '%…%'**：把子串语义换成等值等于让这个框只能输全名。
      //
      // 索引现状：`username` 上的 `gin ("username" gin_trgm_ops)` 由迁移
      // 1790000000203 建立（形态照 1790000000201 的 `tasks.name` trigram：
      // `CREATE EXTENSION IF NOT EXISTS pg_trgm` + CONCURRENTLY +
      // `transaction = false`）。`ILIKE '%…%'` 在模式串含 **≥3 个字符**时可
      // 被 pg_trgm 抽出完整 trigram，走 Bitmap Index Scan；**<3 字符**（如
      // `%ab%`）抽不出完整 trigram，仍会全表 Seq Scan —— 属预期，不是索引
      // 失效。`usernamePrefix`（`LIKE 'x%'`）仍不加：前端没有"前缀搜索"这个
      // 交互（只有一个自由文本 Input），加一个没人调用的参数只会变成又一条
      // 无断言的死路径；若将来前端加"以…开头"开关，再随该交互一起加。
      qb.andWhere("log.username ILIKE :username", {
        username: `%${escapeLikePattern(options.username.slice(0, 100))}%`,
      });
    }
    if (options.startTime) {
      qb.andWhere("log.createdAt >= :startTime", {
        startTime: new Date(options.startTime),
      });
    }
    if (options.endTime) {
      qb.andWhere("log.createdAt <= :endTime", {
        endTime: new Date(options.endTime),
      });
    }
  }

  /**
   * W11-4（参考库候选 #7）：单资源审计读面的**逐资源归属校验**。
   *
   * 部门/项目负责人此前无法查本部门/本任务的轨迹，因为 `GET /audit` 全局列表
   * ADMIN 专属。本方法在不放宽全局列表的前提下，把读权限收敛到「对该资源可见
   * 即可读」：
   *
   *   · `task` / `task_execution` → `tasks.ownerUserId`（execution 先经
   *     `task_executions.taskId` 反查 task），仅 owner 或全局 ADMIN；
   *   · `project` / `project_member` → `project_members` 中 role=admin/owner，
   *     或全局 ADMIN；
   *   · `employee` / `employee_grant` / `employee_grant_request` →
   *     `employee_grant` 中存在 `(userId=当前用户, status='active')` 行，
   *     或全局 ADMIN；
   *   · 其它 resource → 仅全局 ADMIN（fail-closed，不猜归属）。
   *
   * 安全口径：无权与不存在**同形**（统一 403 + 固定文案，不带资源 id、
   * 不区分"无归属"与"查无此行"），不泄露资源存在性。所有查询条件均为
   * 绑定参数，resource / resourceId 在进入本方法前已由白名单校验。
   * 本方法只查归属表，**不写、不删审计表**。
   */
  async assertCanReadResourceAudit(
    user: AuthUser,
    resource: string,
    resourceId: string,
  ): Promise<void> {
    const deny = (): never => {
      throw new AppError(ErrorCode.AUDIT_RESOURCE_FORBIDDEN);
    };
    if (user?.role === UserRole.ADMIN) return;
    if (!user || !Number.isInteger(user.id) || user.id <= 0) deny();
    if (!AUDIT_OWNED_RESOURCES.includes(resource)) deny();
    if (!AUDIT_RESOURCE_ID_PATTERN.test(resourceId)) deny();

    if (resource === "task" || resource === "task_execution") {
      if (!this.taskRepo) deny();
      let taskId = resourceId;
      if (resource === "task_execution") {
        if (!this.executionRepo) deny();
        const execution = await this.executionRepo.findOne({
          where: { id: resourceId },
          select: { taskId: true },
        });
        if (!execution) deny();
        taskId = execution.taskId;
      }
      const task = await this.taskRepo.findOne({
        where: { id: taskId },
        select: { ownerUserId: true },
      });
      if (!task || task.ownerUserId !== user.id) deny();
      return;
    }

    if (resource === "project" || resource === "project_member") {
      if (!this.projectMemberRepo) deny();
      const member = await this.projectMemberRepo.findOne({
        where: { projectId: resourceId, userId: user.id },
        select: { role: true },
      });
      // ProjectRole 值域是 viewer/editor/admin；role 列在库里为 varchar(16)，
      // 脏数据可能为 "owner"，故非类型收窄比较只放行 admin/owner。
      const role: string = member?.role;
      if (!member || (role !== "admin" && role !== "owner")) deny();
      return;
    }

    // employee / employee_grant / employee_grant_request
    if (!this.employeeGrantRepo) deny();
    const grant = await this.employeeGrantRepo.findOne({
      where: { userId: user.id, status: "active" },
      select: { id: true },
    });
    if (!grant) deny();
  }

  /**
   * W11-4（参考库候选 #7）：按 `(resource, resourceId)` 精确过滤的受控审计只读面。
   *
   * 与 `findAll` 共用 `applyAuditFilters` 与 `clampPage*`；只读取 append-only
   * `audit_logs` 表（createQueryBuilder + getMany/getCount），无写/删。
   * 归属校验由 `assertCanReadResourceAudit` 在完成，调用方（控制器）必须先调用。
   * 响应信封与 `GET /audit` 一致（`{ data, total }` / `AuditLogListDto`），
   * 不带 `cursor` / `nextCursor`（有意收口，避免受控读面再开 keyset 分支）。
   */
  async findByResource(
    resource: string,
    resourceId: string,
    options: AuditFilterOptions & { page?: number; pageSize?: number },
  ): Promise<{ data: AuditLog[]; total: number }> {
    const qb = this.repo
      .createQueryBuilder("log")
      .orderBy("log.createdAt", "DESC")
      .addOrderBy("log.id", "DESC");
    this.applyAuditFilters(qb, {
      ...options,
      resource,
      resourceId,
    });

    const safePage = clampPage(options.page);
    const safePageSize = clampPageSize(options.pageSize);
    const countQb = qb.clone();
    const [data, total] = await Promise.all([
      qb
        .skip((safePage - 1) * safePageSize)
        .take(safePageSize)
        .getMany(),
      countQb.getCount(),
    ]);
    return { data, total };
  }
}
