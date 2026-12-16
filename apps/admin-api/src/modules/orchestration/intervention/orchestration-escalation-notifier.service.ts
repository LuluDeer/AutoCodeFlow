/**
 * P4-E · 升级待处置的**通知接线** —— 把 `escalationPendingNotification` 的既有载荷
 * 真正发出去（本批之前它只是一个没人调用的装配点）。
 *
 * ## 为什么是这一层，不是第二套总线
 *
 * 渠道配置、逐渠道失败隔离、出站脱敏、静默规则全在既有 `notification` 模块里
 * （`NotificationService.sendAll` 内部已做 sanitize + 模板渲染 + 逐渠道 fail-open）。
 * 本服务只是**编排侧的投递入口**：注入 `NotificationService`，不新增渠道、不新增
 * 配置表、不新增队列。（自造总线的代价是第二份渠道配置、第二套静默规则、第二个限流。）
 *
 * ## 去重事实源：`orchestration_node_run.result` 上的两个键（零迁移）
 *
 * DDL 冻结在本批（orchestration 迁移止于 246），所以「同一 node_run + 同一 attempt
 * 只发一次」不能靠新增列/表，也不能靠进程内 Set（多实例、重启即失效）。事实写在
 * 被升级的那一行上：
 *
 *   · `result.escalationNotifiedAttempt` = 已通知的 attempt（判据）
 *   · `result.escalationNotifiedAt`      = 通知占位时刻（诊断用）
 *
 * 判据是**条件写**（`WHERE result->>'escalationNotifiedAttempt' <> attempt`）：
 * 并发两个调用只有一个 affected=1，输家 0 行 ⇒ 不发。所以语义是 at-most-once
 * 而不是「尽力而为」：先占位再投递，投递失败也不会补发（见下）。
 *
 * ⚠️ 已知边界：`MergeDecisionTransportAdapter` 的升级写是 `result = $3::jsonb`
 * **整体覆盖**，同一 attempt 里「升级 → 处置恢复 → 再升级」会抹掉判据键，从而可能
 * 再发一次。改它属于另一个切片的写口径（本切片不碰），真实影响是「同一 attempt
 * 的第二次升级多一条通知」，不是漏发；若将来要彻底闭合，把判据换成 append-only 的
 * trace span 抢位（`ON CONFLICT (trace_id, span_id) DO NOTHING`）即可，对外契约不变。
 *
 * ## fail-open
 *
 * 升级本身是**主流程事实**（节点已经条件写成 escalated，span 也已经落库）。通知挂了
 * 绝不能把升级回滚、更不能让 sweep 整轮停摆：所有异常在此吞掉并 `warn`，返回
 * `"failed"`。调用点因此可以把它当成「无返回值的一行」来用。
 */

import { Injectable, Logger } from "@nestjs/common";
import { DataSource } from "typeorm";

import type { NotificationPayload } from "../../notification/channels/base.channel";
import {
  AlertLevel,
  NotificationService,
} from "../../notification/notification.service";
import { rowsOf } from "../join/orchestration-shared.util";
import {
  COUNT_PENDING_ESCALATIONS_SQL,
  type EscalationPendingRow,
  SELECT_PENDING_ESCALATIONS_SQL,
  escalationPendingNotification,
  isoTimestampOrNull,
  toEscalationPendingItem,
} from "./intervention-escalation.util";

/** 去重判据键：已通知的 attempt（写在 `orchestration_node_run.result` 上）。 */
export const ESCALATION_NOTIFIED_ATTEMPT_KEY = "escalationNotifiedAttempt";

/** 占位时刻键（诊断用；不参与判据）。 */
export const ESCALATION_NOTIFIED_AT_KEY = "escalationNotifiedAt";

/**
 * 占位写：**条件写赢家**才允许发送。
 *
 * `COALESCE("result" ->> key, '')` 与 attempt 的文本比较，而不是
 * `(result->>key)::int`：`result` 是共享 jsonb，那个键一旦被写成非数字文本，
 * 强转会以 22007/22P02 把整条 SQL 打挂——「判据坏了就发不出去」比「判据坏了
 * 多发一次」更糟。`result` 用 `||` 合并，不覆盖既有的完成回写事实。
 */
export const CLAIM_ESCALATION_NOTIFY_SQL = `
  UPDATE "orchestration_node_run"
     SET "result" = COALESCE("result", '{}'::jsonb)
                    || jsonb_build_object(
                         '${ESCALATION_NOTIFIED_ATTEMPT_KEY}', $2::int,
                         '${ESCALATION_NOTIFIED_AT_KEY}', $3::text)
   WHERE "id" = $1::uuid
     AND COALESCE("result" ->> '${ESCALATION_NOTIFIED_ATTEMPT_KEY}', '')
         <> ($2::int)::text
   RETURNING "id"
`;

/** 升级发生的事实（调用点给得出什么就写什么；缺项由待处置视图补齐）。 */
export interface EscalationNotifyInput {
  nodeRunId: string;
  runId: string;
  attempt: number;
  slaAt?: string | Date | null;
  breachedAt?: string | Date | null;
}

