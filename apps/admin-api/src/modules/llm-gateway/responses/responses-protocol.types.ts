import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  Allow,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

/**
 * Wave 59 A1：OpenAI `/v1/responses` 兼容协议桥接的请求 / 响应类型与硬边界。
 *
 * 所有长度 / 条数 / 字节上限都是硬上限：超限一律 fail-closed（400 或
 * `response.failed`），绝不静默截断请求或模型输出。
 */

/** 模型名 / 别名最大长度（与 `/v1/chat/completions` 的 DTO 对齐）。 */
export const RESPONSES_MAX_MODEL_LENGTH = 128;
/** `instructions` 最大字符数。 */
export const RESPONSES_MAX_INSTRUCTIONS_LENGTH = 32_768;
/** `input` 消息条目数上限。 */
export const RESPONSES_MAX_INPUT_ITEMS = 128;
/** 单条输入文本最大字符数。 */
export const RESPONSES_MAX_INPUT_TEXT_LENGTH = 262_144;
/** 整次请求输入文本（含 instructions）累计最大字符数。 */
export const RESPONSES_MAX_INPUT_TOTAL_CHARS = 524_288;
/** 单条消息 content 数组的最大片段数。 */
export const RESPONSES_MAX_CONTENT_PARTS = 64;
/** `max_output_tokens` 上限。 */
export const RESPONSES_MAX_OUTPUT_TOKENS = 32_768;
/** `user` 字段最大长度。 */
export const RESPONSES_MAX_USER_LENGTH = 128;
/** 请求体（JSON 序列化后）最大字节数（与全局 express.json 1MB 上限同口径）。 */
export const RESPONSES_MAX_BODY_BYTES = 1024 * 1024;
/** 单次 SSE 文本增量最大字符数。 */
export const RESPONSES_MAX_DELTA_CHARS = 16_384;
/** 整条输出文本最大字符数（非流式与流式共用）。 */
export const RESPONSES_MAX_OUTPUT_TEXT_LENGTH = 524_288;
/** 单条响应流最大 SSE 事件数。 */
export const RESPONSES_MAX_SSE_EVENTS = 4096;
/** 单条响应流最大 SSE 字节数。 */
export const RESPONSES_MAX_SSE_BYTES = 4 * 1024 * 1024;
/** 错误消息最大长度（脱敏后截断）。 */
export const RESPONSES_MAX_ERROR_MESSAGE_LENGTH = 500;

/** 流式事件 / 输出文本越过硬上限时抛出（由控制器转成 `response.failed`）。 */
export class ResponsesStreamBoundError extends Error {
  readonly code = "stream_output_limit_exceeded";
  readonly type = "api_error";

  constructor(message: string) {
    super(message);
    this.name = "ResponsesStreamBoundError";
  }
}

/**
 * `POST /api/v1/responses` 请求体。
 *
 * 只声明支持字段：全局 `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`
 * 会直接 400 拒绝任何未声明字段（`tools` / `previous_response_id` / `store` 等
 * 高危字段不会被静默忽略）；`translateResponsesRequest` 在单测直调时再做一次
 * 同样的拒绝。
 */
export class ResponsesRequestDto {
  @ApiProperty({
    description: "模型名或稳定别名",
    maxLength: RESPONSES_MAX_MODEL_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(RESPONSES_MAX_MODEL_LENGTH)
  model: string;

  @ApiProperty({
    description: "输入：字符串或 Responses 消息条目数组（仅文本）",
    oneOf: [{ type: "string" }, { type: "array", items: { type: "object" } }],
  })
  @Allow()
  input: unknown;

  @ApiPropertyOptional({
    type: String,
    description: "系统指令（折叠为首条 system 消息）",
    maxLength: RESPONSES_MAX_INSTRUCTIONS_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(RESPONSES_MAX_INSTRUCTIONS_LENGTH)
  instructions?: string;

  @ApiPropertyOptional({
    type: Number,
    description: "最大输出 token 数",
    minimum: 1,
    maximum: RESPONSES_MAX_OUTPUT_TOKENS,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(RESPONSES_MAX_OUTPUT_TOKENS)
  max_output_tokens?: number;

  @ApiPropertyOptional({
    type: Boolean,
    description: "是否以 Responses SSE 事件流返回",
  })
  @IsOptional()
  @IsBoolean()
  stream?: boolean;

  @ApiPropertyOptional({
    type: Number,
    description: "采样温度",
    minimum: 0,
    maximum: 2,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(2)
  temperature?: number;

  @ApiPropertyOptional({
    type: Number,
    description: "核采样 top_p",
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  top_p?: number;

  @ApiPropertyOptional({
    type: String,
    description: "终端用户标识（用作会话粘性键之一）",
    maxLength: RESPONSES_MAX_USER_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(RESPONSES_MAX_USER_LENGTH)
  user?: string;
}

export interface ResponsesInputTokensDetails {
  cached_tokens: number;
}

export interface ResponsesOutputTokensDetails {
  reasoning_tokens: number;
}

export interface ResponsesUsage {
  input_tokens: number;
  input_tokens_details: ResponsesInputTokensDetails;
  output_tokens: number;
  output_tokens_details: ResponsesOutputTokensDetails;
  total_tokens: number;
}

export interface ResponsesErrorPayload {
  code: string;
  message: string;
  type: string;
}

export class ResponsesOutputTextPartDto {
  @ApiProperty({ enum: ["output_text"] })
  type: string;

  @ApiProperty()
  text: string;

  @ApiProperty({ type: [Object] })
  annotations: unknown[];
}

export class ResponsesOutputItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: ["message"] })
  type: string;

  @ApiProperty({ enum: ["completed"] })
  status: string;

  @ApiProperty({ enum: ["assistant"] })
  role: string;

  @ApiProperty({ type: [ResponsesOutputTextPartDto] })
  content: ResponsesOutputTextPartDto[];
}

export class ResponsesInputTokensDetailsDto {
  @ApiProperty()
  cached_tokens: number;
}

export class ResponsesOutputTokensDetailsDto {
  @ApiProperty()
  reasoning_tokens: number;
}

export class ResponsesUsageDto {
  @ApiProperty()
  input_tokens: number;

  @ApiProperty({ type: ResponsesInputTokensDetailsDto })
  input_tokens_details: ResponsesInputTokensDetailsDto;

  @ApiProperty()
  output_tokens: number;

  @ApiProperty({ type: ResponsesOutputTokensDetailsDto })
  output_tokens_details: ResponsesOutputTokensDetailsDto;

  @ApiProperty()
  total_tokens: number;
}

export class ResponsesErrorDto {
  @ApiProperty()
  code: string;

  @ApiProperty()
  message: string;

  @ApiProperty()
  type: string;
}

export class ResponsesResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: ["response"] })
  object: string;

  @ApiProperty()
  created_at: number;

  @ApiProperty({ enum: ["in_progress", "completed", "failed"] })
  status: string;

  @ApiProperty()
  model: string;

  @ApiProperty({ type: [ResponsesOutputItemDto] })
  output: ResponsesOutputItemDto[];

  @ApiProperty()
  output_text: string;

  @ApiProperty({ type: ResponsesUsageDto, nullable: true })
  usage: ResponsesUsageDto | null;

  @ApiProperty({ type: ResponsesErrorDto, nullable: true })
  error: ResponsesErrorDto | null;
}
