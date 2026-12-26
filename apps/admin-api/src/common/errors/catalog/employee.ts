import type { ErrorCodeDef } from "../error-code-def";

/**
 * LANG-ERR-01 · 数字员工域错误码分片（ADR-047 / Phase 1 切片 2）。
 *
 * 文案要求：`zh` 自足（裸 API / CLI / MCP / 日志直接消费），`en` 供前端生成词条；
 * 两侧 `{{param}}` 占位符集合必须一致（`check-error-i18n.mjs` 判据 D）。
 */
export const EMPLOYEE_CODES = {
  EMPLOYEE_NOT_FOUND: {
    status: 404,
    zh: "员工 {{employeeId}} 不存在",
    en: "Employee {{employeeId}} not found",
  },
  EMPLOYEE_VERSION_NOT_FOUND: {
    status: 404,
    zh: "员工版本 {{versionId}} 不存在",
    en: "Employee version {{versionId}} not found",
  },
  EMPLOYEE_ARCHIVED_CANNOT_CREATE_VERSION: {
    status: 400,
    zh: "已归档的员工不可再创建版本",
    en: "Archived employees cannot create new versions",
  },
  EMPLOYEE_ARCHIVED_CANNOT_PUBLISH: {
    status: 400,
    zh: "已归档的员工不可发布版本",
    en: "Archived employees cannot publish versions",
  },
  EMPLOYEE_VERSION_NOT_DRAFT: {
    status: 400,
    zh: "仅草稿版本可执行此操作（当前动作：{{action}}）",
    en: "Only draft versions can be modified (action: {{action}})",
  },
  EMPLOYEE_CAPABILITY_NOT_FOUND: {
    status: 400,
    zh: "能力 key 不存在：{{keys}}",
    en: "Capability keys do not exist: {{keys}}",
  },
  EMPLOYEE_GRANT_INVALID: {
    status: 400,
    zh: "员工授权无效：{{reason}}",
    en: "Invalid employee grant: {{reason}}",
  },
  EMPLOYEE_GRANT_ALREADY_ACTIVE: {
    status: 409,
    zh: "员工 {{employeeId}} 与用户 {{userId}} 已存在生效授权",
    en: "An active grant already exists for employee {{employeeId}} and user {{userId}}",
  },
  /**
   * R347 员工授权申请 v1（§2.1 A-2）：同一员工 × 用户已有 pending 申请。
   */
  EMPLOYEE_GRANT_REQUEST_PENDING: {
    status: 409,
    zh: "员工 {{employeeId}} 已有待审批的授权申请",
    en: "A pending employee grant request already exists for employee {{employeeId}}",
  },
  /**
   * R347 员工授权申请 v1（§2.1 A-3）：审批/拒绝的目标申请不存在。
   */
  EMPLOYEE_GRANT_REQUEST_NOT_FOUND: {
    status: 404,
    zh: "员工授权申请 {{requestId}} 不存在",
    en: "Employee grant request {{requestId}} not found",
  },
  /**
   * R347 员工授权申请 v1（§2.1 A-3）：申请已被决定（approved/rejected），
   * 不能重复审批。
   */
  EMPLOYEE_GRANT_REQUEST_NOT_PENDING: {
    status: 409,
    zh: "员工授权申请 {{requestId}} 不是待审批状态（当前：{{status}}）",
    en: "Employee grant request {{requestId}} is not pending (current: {{status}})",
  },
  EMPLOYEE_GRANT_NOT_FOUND: {
    status: 404,
    zh: "员工授权 {{grantId}} 不存在",
    en: "Employee grant {{grantId}} not found",
  },
  EMPLOYEE_GRANT_NOT_ACTIVE: {
    status: 409,
    zh: "员工授权 {{grantId}} 不是生效状态，无法撤销",
    en: "Employee grant {{grantId}} is not active and cannot be revoked",
  },
  /**
   * W43-A 复职：目标员工不在 `archived` 状态（draft / published，或并发下已被
   * 别的写面改动），CAS 条件写不命中；409 冲突语义而非参数错误。
   */
  EMPLOYEE_NOT_ARCHIVED: {
    status: 409,
    zh: "员工 {{employeeId}} 不是归档状态（当前：{{status}}），不可复职",
    en: "Employee {{employeeId}} is not archived (current: {{status}}) and cannot be reactivated",
  },
  /**
   * 工位 v1（§2.3）：员工/当前版本未发布，不能发起员工会话。
   */
  EMPLOYEE_NOT_PUBLISHED: {
    status: 409,
    zh: "员工 {{employeeId}} 未发布，不能发起会话",
    en: "Employee {{employeeId}} is not published and cannot start a session",
  },
  /**
   * 工位 v1（§2.3）：当前用户没有该员工的有效授权（无授权 / 已撤销 / 已过期
   * 同码，不泄露细节差异）。
   */
  EMPLOYEE_GRANT_MISSING: {
    status: 403,
    zh: "当前用户没有员工 {{employeeId}} 的有效授权",
    en: "No active grant for employee {{employeeId}} for the current user",
  },
  /**
   * 工位 v1（§2.3）：E ∩ G 为空——授权未包含任何员工当前版本的有效能力。
   */
  EMPLOYEE_NO_EFFECTIVE_CAPABILITY: {
    status: 403,
    zh: "员工 {{employeeId}} 的授权未包含任何有效能力",
    en: "The grant for employee {{employeeId}} contains no effective capabilities",
  },
  /**
   * 员工配额治理 v1（§3.2 A-3）：grant 层配额越界，开会话 fail-closed。
   * 429 在 AppError 里保持 HttpException 原型，filter 仍按 getStatus() 出码。
   * 占位符集合中英一致（employeeId / rule / used / limit）。
   */
  EMPLOYEE_QUOTA_EXCEEDED: {
    status: 429,
    zh: "员工 {{employeeId}} 的配额已用尽（{{rule}}：{{used}}/{{limit}}）",
    en: "Quota exceeded for employee {{employeeId}} ({{rule}}: {{used}}/{{limit}})",
  },
  /**
   * Phase 2 三层配额（任务书 §3）：配额层行不存在 / 目标对象不存在 /
   * 配置非法。前两者都是 404 但语义不同——行不存在 vs scopeId 指向的
   * user/employee/node 不存在。
   */
  EMPLOYEE_QUOTA_LAYER_NOT_FOUND: {
    status: 404,
    zh: "员工配额层 {{scope}}/{{scopeId}} 不存在",
    en: "Employee quota layer {{scope}}/{{scopeId}} not found",
  },
  EMPLOYEE_QUOTA_LAYER_TARGET_NOT_FOUND: {
    status: 404,
    zh: "员工配额层目标 {{scope}} {{scopeId}} 不存在",
    en: "Employee quota layer target {{scope}} {{scopeId}} not found",
  },
  EMPLOYEE_QUOTA_LAYER_INVALID: {
    status: 400,
    zh: "员工配额层配置无效：{{reason}}",
    en: "Invalid employee quota layer: {{reason}}",
  },
  /**
   * Phase 2 三层配额：startSession 携带的 nodeId 不存在 / 非 personal /
   * 不属于当前用户。三种原因统一 403，不泄露他人节点是否存在。
   */
  EMPLOYEE_QUOTA_NODE_DENIED: {
    status: 403,
    zh: "节点 {{nodeId}} 不可用于当前用户",
    en: "Node {{nodeId}} is not available to the current user",
  },
  EMPLOYEE_GRANT_PUBLISH_BLOCKED: {
    status: 409,
    zh: "发布被阻塞：{{count}} 个生效授权的能力子集未被新版本覆盖（授权 ID：{{grantIds}}）",
    en: "Publish blocked: capability subsets of {{count}} active grants are not covered by the new version (grant ids: {{grantIds}})",
  },
  /**
   * R285-C 切片 5（私人记忆 / D-41）：删除一条**不属于当前用户**或已不存在的
   * private 记忆时统一 404。文案刻意把两种原因合并（「不存在**或**无权访问」），
   * 不区分「不存在」与「别人的」——否则 404/403 的差异会变成存在性预言机。
   */
  MEMORY_NOT_FOUND: {
    status: 404,
    zh: "私人记忆 {{id}} 不存在或无权访问",
    en: "Private memory {{id}} does not exist or is not accessible",
  },
  /**
   * R355 团队记忆升格 v1（§2.1 A-2）：sensitive 记忆永远不可升格（D-18）。
   */
  MEMORY_TEAM_SENSITIVE_FORBIDDEN: {
    status: 409,
    zh: "敏感记忆 {{memoryId}} 不允许升格为团队记忆",
    en: "Sensitive memory {{memoryId}} cannot be promoted to a team memory",
  },
  /** R355 §2.1 A-2：同一条记忆已有 pending 升格申请。 */
  MEMORY_PROMOTION_PENDING: {
    status: 409,
    zh: "记忆 {{memoryId}} 已有待审批的升格申请",
    en: "A pending promotion request already exists for memory {{memoryId}}",
  },
  /** R355 §2.1 A-3：申请已被决定，不能重复审批/拒绝。 */
  MEMORY_PROMOTION_NOT_PENDING: {
    status: 409,
    zh: "升格申请 {{requestId}} 不是待审批状态（当前：{{status}}）",
    en: "Memory promotion request {{requestId}} is not pending (current: {{status}})",
  },
  /** R355 §2.1 A-3：审批时源记忆已改域/改员工/变为 sensitive。 */
  MEMORY_PROMOTION_SOURCE_INVALID: {
    status: 409,
    zh: "升格源记忆 {{memoryId}} 已失效，无法生成团队记忆",
    en: "Promotion source memory {{memoryId}} is no longer valid",
  },
  /**
   * R352 员工定时运行控制 v1（§2.1 A-1）：路径里的 trigger 不存在，或存在但
   * 不属于该员工——两种原因统一 404，不泄露别的员工是否有这条 trigger。
   */
  EMPLOYEE_TRIGGER_NOT_FOUND: {
    status: 404,
    zh: "员工 {{employeeId}} 的定时计划 {{triggerId}} 不存在",
    en: "Scheduled trigger {{triggerId}} does not exist for employee {{employeeId}}",
  },
  /**
   * R352 员工定时运行控制 v1（§2.1 A-2）：启用时 cron 表达式无法解析出下一次
   * 落点（空/非法/时区非法），fail-closed：不写 enabled、不写 next_run_at。
   */
  EMPLOYEE_TRIGGER_INVALID_CRON: {
    status: 409,
    zh: "定时计划 {{triggerId}} 的 cron 表达式无法解析出下一次触发时间：{{cronExpression}}",
    en: "Scheduled trigger {{triggerId}} has an unparseable cron expression: {{cronExpression}}",
  },
  /**
   * R358 工作事实看板 v1（§2.1 A-4）：目标实体不存在。
   */
  TASK_BOARD_NOT_FOUND: {
    status: 404,
    zh: "员工 {{employeeId}} 的工作事实 {{entityType}}/{{entityId}} 不存在",
    en: "Task board entry {{entityType}}/{{entityId}} does not exist for employee {{employeeId}}",
  },
  /**
   * R358 工作事实看板 v1（§2.1 A-4）：客户端按「新建」提交，但同一
   * employee + entityType + entityId 已存在（含并发双新建被唯一约束仲裁）。
   */
  TASK_BOARD_ALREADY_EXISTS: {
    status: 409,
    zh: "员工 {{employeeId}} 的工作事实 {{entityType}}/{{entityId}} 已存在",
    en: "Task board entry {{entityType}}/{{entityId}} already exists for employee {{employeeId}}",
  },
  /**
   * R358 工作事实看板 v1（§2.1 A-4）：乐观锁条件更新 0 行。params 额外携带
   * currentVersion/currentState，供有 grant/ADMIN 的调用者刷新后重试。
   */
  TASK_BOARD_VERSION_CONFLICT: {
    status: 409,
    zh: "工作事实 {{entityType}}/{{entityId}} 版本冲突：当前版本 {{currentVersion}}",
    en: "Task board entry {{entityType}}/{{entityId}} has a version conflict: current version is {{currentVersion}}",
  },
  /**
   * R358 工作事实看板 v1（§2.1 A-4）：state 非 JSON object / 超过 64 KiB /
   * 不可序列化。文案用 detail 说明具体原因。
   */
  TASK_BOARD_INVALID_STATE: {
    status: 400,
    zh: "工作事实状态非法：{{detail}}",
    en: "Invalid task board state: {{detail}}",
  },
  /**
   * P1 S1 分身与隔离：employee-desk.startSession 遇到非 active 分身
   * （paused / revoked / provisioning）时返回 403，fail-closed 不开新会话。
   */
  EMPLOYEE_CLONE_INACTIVE: {
    status: 403,
    zh: "员工分身当前不可用（status={{status}}）",
    en: "Employee clone is not available (status={{status}})",
  },
  /**
   * P1 S1：分身自主权只能比员工版本 approval_policy 更紧。出现员工版本
   * 不存在的 action，或 tier 比员工默认更松（green < yellow < red）时 400。
   */
  EMPLOYEE_CLONE_AUTONOMY_INVALID: {
    status: 400,
    zh: "员工分身自主权非法：{{detail}}",
    en: "Invalid employee clone autonomy: {{detail}}",
  },
  /** P1 S1：ADMIN 分身管理接口按 id 未找到分身。 */
  EMPLOYEE_CLONE_NOT_FOUND: {
    status: 404,
    zh: "员工分身 {{cloneId}} 不存在",
    en: "Employee clone {{cloneId}} not found",
  },
  /** P1：员工本地文件一次性许可被拒绝（未授权 / 过期 / 主体不匹配）。 */
  EMPLOYEE_LOCAL_FILE_DENIED: {
    status: 403,
    zh: "员工本地文件许可被拒绝",
    en: "Employee local file access was denied",
  },
  /** P1：员工本地文件许可状态冲突（并发消费 / 状态已变 / 票据不可用）。 */
  EMPLOYEE_LOCAL_FILE_STATE_CONFLICT: {
    status: 409,
    zh: "员工本地文件许可状态已变化，请重新发起",
    en: "Employee local file access state changed; please retry",
  },
  /** P1 S2：ADMIN 按 id 定位一条裁决，未找到时 404。 */
  EMPLOYEE_DECISION_NOT_FOUND: {
    status: 404,
    zh: "员工裁决 {{decisionId}} 不存在",
    en: "Employee decision {{decisionId}} not found",
  },
  /**
   * P3-B：裁决已不在 proposed（含 manager/人工并发条件写 0 行）。
   * 409 而不是 400——「状态已变，请刷新」是冲突语义而非参数错误。
   */
  EMPLOYEE_DECISION_NOT_PENDING: {
    status: 409,
    zh: "员工裁决 {{decisionId}} 已不是待裁决状态，请刷新后重试",
    en: "Employee decision {{decisionId}} is no longer pending; refresh and retry",
  },
  /** P3-B：操作者不是该裁决员工的 L2 直接主管（不存在/级别不符/已归档/非直接下属统一 403）。 */
  EMPLOYEE_DECISION_MANAGER_FORBIDDEN: {
    status: 403,
    zh: "员工 {{managerEmployeeId}} 无权裁决该员工决策 {{decisionId}}（仅 L2 直接主管）",
    en: "Employee {{managerEmployeeId}} is not allowed to decide {{decisionId}} (L2 direct manager only)",
  },
  /** P2-A：ADMIN 按 id 定位业务对象，未找到时 404。 */
  BUSINESS_OBJECT_NOT_FOUND: {
    status: 404,
    zh: "业务对象 {{objectId}} 不存在",
    en: "Business object {{objectId}} not found",
  },
  /**
   * P2-A：`(object_type, external_ref)` 唯一冲突（预检查与并发 23505 同一码）。
   */
  BUSINESS_OBJECT_ALREADY_EXISTS: {
    status: 409,
    zh: "业务对象 {{objectType}}/{{externalRef}} 已存在",
    en: "Business object {{objectType}}/{{externalRef}} already exists",
  },
  /**
   * P2-A：乐观锁条件更新 0 行。params 带 currentVersion，供客户端刷新后重试。
   */
  BUSINESS_OBJECT_VERSION_CONFLICT: {
    status: 409,
    zh: "业务对象 {{objectId}} 版本冲突：当前版本 {{currentVersion}}",
    en: "Business object {{objectId}} has a version conflict: current version is {{currentVersion}}",
  },
  /** P2-A：ADMIN 按 id 定位工作项，未找到时 404。 */
  WORK_ITEM_NOT_FOUND: {
    status: 404,
    zh: "工作项 {{workItemId}} 不存在",
    en: "Work item {{workItemId}} not found",
  },
  /** P2-A：工作项状态机非法迁移（§3.3）。 */
  WORK_ITEM_STATE_INVALID: {
    status: 409,
    zh: "工作项状态迁移非法：{{from}} → {{to}}",
    en: "Invalid work item state transition: {{from}} → {{to}}",
  },
  /** P2-A：blocked/escalated 缺 slaAt（服务层 400 闸，DB CHECK 是第二道）。 */
  WORK_ITEM_SLA_REQUIRED: {
    status: 400,
    zh: "工作项进入 {{to}} 状态必须提供 slaAt",
    en: "Work item state {{to}} requires slaAt",
  },
  /** Phase 2 收尾：工作项预算预留必须指向该工作项自己的 work_item 层 allocation。 */
  WORK_ITEM_BUDGET_RESERVATION_INVALID: {
    status: 400,
    zh: "工作项 {{workItemId}} 的预算预留 {{allocationId}} 无效",
    en: "Invalid budget reservation {{allocationId}} for work item {{workItemId}}",
  },
  /** P3-A 级别与组织基础（`docs/plan/employee-grade-org-p3-tasks.md` §3）。 */
  /** P3-A §3.2：指定的主管员工不存在。 */
  EMPLOYEE_MANAGER_NOT_FOUND: {
    status: 404,
    zh: "主管员工 {{managerId}} 不存在",
    en: "Manager employee {{managerId}} not found",
  },
  EMPLOYEE_MANAGER_SELF: {
    status: 409,
    zh: "员工 {{employeeId}} 不能把自己设为主管",
    en: "Employee {{employeeId}} cannot be their own manager",
  },
  /** P3-A §3.2：指定的主管员工已归档。 */
  EMPLOYEE_MANAGER_ARCHIVED: {
    status: 409,
    zh: "主管员工 {{managerId}} 已归档，不能担任主管",
    en: "Manager employee {{managerId}} is archived and cannot be a manager",
  },
  /** P3-A §3.3：主管必须 grade='L2'。 */
  EMPLOYEE_MANAGER_NOT_SUPERVISOR: {
    status: 409,
    zh: "主管员工 {{managerId}} 不是 L2 主管，不能担任主管",
    en: "Manager employee {{managerId}} is not an L2 supervisor",
  },
  /** P3-A §3.4：设置主管会形成管理环。 */
  EMPLOYEE_MANAGER_CYCLE: {
    status: 409,
    zh: "设置主管 {{managerId}} 会形成管理环",
    en: "Setting manager {{managerId}} would create a management cycle",
  },
  /** P3-A §3.5：管理链深度超过 3 层。 */
  EMPLOYEE_ORG_DEPTH_EXCEEDED: {
    status: 409,
    zh: "设置主管 {{managerId}} 后管理链深度超过 {{maxDepth}} 层",
    en: "Setting manager {{managerId}} exceeds the maximum management depth of {{maxDepth}}",
  },
  /** P3-A §3.6：L2 仍有直接下级时不能降为 L1。 */
  EMPLOYEE_GRADE_HAS_REPORTS: {
    status: 409,
    zh: "员工 {{employeeId}} 仍有直接下级，不能从 L2 降为 L1",
    en: "Employee {{employeeId}} still has direct reports and cannot be downgraded from L2 to L1",
  },
  /** P3-A：级别值域仅 L1/L2（DTO 之外的服务层兜底）。 */
  EMPLOYEE_GRADE_INVALID: {
    status: 400,
    zh: "员工级别非法：{{grade}}（仅支持 L1/L2）",
    en: "Invalid employee grade: {{grade}} (only L1/L2 are supported)",
  },
  /** P3-C：按 id 定位预算分配，未找到时 404。 */
  EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND: {
    status: 404,
    zh: "预算分配 {{allocationId}} 不存在",
    en: "Budget allocation {{allocationId}} not found",
  },
  /** P3-C §2.1：同父下所有子女 amount_ru 之和 + 父 reserved/settled 超出父额度。 */
  EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED: {
    status: 409,
    zh: "预算分配超出父级可用额度：父级 {{parentId}}，请求 {{requestedRu}}，可用 {{availableRu}}",
    en: "Budget allocation exceeds the parent available amount: parent {{parentId}}, requested {{requestedRu}}, available {{availableRu}}",
  },
  /** P3-C §2.1：同 (scope, scopeId, period) 已有分配。 */
  EMPLOYEE_BUDGET_ALREADY_ALLOCATED: {
    status: 409,
    zh: "{{scope}} {{scopeId}} 在该周期内已有预算分配",
    en: "A budget allocation already exists for {{scope}} {{scopeId}} in this period",
  },
  /**
   * P3-C §2.2：逐层预留在该层余额不足。归一参数（`budget-rejection`）：
   * `layer` = 闸层 `employee_budget`，`scope` = 账本层 scope，`scopeId` = 被拒范围。
   */
  EMPLOYEE_BUDGET_EXHAUSTED: {
    status: 409,
    zh: "预算层 {{scope}}（{{scopeId}}）可用额度不足：可用 {{availableRu}}，请求 {{requestedRu}}",
    en: "Budget layer {{scope}} ({{scopeId}}) has insufficient budget: available {{availableRu}}, requested {{requestedRu}}",
  },
  /** P3-C：预算分配参数非法（层级 / 金额 / 周期）或 settle/release 超出 reserved。 */
  EMPLOYEE_BUDGET_INVALID: {
    status: 400,
    zh: "预算分配非法：{{detail}}",
    en: "Invalid budget allocation: {{detail}}",
  },
  /** P1.5 会话归档：同一线程重复归档（DB 唯一约束 (thread_id) 的语义化）。 */
  EMPLOYEE_SESSION_ALREADY_ARCHIVED: {
    status: 409,
    zh: "线程 {{threadId}} 已归档，不可重复归档",
    en: "Thread {{threadId}} is already archived",
  },
  /**
   * P1.5 会话归档：按 id 未找到、或归档属于他人——统一 404，
   * 不泄露「存在但无权」与「不存在」的差异（存在性预言机防护）。
   * 创建时 thread 不存在 / 非本人线程也复用本码，语义同为「不可归档的线程」。
   */
  EMPLOYEE_SESSION_ARCHIVE_NOT_FOUND: {
    status: 404,
    zh: "会话归档 {{archiveId}} 不存在或无权访问",
    en: "Session archive {{archiveId}} does not exist or is not accessible",
  },
  /** 预算自动化：工作项未绑定 work_item 层预算预留，不能 reserve/settle。 */
  WORK_ITEM_BUDGET_NOT_RESERVED: {
    status: 409,
    zh: "工作项 {{workItemId}} 未绑定预算预留",
    en: "Work item {{workItemId}} has no budget reservation",
  },
} as const satisfies Record<string, ErrorCodeDef>;
