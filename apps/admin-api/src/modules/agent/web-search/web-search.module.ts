import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { SecretsCryptoModule } from "../../../common/secrets/secrets-crypto.module";
import { SystemConfigModule } from "../../config/config.module";
import { WebSearchController } from "./web-search.controller";
import { WebSearchService } from "./web-search.service";
import { WebSearchToolHandler } from "./web-search-tool.handler";

/**
 * W44-13（r78 G9）：企业受控 Web 检索独立模块。
 *
 * 依赖均为叶级基础模块（`ConfigModule` / `SystemConfigModule` /
 * `SecretsCryptoModule`），与 `AgentModule` 零循环依赖，可直接挂入
 * `AgentModule.imports` 或 `AppModule.imports`。
 */
@Module({
  imports: [ConfigModule, SystemConfigModule, SecretsCryptoModule],
  controllers: [WebSearchController],
  providers: [WebSearchService, WebSearchToolHandler],
  exports: [WebSearchService, WebSearchToolHandler],
})
export class WebSearchModule {}
