import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { InboundEmailDelivery } from "./entities/inbound-email-delivery.entity";
import { InboundEmailTrigger } from "./entities/inbound-email-trigger.entity";
import { InboundEmailController } from "./inbound-email.controller";
import { InboundEmailService } from "./inbound-email.service";

/**
 * 入站认证邮件（IMAP）触发器与受限读取接入模块（`InboundEmailModule`）。
 *
 * 依赖边界极简且零循环依赖：
 *  - 注册 `TypeOrmModule.forFeature([InboundEmailTrigger, InboundEmailDelivery])`；
 *  - 全局 `AuditService` 以 `@Optional()` 注入；
 *  - 导出 `InboundEmailService`，供 IMAP 轮询器或调度桥接层调用 `processInboundEmail(...)`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([InboundEmailTrigger, InboundEmailDelivery]),
  ],
  controllers: [InboundEmailController],
  providers: [InboundEmailService],
  exports: [InboundEmailService],
})
export class InboundEmailModule {}
