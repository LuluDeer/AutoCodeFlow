import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  VerifyGroundingRequestDto,
  VerifyGroundingResponseDto,
} from "./dto/grounding-verifier.dto";
import { GroundingVerifierService } from "./grounding-verifier.service";

/**
 * Hybrid RAG Citation Verifier & Grounding Faithfulness Scorer (`POST /api/kb-retrieval/grounding/verify`).
 *
 * Authz invariants:
 * - Protected by `JwtAuthGuard` + `@Roles(UserRole.ADMIN, UserRole.USER)` (never mixed with `@WriteGuard`);
 * - Service layer strictly enforces KB document RBAC visibility and masks `confidential` excerpts.
 */
@ApiTags("KB Retrieval")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("kb-retrieval/grounding")
export class GroundingVerifierController {
  constructor(private readonly verifier: GroundingVerifierService) {}

  @Post("verify")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "核验 RAG 回复引文忠实度、数值一致性与机密外泄风险",
    description:
      "拆解中英双语 Markdown 回复中的可核验主张，对照内联来源与 RBAC 可见知识文档计算 CJK 2-gram + 拉丁词项重合度与数值一致性，输出主张级结论、建议引用及机密/密钥外泄告警。",
  })
  @ApiOkResponse({ type: VerifyGroundingResponseDto })
  @ApiBadRequestResponse({
    description: "请求参数不合法（如 replyText 为空或 kbDocIds 非有效 UUID）",
  })
  @ApiUnauthorizedResponse({ description: "未登录或令牌无效" })
  verify(
    @CurrentUser() user: AuthUser,
    @Body() dto: VerifyGroundingRequestDto,
  ): Promise<VerifyGroundingResponseDto> {
    return this.verifier.verify(user, dto);
  }
}
