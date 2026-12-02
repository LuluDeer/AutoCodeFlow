import { Module, forwardRef } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { BullModule } from "@nestjs/bullmq";
import { ExecutorController } from "./executor.controller";
import { ExecutorService } from "./executor.service";
// Round3 D2：设备-用户关联（D1 提供 service/entity，本模块负责装配）。
import { ExecutorBindingService } from "./executor-binding.service";
import { ExecutorUserBinding } from "./entities/executor-user-binding.entity";
import { ExecutorOwnershipGuard } from "./executor-binding.guard";
// AgentApproval 复用：AgentModule 未导出该服务，且 AgentModule 已 forwardRef
// import ExecutorModule；此处本地 provider，避免反向模块环。实体需登记仓储。
import { AgentApprovalsService } from "../agent/runtime/agent-approvals.service";
import { AgentApproval } from "../agent/entities/agent-approval.entity";
import { ExecutorTokenCacheSyncService } from "./token-cache-sync.service";
// ARCH-32: pull 模式派发队列（Redis per-executor List，ADR-015）
import { ExecutorPullService } from "./executor-pull.service";
// correctness #3 收口（2026-12-02）：广播释放闸的 SETNX 依赖；本仓惯例是
// 「每个模块各提供一份 RedisLockService」（无共享状态，见 task.module.ts:32 注释）。
import { RedisLockService } from "../../common/services/redis-lock.service";
import { Executor } from "./entities/executor.entity";
// FEAT-04: metrics history read side for GET /executors/:id/metrics `history`
import { ExecutorMetricsHistory } from "./entities/executor-metrics-history.entity";
// R3-A（部署模型评审 §4.3）：设备级应用版本事实（心跳 deployedApps 落库 +
// getReleases devices 读面 + 派发版本跟随的事实源）。
import { ExecutorAppVersion } from "./entities/executor-app-version.entity";
import { Task } from "../task/entities/task.entity";
import { TaskExecution } from "../task/entities/task-execution.entity";
// python_task_multiversion（WS2 · CONTRACT §2.4/§3.1）：派发时解析 zip 渠道
// 任务的 `applications.packageUrl`（只加 Repository，**不** import
// ApplicationModule——后者反向 import 了 TaskModule + ExecutorModule，引入
// 模块环；实体注册走 TypeOrmModule.forFeature 即可）。
import { Application } from "../application/entities/application.entity";
// ARCH-35 P1（生产事故 2026-09-23）：派发时读取「该应用部署在哪台执行器」。
// 与上方 Application 同理只加 Repository、不 import ApplicationModule
// （后者反向 import TaskModule + ExecutorModule，引入模块环）。AppDeployment
// 自带 @ManyToOne(() => Application)，但那是**实体关系**而非模块依赖——
// TypeORM 解析关系只需 Application 实体已被 forFeature 注册（上一行即是）。
import { AppDeployment } from "../application/entities/app-deployment.entity";
// FEAT-22 方案 B（版本跟随部署）：application_versions 只读——派发命中部署
// 设备时按 deployedVersion 取当版快照的 packageUrl。与上方 AppDeployment
// 同理只加 Repository、不 import ApplicationModule（避免模块环）。
import { ApplicationVersion } from "../application/entities/application-version.entity";
// MUTEX-01：互斥组实体（只读消费，见下方 forFeature 注）。
import { MutexGroup } from "../application/entities/mutex-group.entity";
import { NotificationModule } from "../notification/notification.module";
import { SystemConfigModule } from "../config/config.module";
// SEC-02: dispatch 时解密 task.secrets 与 params 合并注入执行器 env
// （SecretsCryptoService 由 TaskModule export 提供，无需在此声明 provider）
import { TaskModule } from "../task/task.module";
// AUTH-05: 高危操作（rotate-token / 删除执行器）审计留痕（AuditModule
// export AuditService；@Optional 注入保证存量单测装配兼容）
import { AuditModule } from "../audit/audit.module";
// N-02③（ADR-013 2026-10-02 温和下放）：executor 元数据面写权限判定用
// ProjectAccessService（ProjectsModule export）。controller 侧 @Optional+
// fail-closed（缺席退化仅 ADMIN），但生产装配**必须**在本模块 imports 提供
// 它——本 import 是温和下放生效的前提，禁止省略。
import { ProjectsModule } from "../project/projects.module";

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Executor,
      Task,
      TaskExecution,
      ExecutorMetricsHistory,
      // R3-A（§4.3）：executor_app_versions（心跳落库 + 读面/派发消费）。
      ExecutorAppVersion,
      // python_task_multiversion（WS2）：packageUrl 解析（只读）。
      Application,
      // ARCH-35 P1：部署归属偏好（只读 app_deployments，见上方 import 注）。
      AppDeployment,
      // FEAT-22 方案 B：版本跟随部署（只读 application_versions 快照）。
      ApplicationVersion,
      // MUTEX-01：互斥组配置（只读，组内并发数；只加 Repository 不 import
      // ApplicationModule，避免模块环——与上方 Application 同理）。
      MutexGroup,
      // Round3 D1/D2：绑定行仓储 + AgentApproval（复用审批状态机）。
      ExecutorUserBinding,
      AgentApproval,
    ]),
    BullModule.registerQueue({ name: "task-queue" }),
    NotificationModule,
    SystemConfigModule,
    // SEC-02: SecretsCryptoService 注入 TaskModule export 的单例（key
    // 生命周期全进程一致；本地 providers 声明在此冗余，勿加回）。
    // forwardRef：TaskModule 自初始提交即 import ExecutorModule，SEC-02
    // 反向引入形成模块环——e2e bootstrap 实证 require 顺序敏感（task 先
    // 加载时本模块 imports 元数据拿到 undefined）。与 task↔scheduler 环
    // 同款解法：两端模块级 forwardRef + 跨环 provider 注入显式
    // @Inject(forwardRef())。
    forwardRef(() => TaskModule),
    // AUTH-05: AuditService（executor.rotate_token / executor.delete 审计）
    AuditModule,
    // N-02③: ProjectAccessService（executor 元数据面项目角色判定，见上注）
    ProjectsModule,
  ],
  // 注：原 InstallCmdController 与 ExecutorController 重复注册了
  // GET /executors/install-cmd（前者运行时不可达），已作为死代码删除，
  // 其 shell 转义实现合并进 ExecutorService.getInstallCmd()。
  controllers: [ExecutorController],
  // ConfigService is global (ConfigModule.forRoot isGlobal:true) so no extra import needed
  providers: [
    ExecutorService,
    ExecutorPullService,
    ExecutorTokenCacheSyncService,
    ExecutorBindingService,
    AgentApprovalsService,
    ExecutorOwnershipGuard,
    RedisLockService,
  ],
  // Round4 O1：ApplicationModule 的 4 个设备侧写端点以 @UseGuards(Class) 复用
  // 同一 guard 实例；显式导出避免 enhancer 在宿主模块被二次实例化。
  exports: [ExecutorService, ExecutorBindingService, ExecutorOwnershipGuard],
})
export class ExecutorModule {}
