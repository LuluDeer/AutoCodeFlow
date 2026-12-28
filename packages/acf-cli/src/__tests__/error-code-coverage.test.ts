/**
 * R108：**错误码 → CLI 处置类别 的覆盖率**（未归类即静默无建议）。
 *
 * 背景：admin-api 的错误码目录（`src/common/errors/catalog/*.ts`）已有 **440** 个码（2026-11-28 实测）；CLI 侧
 * `error-code.ts` 刻意**不逐码写建议**（注释原话：「三百多个码逐条写建议必然腐化」），而是用 6 类
 * 前缀/后缀规则归类，未归类就**不追加**任何提示。
 *
 * 于是一类静默缺口：**新码撞不上任何规则时，用户永远拿不到处置建议**，而且没有任何东西会提醒 ——
 * 它只是安静地退化成原始文案。实测 79/440（18%）在这个状态（2026-11-28，含下方 3 个 workbench 码）。
 *
 * ## 为什么是一个 vitest 用例而不是 scripts/ 下的守卫脚本
 *
 * 判据必须用**真实的** `classifyErrorCode`（唯一真值源）。先从脚本里「用正则去解析 TS 里的
 * 正则字面量」试过两轮：多行元组格式、转义字符、块内 `];` 边界，每轮都换一种失败方式。
 * 而 vitest 直接 `import { classifyErrorCode }` —— **不做解析，就没有解析器失效**。
 * （同类教训本仓已有两条：openapi 路由覆盖守卫、死导出扫描，都是「静态看代码」不如「执行」）
 *
 * ## 判据
 *
 *  ① 目录里每个码都必须能归类，**或**出现在 `UNCLASSIFIED_BASELINE`（带理由）；
 *  ② 基线里若某码现在**能**归类了 ⇒ 也红（说明基线该瘦身，否则它会一直躺在豁免名单里）。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyErrorCode } from '../error-code.js';

const CATALOG_DIR = join(__dirname, '..', '..', '..', '..', 'apps', 'admin-api', 'src', 'common', 'errors', 'catalog');

/**
 * 当前**无法归入 6 类**的码。这些不是「忘了归类」，而是「归进去会给出误导性建议」——
 * 例如 `TASK_SECRET_DECRYPT_FAILED` 给「修正入参」是错的（它是部署期密钥问题），给「稍后重试」也不对。
 * **加码时可以进来，但必须显式写理由**；反之若某码已能归类，请把它从这里删掉。
 */
