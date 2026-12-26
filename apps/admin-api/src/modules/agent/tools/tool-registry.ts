import type { AgentToolTier } from "../entities/agent-tool-call.entity";
import { DISPATCH_TO_MY_NODE_SPEC } from "./dispatch-to-my-node";
// Wave 34 · W34-1：工作项读取通道（只读面，员工只读得到派给自己的单子）。
import {
  GET_WORK_ITEM_TOOL_SPEC,
  LIST_MY_WORK_ITEMS_TOOL_SPEC,
} from "./work-item-tools";
// Wave 34 · W34-3：员工侧委派（写面，仅 employee_chat 放行 + delegation.propose 能力）。
import { DELEGATE_TOOL_SPEC } from "./delegate-tool";
// Wave 34 · W34-4：无人值守侧的请示通道（read tier，靠 tier 自动进 employee_run）。
import { RAISE_DECISION_ASYNC_TOOL_SPEC } from "./raise-decision-async";
// Wave 38 · W38-1（r74 P0-1）：交付物声明工具——`agent_turn_deliverables` 的**第一个写者**。
// 规格文件只导出常量（Wave 21 就写好了），本处是它第一次真正进入注册表。
import { PRESENT_TOOL_SPEC } from "../deliverables/deliverables.tool-specs";

/**
 * P3（agent-and-deployment）：Agent 工具注册表（设计文档 03）。
 *
 * ## 为什么收编 mcp-server 而不是另起一套
 * `packages/mcp-server/src/tools.ts` 已把 admin-api 的 HTTP 面封装成 56 个
 * 工具（参数校验、端点路径、错误翻译都有）。本表复刻其**名称与语义**，
 * 使 Agent 与外部 AI（Claude Desktop 等）操作的是同一批端点、同一套语义，
 * 不存在「Agent 调 A、MCP 调 B」的行为漂移。
 *
 * ## 为什么不直接 import mcp-server 的 zod schema
 * 三个理由：① 那是 MCP SDK 的 zod 形状，转成 LLM function-calling schema
 * 需要一层转换，转换本身若草率就会丢约束；② 中台 Agent 是 **in-process**，
 * 直接调 Service 层比绕 HTTP 更可靠（设计文档 10 §调整1），执行体不同；
 * ③ 工具需要在**此表**上叠加 tier / scope 维度（MCP 侧不需要）。
 * 故本表是「定义单一事实源」，并由 `scripts/agent-boundary-check.mjs` 断言
 * 「每个 mcp 工具要么被闸门纳管、要么在显式排除清单里」——漂移即检查变红
 * （同 check-enum-drift 的精神）。
 *
 * 注意：**不**断言「与 mcp-server 逐一镜像」。两个面各自演进（mcp 现有 56
 * 个，而 agent 面刻意不开放其中一部分，另有 mcp 没有的内部工具），硬编码
 * 数字曾三次漂移。当前不变量见 agent-boundary-check 的两条断言：① 纳管或
 * 显式排除（新增 mcp 工具必须做决定）；② 闸门对未知工具 fail-closed。
 */

/**
 * 工具定义（喂给 LLM 的 function-calling schema + 本地执行信息）。
 */
import {
  DESCRIBE_MCP_TOOL_SPEC,
  MCP_META_TOOL_SPECS,
} from "./mcp-meta-tools";
import { AUTONOMY_TOOL_SPECS } from "../autonomy/autonomy-tool-specs";
import { KB_SEARCH_TOOL_SPEC } from "./kb-search-tool";
import { REMEMBER_TOOL_SPEC } from "./remember-tool";
import { READ_ATTACHMENT_TOOL_SPECS } from "../attachments/read-attachment.tool-specs";
import { WEB_SEARCH_TOOL_SPEC } from "../web-search/web-search-tool.handler";
import { READ_SPILL_TOOL_SPECS } from "../spill/spill.tool-specs";
import { ASK_USER_TOOL_SPEC } from "../ask-user/ask-user.tool-handler";
export interface AgentToolSpec {
  name: string;
  description: string;
  /** JSON Schema 形式的参数（LLM function-calling 用）。 */
  parameters: Record<string, unknown>;
  /** 分级——决定是否需要审批（设计文档 03 §2）。 */
  tier: AgentToolTier;
  /**
   * 硬禁用标记。
   *
   * 与「需审批」的区别：需审批的工具在人工点头后可执行；**硬禁用**的工具
   * 任何情况下都不可执行，且**不提供配置开关**。
   * 当前只有审批类工具（approve/reject_deployment）被硬禁用——理由见
   * HARD_DISABLED_REASON。
   */
  hardDisabled?: true;
  /**
   * 本工具操作的目标资源类型（scope 校验用）。**必填**（审计轮 #11 C2）：
   * 缺省曾会被 validateScope 当作「不绑定资源」直接放行——新增工具忘了写
   * 这一行，scope 白名单就对它失效。改必填后缺省是编译错误，`none` 必须
   * 显式声明（「我考虑过这个工具不绑定资源」是决策，不是遗漏）。
   */
  resourceKind:
    "application" | "executor" | "task" | "project" | "sop" | "none";
  /** 参数中哪个字段承载资源 id（scope 交叉验证用）。 */
  resourceIdParam?: string;
  /**
   * 自由文本参数（TOOLS-05）。
   *
   * 这些字段的内容**本来就会**包含换行、`$`、`|`、`;`、`../`——SOP 正文、
   * YAML front-matter、任务脚本源码、澄清答复都是多行文本。危险模式扫描的
   * 目的是「会被拼进 shell/路径/URL 的值」，对这类字段无差别套用会把正常
   * 写操作判成攻击（`sop_draft` 必被 `invalid_params` 拒绝），并把正常使用
   * 记进 denied 指标，污染安全信号。
   *
   * 语义：该字段（含其整个子树）只做长度/深度闸，跳过 DANGEROUS_PATTERNS。
   * **不是**「跳过一切校验」——执行体本身仍做类型/取值校验，且这些工具
   * 的写入走 ORM/解析器，没有 shell 拼接点。
   */
  freeTextFields?: readonly string[];
  /**
   * 该工具**默认需要人工审批**（独立于全局 writeRequiresApproval 的
   * 逐工具闸）。
   *
   * 为什么需要它：`sop_publish` 的发布权 = 间接的指令注入权（SOP 会成为
   * 另一个 Agent 的执行依据，04 §4.3），这一条不随全局写审批策略放宽而
   * 放宽。注意与 hardDisabled 的区别：需审批的工具人工点头后可执行。
   *
   * 闭环链路（2026-10-28 实施轮 #12，A1 从轮 #11 的「如实降级」收口为真闭环）：
   * ToolExecutorService.requestApproval 把审批单落库（agent_approvals，迁移
   * 1790000000067）并 markWaiting 挂起会话；管理员经 agent.controller 的
   * `POST sessions/:id/approvals/:key/grant|deny` 处置（条件写，结论唯一）；
   * grant 后 controller 对 waiting_input 会话复用既有 resume 链路（reason=
   * resume:approval）恢复执行。判据由 agent-boundary-check.mjs 的 tripwire
   * 钉住：grant 端点与「不可执行」文案不能并存——一方出现另一方必须翻转。
   */
  approvalRequired?: true;
  /**
   * 效果边界（C1，2026-10-31 实施轮）。**必填**。
   *
   * 语义：这次调用的**效果**是否随调用结束而收敛。
   *   `"call"`      —— 效果在本次调用内收敛：只读，或触发/终止/重试/暂停这类
   *                    对**既有**产物的动作（没有新的可执行代码源被创造）。
   *   `"persisted"` —— 会写出或改写**后续会被无门执行**的产物：任务定义
   *                    （glueSource / gitRepo / cron）、SOP 正文与契约、
   *                    指向执行器的指派票据。
   *
   * 为什么必填：候选 C2 的 `sessionScopeEligible(spec)` 用它做准入门槛
   * （`agent-boundary.service.ts` 的审批闸之后），效果会逃出本次调用的工具
   * 不允许被一次点头变成长期放行。缺省曾是「忘了写就默认放行」的形态——
   * 与 `resourceKind`（审计轮 #11 改必填，见 :47-53）同一个教训：安全相关的
   * 维度不许有静默默认值。**新增工具不写这一行就是编译错误。**
   */
  effectBound: "call" | "persisted";
  /**
   * P2-B · 本次调用要**写入**的资源键（纯函数、无 IO、返回去重后的
   * `string[]`；缺省 = 不声明租约）。
   *
   * 语义：执行体在副作用前后由工具层对每个 key acquire/release 租约；
   * 同一 key 同一时刻只能有一个 holder（`resource_lease` 唯一行）。参数
   * 是模型给的 JSON，纯函数必须自己处理缺字段/类型不对——返回空数组 =
   * 这次调用不参与租约（不要抛错，参数形状由执行体负责）。
   *
   * 为什么只给**有副作用**的试点工具声明：租约是串行化写面的手段，只读
   * 工具声明它只会制造无意义的等待。当前试点：`update_task`（task:<id>）
   * 与 `notify.send`（平台外发面；其参数不含收件人，见条目注释）。
   */
  resourceKeys?: (args: Record<string, unknown>) => string[];
  /**
   * 可执行代码源字段（C1）。这些字段的值是**对象**，其键会直通任务定义的
   * 代码源列（见 `EXECUTABLE_SOURCE_KEYS`，`agent-boundary.service.ts`）。
   *
   * 为什么必须单独声明：`create_task_from_template` 的 `overrides` 在 TOOLS-05
   * 下走 `freeTextFields`（跳过危险模式扫描），绑定时又被**原样展开**进
   * CreateTaskDto（`tool-binder.service.ts:548-557` 的 `{...args.overrides}`），
   * 最终经 glueSource 落到执行器（`task-worker.ts` 执行）。第⑦道闸按本字段
   * 定位要检查的对象，攻击链见 `agent-boundary.service.ts` 的
   * EXECUTABLE_SOURCE_KEYS 注释。
   *
   * 2026-11-02 起的双重用途：除了第⑦道闸拿它当判据，审批预览也拿它当
   * **渲染依据**——声明在这个字段里的对象，其 `EXECUTABLE_SOURCE_KEYS` 命中项
   * 在 `agent_approvals.preview` 里以「代码本体 + 长度 + 行数 + 摘要」呈现，
   * 而不是缩成一条摘要。理由：人批的是代码，却只看得到代码的指纹，等于盲批。
   * 声明本字段 = 同时承诺「闸门会检查它」和「审批人看得见它」。
   */
  executableSourceFields?: readonly string[];
}

