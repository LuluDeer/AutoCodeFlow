import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import {
  collectAiProviderImpact,
  collectEmployeeImpact,
  collectExecutorImpact,
  collectKbDocImpact,
  collectMcpServerImpact,
  collectSopImpact,
  type CollectedChangeImpact,
} from "./change-impact-collectors.util";
import {
  buildAffectedGroups,
  buildRemediationChecklist,
  computeBlastRadiusScore,
  computeBlastRadiusSummary,
} from "./change-impact-scoring.util";
import {
  CHANGE_IMPACT_ACTION_CATALOG,
  CHANGE_IMPACT_TARGET_CATALOG,
  type ChangeImpactSimulationResult,
  type ChangeImpactTargetsCatalog,
} from "./change-impact.types";
import type { SimulateChangeImpactDto } from "./dto/change-impact.dto";

/**
 * 统一变更爆炸半径模拟器服务（只读、零迁移）。
 *
 * 通过 `@InjectDataSource()` 以参数化、分源容错的只读 SQL 遍历 AutoCodeFlow 既有资产表，
 * 在管理员停用、删除、废弃或维护核心基础设施 / 数字员工 / SOP 之前提供一站式风险量化与前置缓解清单。
 */
@Injectable()
export class ChangeImpactService {
  private readonly logger = new Logger(ChangeImpactService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  /** 返回受支持的变更目标类型与变更动作目录说明。 */
  getTargetsCatalog(): ChangeImpactTargetsCatalog {
    return {
      targetKinds: CHANGE_IMPACT_TARGET_CATALOG.map((item) => ({
        ...item,
        inspectedSources: [...item.inspectedSources],
      })),
      proposedActions: CHANGE_IMPACT_ACTION_CATALOG.map((item) => ({
        ...item,
      })),
    };
  }

  /**
   * 模拟指定目标资产在拟执行变更动作下的爆炸半径（严格只读、不落库）。
   */
  async simulate(
    dto: SimulateChangeImpactDto,
  ): Promise<ChangeImpactSimulationResult> {
    const targetId =
      typeof dto.targetId === "string" ? dto.targetId.trim() : "";
    if (!targetId) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "目标资产标识 targetId 不能为空",
      });
    }

    const collected = await this.collectByTargetKind(dto.targetKind, targetId);
    const affectedGroups = buildAffectedGroups(
      collected.items,
      collected.truncatedGroups,
    );
    const summary = computeBlastRadiusSummary(
      affectedGroups,
      collected.extraDailyRuns,
    );
    const { blastRadiusScore, riskLevel } = computeBlastRadiusScore(
      dto.proposedAction,
      affectedGroups,
      summary,
    );
    const remediationChecklist = buildRemediationChecklist(
      collected.target,
      dto.proposedAction,
      affectedGroups,
      summary,
      collected.degradedSources,
    );

    return {
      simulatedAt: new Date().toISOString(),
      target: collected.target,
      proposedAction: dto.proposedAction,
      blastRadiusScore,
      riskLevel,
      summary,
      affectedGroups,
      remediationChecklist,
      degradedSources: collected.degradedSources,
    };
  }

  private collectByTargetKind(
    targetKind: SimulateChangeImpactDto["targetKind"],
    targetId: string,
  ): Promise<CollectedChangeImpact> {
    switch (targetKind) {
      case "executor":
        return collectExecutorImpact(this.dataSource, targetId, this.logger);
      case "mcp_server":
        return collectMcpServerImpact(this.dataSource, targetId, this.logger);
      case "ai_provider":
        return collectAiProviderImpact(this.dataSource, targetId, this.logger);
      case "kb_doc":
        return collectKbDocImpact(this.dataSource, targetId, this.logger);
      case "employee":
        return collectEmployeeImpact(this.dataSource, targetId, this.logger);
      case "sop":
        return collectSopImpact(this.dataSource, targetId, this.logger);
      default: {
        const exhaustive: never = targetKind;
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `不支持的目标资产类型：${String(exhaustive)}`,
        });
      }
    }
  }
}