/**
 * 投递结果：
 *  - `sent`      —— 本轮赢下占位并把载荷交给了 NotificationService
 *  - `duplicate` —— 同一 node_run + attempt 已经发过（占位条件写 0 行）
 *  - `silenced`  —— 命中静默规则：**不占位**，静默解除后仍可发
 *  - `skipped`   —— 入参不成立（没有可用主键/attempt），不发也不占位
 *  - `failed`    —— 占位或投递抛错（fail-open：只告警，不回滚升级）
 */
export type EscalationNotifyOutcome =
  "sent" | "duplicate" | "silenced" | "skipped" | "failed";

@Injectable()
export class OrchestrationEscalationNotifierService {
  private readonly logger = new Logger(
    OrchestrationEscalationNotifierService.name,
  );

  constructor(
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationService,
  ) {}

  /**
   * 一次升级 ⇒ 至多一条通知。
   *
   * 顺序即语义：**先判静默、再占位、最后投递**。
   * 静默在占位之前，是为了不把一个「被有意压掉」的通知记成已发；占位在投递之前，
   * 是为了让并发/重试只有一个赢家（at-most-once）。
   */
  async notifyEscalation(
    input: EscalationNotifyInput,
    now: Date = new Date(),
  ): Promise<EscalationNotifyOutcome> {
    const nodeRunId =
      typeof input?.nodeRunId === "string" ? input.nodeRunId : "";
    const attempt = Math.trunc(Number(input?.attempt));
    if (!nodeRunId || !Number.isFinite(attempt) || attempt <= 0) {
      this.logger.warn(
        `orchestration escalation notify skipped: invalid input attempt=${String(input?.attempt)}`,
      );
      return "skipped";
    }

    try {
      if (this.notifications.isSilenced(undefined, AlertLevel.WARNING)) {
        this.logger.log(
          `orchestration escalation notify silenced: nodeRun=${nodeRunId} attempt=${attempt}`,
        );
        return "silenced";
      }

      if (!(await this.claim(nodeRunId, attempt, now))) {
        return "duplicate";
      }

      const payload = await this.buildPayload(input, now);
      await this.notifications.sendAll(payload);
      this.logger.log(
        `orchestration escalation notified: nodeRun=${nodeRunId} attempt=${attempt}`,
      );
      return "sent";
    } catch (err: unknown) {
      this.logger.warn(
        `orchestration escalation notify failed (fail-open): nodeRun=${nodeRunId} ` +
          `attempt=${attempt}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return "failed";
    }
  }

  /** 占位条件写：true = 本轮赢下（此前没有为这个 attempt 发过）。 */
  private async claim(
    nodeRunId: string,
    attempt: number,
    now: Date,
  ): Promise<boolean> {
    const rows = rowsOf<{ id: string }>(
      await this.dataSource.query(CLAIM_ESCALATION_NOTIFY_SQL, [
        nodeRunId,
        attempt,
        now.toISOString(),
      ]),
    );
    return rows.length > 0;
  }

  /**
   * 载荷：复用 `escalationPendingNotification`（唯一装配点），数目与「最久未处置」
   * 取自与 `GET /orchestration/escalations/pending` **同一份 SQL**——通知里说的
   * 「几条待处置、最久多久」必须与页面一致，否则值班人会先去数页面再怀疑告警。
   *
   * 查不到（DB 抖动/视图查询失败）时降级为「本次这一条」：宁可少说数目，也不
   * 因为统计失败而漏掉一次升级。
   */
  private async buildPayload(
    input: EscalationNotifyInput,
    now: Date,
  ): Promise<NotificationPayload> {
    let pendingCount = 1;
    let oldest = {
      nodeRunId: input.nodeRunId,
      runId: input.runId,
      nodeKey: null as string | null,
      slaAt: isoTimestampOrNull(input.slaAt),
      breachedAt: isoTimestampOrNull(input.breachedAt),
      escalatedForMs: null as number | null,
    };

    try {
      const counted = rowsOf<{ total: number | string }>(
        await this.dataSource.query(COUNT_PENDING_ESCALATIONS_SQL, [null]),
      )[0];
      const total = Number(counted?.total);
      if (Number.isFinite(total) && total >= 1) pendingCount = total;

      const row = rowsOf<EscalationPendingRow>(
        await this.dataSource.query(SELECT_PENDING_ESCALATIONS_SQL, [
          null,
          1,
          0,
        ]),
      )[0];
      if (row) {
        const item = toEscalationPendingItem(row, now);
        oldest = {
          nodeRunId: item.nodeRunId,
          runId: item.runId,
          nodeKey: item.nodeKey,
          slaAt: item.slaAt,
          breachedAt: item.breachedAt,
          escalatedForMs: item.escalatedForMs,
        };
      }
    } catch (err: unknown) {
      this.logger.warn(
        `orchestration escalation pending facts unavailable, degrading to single-node payload: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return escalationPendingNotification({ pendingCount, oldest });
  }
}
