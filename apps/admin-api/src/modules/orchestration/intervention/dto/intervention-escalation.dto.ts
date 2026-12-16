import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from "class-validator";

import {
  InterventionBodyDto,
  type InterventionActor,
  type InterventionHandle,
} from "./intervention.dto";
import type { EscalationDispositionAction } from "../intervention-escalation.util";
import { ESCALATION_DISPOSITION_ACTIONS } from "../intervention-escalation.util";

/**
 * P4-E · 升级处置的 HTTP 入参/出参。
 *
 * 刻意与 `intervention.dto.ts` 分文件：那份是「六个动作共用」的统一形状（被 12 个
 * spec 钉住），升级处置有自己的 `action` 闭集与自己的响应字段（时长、违约时刻），
 * 混进去会让「这条 DTO 到底代表哪种写」再次变得不可判定。
 */

/** 处置入参：在通用干预入参上只多一个 `action`（词表见 `ESCALATION_DISPOSITION_ACTIONS`）。 */
export interface EscalationDispositionInput {
  runId?: string;
  nodeRunId?: string;
  action: EscalationDispositionAction;
  reason: string;
  idempotencyKey: string;
  actor: InterventionActor;
  /**
   * 旧 holder 的 fencing token：**可选**，但给了就强校验。
   * 校验口径与通用动作不同（见 `intervention-escalation.util.ts` 文件头）：
   * 不填 ⇒ 用租约行自己的 token 释放；填了且与 active 租约不匹配 ⇒ 409 零写入。
   */
  expectedFencingToken?: string | number | null;
}

/** 处置结果：通用句柄 + 升级特有的审计事实。 */
export interface EscalationDispositionHandle extends InterventionHandle {
  action: EscalationDispositionAction;
  /** 违约时刻（`result.slaBreachedAt`，缺失为 null）。 */
  breachedAt: string | null;
  /** 处置时已升级多久（毫秒；无法计算为 null）。 */
  escalatedForMs: number | null;
  /** 违约时刻列的原始值（`sla_at`；升级态按 DDL 恒非空）。 */
  slaAt: string | null;
  /** resume：条件重算后的分支归属（与通用 resume 同形状）。 */
  branches?: { resumed: string[]; skipped: string[] };
  /** resume：本次被放回 `queued` 的节点实例（恒为本节点）。 */
  resumedNodeRunIds?: string[];
  /** cancel：本次被取消的 fork 子树节点（不含已有终态）。 */
  cancelledBranches?: string[];
  /** cancel：成功释放的预算预留金额（十进制字符串，按行记）。 */
  releasedRu?: string[];
  /** cancel：同事务被写为 cancelled 的 agent_run 行 id。 */
  cancelledAgentRuns?: string[];
  /** cancel：事务真正提交后释放的 lease 行 id（含升级节点自身那条）。 */
  releasedLeaseIds?: string[];
  /** 处置幂等命中（同 key 重复提交只返回原行）。本切片恒为 false：重复 key 一律 409。 */
  idempotent: boolean;
}

/**
 * 待处置列表的查询参数。
 *
 * 不复用 `PageQueryDto` 而自己声明：本端点必须能按 `runId` 过滤（抽屉里「这个 run
 * 还有几条待处置」），且上限比通用列表更保守（100 条一次够用，值班人不会翻页）。
 */
export class EscalationPendingQueryDto {
  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 20;

