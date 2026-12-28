import { Module } from "@nestjs/common";

import { ToolReplaySandboxController } from "./tool-replay-sandbox.controller";
import { ToolSandboxRawBodyInterceptor } from "./tool-replay-sandbox.interceptor";
import { ToolReplaySandboxService } from "./tool-replay-sandbox.service";

/**
 * Interactive Tool-Call Dry-Run Sandbox & Multi-Layer Policy Pre-Check module.
 *
 * Zero database migrations, zero entity registrations, zero circular module
 * dependencies: reads existing governance tables via optional `DataSource`
 * parameterized SELECT queries with fail-open degradation. Directly importable
 * into `AppModule`.
 */
@Module({
  controllers: [ToolReplaySandboxController],
  providers: [ToolReplaySandboxService, ToolSandboxRawBodyInterceptor],
  exports: [ToolReplaySandboxService],
})
export class ToolReplaySandboxModule {}
