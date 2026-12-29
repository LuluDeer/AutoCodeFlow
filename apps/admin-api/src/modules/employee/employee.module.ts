import { Module, forwardRef } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { BullModule } from "@nestjs/bullmq";
import { Employee } from "./entities/employee.entity";
import { EmployeeVersion } from "./entities/employee-version.entity";
import { EmployeeTrigger } from "./entities/employee-trigger.entity";
import { EmployeeTriggerRun } from "./entities/employee-trigger-run.entity";
import { EmployeeGrant } from "./entities/employee-grant.entity";
import { EmployeeGrantRequest } from "./entities/employee-grant-request.entity";
import { EmployeeFavorite } from "./entities/employee-favorite.entity";
import { EmployeeTaskBoard } from "./entities/employee-task-board.entity";
import { AuditAction } from "./entities/audit-action.entity";
import { AgentThread } from "./entities/agent-thread.entity";
import { EmployeeClone } from "./entities/employee-clone.entity";
import { EmployeeDecision } from "./entities/employee-decision.entity";
import { ProjectMember } from "../project/entities/project-member.entity";
import { EmployeeIdentityBlockService } from "./identity/employee-identity-block.service";
import { Capability } from "../capability/entities/capability.entity";
import { EmployeeService } from "./employee.service";
import { EmployeeVersionService } from "./employee-version.service";
import { EmployeeTriggerService } from "./trigger/employee-trigger.service";
import { EmployeeRunService } from "./trigger/employee-run.service";
import { EmployeeTriggerRunService } from "./trigger/employee-trigger-run.service";
import { EmployeeTriggerRunController } from "./trigger/employee-trigger-run.controller";
import { EmployeeController } from "./employee.controller";
import { EmployeeGrantController } from "./employee-grant.controller";
import { EmployeeGrantService } from "./employee-grant.service";
import { EmployeeGrantRequestController } from "./employee-grant-request.controller";
import { EmployeeGrantRequestService } from "./employee-grant-request.service";
import { EmployeeGrantExpiryService } from "./employee-grant-expiry.service";
import { EmployeeEvaluationService } from "./evaluation/employee-evaluation.service";
// Wave 34 · W34-5：归档停机（三步副作用）+ 离职清单只读盘点。
import { EmployeeOffboardingService } from "./offboarding/employee-offboarding.service";
import { EmployeeOffboardingController } from "./offboarding/employee-offboarding.controller";
// Wave 34 · W34-1：工作项读端口的唯一实现（自注册到 agent 工具层的端口 setter）。
import { WorkItemReadPortAdapter } from "./objects/work-item-read.port";
import { EmployeeThreadService } from "./employee-thread.service";
import { EmployeeThreadSweepService } from "./employee-thread-sweep.service";
import { EmployeeUsageService } from "./employee-usage.service";
// Wave 40 · W40-12：员工本人 / 主管的「我的用量」读面（USER 起，非 ADMIN-only）。
import { EmployeeSelfUsageService } from "./employee-self-usage.service";
import { EmployeeSelfUsageController } from "./employee-self-usage.controller";
import { EmployeeTriggerVisibilityService } from "./employee-trigger-visibility.service";
import { EmployeeTriggerControlService } from "./employee-trigger-control.service";
import { EmployeeDeskController } from "./employee-desk.controller";
import { EmployeeDeskService } from "./employee-desk.service";
import { EmployeeDeskReadService } from "./employee-desk-read.service";
import { EmployeeDeskDayService } from "./employee-desk-day.service";
import { EmployeeCloneController } from "./employee-clone.controller";
import { EmployeeCloneService } from "./employee-clone.service";
import { EmployeeDecisionController } from "./decision/employee-decision.controller";
import { EmployeeDecisionService } from "./decision/employee-decision.service";
import { BrainDecisionService } from "./decision/brain-decision.service";
import { EmployeeTaskBoardService } from "./employee-task-board.service";
import { EmployeeProactiveReport } from "./proactive/entities/employee-proactive-report.entity";
import { EmployeeProactiveMute } from "./proactive/entities/employee-proactive-mute.entity";
import { EmployeeProactiveController } from "./proactive/employee-proactive.controller";
import { EmployeeProactiveReportService } from "./proactive/employee-proactive-report.service";
import { EmployeeProactiveSweepService } from "./proactive/employee-proactive-sweep.service";
import { EmployeeLocalFileAccessController } from "./local-file-access/employee-local-file-access.controller";
import { EmployeeLocalFileAccess } from "./local-file-access/employee-local-file-access.entity";
import { EmployeeLocalFileAccessService } from "./local-file-access/employee-local-file-access.service";
import { EmployeeLocalFileAnalysis } from "./local-file-access/employee-local-file-analysis";
import { AiModule } from "../ai/ai.module";
import { AuditModule } from "../audit/audit.module";
import { UserNotificationModule } from "../user-notification/user-notification.module";
import { AgentModule } from "../agent/agent.module";
import { SchedulerModule } from "../scheduler/scheduler.module";
import { AGENT_QUEUE_NAME } from "../agent/runtime/agent.processor";
import { BusinessObject } from "./objects/entities/business-object.entity";
import { WorkItem } from "./objects/entities/work-item.entity";
import { BusinessObjectController } from "./objects/business-object.controller";
import { WorkItemController } from "./objects/work-item.controller";
import { BusinessObjectService } from "./objects/business-object.service";
import { WorkItemService } from "./objects/work-item.service";

