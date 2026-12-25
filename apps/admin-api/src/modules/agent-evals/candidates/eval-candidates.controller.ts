import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { EvalCandidatesService } from "./eval-candidates.service";
import {
  AcceptEvalCandidateDto,
  EvalCandidateListDto,
  EvalCandidateViewDto,
  FromFeedbackCandidatesDto,
  FromFeedbackCandidatesResultDto,
  ListEvalCandidatesQueryDto,
} from "./dto/eval-candidate.dto";

/**
 * Wave 16（W16-12）：线上失败 → 评测候选池管理端点（仅 ADMIN）。
 *
 * 全部端点只暴露已脱敏的摘要与引用，不返回反馈原文或凭据。
 */
@ApiTags("Agent Evals")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("agent-evals/candidates")
export class EvalCandidatesController {
  constructor(private readonly candidates: EvalCandidatesService) {}

  @Post("from-feedback")
  @HttpCode(200)
  @ApiOperation({
    summary: "从差评反馈幂等生成评测候选",
    description:
      "扫描 agent_feedback 差评与 user_feedback 缺陷反馈，摘要与引用先脱敏再按 (source, sourceId) 去重；返回新建与跳过数量。",
  })
  @ApiOkResponse({ type: FromFeedbackCandidatesResultDto })
  fromFeedback(
    @CurrentUser() user: AuthUser,
    @Body() dto: FromFeedbackCandidatesDto,
  ): Promise<FromFeedbackCandidatesResultDto> {
    return this.candidates.fromFeedback(user, dto);
  }

  @Get()
  @ApiOperation({
    summary: "分页查询评测候选池与来源分布统计",
    description: "支持 status / source 过滤；distribution 反映全池来源分布。",
  })
  @ApiOkResponse({ type: EvalCandidateListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListEvalCandidatesQueryDto,
  ): Promise<EvalCandidateListDto> {
    return this.candidates.list(user, query);
  }

  @Post(":id/accept")
  @ApiOperation({
    summary: "接受候选并转为一条评测用例",
    description:
      "从候选摘要生成输入、预期输出与评分规则并标注来源，事务内写入 eval_case 后回写 acceptedCaseId；重复调用幂等。",
  })
  @ApiOkResponse({ type: EvalCandidateViewDto })
  accept(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: AcceptEvalCandidateDto,
  ): Promise<EvalCandidateViewDto> {
    return this.candidates.accept(user, id, dto);
  }

  @Post(":id/reject")
  @ApiOperation({
    summary: "驳回评测候选",
    description:
      "pending 候选转为 rejected；已接受候选不可驳回（409），重复驳回幂等。",
  })
  @ApiOkResponse({ type: EvalCandidateViewDto })
  reject(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EvalCandidateViewDto> {
    return this.candidates.reject(user, id);
  }
}
