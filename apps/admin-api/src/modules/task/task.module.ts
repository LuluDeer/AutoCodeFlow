import { Module, forwardRef } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { BullModule } from "@nestjs/bullmq";
import { TaskController } from "./task.controller";
import { TaskBatchController } from "./task-batch.controller";
import { TaskWebhookController } from "./task-webhook.controller";
import { TaskDagChainController } from "./task-dag-chain.controller";
import { TaskWebhookService } from "./task-webhook.service";
import { ExecutionCallbackController } from "./execution-callback.controller";
import { ExecutionCallbackMetricsService } from "./execution-callback-metrics.service";
import { TaskService } from "./task.service";
import { TaskProcessor } from "./task.processor";
import { Task } from "./entities/task.entity";
import { TaskExecution } from "./entities/task-execution.entity";
import { ExecutionLogLine } from "./entities/execution-log-line.entity";
import { TaskVersion } from "./entities/task-version.entity";
// OBS-04: execution_reports 读侧（metrics 模块实体跨模块注册——TypeORM
// forFeature 只取连接与元数据，无运行时依赖环；MetricsModule 同样只注册）
import { ExecutionReport } from "../metrics/entities/execution-report.entity";
// TASK-PROJ-01: 归属项目写面校验需读 projects 行（存在性判定）。与上方
// ExecutionReport 同款跨模块 forFeature——只取连接与元数据，无运行时依赖环。
import { Project } from "../project/project.entity";
// ARTIFACTS-INDEX-46: 产物元数据索引表（终态回调写点双轨写——jsonb 清单与新表
// 同位置写入，见 task.service.handleCallback）。同款跨模块 forFeature，无运行时依赖环。
import { ExecutionArtifactRow } from "../artifacts/entities/execution-artifact.entity";
import { LogRetentionCleanupService } from "./log-retention/log-retention-cleanup.service"; // Stream D/DB-002
// E-02（D-34）：TASK_LOG_READ_SCOPE=compat 的 SUNSET 到期启动检查（只告警不阻断）。
import { TaskLogReadScopeService } from "./task-log-read-scope.service";
import { S3LogObjectRetentionService } from "./log-retention/s3-log-object-retention.service"; // WIKI-LOG-S3GC
// FIX-4.2: webhook 同步等待的终态唤醒（Redis pub/sub，发布侧 task.service/
// task.processor，订阅侧 task-webhook.service；轮询兜底仍保留）。
import { ExecutionWakeService } from "./execution-wake.service";
// FIX-3.1: 超时预警的每执行至多一次 SETNX 闸（TaskService 消费；与
// scheduler.module 各自提供独立实例——RedisLockService 无共享状态）。
import { RedisLockService } from "../../common/services/redis-lock.service";
import { IdempotencyService } from "../../common/services/idempotency.service";
import { ExecutorModule } from "../executor/executor.module";
import { AiModule } from "../ai/ai.module";
import { NotificationModule } from "../notification/notification.module";
import { AuditModule } from "../audit/audit.module";
import { SchedulerModule } from "../scheduler/scheduler.module";
import { SystemConfigModule } from "../config/config.module";
// E-02（D-33）：日志读面 owner 档需要 ProjectAccessService（项目 editor+ 放行）。
// 此前 TaskModule 未 import ProjectsModule，@Optional 的 projectAccess 在**生产
// 装配里恒为 null**（真栈实测：TASK_PROJ_ASSIGN_ADMIN_ONLY / owner 档无法识别
// 项目 editor）。ProjectsModule 不 import TaskModule，无环；exports 已含该服务。
import { ProjectsModule } from "../project/projects.module";
// SEC-02: 任务级 secrets 落库加密（无状态 provider，task/executor 两模块共用）
import { SecretsCryptoService } from "../../common/utils/secret-crypto.util.service";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Task,
      TaskExecution,
      ExecutionLogLine,
      TaskVersion,
      // OBS-04: 执行报告读侧（execution_reports 表；写方 MetricsService）
      ExecutionReport,
      // TASK-PROJ-01: 归属项目存在性校验（projects 表；写方 ProjectsService）
      Project,
      // ARTIFACTS-INDEX-46: 产物索引行（写方 TaskService.handleCallback 双轨写）
      ExecutionArtifactRow,
    ]),
    BullModule.registerQueue({ name: "task-queue" }),
    // forwardRef：SEC-02 起 ExecutorModule 反向 import 本模块（取
    // SecretsCryptoService export），与既有 ExecutorModule 引用成环——
    // 两端模块级 forwardRef 解开（详见 executor.module 同位置注释）。
    forwardRef(() => ExecutorModule),
    AiModule,
    NotificationModule,
    AuditModule,
    forwardRef(() => SchedulerModule),
    SystemConfigModule,
    // E-02：ProjectAccessService（owner 档项目 editor+ 判定 / TASK-PROJ-01 归属校验）。
    ProjectsModule,
  ],
  controllers: [
    TaskController,
    TaskBatchController,
    // FEAT-21: 任务 webhook 入站触发（公开机器面，/webhooks/tasks/:taskId）
    TaskWebhookController,
    // DAG 根节点链式触发（POST /tasks/dag/trigger-roots）
    TaskDagChainController,
    ExecutionCallbackController,
  ],
  providers: [
    TaskService,
    // FEAT-21: webhook 触发/管理服务（复用 TaskService.trigger 走 triggerType="webhook"）
    TaskWebhookService,
    TaskProcessor,
    // SEC-02: secrets 加密服务（Key 生命周期：env SEC_SECRETS_KEY，未配置降级明文）
    SecretsCryptoService,
    LogRetentionCleanupService,
    // E-02（D-34）：compat 档 SUNSET 到期检查（启动时 logger.error + gauge）。
    TaskLogReadScopeService,
    // WIKI-LOG-S3GC: S3 日志对象保留期回收（每日 03:35，与 03:30 DB 行清理
    // / 03:45 产物清理错峰——独立 cron 入口互不阻塞）
    S3LogObjectRetentionService,
    // N32: callback 401 分类计数（controller 埋点，MetricsModule 的
    // Prometheus 抓取端读取快照——单一实例经 exports 共享）。
    ExecutionCallbackMetricsService,
    // FIX-4.2: 终态唤醒通道（webhook wait 事件化）。
    ExecutionWakeService,
    // FIX-3.1: 超时预警 SETNX 闸（TaskService 注入）。
    RedisLockService,
    IdempotencyService,
  ],
  exports: [TaskService, ExecutionCallbackMetricsService, SecretsCryptoService],
})
export class TaskModule {}
