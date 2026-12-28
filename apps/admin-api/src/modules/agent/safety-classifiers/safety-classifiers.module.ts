import { Module } from "@nestjs/common";

import { SafetyClassifiersController } from "./safety-classifiers.controller";

/**
 * Agent 零 I/O 安全分类器与结构化输出校验模块。
 *
 * 零数据库迁移、零实体注册、零循环依赖，可直接由 `AppModule` 导入。
 */
@Module({
  controllers: [SafetyClassifiersController],
})
export class SafetyClassifiersModule {}
