import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import {
  UserOffboardingReport,
  type OffboardingReportSummary,
} from "./entities/user-offboarding-report.entity";
import type { OffboardingReportDto } from "./dto/offboarding-report.dto";

/** 历史报告拉取上限（不大表全拉，按 targetUserId 倒序取最近 N 条）。 */
const REPORT_LIST_LIMIT = 20;

/**
 * R40-S11：离职交接报告的读面。
 *
 * 报告行由 `UserOffboardingService` 在离职事务内直接落库（报告与回收动作同
 * 提交/同回滚）；本服务只负责按目标用户拉最近 `REPORT_LIST_LIMIT` 条的 ADMIN 读面。
 */
@Injectable()
export class OffboardingReportService {
  constructor(
    @InjectRepository(UserOffboardingReport)
    private readonly repo: Repository<UserOffboardingReport>,
  ) {}

  /** 按目标用户倒序拉最近 20 条交接报告。 */
  async listForUser(targetUserId: number): Promise<UserOffboardingReport[]> {
    return this.repo.find({
      where: { targetUserId },
      order: { createdAt: "DESC" },
      take: REPORT_LIST_LIMIT,
    });
  }

  /** 实体 → 响应 DTO（时间列统一转 ISO 字符串）。 */
  toDto(row: UserOffboardingReport): OffboardingReportDto {
    return {
      id: row.id,
      targetUserId: row.targetUserId,
      operatorUserId: row.operatorUserId,
      status: row.status,
      summary: row.summary as OffboardingReportSummary,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
