import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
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
  ApiPayloadTooLargeResponse,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../common/decorators/roles.decorator";
import { AppError } from "../../common/errors/app-error";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  InboundTriggerSamplePayloadsResponseDto,
  InboundTriggerSimulationResultDto,
  InboundTriggerSimulatorService,
  ListSamplePayloadsQueryDto,
  SimulateInboundTriggerDto,
} from "./inbound-trigger-simulator.service";
import { INBOUND_TRIGGER_MAX_PAYLOAD_BYTES } from "./inbound-trigger.types";

/** 模拟请求包体外层上限（允许 payload + 可选 rawBody + headers + JSON 包装字段）。 */
const MAX_SIMULATION_ENVELOPE_BYTES =
  INBOUND_TRIGGER_MAX_PAYLOAD_BYTES * 2 + 16 * 1024;

function isSimulatedPayloadOversized(dto: SimulateInboundTriggerDto): boolean {
  if (
    typeof dto.rawBody === "string" &&
    Buffer.byteLength(dto.rawBody, "utf8") > INBOUND_TRIGGER_MAX_PAYLOAD_BYTES
  ) {
    return true;
  }
  if (dto.payload === undefined || dto.payload === null) {
    return false;
  }
  try {
    return (
      Buffer.byteLength(JSON.stringify(dto.payload), "utf8") >
      INBOUND_TRIGGER_MAX_PAYLOAD_BYTES
    );
  } catch {
    return false;
  }
}

/**
 * 入站 Webhook 触发器离线签名模拟器控制器（`/api/inbound-triggers`）。
 *
 * 安全与路由注册约定：
 *  - 整控制器受 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)` 保护，
 *    不叠加 `@WriteGuard`（严格遵循 `write-guard-coverage.spec.ts` 与 `route-authz-matrix.spec.ts`）；
 *  - 在 `InboundTriggersModule.controllers` 中须注册在 `InboundTriggersController` 之前，
 *    避免静态路由 `GET /api/inbound-triggers/sample-payloads` 被参数路由 `GET /:id` 拦截。
 */
@ApiTags("Inbound Triggers")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("inbound-triggers")
export class InboundTriggerSimulatorController {
  constructor(private readonly simulator: InboundTriggerSimulatorService) {}

  @Get("sample-payloads")
  @ApiOperation({
    summary: "获取入站 Webhook 触发器标准模拟样例（ADMIN）",
    description:
      "返回 GitHub（push / pull_request / issues）、GitLab（merge_request / pipeline）、Alertmanager（firing）与 Generic HMAC 四类标准模拟样例（含建议请求头与 JSON 载荷），供前端一键填充演练。",
  })
  @ApiOkResponse({ type: InboundTriggerSamplePayloadsResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  getSamplePayloads(
    @Query() query: ListSamplePayloadsQueryDto,
  ): InboundTriggerSamplePayloadsResponseDto {
    return this.simulator.getSamplePayloads(query.sourceType);
  }

  @Post(":id/simulate")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "入站 Webhook 触发器五阶段离线签名模拟演练（ADMIN，只读零落库）",
    description:
      "依次执行 enabled_check → signature_check → filter_match → dedupe_coalesce_preview → prompt_render 五阶段模拟演练。严格只读，不落库、不创建会话、不真实派发；默认跳过验签（skipSignatureCheck=true），传 false 时使用触发器密钥执行恒时验签，且绝不回传 secret 明文。",
  })
  @ApiParam({ name: "id", description: "触发器 UUID" })
  @ApiOkResponse({ type: InboundTriggerSimulationResultDto })
  @ApiBadRequestResponse({ description: "参数或模拟请求头格式不合法" })
  @ApiNotFoundResponse({ description: "触发器不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  @ApiPayloadTooLargeResponse({ description: "模拟载荷超过 256 KiB 上限" })
  simulate(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: SimulateInboundTriggerDto,
    @Headers("content-length") contentLength?: string,
  ): Promise<InboundTriggerSimulationResultDto> {
    const declaredLength =
      typeof contentLength === "string" && contentLength.trim() !== ""
        ? Number(contentLength)
        : NaN;
    if (
      Number.isFinite(declaredLength) &&
      declaredLength > MAX_SIMULATION_ENVELOPE_BYTES
    ) {
      throw new AppError("STATUS_PAYLOAD_TOO_LARGE", {
        detail: `Simulated inbound trigger request exceeds ${MAX_SIMULATION_ENVELOPE_BYTES} bytes`,
      });
    }
    if (isSimulatedPayloadOversized(dto)) {
      throw new AppError("STATUS_PAYLOAD_TOO_LARGE", {
        detail: `Simulated inbound trigger payload exceeds ${INBOUND_TRIGGER_MAX_PAYLOAD_BYTES} bytes`,
      });
    }
    return this.simulator.simulate(id, dto);
  }
}
