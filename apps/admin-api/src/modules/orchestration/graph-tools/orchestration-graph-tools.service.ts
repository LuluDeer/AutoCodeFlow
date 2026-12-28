import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { OrchestrationEdge } from "../entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../entities/orchestration-graph.entity";
import { OrchestrationNode } from "../entities/orchestration-node.entity";
import type {
  OrchestrationGraphExportDto,
  ValidateOrchestrationGraphDto,
  ValidateOrchestrationGraphResultDto,
} from "./orchestration-graph-tools.dto";
import {
  buildGraphExportDocument,
  validateOrchestrationGraphDraft,
} from "./orchestration-graph-validator.util";

/**
 * MA-F2 · 编排图只读工具协作者（干跑校验 + GitOps 声明式导出）。
 *
 * 独立于 `OrchestrationService` 主写面，保持主服务零膨胀。
 */
@Injectable()
export class OrchestrationGraphToolsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  validateGraph(
    dto: ValidateOrchestrationGraphDto,
  ): ValidateOrchestrationGraphResultDto {
    return validateOrchestrationGraphDraft(dto);
  }

  async exportGraph(graphId: string): Promise<OrchestrationGraphExportDto> {
    const graph = await this.dataSource
      .getRepository(OrchestrationGraph)
      .findOne({ where: { id: graphId } });
    if (!graph) {
      throw new AppError(ErrorCode.ORCH_GRAPH_NOT_FOUND, { graphId });
    }
    const [nodes, edges] = await Promise.all([
      this.dataSource.getRepository(OrchestrationNode).find({
        where: { graphId },
        order: { createdAt: "ASC", id: "ASC" },
      }),
      this.dataSource.getRepository(OrchestrationEdge).find({
        where: { graphId },
        order: { createdAt: "ASC", id: "ASC" },
      }),
    ]);
    return buildGraphExportDocument(graph, nodes, edges);
  }
}
