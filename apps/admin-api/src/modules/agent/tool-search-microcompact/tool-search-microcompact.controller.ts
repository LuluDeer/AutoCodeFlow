import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  MicrocompactPreviewDto,
  MicrocompactPreviewResponseDto,
  SearchToolsBm25Dto,
  SearchToolsBm25ResponseDto,
} from "./dto/tool-search-microcompact.dto";
import { ToolSearchMicrocompactService } from "./tool-search-microcompact.service";

/**
 * 延迟 MCP 工具 BM25 检索与 Stage-1 无损微压缩干跑预览控制器。
 *
 * 路由（挂全局前缀 `/api`，静态路由声明在参数路由之前）：
 *  - `POST /api/agent/context-tools/search-bm25`
 *  - `POST /api/agent/context-tools/sessions/:sessionId/microcompact-preview`
 *
 * 鉴权说明：
 *  - 全部接口均为只读干跑/检索，无持久化写副作用，统一声明
 *    `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`，不使用 `@WriteGuard`；
 *  - `sessions/:sessionId/microcompact-preview` 在服务层强制校验会话读归属
 *    `assertAgentSessionAccess(user ?? null, session, { mode: "read" })`，无权与不存在同形 404。
 */
@ApiTags("Agent Context Tools")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/context-tools")
export class ToolSearchMicrocompactController {
  constructor(
    private readonly toolSearchMicrocompactService: ToolSearchMicrocompactService,
  ) {}

  @Post("search-bm25")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "零依赖 Okapi BM25 延迟 MCP 工具检索（含嵌套 Schema 索引与拼写建议）",
    description:
      "对当前已启用的 MCP 缓存工具（或请求内传入的自定义工具目录）按 camelCase / snake_case / 连字符与 CJK 双字切分建索引，执行 Okapi BM25（k1=1.2, b=0.75）排序并返回有界 Levenshtein 纠错建议。",
  })
  @ApiBody({ type: SearchToolsBm25Dto })
  @ApiOkResponse({
    type: SearchToolsBm25ResponseDto,
    description: "按 BM25 得分降序排列的匹配工具列表及拼写建议",
  })
  @ApiBadRequestResponse({
    description:
      "请求参数非法（query 类型错误、limit 超出 1–30 或 inline tools 超限）",
  })
  searchBm25(
    @Body() dto: SearchToolsBm25Dto,
  ): Promise<SearchToolsBm25ResponseDto> {
    return this.toolSearchMicrocompactService.searchBm25(dto);
  }

  @Post("sessions/:sessionId/microcompact-preview")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Stage-1 无损微压缩干跑预览（零 LLM、只读、严格保留错误与置顶步骤）",
    description:
      "校验会话读归属后，扫描超出最近 keepRecentToolResults（默认 5）窗口的过期只读工具结果，严格保留错误输出与置顶步骤；仅当预计总节省达到 minTokenSavings（默认 256）时生成紧凑墓碑替换计划，不写入任何持久化状态。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiBody({ type: MicrocompactPreviewDto, required: false })
  @ApiOkResponse({
    type: MicrocompactPreviewResponseDto,
    description: "Stage-1 无损微压缩干跑预览结果与墓碑清单",
  })
  @ApiBadRequestResponse({
    description: "会话 UUID 非法或微压缩参数越界",
  })
  @ApiNotFoundResponse({
    description:
      "目标会话不存在或当前用户无只读访问权限（AGENT_SESSION_NOT_FOUND）",
  })
  microcompactPreview(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: MicrocompactPreviewDto = {},
    @CurrentUser() user?: AuthUser | null,
  ): Promise<MicrocompactPreviewResponseDto> {
    return this.toolSearchMicrocompactService.microcompactPreview(
      sessionId,
      dto ?? {},
      user ?? null,
    );
  }
}
