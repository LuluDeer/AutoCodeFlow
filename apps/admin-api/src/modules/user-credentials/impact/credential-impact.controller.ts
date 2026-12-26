import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import {
  CredentialImpactService,
  type CredentialImpactViewer,
} from "./credential-impact.service";
import {
  CredentialImpactEnvBindingDto,
  CredentialImpactGrantDto,
  CredentialImpactMcpServerDto,
  CredentialImpactResponseDto,
} from "./dto/credential-impact.dto";

/**
 * 提取影响面预检调用者身份：**仅限 JWT 会话，拒绝 API Key 主体**
 * （与 `UserCredentialsController` / `UserCredentialsLedgerController` 安全口径完全一致）。
 */
function extractImpactViewer(
  user: RequestUser | undefined | null,
): CredentialImpactViewer {
  if (!user) {
    throw new AppError(ErrorCode.INVALID_CREDENTIALS);
  }
  if (isApiKeyUser(user)) {
    throw new AppError(ErrorCode.API_KEY_JWT_ONLY_SURFACE);
  }
  return {
    userId: user.id,
    role: user.role,
  };
}

/**
 * 凭据轮换/撤销影响面预检只读控制器 —— `GET /api/user-credentials/:id/impact`。
 *
 * 严格只读（零写操作，不挂 `@WriteGuard`），全部 **JWT-only**：
 * - 凭据属主或 `ADMIN` 可查询该凭据在全平台的引用影响面；
 * - 越权访问他人凭据与凭据不存在统一返回同形 404；
 * - 绝不读取或回显凭据密文/明文载荷。
 */
@ApiTags("User Credentials")
@ApiBearerAuth("JWT")
@ApiExtraModels(
  CredentialImpactEnvBindingDto,
  CredentialImpactGrantDto,
  CredentialImpactMcpServerDto,
  CredentialImpactResponseDto,
)
@UseGuards(JwtAuthGuard)
@Controller("user-credentials")
export class CredentialImpactController {
  constructor(private readonly impactService: CredentialImpactService) {}

  @Get(":id/impact")
  @ApiOperation({
    summary:
      "凭据轮换/撤销影响面预检（数字员工环境变量绑定、生效授权、外部 MCP 服务器）",
    description:
      "在轮换或撤销某条用户凭据前聚合全平台依赖面与风险等级，并生成中英文核查清单。" +
      "仅凭据属主与 ADMIN 可访问；不存在或越权统一返回同形 404。" +
      "三路依赖查询按 fail-open 并行聚合，单路故障记入 degradedSections 而不拖垮整体预检。",
  })
  @ApiParam({ name: "id", description: "用户凭据 UUID" })
  @ApiOkResponse({
    type: CredentialImpactResponseDto,
    description: "凭据全平台影响面预检结果（不含明文或密文载荷）",
  })
  @ApiNotFoundResponse({
    description: "凭据不存在或非本人凭据（同形 404，防止凭据 ID 枚举）",
  })
  @ApiForbiddenResponse({
    description:
      "API Key 主体不得访问凭据影响面预检（API_KEY_JWT_ONLY_SURFACE）",
  })
  async getImpact(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<CredentialImpactResponseDto> {
    const viewer = extractImpactViewer(user);
    return this.impactService.getImpact(id, viewer);
  }
}
