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
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import {
  ModalitySanitizerPreviewRequestDto,
  ModalitySanitizerPreviewResponseDto,
} from "./dto/modality-sanitizer-preview.dto";
import { ModalitySanitizerService } from "./modality-sanitizer.service";

/**
 * 跨模型模态降级消毒、Stage-1 历史图片卸载与 `finishReason: "length"` 自动续写干跑预览控制器。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `POST /api/ai/modality-sanitizer/preview`（HTTP 200，零副作用、零上游调用）
 *
 * 鉴权说明：
 *  - 纯只读干跑诊断接口，声明 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`，
 *    不使用 `@WriteGuard`（严格遵守 `@Roles` 与 `@WriteGuard` 不共存纪律）。
 */
@ApiTags("AI Modality Sanitizer")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("ai/modality-sanitizer")
export class ModalitySanitizerController {
  constructor(
    private readonly modalitySanitizerService: ModalitySanitizerService,
  ) {}

  @Post("preview")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "跨模型模态降级消毒 + Stage-1 历史图片卸载 + length 截断自动续写干跑预览（零副作用）",
    description:
      '按目标模型目录能力或显式能力覆写，对示例多模态消息与请求参数执行无损克隆干跑：先执行 Stage-1 历史图片卸载（默认保留最近 2 张），再按目标模型能力替换不支持的 image_url/video_url 为确定性墓碑并剥离或钳制 reasoning_effort/thinking；可选同时预演 finishReason:"length" 三类自动续写策略与边界去重拼接。',
  })
  @ApiBody({ type: ModalitySanitizerPreviewRequestDto, required: false })
  @ApiOkResponse({
    type: ModalitySanitizerPreviewResponseDto,
    description: "模态降级消毒、历史图片卸载与 length 续写干跑诊断结果",
  })
  @ApiBadRequestResponse({
    description: "请求参数非法（消息结构错误、角色越界或参数超出范围）",
  })
  preview(
    @Body() dto: ModalitySanitizerPreviewRequestDto = {},
  ): ModalitySanitizerPreviewResponseDto {
    return this.modalitySanitizerService.preview(dto ?? {});
  }
}
