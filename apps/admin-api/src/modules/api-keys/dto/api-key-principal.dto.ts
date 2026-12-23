import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import {
  API_KEY_PRINCIPAL_KINDS,
  ApiKeyPrincipalKind,
} from "../entities/api-key.entity";
import { AGENT_REF_MAX_LENGTH } from "../api-key.util";

/**
 * R38 · A2A P0-4：创建 / 更新 API Key 时可选的**调用方主体**字段。
 *
 * ## 为什么单独一个类（而不是把字段写进控制器里的 CreateApiKeyDto）
 *
 * 这两列是"谁在调用"这条对外契约，读面（ApiKeyViewDto）与写面（本类）必须成套
 * 演进；放在 dto/ 下，写面 DTO 直接 `extends ApiKeyPrincipalFieldsDto` 即可获得
 * 两个字段的装饰器与校验，避免控制器里再抄一份（抄出来的那份不会随值域更新）。
 *
 * ## 为什么这里只做"字段级"校验，配对语义留给 service
 *
 * `agent ⇒ agentRef 必填`、`非 agent ⇒ agentRef 必须为空`、`agentRef 的字符集`
 * 三条是**跨字段**判定，且是非 HTTP 入口（CLI、内部任务、未来 A2A 受理口）也必须
 * 经过的闸——它们统一在纯函数 `normalizeApiKeyPrincipal`（api-key.util.ts）里，
 * 由 `ApiKeysService` 调用，错误码 400 `VALIDATION_FAILED` 只有一份文案。
 * 这里重复实现会得到两种 400 形状（ValidationPipe 的字段错误 vs 业务码）。
 */
export class ApiKeyPrincipalFieldsDto {
  @ApiPropertyOptional({
    description:
      "调用方主体类别：user（人类自用，默认）/ system（平台内部主体）/ agent（外部集成方）。" +
      "省略 = user，既有调用方行为不变；agent 必须同时给 agentRef",
  })
  @IsOptional()
  @IsIn(API_KEY_PRINCIPAL_KINDS as unknown as string[])
  principalKind?: ApiKeyPrincipalKind;

  @ApiPropertyOptional({
    description:
      "外部集成方标识（仅 principalKind='agent' 允许非空），如 org:acme/agent:planner。" +
      "首字符须为小写字母/数字，其后仅 [a-z0-9:._/-]",
    maxLength: AGENT_REF_MAX_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(AGENT_REF_MAX_LENGTH)
  agentRef?: string | null;
}
