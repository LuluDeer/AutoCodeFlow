import { Module, forwardRef } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { BullModule } from "@nestjs/bullmq";

import { SOP_CLARIFY_PORT } from "../agent/tools/sop-clarify.port";

import { Sop } from "./entities/sop.entity";
import { SopVersion } from "./entities/sop-version.entity";
import { SopAssignment } from "./entities/sop-assignment.entity";
import { SopClarification } from "./entities/sop-clarification.entity";
import { AgentMedia } from "./entities/agent-media.entity";
import { SopService } from "./sop.service";
import { SopMediaService } from "./sop-media.service";
// R280：跨 SOP 的待答复澄清聚合（只读；SopClarification/SopAssignment/Sop 三个
// 仓储已在下方 TypeOrmModule.forFeature 里，无需新增 imports）。
import { SopClarificationInboxService } from "./sop-clarification-inbox.service";
// R286：滞留 blocked 工单的只读观测（只读；Sop/SopAssignment/SopClarification
// 三个仓储已在下方 TypeOrmModule.forFeature 里，无需新增 imports）。
import { SopAssignmentLagService } from "./sop-assignment-lag.service";
// R289：单条指派人工处置（取消未结束指派；SopAssignment 与 AuditModule 已装配）。
import { SopAssignmentActionsService } from "./sop-assignment-actions.service";
import { AgentMediaRetentionService } from "./agent-media-retention.service";
import { SopController } from "./sop.controller";
import { SopCollabController } from "./sop-collab.controller";
import { SopValidateController } from "./sop-validate.controller";
import { AgentModule } from "../agent/agent.module";
import { ExecutorModule } from "../executor/executor.module";
import { NotificationModule } from "../notification/notification.module";
import { AiModule } from "../ai/ai.module";
import { ExecutorPackageModule } from "../executor-package/executor-package.module";
import { SchedulerModule } from "../scheduler/scheduler.module";
// R41-A1（R34-A1 遗留②）：关键动作审计落库（AuditModule exports AuditService）。
import { AuditModule } from "../audit/audit.module";
import { AGENT_QUEUE_NAME } from "../agent/runtime/agent.processor";

/**
 * P5/P6（agent-and-deployment）：SOP 协议模块。
 *
 * ## 与 agent 模块的双向 forwardRef
 * 本模块需要 `AgentSessionService`（澄清上报时起 sop_review 会话）与
 * agent-jobs 队列；agent 模块的 `ToolBinderService` 又需要 `SopService`
 * （绑定 6 个 SOP 工具的执行体）。这是**装配期**的环（与 task/application
 * 的既有 forwardRef 同款），不是运行期调用环——SOP 的读写由 controller /
 * 工具体触发，Agent 循环只消费工具。
 *
 * ## 队列
 * `BullModule.registerQueue(AGENT_QUEUE_NAME)` 与 agent.module 注册的是
 * **同一条** agent-jobs 队列（同名 provider 共享实例）——澄清触发的
 * sop_review 会话与其它会话排同一条队、共享并发上限 2。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Sop,
      SopVersion,
      SopAssignment,
      SopClarification,
      AgentMedia,
    ]),
    forwardRef(() => AgentModule),
    ExecutorModule,
    NotificationModule,
    // P6 超时治理：leader 门禁复用 SchedulerService（与 AgentTrigger 同款）
    SchedulerModule,
    // P7a 续批：LLM relay（执行器 Agent 的推理经中台代跑，key 不出服务端）
    AiModule,
    // P7d 前半：候选应用包交付——复用既有包校验链（SEC-05 zip bomb 等）
    ExecutorPackageModule,
    // R41-A1：SOP 的写动作（发布/指派/澄清/答复/完成）落审计行。
    // 无环：AuditModule 只依赖 TypeOrm/Config/LeaderGate，不回指 sop 域。
    AuditModule,
    BullModule.registerQueue({ name: AGENT_QUEUE_NAME }),
  ],
  controllers: [SopValidateController, SopController, SopCollabController],
  providers: [
    SopService,
    // ARCH-03：把 SopService 绑到 agent 工具层的 SOP_CLARIFY_PORT 端口。
    { provide: SOP_CLARIFY_PORT, useExisting: SopService },
    SopMediaService,
    AgentMediaRetentionService,
    // R280：SopController 的 `clarificationsInbox` 注入源。
    SopClarificationInboxService,
    // R286：SopController 的 `assignmentLag` 注入源（只读观测，不写库）。
    SopAssignmentLagService,
    // R289：SopController 的 `assignmentActions` 注入源（单条取消条件写）。
    SopAssignmentActionsService,
  ],
  exports: [SopService, SOP_CLARIFY_PORT],
})
export class SopModule {}
