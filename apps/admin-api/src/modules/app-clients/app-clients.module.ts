import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AppClient } from "./entities/app-client.entity";
import { AppClientsService } from "./app-clients.service";
import { AppClientsController } from "./app-clients.controller";
import { AuditModule } from "../audit/audit.module";

/**
 * 接入客户端注册表（P0-1：应用注册表 + 精确回调白名单）。
 *
 * ## 为什么不需要 `@Global()`
 *
 * `ApiKeysModule` 之所以必须全局，是因为它把 `API_KEY_AUTH_FACADE` 注入**全局**
 * `JwtAuthGuard`（见该模块头注的实测矩阵）。本模块不参与任何守卫分支——它只
 * 提供 `AppClientsService` 给将来的授权码流程（P0-2）与令牌端点**同进程内**
 * 消费，届时在那一侧 import 本模块即可，不需要全局可见性。
 *
 * ## 接线（`app.module.ts` 归集成方改，两行）
 *
 *   import { AppClientsModule } from "./modules/app-clients/app-clients.module";
 *   …imports: [ …, AppClientsModule ]
 */
@Module({
  imports: [TypeOrmModule.forFeature([AppClient]), AuditModule],
  controllers: [AppClientsController],
  providers: [AppClientsService],
  exports: [AppClientsService],
})
export class AppClientsModule {}