/**
 * 切片 A/B：数字员工实体、版本发布、触发与执行。
 *
 * 两个 CRUD service 与触发/执行 service 一并 export——后续管理页与 Agent
 * 侧读面可能复用。`AgentModule` 提供 `AgentSessionService`；`SchedulerModule`
 * 提供 leader 状态；`agent-jobs` 队列在本模块重复注册（BullMQ 模块内注入口径）。
 * AgentModule 不 import EmployeeModule，无循环依赖。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Employee,
      EmployeeVersion,
      EmployeeTrigger,
      EmployeeTriggerRun,
      EmployeeGrant,
      EmployeeGrantRequest,
      EmployeeFavorite,
      EmployeeTaskBoard,
      AuditAction,
      AgentThread,
      EmployeeClone,
      EmployeeDecision,
      Capability,
      EmployeeLocalFileAccess,
      BusinessObject,
      WorkItem,
      // Phase 3 最小主动闭环：汇报落痕 + 用户级静音开关（迁移 1790000000252）。
      EmployeeProactiveReport,
      EmployeeProactiveMute,
      // R16：员工会话 typed 身份块解析（owner 过滤需要项目成员仓储）。
      ProjectMember,
    ]),
    AiModule,
    AuditModule,
    UserNotificationModule,
    AgentModule,
    forwardRef(() => SchedulerModule),
    BullModule.registerQueue({ name: AGENT_QUEUE_NAME }),
  ],
  controllers: [
    EmployeeController,
    EmployeeGrantController,
    EmployeeGrantRequestController,
    EmployeeDeskController,
    EmployeeCloneController,
    EmployeeDecisionController,
    EmployeeLocalFileAccessController,
    BusinessObjectController,
    WorkItemController,
    EmployeeProactiveController,
    EmployeeTriggerRunController,
    // Wave 34 · W34-5：归档停机盘点（GET /employees/:id/offboarding-checklist，只读）。
    // 单独一个 controller 而不是往 employee.controller.ts 加方法：停机面的读写同源，
    // 且能避免与并发改动同一文件。
    EmployeeOffboardingController,
    // Wave 40 · W40-12：GET /employees/:id/usage/self（只读，@Roles(ADMIN, USER)）。
    EmployeeSelfUsageController,
  ],
  providers: [
    EmployeeService,
    EmployeeVersionService,
    EmployeeGrantService,
    EmployeeGrantRequestService,
    EmployeeGrantExpiryService,
    EmployeeThreadService,
    EmployeeThreadSweepService,
    EmployeeUsageService,
    EmployeeSelfUsageService,
    EmployeeTriggerVisibilityService,
    EmployeeTriggerControlService,
    EmployeeEvaluationService,
    EmployeeTriggerService,
    EmployeeRunService,
    EmployeeTriggerRunService,
    EmployeeDeskService,
    EmployeeDeskReadService,
    EmployeeDeskDayService,
    EmployeeCloneService,
    EmployeeDecisionService,
    BrainDecisionService,
    EmployeeTaskBoardService,
    EmployeeLocalFileAccessService,
    EmployeeLocalFileAnalysis,
    BusinessObjectService,
    WorkItemService,
    EmployeeProactiveReportService,
    EmployeeProactiveSweepService,
    // Wave 34 · W34-5：归档即停机（值守章程 / 未决请示 / 未收尾委派）。
    // EmployeeService.archive 构造注入它（@Optional 末位参数，缺席只 warn+跳过）。
    EmployeeOffboardingService,
    // Wave 34 · W34-1：工作项读端口（员工只看得到派给自己的单子）。
    // 自注册：本类 onModuleInit 调 setWorkItemReadPort(this)，端口缺席 ⇒ 摘要零注入。
    WorkItemReadPortAdapter,
    // R16：员工会话 typed 身份块（只读投影；由 AgentModule 经 ModuleRef 惰性装配）。
    EmployeeIdentityBlockService,
  ],
  exports: [
    EmployeeService,
    EmployeeVersionService,
    EmployeeGrantService,
    EmployeeGrantRequestService,
    EmployeeThreadService,
    EmployeeEvaluationService,
    EmployeeTriggerVisibilityService,
    EmployeeTriggerControlService,
    EmployeeTriggerService,
    EmployeeRunService,
    EmployeeTriggerRunService,
    EmployeeDeskService,
    EmployeeCloneService,
    EmployeeDecisionService,
    BrainDecisionService,
    EmployeeTaskBoardService,
    // R38 P0-1：A2A 入站委派复用工作项的冻结状态机（`WorkItemService.transition`
    // 的条件写），不另写一套状态迁移。只追加导出，不改任何现有 provider 行为。
    WorkItemService,
    // R16：员工会话 typed 身份块解析服务（AgentModule 经 ModuleRef 惰性解析）。
    EmployeeIdentityBlockService,
  ],
})
export class EmployeeModule {}