const UNCLASSIFIED_BASELINE = new Set<string>([
  // —— 运维/配置类：处置是「补配置或看日志」，6 类里没有这一类 ——
  'APP_UPLOAD_BASE_URL_NOT_CONFIGURED',
  'APP_UPLOAD_SCANNER_UNAVAILABLE',
  'EVENT_OUTBOUND_SUBSCRIPTIONS_LOAD_FAILED',
  'EXECUTOR_CONFIG_PUSH_REJECTED',
  'EXECUTOR_CONFIG_PUSH_REJECTED_FIRST',
  'EXECUTOR_CONFIG_PUSH_UNREACHABLE',
  'EXECUTOR_HOST_DNS_LOOKUP_FAILED',
  'EXECUTOR_HOST_UNRESOLVABLE',
  'EXECUTOR_INSTALL_CMD_NOT_CONFIGURED',
  'EXECUTOR_PACKAGE_PUSH_NO_TARGETS',
  'EXECUTOR_PACKAGE_PUSH_URL_NOT_CONFIGURED',
  'EXECUTOR_PACKAGE_SCANNER_UNAVAILABLE',
  'EXECUTOR_PACKAGE_VIRUS_DETECTED',
  'EXECUTOR_PACKAGE_ZIP_GUARD_REJECTED',
  'EXECUTOR_PULL_UNAVAILABLE',
  'EXECUTOR_URL_PROTOCOL_NOT_HTTP',
  'GIT_REPO_HOST_DNS_LOOKUP_FAILED',
  'GIT_REPO_HOST_UNRESOLVABLE',
  'INTERNAL_ERROR',
  'METRICS_ENDPOINT_DISABLED',
  'NOTIFICATION_ALERT_NOT_DELIVERED',
  'NOTIFICATION_ALERT_PAYLOAD_UNMAPPED',
  'NOTIFICATION_ALERT_WEBHOOK_NOT_CONFIGURED',
  'NOTIFICATION_CHANNEL_UNKNOWN',
  'PACKAGE_URL_NOT_CONFIGURED',
  'PACKAGE_URL_REPO_UNAVAILABLE',
  'REGISTRY_CONNECTION_CLOSED',
  'REGISTRY_UPSTREAM_FAILED',
  'REGISTRY_UPLOAD_FAILED',
  'REGISTRY_UPLOAD_REDIRECTED',
  'TASK_ENQUEUE_FAILED',
  'TASK_SECRET_DECRYPT_FAILED',
  'APP_UPLOAD_MALWARE_DETECTED',
  'APP_UPLOAD_ZIP_GUARD_REJECTED',
  'AI_MEDIA_URL_SCHEME_NOT_ALLOWED',
  // 2026-10-26（P2-4，vitest 活红 409/410）补录两个新码——先读 admin catalog
  // 语义后按「归进 6 类会误导」裁定入基线，而非硬塞规则：
  //  · CORS_ORIGIN_NOT_ALLOWED（catalog/common.ts，403）：**配置面**的预期
  //    拒绝——catalog 原文「调用方该做的是把来源加进 CORS_ALLOWED_ORIGINS，
  //    而不是重试」；6 类任何一条（登录/角色/重试/改入参）都会把用户引向
  //    错误动作（同 `_NOT_ALLOWED` 语义先例 AI_MEDIA_URL_SCHEME_NOT_ALLOWED）。
  //  · EXECUTOR_PACKAGE_STORAGE_PATH_ESCAPED（catalog/executor.ts，400）：
  //    服务端存储包含性闸——filePath（PATCH 写面或 DB 历史脏行）resolve 后
  //    越出上传根，CLI 用户无可修入参；与 SOP_MEDIA_STORAGE_PATH_ESCAPED
  //    同语义先例（领域状态类）。
  'CORS_ORIGIN_NOT_ALLOWED',
  'EXECUTOR_PACKAGE_STORAGE_PATH_ESCAPED',
  // —— 领域状态类：语义介于 conflict / validation，现有 6 类都给不出准确建议 ——
  'APP_DEPLOYMENT_CANCEL_NOT_REQUESTER',
  'APP_ROLLBACK_DEPLOYMENT_NO_VERSION',
  'APP_ROLLBACK_DEPLOYMENT_OTHER_APP',
  'APP_ROLLBACK_VERSION_NO_NUMBER',
  'APP_ROLLBACK_VERSION_NOT_RELEASED',
  'APP_ROLLBACK_VERSION_OTHER_APP',
  'APP_ROLLOUT_VERSION_NOT_RELEASED',
  'ARTIFACT_COUNT_LIMIT_REACHED',
  'BROADCAST_DISPATCH_ALL_FAILED',
  'CONFIG_HISTORY_NO_ROLLBACK_VALUE',
  'CONFIG_HISTORY_SECRET_MASK_ROLLBACK',
  'EVENT_SUBSCRIPTION_EVENT_TYPE_UNKNOWN',
  'EVENT_SUBSCRIPTION_PRIVATE_NETWORK_REQUIRES_ADMIN',
  'GIT_REV_PARSE_FAILED',
  'MUTEX_GROUP_HAS_APPLICATIONS',
  'EXECUTOR_COMMAND_RESULT_NOT_OWNED',
  'SOP_ASSIGNMENT_NOT_OWNED_BY_EXECUTOR',
  'SOP_CLARIFICATION_NOT_IN_ASSIGNMENT',
  'SOP_CLARIFICATION_NOT_REPLIED',
  'SOP_MEDIA_REF_URL_NOT_PLATFORM',
  'SOP_MEDIA_STORAGE_PATH_ESCAPED',
  'SOP_NOT_PUBLISHED',
  'TASK_BLOCK_STRATEGY_REJECTED',
  'TASK_BROADCAST_MUTEX_INCOMPATIBLE',
  'TASK_CODE_SOURCE_ZIP_REQUIRES_APPLICATION',
  'TASK_EXECUTION_SCOPE_UNKNOWN',
  'TASK_EXPORT_SECRET_LEAK',
  'TASK_NAME_UNAVAILABLE',
  'TASK_OPERATE_SCOPE_OWNER',
  'TASK_PINNED_VERSION_GONE',
  'TASK_REQUIREMENT_OPTION_LIKE',
  'TASK_RUNTIME_VERSION_REQUIRES_PYTHON',
  // —— 2026-10-30（R108 覆盖闸补录，AI 视频转 SOP 域）────────────────────
  // 这 4 个码的共同点：**不是 CLI 用户能靠改入参/重登录/重试解决的**，塞进 6 类
  // 任何一条都会给出错误动作（与上面 CORS_ORIGIN_NOT_ALLOWED 的裁定同口径）。
  //  · AI_DRAFT_UNPARSABLE（502）：模型输出不是可解析草稿——下一步是「重试或
  //    换更强模型」，既非入参错（validation）也非服务容量（capacity）；
  //  · AI_MEDIA_PATH_ESCAPED（500）：平台内部的存储包含性闸拒绝——安全不变量，
  //    用户侧无可修项（同 EXECUTOR_PACKAGE_STORAGE_PATH_ESCAPED 先例）；
  //  · AI_VIDEO_MODEL_UNAVAILABLE（400）：需管理员在 AI 设置里接入「支持视频」
  //    的模型——配置面动作，不是调用方改参；
  //  · AI_VIDEO_LINK_UNAVAILABLE（503）：需管理员配置 AI_MEDIA_BASE_URL /
  //    AI_MEDIA_URL_SECRET——同上，属运维配置面。
  'AI_DRAFT_UNPARSABLE',
  'AI_MEDIA_PATH_ESCAPED',
  'AI_VIDEO_MODEL_UNAVAILABLE',
  'AI_VIDEO_LINK_UNAVAILABLE',
  // —— 2026-11-09（R201–R206 调度积压/队列停摆域）─────────────────────
  // 这 2 个码的共同点：**平台侧装配缺失**，不是调用方能改入参/重登录/重试解决的，
  // 塞进 6 类任何一条都会给出错误动作（与上面 AI_* 四条同口径）。
  //  · AGENT_BACKLOG_CHECK_UNAVAILABLE（503）：「积压对账服务不可用（装配缺失）」——
  //    它**不代表没有积压**（那正是本仓的「假事实」缺陷类），CLI 侧唯一诚实的
  //    说法是「查不到」，不是「重试」也不是「改参」；
  //  · AGENT_QUEUE_STALL_CHECK_UNAVAILABLE（503）：「队列停摆观测不可用」——
  //    同上，它**不代表队列正常**。
  // ⇒ 归入基线（用户拿到的是「未知码」而不是一条错误的动作建议）。
  'AGENT_BACKLOG_CHECK_UNAVAILABLE',
  'AGENT_QUEUE_STALL_CHECK_UNAVAILABLE',
  // R207 同域第三个：`AGENT_QUEUE_IDLE_CHECK_UNAVAILABLE`（503）——「队列空转观测
  // 不可用」。与上两条**逐字同因**（装配缺失、不代表队列在正常消费），故同入基线；
  // 不单独归类是为了不让这三个码在 CLI 侧出现「同一个病、三种说法」的漂移。
  'AGENT_QUEUE_IDLE_CHECK_UNAVAILABLE',
  // —— 2026-11-28（切片 E1 · workbench→SOP 直连域）────────────────────
  // 这 3 个码是 convert-to-sop 的**服务端状态闸**（409），共同点：都不是 CLI
  // 调用方「改入参/重登录/重试」能解决的——
  //  · WORKBENCH_CONVERT_NO_COMMIT：会话没有 commit 锚点（prompt-first 等
  //    非方案卡会话），属于「此会话本就不可转写」，不是入参错；
  //  · WORKBENCH_CONVERT_CARD_DRIFT：方案卡相对 commit 时漂移，处置是
  //    「回工作台重新预览/commit」——业务面动作，6 类给不出准确建议；
  //  · WORKBENCH_CONVERT_APPROVAL_NOT_CONSUMED：四眼审批未走完，处置是
  //    「等审批完成」——流程面动作，塞进 conflict 只会说「重读一次」。
  // ⇒ 与 AI_* / AGENT_*_UNAVAILABLE 同口径入基线（未知码好过错建议）。
  'WORKBENCH_CONVERT_NO_COMMIT',
  'WORKBENCH_CONVERT_CARD_DRIFT',
  'WORKBENCH_CONVERT_APPROVAL_NOT_CONSUMED',
  // —— 2026-12-11（R347/R351/R353 员工工位域）────────────────────────
  // 这 6 个码都是**员工域的状态闸**（400/403/409）：调用方「改入参 / 重登录 / 重试」
  // 都不会让它变可执行，下一步是业务面的前置动作——
  //  · EMPLOYEE_ARCHIVED_CANNOT_CREATE_VERSION / _CANNOT_PUBLISH：先取消归档该员工；
  //  · EMPLOYEE_VERSION_NOT_DRAFT：先新建一个草稿版本；
  //  · EMPLOYEE_NOT_PUBLISHED：先发布员工（同 SOP_NOT_PUBLISHED 先例）；
  //  · EMPLOYEE_NO_EFFECTIVE_CAPABILITY：由管理员把能力 key 补进授权子集；
  //  · EMPLOYEE_GRANT_NOT_ACTIVE：该授权本就不在生效态，没有「撤销」这一步可做。
  // ⇒ 与 SOP_NOT_PUBLISHED / WORKBENCH_CONVERT_* 同口径入基线（未知码好过错建议）。
  // 申请单域的两个 `_PENDING`（EMPLOYEE_GRANT_REQUEST_PENDING / MEMORY_PROMOTION_PENDING）
  // 不在这里——它们是真正的状态冲突，已由 conflict 的 `_PENDING` 规则归类。
  'EMPLOYEE_ARCHIVED_CANNOT_CREATE_VERSION',
  'EMPLOYEE_ARCHIVED_CANNOT_PUBLISH',
  'EMPLOYEE_GRANT_NOT_ACTIVE',
  'EMPLOYEE_NOT_PUBLISHED',
  'EMPLOYEE_NO_EFFECTIVE_CAPABILITY',
  'EMPLOYEE_VERSION_NOT_DRAFT',
  // —— 2026-12-15（编排运行终态/升级处置 + 员工配额域新增码）──────────
  // 这批码描述的是**业务状态闸 / 服务端恢复失败**，不是 CLI 调用方靠改入参
  // 或重试就能消除的，6 类给不出准确建议：
  //  · EMPLOYEE_MANAGER_* / ORG_DEPTH_EXCEEDED / GRADE_HAS_REPORTS：组织关系
  //    前置不满足，需先调整主管/汇报线；
  //  · EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED / EMPLOYEE_BUDGET_EXHAUSTED /
  //    WORK_ITEM_BUDGET_NOT_RESERVED：预算分配/预留状态约束，需管理员先调整预算；
  //  · ORCH_GRAPH_CYCLE / ORCH_GRAPH_NO_ROOT：图定义非法，需回图编辑面修图；
  //  · ORCH_CHECKPOINT_FENCED / RESOURCE_LEASE_FENCED / ORCH_NODE_NOT_RUNNABLE /
  //    ORCH_RECOVERY_FAILED：租约/恢复状态机裁决，重试不会改变状态。
  // ⇒ 与 EMPLOYEE_NOT_PUBLISHED / WORKBENCH_CONVERT_* 同口径入基线（未知码好过错建议）。
  'EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED',
  'EMPLOYEE_BUDGET_EXHAUSTED',
  'EMPLOYEE_GRADE_HAS_REPORTS',
  'EMPLOYEE_MANAGER_ARCHIVED',
  'EMPLOYEE_MANAGER_CYCLE',
  'EMPLOYEE_MANAGER_NOT_SUPERVISOR',
  'EMPLOYEE_MANAGER_SELF',
  'EMPLOYEE_ORG_DEPTH_EXCEEDED',
  'ORCH_CHECKPOINT_FENCED',
  'ORCH_GRAPH_CYCLE',
  'ORCH_GRAPH_NO_ROOT',
  'ORCH_NODE_NOT_RUNNABLE',
  'ORCH_RECOVERY_FAILED',
  'RESOURCE_LEASE_FENCED',
  'WORK_ITEM_BUDGET_NOT_RESERVED',
  // —— 2026-12-26 Lead 收口：R43–R77 期间新增但未归类的服务端错误码 ─────────
  // 这一批都是各业务域的状态闸 / 前置条件 / 外部依赖失败（审批委托、IM 卡片、
  // 评测、知识导入与共享、限流/预算、循环护栏、隐私与合规、A2A/MCP 客户端等），
  // CLI 调用方靠改入参、重登录或重试都无法直接消除，6 类处置建议给不出准确
  // 下一步（未知码好过错建议）——与 EMPLOYEE_NOT_PUBLISHED 同口径入基线。
  // 后续若某码确实属于 auth/not_found/conflict/validation/rate_limit/server，
  // 请改 classifyErrorCode 并从本基线删除（下一条用例会检查豁免腐烂）。
  'A2A_CALLBACK_URL_REJECTED',
  'ACCESS_REVIEW_GRANT_NOT_ACTIVE',
  'AGENT_EVAL_DUPLICATE_NAME',
  'AGENT_EVAL_RESULT_SETTLED',
  'AGENT_PLAN_GRANT_TAMPERED',
  'AGENT_PLAN_SCOPE_WIDENED',
  'APPROVAL_COSIGN_DUPLICATE',
  'APPROVAL_DELEGATION_OVERLAP',
  'APPROVAL_DELEGATION_SELF_DELEGATION',
  'APPROVAL_IM_CALLBACK_DISABLED',
  'APPROVAL_IM_CARD_EXPIRED',
  'APPROVAL_IM_DECISION_FAILED',
  'APPROVAL_IM_IDENTITY_UNBOUND',
  'ASSET_TRANSFER_SELF_TRANSFER',
  'CHANGE_LEDGER_ROLLBACK_FAILED',
  'CHANGE_LEDGER_ROLLBACK_NOT_ALLOWED',
  'CHANGE_LEDGER_STATE_DIVERGED',
  'COMPLIANCE_CHECK_DUPLICATE_TEMPLATE',
  'COMPLIANCE_CHECK_TEMPLATE_DISABLED',
  'COMPLIANCE_WAIVER_EXPIRED',
  'COMPLIANCE_WAIVER_RESULT_NOT_FAILED',
  'DELEGATION_CHAIN_CYCLE',
  'DELEGATION_CHAIN_DEPTH_EXCEEDED',
  'DELEGATION_SAME_EMPLOYEE',
  'EVAL_AUTOMATION_JUDGE_UNAVAILABLE',
  'EVAL_AUTOMATION_RUN_NOT_JUDGEABLE',
  'GUARDRAIL_DUPLICATE_NAME',
  'KB_DOC_NOT_PROJECT_MEMBER',
  'KB_INGEST_FETCH_FAILED',
  'KB_INGEST_SCHEDULE_DUPLICATE',
  'KB_SHARE_UNAVAILABLE',
  'LIVE_SHARE_GONE',
  'LLM_BUDGET_EXCEEDED',
  'LLM_GATEWAY_POLICY_DISABLED',
  'LLM_GATEWAY_TARGET_UNKNOWN',
  'LLM_GATEWAY_UPSTREAM_ERROR',
  'LOOP_GUARD_SUPPRESSED',
  'MCP_CLIENT_DISABLED',
  'MCP_CLIENT_HOST_UNRESOLVABLE',
  'MCP_CLIENT_PROTOCOL_ERROR',
  'MCP_CLIENT_PROTOCOL_NOT_HTTP',
  'MCP_CLIENT_TOOL_ERROR',
  'MCP_CLIENT_UNREACHABLE',
  'MEMORY_GOVERNANCE_SELF_MERGE',
  'MIND_MAP_CYCLE_DETECTED',
  'MIND_MAP_LIMIT_EXCEEDED',
  'OPERATION_QUALITY_DUPLICATE_SNAPSHOT',
  'PERSONAL_AUTOMATION_LIMIT_EXCEEDED',
  'PRIVACY_EXECUTE_FAILED',
  'PRIVACY_SELF_APPROVAL',
  'RUN_PRESET_RUN_REJECTED',
  'SOD_MISCONFIGURED',
  'SPILL_STORAGE_FAILED',
  'SUBAGENT_CONCURRENCY_LIMIT',
  'TASK_EXECUTION_RETRY_TARGET_UNAVAILABLE',
  'TEAM_TASK_LIMIT',
  'WORK_SCHEDULE_WRITE_FAILED',
  'WORKBENCH_PIN_DUPLICATE',
  'WORKBENCH_PIN_LIMIT_EXCEEDED',
  // —— 2026-12-28（全量错误码化迁移新增的状态级兜底码与 two 域码）──────
  // STATUS_* 是「状态级透传码」：message 由原内置异常的文案逐字透传
  // （{{detail}}），每处调用语义不同，6 类规则若按码名硬归类会给出与具体
  // 错误无关的误导性动作；同理 CREW_WRITE_SCOPE_COLLISION 是并发写作用域
  // 冲突（需调依赖关系/写作用域，不是简单「重读一次」），EPHEMERAL_* 是
  // 无痕会话 AI 模型/路由/持久化装配缺失（配置面动作，非调用方改参可解）。
  // ⇒ 沿用既有「未知码好过错建议」口径显式登记，待后续按域细化码时再逐条收敛。
  'CREW_WRITE_SCOPE_COLLISION',
  'EPHEMERAL_AI_INVOCATION_FAILED',
  'EPHEMERAL_AI_UNAVAILABLE',
  'EPHEMERAL_PROMOTE_UNAVAILABLE',
  'STATUS_BAD_REQUEST',
  'STATUS_INTERNAL_ERROR',
  'STATUS_SERVICE_UNAVAILABLE',
  'STATUS_UNPROCESSABLE',
]);

