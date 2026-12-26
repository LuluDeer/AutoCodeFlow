import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { NotificationTemplate } from "./notification-template.entity";
import { NotificationTemplatesController } from "./notification-templates.controller";
import { NotificationTemplatesService } from "./notification-templates.service";

/**
 * W44-10（r78 K8）：企业通知模板子模块。
 *
 * 导出 `NotificationTemplatesService` 以便 `NotificationModule` 或 `AppModule` 装配后，
 * 发送链可直接注入调用 `renderForEvent(eventType, channel, vars)`。
 */
@Module({
  imports: [TypeOrmModule.forFeature([NotificationTemplate])],
  controllers: [NotificationTemplatesController],
  providers: [NotificationTemplatesService],
  exports: [NotificationTemplatesService],
})
export class NotificationTemplatesModule {}
