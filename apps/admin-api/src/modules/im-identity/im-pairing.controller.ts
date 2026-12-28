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
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import {
  ApproveImPairingDto,
  ApproveImPairingResponseDto,
  DenyImPairingDto,
  ImPairingListResponseDto,
  ImPairingRequestViewDto,
  IssueImPairingDto,
  IssueImPairingResponseDto,
  ListImPairingsQueryDto,
} from "./dto/im-pairing.dto";
import type { ImPairingRequest } from "./entities/im-pairing-request.entity";
import { ImPairingService } from "./im-pairing.service";

/**
 * 自服务 IM 通道发送方配对码管理面 —— `/api/im-identity/pairings`。
 *
 * 鉴权矩阵遵守 `route-authz-matrix` / `write-guard-coverage` 硬约束：
 *  - `POST /im-identity/pairings/issue`：已登录用户/受信任内部网关可签发或幂等复用
 *    10 分钟一次性配对码（`@WriteGuard("im-pairing", { scope: "authenticated" })`，
 *    不与 `@Roles` 并存）；
 *  - `GET /im-identity/pairings`、`POST /:code/approve`、`POST /:code/deny`：
 *    管理面仅 `@Roles(UserRole.ADMIN)`（不叠加 `@WriteGuard`）；
 *  - 静态路径 `issue` 严格声明在参数化路径 `:code/*` 之前。
 */
@ApiTags("IM Pairing")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("im-identity/pairings")
export class ImPairingController {
  constructor(private readonly pairingSvc: ImPairingService) {}

  @Post("issue")
  @HttpCode(200)
  @WriteGuard("im-pairing", { scope: "authenticated" })
  @ApiOperation({
    summary: "签发或幂等复用 10 分钟 IM 身份配对码（已认证）",
    description:
      "使用密码学安全随机源生成 `XXXX-XXXX` 无歧义一次性配对码；同 `(platform, externalSenderId)` 若存在未过期 pending 记录则幂等复用防刷，零 LLM 成本。",
  })
  @ApiOkResponse({ type: IssueImPairingResponseDto })
  @ApiBadRequestResponse({ description: "平台或发送方参数非法" })
  issue(@Body() dto: IssueImPairingDto): Promise<IssueImPairingResponseDto> {
    return this.pairingSvc.issueOrReusePairingCode(
      dto.platform,
      dto.externalSenderId,
      dto.senderDisplay,
      dto.channelId,
    );
  }

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "列出 IM 身份配对请求（ADMIN，自动标记已过期记录）",
    description:
      "支持按 status（pending / approved / denied / expired / all）与 platform 过滤；查询前自动将所有超时未批的 pending 记录收敛为 expired。",
  })
  @ApiOkResponse({ type: ImPairingListResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  list(
    @Query() query: ListImPairingsQueryDto,
  ): Promise<ImPairingListResponseDto> {
    return this.pairingSvc.listPairings(query);
  }

  @Post(":code/approve")
  @HttpCode(200)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "审批通过 IM 配对码并原子绑定平台用户（ADMIN）",
    description:
      "校验配对码处于未过期 pending 状态，并在同一数据库事务内原子写入 `im_identities` 绑定映射、标记配对为 `approved`，落审计日志。",
  })
  @ApiParam({
    name: "code",
    example: "K7M2-9PQA",
    description: "8 位配对码（支持带或不带连字符，自动转大写）",
  })
  @ApiOkResponse({ type: ApproveImPairingResponseDto })
  @ApiBadRequestResponse({ description: "配对码非法、已过期或状态不可审批" })
  @ApiNotFoundResponse({ description: "配对码或目标平台用户不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问或目标用户已被停用" })
  approve(
    @Param("code") code: string,
    @Body() dto: ApproveImPairingDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ApproveImPairingResponseDto> {
    return this.pairingSvc.approvePairing(code, dto, {
      id: user.id,
      username: user.username,
    });
  }

  @Post(":code/deny")
  @HttpCode(200)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "拒绝 IM 配对码请求（ADMIN）",
    description:
      "将未过期 pending 配对请求标记为 `denied` 并记录可选备注与审计。",
  })
  @ApiParam({
    name: "code",
    example: "K7M2-9PQA",
    description: "8 位配对码（支持带或不带连字符，自动转大写）",
  })
  @ApiOkResponse({ type: ImPairingRequestViewDto })
  @ApiBadRequestResponse({ description: "配对码非法、已过期或状态不可拒绝" })
  @ApiNotFoundResponse({ description: "配对码不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  deny(
    @Param("code") code: string,
    @Body() dto: DenyImPairingDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ImPairingRequest> {
    return this.pairingSvc.denyPairing(code, dto, {
      id: user.id,
      username: user.username,
    });
  }
}
