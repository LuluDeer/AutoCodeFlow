/* ALLOW: R279 日志工具参数/分页修正 + R286-3b-2 employee_run 求值门禁接线 + R71 Wave 34 员工协作面四工具绑定（工作项读取 / 无人值守请示 / 委派 / 会话员工主体解析），非注释行 1690；拆分 binder 属独立重构任务。 */
import {
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import type { Type } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { ModuleRef } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { LessThan, Repository } from "typeorm";
// LANG-ERR-01（后端错误码化）：用户面抛出统一走 AppError（带稳定码，前端按
// 用户语言渲染）。AppError 按状态码挂到对应内置异常原型上。
import { AppError } from "../../../common/errors/app-error";
// PAGINATION-BOUNDS：工具参数是模型给的自由 JSON，`num()` 只挡非有限数；
// 分页值必须再按统一契约钳制（HTTP DTO 对这条内部直调路径不生效）。
import {
  clampPage,
  clampPageSize,
} from "../../../common/utils/pagination-bounds.util";
import { AgentApiClient } from "./agent-api.client";
import type { ToolInvokeContext } from "./agent-api.client";
import { ALL_AGENT_TOOL_SPECS } from "./tool-registry";
import { ToolResourceLeaseCoordinator } from "./tool-resource-lease";
import { TaskService } from "../../task/task.service";
import { buildAgentSessionTriggerContext } from "../../task/execution-trigger.util";
import { TaskTemplateService } from "../../task-template/task-template.service";
import { ExecutorService } from "../../executor/executor.service";
import { ApplicationService } from "../../application/application.service";
import { AppDeploymentService } from "../../application/app-deployment.service";
import {
  DeploymentApprovalStatus,
  DeploymentTriggerType,
} from "../../application/entities/app-deployment.entity";
import { User, UserRole } from "../../users/entities/user.entity";
import { ProjectsService } from "../../project/projects.service";
import { ProjectAccessService } from "../../project/project-access.service";
import { AuditService } from "../../audit/audit.service";
import { SchedulerService } from "../../scheduler/scheduler.service";
import { MutexGroupService } from "../../application/mutex-group.service";
import { SOP_CLARIFY_PORT, type SopClarifyPort } from "./sop-clarify.port";
import {
  NotificationService,
  AlertLevel,
  AlertChannel,
} from "../../notification/notification.service";
import { ChannelConfigStore } from "../../notification/channel-config.store";
import { AgentToolCall } from "../entities/agent-tool-call.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { AgentSession } from "../entities/agent-session.entity";
// W44-2：对外通知出站护栏（复用模块级端口，无模块环；未装配即放行）。
import { screenExternalNotifyOutbound } from "../runtime/agent-outbound-guardrail.helper";
// Phase 1 切片 3b-2：employee_run 的受控外发（notify.send）必须先过员工能力求值。
// 只 import 服务类（不做模块级依赖），运行期经 ModuleRef 惰性解析，保持 AgentModule
// 不 import EmployeeModule 的单向依赖（EmployeeModule → AgentModule，见模块头注）。
import { EmployeeEvaluationService } from "../../employee/evaluation/employee-evaluation.service";
// P1 S2 同理：raise_decision 执行体只经 ModuleRef 惰性解析，AgentModule 不 import
// EmployeeModule（模块依赖方向保持单向）。
import { EmployeeDecisionService } from "../../employee/decision/employee-decision.service";
// P2-B：资源租约（EmployeeLeaseModule 为 @Global，构造器 @Optional 注入）。
import { EmployeeLeaseService } from "../../employee/lease/employee-lease.service";
// ADR-055：dispatch_to_my_node 执行体（归属收窄逻辑独立成文件便于单测）；
// NodeService 经 ModuleRef 惰性解析，AgentModule 不 import NodeModule。
import { dispatchToMyNode } from "./dispatch-to-my-node";
// Wave 34 · W34-3：员工侧委派工具（发起方只取会话快照；落库走
// EmployeeDelegationService.proposeAsEmployee，ModuleRef 惰性解析）。
import {
  DELEGATE_TOOL_NAME,
  executeDelegateToEmployee,
  type DelegateToolArgs,
} from "./delegate-tool";
import { EmployeeDelegationService } from "../../employee-delegation/delegation.service";
// Wave 34 · W34-1：会话 → 员工主体的解析与待办摘要注入共用一个判据。
import {
  executeWorkItemTool,
  GET_WORK_ITEM_TOOL_NAME,
  LIST_MY_WORK_ITEMS_TOOL_NAME,
  resolveSessionEmployeeId,
} from "./work-item-tools";
// Wave 34 · W34-4：无人值守侧的请示通道（与 raise_decision 同一执行体）。
import {
  executeRaiseDecisionAsync,
  RAISE_DECISION_ASYNC_TOOL_NAME,
  type RaiseDecisionAsyncArgs,
} from "./raise-decision-async";
import { NodeService } from "../../node/node.service";
// R40-W2：入站 MCP 客户端服务（ModuleRef 惰性解析；AgentModule 单向 import
// McpClientModule，McpClientModule 不反向依赖 AgentModule ⇒ 无环）。
import { McpClientService } from "../../mcp-client/mcp-client.service";
// W3-3：会话内子代理服务（ModuleRef 惰性解析；AgentAutonomyModule 由 lead 登记，
// AgentModule 不 import 它，避免装配期环）。
import { AgentSubagentService } from "../autonomy/agent-subagent.service";
// Wave 33 · C02：MCP 内层工具授权的执法（端口未装配 ⇒ 逐字放行，行为不变）。
import {
  enforceMcpToolCallGrant,
  filterMcpToolListingByGrants,
  McpToolGrantPort,
} from "./mcp-tool-grant";
// Wave 33 · C03/C04：知识库检索工具（主体由服务端会话/审批上下文推导）。
import {
  executeKbSearch,
  KB_SEARCH_NO_SUBJECT_NOTE,
  KB_SEARCH_TOOL_NAME,
} from "./kb-search-tool";
import {
  actorSubject,
  employeeSubject,
  type RetrievalSubject,
} from "../../kb-retrieval/kb-retrieval-subject";
import { KbRetrievalService } from "../../kb-retrieval/kb-retrieval.service";
// Wave 33 · C05：运行期写记忆（写面收窄在 remember-tool，落库口径在 service）。
import { executeRememberTool, REMEMBER_TOOL_SPEC } from "./remember-tool";
import { RememberFactService } from "../../memory/remember-fact.service";
import { resolvePrivateMemorySubject } from "../../memory/private-memory-context";
// Wave 38 · W38-1（r74 P0-1）：present——交付物表的第一个写者。服务只能经 ModuleRef
// 惰性解析：AgentDeliverablesModule 反向 import 了 AgentModule（消费 AgentSessionService），
// 这里直注会造模块环。判据与台账回查都在 deliverables.tool-handler.ts。
import { AgentDeliverablesService } from "../deliverables/deliverables.service";
import {
  PRESENT_TOOL_NAME,
  executePresentTool,
  lookupPresentTurnSeq,
} from "../deliverables/deliverables.tool-handler";
import { AgentAttachmentsService } from "../attachments/agent-attachments.service";
import {
  READ_ATTACHMENT_TOOL_NAME,
  bindAttachmentTools,
} from "../attachments/read-attachment.tool-handler";
import { WebSearchService } from "../web-search/web-search.service";
import {
  WEB_SEARCH_TOOL_NAME,
  executeWebSearchTool,
} from "../web-search/web-search-tool.handler";
import { AgentSpillService } from "../spill/spill.service";
import {
  READ_SPILL_TOOL_NAME,
  bindReadSpillTool,
} from "../spill/spill-tool-handler";
import { AskUserService } from "../ask-user/ask-user.service";
import {
  ASK_USER_TOOL_NAME,
  bindAskUserTool,
} from "../ask-user/ask-user.tool-handler";
import { McpHealthMonitorService } from "../../mcp-client/mcp-health-monitor.service";

/** 会话 createdBy 的用户主体前缀（与 private-memory-context 逐字一致，那边未导出）。 */
const USER_PRINCIPAL_PREFIX = "user:";

/**
 * 逃生门：Agent 侧部署是否强制要求人工审批。
 *
 * 默认**开**（要审批）——DEP-04 的 `approvalRequired` 是按应用开关且默认
 * false，若这里也默认放开，Agent 部署就是默认零门。
 * 置 `false` 即回退到方案 C 的旧行为（门只看应用开关）。
 *
 * 扁平 env 键（非 `agent.policy.*` dotted 形态）：`ConfigService` 只在键
 * **已注册进 configuration.ts** 时才解析 dotted 路径（实测未注册的 dotted
 * 键恒 undefined），扁平键则由 Nest 按同名环境变量兜底，运维置 env 即可
 * 生效、无需改代码。
 */
export const AGENT_DEPLOY_APPROVAL_REQUIRED_KEY =
  "AGENT_DEPLOY_APPROVAL_REQUIRED";

/**
 * P3：把工具绑定到 admin-api 的内部 Service。
 *
 * ## 为什么单独成 service 而不是写在 module 的 onModuleInit
 * 绑定逻辑会随工具数量增长（P4/P5 还要加写工具与 SOP 工具）。放在模块里
 * 会让 agent.module.ts 变成数百行的装配清单，且难以单独测试。
 *
 * ## 范围
 * 声明在 registry 里的工具（除 hardDisabled 的审批类）全部在此绑定执行体：
 * 只读、写、部署/回滚、项目/审计/调度观测。未绑定属于装配缺陷，
 * `AgentApiClient.invoke` 会如实返回错误，不静默成功。
 */
@Injectable()
export class ToolBinderService implements OnModuleInit {
  private readonly logger = new Logger(ToolBinderService.name);
  /** P2-B 工具资源租约协调器（首次使用时惰性装配）。 */
  private leaseCoordinator?: ToolResourceLeaseCoordinator;
  /** P2-B：`api.register` 包装只装一次（onModuleInit 幂等）。 */
  private apiRegisterWrapped = false;

  constructor(
    private readonly api: AgentApiClient,
    private readonly tasks: TaskService,
    private readonly executors: ExecutorService,
    private readonly applications: ApplicationService,
    private readonly deployments: AppDeploymentService,
    private readonly templates: TaskTemplateService,
    // MUTEX-01：互斥组四工具的执行体（list/create/update/delete_mutex_group）。
    private readonly mutexGroups: MutexGroupService,
    // ARCH-03：工具层只依赖 SOP_CLARIFY_PORT 端口，不再直注 SopService。
    @Inject(SOP_CLARIFY_PORT)
    private readonly sops: SopClarifyPort,
    // P4 get_tool_call_result：回读本会话已存的工具结果（按 sessionId 隔离）
    @InjectRepository(AgentToolCall)
    private readonly toolCalls: Repository<AgentToolCall>,
    // G5 只读切片：本会话步骤时间线（get_session_steps）
    @InjectRepository(AgentStep)
    private readonly steps: Repository<AgentStep>,
    // Agent 侧部署的 fail-closed 前置读逃生门（`AGENT_DEPLOY_APPROVAL_REQUIRED`）。
    // @Optional：既有单测装配未提供时降级为「要审批」（安全侧）——用 `this.config?.`
    // 兜底，与本仓其它可选依赖同款姿态。
    @Optional()
    private readonly config?: ConfigService,
    // 跨模块只读服务（项目 / 审计 / 调度）的惰性解析器。AgentModule 只显式
    // import 了部分模块；用 ModuleRef.get({strict:false}) 复用 AppModule 里
    // 已注册的 provider，避免为几个只读工具扩大模块装配面。@Optional 让既有
    // 按位置装配的单测无需改动（未传时相关执行体给出明确的装配错误）。
    @Optional()
    private readonly moduleRef?: ModuleRef,
    // P1.2 notify.send：既有通知服务 + 渠道配置存储（NotificationModule 已在
    // AgentModule imports 内，无循环依赖）。@Optional 同 moduleRef 姿态：既有按
    // 位置装配的单测不传，相关执行体给明确装配错误，不静默成功。
    @Optional()
    private readonly notifications?: NotificationService,
    @Optional()
    private readonly channelStore?: ChannelConfigStore,
    @Optional()
    @InjectRepository(AgentSession)
    private readonly sessionRepo?: Repository<AgentSession>,
    // P2-B：资源租约（EmployeeLeaseModule 为 @Global，AppModule 恒挂载）。
    // @Optional 保持既有按位置装配的单测（不传 → 工具租约降级并 warn）。
    @Optional()
    private readonly employeeLeases?: EmployeeLeaseService,
  ) {}

  onModuleInit(): void {
    // P2-B：在注册执行体之前装一层租约包装——所有声明了 `resourceKeys` 的
    // 工具自动 acquire/release，未声明的工具原样透传（零行为变化）。
    this.wrapApiRegisterWithResourceLease();
    this.bindTaskTools();
    this.bindApplicationTools();
    this.bindExecutorTools();
    this.bindSopTools();
    // P6 补齐：写工具执行体（白名单早已包含它们，P3 只绑了只读——
    // 不绑则模型调用一律「尚未实现」，事件处置/SOP 编排两大场景残废）
    this.bindWriteTools();
    this.bindAgentTools();
    // P1.2：受控外发例外（notify.send，仅 employee_run 白名单放行）
    this.bindNotifyTools();
    // P1 S2：员工会话的 raise_decision（仅 employee_chat 白名单放行）
    // P3-B：主管裁决 resolve_subordinate_decision（employee_run / employee_chat）
    this.bindDecisionTools();
    // ADR-055：员工会话派活到本人 personal 执行器（仅 employee_chat）。
    this.bindDispatchTools();
    // Wave 34 · W34-3：员工会话把一件事交给别的员工（仅 employee_chat）。
    this.bindDelegateTools();
    // Wave 34 · W34-1：员工读取派给自己的单子（只读面，员工会话自动可见）。
    this.bindWorkItemTools();
    // Wave 33 · C03/C04：知识库检索（只读面，已进入通用只读白名单）。
    this.bindKbTools();
    // Wave 33 · C05：运行期写记忆（仅 employee_chat 白名单放行 + 能力投影裁剪）。
    this.bindMemoryTools();
    // Wave 38 · W38-1：每轮交付物声明（present；两个员工面白名单 + 能力投影）。
    this.bindDeliverablesTools();
    // Wave 44–47：附件回读 / 受控 Web 检索 / 溢写回读 / 交互提问（均经 ModuleRef 惰性解析）。
    this.bindEnterpriseReadTools();
    // R40-W2：入站 MCP 桥接（list_mcp_tools / call_mcp_tool / describe_mcp_tool）。
    this.bindMcpClientTools();
    // W3-3：会话内子代理（spawn_subagent / control_subagent）。
    this.bindAutonomyTools();
    // 剩余声明工具的收口绑定（此前「声明了却没人 register」的那一批）
    this.bindRemainingTools();
    this.logger.log(
      `Agent read-tool handlers bound: ${this.api.implementedTools().join(", ")}`,
    );
  }

  // ── Agent 自省组（P4）──────────────────────────────────────────

  /**
   * `get_tool_call_result`：回读**本会话**内某次工具调用的已存结果。
   *
   * 存在理由：工具结果进模型上下文时会被截断（首尾保留），而有副作用的工具
   * （trigger_task / approve_deployment / update_task）**不能**为了「再看一眼
   * 完整输出」而重跑。会话隔离靠执行器注入的 `ctx.sessionId`（工具参数里没有
   * sessionId——模型可控参数若含会话 id 就是跨会话读取漏洞）。
   */
  private bindAgentTools(): void {
    this.api.register("get_session_steps", async (args, ctx) => {
      const sessionId = ctx?.sessionId;
      if (!sessionId) {
        return {
          found: false,
          error: "missing session context (internal wiring error)",
        };
      }
      const limitRaw = Number(args.limit);
      const limit = Number.isFinite(limitRaw)
        ? Math.min(50, Math.max(1, Math.floor(limitRaw)))
        : 10;
      const beforeRaw = Number(args.beforeSeq);
      const beforeSeq = Number.isFinite(beforeRaw)
        ? Math.max(1, Math.floor(beforeRaw))
        : null;
      const rows = await this.steps.find({
        where: {
          sessionId,
          ...(beforeSeq !== null ? { seq: LessThan(beforeSeq) } : {}),
        },
        order: { seq: "DESC" },
        take: limit,
        select: {
          seq: true,
          role: true,
          content: true,
          toolCallId: true,
          toolCallsJson: true,
          createdAt: true,
        },
      });
      // 时间线按 seq 升序回给模型（分页方向是倒序，语义顺序是正序）。
      return {
        count: rows.length,
        steps: rows
          .slice()
          .reverse()
          .map((r) => ({
            seq: r.seq,
            role: r.role,
            content:
              typeof r.content === "string" ? r.content.slice(0, 300) : null,
            toolCalls: Array.isArray(r.toolCallsJson)
              ? r.toolCallsJson
                  .slice(0, 10)
                  .map(
                    (c) =>
                      (c as { function?: { name?: string }; id?: string })
                        ?.function?.name ?? "unknown",
                  )
              : null,
            createdAt: r.createdAt,
          })),
      };
    });

    this.api.register("get_tool_call_result", async (args, ctx) => {
      const toolCallId =
        typeof args.toolCallId === "string" ? args.toolCallId : "";
      const sessionId = ctx?.sessionId;
      if (!sessionId) {
        return {
          found: false,
          error: "missing session context (internal wiring error)",
        };
      }
      if (!toolCallId) {
        return { found: false, error: "toolCallId is required" };
      }
      const row = await this.toolCalls.findOne({
        where: { sessionId, toolCallId },
        select: {
          toolName: true,
          status: true,
          resultJson: true,
          resultTruncated: true,
        },
      });
      if (!row) {
        return {
          found: false,
          error:
            "no tool call with that id in THIS session (ids are session-scoped)",
        };
      }
      const stored = (row.resultJson ?? null) as Record<string, unknown> | null;
      const full = typeof stored?.full === "string" ? stored.full : null;
      if (full) {
        return {
          found: true,
          toolName: row.toolName,
          status: row.status,
          resultTruncated: row.resultTruncated,
          full,
        };
      }
      return {
        found: true,
        toolName: row.toolName,
        status: row.status,
        resultTruncated: row.resultTruncated,
        preview: stored,
        note:
          "only a truncated preview (<=500 chars) + sha256 were stored for this " +
          "result (sanitized full text exceeded the 32KB storage cap). Re-query the underlying " +
          "resource if you need more detail.",
      };
    });
  }

  // ── 任务组 ──────────────────────────────────────────────────────

  private bindTaskTools(): void {
    this.api.register("list_tasks", async (args) => {
      const res = await this.tasks.findAll({
        page: clampPage(this.num(args.page, 1)),
        pageSize: clampPageSize(this.num(args.pageSize, 20)),
        status: args.status as string | undefined,
        name: args.name as string | undefined,
      } as never);
      // 紧凑投影：findAll 返回完整 Task 实体（glueSource/params/secrets 等
      // 大字段），而 Agent 只需要 id/name/status/调度/最近执行。此前原样
      // 回传会让单条记录 ~2KB，TOOL_RESULT_MAX_CHARS=2000 直接截断，模型
      // 看不到完整列表 → 反复换分页重试（真模型实测 list_tasks 调了 7 次）。
      // 这里只保留决策所需字段，既避免截断，也避免把脚本/凭据塞进 LLM 上下文。
      return compactTaskList(res);
    });

    this.api.register("get_task", async (args) =>
      this.tasks.findOne(this.str(args.taskId)),
    );

    this.api.register("list_executions", async (args) => {
      const taskId = args.taskId as string | undefined;
      const paging = {
        page: clampPage(this.num(args.page, 1)),
        pageSize: clampPageSize(this.num(args.pageSize, 20)),
        status: args.status as string | undefined,
      };
      const res = taskId
        ? await this.tasks.getExecutions(taskId, paging as never)
        : await this.tasks.getAllExecutions(paging as never);
      // 同 list_tasks：完整执行行含 logs/aiAnalysis 等大字段，原样回传会被
      // 2000 字符闸截断，模型只能看到前几条并反复翻页。
      return compactExecutionList(res);
    });

    this.api.register("get_execution", async (args) =>
      this.tasks.getExecution(this.str(args.executionId)),
    );

    this.api.register("get_execution_logs", async (args) => {
      // R279-01：位置参数签名 (execId, fromLine, limit, level)；旧代码误传
      // options 对象致 S3 空页/DB integer 绑定错。按 REST 钳制，小数 trunc；
      // 工具 schema 无 level，显式传 undefined 占第 4 位。
      const fromLine = Math.min(
        Math.max(0, Math.trunc(this.num(args.fromLine, 0))),
        Number.MAX_SAFE_INTEGER,
      );
      const limit = Math.min(
        Math.max(1, Math.trunc(this.num(args.limit, 500))),
        2000,
      );
      return this.tasks.getExecutionLogs(
        this.str(args.executionId),
        fromLine,
        limit,
        undefined,
      );
    });

    this.api.register("get_execution_stats", async (args) =>
      this.tasks.getExecutionStats(this.str(args.taskId)),
    );

    this.api.register("list_task_versions", async (args) =>
      this.tasks.getVersions(this.str(args.taskId)),
    );

    this.api.register("compare_task_versions", async (args) =>
      this.tasks.compareVersions(
        this.str(args.taskId),
        this.str(args.fromVersionId),
        this.str(args.toVersionId),
      ),
    );

    this.api.register("get_execution_timeline", async (args) =>
      this.tasks.getExecutionReport(this.str(args.executionId)),
    );

    // 消耗 AI 配额的两个工具——它们透传 AiAnalysisService 的 fail-open 语义。
    // 注意：这两个 service 方法带 `user?` 参数（用于属主守卫 assertCanWrite*）。
    // Agent 以 `agent@system` 身份调用，但 P3 尚未引入该账号（见设计文档
    // 03 §7 的决策），故此处传 undefined —— 守卫对「无 user」的姿态是
    // **放行**（既有语义：无 user 主体 = 系统内部调用）。这一点在
    // agent-runtime-check 里有断言钉住，避免将来有人误改成「拒绝」而
    // 让 Agent 的只读分析全部失败。
    this.api.register("analyze_execution", async (args) =>
      this.tasks.analyzeExecution(this.str(args.executionId)),
    );

    // suggestSchedule 只收 taskId（它内部自己查任务），不需要先 findOne
    this.api.register("suggest_schedule", async (args) =>
      this.tasks.suggestSchedule(this.str(args.taskId)),
    );
  }

  // ── 应用组 ──────────────────────────────────────────────────────

  private bindApplicationTools(): void {
    this.api.register("list_applications", async (args) =>
      this.applications.findAll(args.projectId as string | undefined),
    );

    this.api.register("get_application", async (args) =>
      this.applications.findById(this.str(args.applicationId)),
    );

    this.api.register("analyze_application", async (args) =>
      this.applications.analyzeHealth(this.str(args.applicationId)),
    );
  }

  // ── 执行器组 ────────────────────────────────────────────────────

  private bindExecutorTools(): void {
    this.api.register("list_executors", async () => {
      const rows = await this.executors.findAll();
      // 完整 Executor 实体含 interpreters / runningExecutionIds 等大数组；
      // Agent 只需要地址、状态、负载与能力，投影后再回传。
      return compactExecutorList(rows);
    });

    this.api.register("get_executor", async (args) =>
      this.executors.findOne(this.str(args.executorId)),
    );

    this.api.register("get_executor_metrics", async (args) =>
      this.executors.getExecutorMetrics(this.str(args.executorId)),
    );
  }

  // ── SOP 组（P5/P6，设计文档 03 §4）──────────────────────────────

  private bindSopTools(): void {
    this.api.register("sop_list", async (args) =>
      this.sops.list({
        status: args.status as string | undefined,
        page: clampPage(this.num(args.page, 1)),
        pageSize: clampPageSize(this.num(args.pageSize, 20)),
      }),
    );

    // sop_get：sopId / slug 二选一（slug 是唯一索引，直查）
    this.api.register("sop_get", async (args) => {
      if (args.sopId) return this.sops.getSop(this.str(args.sopId));
      return this.sops.getBySlug(this.str(args.slug));
    });

    this.api.register("sop_draft", async (args) =>
      this.sops.draft({
        slug: this.str(args.slug),
        title: this.str(args.title),
        frontMatterYaml: args.frontMatterYaml as string | undefined,
        bodyMarkdown: args.bodyMarkdown as string | undefined,
        createdBy: "agent:tool-call",
      }),
    );

    this.api.register("sop_publish", async (args) =>
      this.sops.publish({
        sopId: this.str(args.sopId),
        bump: args.bump as "patch" | "minor" | "major" | undefined,
        changelog: args.changelog as string | undefined,
        publishedBy: "agent:tool-call",
      }),
    );

    this.api.register("sop_assign", async (args) => {
      let executorId = args.executorId as string | undefined;
      if (!executorId && args.executorAddress) {
        const exec = await this.executors.findByAddress(
          this.str(args.executorAddress),
        );
        if (!exec)
          throw new AppError("AGENT_TOOL_EXECUTOR_NOT_FOUND", {
            address: this.str(args.executorAddress),
          });
        executorId = exec.id;
      }
      if (!executorId)
        throw new AppError("AGENT_TOOL_EXECUTOR_TARGET_REQUIRED");
      return this.sops.assign({
        sopId: this.str(args.sopId),
        version: args.version as string | undefined,
        executorId,
        assignedBy: "agent:tool-call",
      });
    });

    this.api.register("sop_reply_clarification", async (args) =>
      this.sops.replyClarification({
        clarificationId: this.str(args.clarificationId),
        resolution: this.str(args.resolution),
        answer: this.str(args.answer),
        amendedFrontMatterYaml: args.amendedFrontMatterYaml as
          string | undefined,
        amendedBodyMarkdown: args.amendedBodyMarkdown as string | undefined,
        changelog: args.changelog as string | undefined,
        replyBy: "agent:tool-call",
      }),
    );
  }

  // ── 写工具组（P6 补齐：binder 头注承诺的「写工具随触发器与 SOP 一起接」）──
  //
  // 为什么要绑：incident / sop_authoring 会话的工具白名单里早就包含
  // trigger_task / retry_execution / kill_execution / pause_task /
  // resume_task / create_application / create_task_from_template /
  // deploy_application——但 P3 只绑了只读工具，模型一调这些就得到
  // 「尚未实现」，白名单形同虚设、事件处置与 SOP 编排两大场景全部残废。
  //
  // 身份纪律：user 参数传 undefined——与 analyze_execution 同款既有语义
  // （无 user 主体 = 系统内部调用，ALS 守卫放行）。trigger 显式传
  // triggerTypeOverride="agent"（迁移 1790000000040 的缺口 6：Agent 触发
  // 的执行行带 triggerType='agent'，执行详情页可辨）。

  private bindWriteTools(): void {
    // trigger_task：排障主力（收敛性、幂等意图、可终止）
    this.api.register("trigger_task", async (args, ctx) =>
      this.tasks.trigger(
        this.str(args.taskId),
        {
          ...(args.params ? { params: args.params } : {}),
        } as never,
        undefined,
        "agent",
        // ADR-048：source=agent、actorType=agent_session、actorId/agentSessionId
        // 取执行器注入的会话 id（模型参数不可控），principalId 取已批准主体。
        buildAgentSessionTriggerContext(ctx),
      ),
    );

    // retry_execution：admin API 无原生 retry 端点（NF-06）——与 mcp-server
    // 同语义：回放原执行的 params 走 manual-trigger 路径，产生**新**执行行
    this.api.register("retry_execution", async (args) => {
      let params = args.params as Record<string, unknown> | undefined;
      if (!params) {
        const prev = (await this.tasks.getExecution(
          this.str(args.executionId),
        )) as {
          params?: Record<string, unknown> | null;
        };
        if (prev?.params) params = prev.params;
      }
      return this.tasks.trigger(
        this.str(args.taskId),
        { ...(params ? { params } : {}) } as never,
        undefined,
        "agent",
      );
    });

    this.api.register("kill_execution", async (args) =>
      this.tasks.killExecution(this.str(args.executionId)),
    );

    this.api.register("pause_task", async (args) =>
      this.tasks.pause(this.str(args.taskId)),
    );

    this.api.register("resume_task", async (args) =>
      this.tasks.resume(this.str(args.taskId)),
    );

    // create_application：新建无破坏（03 §2 Tier 2 允许项）
    // TOOLS-03：schema 的必填是 {name, version, runtime}，执行体此前只传
    // name/description/gitRepo —— 插入必然违反 NOT NULL（23502）。schema 是
    // 模型唯一能看到的契约，执行体读的键必须与它逐字对齐。
    this.api.register("create_application", async (args) =>
      this.applications.create(
        {
          name: this.str(args.name),
          version: this.str(args.version),
          runtime: this.str(args.runtime),
          ...(args.description
            ? { description: this.str(args.description) }
            : {}),
          ...(args.gitRepo ? { gitRepo: this.str(args.gitRepo) } : {}),
        } as never,
        null,
      ),
    );

    // ── update_application / cancel_deployment（2026-11-02：从「看得见但永远
    //    失败」修成「真的能执行，但必须先有人点头」）────────────────────
    //
    // ## 为什么「没绑定」是缺陷，不是设计
    // 两条 spec 都在注册表里（`tool-registry.ts:606` / `:909`）⇒ 模型看得见
    // （chat 会话不限工具）。但 `AgentApiClient.invoke` 对没有登记执行体的
    // 工具如实返回「尚未实现」（`agent-api.client.ts:115-122`）。模型拿到的
    // 不是「没这个能力」，而是「这次调用失败了」——它会怀疑是工具/参数坏了
    // 并**反复重试**，白烧轮次与预算；而这两条都是**写**工具（改生产应用 /
    // 撤部署审批），本该受审批闸管控。看得见 + 永远失败 + 没有门，三件事同时
    // 成立才是缺陷本身，`gate-inventory.ts` 的 `kind: "unbound"` 当时就是
    // 把这件事登记成「已知、待裁定」，而不是宣布它安全。
    //
    // ## 审批闸怎么保证（两条都是硬要求，不是为了跑通而放宽）
    // 两条在注册表都声明了 `approvalRequired: true`（`tool-registry.ts:622`
    // 与 `:918`）⇒ 闸门在**执行之前**就返回 NEED_APPROVAL
    // （`boundary/agent-boundary.service.ts:281`），`ToolExecutorService` 落
    // `agent_approvals` 行并挂起会话；**没有批准单就永远走不到本文件的执行体**
    // （批准后重放才带 approvedApprovalKey，且一张单只放行一次）。这是逐工具
    // 闸：不随 `agent.policy.writeRequiresApproval` 放宽而放宽——与
    // update_task / sop_publish 同档。
    this.api.register("update_application", async (args) =>
      this.applications.update(
        this.str(args.applicationId),
        normaliseApplicationPatch(args.patch) as never,
        // Agent 没有具名用户。user=null 时 ApplicationService 的属主守卫
        // （assertCanWriteProjectAware：无主行 → APPLICATION_HAS_NO_OWNER，
        // 有主行 → APPLICATION_NOT_OWNER）对**每一行**都拒——传 null 等于
        // 「绑定了但永远 403」，和「尚未实现」是同一种不可用缺陷。
        null,
        // 因此走既有的机器面语义 systemBypass（CI 发版 webhook 走同一条，
        // application.controller.ts:741）。这**不是**新开的口子：
        //   · 授权依据从「HMAC 已鉴权」换成「人逐次批准」（approvalRequired）；
        //   · 动作留有 agent_tool_calls.argsJson + agent_approvals 两处台账；
        //   · 人工路径（控制台 PUT /applications/:id）不传 systemBypass，
        //     属主判定与 200/403 语义逐字节不变。
        // 代价如实写明：systemBypass 会跳过 service 内的 application.update
        // 审计行（该分支既有语义，见 application.service.ts:745-752），故
        // Agent 侧的可追溯性由上面两处台账承担，而不是假装它没被跳过。
        { systemBypass: true },
      ),
    );

    // cancel_deployment：撤回一条**待审批**的部署请求（DEP-04 的出口之一）。
    // actor 与 deployApp 同形：id=null = 无具名主体（approvalMeta.requestedBy
    // 为 null 的机器提交者），name 让审批待办与事件流里显示「agent」。
    // 注意这正是它必须带审批的原因：`cancelDeployment` 的「仅发起人」校验
    // 在 actor.id=null 时被跳过（app-deployment.service.ts:1776-1783），绑定
    // 后 Agent 能撤掉**任何人**的待审批请求——高影响且改写双人审批的事实。
    this.api.register("cancel_deployment", async (args) =>
      this.deployments.cancelDeployment(this.str(args.deploymentId), {
        id: null,
        name: "agent",
      }),
    );

    // create_task_from_template：沙箱校验后允许（新建不破坏既有）
    //
    // TOOLS-03：schema 声明的是 `{template, name, description, overrides}`，
    // 执行体此前读 args.templateId（undefined → findOne("") → NOT_FOUND），
    // 并把 schema 必填的 name 静默丢弃。这里按 schema 读 template，并把
    // name/description 归一进 instantiate 的 body（overrides 可覆盖）。
    this.api.register("create_task_from_template", async (args) =>
      this.templates.instantiate(this.str(args.template), {
        ...(args.name ? { name: this.str(args.name) } : {}),
        ...(args.description
          ? { description: this.str(args.description) }
          : {}),
        ...((args.overrides && typeof args.overrides === "object"
          ? args.overrides
          : {}) as Record<string, unknown>),
      }),
    );

    // deploy_application / deploy_app：**方案 C**（03 §3）+ **Agent 侧
    // fail-closed 前置**（2026-11-01 实施轮，DEP-04 默认关 ⇒ 默认零门）。
    //
    // ── 为什么这里需要一道门 ──────────────────────────────────────
    // 方案 C 把「门」全交给 DEP-04，而 DEP-04 是**按应用**的开关且**默认
    // false**（`application.entity.ts:60`）⇒ 从未开过审批的应用，Agent 部署
    // 是**零门**的：模型一声令下，生产应用直接派发到执行器，无人点头。
    // 人工路径不需要这道门——人点的那一下，人自己就是决策者；但 Agent 不是
    // 人，机器替人部署生产应用必须有人点头。
    //
    // ── 判据（可复核）────────────────────────────────────────────
    // Agent 触发的部署**一律**要求人工审批：即使目标应用没开
    // `approvalRequired`，也走 DEP-04 的冻结路径（落 pending_approval 行、
    // 零派发），由另一位管理员在审批待办里处置。
    // 应用**已开**开关时走的是**同一条** DEP-04 路径（既有 pending_approval
    // 语义逐字节不变）——只是门不再依赖「应用恰好开了开关」这个前提。
    //
    // ── 逃生门（默认安全）────────────────────────────────────────
    // `AGENT_DEPLOY_APPROVAL_REQUIRED=false` ⇒ 回到方案 C 的旧行为
    // （门只看应用开关）。默认**开**（=要审批）——「没配」绝不能等于
    // 「放开」：安全默认不可由「没配」变成「放开」（同
    // `agent.policy.executableSourceGate` 的 G3.6 纪律）。
    // 读取走 `ConfigService` 的**扁平 env 键**兜底（本仓 `EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN`
    // / `LOG_PARTITION_ENABLED` 同款用法）：该键未在 configuration.ts 注册，
    // Nest 按同名环境变量兜底，运维置 env 即可生效，无需改代码。
    //
    // ── 为什么落在执行器（binder）侧而不是 service 侧 ────────────
    // 部署是中台侧动作，但这道门是**Agent 侧**的：判据是「谁触发的」，不是
    // 「部署什么」。放在 binder 执行体里，判据与「Agent 触发了部署」这件事
    // 同处一地，读代码即可复核；service 层只接受一个显式的
    // `intent.forceApproval` 参数（见 `DeploymentApprovalIntent` 头注），
    // 人工路径永远不传它 ⇒ 人工行为逐字节不变。
    //
    // 注意：**不**把它塞进 `agent_approvals`（工具调用审批）——那是「Agent
    // 要调这个工具吗」的面，与「这个部署要不要派发」的面是两回事；这里走
    // DEP-04 的部署审批链（第二人规则、审批待办、审计都是既有的）。
    const deployApp = async (args: Record<string, unknown>) => {
      const forceApproval = this.agentDeployApprovalRequired();
      return this.deployments.deploy(
        this.str(args.applicationId),
        {
          ...(args.executorId ? { executorId: this.str(args.executorId) } : {}),
          ...(args.runMode ? { runMode: args.runMode } : {}),
          ...(args.env ? { env: args.env } : {}),
        } as never,
        // 审批痕迹里的「提交者」：Agent 不是具名用户，但审批待办要能显示
        // 「谁发起的」。`id: null` = 无具名主体（`DeploymentApprovalActor`
        // 的既有语义）；`name: "agent"` ⇒ 待办里显示「提交者：agent」。
        // R16 后第二人规则 fail-closed：这种无具名提交者的待审批行**只能由
        // 具名管理员**（controller 按 JWT role 传 approverKind="admin"）按
        // 第二人规则批准/驳回；设备属主不可放行（防无主体自批自）。
        { id: null, name: "agent" },
        // trigger 刻意不传：`DeploymentTriggerType` 只有 manual/upgrade/
        // rollback/approval 四个取值，没有「agent」——为它加一个枚举值会牵动
        // admin-web 的手工枚举清单（不在本轮足迹内），且把机器动作标成
        // 「手动」是**误导**。不传 ⇒ triggerType/operator 两列留 null
        // （与修复前逐字节一致）；Agent 的身份由上面 actor.name 承担。
        undefined,
        // fail-closed 前置：Agent 触发的部署要求人工审批。
        { forceApproval },
      );
    };
    this.api.register("deploy_application", deployApp);
    this.api.register("deploy_app", deployApp);

    // ── MUTEX-01 互斥组四工具（MUTEX-CLI/MCP 同步轮补齐）──────────────
    //
    // 为什么要绑：这四个端点在 MCP 面与中台都存在，agent 若只声明不绑定，
    // 模型调用一律得「尚未实现」——白名单形同虚设（与上方 P6 注释同一教训）。
    // delete_mutex_group 声明为 dangerous（默认禁用 + 强制审批），此处仍绑定
    // 执行体：tier 决定**是否放行**，绑定决定**放行后能不能跑**，两者正交。
    this.api.register("list_mutex_groups", async () =>
      this.mutexGroups.findAll(),
    );

    this.api.register("create_mutex_group", async (args) =>
      this.mutexGroups.create({
        name: this.str(args.name),
        ...(args.maxConcurrentPerDevice !== undefined
          ? { maxConcurrentPerDevice: this.num(args.maxConcurrentPerDevice, 1) }
          : {}),
        ...(args.scope ? { scope: args.scope } : {}),
        ...(args.description
          ? { description: this.str(args.description) }
          : {}),
      } as never),
    );

    this.api.register("update_mutex_group", async (args) => {
      // 与 CLI 同口径：空 patch（一个字段都没给）在服务端是「成功但什么都没改」，
      // 容易被模型误读为已生效——此处如实报错而不是静默返回成功。
      const patch: Record<string, unknown> = {};
      if (args.name !== undefined) patch.name = this.str(args.name);
      if (args.maxConcurrentPerDevice !== undefined) {
        patch.maxConcurrentPerDevice = this.num(args.maxConcurrentPerDevice, 1);
      }
      if (args.scope !== undefined) patch.scope = args.scope;
      if (args.description !== undefined) {
        patch.description = this.str(args.description);
      }
      if (Object.keys(patch).length === 0) {
        throw new AppError("AGENT_TOOL_MUTEX_GROUP_PATCH_EMPTY");
      }
      return this.mutexGroups.update(this.str(args.groupId), patch as never);
    });

    this.api.register("delete_mutex_group", async (args) =>
      this.mutexGroups.remove(
        this.str(args.groupId),
        args.force === true || args.force === "true",
      ),
    );
  }

  // ── 剩余声明工具（收口绑定）──────────────────────────────────────────
  //
  // 这些工具此前全都在 AGENT_TOOL_SPECS 里对模型可见，却没有 register 执行体
  // ⇒ 每次调用都得到「没有绑定执行体」，白名单与 schema 形同虚设。本方法
  // 只复用既有 Service，不新增后端能力；审批/scope 闸仍由注册表逐工具声明
  // 并由 AgentBoundaryService 在执行前判定，绑定本身不放宽任何门。

  private bindRemainingTools(): void {
    // 任务配置写面：注册表已声明 approvalRequired:true（逐工具闸）。
    this.api.register("update_task", async (args, ctx) => {
      const patch = args.patch;
      if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
        throw new AppError("VALIDATION_FAILED", {
          detail: "update_task.patch 必须是「字段名 → 新值」的对象",
        });
      }
      if (Object.keys(patch as Record<string, unknown>).length === 0) {
        throw new AppError("VALIDATION_FAILED", {
          detail: "update_task.patch 为空——没有任何字段会被改动",
        });
      }
      return ctx?.fencingToken
        ? this.tasks.update(
            this.str(args.taskId),
            patch as never,
            undefined,
            ctx.fencingToken,
          )
        : this.tasks.update(this.str(args.taskId), patch as never, undefined);
    });

    // 版本快照回滚：service 的 rollbackToVersion 以 versionId 定位快照，
    // 与 schema 逐字对齐（不是按 gitCommit 的那条 /rollback 端点）。
    this.api.register("rollback_task_version", async (args) =>
      this.tasks.rollbackToVersion(
        this.str(args.taskId),
        this.str(args.versionId),
        undefined,
      ),
    );

    // ── 部署面（只读三件 + 干预两件）──────────────────────────────────
    this.api.register("list_deployments", async (args) =>
      this.deployments.findAll(
        typeof args.applicationId === "string" ? args.applicationId : undefined,
        clampPage(this.num(args.page, 1)),
        clampPageSize(this.num(args.pageSize, 20)),
      ),
    );

    this.api.register("list_pending_approvals", async (args) =>
      this.deployments.findAll(
        undefined,
        clampPage(this.num(args.page, 1)),
        clampPageSize(this.num(args.pageSize, 20)),
        DeploymentApprovalStatus.PENDING_APPROVAL,
      ),
    );

    this.api.register("stop_deployment", async (args) => {
      const deploymentId = this.str(args.deploymentId);
      const applicationId = this.str(args.applicationId);
      await this.assertDeploymentApplication(
        "stop_deployment",
        deploymentId,
        applicationId,
      );
      return this.deployments.stop(deploymentId);
    });

    // 触发来源落「agent」：升级事件流需要能区分机器动作与人点的一下。
    this.api.register("upgrade_deployment", async (args) => {
      const deploymentId = this.str(args.deploymentId);
      const applicationId = this.str(args.applicationId);
      await this.assertDeploymentApplication(
        "upgrade_deployment",
        deploymentId,
        applicationId,
      );
      return this.deployments.upgrade(deploymentId, {
        operator: "agent",
        triggerType: DeploymentTriggerType.UPGRADE,
      });
    });

    // 应用删除是 dangerous + approvalRequired + resourceKind=application。
    // 主体必须来自已批准请求上下文（ctx.actor），不得伪造 ADMIN：
    // 没有真实主体就如实失败，让审批链先把人带进来。
    this.api.register("delete_application", async (args, ctx) => {
      const actor = this.requireActor("delete_application", ctx);
      return this.applications.remove(this.str(args.applicationId), {
        id: actor.id,
        role: actor.role === "admin" ? UserRole.ADMIN : UserRole.USER,
        username: actor.username,
      });
    });

    // MCP 的 list_dead_letters 读的是 GET /executors 的 deadLetterCount 快照，
    // 不是 event_subscription 死信表——这里与 MCP 同口径投影。
    this.api.register("list_dead_letters", async () => {
      const rows = await this.executors.findAll();
      const executors = rows
        .map((r) => ({
          executorId: r.id,
          name: r.appName,
          address: r.address,
          status: r.status,
          deadLetterCount:
            typeof r.deadLetterCount === "number" ? r.deadLetterCount : null,
        }))
        .sort((a, b) => (b.deadLetterCount ?? 0) - (a.deadLetterCount ?? 0));
      return {
        totalDeadLetters: executors.reduce(
          (n, r) => n + (r.deadLetterCount ?? 0),
          0,
        ),
        executors,
        note: "Counts are executor-side callback payloads awaiting replay (last heartbeat value).",
      };
    });

    // 调度健康：与 GET /metrics/scheduler 同源（SchedulerService 进程内快照）。
    this.api.register("get_scheduler_health", async () => {
      const scheduler = this.resolveAdjacent(
        SchedulerService,
        "get_scheduler_health",
      );
      const [metrics, stats] = await Promise.all([
        scheduler.getSchedulerMetrics(),
        Promise.resolve(scheduler.getStats()),
      ]);
      const failed =
        typeof metrics.queue?.failed === "number" ? metrics.queue.failed : null;
      return {
        healthy: failed !== null && failed < 100,
        ...(failed === null
          ? {
              degraded:
                "queue metrics unavailable (Redis unreachable?) — cannot assess queue depth health",
            }
          : {}),
        scheduler: stats,
        instance: { pid: process.pid },
        queue: metrics.queue,
        triggerLatency: {
          count: metrics.counters.triggerLatencyCount ?? 0,
          avgMs: metrics.derived.avgTriggerLatencyMs ?? 0,
          p99Ms: metrics.derived.p99TriggerLatencyMs ?? 0,
          lastMs: metrics.counters.lastTriggerLatencyMs ?? 0,
        },
        counters: metrics.counters,
        derived: metrics.derived,
      };
    });

    // 审计日志：与 GET /audit 同参（page/pageSize + 白名单过滤器）。
    this.api.register("list_audit_logs", async (args) => {
      const audit = this.resolveAdjacent(AuditService, "list_audit_logs");
      const uid = Number(args.userId);
      return audit.findAll({
        page: clampPage(this.num(args.page, 1)),
        pageSize: clampPageSize(this.num(args.pageSize, 20)),
        ...(typeof args.action === "string" && args.action
          ? { action: args.action }
          : {}),
        ...(typeof args.resource === "string" && args.resource
          ? { resource: args.resource }
          : {}),
        ...(args.userId !== undefined && Number.isFinite(uid)
          ? { userId: uid }
          : {}),
        ...(typeof args.username === "string" && args.username
          ? { username: args.username }
          : {}),
        ...(typeof args.startTime === "string" && args.startTime
          ? { startTime: args.startTime }
          : {}),
        ...(typeof args.endTime === "string" && args.endTime
          ? { endTime: args.endTime }
          : {}),
      });
    });

    // 项目面：ProjectsService / ProjectAccessService 直调，语义与
    // GET /projects 与 GET /projects/:id/members 同一份数据源。
    this.api.register("list_projects", async () =>
      this.resolveAdjacent(ProjectsService, "list_projects").findAll(),
    );
    this.api.register("get_project_members", async (args) =>
      this.resolveAdjacent(
        ProjectAccessService,
        "get_project_members",
      ).listMembers(this.str(args.projectId)),
    );

    // 「我的项目角色」必须有真实主体。没有 ctx.actor 时如实报 isError，
    // 不返回硬编码空集冒充查询成功（空集与「查不到」是两种事实）。
    this.api.register("get_my_project_roles", async (_args, ctx) => {
      const actor = this.requireActor("get_my_project_roles", ctx);
      const access = this.resolveAdjacent(
        ProjectAccessService,
        "get_my_project_roles",
      );
      return {
        userId: actor.id,
        isAdmin: actor.role === "admin",
        memberships: await access.listRolesForUser(actor.id),
      };
    });
  }

  /**
   * 跨工具共用：`deploymentId` 本身不在 scope 白名单键里，必须反查它归属的
   * applicationId 并与模型显式传入的 applicationId 交叉验证。闸门已按
   * resourceIdParam=applicationId 校验会话 scope；这里再钉住「ID 属于谁」，
   * 否则拿到 scope 内任一 applicationId 就能操作 scope 外的部署行。
   */
  private async assertDeploymentApplication(
    toolName: string,
    deploymentId: string,
    applicationId: string,
  ): Promise<void> {
    const deployment = await this.deployments.findById(deploymentId);
    if (deployment.applicationId !== applicationId) {
      throw new Error(
        `${toolName}: deployment ${deploymentId} 属于 application ` +
          `${deployment.applicationId}，与传入的 ${applicationId} 不一致（跨 application scope 被拒）`,
      );
    }
  }

  /** 只有已批准请求上下文注入的真实主体才可用于「以人身份」的写面/读面。 */
  private requireActor(
    toolName: string,
    ctx?: ToolInvokeContext,
  ): { id: number; role: "admin" | "user"; username?: string } {
    const actor = ctx?.actor;
    if (
      !actor ||
      typeof actor.id !== "number" ||
      !Number.isFinite(actor.id) ||
      (actor.role !== "admin" && actor.role !== "user")
    ) {
      throw new Error(
        `${toolName}: 当前 Agent 调用没有真实用户主体（ctx.actor 缺失或未批准注入）。` +
          `不得伪造 ADMIN 身份，也不返回空结果冒充查询成功；请由已批准的请求上下文注入操作人后重试。`,
      );
    }
    return actor;
  }

  /** 惰性解析跨模块只读服务；缺席时给明确装配错误，不静默降级。 */
  private resolveAdjacent<T>(token: Type<T>, toolName: string): T {
    if (!this.moduleRef) {
      // 这里用普通 Error：AppError 的码表只收已登记的稳定码，装配缺失不是
      // 用户可见业务错误；AgentApiClient.invoke 会把 message 原样回给模型。
      throw new Error(`${toolName}: 进程内依赖解析器未装配（内部装配错误）`);
    }
    try {
      return this.moduleRef.get<T>(token, { strict: false });
    } catch {
      throw new Error(`${toolName}: 所需服务 ${token.name} 未在当前应用中注册`);
    }
  }

  /**
   * P2-B：解析工具资源租约协调器。
   *
   * `EmployeeLeaseModule` 是 @Global 且由 AppModule 挂载，因此不需要改
   * AgentModule 的 imports（避免与 EmployeeModule 形成环）；构造器参数用
   * `@Optional()`，独立装配（既有单测 / 局部 bootstrap）注入为 undefined 时
   * 降级为「不声明租约」并由协调器打 warn；生产装配恒有该 provider。
   */
  private toolResourceLease(): ToolResourceLeaseCoordinator {
    if (!this.leaseCoordinator) {
      this.leaseCoordinator = new ToolResourceLeaseCoordinator(
        this.employeeLeases ?? null,
        this.logger,
        async (conflict) => {
          try {
            await this.resolveAdjacent(
              EmployeeDecisionService,
              "lease_conflict_ask",
            ).raiseLeaseConflictAsk(conflict);
          } catch (err: unknown) {
            // P2-C：ask 生成是冲突失败的旁路，任何装配/写入失败只 warn，
            // 原 RESOURCE_LEASE_CONFLICT 仍由协调器抛给工具层。
            this.logger.warn(
              `[lease_conflict_ask] 生成聊天请示失败（原冲突不受影响）: ` +
                (err instanceof Error ? err.message : String(err)),
            );
          }
        },
      );
    }
    return this.leaseCoordinator;
  }

  /**
   * P2-B：给 `AgentApiClient.register` 装一层**按注册表声明**的租约包装。
   *
   * 为什么包装 register 而不是逐个改注册点：
   *   · 执行体本身逐字不变（notify.send / update_task 的长 handler 零缩进
   *     改动，diff 只落在接线本身）；
   *   · 判据只有一处——`AgentToolSpec.resourceKeys`。以后新增试点工具只改
   *     注册表，不会出现「声明了却忘了接租约」的漂移；
   *   · 未声明 `resourceKeys` 的工具走原 `register`，零额外查询。
   */
  private wrapApiRegisterWithResourceLease(): void {
    if (this.apiRegisterWrapped) return;
    this.apiRegisterWrapped = true;
    const originalRegister = this.api.register.bind(this.api);
    this.api.register = (toolName, handler) => {
      const spec = ALL_AGENT_TOOL_SPECS.find((s) => s.name === toolName);
      if (!spec?.resourceKeys) {
        originalRegister(toolName, handler);
        return;
      }
      originalRegister(toolName, (args, ctx) =>
        this.withToolResourceLease(toolName, args, ctx, () =>
          handler(args, ctx),
        ),
      );
    };
  }

  /**
   * P2-B：仅对注册表里声明了 `resourceKeys` 的工具包一层租约；未声明的
   * 工具走原路径（零额外查询、零行为变化）。
   */
  private withToolResourceLease<T>(
    toolName: string,
    args: Record<string, unknown>,
    ctx: ToolInvokeContext | undefined,
    execute: () => Promise<T>,
  ): Promise<T> {
    const spec = ALL_AGENT_TOOL_SPECS.find((s) => s.name === toolName);
    if (!spec?.resourceKeys) return execute();
    return this.toolResourceLease().run({ spec, args, ctx, execute });
  }

  // ── 参数取值辅助（闸门已保证类型，这里只做缺省）─────────────────

  /**
   * Agent 侧部署是否**强制**要求人工审批（fail-closed 前置的逃生门）。
   *
   * ## 判据
   * 读 `AGENT_DEPLOY_APPROVAL_REQUIRED`（扁平 env 键，运维置 env 即生效）：
   *   · 缺省 / `true` / `1` ⇒ **要审批**（安全侧）：Agent 触发的部署一律
   *     走 DEP-04 的冻结路径，即使目标应用没开 `approvalRequired`。
   *   · `false` / `0` ⇒ 回退到方案 C 的旧行为（门只看应用开关）。
   *
   * ## 为什么默认是「要审批」
   * 「没配」不等于「放开」——安全默认不可由「没配」变成「放开」（同
   * `agent.policy.executableSourceGate` 的 G3.6 纪律）。DEP-04 的开关默认
   * 关（`application.entity.ts:60`），若这里也默认放开，Agent 部署就是
   * **默认零门**——那正是本轮要修的缺口。
   *
   * ## 为什么用扁平 env 键而不是 `agent.policy.*`
   * `ConfigService.get("agent.policy.x")` 只在**该键已注册进
   * `configuration.ts`** 时才解析得到值（实测：未注册的 dotted 键恒
   * `undefined`）；扁平键则由 Nest 按同名环境变量兜底（`ConfigService` 的
   * process.env 分支），运维置 env 即生效、无需改代码——与本仓
   * `EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN` / `LOG_PARTITION_ENABLED`
   * 同款用法。注册进 `configuration.ts` 需要动本轮足迹外的文件，故用扁平键。
   */
  private agentDeployApprovalRequired(): boolean {
    const raw = this.config?.get<unknown>(AGENT_DEPLOY_APPROVAL_REQUIRED_KEY);
    if (raw === undefined || raw === null || raw === "") return true;
    if (typeof raw === "boolean") return raw;
    const s = String(raw).trim().toLowerCase();
    // 只有显式的 false / 0 才放行；任何看不懂的值都按安全侧（要审批）处理。
    if (s === "false" || s === "0") return false;
    return true;
  }

  // ── P1.2 受控外发：notify.send ──────────────────────────────────

  /** 工具接受的参数白名单；其余键一律视为控制面参数硬拒绝。 */
  private static readonly NOTIFY_ALLOWED_KEYS = ["title", "content", "level"];

  /** 键名命中这些词 = 目的地/渠道/收件人控制面（schema 漏放也拒）。 */
  private static readonly NOTIFY_DESTINATION_KEY_RE =
    /webhook|url|channel|recipient|endpoint|address|hook|target|\bto\b/i;

  /** 控制位置出现的 http(s) 地址（正文字段 title/content 除外）。 */
  private static readonly NOTIFY_URL_RE = /^\s*https?:\/\//i;

  /**
   * P1 S2：raise_decision 的执行体。会话 id 来自执行器注入的 ctx（模型不可控），
   * 服务层据此读取服务端写入的 employeeId/cloneId 上下文；工具返回 proposed
   * 事实，不挂起会话、不触发续跑。
   */
  private bindDecisionTools(): void {
    this.api.register("raise_decision", async (args, ctx) => {
      const decisions = this.resolveAdjacent(
        EmployeeDecisionService,
        "raise_decision",
      );
      return decisions.raiseFromSession(args, ctx?.sessionId);
    });
    // Wave 34 · W34-4：无人值守侧的请示通道。与 raise_decision **同一个落库
    // 入口**（raiseFromSession）——本工具只换名字、换白名单位置（read tier ⇒ 自动
    // 进 employee_run）并给返回值加 blocking 语义，不复制任何校验。
    // 为什么无人值守必须能请示：定时作业撞上口径冲突时，原来只能静默按一种口径
    // 走完，人根本不知道有个未决项。
    this.api.register(RAISE_DECISION_ASYNC_TOOL_NAME, async (args, ctx) =>
      executeRaiseDecisionAsync(
        args as RaiseDecisionAsyncArgs,
        { sessionId: ctx?.sessionId },
        {
          raiseFromSession: (input, sessionId) =>
            this.resolveAdjacent(
              EmployeeDecisionService,
              RAISE_DECISION_ASYNC_TOOL_NAME,
            ).raiseFromSession(input, sessionId),
        },
      ),
    );
    // P3-B：主管裁决。manager 身份只由服务层从 session.contextJson 读取；
    // 工具参数（decisionId/chosen/rationale）不携带、也不接受 employeeId。
    this.api.register("resolve_subordinate_decision", async (args, ctx) => {
      const decisions = this.resolveAdjacent(
        EmployeeDecisionService,
        "resolve_subordinate_decision",
      );
      return decisions.resolveByManagerFromSession(ctx?.sessionId, args);
    });
  }

  /**
   * Wave 34 · W34-1：list_my_work_items / get_work_item。
   *
   * 主体由 `sessionEmployeeId` 从会话快照解析（与待办摘要注入**同一份判据**，
   * 避免「工具读得到、摘要读不到」或反过来的两套口径）；解析不出主体时执行体
   * 返回空结果 + 可读 note，**不查库**——不给跨员工探路留下「有/没有」这种
   * 可枚举的信号。
   *
   * 端口未装配（单测直装 / 裁剪装配）同样走执行体的 no-port note：读面是一层
   * 便利，不该把会话跑挂。
   */
  private bindWorkItemTools(): void {
    for (const name of [
      LIST_MY_WORK_ITEMS_TOOL_NAME,
      GET_WORK_ITEM_TOOL_NAME,
    ]) {
      this.api.register(name, async (args, ctx) =>
        executeWorkItemTool(name, args, {
          employeeId: await this.sessionEmployeeId(ctx?.sessionId),
        }),
      );
    }
  }

  /**
   * 会话 → 员工主体（Wave 34）。
   *
   * 只读会话行的两个服务端写入字段（`createdBy` / `contextJson`），判据全部在
   * `resolveSessionEmployeeId`：`createdBy` 必须是 `user:` / `system:` 形态，
   * 员工 id 只读顶层与 `extra.employeeId`。会话仓储未装配、会话不存在、解析不出
   * 主体一律返回空串（调用方据此 fail-closed，**不回落**到任何模型可写字段）。
   */
  private async sessionEmployeeId(sessionId?: string): Promise<string> {
    if (!sessionId || !this.sessionRepo) return "";
    const session = await this.sessionRepo.findOne({
      where: { id: sessionId },
    });
    if (!session) return "";
    return resolveSessionEmployeeId({
      createdBy: session.createdBy ?? null,
      contextJson: (session.contextJson ?? null) as Record<
        string,
        unknown
      > | null,
    });
  }

  /**
   * Wave 34 · W34-3：delegate_to_employee。
   *
   * 主体收窄全部在 executeDelegateToEmployee（`createdBy` + `contextJson.employeeId`，
   * 与待办摘要注入同一套判据）；这里只装配两件事：
   *
   *  1. `loadSessionSubject`：**一次**会话读取同时给出「哪个员工在派」与「真人是谁」。
   *     分两次读会让「员工 A 的会话 + 用户 B 的 createdBy」这种半真半假的主体有机会
   *     落库。`createdBy` 只认 `user:` 前缀——`system:` 发起的值守会话是无人值守的，
   *     无人值守会话**不该**有横向派活面（同 `remember` 的理由：写进未来提示面 =
   *     持久化注入通道），因此这里返回 null 让执行体 fail-closed。
   *  2. `proposeAsEmployee`：ModuleRef 惰性解析（AgentModule 不 import
   *     EmployeeDelegationModule，模块依赖方向保持单向），内部复用 `propose` 的
   *     全部判据（grant / 链深 / 链内回环 / 归档禁用）。
   */
  private bindDelegateTools(): void {
    this.api.register(DELEGATE_TOOL_NAME, async (args, ctx) => {
      const repo = this.sessionRepo;
      if (!repo) {
        throw new Error(
          "delegate_to_employee: 会话仓储未装配（内部装配错误），未发起委派",
        );
      }
      return executeDelegateToEmployee(
        args as DelegateToolArgs,
        { sessionId: ctx?.sessionId },
        {
          loadSessionSubject: async (sessionId) => {
            const session = await repo.findOne({ where: { id: sessionId } });
            if (!session) return null;
            const employeeId = resolveSessionEmployeeId({
              createdBy: session.createdBy ?? null,
              contextJson: (session.contextJson ?? null) as Record<
                string,
                unknown
              > | null,
            });
            if (!employeeId) return null;
            const createdBy =
              typeof session.createdBy === "string"
                ? session.createdBy.trim()
                : "";
            if (!createdBy.startsWith("user:")) return null;
            const user = await this.lookupSessionUser(createdBy.slice(5));
            if (!user || !user.isActive) return null;
            return { employeeId, actorUserId: user.id };
          },
          proposeAsEmployee: (input, subject) =>
            this.resolveAdjacent(
              EmployeeDelegationService,
              DELEGATE_TOOL_NAME,
            ).proposeAsEmployee(input, subject),
        },
      );
    });
  }

  /**
   * ADR-055：dispatch_to_my_node。归属收窄在 dispatch-to-my-node.ts；
   * 这里只装配端口：会话快照（sessionRepo）、任务（TaskService.findOne）、
   * 本人节点（NodeService.listMine，ModuleRef 惰性解析）、派发走
   * TaskService.trigger 既有路径（D-11 前置闸在其内部，触发上下文带
   * agentSessionId 使执行行/产物可回流会话）。
   */
  private bindDispatchTools(): void {
    this.api.register("dispatch_to_my_node", async (args, ctx) => {
      const repo = this.sessionRepo;
      if (!repo) {
        throw new Error(
          "dispatch_to_my_node: 会话仓储未装配（内部装配错误），未派发",
        );
      }
      const nodes = this.resolveAdjacent(NodeService, "dispatch_to_my_node");
      return dispatchToMyNode(args, ctx?.sessionId, {
        loadSession: async (sessionId) => {
          const session = await repo.findOne({ where: { id: sessionId } });
          return session
            ? { kind: session.kind, createdBy: session.createdBy ?? null }
            : null;
        },
        loadTask: async (taskId) => {
          const task = (await this.tasks.findOne(taskId)) as {
            id: string;
            ownerUserId: number | null;
            executorId: string | null;
          };
          return {
            id: task.id,
            ownerUserId: task.ownerUserId ?? null,
            executorId: task.executorId ?? null,
          };
        },
        listMyNodes: async (userId) =>
          (await nodes.listMine(userId)).map((n) => ({
            id: n.id,
            ownerUserId: n.ownerUserId ?? null,
            executorId: n.executorId ?? null,
            capabilityProfile: n.capabilityProfile,
            status: n.status,
          })),
        trigger: (taskId, params, userId, sessionId) =>
          this.tasks.trigger(
            taskId,
            { ...(params ? { params } : {}) } as never,
            { id: userId, role: UserRole.USER },
            "agent",
            buildAgentSessionTriggerContext({
              sessionId,
              actor: { id: userId },
            }),
          ),
      });
    });
  }

  /**
   * R40-W2：入站 MCP 桥接（`list_mcp_tools` / `call_mcp_tool`）。
   *
   * 服务经 ModuleRef 惰性解析（与 NodeService / EmployeeDecisionService 同姿态）：
   * AgentModule 单向 import McpClientModule，McpClientModule 不反向依赖 AgentModule。
   * 参数形状闸在 handler 入口做：serverId/toolName 必须是字符串，arguments 归一成对象。
   */
  private bindMcpClientTools(): void {
    this.api.register("list_mcp_tools", async (args, ctx) => {
      const mcp = this.resolveAdjacent(McpClientService, "list_mcp_tools");
      const serverId =
        typeof args.serverId === "string" ? args.serverId : undefined;
      const query = typeof args.query === "string" ? args.query : undefined;
      // Wave 33 · C02：按 grant 过滤。端口未装配 ⇒ note 缺省、listing 原样
      // （逐字等于改造前）。端口返回 null 与「未装配」同义；返回 [] 才是全拒。
      const filtered = await filterMcpToolListingByGrants({
        port: this.mcpToolGrantPort(),
        ctx,
        listing: await mcp.listAgentTools(serverId, query),
      });
      return filtered.note
        ? { ...filtered.listing, note: filtered.note }
        : filtered.listing;
    });
    this.api.register("call_mcp_tool", async (args, ctx) => {
      const mcp = this.resolveAdjacent(McpClientService, "call_mcp_tool");
      const raw = args as Record<string, unknown>;
      const serverId = typeof raw.serverId === "string" ? raw.serverId : "";
      const toolName = typeof raw.toolName === "string" ? raw.toolName : "";
      const toolArgs =
        raw.arguments &&
        typeof raw.arguments === "object" &&
        !Array.isArray(raw.arguments)
          ? (raw.arguments as Record<string, unknown>)
          : {};
      // Wave 33 · C02：内层工具授权执法（在真正发请求之前）。判据必须写
      // allowed === false——strictNullChecks:false 下布尔字面量判别式的真值
      // 收窄不生效，取不到 .message。抛 Error 是刻意：AgentApiClient.invoke
      // catch 后回 {isError:true} 并把 message 原样交给模型。
      const verdict = await enforceMcpToolCallGrant({
        port: this.mcpToolGrantPort(),
        ctx,
        serverId,
        toolName,
      });
      if (verdict.allowed === false) throw new Error(verdict.message);
      const subject = await this.resolveMcpCallSubject(ctx);
      return mcp.callAgentTool(serverId, toolName, toolArgs, subject);
    });
    this.api.register("describe_mcp_tool", async (args) => {
      const monitor = this.resolveAdjacent(
        McpHealthMonitorService,
        "describe_mcp_tool",
      );
      const serverId = typeof args.serverId === "string" ? args.serverId : "";
      const toolName = typeof args.toolName === "string" ? args.toolName : "";
      return monitor.describeCachedTool(serverId, toolName);
    });
  }

  private bindEnterpriseReadTools(): void {
    bindAttachmentTools(this.api, () =>
      this.resolveAdjacent(AgentAttachmentsService, READ_ATTACHMENT_TOOL_NAME),
    );
    this.api.register(WEB_SEARCH_TOOL_NAME, (args, ctx) => {
      const service = this.resolveAdjacent(
        WebSearchService,
        WEB_SEARCH_TOOL_NAME,
      );
      return executeWebSearchTool(service, args, ctx);
    });
    bindReadSpillTool(this.api, () =>
      this.resolveAdjacent(AgentSpillService, READ_SPILL_TOOL_NAME),
    );
    bindAskUserTool(this.api, () =>
      this.resolveAdjacent(AskUserService, ASK_USER_TOOL_NAME),
    );
  }

  /**
   * Wave 33 · C02：MCP 内层工具授权的真相源端口（ModuleRef 惰性解析）。
   *
   * 今天**没有任何 provider 注册 McpToolGrantPort**——「员工被授权哪些 MCP 内层
   * 工具」这条事实在库里不存在（employee_versions.capability_set 与
   * agent_thread.session_capabilities 都是扁平能力 key，没有 server/tool 结构）。
   * 所以这里恒返回 null ⇒ 执法函数走「未配置」分支 ⇒ 行为与本切片之前逐字相同。
   *
   * 故意不返回 NoMcpToolGrantPort 实例：那个类返回 null 与这里等价，多一层实例
   * 只是把「没有真相源」包装成「有端口」。
   */
  private mcpToolGrantPort(): McpToolGrantPort | null {
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get(McpToolGrantPort, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Wave 33 · C03：kb_search 的检索主体。
   *
   * 只认服务端事实，绝不从模型参数取 owner：
   *  · 审批重放路径注入的 ctx.actor（执行器从审批上下文填的真实操作人）⇒ 用户主体；
   *  · 否则按 ctx.sessionId 读会话行：
   *      - contextJson.employeeId 存在 ⇒ 员工主体（owner 从 createdBy 推导，
   *        推导不出即 null ⇒ service fail-closed，不放大到全库）；
   *      - 否则（管理员 chat）⇒ 按 createdBy=user:<username|id> 反查该用户，
   *        role 取库里的真实值（ADMIN 才看全库）。
   *
   * 返回 null = 主体不可证明，工具侧给 KB_SEARCH_NO_SUBJECT_NOTE 且不查库。
   */
  private async resolveKbSearchSubject(
    ctx?: ToolInvokeContext,
  ): Promise<RetrievalSubject | null> {
    if (ctx?.actor && Number.isInteger(ctx.actor.id) && ctx.actor.id > 0) {
      return actorSubject({
        id: ctx.actor.id,
        role: ctx.actor.role === "admin" ? "admin" : "user",
        username: ctx.actor.username,
      });
    }
    if (!ctx?.sessionId || !this.sessionRepo) return null;
    const session = await this.sessionRepo.findOne({
      where: { id: ctx.sessionId },
    });
    if (!session) return null;

    // 员工会话：与私有记忆上下文同一套主体判据（只认服务端写的 createdBy +
    // contextJson.employeeId），不新造第二份解析。
    const employee = resolvePrivateMemorySubject({
      createdBy: session.createdBy ?? null,
      contextJson: session.contextJson ?? null,
    });
    if (employee) {
      const ownerUserId =
        employee.ownerUserId ??
        (await this.lookupSessionOwnerId(employee.ownerUsername));
      return employeeSubject(employee.employeeId, ownerUserId ?? null);
    }

    // 管理员/普通用户会话：主体仍取会话 createdBy 指向的那个人。
    const createdBy = session.createdBy;
    if (!createdBy || !createdBy.startsWith(USER_PRINCIPAL_PREFIX)) return null;
    const owner = createdBy.slice(USER_PRINCIPAL_PREFIX.length).trim();
    // 同上：前缀常量与 private-memory-context 逐字一致（那边未导出）。
    if (!owner || owner === "unknown") return null;
    const user = await this.lookupSessionUser(owner);
    if (!user || user.isActive === false) return null;
    return actorSubject({
      id: user.id,
      role: user.role === UserRole.ADMIN ? "admin" : "user",
      username: user.username,
    });
  }

  /** owner 段 → userId（员工主体的 ownerUserId；查不到即 null）。 */
  private async lookupSessionOwnerId(owner: string): Promise<number | null> {
    const user = await this.lookupSessionUser(owner);
    return user?.id ?? null;
  }

  /**
   * 按 user:<owner> 的 owner 段反查用户行。数字形态只按 id 查（不退化成
   * username，避免「畸形数字 id 恰好匹配到某个用户名」），与
   * private-memory-context 的判据一致。查不到/仓储不可用返回 null。
   */
  private async lookupSessionUser(owner: string): Promise<User | null> {
    const userRepo = this.sessionRepo?.manager?.getRepository?.(User);
    if (!userRepo) return null;
    const name = owner.trim();
    if (!name) return null;
    if (/^[+-]?\d/.test(name)) {
      if (!/^\d+$/.test(name)) return null;
      const id = Number(name);
      if (!Number.isSafeInteger(id) || id <= 0) return null;
      return (await userRepo.findOne({ where: { id } })) ?? null;
    }
    return (await userRepo.findOne({ where: { username: name } })) ?? null;
  }

  /**
   * Wave 33 · C03/C04：知识库检索工具。
   *
   * 不用 createKbSearchHandler（它的 resolveSubject 是同步的，而主体解析要读
   * 会话行与用户表），改为在这里 await 一次——两处都走同一个 executeKbSearch，
   * 参数校验/失败语义/note 口径没有第二份实现。
   */
  private bindKbTools(): void {
    this.api.register(KB_SEARCH_TOOL_NAME, async (args, ctx) => {
      const subject = await this.resolveKbSearchSubject(ctx);
      if (!subject) {
        return {
          results: [],
          truncated: false, // mutation-residue-ok: 无主体时结果集必为空，truncated 恒 false 是语义常量
          note: KB_SEARCH_NO_SUBJECT_NOTE,
        };
      }
      const service = this.resolveAdjacent(
        KbRetrievalService,
        KB_SEARCH_TOOL_NAME,
      );
      return executeKbSearch(service, subject, args);
    });
  }

  /**
   * Wave 33 · C05：remember。
   *
   * 归属收窄全部在 executeRememberTool（createdBy + contextJson.employeeId，
   * 与上下文注入同一套判据）；这里只装配端口：会话快照、写入服务（ModuleRef
   * 惰性解析，MemoryModule 已在 AppModule 装配但 AgentModule 不 import 它）、
   * 以及 user:<username> 形态的属主反查。
   *
   * allowedScopes: ["private"] 是治理决定，不是省事：role 域是全员可见话术面、
   * task 域会挂进线程上下文，两者放开都需要「能力 + 审批」配套，本轮只开 private。
   */
  private bindMemoryTools(): void {
    this.api.register(REMEMBER_TOOL_SPEC.name, async (args, ctx) => {
      const repo = this.sessionRepo;
      if (!repo) {
        throw new Error("remember: 会话仓储未装配（内部装配错误），未写入");
      }
      return executeRememberTool(
        args,
        { sessionId: ctx?.sessionId, stepId: null },
        {
          loadSession: async (sessionId) => {
            const session = await repo.findOne({ where: { id: sessionId } });
            return session
              ? {
                  kind: session.kind,
                  createdBy: session.createdBy ?? null,
                  contextJson: session.contextJson ?? null,
                }
              : null;
          },
          rememberFact: (input) =>
            this.resolveAdjacent(
              RememberFactService,
              REMEMBER_TOOL_SPEC.name,
            ).rememberFact(input),
          resolveOwnerUserId: async (owner) => {
            const user = await this.lookupSessionUser(owner);
            return user && user.isActive ? user.id : null;
          },
          allowedScopes: ["private"],
        },
      );
    });
  }

  /**
   * W3-1 接线补齐：为 MCP 凭据绑定解析**服务端可信**的调用主体（非模型参数）。
   * 优先取工具上下文注入的 actor（审批重放路径），否则按 ctx.sessionId 读会话
   * `createdBy`（`user:<username>`）反查内部 userId。查不到主体时返回 undefined，
   * 由 `McpClientService` 对绑定 credentialId 的服务器 fail-closed 拒绝（静态 token
   * 服务器不受影响）。
   */
  private async resolveMcpCallSubject(ctx?: {
    sessionId?: string;
    actor?: { id: number };
  }): Promise<{ subjectKind: "user"; subjectId: string } | undefined> {
    if (ctx?.actor && Number.isInteger(ctx.actor.id) && ctx.actor.id > 0) {
      return { subjectKind: "user", subjectId: String(ctx.actor.id) };
    }
    if (!ctx?.sessionId || !this.sessionRepo) return undefined;
    const session = await this.sessionRepo.findOne({
      where: { id: ctx.sessionId },
    });
    const createdBy = session?.createdBy;
    if (!createdBy || !createdBy.startsWith("user:")) return undefined;
    const username = createdBy.slice(5).trim();
    if (!username || username === "unknown") return undefined;
    const userRepo = this.sessionRepo.manager?.getRepository?.(User);
    if (!userRepo) return undefined;
    const user = await userRepo.findOne({ where: { username } });
    if (!user || !user.id) return undefined;
    return { subjectKind: "user", subjectId: String(user.id) };
  }

  /**
   * W3-3：会话内子代理工具。父会话身份只取 `ctx.sessionId`，参数不接受
   * parentSessionId；control 系列由 service 强校验子会话挂在当前父会话下。
   */
  private bindAutonomyTools(): void {
    this.api.register("spawn_subagent", async (args, ctx) => {
      const sessionId = ctx?.sessionId;
      if (!sessionId) {
        throw new Error("spawn_subagent: 缺少会话上下文（内部装配异常）");
      }
      const task = typeof args.task === "string" ? args.task.trim() : "";
      if (!task) throw new Error("spawn_subagent: task 为必填");
      const label =
        typeof args.label === "string" && args.label.trim()
          ? args.label.trim()
          : undefined;
      const announceMode =
        args.announceMode === "each" || args.announceMode === "barrier"
          ? args.announceMode
          : undefined;
      const batchId =
        typeof args.batchId === "string" && args.batchId.trim()
          ? args.batchId.trim()
          : undefined;
      const subagents = this.resolveAdjacent(
        AgentSubagentService,
        "spawn_subagent",
      );
      return subagents.spawn(
        sessionId,
        { task, label, announceMode, batchId },
        undefined,
      );
    });

    this.api.register("control_subagent", async (args, ctx) => {
      const sessionId = ctx?.sessionId;
      if (!sessionId) {
        throw new Error("control_subagent: 缺少会话上下文（内部装配异常）");
      }
      const action = typeof args.action === "string" ? args.action : "";
      const childSessionId =
        typeof args.childSessionId === "string" ? args.childSessionId : "";
      const message = typeof args.message === "string" ? args.message : "";
      const timeoutMs =
        typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
          ? args.timeoutMs
          : undefined;
      const subagents = this.resolveAdjacent(
        AgentSubagentService,
        "control_subagent",
      );
      switch (action) {
        case "list":
          return {
            children: await subagents.listChildren(sessionId, undefined),
          };
        case "status":
          if (!childSessionId)
            throw new Error("control_subagent: childSessionId 为必填");
          return subagents.getStatus(childSessionId, undefined, sessionId);
        case "send_message":
          if (!childSessionId)
            throw new Error("control_subagent: childSessionId 为必填");
          if (!message.trim())
            throw new Error("control_subagent: message 为必填");
          return subagents.sendInstruction(
            childSessionId,
            message,
            undefined,
            sessionId,
          );
        case "stop":
          if (!childSessionId)
            throw new Error("control_subagent: childSessionId 为必填");
          return subagents.stop(childSessionId, undefined, sessionId);
        case "read_result":
          if (!childSessionId)
            throw new Error("control_subagent: childSessionId 为必填");
          return subagents.readResult(childSessionId, undefined, sessionId);
        case "wait":
          if (!childSessionId)
            throw new Error("control_subagent: childSessionId 为必填");
          return subagents.waitForResult(
            childSessionId,
            { timeoutMs },
            undefined,
            sessionId,
          );
        case "wait_all":
          return subagents.waitForAllChildren(
            sessionId,
            { timeoutMs },
            undefined,
            sessionId,
          );
        default:
          throw new Error(`control_subagent: 未知 action "${action}"`);
      }
    });
  }

  /**
   * Wave 38 · W38-1（r74 P0-1）：`present`——`agent_turn_deliverables` 的第一个写者。
   *
   * 会话身份只取 `ctx.sessionId`（参数里的 sessionId 一律被 helper 拒），轮次号由
   * 台账回查（`deliverables.tool-handler.ts` 的 `lookupPresentTurnSeq`：幂等键 →
   * toolCallId → `agent_tool_calls.stepId` → `agent_steps.seq`）；拿不到就明确失败、
   * 零写入（fail-closed）。三条判据全在 helper 里，这里只装配两个闭包——binder
   * 不再长出第三套业务逻辑。
   */
  private bindDeliverablesTools(): void {
    this.api.register(PRESENT_TOOL_NAME, async (args, ctx) => {
      const sessionId = typeof ctx?.sessionId === "string" ? ctx.sessionId : "";
      return executePresentTool(args, {
        sessionId,
        idempotencyKey: ctx?.idempotencyKey,
        // 惰性解析：参数闸先跑，参数错时不碰 DI（局部装配/单测下错误更准确）。
        resolveDeliverables: () =>
          this.resolveAdjacent(AgentDeliverablesService, PRESENT_TOOL_NAME),
        lookupTurnSeq: (toolCallId) =>
          lookupPresentTurnSeq(
            this.toolCalls,
            this.steps,
            sessionId,
            toolCallId,
          ),
      });
    });
  }

  private bindNotifyTools(): void {
    this.api.register("notify.send", async (args, ctx) => {
      // ① 参数形状闸：模型给的是自由 JSON，先挡非对象/数组/null。
      if (args === null || typeof args !== "object" || Array.isArray(args)) {
        throw new Error("notify.send: 参数必须是对象");
      }
      const raw = args as Record<string, unknown>;

      // ② 控制面硬拒绝：未知键 / 目的地键名一律拒；控制位置出现的 URL 一并拒。
      //    正文白名单字段只有 title/content——level 是枚举控制字段，不允许带地址。
      const rejected: string[] = [];
      for (const key of Object.keys(raw)) {
        if (
          !ToolBinderService.NOTIFY_ALLOWED_KEYS.includes(key) ||
          ToolBinderService.NOTIFY_DESTINATION_KEY_RE.test(key)
        ) {
          rejected.push(key);
          continue;
        }
        if (
          key === "level" &&
          typeof raw[key] === "string" &&
          ToolBinderService.NOTIFY_URL_RE.test(raw[key] as string)
        ) {
          rejected.push(key);
        }
      }
      if (rejected.length > 0) {
        throw new Error(
          `notify.send: 不允许的参数 ${rejected.join(", ")}` +
            "（渠道/收件人/地址由服务端决定，工具不接受控制参数）",
        );
      }

      // ③ 正文（自由文本）。title/content 里出现的文本 URL 允许保留，
      //    但绝不据此构造请求——发送目标只来自 ⑤ 里的服务端渠道集合。
      const title = typeof raw.title === "string" ? raw.title.trim() : "";
      const content = typeof raw.content === "string" ? raw.content.trim() : "";
      if (!title || !content) {
        throw new Error("notify.send: title 与 content 为必填正文");
      }
      const level = this.mapNotifyLevel(raw.level);

      // ④ 范围：员工所属 project（会话创建时快照进 contextJson，模型不可改）。
      const projectId = await this.resolveNotifyProjectId(ctx?.sessionId);

      // ④b 员工能力门禁（Phase 1 切片 3b-2）：employee_run 的外发必须先由
      //     EmployeeEvaluationService 求值（能力收窄），deny/ask/装配缺失一律在
      //     渠道检查与发送**之前**失败 ⇒ 零发送。非 employee_run 不触碰 evaluator，
      //     行为与本切片前逐字一致。
      const session = await this.resolveNotifySession(ctx?.sessionId);
      if (session?.kind === "employee_run") {
        await this.assertEmployeeNotifyAllowed(session, projectId, raw, ctx);
      }

      // ⑤ 渠道：只取中台已配置且启用的渠道，再按范围过滤。
      const eligible = this.eligibleNotifyChannels(projectId);
      if (eligible.length === 0) {
        // 无可用渠道 = 工具失败、零副作用；不回落到 sendAll 全渠道兜底。
        throw new Error(
          "notify.send: 当前范围内无可用通知渠道（未配置或全部已禁用），未发出任何通知",
        );
      }

      const notifications = this.notifications;
      if (!notifications) {
        throw new Error("notify.send: 通知服务未装配（内部装配错误）");
      }

      // ⑤b 出站方向护栏（W44-2）：先评估后截断标题，防止敏感凭据被截断漏判；
      //     未装配出站护栏端口时无痛透传原文。
      const guarded = await screenExternalNotifyOutbound({
        title,
        content,
        sessionId: ctx?.sessionId ?? null,
        userId: session?.createdBy ?? null,
        source: "tool:notify.send",
      });
      if (guarded.blocked) {
        throw new Error(`notify.send: ${guarded.content}`);
      }
      const safeTitle =
        guarded.title.length > 80
          ? `${guarded.title.slice(0, 77)}...`
          : guarded.title;

      // ⑥ 复用既有通知服务：不传 webhookUrl / 收件人，渠道只来自 eligible。
      await notifications.notify(
        safeTitle,
        guarded.content,
        level,
        undefined,
        eligible,
      );
      return { ok: true, channels: eligible, level };
    });
  }

  /** level 枚举归一；非法值硬拒绝（不静默回落 info）。 */
  private mapNotifyLevel(raw: unknown): AlertLevel {
    switch (raw) {
      case undefined:
      case "info":
        return AlertLevel.INFO;
      case "warning":
        return AlertLevel.WARNING;
      case "critical":
        return AlertLevel.CRITICAL;
      default:
        throw new Error("notify.send: level 仅允许 info | warning | critical");
    }
  }

  /**
   * 解析会话快照里的 projectId。读不到会话上下文 → null（全局分支），
   * 不抛栈阻断；projectId 来自服务端会话行，模型参数里带不进来。
   */
  private async resolveNotifyProjectId(
    sessionId?: string,
  ): Promise<string | null> {
    const repo = this.sessionRepo;
    if (!repo || !sessionId) return null;
    try {
      const session = await repo.findOne({ where: { id: sessionId } });
      const context = (session?.contextJson ?? null) as Record<
        string,
        unknown
      > | null;
      const pid = context?.projectId;
      return typeof pid === "string" && pid.trim() ? pid.trim() : null;
    } catch (e: unknown) {
      this.logger.warn(
        `[notify.send] 读取会话 projectId 失败，按无项目处理: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      return null;
    }
  }

  /**
   * 读取 `notify.send` 门禁所需的会话行（`kind` + `contextJson`）。
   *
   * 无 sessionId → null（非会话调用，与既有无会话上下文路径一致）。
   * **有 sessionId 但仓储未装配** → 抛装配错误（fail-closed）：无法判定会话类型
   * 时不能把 employee_run 当成非员工放行。查询异常同样**不吞**。
   */
  private async resolveNotifySession(
    sessionId?: string,
  ): Promise<AgentSession | null> {
    if (!sessionId) return null;
    const repo = this.sessionRepo;
    if (!repo) {
      throw new Error(
        "notify.send: 会话仓储未装配（内部装配错误），已拒绝发送",
      );
    }
    return repo.findOne({ where: { id: sessionId } });
  }

  /**
   * Phase 1 切片 3b-2：`employee_run` 的 `notify.send` 能力门禁。
   *
   * `employeeId` 只从会话快照 `contextJson` 读取（模型不可改）；缺失即 fail-closed。
   * evaluator 经 `ModuleRef.get(..., { strict: false })` 惰性解析——生产装配缺失
   * 时抛明确装配错误而不是静默放行。`decision !== 'allow'`（含 `ask`）一律拒绝，
   * 错误信息带稳定 `reasonCode` 供调用侧/前端归因。
   */
  private async assertEmployeeNotifyAllowed(
    session: AgentSession,
    projectId: string | null,
    args: Record<string, unknown>,
    ctx?: ToolInvokeContext,
  ): Promise<void> {
    const context = (session.contextJson ?? null) as Record<
      string,
      unknown
    > | null;
    const employeeId =
      typeof context?.employeeId === "string" ? context.employeeId.trim() : "";
    if (!employeeId) {
      throw new Error(
        "notify.send: employee_run 会话缺少 employeeId 快照（内部装配错误），已拒绝发送",
      );
    }

    const evaluator = this.resolveEmployeeEvaluationService();
    const evaluation = await evaluator.evaluateSystemEmployeeRun({
      employeeId,
      projectId,
      capabilityKey: "notify.send",
      args,
      // R287-A：executor 侧已对同一调用写唯一一条 audit_action，binder 侧只做
      // 纵深防御判定，不再重复落审计（一次调用一条）。
      audit: false,
    });
    // deny 优先，一律拒绝（不被任何批准键覆盖）。
    if (evaluation.decision === "deny") {
      throw new Error(
        `notify.send: 员工能力求值拒绝（${evaluation.reasonCode ?? "UNKNOWN"}）`,
      );
    }
    // ask：仅当 executor 传入且与本次调用键相等的已批准键命中时放行——
    // 表示该 ask 已由人工批准并被 executor 领取，binder 不再二次拦截。
    // 缺失/不相等/装配缺失维持 fail-closed；binder 不自行读审批状态。
    if (evaluation.decision === "ask") {
      const approved =
        ctx?.approvalKey &&
        ctx.approvedApprovalKey &&
        ctx.approvedApprovalKey === ctx.approvalKey;
      if (!approved) {
        throw new Error(
          `notify.send: 员工能力求值拒绝（${evaluation.reasonCode ?? "UNKNOWN"}）`,
        );
      }
      return;
    }
    // decision === "allow"：放行。
  }

  /**
   * 惰性解析 `EmployeeEvaluationService`（EmployeeModule 已在 AppModule 装配，
   * 但 AgentModule 刻意不 import 它，避免破坏单向依赖）。未装配 / 解析失败均按
   * 装配错误 fail-closed——employee_run 绝不能降级成「无门禁发送」。
   */
  private resolveEmployeeEvaluationService(): EmployeeEvaluationService {
    let evaluator: EmployeeEvaluationService | null = null;
    try {
      evaluator =
        this.moduleRef?.get(EmployeeEvaluationService, { strict: false }) ??
        null;
    } catch (err: unknown) {
      this.logger.warn(
        `[notify.send] EmployeeEvaluationService 解析失败: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    if (!evaluator) {
      throw new Error(
        "notify.send: EmployeeEvaluationService 未装配（内部装配错误），employee_run 已拒绝发送",
      );
    }
    return evaluator;
  }

  /**
   * 已配置且启用的渠道（复用 ChannelConfigStore，不直读 env / config 文件）。
   *
   * 「已配置」判据：store 里有该渠道的非空保存配置；「启用」判据：isEnabled。
   * 范围分支（Phase 0 渠道配置实体尚无 projectId 维度，现存渠道全部为全局）：
   *   · projectId 为空 → 允许全局渠道；
   *   · projectId 非空 → 只允许归属该项目的渠道；Phase 0 无项目级渠道配置入口，
   *     该分支当前恒为空（fail-closed，不回落到全局渠道，避免跨项目泄漏）。
   *     待渠道配置加 projectId 后，在此按项目过滤全局/项目渠道。
   */
  private eligibleNotifyChannels(projectId: string | null): AlertChannel[] {
    const store = this.channelStore;
    if (!store) return [];
    const configured = Object.values(AlertChannel).filter((ch) => {
      if (!store.isEnabled(ch)) return false;
      const cfg = store.get(ch);
      return (
        !!cfg &&
        Object.values(cfg).some((v) => typeof v === "string" && v.trim() !== "")
      );
    });
    if (!projectId) return configured;
    return [];
  }

  private str(v: unknown): string {
    return typeof v === "string" ? v : String(v ?? "");
  }

  private num(v: unknown, fallback: number): number {
    const n = typeof v === "number" ? v : parseInt(String(v ?? ""), 10);
    return Number.isFinite(n) ? n : fallback;
  }
}

/**
 * `update_application` 的 `patch` 可写字段（= `UpdateApplicationDto` 的列）。
 *
 * ## 为什么执行体要自己白名单（而不是把 patch 原样交给 service）
 * Agent 走的是**直调 Service**（不经 HTTP 的 `ValidationPipe`）：
 *   · 未知键会被 TypeORM 当成列名拼进 UPDATE（500，而且模型只会看到一条
 *     含糊的 DB 报错）；
 *   · 空 patch 在 service 里是「成功但什么都没改」——模型会把它误读成
 *     「已生效」并继续往下推理（MCP 侧同一教训：`NO_UPDATABLE_FIELDS`）。
 * 执行体是模型与 DB 之间唯一能做形状校验的一层，所以在这里收口，非法 patch
 * 当场给 400 稳定码（`VALIDATION_FAILED`）。
 *
 * ## 刻意**不含**的两个字段
 *   · `name` ——注册表描述逐字写着「renaming is not supported」；
 *   · `webhookSecret` ——纯凭据字段，而审批预览对凭据值一律打码
 *     （`ToolExecutorService.sanitizeArgs`），放进来等于让人「看不见内容就
 *     点头」。要轮换请在控制台由人操作。
 */
const UPDATE_APPLICATION_PATCH_FIELDS: ReadonlySet<string> = new Set([
  "description",
  "version",
  "runtime",
  "status",
  "gitRepo",
  "gitBranch",
  "gitCommit",
  "manifest",
  "env",
  "entrypoint",
  "packageUrl",
  "approvalRequired",
  "mutexGroupId",
]);

/** 应用状态的合法取值（与 `ApplicationStatus` 逐字一致，避免为一处校验引依赖）。 */
const APPLICATION_STATUS_VALUES: ReadonlySet<string> = new Set([
  "active",
  "deploying",
  "failed",
]);

/**
 * 归一 + 校验 `update_application.patch`（非法即 400，不是「尚未实现」）。
 *
 * 校验只做「形状」：字段是否可写、值类型是否与 DTO 列一致。**不做业务判断**
 * （组是否存在、版本号语义等留给 service）——执行体越权做业务校验就会与
 * 人工路径（REST）产生两套真相。
 */
export function normaliseApplicationPatch(
  raw: unknown,
): Record<string, unknown> {
  const allowed = [...UPDATE_APPLICATION_PATCH_FIELDS].join(", ");
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AppError("VALIDATION_FAILED", {
      detail:
        "update_application.patch 必须是「字段名 → 新值」的对象" +
        `（可写字段：${allowed}）`,
    });
  }
  const patch = raw as Record<string, unknown>;
  const keys = Object.keys(patch);
  if (keys.length === 0) {
    throw new AppError("VALIDATION_FAILED", {
      detail:
        "update_application.patch 为空——没有任何字段会被改动" +
        `（可写字段：${allowed}）`,
    });
  }
  const unknownKeys = keys.filter(
    (k) => !UPDATE_APPLICATION_PATCH_FIELDS.has(k),
  );
  if (unknownKeys.length > 0) {
    throw new AppError("VALIDATION_FAILED", {
      detail:
        `update_application.patch 含不可更新字段：${unknownKeys.join(", ")}` +
        `（可写字段：${allowed}）`,
    });
  }
  for (const key of keys) {
    const value = patch[key];
    if (key === "manifest" || key === "env") {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new AppError("VALIDATION_FAILED", {
          detail: `update_application.patch.${key} 必须是对象`,
        });
      }
      continue;
    }
    if (key === "approvalRequired") {
      if (typeof value !== "boolean") {
        throw new AppError("VALIDATION_FAILED", {
          detail: "update_application.patch.approvalRequired 必须是布尔值",
        });
      }
      continue;
    }
    if (key === "mutexGroupId") {
      // null = 摘组（service 的既有语义），其余必须是字符串 id。
      if (value !== null && typeof value !== "string") {
        throw new AppError("VALIDATION_FAILED", {
          detail: "update_application.patch.mutexGroupId 必须是字符串或 null",
        });
      }
      continue;
    }
    if (typeof value !== "string") {
      throw new AppError("VALIDATION_FAILED", {
        detail: `update_application.patch.${key} 必须是字符串`,
      });
    }
    if (key === "status" && !APPLICATION_STATUS_VALUES.has(value)) {
      throw new AppError("VALIDATION_FAILED", {
        detail:
          `update_application.patch.status 取值非法（${value}）——` +
          "只接受 active | deploying | failed",
      });
    }
  }
  return patch;
}

/** list_tasks 的紧凑投影：只保留 Agent 决策需要的字段。 */
const TASK_LIST_FIELDS = [
  "id",
  "name",
  "status",
  "triggerType",
  "cronExpression",
  "fixedRate",
  "timezone",
  "lastTriggerTime",
  "applicationId",
  "runtime",
  "enabled",
] as const;

function pickTask(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of TASK_LIST_FIELDS) {
    if (row[key] !== undefined) out[key] = row[key];
  }
  return out;
}

export function compactTaskList(res: unknown): unknown {
  if (Array.isArray(res)) {
    return {
      tasks: res.map((row) => pickTask(row as Record<string, unknown>)),
    };
  }
  if (!res || typeof res !== "object") return res;
  const rec = res as Record<string, unknown>;
  const rows = Array.isArray(rec.list)
    ? rec.list
    : Array.isArray(rec.items)
      ? rec.items
      : null;
  if (!rows) return res;
  return {
    total: rec.total,
    page: rec.page,
    pageSize: rec.pageSize,
    totalPages: rec.totalPages,
    tasks: rows.map((row) => pickTask(row as Record<string, unknown>)),
  };
}

/** list_executions 的紧凑投影：去掉 logs/aiAnalysis/artifacts 等大字段。 */
const EXECUTION_LIST_FIELDS = [
  "id",
  "taskId",
  "taskName",
  "status",
  "triggerType",
  "executorAddress",
  "createdAt",
  "startTime",
  "endTime",
  "duration",
  "exitCode",
  "failureReason",
  "errorMessage",
] as const;

function pickExecution(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of EXECUTION_LIST_FIELDS) {
    const value = row[key];
    if (value === undefined) continue;
    out[key] =
      key === "errorMessage" && typeof value === "string"
        ? value.slice(0, 500)
        : value;
  }
  return out;
}

