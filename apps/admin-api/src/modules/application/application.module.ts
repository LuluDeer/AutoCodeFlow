import { Module, forwardRef } from "@nestjs/common";
import { TypeOrmModule, getRepositoryToken } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { ExecutorService } from "../executor/executor.service";
import { ExecutorBindingService } from "../executor/executor-binding.service";
import { AuditService } from "../audit/audit.service";
import { NotificationService } from "../notification/notification.service";
import { Application } from "./entities/application.entity";
import { AppDeployment } from "./entities/app-deployment.entity";
import { ApplicationVersion } from "./entities/application-version.entity";
// X-10：应用灰度批次持久化台账（deployment_rollouts）。
import { DeploymentRollout } from "./entities/deployment-rollout.entity";
// R4（§4.1A）：不可变部署事件表（部署域动作追溯，纯旁路记录）。
import { AppDeploymentEvent } from "./entities/app-deployment-event.entity";
// MUTEX-01：互斥组配置实体（组 CRUD + 应用挂组）。
import { MutexGroup } from "./entities/mutex-group.entity";
// SEC-3：应用发布 webhook 的投递幂等账本（(scope, deliveryKey) 唯一仲裁）。
import { WebhookDelivery } from "./entities/webhook-delivery.entity";
// ADR-013：应用成员分享（viewer / editor，迁移 1790000000453）。
import { ApplicationShare } from "./entities/application-share.entity";
import { ApplicationService } from "./application.service";
import {
  APPLICATION_SERVICE_OPTIONAL_DEPS,
  type ApplicationServiceOptionalDeps,
} from "./application-service-optional-deps";
import { ApplicationShareService } from "./application-share.service";
// SEC-R3-4：CI 发布回调去重（每模块自带实例，与 task/notification 同款）
import { RedisLockService } from "../../common/services/redis-lock.service";
import { ApplicationController } from "./application.controller";
import { AppDeploymentService } from "./app-deployment.service";
import { AppDeploymentController } from "./app-deployment.controller";
import { MutexGroupService } from "./mutex-group.service";
import { MutexGroupController } from "./mutex-group.controller";
// SEC-3：投递去重服务 + 其保留期清理（每日 cron + LeaderGate + 分批删除）。
import { WebhookDeliveryService } from "./webhook-delivery.service";
import { WebhookDeliveryRetentionService } from "./webhook-delivery-retention.service";
import { TaskModule } from "../task/task.module";
import { ExecutorModule } from "../executor/executor.module";
import { AiModule } from "../ai/ai.module";
// DEP-04: 审批决策审计（deployment.approve/reject/cancel 留痕）。
import { AuditModule } from "../audit/audit.module";
// DEEP-AUDIT B·4.3: 应用删除的执行器清理扇出失败附通知（NotificationModule
// 无环：仅依赖 AuditModule/TypeOrm/Config，不回指 application 域）。
import { NotificationModule } from "../notification/notification.module";
// P7d（候选包 → 应用）：POST /applications/from-candidate-package 需要按 id 读
// executor_packages 行。该模块只 import ExecutorModule / SystemConfigModule /
// UsersModule（均不回指 ApplicationModule），故这里**不需要 forwardRef**。
import { ExecutorPackageModule } from "../executor-package/executor-package.module";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Application,
      AppDeployment,
      ApplicationVersion,
      MutexGroup,
      AppDeploymentEvent,
      WebhookDelivery,
      DeploymentRollout,
      ApplicationShare,
    ]),
    forwardRef(() => TaskModule),
    ExecutorModule,
    AiModule,
    AuditModule,
    NotificationModule,
    ExecutorPackageModule,
  ],
  controllers: [
    ApplicationController,
    AppDeploymentController,
    MutexGroupController,
  ],
  providers: [
    // R88-B3: 7 个 @Optional 协作者聚合注入对象（构造器位置参数 10 → 4）。
    // 逐项 optional：token 缺席时该项为 undefined ⇒ service 侧 ?? null 走既有降级。
    {
      provide: APPLICATION_SERVICE_OPTIONAL_DEPS,
      useFactory: (
        deploymentRepo: Repository<AppDeployment> | null,
        executorService: ExecutorService | null,
        audit: AuditService | null,
        versionRepo: Repository<ApplicationVersion> | null,
        notificationService: NotificationService | null,
        bindings: ExecutorBindingService | null,
        shareRepo: Repository<ApplicationShare> | null,
      ): ApplicationServiceOptionalDeps => ({
        deploymentRepo,
        executorService,
        audit,
        versionRepo,
        notificationService,
        bindings,
        shareRepo,
      }),
      inject: [
        { token: getRepositoryToken(AppDeployment), optional: true },
        { token: ExecutorService, optional: true },
        { token: AuditService, optional: true },
        { token: getRepositoryToken(ApplicationVersion), optional: true },
        { token: NotificationService, optional: true },
        { token: ExecutorBindingService, optional: true },
        { token: getRepositoryToken(ApplicationShare), optional: true },
      ],
    },
    ApplicationService,
    ApplicationShareService,
    AppDeploymentService,
    MutexGroupService,
    // SEC-3：controller 用它判断同一 delivery id 是否重复投递。
    WebhookDeliveryService,
    // SEC-3：过期账本清理（@Cron + LeaderGate 门禁，ARCH-31 §5）。
    WebhookDeliveryRetentionService,
    RedisLockService,
  ],
  // MUTEX-01：MutexGroupService 一并导出——agent 侧 ToolBinderService 要把它
  // 绑成 list/create/update/delete_mutex_group 四个工具执行体（与
  // ApplicationService/AppDeploymentService 同一条注入路径）。
  exports: [
    ApplicationService,
    ApplicationShareService,
    AppDeploymentService,
    MutexGroupService,
  ],
})
export class ApplicationModule {}
