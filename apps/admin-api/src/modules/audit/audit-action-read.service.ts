import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, SelectQueryBuilder } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { clampPage } from "../../common/utils/pagination-bounds.util";
import {
  AuditAction,
  AuditActionDecision,
  AuditActionResultStatus,
} from "../employee/entities/audit-action.entity";
import {
  AUDIT_ACTION_PAGE_SIZE_DEFAULT,
  AUDIT_ACTION_PAGE_SIZE_MAX,
} from "./audit-action-read.constants";

/** `GET /audit-actions` 的过滤面（全部等值；时间为闭区间）。 */
export interface AuditActionFilterOptions {
  employeeId?: string;
  principalId?: string;
  capabilityId?: string;
  decision?: AuditActionDecision;
  reasonCode?: string;
  startTime?: string;
  endTime?: string;
}

export interface AuditActionListOptions extends AuditActionFilterOptions {
  page?: number;
  pageSize?: number;
}

/** 对外行形态：id 已转字符串，且**不含** args 原值 / approvalId。 */
export interface AuditActionListItem {
  id: string;
  employeeId: string;
  principalId: string;
  capabilityId: string;
  nodeId: string | null;
  threadId: string | null;
  argsHash: string;
  decision: AuditActionDecision;
  reasonCode: string | null;
  resultStatus: AuditActionResultStatus | null;
  createdAt: Date;
}

export interface PaginatedAuditActions {
  data: AuditActionListItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** 与 `pagination-bounds.util` 同款「非法值视同未传」语义，但上限是 200。 */
function clampAuditActionPageSize(raw: unknown): number {
  const base =
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.trunc(raw)
      : AUDIT_ACTION_PAGE_SIZE_DEFAULT;
  return Math.min(AUDIT_ACTION_PAGE_SIZE_MAX, Math.max(1, base));
}

/**
 * R285-D：`audit_action` 只读查询面（Phase 1 审计查询 API）。
 *
 * ## 为什么单独一个 ReadService，而不是塞进 `AuditService`
 *
 * `AuditService` 管的是 `audit_logs`（append-only + 180 天 retention + CSV 导出 +
 * keyset 游标），本服务管的是另一张表 `audit_action`（求值审计，bigserial 主键）。
 * 拆开可以避免给 `audit_logs` 的写路径/触发器语义引入任何改动，也避免两个不同
 * 分页口径（本端点默认 50 / 上限 200）互相污染。
 *
 * ## 查询形状
 *
 * - 排序恒为 `created_at DESC, id DESC`：`created_at` 同值（同事务批量求值）时
 *   以 id 决胜，保证翻页确定性全序；三列过滤分别命中迁移 212 的三条
 *   `(维度列, created_at DESC)` 索引。
 * - `COUNT` 与页查询是**两条独立语句、并行发出**（`clone()` 快照在 skip/take
 *   之前取），不是 `getManyAndCount()` 的串行双往返，也不会把同一条 COUNT 跑两次。
 * - 全部过滤值走绑定参数，不拼 SQL 文本。
 */
@Injectable()
export class AuditActionReadService {
  constructor(
    @InjectRepository(AuditAction)
    private readonly repo: Repository<AuditAction>,
  ) {}

  async findAll(
    options: AuditActionListOptions,
  ): Promise<PaginatedAuditActions> {
    // 时间窗一致性闸先于任何查询构造：非法窗口 fail-closed、不查库。
    this.assertTimeWindow(options);
    const page = clampPage(options.page);
    const pageSize = clampAuditActionPageSize(options.pageSize);

    const qb = this.repo
      .createQueryBuilder("action")
      .orderBy("action.createdAt", "DESC")
      .addOrderBy("action.id", "DESC");
    this.applyFilters(qb, options);

    // COUNT 快照必须在 skip/take 之前取：只带 WHERE，算的是同过滤条件下的真实
    // 总数（与 audit.service.findAll 的 R6 口径一致）。clone 给独立 expressionMap，
    // 两条查询可并行且互不踩。
    const countQb = qb.clone();
    const [rows, total] = await Promise.all([
      qb
        .skip((page - 1) * pageSize)
        .take(pageSize)
        .getMany(),
      countQb.getCount(),
    ]);

    return {
      data: rows.map((row) => this.toListItem(row)),
      total,
      page,
      pageSize,
    };
  }

  /**
   * 时间窗一致性闸：与 `GET /audit` 同款 400 语义。静默返回空结果会让管理员
   * 误以为“这个时间段没有求值审计”，故 fail-closed、不查库。
   */
  private assertTimeWindow(options: AuditActionFilterOptions): void {
    if (!options.startTime || !options.endTime) return;
    const fromMs = new Date(options.startTime).getTime();
    const toMs = new Date(options.endTime).getTime();
    if (!Number.isNaN(fromMs) && !Number.isNaN(toMs) && fromMs > toMs) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "startTime 不能晚于 endTime",
      });
    }
  }

  /**
   * 过滤装配的**唯一实现**：所有过滤条件在这里收口，避免“加一个字段忘了另一条
   * 路径”的静默漂移（audit.service 的 applyAuditFilters 是同一课的教训）。
   */
  private applyFilters(
    qb: SelectQueryBuilder<AuditAction>,
    options: AuditActionFilterOptions,
  ): void {
    if (options.employeeId) {
      qb.andWhere("action.employeeId = :employeeId", {
        employeeId: options.employeeId,
      });
    }
    if (options.principalId) {
      qb.andWhere("action.principalId = :principalId", {
        principalId: options.principalId.trim().slice(0, 64),
      });
    }
    if (options.capabilityId) {
      qb.andWhere("action.capabilityId = :capabilityId", {
        capabilityId: options.capabilityId.trim().slice(0, 128),
      });
    }
    if (options.decision) {
      qb.andWhere("action.decision = :decision", {
        decision: options.decision,
      });
    }
    if (options.reasonCode) {
      qb.andWhere("action.reasonCode = :reasonCode", {
        reasonCode: options.reasonCode.trim().slice(0, 64),
      });
    }
    if (options.startTime) {
      qb.andWhere("action.createdAt >= :startTime", {
        startTime: new Date(options.startTime),
      });
    }
    if (options.endTime) {
      qb.andWhere("action.createdAt <= :endTime", {
        endTime: new Date(options.endTime),
      });
    }
  }

  /** 显式投影：不把实体上的 approvalId 等内部列漏出去，id 一律转字符串。 */
  private toListItem(row: AuditAction): AuditActionListItem {
    return {
      id: String(row.id),
      employeeId: row.employeeId,
      principalId: row.principalId,
      capabilityId: row.capabilityId,
      nodeId: row.nodeId,
      threadId: row.threadId,
      argsHash: row.argsHash,
      decision: row.decision,
      reasonCode: row.reasonCode,
      resultStatus: row.resultStatus,
      createdAt: row.createdAt,
    };
  }
}
