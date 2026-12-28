import { Controller, Get, Param, Query } from "@nestjs/common";
import {
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";

import { Public } from "../../../common/decorators/public.decorator";
import { AgentLiveShareService } from "./agent-live-share.service";
import {
  ReadSharedQueryDto,
  ReadSharedResponseDto,
} from "./dto/live-share.dto";

/**
 * 会话只读分享公开读面（`/api/agent/session-share/:token`，免 JWT）。
 *
 * 授权由 32 字节随机分享码的 sha256 摘要承担；过期 / 撤销 / 不存在统一
 * 同形 410（LIVE_SHARE_GONE）。这里不读 CurrentUser、不挂任何守卫——
 * 公开端只读、无写入口，也绝不授予任何工具执行权限。
 */
@ApiTags("Agent Live Share")
@Public()
@Controller("agent/session-share")
export class AgentLiveSharePublicController {
  constructor(private readonly shares: AgentLiveShareService) {}

  @Get(":token")
  @ApiOperation({ summary: "按分享码读取会话的只读步骤投影（免 JWT）" })
  @ApiOkResponse({ type: ReadSharedResponseDto })
  @ApiResponse({ status: 410, description: "LIVE_SHARE_GONE" })
  readShared(
    @Param("token") token: string,
    @Query() query: ReadSharedQueryDto,
  ): Promise<ReadSharedResponseDto> {
    return this.shares.readShared(token, query);
  }
}
