import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  Allow,
  IsArray,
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
import type { ToolCall } from "../../ai/ai.service";
import type { GatewayChatRequest } from "../llm-gateway.openai";

/** Normalized reasoning effort levels supported across gateway protocol adapters. */
export const ANTHROPIC_REASONING_EFFORTS = [
  "low",
  "medium",
  "high",
  "max",
] as const;

export type AnthropicReasoningEffort =
  (typeof ANTHROPIC_REASONING_EFFORTS)[number];

export interface AnthropicCacheControl {
  type: "ephemeral";
  ttl?: string;
}

export interface AnthropicTextBlock {
  type: "text";
  text: string;
  cache_control?: AnthropicCacheControl;
}

export interface AnthropicBase64ImageSource {
  type: "base64";
  media_type: string;
  data: string;
}

export interface AnthropicUrlImageSource {
  type: "url";
  url: string;
}

export type AnthropicImageSource =
  AnthropicBase64ImageSource | AnthropicUrlImageSource;

export interface AnthropicImageBlock {
  type: "image";
  source: AnthropicImageSource;
  cache_control?: AnthropicCacheControl;
}

export interface AnthropicToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
  cache_control?: AnthropicCacheControl;
}

export type AnthropicToolResultContent =
  string | Array<AnthropicTextBlock | AnthropicImageBlock>;

export interface AnthropicToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content?: AnthropicToolResultContent;
  is_error?: boolean;
  cache_control?: AnthropicCacheControl;
}

export interface AnthropicThinkingBlock {
  type: "thinking";
  thinking: string;
  signature?: string;
}

export interface AnthropicRedactedThinkingBlock {
  type: "redacted_thinking";
  data: string;
}

export type AnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicToolUseBlock
  | AnthropicToolResultBlock
  | AnthropicThinkingBlock
  | AnthropicRedactedThinkingBlock;

export type AnthropicSystemBlock = AnthropicTextBlock;

export interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | AnthropicContentBlock[];
}

export interface AnthropicToolDefinition {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
  cache_control?: AnthropicCacheControl;
}

export type AnthropicToolChoice =
  | { type: "auto"; disable_parallel_tool_use?: boolean }
  | { type: "any"; disable_parallel_tool_use?: boolean }
  | { type: "none" }
  | { type: "tool"; name: string; disable_parallel_tool_use?: boolean };

export type AnthropicThinkingConfig =
  | { type: "enabled"; budget_tokens?: number }
  | { type: "adaptive"; budget_tokens?: number }
  | { type: "disabled" };

export interface AnthropicRequestMetadata {
  user_id?: string;
  [key: string]: unknown;
}

export interface AnthropicMessagesRequest {
  model: string;
  messages: AnthropicMessage[];
  max_tokens: number;
  system?: string | AnthropicSystemBlock[];
  tools?: AnthropicToolDefinition[];
  tool_choice?: AnthropicToolChoice;
  temperature?: number;
  top_p?: number;
  top_k?: number;
  stop_sequences?: string[];
  stream?: boolean;
  thinking?: AnthropicThinkingConfig;
  metadata?: AnthropicRequestMetadata;
}

/**
 * Validated DTO for `POST /v1/messages` compatible with NestJS global
 * `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`.
 * Deep structural validation of content blocks, tools, tool_choice, and thinking
 * runs inside `translateAnthropicRequest` to return protocol-native errors.
 */
export class AnthropicMessagesRequestDto {
  @ApiProperty({ description: "Model name or gateway alias", maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  model: string;

  @ApiProperty({ description: "Anthropic conversation messages array" })
  @IsArray()
  messages: unknown[];

  @ApiProperty({
    type: Number,
    description: "Maximum output tokens to generate",
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  max_tokens: number;

  @ApiPropertyOptional({
    description: "System prompt string or array of text content blocks",
  })
  @IsOptional()
  @Allow()
  system?: unknown;

  @ApiPropertyOptional({
    type: [Object],
    description: "Tool definitions using Anthropic input_schema shape",
  })
  @IsOptional()
  @IsArray()
  tools?: unknown[];

  @ApiPropertyOptional({
    description: "Anthropic tool_choice object (auto | any | none | tool)",
  })
  @IsOptional()
  @Allow()
  tool_choice?: unknown;

  @ApiPropertyOptional({
    type: Number,
    description:
      "Sampling temperature (auto-stripped when thinking is enabled)",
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
    description:
      "Nucleus sampling top_p (auto-stripped when thinking is enabled)",
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  top_p?: number;

  @ApiPropertyOptional({
    type: Number,
    description:
      "Top-k sampling parameter (auto-stripped when thinking is enabled)",
    minimum: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  top_k?: number;

  @ApiPropertyOptional({
    type: [String],
    description: "Custom stop sequences",
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  stop_sequences?: string[];

  @ApiPropertyOptional({
    type: Boolean,
    description: "Stream response as Anthropic SSE events",
  })
  @IsOptional()
  @IsBoolean()
  stream?: boolean;

  @ApiPropertyOptional({
    description:
      "Extended thinking configuration ({ type: 'enabled', budget_tokens })",
  })
  @IsOptional()
  @Allow()
  thinking?: unknown;

  @ApiPropertyOptional({
    description: "Optional request metadata (e.g. { user_id })",
  })
  @IsOptional()
  @Allow()
  metadata?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "Optional Anthropic SDK service tier hint",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  service_tier?: string;
}

/** Canonical AutoCodeFlow gateway chat request enriched with reasoning effort metadata. */
export interface CanonicalAnthropicChatRequest extends GatewayChatRequest {
  reasoningEffort?: AnthropicReasoningEffort;
  stopSequences?: string[];
}

export interface TranslatedAnthropicRequest {
  request: CanonicalAnthropicChatRequest;
  model: string;
  stream: boolean;
  thinkingEnabled: boolean;
  thinkingBudgetTokens?: number;
  reasoningEffort?: AnthropicReasoningEffort;
  /** Sampling parameters automatically stripped because thinking was enabled. */
  strippedParams: string[];
  userId?: string;
}

export type AnthropicStopReason =
  "end_turn" | "max_tokens" | "stop_sequence" | "tool_use";

export interface AnthropicUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export type AnthropicResponseContentBlock =
  AnthropicThinkingBlock | AnthropicTextBlock | AnthropicToolUseBlock;

export interface AnthropicMessageResponse {
  id: string;
  type: "message";
  role: "assistant";
  model: string;
  content: AnthropicResponseContentBlock[];
  stop_reason: AnthropicStopReason | null;
  stop_sequence: string | null;
  usage: AnthropicUsage;
}

export type AnthropicErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "permission_error"
  | "not_found_error"
  | "rate_limit_error"
  | "api_error"
  | "overloaded_error";

export interface AnthropicErrorResponse {
  type: "error";
  error: {
    type: AnthropicErrorType;
    message: string;
  };
}

export type AnthropicSseEventName =
  | "message_start"
  | "content_block_start"
  | "content_block_delta"
  | "content_block_stop"
  | "message_delta"
  | "message_stop"
  | "ping"
  | "error";

export interface AnthropicSseFrame<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  event: AnthropicSseEventName;
  data: T;
}

/** Canonical upstream completion payload used to build Anthropic message responses. */
export interface CanonicalCompletionOutput {
  id?: string;
  model: string;
  content: string;
  reasoning?: string;
  toolCalls?: ToolCall[];
  finishReason?: string;
  maxTokens?: number;
  usage: {
    tokensIn: number;
    tokensOut: number;
    cachedTokens?: number;
    cacheCreationTokens?: number;
  };
}
