import { Controller, Get, Param } from "@nestjs/common";
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";

import { Public } from "../../common/decorators/public.decorator";

import { KbShareService } from "./kb-share.service";
import { KbSharePublicReadDto } from "./dto/kb-share.dto";

/**
 * 知识库外部分享公开读面（`/api/kb-shares/public/:token`，免 JWT）。
 *
 * 授权由 32 字节随机 token 的 sha256 哈希承担；过期/撤销统一 410，
 * 只返回创建时冻结的快照。审计只记 linkId，不记正文。
 */
@ApiTags("KB Shares")
@Public()
@Controller("kb-shares/public")
export class KbSharesPublicController {
  constructor(private readonly shares: KbShareService) {}

  @Get(":token")
  @ApiOperation({
    summary: "按分享 token 读取快照（免 JWT）",
    description:
      "校验 token 哈希、过期与撤销；已过期或已撤销统一返回 HTTP 410 KB_SHARE_UNAVAILABLE。",
  })
  @ApiOkResponse({ type: KbSharePublicReadDto })
  @ApiNotFoundResponse({ description: "KB_SHARE_NOT_FOUND" })
  @ApiResponse({ status: 410, description: "KB_SHARE_UNAVAILABLE" })
  publicRead(@Param("token") token: string): Promise<KbSharePublicReadDto> {
    return this.shares.publicRead(token);
  }
}