/**
 * 硬禁用理由（写进 denial message，让模型理解为什么被拒而不是盲目重试）。
 */
export const HARD_DISABLED_REASON =
  "审批类工具对 Agent 永久禁用：DEP-04 审批的核心价值是「申请人 ≠ 审批人」的" +
  "双人原则。若 Agent 既能发起部署又能自行审批，双人原则被彻底架空——" +
  "这是安全红线，不是可调参数（设计文档 03 §2）。";

// ─────────────────────────────────────────────────────────────────────
// 通用参数片段（复用，避免每个工具重复写）
// ─────────────────────────────────────────────────────────────────────
const pagination = {
  page: { type: "integer", minimum: 1, description: "Page number (default 1)" },
  pageSize: {
    type: "integer",
    minimum: 1,
    maximum: 100,
    description: "Items per page (default 20)",
  },
} as const;

// prettier-ignore
const uuid = (desc: string) => ({ type: "string", format: "uuid", description: desc });

const str = (desc: string) => ({ type: "string", description: desc });

/**
 * 47 个收编的工具（对齐 mcp-server/src/tools.ts）。
 *
 * 分级依据（设计文档 03 §2）：
 *   read      —— 只读，默认全开
 *   write     —— 有副作用；其中「可逆/收敛性」的（触发/重试/暂停/终止）
 *                默认允许，其余需审批
 *   dangerous —— 默认禁用或强制审批
 */