  @ApiPropertyOptional({ default: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  page = 1;

  @ApiPropertyOptional({
    description: "按 run 过滤（UUID 形状；省略 = 全部 run）",
  })
  @IsOptional()
  @IsString()
  runId?: string;

  /**
   * 不透明的 keyset 游标（上一页响应的 `data.nextCursor`）。省略时走原有 OFFSET
   * 分页，响应与之前完全一致；传入时走 keyset 分支并追加 nextCursor。首次进入
   * keyset 模式传空值（?cursor=）。可与全部过滤器组合，非法游标返回 400
   * （VALIDATION_FAILED），不会静默退回第一页。
   */
  @ApiPropertyOptional({
    description:
      "不透明的 keyset 游标（上一页响应的 data.nextCursor）。省略时走原有 OFFSET 分页，响应与之前完全一致；传入时走 keyset 分支并追加 nextCursor。首次进入 keyset 模式传空值（?cursor=）。可与全部过滤器组合，非法游标返回 400（VALIDATION_FAILED），不会静默退回第一页。",
  })
  @IsOptional()
  @IsString()
  cursor?: string;
}

/** 待处置列表项（字段与 `toEscalationPendingItem` 一一对应）。 */
export class EscalationPendingItemDto {
  @ApiProperty() nodeRunId: string;
  @ApiProperty() runId: string;
  @ApiProperty() nodeId: string;
  @ApiProperty() state: string;
  @ApiProperty() attempt: number;
  @ApiProperty() dedupeKey: string;
  @ApiPropertyOptional({ nullable: true }) nodeKey: string | null;
  @ApiPropertyOptional({ nullable: true }) nodeType: string | null;
  @ApiProperty() runState: string;
  @ApiPropertyOptional({ nullable: true }) traceId: string | null;
  @ApiPropertyOptional({ nullable: true }) assignedEmployeeId: string | null;
  @ApiPropertyOptional({ nullable: true }) ownerUserId: number | null;
  @ApiPropertyOptional({
    nullable: true,
    description: "SLA 违约时刻（sla_at）",
  })
  slaAt: string | null;
  @ApiPropertyOptional({
    nullable: true,
    description: "升级发生时刻（result.slaBreachedAt）",
  })
  breachedAt: string | null;
  @ApiPropertyOptional({ nullable: true, description: "已升级时长（毫秒）" })
  escalatedForMs: number | null;
  @ApiProperty({
    enum: ESCALATION_DISPOSITION_ACTIONS,
    isArray: true,
    description: "允许的处置动作（既有六动作的子集，顺序固定）",
  })
  availableActions: EscalationDispositionAction[];
}

/**
 * 待处置列表信封。刻意与仓库其它列表的 `{data,total,page,pageSize}` 同形，
 * 前端因此能复用同一个 `asPage` 校验，而不是为这个端点再写一套形状判据。
 */
export class EscalationPendingPageDto {
  @ApiProperty({ type: [EscalationPendingItemDto] })
  data: EscalationPendingItemDto[];

  @ApiProperty({ description: "待处置总数（与列表同谓词，不是当前页条数）" })
  total: number;

  @ApiProperty() page: number;
  @ApiProperty() pageSize: number;

  /**
   * 仅当请求带 `cursor`（keyset 分支）时出现：字符串 = 下一页游标，`null` = 已到
   * 末页。不带 `cursor` 的 OFFSET 分支响应中**不出现**该键（契约逐字节不变）。
   */
  @ApiPropertyOptional({
    nullable: true,
    description:
      "keyset 分页的下一页游标；null = 已到末页。仅当请求带 cursor 参数时出现（此时走 keyset 分支）；不带 cursor 的请求走 OFFSET 分支，响应中不含该键。",
  })
  nextCursor?: string | null;
}

/**
 * 处置请求体：`reason`/`idempotencyKey` 沿用通用 DTO（同一条审计纪律），
 * 新加的动作字段用 `@IsIn` 钉住词表 —— 词表外取值 400，而不是让 service 猜。
 */
export class EscalationDispositionBodyDto extends InterventionBodyDto {
  @ApiProperty({
    enum: ESCALATION_DISPOSITION_ACTIONS,
    description:
      "处置动作（既有六动作的子集）：takeover=人接手 / cancel=强制收口 / resume=判定安全后恢复",
  })
  @IsIn(ESCALATION_DISPOSITION_ACTIONS as unknown as string[])
  action: EscalationDispositionAction;
}