function loadCatalogCodes(): string[] {
  const codes = new Set<string>();
  for (const f of readdirSync(CATALOG_DIR)) {
    if (!f.endsWith('.ts')) continue;
    const src = readFileSync(join(CATALOG_DIR, f), 'utf8');
    for (const m of src.matchAll(/^\s{2}([A-Z][A-Z0-9_]{2,}):\s*\{/gm)) codes.add(m[1]);
  }
  return [...codes].sort();
}

describe('R108 错误码覆盖：每个码都要能给用户一句处置建议', () => {
  const codes = loadCatalogCodes();

  it('目录里能扫出足够多的码（扫描器没失效）', () => {
    expect(codes.length).toBeGreaterThan(300);
  });

  it('无法归类的码必须逐一在基线里（新码未归类即红）', () => {
    const unclassified = codes.filter((c) => classifyErrorCode(c) === null);
    const newly = unclassified.filter((c) => !UNCLASSIFIED_BASELINE.has(c));
    expect(newly, `以下新码无法归入 CLI 的 6 类，用户拿不到处置建议：${newly.join(', ')}`).toEqual([]);
  });

  it('基线里的码若已能归类，必须从基线删除（防豁免名单腐烂）', () => {
    const stale = [...UNCLASSIFIED_BASELINE].filter((c) => codes.includes(c) && classifyErrorCode(c) !== null);
    expect(stale, `以下码已能归类，请从 UNCLASSIFIED_BASELINE 删除：${stale.join(', ')}`).toEqual([]);
  });

  it('基线里不应存在目录中已不存在的码', () => {
    const gone = [...UNCLASSIFIED_BASELINE].filter((c) => !codes.includes(c));
    expect(gone, `以下码已从目录移除，请从基线删除：${gone.join(', ')}`).toEqual([]);
  });
});
