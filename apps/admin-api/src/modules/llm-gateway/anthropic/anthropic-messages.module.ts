import { Module } from "@nestjs/common";
import { AiModule } from "../../ai/ai.module";
import { LlmGatewayKeyGuard } from "../llm-gateway-key.guard";
import { LlmGatewayModule } from "../llm-gateway.module";
import { AnthropicMessagesController } from "./anthropic-messages.controller";

/**
 * Standalone NestJS module exposing the Anthropic `/v1/messages` multi-protocol
 * gateway bridge (`POST /api/v1/messages`).
 *
 * Register in `AppModule.imports` (zero DB migrations required).
 */
@Module({
  imports: [AiModule, LlmGatewayModule],
  controllers: [AnthropicMessagesController],
  providers: [LlmGatewayKeyGuard],
})
export class AnthropicMessagesModule {}
