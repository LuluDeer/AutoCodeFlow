import type { ErrorCodeDef } from "../error-code-def";

/**
 * LANG-ERR-01 · 通用域错误码分片。
 *
 * 这一片承载**跨域共用**的码（框架级兜底、校验、DB 约束映射）。各业务域
 * （task / executor / auth / project）各有自己的分片文件，见同目录。
 *
 * ⚠️ 新增码时**只改自己域的分片**，不要动合并点 `error-codes.ts`——那是并发
 * 迁移的冲突点（详见 `error-code-def.ts` 的分片理由）。
 */
export const COMMON_CODES = {
  INTERNAL_ERROR: {
    status: 500,
    zh: "服务器内部错误",
    en: "Internal server error",
  },
  VALIDATION_FAILED: {
    status: 400,
    zh: "参数校验失败：{{detail}}",
    en: "Validation failed: {{detail}}",
  },
  /**
   * 校验失败但**没有字段级原因**（class-validator 给了空数组）。
   *
   * 为什么单列一个码而不是复用 `VALIDATION_FAILED` + 空 detail：后者会渲染出
   * 「参数校验失败：」这个**悬空冒号**。本仓既有用例明确守着"空数组不得产生
   * 悬空冒号"这条体验约束（HttpExceptionFilter 的校验可达性 spec），故用两个码
   * 把两种形态分开——翻译侧也因此能各自给出自然措辞。
   */
  VALIDATION_FAILED_NO_DETAIL: {
    status: 400,
    zh: "参数校验失败",
    en: "Validation failed",
  },
  /**
   * F-40（UIUX 审计 P1-1）：跨域 Origin 不在 CORS 白名单。
   *
   * 旧实现 `callback(new Error("Origin ... not allowed by CORS"))` 冒泡到
   * HttpExceptionFilter 被兜成 **500「服务器内部错误」（errorCode:null）**——
   * dev 端口 / 新前端域名接入时的第一现场与真实服务器故障完全不可区分，
   * 排障方向被误导（真机证据：登录 POST 500，后端日志 "Unhandled exception:
   * Origin http://127.0.0.1:5176 not allowed by CORS"）。403 + 稳定码：拒绝是
   * **配置面**的预期结果，不是故障——调用方该做的是把来源加进
   * CORS_ALLOWED_ORIGINS，而不是重试。
   *
   * 文案刻意**不插值** {{origin}}：origin 是请求方可控头，前端 toast 会按
   * errorCode 渲染本词条（escapeValue:false 的插值面，见 admin-web
   * utils/error.ts translateByErrorCode），把请求方可控值原样拼进用户可见文案
   * 没有必要；被拒来源经 `params.origin` 透出（错误封套独立字段 + 服务端日志），
   * 供排障/工单直接定位。
   */
  CORS_ORIGIN_NOT_ALLOWED: {
    status: 403,
    zh: "请求来源未被 API 跨域白名单放行（CORS_ALLOWED_ORIGINS）",
    en: "Request origin is not allowed by the API CORS whitelist (CORS_ALLOWED_ORIGINS)",
  },
  /**
   * F-41（UIUX 审计 P1-2）：请求值形态与目标列类型不匹配（PG 22P02
   * invalid_text_representation——主流场景是 UUID 主键列收到非 UUID 值，
   * 如深链 `/tasks/999999`；整数/布尔列收到非数字串同理）。
   *
   * 这是**请求方**的输入错误而非服务器故障：旧实现从 QueryFailedError 冒泡成
   * 500「服务器内部错误」（errorCode:null），深链打错 id 的第一现场与真实故障
   * 完全不可区分，还诱发前端重试。第一道防线是路由参数管道
   * （ParseUuidShapePipe，projects.controller 先例），本码兜住一切绕过管道
   * 直达 DB 的形态错误（写路径 body 携带的关联 id、未来新增路由漏挂管道等），
   * 全局兜底映射为 400。值内容不进文案/params（请求方可控，且 DB 原始报错
   * 只落服务端日志）。
   */
  INVALID_VALUE_FORMAT: {
    status: 400,
    zh: "请求值格式非法（与目标字段类型不匹配）",
    en: "Invalid request value format for the target field type",
  },
  // PG 23505 / 23503 的全局兜底（原先散落在 filter 里的硬编码英文）
  RESOURCE_EXISTS: {
    status: 409,
    zh: "资源已存在",
    en: "Resource already exists",
  },
  RELATED_RESOURCE_NOT_FOUND: {
    status: 422,
    zh: "关联资源不存在",
    en: "Related resource not found",
  },
  /**
   * METRICS：Prometheus 指标端点被运维关闭（`METRICS_PROMETHEUS_ENABLED=false`）。
   *
   * 404 而**不是** 503：端点被有意关闭时，对抓取方而言它"不存在"是最准确的语义
   * （Prometheus 对 404 会停止抓取，对 503 会持续重试并记为 target down →
   * 在关闭期间持续刷告警）。旧实现就是 `NotFoundException`，状态码不得变。
   */
  METRICS_ENDPOINT_DISABLED: {
    status: 404,
    zh: "Prometheus 指标端点已禁用（METRICS_PROMETHEUS_ENABLED=false）",
    en: "The Prometheus metrics endpoint is disabled (METRICS_PROMETHEUS_ENABLED=false)",
  },
  /**
   * METRICS：并发指标流（SSE）超过上限。
   *
   * 503 而非 429：这是**服务端容量**约束（每个流占一个长连接与一份快照），
   * 不是调用方频率超限——429 会让客户端按 Retry-After 重试得更凶，而正确处置是
   * 关掉多余的面板/降低并发。旧实现是 `ServiceUnavailableException`。
   */
  METRICS_STREAM_LIMIT_REACHED: {
    status: 503,
    zh: "并发指标流过多（上限 {{max}}）",
    en: "Too many concurrent metrics streams (limit {{max}})",
  },
  /**
   * EXECUTOR-PACKAGE：下载执行器包需要 access JWT 或执行器令牌（401）。
   *
   * 与执行器域的 `INVALID_EXECUTOR_TOKEN`（令牌**无效**）不同：本码是
   * 「**没有提供**任何可用凭据」。旧实现文案是
   * `UnauthorizedException("未授权：下载执行器包需要有效的 access JWT 或执行器令牌")`，
   * 逐字保留。
   */
  EXECUTOR_PACKAGE_DOWNLOAD_UNAUTHORIZED: {
    status: 401,
    zh: "未授权：下载执行器包需要有效的 access JWT 或执行器令牌",
    en: "Unauthorized: downloading executor packages requires a valid access JWT or executor token",
  },
  /**
   * 通用 503：**判定所依赖的服务不可用**（依赖查询抛错/连接抖动）。
   *
   * 为什么需要一条通用码：本仓既有 503 全是**域专用**码
   * （`METRICS_STREAM_LIMIT_REACHED` / `EXECUTOR_PULL_UNAVAILABLE` /
   * `PROJECT_ROLE_UNAVAILABLE` …），语义都是"这个功能此刻不可用"；而有一类
   * 场景要表达的恰恰是**与业务无关的第三个答案**——「我没能判定」，既不是
   * 「存在」，也不是「不存在」。
   *
   * 首个使用点（R32-C2 / L6）：project-access 的成员授予前目标用户存在性校验。
   * 查询失败时**不能**当成"用户不存在"（那会把一次抖动报成 404，用户以为账号
   * 被删）更不能 warn 后放行（project_members.userId 无 FK，放行即写出无主
   * 成员行 = 幽灵授权）。fail-closed 才是正确姿态：让调用方重试。
   *
   * 文案自足（见 `error-codes.ts` 的 zh 契约）：裸 API/CLI/日志消费者只读
   * `message`，故两行文案都不含未替换占位符，也不指向任何具体依赖名。
   */
  DEPENDENCY_UNAVAILABLE: {
    status: 503,
    zh: "依赖服务暂不可用，请稍后重试",
    en: "A dependency is temporarily unavailable. Please retry later.",
  },
  /**
   * 限流兜底（UIAUDIT4 P3-4）：ThrottlerGuard 拒绝（429）此前经
   * HttpExceptionFilter 的 HttpException 分支透传 `ThrottlerException: Too
   * Many Requests` 英文裸文（errorCode:null），前端登录页把它与中文文案
   * 并排渲染给用户。429 是**调用方频率**问题且有 Retry-After 语义，统一
   * 映射本码；具体档位/来源不进文案（请求方可控），排障看服务端日志。
   */
  RATE_LIMITED: {
    status: 429,
    zh: "操作过于频繁，请稍后再试",
    en: "Too many requests. Please retry later.",
  },
  /**
   * R359 站内通知：单条标记已读时按 `(id, user_id)` 查无行（不存在或属他人）。
   *
   * 404 而不是 403：通知收件箱是纯私人读面，"存在但不能碰"会泄露他人通知的
   * 存在性；统一 404 让他人 id 与不存在 id 对调用方不可区分。幂等语义此前置
   * 查询承担——已读行仍归本人，直接返回原 readAt。
   * 请求方可控的 id 不进文案，只经 `params.notificationId` 透出供排障。
   */
  NOTIFICATION_NOT_FOUND: {
    status: 404,
    zh: "通知不存在",
    en: "Notification not found",
  },
  /**
   * P2-B · 资源租约冲突（`resource_lease` 唯一行被他人持有且未过期）。
   *
   * 409 而非 429：这不是调用方频率问题，而是「同一资源此刻有另一个合法
   * 持有者」——调用方应读取 `params.holderRunId` / `params.expiresAt` 决定
   * 等待还是放弃，重试同一个请求不会自行成功。`holderRunId` 是运行标识，
   * 不是凭据，可以出现在错误参数里供排障与冲突提示。
   */
  RESOURCE_LEASE_CONFLICT: {
    status: 409,
    zh: "资源 {{resourceKey}} 已被 {{holderRunId}} 持有至 {{expiresAt}}",
    en: "Resource {{resourceKey}} is held by {{holderRunId}} until {{expiresAt}}",
  },
  /**
   * P2-B · 写入侧 fencing 拒绝：token 不匹配、租约已过期或已被接管。
   *
   * 与 CONFLICT 的区别：CONFLICT 是「acquire 时别人正持有」；FENCED 是
   * 「我拿着旧 token 来写」——旧持有者的写入必须 0 行/拒绝，不能靠
   * 「我记得自己持有过」放行。
   */
  RESOURCE_LEASE_FENCED: {
    status: 409,
    zh: "资源租约已失效（fencing token 不匹配或已过期），本次写入被拒绝",
    en: "The resource lease is stale (fencing token mismatch or expired); this write was rejected",
  },
  /** P2-B · 按 leaseId 续租/释放时行不存在（acquire 不走本码）。 */
  RESOURCE_LEASE_NOT_FOUND: {
    status: 404,
    zh: "资源租约不存在",
    en: "Resource lease not found",
  },
  /**
   * P4-A · 编排图/节点/运行的图定义与运行实例错误码。
   *
   * 全部为 append-only：不改既有码的状态码与文案语义。文案自足（不裸码、
   * 不留未替换占位符），裸 API / CLI / 日志 / 落库字段消费者可直接读 `message`。
   * `ORCH_GRAPH_CYCLE` 按 lead 最新裁决为 **409**（任务书正文的 400 已作废）。
   */
  ORCH_GRAPH_NOT_FOUND: {
    status: 404,
    zh: "编排图不存在",
    en: "Orchestration graph not found",
  },
  ORCH_NODE_NOT_FOUND: {
    status: 404,
    zh: "编排节点不存在或不属于该图",
    en: "Orchestration node not found or does not belong to the graph",
  },
  ORCH_GRAPH_CYCLE: {
    status: 409,
    zh: "编排图存在环，拒绝写入该边",
    en: "The orchestration graph would contain a cycle; edge write rejected",
  },
  ORCH_GRAPH_NODE_KEY_EXISTS: {
    status: 409,
    zh: "编排图内节点键已存在",
    en: "The node key already exists in this orchestration graph",
  },
  ORCH_GRAPH_EDGE_EXISTS: {
    status: 409,
    zh: "编排图中该边已存在",
    en: "The edge already exists in this orchestration graph",
  },
  ORCH_RUN_NOT_FOUND: {
    status: 404,
    zh: "编排运行不存在",
    en: "Orchestration run not found",
  },
  ORCH_AGENT_RUN_NOT_FOUND: {
    status: 404,
    zh: "Agent 执行行不存在",
    en: "Agent run not found",
  },
  ORCH_RUN_IDEMPOTENCY_CONFLICT: {
    status: 409,
    zh: "编排运行的幂等键已被使用",
    en: "The orchestration run idempotency key has already been used",
  },
  ORCH_GRAPH_VERSION_MISMATCH: {
    status: 409,
    zh: "编排图版本与请求版本不匹配",
    en: "The orchestration graph version does not match the requested version",
  },
  ORCH_GRAPH_NO_ROOT: {
    status: 422,
    zh: "编排图没有根节点，无法启动运行",
    en: "The orchestration graph has no root node; a run cannot be started",
  },
  ORCH_CHECKPOINT_SEQ_CONFLICT: {
    status: 409,
    zh: "检查点序号冲突：存在更高序号的已提交检查点",
    en: "Checkpoint sequence conflict: a higher committed sequence already exists",
  },
  ORCH_CHECKPOINT_FENCED: {
    status: 409,
    zh: "检查点被租约 fencing 拒绝：持有者或版本已变化",
    en: "Checkpoint rejected by lease fencing: holder or version changed",
  },
  ORCH_NODE_NOT_RUNNABLE: {
    status: 409,
    zh: "编排节点当前状态不可运行",
    en: "The orchestration node is not runnable in its current state",
  },
  ORCH_LEASE_REQUIRED: {
    status: 409,
    zh: "节点缺少有效资源租约，无法运行",
    en: "The node has no valid resource lease and cannot run",
  },
  ORCH_BUDGET_REQUIRED: {
    status: 409,
    zh: "节点缺少预算预留，无法运行",
    en: "The node has no budget reservation and cannot run",
  },
  ORCH_RECOVERY_FAILED: {
    status: 409,
    zh: "节点恢复校验失败，已 fail-closed 升级人工处理",
    en: "Node recovery validation failed; fail-closed escalation applied",
  },
  ORCH_JOIN_STRATEGY_INVALID: {
    status: 400,
    zh: "编排汇合策略非法或与该节点类型不兼容",
    en: "The join strategy is invalid or incompatible with this node type",
  },
  ORCH_FORK_SNAPSHOT_INVALID: {
    status: 422,
    zh: "分叉快照缺少上下文/授权/预算切片",
    en: "The fork snapshot is missing context, grant, or budget slices",
  },
  ORCH_INTERVENTION_ALREADY_RESOLVED: {
    status: 409,
    zh: "人工干预已处理，同一幂等键返回原结果",
    en: "The intervention is already resolved; the same idempotency key returns the original result",
  },
  ORCH_INTERVENTION_UNAUTHORIZED: {
    status: 403,
    zh: "当前用户无权接管该编排节点",
    en: "The current user is not authorized to take over this orchestration node",
  },
  ORCH_BRAIN_DECISION_REQUIRED: {
    status: 409,
    zh: "brain 汇合需要先完成主脑裁决",
    en: "brain join requires a completed brain decision",
  },
  /**
   * LANG-ERR-01 迁移兜底码（2026-12-28）：Wave 58/59 新增模块里仍有大量
   * `throw new XxxException("中文…")` 直抛点。逐条造业务码成本过高，先统一
   * 迁到「状态级透传码」：响应体因此带上稳定 errorCode，`message` 仍原样
   * 保留（`{{detail}}` 透传），instanceof / name 由 AppError 原型链保住。
   * 后续可按域细化为更具体的业务码（只替换调用点的 code，不改变协议形态）。
   * ⚠️ 新写代码请直接选用域内具体码，不要再新增使用这组兜底码的调用点。
   */
  STATUS_BAD_REQUEST: {
    status: 400,
    zh: "{{detail}}",
    en: "{{detail}}",
  },
  STATUS_UNAUTHORIZED: {
    status: 401,
    zh: "{{detail}}",
    en: "{{detail}}",
  },
  STATUS_FORBIDDEN: {
    status: 403,
    zh: "{{detail}}",
    en: "{{detail}}",
  },
  STATUS_NOT_FOUND: {
    status: 404,
    zh: "{{detail}}",
    en: "{{detail}}",
  },
  STATUS_CONFLICT: {
    status: 409,
    zh: "{{detail}}",
    en: "{{detail}}",
  },
  STATUS_PAYLOAD_TOO_LARGE: {
    status: 413,
    zh: "{{detail}}",
    en: "{{detail}}",
  },
  STATUS_UNPROCESSABLE: {
    status: 422,
    zh: "{{detail}}",
    en: "{{detail}}",
  },
  STATUS_INTERNAL_ERROR: {
    status: 500,
    zh: "{{detail}}",
    en: "{{detail}}",
  },
  STATUS_SERVICE_UNAVAILABLE: {
    status: 503,
    zh: "{{detail}}",
    en: "{{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