export function compactExecutionList(res: unknown): unknown {
  const pickRows = (rows: unknown[]): Record<string, unknown>[] =>
    rows.map((row) => pickExecution(row as Record<string, unknown>));
  if (Array.isArray(res)) return { executions: pickRows(res) };
  if (!res || typeof res !== "object") return res;
  const rec = res as Record<string, unknown>;
  const rows = Array.isArray(rec.list)
    ? rec.list
    : Array.isArray(rec.items)
      ? rec.items
      : null;
  if (!rows) return res;
  return {
    total: rec.total,
    page: rec.page,
    pageSize: rec.pageSize,
    totalPages: rec.totalPages,
    executions: pickRows(rows),
  };
}

/** list_executors 的紧凑投影：去掉 interpreters/runningExecutionIds 等大数组。 */
const EXECUTOR_LIST_FIELDS = [
  "id",
  "address",
  "appName",
  "status",
  "lastHeartbeat",
  "groupName",
  "tags",
  "capabilities",
  "maxConcurrentTasks",
  "runningTaskCount",
  "executorVersion",
] as const;

function pickExecutor(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of EXECUTOR_LIST_FIELDS) {
    if (row[key] !== undefined) out[key] = row[key];
  }
  return out;
}

export function compactExecutorList(res: unknown): unknown {
  if (Array.isArray(res)) {
    return {
      executors: res.map((row) => pickExecutor(row as Record<string, unknown>)),
    };
  }
  return res;
}
