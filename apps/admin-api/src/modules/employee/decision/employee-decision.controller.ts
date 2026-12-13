import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { Roles } from "../../../common/decorators/roles.decorator";
import { UserRole } from "../../users/entities/user.entity";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { BrainDecisionService } from "./brain-decision.service";
import { EmployeeDecisionService } from "./employee-decision.service";
import {
  EmployeeDecisionListDto,
  EmployeeDecisionListQueryDto,
  EmployeeDecisionResponseDto,
  ResolveEmployeeDecisionDto,
} from "./dto/employee-decision.dto";

/**
 * P1 S2 · 待裁决 API（任务书 §3.2，契约冻结）。
 *
 * 四个端点都是 ADMIN 写/读面（P1 只由 ADMIN 裁决，Q-16 后续再引入员工主人）。
 * `resolve` 先让主脑按政策给出建议；AI 失败/置信不足/红档时保持 proposed+
 * needsHuman，此时用请求体的 `{chosen, rationale}` 人工收敛（decided_by=human）。
 * `override` 则显式保留旧裁决为 superseded，并新建一条人工裁决行。
 */
@ApiTags("EmployeeDecision")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller()
export class EmployeeDecisionController {
  constructor(
    private readonly decisions: EmployeeDecisionService,
    private readonly brain: BrainDecisionService,
  ) {}

  @Get("employee-decisions")
  @ApiOperation({ summary: "待裁决列表（可按员工/分身/状态过滤，分页）" })
  @ApiOkResponse({ type: EmployeeDecisionListDto })
  list(@Query() query: EmployeeDecisionListQueryDto) {
    return this.decisions.list(query);
  }

  @Get("employee-decisions/:id")
  @ApiOperation({ summary: "裁决详情（含 options / evidence / SLA）" })
  @ApiOkResponse({ type: EmployeeDecisionResponseDto })
  get(@Param("id", ParseUuidShapePipe) id: string) {
    return this.decisions.get(id);
  }

  @Post("employee-decisions/:id/resolve")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "裁决：主脑建议优先，fail-closed 时按请求体人工收敛",
  })
  @ApiOkResponse({ type: EmployeeDecisionResponseDto })
  async resolve(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ResolveEmployeeDecisionDto,
  ): Promise<EmployeeDecisionResponseDto> {
    // 先校验请求体，保证「人工兜底」永远是合法输入（即便主脑成功）。
    this.decisions.assertResolvable(dto);
    const brainResult = await this.brain.decide(id);
    if (
      brainResult.decidedBy === "brain" ||
      brainResult.status !== "proposed"
    ) {
      return brainResult;
    }
    return this.decisions.resolve(id, dto);
  }

  @Post("employee-decisions/:id/override")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "人工覆盖：旧裁决 superseded + 新行 decided_by=human",
  })
  @ApiOkResponse({ type: EmployeeDecisionResponseDto })
  override(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ResolveEmployeeDecisionDto,
  ): Promise<EmployeeDecisionResponseDto> {
    return this.decisions.override(id, dto);
  }
}