export const AGENT_TOOL_SPECS: readonly AgentToolSpec[] = [
  // ═══ 任务组（18，对齐 registerTaskTools）═══
  {
    name: "list_tasks",
    description:
      "List all tasks defined in AutoCodeFlow. Returns id, name, status, cron, and last execution info.",
    parameters: {
      type: "object",
      properties: {
        ...pagination,
        status: str("Filter by task status: active | paused"),
        name: str("Filter by task name (fuzzy match)"),
      },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "get_task",
    description:
      "Get full details of a specific task by its ID, including script source, cron, timeout, and dependencies.",
    parameters: {
      type: "object",
      properties: { taskId: uuid("Task ID") },
      required: ["taskId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "task",
    resourceIdParam: "taskId",
  },
  {
    name: "trigger_task",
    description:
      "Manually trigger a task to run immediately. Returns the execution ID that can be polled with get_execution. " +
      "This is the primary action for ad-hoc verification after a fix.",
    parameters: {
      type: "object",
      properties: {
        taskId: uuid("Task ID"),
        params: {
          type: "object",
          description: "Optional runtime parameters (AUTOFLOW_<KEY> injected)",
        },
      },
      required: ["taskId"],
      additionalProperties: false,
    },
    // 触发是幂等意图且可终止——排障最常用的动作，默认允许
    tier: "write",
    effectBound: "call",
    resourceKind: "task",
    resourceIdParam: "taskId",
  },
  {
    name: "update_task",
    description:
      "Partially update a task (PATCH). Changing cronExpression or the script affects production behaviour — use with evidence.",
    parameters: {
      type: "object",
      properties: {
        taskId: uuid("Task ID"),
        patch: {
          type: "object",
          description: "Fields to update (CreateTaskDto whitelist)",
        },
      },
      required: ["taskId", "patch"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "persisted",
    resourceKind: "task",
    resourceIdParam: "taskId",
    // P2-B：同任务的配置写按 taskId 串行化；旧持有者的写会被 fencing 拒绝。
    // 参数形状（缺 taskId / 非字符串）返回空键，交给执行体的 400 校验收口。
    resourceKeys: (args) => {
      const taskId = typeof args.taskId === "string" ? args.taskId.trim() : "";
      return taskId ? [`task:${taskId}`] : [];
    },
    /** 03 §2：改生产任务配置需审批——不随全局写策略放宽而放宽。 */
    approvalRequired: true,
    // patch 里可能含脚本源码（多行、`$`、`;`），是数据不是 shell 片段
    freeTextFields: ["patch"],
    // C1：patch 直通 CreateTaskDto，可改 glueSource/gitRepo 等可执行代码源
    // （`tool-binder.service.ts` 的 update_task 绑定 → task.service.update）。
    executableSourceFields: ["patch"],
  },
  {
    name: "list_task_versions",
    description:
      "List historical configuration versions of a task (newest first).",
    parameters: {
      type: "object",
      properties: { taskId: uuid("Task ID") },
      required: ["taskId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "task",
    resourceIdParam: "taskId",
  },
  {
    name: "rollback_task_version",
    description:
      "Roll a task back to a specific historical version snapshot. Changes production behaviour.",
    parameters: {
      type: "object",
      properties: {
        taskId: uuid("Task ID"),
        versionId: uuid("Target version ID"),
      },
      required: ["taskId", "versionId"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "persisted",
    resourceKind: "task",
    resourceIdParam: "taskId",
    /** 03 §2：影响运行行为需审批。 */
    approvalRequired: true,
  },
  {
    name: "compare_task_versions",
    description:
      "Diff two task versions, returns changed fields with old/new values.",
    parameters: {
      type: "object",
      properties: {
        taskId: uuid("Task ID"),
        fromVersionId: uuid("Source version ID"),
        toVersionId: uuid("Target version ID"),
      },
      required: ["taskId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "task",
    resourceIdParam: "taskId",
  },
  {
    name: "list_executions",
    description:
      "List recent executions, filterable by task and status. Primary entry point for failure investigation.",
    parameters: {
      type: "object",
      properties: {
        ...pagination,
        taskId: uuid("Filter by task ID"),
        status: str(
          "Filter by status: pending | running | success | failed | timeout | killed | cancelled",
        ),
      },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "get_execution",
    description:
      "Get full execution details including logs and AI analysis. The main evidence source when diagnosing a failure.",
    parameters: {
      type: "object",
      properties: { executionId: uuid("Execution ID") },
      required: ["executionId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    // G5（OSS 对照审计）的只读切片：让 Agent 看到**本会话**的步骤时间线。
    //
    // 存在理由：上下文折叠把早期消息压成摘要（只剩事件名 + 截断预览），
    // 模型要复核「我第 3 步到底查了什么/当时的结论」时没有通道。本工具
    // 提供 langgraph `get_state_history()` 的只读等价物（按 seq 倒序分页），
    // 不提供分叉/回放（那需要检查点，未实现）。
    name: "get_session_steps",
    description:
      "List THIS session's earlier steps (timeline) in chronological order, newest page first. Use it to recall what was already tried/observed when the context digest folded earlier messages. Read-only; does not replay or fork anything.",
    parameters: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Max steps to return (default 10)",
        },
        beforeSeq: {
          type: "integer",
          minimum: 1,
          description:
            "Only return steps with seq < beforeSeq (page backwards; default = latest)",
        },
      },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    // P4：回读**本会话**内之前某次工具调用的结果。
    //
    // 为什么需要：工具结果进模型上下文时会被截断（首尾保留，中间省略），而
    // 有副作用的工具（trigger_task/approve_deployment/update_task）不能为了
    // 「再看一眼完整输出」而重跑——那会重复执行。本工具让模型按 toolCallId
    // 回读已存结果（原文 ≤32KB 时给全文，否则给 preview + sha256 并说明）。
    // 会话隔离由执行器注入的 ctx.sessionId 保证（工具参数里没有 sessionId，
    // 模型无法跨会话读取）。
    name: "get_tool_call_result",
    description:
      "Read back the stored result of a PREVIOUS tool call in this session (use the tool_call id from an earlier assistant message). Prefer this over re-running side-effectful tools just to see their output again. Returns `full` when the sanitized result was stored (<=32KB; per-field strings are capped at 4000 chars), otherwise `preview` + `sha256` with a note that only the preview is available.",
    parameters: {
      type: "object",
      properties: {
        toolCallId: {
          type: "string",
          description:
            "The `id` of the tool call to read (from a previous assistant tool_calls entry)",
        },
      },
      required: ["toolCallId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "analyze_execution",
    description:
      "Trigger AI root-cause analysis on a failed execution. Consumes AI quota (counts toward the session token budget).",
    parameters: {
      type: "object",
      properties: {
        taskId: uuid("Task ID"),
        executionId: uuid("Execution ID"),
      },
      required: ["taskId", "executionId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "task",
    resourceIdParam: "taskId",
  },
  {
    name: "get_execution_stats",
    description:
      "Success rate, average duration and recent-run statistics for a task.",
    parameters: {
      type: "object",
      properties: { taskId: uuid("Task ID") },
      required: ["taskId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "task",
    resourceIdParam: "taskId",
  },
  {
    name: "suggest_schedule",
    description:
      "Get an AI-recommended cron schedule based on execution history. Returns a suggestion only — it does not persist. Consumes AI quota.",
    parameters: {
      type: "object",
      properties: { taskId: uuid("Task ID") },
      required: ["taskId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "task",
    resourceIdParam: "taskId",
  },
  {
    name: "get_execution_logs",
    description: "Paginated execution logs (fromLine + limit).",
    parameters: {
      type: "object",
      properties: {
        executionId: uuid("Execution ID"),
        fromLine: {
          type: "integer",
          minimum: 0,
          description: "Start line (default 0)",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 2000,
          description: "Max lines (default 500, cap 2000)",
        },
      },
      required: ["executionId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "kill_execution",
    description:
      "Force-cancel a running or pending execution. A converging action — safe direction.",
    parameters: {
      type: "object",
      properties: {
        taskId: uuid("Task ID (route is task-scoped)"),
        executionId: uuid("Execution ID"),
      },
      required: ["taskId", "executionId"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    resourceKind: "task",
    resourceIdParam: "taskId",
  },
  {
    name: "retry_execution",
    description:
      "Re-run a past execution (creates a fresh run, replaying the original runtime params).",
    parameters: {
      type: "object",
      properties: {
        taskId: uuid("Task ID"),
        executionId: uuid("Execution ID"),
        params: { type: "object", description: "Override runtime params" },
      },
      required: ["taskId", "executionId"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    resourceKind: "task",
    resourceIdParam: "taskId",
  },
  {
    name: "pause_task",
    description:
      "Pause a task — stops scheduled triggers (in-progress executions are unaffected).",
    parameters: {
      type: "object",
      properties: { taskId: uuid("Task ID") },
      required: ["taskId"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    resourceKind: "task",
    resourceIdParam: "taskId",
  },
  {
    name: "resume_task",
    description: "Resume a previously paused task.",
    parameters: {
      type: "object",
      properties: { taskId: uuid("Task ID") },
      required: ["taskId"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    resourceKind: "task",
    resourceIdParam: "taskId",
  },
  {
    name: "create_task_from_template",
    description:
      "Create a runnable task from a built-in template (scheduled_backup / health_check / data_sync / log_cleanup / webhook_ping). Creating is non-destructive.",
    parameters: {
      type: "object",
      properties: {
        template: str("Template key"),
        name: str("New task name"),
        description: str("Optional description"),
        overrides: {
          type: "object",
          description: "Optional CreateTaskDto field overrides",
        },
      },
      required: ["template", "name"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "persisted",
    resourceKind: "none",
    /**
     * 2026-11-02（登记册 S1-C1 / P0-b2 出清）：**补齐逐工具审批闸**。
     *
     * 修复前的状态（逐字保留在这里，因为它是本行存在的理由）：本条 spec
     * 只有 `tier: "write"`、**没有** `approvalRequired`，而默认策略
     * `writeRequiresApproval=false`（`boundary/agent-boundary.service.ts:68`）
     * ⇒ 该工具在默认配置下**零审批**即可把 `overrides` 落成任务定义，
     * `overrides.glueSource` 一路到执行器（见下 `executableSourceFields`）。
     * 第⑦道闸（C1，2026-10-31）只覆盖「参数里**确实带了**代码源」这一种
     * 载荷；不带代码源的 `overrides`（cron/params/timeout…）在 ⑦ 眼里是
     * 「没命中」⇒ 仍然零门。这条把门补在**工具级**：不论载荷长什么样，
     * 默认策略下都要人点头（与 `update_task` / `deploy_app` 同形）。
     *
     * 为什么这里是 `approvalRequired` 而**不是**靠全局
     * `writeRequiresApproval`：后者是运维可调的宽松开关，而「从模板建任务」
     * 属于 `effectBound: "persisted"`——产物会**在会话之外**被定时/手动无门
     * 执行。安全侧的默认值不能寄在一个默认为 false 的开关上。
     */
    approvalRequired: true,
    // overrides 走 CreateTaskDto，可能含脚本源码（多行/`$`/`;`）
    freeTextFields: ["overrides"],
    // C1（2026-10-31）：overrides 是**可执行代码源**的入口——原样展开进
    // CreateTaskDto（`tool-binder.service.ts:470-480`），glueSource 一路到
    // 执行器。第⑦道闸据此字段拦「自动化会话零审批引入代码源」，并把
    // 这些字段的值**原样**放进审批预览（`tool-executor.service.ts` 的
    // `previewExecutableSource`）——批的人必须看得见自己批的代码。
    executableSourceFields: ["overrides"],
  },

  // ═══ 应用组（6，对齐 registerApplicationTools）═══
  {
    name: "list_applications",
    description: "List registered applications.",
    parameters: {
      type: "object",
      properties: { ...pagination },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "get_application",
    description:
      "Full application details (version, git repo, runtime config).",
    parameters: {
      type: "object",
      properties: { applicationId: uuid("Application ID") },
      required: ["applicationId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "application",
    resourceIdParam: "applicationId",
  },
  {
    name: "create_application",
    description:
      "Register a new application (name / version / runtime). Creating is non-destructive.",
    parameters: {
      type: "object",
      properties: {
        name: str("Application name (globally unique)"),
        version: str("Version string"),
        runtime: str("Runtime: node | python | shell"),
        description: str("Optional description"),
      },
      required: ["name", "version", "runtime"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "update_application",
    description:
      "Update an application (renaming is not supported). Affects production behaviour.",
    parameters: {
      type: "object",
      properties: {
        applicationId: uuid("Application ID"),
        patch: { type: "object", description: "Fields to update" },
      },
      required: ["applicationId", "patch"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    resourceKind: "application",
    resourceIdParam: "applicationId",
    /**
     * 2026-11-02（绑定执行体的同时**裁定**）：逐工具审批。
     *
     * 这条 spec 此前没有 `approvalRequired`、也**没有执行体**——`gate-inventory.ts`
     * 以 `kind: "unbound"` 登记了「今天不可执行」，所以「无门」从未真正生效过。
     * 绑定执行体 = 这条写工具第一次真的能改生产应用，必须同时把门补上；否则
     * 就是「先跑通、审批以后再说」，而本仓明令禁止为了跑通放宽审批。
     *
     * 为什么要门：`patch` 直通 `UpdateApplicationDto`，能改 status / runtime /
     * env / approvalRequired（DEP-04 部署审批开关——关掉它，后续 Agent 部署就
     * 回到零门）。这不是收敛性写操作，而 Agent 又没有属主身份可承担后果。
     * 逐工具闸**不随**全局写策略放宽而放宽（同 update_task / sop_publish）。
     */
    approvalRequired: true,
  },
  {
    name: "delete_application",
    description: "Delete an application by ID. IRREVERSIBLE.",
    parameters: {
      type: "object",
      properties: { applicationId: uuid("Application ID") },
      required: ["applicationId"],
      additionalProperties: false,
    },
    // 不可逆 → dangerous（默认禁用，需显式开启 + 强制审批）
    tier: "dangerous",
    effectBound: "call",
    resourceKind: "application",
    resourceIdParam: "applicationId",
    // 2026-11-27：不可逆写面必须有逐工具审批闸；机器面不得伪造 ADMIN 主体，
    // 执行体只接受由已批准请求上下文注入的真实 actor。
    approvalRequired: true,
  },
  {
    name: "analyze_application",
    description:
      "AI health analysis across an application's tasks. Consumes AI quota.",
    parameters: {
      type: "object",
      properties: { applicationId: uuid("Application ID") },
      required: ["applicationId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "application",
    resourceIdParam: "applicationId",
  },

  // ═══ 互斥组（4，对齐 registerMutexTools · MUTEX-01）═══
  //
  // 分级依据（沿用 03 §2 的「产生多大后果」标尺）：
  //   · list/read —— 只读，全开；
  //   · create —— 新建无破坏（与 create_application 同档：建组本身不改任何
  //     既有应用的行为，应用只在被显式挂组后才受约束）；
  //   · update —— write（可逆但**影响生产并发**）：把 scope 收紧为 global 或
  //     调低 maxConcurrentPerDevice 会立刻限制在跑业务的并发度。按 03 §2
  //     「可逆/收敛性写操作默认放行」列为 write 而非 dangerous——它可随时改回，
  //     且改错不会丢数据（对比 delete_* 的不可逆）；
  //   · delete —— **dangerous**：挂载中的应用会经 FK SET NULL 静默解除互斥，
  //     此后本该串行的独占型负载（浏览器实例/单点登录顶号）可能并发相撞。
  //     不可逆且后果落在生产，与 delete_application 同档（默认禁用 + 强制审批）。
  {
    name: "list_mutex_groups",
    description:
      "List application mutex groups. Apps in one group never run concurrently on the same device (maxConcurrentPerDevice, default 1 = serial). scope=device serialises per device (cross-device concurrent); scope=global serialises platform-wide. Read this before attaching an app to a group.",
    parameters: {
      type: "object",
      properties: { ...pagination },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "create_mutex_group",
    description:
      "Create an application mutex group. Creating is non-destructive — existing applications keep their behaviour until an app is explicitly attached via update_application's mutexGroupId.",
    parameters: {
      type: "object",
      properties: {
        name: str("Unique group name (max 64 chars)"),
        maxConcurrentPerDevice: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description:
            "Concurrent runs per device (1-100, default 1 = serial). Meaning platform-wide when scope=global.",
        },
        scope: {
          type: "string",
          enum: ["device", "global"],
          description:
            "device (default) = serial per device, cross-device concurrent; global = serial platform-wide (single-sign-on takeover)",
        },
        description: str("Optional description (max 500 chars)"),
      },
      required: ["name"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "update_mutex_group",
    description:
      "Update a mutex group (name / maxConcurrentPerDevice / scope / description). Takes effect on the next dispatch — tightening scope to global or lowering maxConcurrentPerDevice immediately restricts production concurrency.",
    parameters: {
      type: "object",
      properties: {
        groupId: uuid("Mutex group ID"),
        name: str("New group name (unique)"),
        maxConcurrentPerDevice: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "New per-device concurrency (1-100)",
        },
        scope: {
          type: "string",
          enum: ["device", "global"],
          description: "New scope: device | global",
        },
        description: str("New description (max 500 chars)"),
      },
      required: ["groupId"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "delete_mutex_group",
    description:
      "Delete a mutex group. IRREVERSIBLE and affects production: attached applications silently lose the mutual-exclusion constraint (mutexGroupId is nulled), so workloads that must never overlap can start colliding. The backend refuses with 409 while apps are still attached unless force=true.",
    parameters: {
      type: "object",
      properties: {
        groupId: uuid("Mutex group ID"),
        force: {
          type: "boolean",
          description:
            "Delete even when applications are still attached (they silently lose the constraint)",
        },
      },
      required: ["groupId"],
      additionalProperties: false,
    },
    tier: "dangerous",
    effectBound: "call",
    // SCOPE-WAIVER(delete_mutex_group)：审计轮 #11 C2 唯一豁免。groupId 不是
    // 任何既有 scope 集合（applications/executors/tasks/projects/sops）的键，
    // 绑定它需要给 scope 模型新增 mutex_groups 维度（闸门 + 会话创建 +
    // buildEventScope 三处同批）——属设计面改动，不为单工具擅动。当前实际
    // 防线：dangerous 默认禁用（allowDangerous=false）+ 即便开闸仍强制审批
    // （dangerousRequiresApproval 默认 true）+ 409 挂载守卫，人工点头时
    // groupId 在审批单 reason 里可见。扩维度后删除本豁免。
    resourceKind: "none",
  },

  // ═══ 部署与审批组（9，对齐 registerDeploymentTools）═══
  {
    name: "list_deployments",
    description: "List deployments, filterable by application ID.",
    parameters: {
      type: "object",
      properties: {
        ...pagination,
        applicationId: uuid("Filter by application ID"),
      },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "deploy_application",
    description:
      "Deploy an application to an executor (auto-selects the lowest-load executor when executorId is omitted). " +
      "With approval enabled this returns approvalStatus=pending_approval and is NOT dispatched until a human approves — " +
      "report that back rather than retrying.",
    parameters: {
      type: "object",
      properties: {
        applicationId: uuid("Application ID"),
        executorId: uuid("Target executor (optional)"),
        version: str("Version to deploy (optional)"),
      },
      required: ["applicationId"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    resourceKind: "application",
    resourceIdParam: "applicationId",
  },
  {
    // TOOLS-03：此前 schema 要求 `name` 且 resourceIdParam="name"，而执行体
    // 读 args.applicationId、scope 闸拿 name 比 application **id** —— 三处
    // 互相矛盾，真实调用必然失败（scope 恒不命中 / 空 id 部署）。这里按
    // 「执行体 + scope 的既有语义」对齐为 applicationId（与 deploy_application
    // 同参，保留别名以兼容既有提示词与文档）。
    name: "deploy_app",
    description:
      "Deploy an application by application ID (alias of deploy_application; same approval semantics).",
    parameters: {
      type: "object",
      properties: {
        applicationId: uuid("Application ID"),
        executorId: uuid("Target executor (optional)"),
      },
      required: ["applicationId"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    resourceKind: "application",
    resourceIdParam: "applicationId",
  },
  {
    name: "upgrade_deployment",
    description:
      "Trigger an overlay upgrade for a running deployment (pulls the latest application version). applicationId must be the application that owns the deployment — it is scope-checked and cross-verified against deploymentId by the handler.",
    parameters: {
      type: "object",
      properties: {
        deploymentId: uuid("Deployment ID"),
        applicationId: uuid(
          "Application ID that owns this deployment (scope-checked)",
        ),
      },
      required: ["deploymentId", "applicationId"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    // 2026-11-27：deploymentId 无法直接做 scope 校验，必须显式带 applicationId
    // 才能被 validateScope 的 applications 白名单圈住；handler 再用
    // AppDeploymentService.findById 反查归属做交叉验证。
    resourceKind: "application",
    resourceIdParam: "applicationId",
    /** 03 §2：影响在跑部署需审批。 */
    approvalRequired: true,
  },
  {
    name: "stop_deployment",
    description:
      "Stop a running application deployment. applicationId must be the application that owns the deployment — it is scope-checked and cross-verified against deploymentId by the handler.",
    parameters: {
      type: "object",
      properties: {
        deploymentId: uuid("Deployment ID"),
        applicationId: uuid(
          "Application ID that owns this deployment (scope-checked)",
        ),
      },
      required: ["deploymentId", "applicationId"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    resourceKind: "application",
    resourceIdParam: "applicationId",
    /** 03 §2：停掉在跑应用需审批。 */
    approvalRequired: true,
  },
  {
    name: "list_pending_approvals",
    description: "List deployments awaiting approval (requires ADMIN).",
    parameters: {
      type: "object",
      properties: { ...pagination },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "approve_deployment",
    description:
      "Approve a pending deployment — dispatches it. Approver must differ from requester (second-person rule).",
    parameters: {
      type: "object",
      properties: {
        deploymentId: uuid("Deployment ID"),
        reason: str("Optional reason (<=200 chars)"),
      },
      required: ["deploymentId"],
      additionalProperties: false,
    },
    tier: "dangerous",
    effectBound: "call",
    // ★ 安全红线：永久硬禁用，不提供配置开关
    hardDisabled: true,
    resourceKind: "none",
  },
  {
    name: "reject_deployment",
    description: "Reject a pending deployment; it is never dispatched.",
    parameters: {
      type: "object",
      properties: {
        deploymentId: uuid("Deployment ID"),
        reason: str("Optional reason"),
      },
      required: ["deploymentId"],
      additionalProperties: false,
    },
    tier: "dangerous",
    effectBound: "call",
    // 同上：Agent 不应能替人做拒绝决定
    hardDisabled: true,
    resourceKind: "none",
  },
  {
    name: "cancel_deployment",
    description:
      "Cancel your own pending deployment request (requester-only exit). Releases the in-flight slot.",
    parameters: {
      type: "object",
      properties: { deploymentId: uuid("Deployment ID") },
      required: ["deploymentId"],
      additionalProperties: false,
    },
    // 撤回自己的请求不破坏双人原则，且是释放占坑的必要动作 → 因此先前按
    // 「write 无需逐工具审批」定档。
    //
    // ⚠️ 2026-11-02 改判（绑定执行体的同时）：上面那句只在「提交者**本人**
    // 撤回」时成立，而 Agent 不是具名用户。`cancelDeployment` 的发起人校验
    // 是 `meta.requestedBy != null && actor.id != null && requestedBy !== actor.id`
    // （`app-deployment.service.ts:1776-1783`）——`actor.id = null`（机器面，
    // 与 deployApp 的 `{ id: null, name: "agent" }` 同形）会**跳过**这段校验，
    // 于是绑定后 Agent 能撤掉**任何人的**待审批部署请求（不止自己发起的），
    // 改写 approvalStatus/status 两列并落事件流。这不再是「释放自己的占坑」，
    // 而是高影响、影响双人审批事实的动作 ⇒ 必须人点头。
    // 逐工具闸不随全局写策略放宽而放宽。
    tier: "write",
    effectBound: "call",
    resourceKind: "none",
    approvalRequired: true,
  },

  // ═══ 执行器组（3，对齐 registerExecutorTools）═══
  {
    name: "list_executors",
    description: "List executors with their status and current load.",
    parameters: {
      type: "object",
      properties: { ...pagination },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "get_executor",
    description:
      "Single executor detail: config, status, group/tags, resource usage, heartbeat-reported running executions.",
    parameters: {
      type: "object",
      properties: { executorId: uuid("Executor ID") },
      required: ["executorId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "executor",
    resourceIdParam: "executorId",
  },
  {
    name: "get_executor_metrics",
    description:
      "7-day stats (successRate / avgDurationMs) plus current runningTaskCount / cpuUsage / memUsage.",
    parameters: {
      type: "object",
      properties: { executorId: uuid("Executor ID") },
      required: ["executorId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "executor",
    resourceIdParam: "executorId",
  },

  // ═══ 可观测组（3，对齐 registerObservabilityTools）═══
  {
    name: "get_execution_timeline",
    description:
      "Execution timeline: created -> started -> finished, plus a failure triage card (reason -> suggested first action).",
    parameters: {
      type: "object",
      properties: { executionId: uuid("Execution ID") },
      required: ["executionId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "list_dead_letters",
    description: "Callback dead-letter backlog per executor.",
    parameters: {
      type: "object",
      properties: { ...pagination },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "get_scheduler_health",
    description:
      "Scheduler health snapshot: leader election, BullMQ queue depths, tick rate, trigger counters, P99 trigger latency.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },

  // ═══ 审计组（1，对齐 registerAuditTools）═══
  {
    name: "list_audit_logs",
    description: "Query the audit log (pagination + whitelisted filters).",
    parameters: {
      type: "object",
      properties: {
        ...pagination,
        action: str("Filter by action"),
        resource: str("Filter by resource"),
        userId: str("Filter by user ID"),
        username: str("Filter by username"),
        startTime: str("ISO start time"),
        endTime: str("ISO end time"),
      },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },

  // ═══ 项目组（3，对齐 registerProjectTools）═══
  {
    name: "list_projects",
    description:
      "Projects visible to the current credential, each with myRole.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "get_project_members",
    description: "Members (userId + role) of one project.",
    parameters: {
      type: "object",
      properties: { projectId: uuid("Project ID") },
      required: ["projectId"],
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "project",
    resourceIdParam: "projectId",
  },
  {
    name: "get_my_project_roles",
    description:
      "Caller's project memberships: { userId, isAdmin, memberships }.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
];

/**
 * 内部工具（设计文档 03 §4 + 10 §调整2）：Agent 专属能力，mcp-server 不
 * 暴露——它们是「Agent 的能力」，不是「外部 AI 管理 AutoCodeFlow」的能力。
 *
 * ## 为什么独立成表而不是塞进 AGENT_TOOL_SPECS
 * AGENT_TOOL_SPECS 是 mcp-server 工具的**收编镜像**（当前 56 → 纳管 47，
 * 差额在 `scripts/agent-boundary-check.mjs` 的显式排除清单里逐项声明）。
 * 内部工具进同一数组会打破「纳管集合只放 mcp 工具」这个不变量。分表后：
 * 边界检查只对 AGENT_TOOL_SPECS 断言，内部工具数量自由生长（07 §7 之后还会
 * 加），两者最终在 ALL_AGENT_TOOL_SPECS 合流，闸门与 LLM 都只见合流后的全集。
 *
 * ## P5 的 6 个 SOP 工具（03 §4）
 * sop_publish 默认需审批（发布权 = 间接指令注入权，04 §4.3）；澄清场景的
 * 小版本修订走 sop_reply_clarification 自主路径（04 §4.3：后续小版本可配
 * 自主）——但仍然过与人工发布同一道严格校验 + 不可变快照。
 */
export const AGENT_INTERNAL_TOOL_SPECS: readonly AgentToolSpec[] = [
  {
    name: "sop_list",
    description:
      "List SOPs with slug, title, status (draft|published|deprecated), currentVersion.",
    parameters: {
      type: "object",
      properties: {
        ...pagination,
        status: str("Filter by status: draft | published | deprecated"),
      },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    name: "sop_get",
    description:
      "Get one SOP by id or slug: front-matter (machine contract: target/capabilities/acceptance/constraints) + body markdown.",
    parameters: {
      type: "object",
      properties: {
        sopId: uuid("SOP id (either sopId or slug)"),
        slug: str("SOP slug (either sopId or slug)"),
      },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "sop",
    resourceIdParam: "sopId",
  },
  {
    name: "sop_draft",
    description:
      "Create or update a SOP draft: slug, title, frontMatterYaml (machine contract), bodyMarkdown. Drafts are NOT executable until published.",
    parameters: {
      type: "object",
      properties: {
        slug: {
          type: "string",
          pattern: "^[a-z0-9][a-z0-9-]{0,127}$",
          description:
            "Machine-readable slug, lowercase letters/digits/hyphens",
        },
        title: str("Human-readable title"),
        frontMatterYaml: {
          type: "string",
          description:
            "YAML front-matter (machine contract). Parsed and validated; unknown keys rejected at publish.",
        },
        bodyMarkdown: {
          type: "string",
          description: "Markdown body for humans/LLM",
        },
      },
      required: ["slug", "title"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "persisted",
    resourceKind: "none",
    // SOP 正文/YAML 必然多行（TOOLS-05）
    freeTextFields: ["frontMatterYaml", "bodyMarkdown"],
  },
  {
    name: "sop_publish",
    description:
      "Publish a SOP version (strict validation + immutable snapshot + contentHash). Requires human approval — publishing grants instruction authority over executor agents.",
    parameters: {
      type: "object",
      properties: {
        sopId: uuid("SOP id"),
        bump: {
          type: "string",
          enum: ["patch", "minor", "major"],
          description: "Version bump (default patch; first publish is 1.0.0)",
        },
        changelog: str("What changed in this version"),
      },
      required: ["sopId"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "persisted",
    resourceKind: "sop",
    resourceIdParam: "sopId",
    /** 发布权 = 指令注入权（04 §4.3）——默认审批，不随全局写策略放宽。 */
    approvalRequired: true,
  },
  {
    name: "sop_assign",
    description:
      "Assign a published SOP version to an executor (agent:sop capable). Creates an assignment ticket the executor pulls via agent-collab poll.",
    parameters: {
      type: "object",
      properties: {
        sopId: uuid("SOP id"),
        version: str("Version (default: currentVersion)"),
        executorId: uuid(
          "Target executor id (either executorId or executorAddress)",
        ),
        executorAddress: str(
          "Target executor address (either executorId or executorAddress)",
        ),
      },
      required: ["sopId"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "persisted",
    resourceKind: "sop",
    resourceIdParam: "sopId",
  },
  {
    name: "sop_reply_clarification",
    description:
      "Reply to an executor-agent clarification. resolution: answered | sop_amended (provide amended content; publishes a new patch version autonomously) | escalated_to_human.",
    parameters: {
      type: "object",
      properties: {
        clarificationId: str("Clarification id to reply to"),
        resolution: {
          type: "string",
          enum: ["answered", "sop_amended", "escalated_to_human"],
          description: "How the clarification is resolved",
        },
        answer: str("Reply text (goes back to the executor agent)"),
        amendedFrontMatterYaml: {
          type: "string",
          description:
            "Required when resolution=sop_amended (if contract changed)",
        },
        amendedBodyMarkdown: {
          type: "string",
          description: "Required when resolution=sop_amended (if body changed)",
        },
        changelog: str("Change note for the amended version"),
      },
      required: ["clarificationId", "resolution", "answer"],
      additionalProperties: false,
    },
    freeTextFields: [
      "answer",
      "amendedFrontMatterYaml",
      "amendedBodyMarkdown",
      "changelog",
    ],
    tier: "write",
    effectBound: "persisted",
    // resourceKind=none：clarificationId 不是 scope 白名单的资源键，闸门的
    // 交叉验证不适用。但回复权 = 修订权（sop_amended 自主发版）——归属校验
    // 在工具执行体入口补齐（ToolExecutorService，B-3）：仅限本会话复核的
    // 澄清，或澄清所属 SOP ∈ 会话 scope.sops 白名单。
    resourceKind: "none",
  },
  /**
   * P1.2 · 受控外发例外（产品明确授权，2026-12-08）。
   *
   * Phase 0 原本规定无人值守员工「不放外发」；本轮产品决定只放开这一个受控
   * 例外：员工执行可以把一条通知发到中台**已配置且启用**的渠道。边界：
   *   · 不接受 channels / webhookUrl / url / recipients / endpoint 等任何
   *     控制参数——渠道由服务端按 ChannelConfigStore 里启用的配置决定；
   *   · args 里任何 http(s) 地址 / webhook 控制参数一律硬拒绝（正文文本除外）；
   *   · 范围：员工所属 project 的通知配置；projectId 为空只允许全局渠道
   *     （Phase 0 渠道配置实体尚无 projectId 维度，范围分支见执行体注释）；
   *   · 无可用渠道时明确失败、零投递，不静默成功。
   *
   * tier 取 write：语义上是对外副作用；不标 dangerous、不挂逐工具审批，是
   * 因为 Phase 0 无人值守会话没有人工点头环节，且发送面被「只能发到已配置
   * 渠道」收窄——上游渠道配置本身由管理员在中台开启。无门理由登记在
   * GATE_INVENTORY 的 upstream-gated。
   */
  {
    name: "notify.send",
    description:
      "Send a notification to the channels configured and enabled in this platform. " +
      "Controlled outbound exception for unattended employee_run sessions. " +
      "Channels, recipients and addresses are decided server-side; this tool accepts NO " +
      "channel, webhook, URL or recipient parameter. Title and content are free text; a URL " +
      "appearing inside the text is never used as a send destination.",
    parameters: {
      type: "object",
      properties: {
        title: str("Notification title (free text)"),
        content: str(
          "Notification body (free text; a URL written in the text is not a send destination)",
        ),
        level: {
          type: "string",
          enum: ["info", "warning", "critical"],
          description: "Severity level (default info)",
        },
      },
      required: ["title", "content"],
      additionalProperties: false,
    },
    freeTextFields: ["title", "content"],
    tier: "write",
    effectBound: "call",
    resourceKind: "none",
    // P2-B：notify.send 的**实际参数**只有 title/content/level——渠道与
    // 收件人由服务端决定，工具参数里既没有 employeeId 也没有 recipient
    // （执行体显式拒绝这类控制参数）。因此租约锁的是平台外发面本身：
    // 同一进程内同一时刻只允许一个 notify.send 进入发送段，避免并发写
    // 同一通知通道/重复外发。P3 若把渠道维度拆进参数，再换成
    // `notify:<channel>` 的细粒度键。
    resourceKeys: () => ["notify:global"],
  },
  DISPATCH_TO_MY_NODE_SPEC, // ADR-055 规格与执行体同文件
  /**
   * P1 S2 · control-plane, intentionally read-tier / not capability-gated。
   *
   * 它只新建内部 `employee_decision` 记录与 ask 展示消息：不触达业务对象、
   * 不外发、不改变任何既有对象，也不执行裁决（收敛在中台由主脑/ADMIN 完成）。
   * 请示权是员工的**控制面升级通道**——任何数字员工都必须能向主脑请示，
   * 不应要求岗位 capability 授权；employee_chat 门禁对 read tier 不要求
   * capability 映射，故保持 read tier 且不挂逐工具审批，不挂起当前回合。
   * 暴露面由 SESSION_TOOL_ALLOWLIST 收窄为仅 employee_chat；下面的
   * `isGenericReadTool` 显式把它排除在「所有只读工具」集合之外，避免借
   * ops_watch / incident / employee_run 等白名单泄漏。
   */
  {
    name: "raise_decision",
    description:
      "Raise a fact/strategy conflict for the employee brain to decide. " +
      "Creates a proposed decision with a 30-minute SLA and an ask message in the " +
      "session; it never suspends the current turn and never applies the choice.",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["fact", "strategy"],
          description:
            "fact = conflicting facts; strategy = conflicting advice",
        },
        subjectType: str(
          "Business object type (customer | order | ticket | custom)",
        ),
        subjectId: str("Business object id"),
        question: str("The conflict question to decide"),
        options: {
          type: "array",
          minItems: 2,
          items: {
            type: "object",
            properties: {
              key: str("Stable option key (unique within this decision)"),
              label: str("Human-readable option label"),
              impact: str("Impact of choosing this option"),
            },
            required: ["key", "label", "impact"],
            additionalProperties: false,
          },
          description: "At least two options with unique keys",
        },
        evidence: {
          type: "array",
          items: str("Evidence text"),
          description: "Optional evidence snippets",
        },
      },
      required: ["kind", "subjectType", "subjectId", "question", "options"],
      additionalProperties: false,
    },
    freeTextFields: ["question", "options", "evidence"],
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  /**
   * P3-B · 主管裁决（授权链审批）。
   *
   * L2 主管员工替**直接下属** L1 裁决 proposed decision。manager 的
   * employeeId 只从服务端写入的 session.contextJson 读（模型不可自证），
   * 服务层强校验 grade='L2' + `target.managerId === manager.id`；工具本身
   * 不信任模型参数。不设 `approvalRequired`——该工具**本身就是审批动作**，
   * 再套一层审批只会形成套娃。
   *
   * 暴露面由 SESSION_TOOL_ALLOWLIST 收窄到 `employee_run` / `employee_chat`；
   * 其他会话类型（ops_watch / incident / sop_* / plan）都看不到它。
   */
  {
    name: "resolve_subordinate_decision",
    description:
      "Resolve a proposed decision raised by a direct subordinate. The caller must be that " +
      "subordinate's L2 manager; manager identity comes from the server-side session context, " +
      "never from tool arguments.",
    parameters: {
      type: "object",
      properties: {
        decisionId: uuid("Decision id to resolve"),
        chosen: str("Option key (must be one of options[].key)"),
        rationale: {
          type: "string",
          maxLength: 4000,
          description: "Why this option was chosen (required)",
        },
      },
      required: ["decisionId", "chosen", "rationale"],
      additionalProperties: false,
    },
    freeTextFields: ["rationale"],
    tier: "write",
    effectBound: "call",
    resourceKind: "none",
  },
  // Wave 33 · C03/C04：知识库检索（员工可用的只读工具；主体由服务端会话推导）。
  KB_SEARCH_TOOL_SPEC,
  // Wave 33 · C05：运行期写记忆（写面；默认只 private 域，暴露面由白名单与能力投影收窄）。
  REMEMBER_TOOL_SPEC,
  // Wave 34 · W34-1：工作项读取通道。read tier ⇒ 由 isGenericReadTool 自动进入
  // employee_run / employee_chat 等只读面，不必手写白名单（这正是「干活的人得先
  // 看得见派给自己的单子」该有的默认）。
  LIST_MY_WORK_ITEMS_TOOL_SPEC,
  GET_WORK_ITEM_TOOL_SPEC,
  // Wave 34 · W34-4：无人值守请示。read tier 同上，自动进 employee_run——那恰恰是
  // 最需要请示的一侧（raise_decision 被 EMPLOYEE_CHAT_ONLY_TOOLS 挡在外面）。
  RAISE_DECISION_ASYNC_TOOL_SPEC,
  /**
   * Wave 38 · W38-1（r74 P0-1）：`present`——本轮交付文件声明。
   *
   * 为什么是 `write` 而不是 `read`：它**写库**（`agent_turn_deliverables`），
   * 用 read 只是为了让能力投影/白名单少过一道关——把「有副作用」说成「只读」，
   * 正是本仓 `HIGH_RISK_NAME_PATTERN` 那条判据要防的形态。但它只**新建自己这一轮的
   * 声明行**：不外发、不改任何业务对象、不改变既有行（唯一键 upsert 只覆盖同
   * `(sessionId, turnSeq, path, source)` 的声明本身）⇒ 不挂逐工具审批，
   * 无门理由登记在 `gate-inventory.ts`；非 read tier ⇒ 必须登记
   * `CAPABILITY_TO_TOOLS`（deliverable.declare），否则员工会话 fail-closed。
   */
  PRESENT_TOOL_SPEC,
  // Wave 34 · W34-3：员工侧委派。write tier ⇒ 不进通用只读面，只在 employee_chat
  // 白名单里显式放行（有人值守）；无人值守会话不做横向派活。
  DELEGATE_TOOL_SPEC,
  ...MCP_META_TOOL_SPECS,
  DESCRIBE_MCP_TOOL_SPEC,
  // W3-3：会话内子代理（spawn/control）内部工具。
  ...AUTONOMY_TOOL_SPECS,
  // Wave 44–47：只读附件回读、受控 Web 检索、溢写回读、交互提问（均 tier=read）。
  ...READ_ATTACHMENT_TOOL_SPECS,
  WEB_SEARCH_TOOL_SPEC,
  ...READ_SPILL_TOOL_SPECS,
  ASK_USER_TOOL_SPEC,
];

/** 闸门与 LLM 可见的全集：收编工具 + 内部工具（设计文档 10 §调整2）。 */
export const ALL_AGENT_TOOL_SPECS: readonly AgentToolSpec[] = [
  ...AGENT_TOOL_SPECS,
  ...AGENT_INTERNAL_TOOL_SPECS,
];

/** 按名字索引（O(1) 查表，闸门每次调用都要查）。 */
export const AGENT_TOOL_BY_NAME: ReadonlyMap<string, AgentToolSpec> = new Map(
  ALL_AGENT_TOOL_SPECS.map((t) => [t.name, t]),
);

/**
 * 会话类型 → 可用工具白名单（设计文档 03 §5.1 第①道检查）。
 *
 * `null` 表示「该类型不限制工具」（仅用于 chat：管理员直接对话，与
 * 人工操作同权限面，闸门仍逐调用判 tier）。
 *
 * 这是**第一维**。第二维（阶段）见 `SESSION_PHASE_TOOL_ALLOWLIST`——
 * 阶段只做**收窄**，永远不可能把这里没有的工具放出去。
 */
/**
 * P1 S2：`raise_decision` 保持 read tier 是刻意的治理决定——它是员工的
 * 控制面升级通道，**不应要求岗位 capability 授权**。但不能因此借任何
 * 「所有只读工具」过滤表达式泄漏到 ops_watch / incident / employee_run；
 * 只在 employee_chat allowlist 里显式放行。
 */
const EMPLOYEE_CHAT_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "raise_decision",
  // Wave 44–47：交互会话/工作台专用工具（tier=read，但不应经由通用只读推导自动放宽到
  // ops_watch/incident/sop_*/app_scaffold/employee_run 等无人值守自动化会话；
  // `chat`（null 不限）与 `employee_chat` 有人值守会话仍可完整使用）。
  "describe_mcp_tool",
  "list_attachments",
  "read_attachment",
  "web_search",
  "read_spill",
  "ask_user",
]);
const isGenericReadTool = (t: AgentToolSpec): boolean =>
  t.tier === "read" && !EMPLOYEE_CHAT_ONLY_TOOLS.has(t.name);

/**
 * 只读工具名集合（`tier === "read"`）。供纯只读会话类型（`ops_watch` / `plan` /
 * `employee_chat`）共用，避免同一过滤表达式散落多处；冻结数组，下游只能读、
 * 不能就地改写。
 */
const READ_ONLY_TOOL_NAMES: readonly string[] = Object.freeze(
  ALL_AGENT_TOOL_SPECS.filter(isGenericReadTool).map((t) => t.name),
);

export const SESSION_TOOL_ALLOWLIST: Record<string, readonly string[] | null> =
  {
    /**
     * 运维值守：**纯只读**。定时巡检不应有副作用——它每小时醒一次，
     * 任何写操作都会被重复执行很多次。
     */
    ops_watch: READ_ONLY_TOOL_NAMES,

    /**
     * 事件处置：只读 + 有限的收敛性写操作（触发/重试/暂停/终止）。
     * 刻意**不含** update_task / delete_* / approve_*——故障处置场景下
     * 改配置与审批应由人来决定。
     */
    incident: ALL_AGENT_TOOL_SPECS.filter(
      (t) =>
        isGenericReadTool(t) ||
        [
          "trigger_task",
          "retry_execution",
          "kill_execution",
          "pause_task",
          "resume_task",
          "spawn_subagent",
          "control_subagent",
        ].includes(t.name),
    ).map((t) => t.name),

    /**
     * SOP 起草：读 + SOP 工具（起草/发布/指派）+ 建应用/建任务/部署
     * （部署仍需审批；sop_publish 逐工具默认审批——发布权 = 间接指令注入权）。
     * MUTEX-01：含 create_mutex_group——起草「独占型资源」编排（浏览器实例/
     * 单点登录账号）时需要先建组再挂应用；建组本身不改任何既有应用行为。
     */
    sop_authoring: ALL_AGENT_TOOL_SPECS.filter(
      (t) =>
        isGenericReadTool(t) ||
        [
          "create_application",
          "create_mutex_group",
          "create_task_from_template",
          "deploy_application",
          "deploy_app",
          "trigger_task",
          "sop_draft",
          "sop_publish",
          "sop_assign",
          "spawn_subagent",
          "control_subagent",
        ].includes(t.name),
    ).map((t) => t.name),

    /**
     * SOP 复核（P6 澄清循环 + 交付复核）：读（含 sop_get/sop_list——复核
     * 要先读 SOP）+ 澄清回复 + trigger_task（04 §3 ⑤ 独立验证——执行器
     * 回报「完成」不等于真成功，中台按 acceptance kind=platform 真跑一次；
     * 可触发的任务被会话 scope 的 tasks 集合收窄）。**没有**
     * sop_draft/sop_publish——修订只经 sop_reply_clarification 的受控路径
     * （发 patch 版本），不给复核会话自由发布权。
     */
    sop_review: ALL_AGENT_TOOL_SPECS.filter(
      (t) =>
        isGenericReadTool(t) ||
        t.name === "sop_reply_clarification" ||
        t.name === "trigger_task",
    ).map((t) => t.name),

    /**
     * 应用脚手架（P5/P7）：建应用/建任务/部署，外加 MUTEX-01 的建组
     * （脚手架一个需要独占资源的应用时，先建互斥组再挂上去）。
     */
    app_scaffold: ALL_AGENT_TOOL_SPECS.filter(
      (t) =>
        isGenericReadTool(t) ||
        [
          "create_application",
          "create_mutex_group",
          "create_task_from_template",
          "deploy_application",
          "deploy_app",
          "trigger_task",
          "spawn_subagent",
          "control_subagent",
        ].includes(t.name),
    ).map((t) => t.name),

    /** 人工对话：不限工具（管理员与 Agent 对话，等价于管理员自己在操作）。 */
    chat: null,

    plan: READ_ONLY_TOOL_NAMES, // N11/ADR-044：Plan 只读面，写/destructive 由 plan-agent-gate 恒拒

    /**
     * 数字员工无人值守执行（切片 B，Phase 0）：只读面 + 两个受控写例外
     * `notify.send`（P1.2，产品明确授权）与 `resolve_subordinate_decision`
     * （P3-B，主管审批；服务层强校验 L2/直接下属）。除此之外不放任何删除、
     * 部署、触发类工具；其余有副作用的工具留待 Phase 1 接入
     * human-in-the-loop 后再评估。
     */
    employee_run: [
      ...ALL_AGENT_TOOL_SPECS.filter(isGenericReadTool).map((t) => t.name),
      // P1.2 受控例外：唯一放行给无人值守员工的外发工具（见 notify.send 规格）。
      "notify.send",
      // P3-B：主管裁决（服务层强校验 L2 + 直接下属；manager 身份来自会话快照）。
      "resolve_subordinate_decision",
      // Wave 38 · W38-1（r74 P0-1）：无人值守员工也要能声明「这一轮产出了哪些文件」——
      // 「员工干成了什么」在数据面只能靠这张表回答，而 employee_run 恰恰是最主要的
      // 产出一侧。它只写声明行、不改业务状态，故与 notify.send 同列为受控写例外；
      // 放行不等于无条件执行：write tier ⇒ employee_run 门禁按 CAPABILITY_TO_TOOLS
      // 求 deliverable.declare，员工版本未授予即 fail-closed，投影侧同一条映射还会
      // 把工具从模型眼前裁掉（不是「看得见但必然被拒」）。
      "present",
    ],

    /**
     * 员工工位 v2（契约 §2.1）：业务人员以员工身份发起的有人值守会话。
     * 只读集之上放两个受控写例外：`notify.send`（服务端决定渠道/收件人，
     * 工具不接受任何渠道/URL/收件人参数）与 P3-B 的
     * `resolve_subordinate_decision`（manager 身份只取会话快照）；其余写/
     * 外发/删除/部署/触发类工具一律不放。两者都先过 user 主体的 E∩G∩S +
     * 能力策略求值（executor 侧 employee_chat 门禁），allow 才执行。
     */
    employee_chat: [
      ...READ_ONLY_TOOL_NAMES,
      "notify.send",
      // Wave 38 · W38-1：有人值守会话同样声明本轮交付文件（判据同 employee_run：
      // write tier ⇒ 求 deliverable.declare，未授予即 fail-closed + 投影裁掉）。
      "present",
      "dispatch_to_my_node", // ADR-055 派活到本人 personal 节点
      // Wave 33 · C05：有人值守会话可把一条受控记忆写进 private 域。
      //
      // 只给 employee_chat、**不给** employee_run：无人值守会话 + 「写进未来提示面」
      // = 持久化 prompt injection 通道，放开前必须先接上入站内容护栏（C10 已落地，
      // 但 employee_run 侧的记忆写入治理尚未定稿）。employee_chat 有人在场，用户
      // 能立刻纠正一条坏记忆。
      //
      // 放行不等于无条件执行：remember 是 write tier，employee_chat 门禁会按
      // CAPABILITY_TO_TOOLS 求出 memory.write 并要求该员工版本持有此能力，否则
      // fail-closed 拒绝；投影侧同样按能力裁剪，未授予时模型根本看不见这个工具
      // （不是「看得见但必然被拒」）。域由装配处的 allowedScopes 再收一次：只放 private。
      "remember",
      "raise_decision",
      // Wave 44–47：有人值守员工对话可按需使用附件回读、溢写回读、受控检索、MCP 工具描述与结构化追问。
      "describe_mcp_tool",
      "list_attachments",
      "read_attachment",
      "web_search",
      "read_spill",
      "ask_user",
      // Wave 34 · W34-3：把一件事交给别的员工。
      //
      // 只给 employee_chat、**不给** employee_run：无人值守会话不该有横向派活面
      // （写面工具 + 无人监督 = 可以无限转发，且委派正文会成为接收方无人值守
      // 执行时的指令依据）。执行体另外要求 createdBy 是 `user:` 主体，`system:`
      // 发起的值守会话即使被放进这个白名单也会被拒。
      //
      // 放行不等于无条件执行：write tier ⇒ employee_chat 门禁按
      // CAPABILITY_TO_TOOLS 求 delegation.propose，员工版本未授予即 fail-closed；
      // 投影侧同一条映射决定「未授予时模型看不见这个工具」。落库复用
      // EmployeeDelegationService.propose 的全部判据（grant / 链深 / 链内回环 /
      // 归档禁用），本工具不新增授权通道。
      "delegate_to_employee",
      // P3-B：主管裁决（同上；模型参数不能指定 manager）。
      "resolve_subordinate_decision",
    ],
  };

/**
 * 会话类型 × **阶段** → 可用工具子集（第二维；**只收窄**）。
 *
 * 键形状与 `SESSION_TOOL_ALLOWLIST` 同构：第一维是 `session.kind`，第二维是
 * 会话阶段。查找语义与类型维度同款 fail-closed：
 *
 *   · kind 未登记 → 空集（不分阶段）；
 *   · kind 已登记但 phase 未登记 → **空集**，**不**回落到类型级白名单
 *     （回落等于把「认识这个阶段」当成「这个阶段不限」，正是 fail-open）；
 *   · 登记值必须 ⊆ 同 kind 的类型级白名单——`toolsForSessionKind` 还会再取
 *     一次交集兜底，spec 亦有断言，所以阶段**永远不可能**放宽类型级白名单；
 *   · `phase = null`（省略）→ 只用类型级白名单，今天唯一的取值。
 *
 * ## 为什么这张表今天是空的
 *
 * 「阶段」在本仓**没有可靠来源**（2026-11-01 核对，HEAD a7f8ba46）：
 *
 *   · `agent_sessions` 的列只有 kind / status / parentSessionId / triggerSource /
 *     contextJson / scopeJson（`entities/agent-session.entity.ts` 的 `AgentSession`）
 *     ——没有任何阶段列；
 *   · `status` 是**生命周期**（`AGENT_SESSION_STATUSES`：pending/running/
 *     waiting_input/succeeded/…），不是「读→起草→发布」那种工作流阶段：
 *     起草与发布都发生在 running 里，按 status 裁剪等于按「会话死没死」裁剪；
 *   · `contextJson` 是自由对象（`agent.controller.ts:70-74`：「不同 kind 的
 *     上下文结构差异很大」），没有任何 kind 往里写阶段字段——拿它当阶段键
 *     就是发明一个没有生产者的枚举。
 *
 * 因此本表**保持空**：任何非 null 阶段都得到空集，而唯一调用方传 null，
 * 行为与改造前逐字一致。要真正启用第二维，先让阶段成为**落库的、有生产者的**
 * 字段（新列或受控 context 契约），再往这里加条目——不要先在这里写键。
 */
export const SESSION_PHASE_TOOL_ALLOWLIST: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = {};

/**
 * MUTEX-01 闸门姿态（为什么 update/delete_mutex_group 不在任何自动化会话白名单里）：
 *
 * 只有 `chat`（管理员直接对话，等价于本人操作）能改档或删组，四个自动化
 * 会话类型都拿不到——理由与 `incident` 排除 update_task/delete_* 同源：
 *
 *   · `update_mutex_group` 收紧 scope/maxConcurrentPerDevice 会**立即限制**
 *     在跑业务的并发度（可能让本可并行的负载排队）；
 *   · `delete_mutex_group` 更重——挂载应用经 FK 静默解除互斥，本该串行的
 *     独占型负载（浏览器实例/单点登录顶号）会开始相撞。
 *
 * 两者都是「人该拍板」的语义变更，而不是故障处置中的收敛性动作（对比
 * kill/pause/resume 那种"往安全方向收敛"的写操作）。建组（create）与读组
 * （list）则无此顾虑：前者不改任何既有应用行为，后者纯读。
 */

/**
 * 取会话可用的工具集：类型级白名单 **×** 阶段级子集。
 *
 * `phase` 省略 / `null` = 只按类型裁剪（今天唯一的取值）；非 null 时按
 * `SESSION_PHASE_TOOL_ALLOWLIST` 收窄，未登记的 (kind, phase) 一律空集。
 *
 * 返回 `null` 只可能出现在「chat 且无阶段」这一种情况（不限工具）。未登记的
 * 类型 → 空集（拒绝一切，安全默认）。
 */
export function toolsForSessionKind(
  kind: string,
  phase: string | null = null,
): readonly string[] | null {
  const base = Object.prototype.hasOwnProperty.call(
    SESSION_TOOL_ALLOWLIST,
    kind,
  )
    ? SESSION_TOOL_ALLOWLIST[kind]
    : [];
  if (phase === null) return base;

  const byKind = Object.prototype.hasOwnProperty.call(
    SESSION_PHASE_TOOL_ALLOWLIST,
    kind,
  )
    ? SESSION_PHASE_TOOL_ALLOWLIST[kind]
    : null;
  // 未登记的 kind / 阶段都空集：阶段维度只可能收窄，绝不回落到类型级白名单。
  if (!byKind) return [];
  if (!Object.prototype.hasOwnProperty.call(byKind, phase)) return [];

  const narrowed = byKind[phase] ?? [];
  // chat（base = null）时阶段集即上限；其余与类型级白名单取交集，
  // 保证「表里写宽了」也放不出类型级白名单之外的工具。
  return base === null ? narrowed : narrowed.filter((n) => base.includes(n));
}
