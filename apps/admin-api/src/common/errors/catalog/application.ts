import type { ErrorCodeDef } from "../error-code-def";

/**
 * LANG-ERR-01 · 应用/部署域错误码分片。
 *
 * 覆盖 `modules/application/**`（应用 CRUD / 部署 / 发布追溯 / 审批 / 灰度 /
 * 互斥组）与 `modules/artifacts/**`（执行产物）。
 *
 * ⚠️ 新增码时**只改本片**，不要动合并点 `error-codes.ts`——那是并发迁移的
 * 冲突点（详见 `error-code-def.ts` 的分片理由）。
 */
export const APPLICATION_CODES = {
  // ── 应用（ApplicationService）─────────────────────────────────────
  APPLICATION_NOT_FOUND: {
    status: 404,
    zh: "应用 {{id}} 不存在",
    en: "Application {{id}} not found",
  },
  APPLICATION_NAME_EXISTS: {
    status: 409,
    zh: '应用 "{{name}}" 已存在',
    en: 'Application "{{name}}" already exists',
  },
  APPLICATION_NOT_OWNER: {
    status: 403,
    zh: "你不拥有该应用",
    en: "You do not own this application",
  },
  APPLICATION_HAS_NO_OWNER: {
    status: 403,
    zh: "该应用没有归属人（历史数据行），只有管理员可以修改",
    en: "This application has no owner (legacy row); only administrators can modify it",
  },
  APPLICATION_HAS_IN_FLIGHT_DEPLOYMENT: {
    status: 409,
    zh: "应用 {{name}} 仍有进行中的部署{{detail}}。请先取消该部署或等待其进入终态，再删除应用。",
    en: "Application {{name}} still has an in-flight deployment{{detail}}. Cancel it or wait for a terminal state before deleting the application.",
  },
  MUTEX_GROUP_NOT_FOUND: {
    status: 404,
    zh: "互斥组 {{groupId}} 不存在",
    en: "Mutex group {{groupId}} not found",
  },
  /**
   * MUTEX-01：组名唯一（`unique(name)`）。
   *
   * 三个抛点共用一个码：create 的同名预检查、create 落库撞 23505 的 TOCTOU 兜底、
   * update 的改名撞名——**用户看到的处置动作是同一个**（换个名字），故不按抛点
   * 分码（分码会让翻译侧出现三条措辞相同、仅位置不同的词条）。
   */
  MUTEX_GROUP_NAME_EXISTS: {
    status: 409,
    zh: '互斥组 "{{name}}" 已存在',
    en: 'Mutex group "{{name}}" already exists',
  },
  /**
   * MUTEX-01：组上仍挂着应用且未显式 force。
   *
   * 这条 409 是**有意的破坏性操作闸**：删除组会让 `applications.mutexGroupId`
   * 经 FK ON DELETE SET NULL 静默解组（一批应用从此不再互斥）。文案必须说清
   * 「会造成什么」+「怎么继续」，否则用户只会看到一句拒绝而无从下手。
   */
  MUTEX_GROUP_HAS_APPLICATIONS: {
    status: 409,
    zh: "仍有 {{count}} 个应用挂在该组上；删除将解除它们的互斥约束，请确认后带 force=true 重试",
    en: "{{count}} application(s) are still attached to this mutex group; deleting it releases their mutual-exclusion constraint. Re-run with force=true to confirm",
  },

  // ── 应用包上传（application.controller 的 /applications/upload）──────
  APP_UPLOAD_FILE_MISSING: {
    status: 400,
    zh: "未上传文件",
    en: "No file was uploaded",
  },
  APP_UPLOAD_NAME_REQUIRED: {
    status: 400,
    zh: "应用名称必填",
    en: "The application name is required",
  },
  APP_UPLOAD_PAYLOAD_MISSING: {
    status: 400,
    zh: "缺少上传文件载荷（应为 multer diskStorage 上传）",
    en: "Missing the uploaded file payload (expected a multer diskStorage upload)",
  },
  APP_UPLOAD_NOT_ZIP: {
    status: 400,
    zh: "应用包必须是 .zip 文件",
    en: "The application package must be a .zip file",
  },
  APP_UPLOAD_NOT_ZIP_ARCHIVE: {
    status: 400,
    zh: "文件不是合法的 ZIP 归档",
    en: "The file is not a valid ZIP archive",
  },
  APP_UPLOAD_ZIP_GUARD_REJECTED: {
    status: 400,
    zh: "包被 zip-bomb 防护拒绝（{{violation}}）",
    en: "The package was rejected by the zip-bomb guard ({{violation}})",
  },
  APP_UPLOAD_MALWARE_DETECTED: {
    status: 400,
    zh: "包被拒绝：病毒扫描检出威胁",
    en: "Package rejected: the virus scan detected a threat",
  },
  APP_UPLOAD_SCANNER_UNAVAILABLE: {
    status: 503,
    zh: "包被拒绝：病毒扫描不可用（故障关闭）",
    en: "Package rejected: the virus scanner is unavailable (fail-closed)",
  },
  APP_UPLOAD_BASE_URL_NOT_CONFIGURED: {
    status: 500,
    zh: "未配置 API_BASE_URL，无法构造包下载 URL",
    en: "API_BASE_URL is not configured; a package download URL cannot be built",
  },
  /**
   * APP-001：CI webhook 的所有鉴权失败**必须返回完全相同的响应**（应用不存在 /
   * secret 未配置 / 签名缺失或无效 / 时间戳过期 / raw body 缺失），否则响应差异
   * 会成为应用名枚举的判定依据。故单列一码，各分支共用——具体原因只进服务端日志。
   */
  APP_WEBHOOK_AUTH_FAILED: {
    status: 401,
    zh: "Webhook 鉴权失败",
    en: "Webhook authentication failed",
  },
  /**
   * `deployFromGit` 的 git 分支名/仓库 URL 形状闸（防命令注入）。
   *
   * status=400 与最终落库的失败面一致：这两条在 `deployFromGit` 里以普通
   * `Error` 抛出（异步部署链，非 HTTP 请求帧），落到应用行 status=failed 与
   * 审计/日志；迁到 `AppError(400)` 后 `instanceof BadRequestException` 成立，
   * 前端按用户语言渲染同一含义。
   */
  GIT_BRANCH_NAME_INVALID: {
    status: 400,
    zh: "git 分支名非法：{{branch}}",
    en: "Invalid git branch name: {{branch}}",
  },
  GIT_REPO_URL_FORMAT_INVALID: {
    status: 400,
    zh: "git 仓库 URL 非法：{{repo}}",
    en: "Invalid git repository URL: {{repo}}",
  },
  GIT_REV_PARSE_FAILED: {
    status: 400,
    zh: "git rev-parse HEAD 执行失败",
    en: "git rev-parse HEAD failed",
  },

  // ── 部署行（AppDeploymentService）─────────────────────────────────
  APP_DEPLOYMENT_NOT_FOUND: {
    status: 404,
    zh: "部署 {{deploymentId}} 不存在",
    en: "Deployment {{deploymentId}} not found",
  },
  APP_DEPLOYMENT_CONCURRENT_MODIFICATION: {
    status: 409,
    zh: "部署 {{deploymentId}} 已被并发修改；请重新加载后重试",
    en: "Deployment {{deploymentId}} was modified concurrently; reload and retry",
  },
  APP_DEPLOYMENT_ALREADY_IN_FLIGHT: {
    status: 409,
    zh: "应用 {{name}} 已有进行中的部署{{detail}}。请等待其完成或先取消。",
    en: "Application {{name}} already has an in-flight deployment{{detail}}. Wait for it to finish or cancel it first.",
  },
  APP_DEPLOYMENT_ALREADY_HANDLED: {
    status: 409,
    zh: "部署 {{deploymentId}} 已被并发操作处理",
    en: "Deployment {{deploymentId}} was already handled by a concurrent request",
  },
  APP_DEPLOYMENT_NOT_PENDING_APPROVAL: {
    status: 409,
    zh: "部署 {{deploymentId}} 未处于待审批状态（approvalStatus={{approvalStatus}}）",
    en: "Deployment {{deploymentId}} is not pending approval (approvalStatus={{approvalStatus}})",
  },
  APP_DEPLOYMENT_AWAITING_APPROVAL: {
    status: 409,
    zh: "部署正在等待审批；请先审批通过或拒绝",
    en: "The deployment is awaiting approval; approve or reject it first",
  },
  APP_DEPLOYMENT_AWAITING_APPROVAL_DELETE: {
    status: 409,
    zh: "部署正在等待审批；请改为拒绝或取消，而不是删除",
    en: "The deployment is awaiting approval; reject or cancel it instead of deleting",
  },
  APP_DEPLOYMENT_SECOND_PERSON_REQUIRED: {
    status: 403,
    zh: "第二人规则：申请人不能自行裁决自己的部署审批",
    en: "Second-person rule: the requester cannot decide their own deployment approval",
  },
  APP_DEPLOYMENT_CANCEL_NOT_REQUESTER: {
    status: 403,
    zh: "只有申请人可以取消待审批的部署审批；请改用 reject 接口",
    en: "Only the requester can cancel a pending deployment approval; use the reject endpoint instead",
  },
  APP_DEPLOYMENT_STILL_IN_FLIGHT: {
    status: 409,
    zh: "部署 {{deploymentId}} 正在进行中 (status={{status}})；请等待其完成后再删除记录",
    en: "Deployment {{deploymentId}} is in progress (status={{status}}); wait for it to finish before deleting the record",
  },
  /**
   * P2-1（2026-10-25 审计）：对在途行（pending/deploying/upgrading）调 stop。
   * 与上方 APP_DEPLOYMENT_STILL_IN_FLIGHT（删除面）**不共用**：两者的处置
   * 动作不同（「等完成后再停止」≠「等完成后再删除」），合并会让词条替另一
   * 个端点说话——MUTEX-01 分码判据的镜像运用。
   */
  APP_DEPLOYMENT_STOP_IN_FLIGHT: {
    status: 409,
    zh: "部署 {{deploymentId}} 正在进行中 (status={{status}})；请等待其完成后再停止",
    en: "Deployment {{deploymentId}} is in progress (status={{status}}); wait for it to finish before stopping it",
  },
  APP_DEPLOYMENT_STILL_RUNNING: {
    status: 409,
    zh: "部署 {{deploymentId}} 仍在运行；请先停止，再删除记录",
    en: "Deployment {{deploymentId}} is still running; stop it before deleting the record",
  },
  APP_ROLLBACK_VERSION_OTHER_APP: {
    status: 400,
    zh: "指定的版本不属于该应用",
    en: "The specified version does not belong to this application",
  },
  APP_ROLLBACK_VERSION_NO_NUMBER: {
    status: 400,
    zh: "指定的版本没有版本号",
    en: "The specified version has no version number",
  },
  APP_ROLLBACK_VERSION_NOT_RELEASED: {
    status: 400,
    zh: "只有已发布的应用版本可以回滚",
    en: "Only released application versions can be rolled back to",
  },
  APP_ROLLBACK_DEPLOYMENT_OTHER_APP: {
    status: 400,
    zh: "指定的部署不属于该应用",
    en: "The specified deployment does not belong to this application",
  },
  APP_ROLLBACK_DEPLOYMENT_NO_VERSION: {
    status: 400,
    zh: "指定的部署没有已部署版本",
    en: "The specified deployment has no deployed version",
  },
  // R1（2026-10-24 部署模型评审 §4.2）：set-current-version / deploy-version
  // 只收版本快照主键，查无即 404（不象旧 rollback 那样隐式落到 legacy 部署行）。
  APP_VERSION_NOT_FOUND: {
    status: 404,
    zh: "指定的版本快照不存在",
    en: "The specified version snapshot was not found",
  },
  APP_ROLLOUT_VERSION_NOT_FOUND: {
    status: 400,
    zh: '该应用下未找到版本 "{{version}}"',
    en: 'Version "{{version}}" was not found for this application',
  },
  APP_ROLLOUT_VERSION_NOT_RELEASED: {
    status: 400,
    zh: "只有已发布的应用版本可以作为灰度发布目标",
    en: "Only released application versions can be used as a canary rollout target",
  },

  // ── 执行器地址（推送到执行器前的形状校验）──────────────────────────
  EXECUTOR_ADDRESS_FORMAT_INVALID: {
    status: 400,
    zh: '执行器地址格式无效："{{address}}"',
    en: 'Invalid executor address format: "{{address}}"',
  },
  EXECUTOR_ADDRESS_PORT_OUT_OF_RANGE: {
    status: 400,
    zh: "执行器地址端口超出范围：{{port}}",
    en: "Executor address port out of range: {{port}}",
  },

  // ── 执行器心跳回调鉴权（app-deployment.controller 的 @Public 机器面）──
  EXECUTOR_HEARTBEAT_TOKEN_MISSING: {
    status: 401,
    zh: "缺少 X-Executor-Token 请求头",
    en: "Missing the X-Executor-Token header",
  },
  /**
   * P3-5（2026-10-25 审计）：心跳路由已不再抛本码——「查无行/行无执行器/
   * 令牌无效」三种失败收敛为同一个 401 EXECUTOR_HEARTBEAT_TOKEN_INVALID
   * （消 404/401 oracle，部署存在性不可被未鉴权探测）。词条保留：admin-web
   * 的生成 i18n 表仍含该键（该侧由另一轮维护），删码会让键变成孤儿。
   */
  EXECUTOR_HEARTBEAT_NO_EXECUTOR: {
    status: 401,
    zh: "无法校验令牌：该部署没有关联的执行器",
    en: "Cannot verify the token: this deployment has no associated executor",
  },
  EXECUTOR_HEARTBEAT_TOKEN_INVALID: {
    status: 401,
    zh: "执行器令牌无效",
    en: "Invalid executor token",
  },

  // ── 产物（ArtifactsService / ArtifactsController）──────────────────
  ARTIFACT_EXECUTION_ID_INVALID: {
    status: 400,
    zh: "执行 ID 非法",
    en: "Invalid execution ID",
  },
  ARTIFACT_NAME_INVALID: {
    status: 400,
    zh: "产物名称非法",
    en: "Invalid artifact name",
  },
  ARTIFACT_PATH_INVALID: {
    status: 400,
    zh: "产物路径非法",
    en: "Invalid artifact path",
  },
  ARTIFACT_COUNT_LIMIT_REACHED: {
    status: 400,
    zh: "本次执行的产物数量已达上限（{{max}}）",
    en: "This execution has reached the artifact count limit ({{max}})",
  },
  ARTIFACT_TOO_LARGE: {
    status: 400,
    zh: "产物超出大小上限",
    en: "Artifact exceeds the size limit",
  },
  ARTIFACT_SHA256_MISMATCH: {
    status: 400,
    zh: "产物 sha256 与上传内容不一致",
    en: "Artifact sha256 does not match the uploaded content",
  },
  ARTIFACT_NOT_FOUND: {
    status: 404,
    zh: "产物不存在",
    en: "Artifact not found",
  },
  ARTIFACT_FILE_MISSING: {
    status: 400,
    zh: "未上传产物文件",
    en: "No artifact file was uploaded",
  },
  /** 产物上传面的机器鉴权失败（执行器凭证无效，机器对机器）。 */
  EXECUTOR_CREDENTIAL_INVALID: {
    status: 401,
    zh: "执行器凭证无效",
    en: "Invalid executor credential",
  },
  /**
   * SEC-1：产物上传**必须**能定位到「哪台执行器」——共用此码的两个场景都是
   * 「凭据本身不足以证明你是这条执行行的执行器」：
   *
   *  ① `reason=shared_token`：提交的是**全机队共享令牌**。它不携带执行器身份，
   *     凭它就能写任意 execId 的产物目录（= 替换他人交付物 / 灌满目录让合法
   *     上传失败），故默认拒绝（与 execution-callback「共享令牌不得跨执行器
   *     确认回调」同口径）。下一步：升级执行器到会带 per-executor 令牌的版本，
   *     或迁移期置 `EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN=true`。
   *  ② `reason=executor_address_unbound`：执行行没有 `executorAddress`，无处
   *     绑定 per-executor 令牌（旧数据/注册未回填地址）。下一步：让执行器重新
   *     注册回填地址，或请管理员核对注册记录。
   *
   * 为什么是 403 而不是 401：调用方**持有**了一枚可识别的执行器面凭据，缺的是
   * 「它对应的行身份」这一授权前提——重试/重新登录都不会改变结果（401 会让
   * 执行器误以为"令牌过期"而反复轮换重试）。`{{nextStep}}` 携带可操作下一步，
   * 避免运维只看到一句拒绝而无从下手。
   *
   * ⚠️ `{{nextStep}}` 是**服务端补充句**（zh 兜底），与既有 `{{detail}}`
   * （APPLICATION_HAS_IN_FLIGHT_DEPLOYMENT）同款：它是参数化的运维指引，不是
   * 待短语料。需要本地化指引的消费方按 `params.reason`（`shared_token` /
   * `executor_address_unbound`）自行渲染——两个场景的下一步动作不同，硬塞进
   * 一条固定文案反而会误导（升级执行器 vs 补执行行地址）。
   */
  ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN: {
    status: 403,
    zh: "产物上传必须使用该执行行的 per-executor 令牌（execId={{execId}}）；{{nextStep}}",
    en: "Artifact upload requires a per-executor token bound to this execution (execId={{execId}}); {{nextStep}}",
  },

  // ── 通知（notification/**）───────────────────────────────────────
  NOTIFICATION_CHANNEL_UNKNOWN: {
    status: 400,
    zh: "未知的通知渠道：{{key}}。有效渠道：{{validKeys}}",
    en: "Unknown notification channel: {{key}}. Valid channels: {{validKeys}}",
  },
  NOTIFICATION_ALERT_WEBHOOK_NOT_CONFIGURED: {
    status: 503,
    zh: "告警 Webhook 已禁用：未配置 ALERT_WEBHOOK_SECRET",
    en: "Alert webhook is disabled: ALERT_WEBHOOK_SECRET is not configured",
  },
  NOTIFICATION_ALERT_AUTH_FAILED: {
    status: 401,
    zh: "告警 Webhook 鉴权失败",
    en: "Alert webhook authentication failed",
  },
  NOTIFICATION_ALERT_PAYLOAD_EMPTY: {
    status: 400,
    zh: "Alertmanager 载荷中没有 alerts 数组（或数组为空）",
    en: "The Alertmanager payload has no alerts array (or it is empty)",
  },
  NOTIFICATION_ALERT_PAYLOAD_UNMAPPED: {
    status: 400,
    zh: "Alertmanager 载荷未映射到任何内容",
    en: "The Alertmanager payload did not map to any notification content",
  },
  /**
   * OBS-02：告警收到了，但**一个渠道都没投出去**（全 skipped = 没人会知道）。
   *
   * 为什么是 502 而不是 200：Alertmanager 只在非 2xx 时重试——返回 200 会让
   * 告警彻底静默丢失（"发成功了但没人收到"是最坏的形态）。旧实现即
   * `BadGatewayException`，故 status 逐字保持 502。
   *
   * 逐渠道结果经 `params.results` 透出：旧实现把 `results` 塞在异常的响应对象里，
   * 而全局 filter 只取 `message`（其余键被丢弃），**它从未真正到达客户端**——
   * 走 `params` 是让这份排障信息第一次真的可见（纯增量，不改任何既有字段）。
   */
  NOTIFICATION_ALERT_NOT_DELIVERED: {
    status: 502,
    zh: "已收到告警，但没有任何通知渠道投递成功",
    en: "Alert received but not delivered to any notification channel",
  },
  NOTIFICATION_SILENCE_TOO_MANY: {
    status: 400,
    zh: "告警静默规则过多（上限 {{max}}）。请先删除已过期的规则。",
    en: "Too many alert silence rules (max {{max}}). Delete expired rules first.",
  },
  NOTIFICATION_MUTED_KINDS_INVALID: {
    status: 400,
    zh: "静默通知类别列表非法：{{reason}}",
    en: "Invalid muted notification kinds: {{reason}}",
  },
  NOTIFICATION_MUTED_KINDS_TOO_MANY: {
    status: 400,
    zh: "静默通知类别最多允许 {{max}} 条",
    en: "At most {{max}} muted notification kinds are allowed",
  },
  NOTIFICATION_SILENCE_SCOPE_INVALID: {
    status: 400,
    zh: "scope 非法：{{scope}}；应为以下之一：{{validScopes}}",
    en: "Invalid scope: {{scope}}; expected one of: {{validScopes}}",
  },
  NOTIFICATION_SILENCE_TASK_ID_REQUIRED: {
    status: 400,
    zh: "scope=task 需要提供 taskId",
    en: "scope=task requires a taskId",
  },
  NOTIFICATION_SILENCE_APPLICATION_ID_REQUIRED: {
    status: 400,
    zh: "scope=application 需要提供 applicationId",
    en: "scope=application requires an applicationId",
  },
  NOTIFICATION_SILENCE_LEVEL_INVALID: {
    status: 400,
    zh: "level 非法：{{level}}；应为以下之一：{{validLevels}}",
    en: "Invalid level: {{level}}; expected one of: {{validLevels}}",
  },
  NOTIFICATION_SILENCE_DURATION_INVALID: {
    status: 400,
    // P3-1（2026-10-25 审计）：校验追加上界（10 年分钟数），文案同步。
    zh: "durationMinutes 非法：{{durationMinutes}}；应为 1..5256000 的数字（最大 10 年）",
    en: "Invalid durationMinutes: {{durationMinutes}}; expected a number in 1..5256000 (max 10 years)",
  },
  NOTIFICATION_SILENCE_CHANNEL_TYPE_INVALID: {
    status: 400,
    zh: "channelType 非法：{{channelType}}",
    en: "Invalid channelType: {{channelType}}",
  },
  NOTIFICATION_WEBHOOK_BLOCKED: {
    status: 400,
    zh: "Webhook URL 被 SSRF 策略拒绝（不允许指向 private/loopback/link-local/benchmark/CGNAT 目标）：{{url}}",
    en: "The webhook URL was refused by the SSRF policy (private/loopback/link-local/benchmark/CGNAT targets are not allowed): {{url}}",
  },
  /**
   * F-53 / LANG-ERR-01：`POST /notification/channels/:key/test` 的 per-channel
   * 配置覆盖体形状不合规。
   *
   * 为什么**一个码带 reason** 而不是拆成五个码：这五条校验（非对象 / 键过多 /
   * 键过长 / 值非 string / 值过长）是**同一个开放映射的同一道形状闸**，调用方
   * 的处置动作完全相同（改请求体），拆五个码只会让码表膨胀而不增加信息。真正
   * 需要机器区分的是"哪个约束被违反"，那由 reason 承载——比看文案可靠。
   *
   * 此前是裸 `BadRequestException`（响应体无 errorCode），前端只能渲染服务端
   * 中文兜底文案，英文界面下直接出现中文。
   */
  NOTIFICATION_CONFIG_OVERRIDE_INVALID: {
    status: 400,
    zh: "渠道配置覆盖体非法（{{reason}}）",
    en: "Invalid channel config override ({{reason}})",
  },

  // ── 事件订阅（event-subscriptions/**）─────────────────────────────
  EVENT_SUBSCRIPTION_NOT_FOUND: {
    status: 404,
    zh: "订阅 {{id}} 不存在",
    en: "Subscription {{id}} not found",
  },
  EVENT_SUBSCRIPTION_NOT_OWNER: {
    status: 403,
    zh: "你不拥有该订阅",
    en: "You do not own this subscription",
  },
  EVENT_SUBSCRIPTION_PRIVATE_NETWORK_REQUIRES_ADMIN: {
    status: 403,
    zh: "当 EVENT_WEBHOOK_ALLOW_PRIVATE_NETWORK=true 时，创建或更新事件订阅需要 ADMIN 权限",
    en: "When EVENT_WEBHOOK_ALLOW_PRIVATE_NETWORK=true, creating or updating an event subscription requires ADMIN",
  },
  EVENT_SUBSCRIPTION_TOO_MANY: {
    status: 400,
    zh: "事件订阅数量过多（上限 {{max}}）。请先删除不再使用的订阅。",
    en: "Too many event subscriptions (max {{max}}). Delete subscriptions you no longer use first.",
  },
  EVENT_SUBSCRIPTION_EVENT_TYPE_UNKNOWN: {
    status: 400,
    zh: "未知的事件类型：{{eventType}}",
    en: "Unknown event type: {{eventType}}",
  },
  EVENT_SUBSCRIPTION_DEAD_LETTER_NOT_FOUND: {
    status: 404,
    zh: "死信 {{deadLetterId}} 不存在",
    en: "Dead letter {{deadLetterId}} not found",
  },

  // ── SOP（sop/**）─────────────────────────────────────────────────
  SOP_NOT_FOUND: {
    status: 404,
    zh: "SOP {{sopId}} 不存在",
    en: "SOP {{sopId}} not found",
  },
  SOP_SLUG_INVALID: {
    status: 400,
    zh: "slug 必须是小写字母/数字/连字符，1..128 位",
    en: "slug must be lowercase letters/digits/hyphens, 1..128 characters",
  },
  SOP_CONTENT_MISSING: {
    status: 400,
    zh: "SOP 缺 front-matter 或正文，无法发布",
    en: "The SOP is missing its front-matter or body and cannot be published",
  },
  SOP_CONTENT_UNCHANGED: {
    status: 400,
    zh: "内容与当前版本完全一致，无需发布新版本（修订必须真的改了什么）",
    en: "The content is identical to the current version; a new version must actually change something",
  },
  SOP_VERSION_NOT_SEMVER: {
    status: 400,
    zh: "既有版本 {{version}} 不是 semver，无法递增",
    en: "Existing version {{version}} is not semver and cannot be incremented",
  },
  SOP_NOT_PUBLISHED: {
    status: 400,
    zh: "SOP 尚未发布，无法指派（先 publish）",
    en: "The SOP is not published yet and cannot be assigned (publish it first)",
  },
  /**
   * 归档（2026-10-23）：`deprecated` 此前是**死状态**——枚举里有、DTO 里有，
   * 但全仓没有任何代码能写进去，于是 SOP 只增不减（实测 19 条里 16 条是
   * 测试残留，无法下线）。
   */
  SOP_ALREADY_DEPRECATED: {
    status: 409,
    zh: "SOP {{slug}} 已是归档状态",
    en: "SOP {{slug}} is already archived",
  },
  SOP_ARCHIVE_HAS_ACTIVE_ASSIGNMENTS: {
    status: 409,
    zh: "SOP {{slug}} 还有 {{count}} 个未结束的指派，先处理完再归档",
    en: "SOP {{slug}} still has {{count}} unfinished assignments; finish them before archiving",
  },
  SOP_NOT_DEPRECATED: {
    status: 409,
    zh: "SOP {{slug}} 不是归档状态，无需恢复",
    en: "SOP {{slug}} is not archived, nothing to restore",
  },
  SOP_VERSION_NOT_FOUND: {
    status: 404,
    zh: "SOP {{slug}} 无版本 {{version}}",
    en: "SOP {{slug}} has no version {{version}}",
  },
  SOP_ASSIGNMENT_NOT_FOUND: {
    status: 404,
    zh: "指派 {{assignmentId}} 不存在",
    en: "Assignment {{assignmentId}} not found",
  },
  SOP_ASSIGNMENT_NOT_OWNED_BY_EXECUTOR: {
    status: 403,
    zh: "指派不属于该执行器",
    en: "The assignment does not belong to this executor",
  },
  SOP_ASSIGNMENT_TERMINAL: {
    status: 400,
    zh: "指派已是终态（{{status}}）",
    en: "The assignment is already in a terminal state ({{status}})",
  },
  SOP_ASSIGNMENT_TERMINAL_CLARIFICATION: {
    status: 400,
    zh: "指派已是终态（{{status}}），不接受澄清",
    en: "The assignment is already in a terminal state ({{status}}) and accepts no clarifications",
  },
  SOP_EXECUTOR_CAPABILITY_MISSING: {
    status: 403,
    zh: "执行器未声明 SOP 所需的有效 Agent 能力",
    en: "The executor has not declared the Agent capabilities this SOP requires",
  },
  SOP_CLARIFICATION_NOT_FOUND: {
    status: 404,
    zh: "澄清 {{clarificationId}} 不存在",
    en: "Clarification {{clarificationId}} not found",
  },
  SOP_CLARIFICATION_NOT_IN_ASSIGNMENT: {
    status: 404,
    zh: "澄清不存在或不属于该指派",
    en: "The clarification does not exist or does not belong to this assignment",
  },
  SOP_CLARIFICATION_NOT_REPLIED: {
    status: 400,
    zh: "该澄清尚未回复，无可确认",
    en: "This clarification has not been replied to yet; nothing to acknowledge",
  },
  SOP_CLARIFICATION_QUESTION_REQUIRED: {
    status: 400,
    zh: "question 不能为空",
    en: "question must not be empty",
  },
  SOP_CLARIFICATION_ROUND_CONFLICT: {
    status: 409,
    zh: "澄清轮次并发冲突（多次重试后仍失败），请稍后重试",
    en: "Concurrent clarification-round conflict (still failing after retries); retry later",
  },
  SOP_CLARIFICATION_RESOLUTION_INVALID: {
    status: 400,
    zh: "resolution 必须是 {{validResolutions}}",
    en: "resolution must be one of {{validResolutions}}",
  },
  SOP_CLARIFICATION_AMENDMENT_MISSING: {
    status: 400,
    zh: "sop_amended 必须提供修订内容（front-matter 或正文）",
    en: "sop_amended requires the revised content (front-matter or body)",
  },
  SOP_ASSIGNMENT_NOT_FOUND_FOR_CLARIFICATION: {
    status: 404,
    zh: "澄清所属指派不存在",
    en: "The assignment this clarification belongs to does not exist",
  },
  SOP_MEDIA_REFS_TOO_MANY: {
    status: 400,
    zh: "mediaRefs 最多 4 条",
    en: "mediaRefs accepts at most 4 entries",
  },
  SOP_MEDIA_REF_INVALID: {
    status: 400,
    zh: "mediaRefs[{{index}}] 非法",
    en: "mediaRefs[{{index}}] is invalid",
  },
  SOP_MEDIA_REF_KIND_INVALID: {
    status: 400,
    zh: "mediaRefs[{{index}}].kind 必须是 video | screenshot | other",
    en: "mediaRefs[{{index}}].kind must be video | screenshot | other",
  },
  SOP_MEDIA_REF_URL_NOT_PLATFORM: {
    status: 400,
    zh: "mediaRefs[{{index}}].url 必须是平台 artifacts 路径（/api/...）——不接受外网 URL（SSRF 转嫁面，11 §5.2）",
    en: "mediaRefs[{{index}}].url must be a platform artifacts path (/api/...); external URLs are not accepted",
  },
  SOP_MEDIA_REF_URL_TOO_LONG: {
    status: 400,
    zh: "mediaRefs[{{index}}].url 超长",
    en: "mediaRefs[{{index}}].url is too long",
  },
  SOP_JSON_FIELD_TOO_LARGE: {
    status: 400,
    zh: "{{label}} 超过 {{max}} 字节上限",
    en: "{{label}} exceeds the {{max}}-byte limit",
  },
  SOP_CLARIFICATION_NOT_IN_ASSIGNMENT_FORBIDDEN: {
    status: 403,
    zh: "澄清不属于该指派",
    en: "The clarification does not belong to this assignment",
  },
  SOP_EXECUTOR_NOT_FOUND_BY_ADDRESS: {
    status: 404,
    zh: "执行器 {{address}} 不存在",
    en: "Executor {{address}} does not exist",
  },
  SOP_ASSIGN_EXECUTOR_REQUIRED: {
    status: 403,
    zh: "executorId 与 executorAddress 必须提供其一",
    en: "Either executorId or executorAddress must be provided",
  },
  SOP_COLLAB_CAPABILITIES_INVALID: {
    status: 400,
    zh: "capabilities 必须是 ≤32 个、每个 ≤64 字符的字符串",
    en: "capabilities must be at most 32 strings of at most 64 characters each",
  },
  SOP_COLLAB_ASSIGNMENT_ID_AND_QUESTION_REQUIRED: {
    status: 400,
    zh: "assignmentId 与 question 必填",
    en: "assignmentId and question are required",
  },
  SOP_COLLAB_STATUS_INVALID: {
    status: 400,
    zh: "status 必须是 completed | failed",
    en: "status must be completed | failed",
  },
  SOP_COLLAB_CLARIFICATION_ID_REQUIRED: {
    status: 400,
    zh: "clarificationId 必填",
    en: "clarificationId is required",
  },
  SOP_COLLAB_MESSAGES_COUNT_INVALID: {
    status: 400,
    zh: "messages 必须是 1..64 条",
    en: "messages must contain 1..64 entries",
  },
  SOP_COLLAB_MESSAGE_ROLE_INVALID: {
    status: 400,
    zh: "messages[{{index}}].role 必须是 system | user | assistant",
    en: "messages[{{index}}].role must be system | user | assistant",
  },
  SOP_COLLAB_MESSAGE_CONTENT_REQUIRED: {
    status: 400,
    zh: "messages[{{index}}].content 必须是非空字符串",
    en: "messages[{{index}}].content must be a non-empty string",
  },
  SOP_COLLAB_MESSAGE_CONTENT_TOO_LARGE: {
    status: 400,
    zh: "messages[{{index}}].content 超过 100KB 上限",
    en: "messages[{{index}}].content exceeds the 100KB limit",
  },
  SOP_COLLAB_TOOLS_TOO_MANY: {
    status: 400,
    zh: "tools 最多 32 个",
    en: "tools accepts at most 32 entries",
  },
  SOP_COLLAB_FILE_FIELD_MISSING: {
    status: 400,
    zh: "缺少 file 字段（multipart）",
    en: "Missing the file field (multipart)",
  },
  SOP_COLLAB_ADDRESS_REQUIRED: {
    status: 400,
    zh: "address 必填",
    en: "address is required",
  },
  SOP_COLLAB_EXECUTOR_TOKEN_INVALID: {
    status: 401,
    zh: "执行器令牌无效",
    en: "Invalid executor token",
  },
  SOP_COLLAB_EXECUTOR_NOT_FOUND: {
    status: 404,
    zh: "执行器不存在",
    en: "Executor not found",
  },
  SOP_COLLAB_AGENT_SOP_CAPABILITY_MISSING: {
    status: 403,
    zh: "该执行器未声明 agent:sop 能力——SOP 协作面只对显式声明的机器开放（空能力 ≠ 通用）",
    en: "This executor has not declared the agent:sop capability; the SOP collaboration surface is only open to machines that declare it explicitly",
  },
  SOP_MEDIA_NAME_INVALID: {
    status: 400,
    zh: "媒体名必须是 1..255 的 [A-Za-z0-9._-]（不含路径语义）",
    en: "The media name must be 1..255 characters of [A-Za-z0-9._-] (no path semantics)",
  },
  SOP_MEDIA_EMPTY: {
    status: 400,
    zh: "空媒体文件",
    en: "Empty media file",
  },
  SOP_MEDIA_TOO_LARGE: {
    status: 400,
    zh: "媒体超过 {{max}} 字节上限",
    en: "Media exceeds the {{max}}-byte limit",
  },
  SOP_MEDIA_ASSIGNMENT_ID_INVALID: {
    status: 400,
    zh: "assignmentId 必须是 UUID",
    en: "assignmentId must be a UUID",
  },
  SOP_MEDIA_STORAGE_PATH_ESCAPED: {
    status: 400,
    zh: "存储路径越界",
    en: "Storage path escapes the media root",
  },
  SOP_MEDIA_NOT_FOUND: {
    status: 404,
    zh: "媒体 {{id}} 不存在",
    en: "Media {{id}} not found",
  },
  SOP_MEDIA_FILE_MISSING: {
    status: 404,
    zh: "媒体文件缺失（可能已被保留期清理）",
    en: "The media file is missing (it may have been removed by the retention policy)",
  },

  // ── 通用工具 / 守卫 / 后台服务 ────────────────────────────────────
  WRITE_GUARD_ASSERTION_MISSING: {
    status: 500,
    zh: "写端点缺少授权断言（服务端配置错误）",
    en: "Write endpoint is missing its authorization assertion (server misconfiguration)",
  },

  // ── SSRF 出站守卫（common/utils/safe-http.util.ts）──────────────────
  //
  // ⚠️ 这里是**出站请求的唯一咽喉**（webhook/AI/执行器/git 克隆共用）。zh 文案
  // 与迁移前逐字一致，且两处 spec（safe-http.util.spec / ssrf-deny-matrix.spec）
  // 按文本断言（/拒绝名单/、/已拒绝克隆/ 等）——改措辞即改契约，务必先读 spec。
  //
  // 同一逻辑失败在多形态守卫间复用**同一个码**；仅当措辞真正不同（如 pinned
  // 变体追加「— 已拒绝对外请求」）才另立一码。
  SSRF_URL_INVALID: {
    status: 400,
    zh: "URL 无效：{{url}}",
    en: "Invalid URL: {{url}}",
  },
  SSRF_PROTOCOL_NOT_HTTP: {
    status: 400,
    zh: "URL 必须使用 http(s)；实际为 '{{protocol}}'",
    en: "URL must use http(s); got '{{protocol}}'",
  },
  SSRF_HOST_MISSING: {
    status: 400,
    zh: "URL 缺少主机名",
    en: "URL is missing a hostname",
  },
  SSRF_CREDENTIALS_IN_URL: {
    status: 400,
    zh: "URL 不得内嵌凭据：{{url}}",
    en: "URL must not embed credentials: {{url}}",
  },
  SSRF_HOST_UNRESOLVABLE: {
    status: 400,
    zh: "URL 主机 {{host}} 无法解析",
    en: "URL host {{host}} could not be resolved",
  },
  SSRF_HOST_DNS_LOOKUP_FAILED: {
    status: 400,
    zh: "解析 URL 主机 {{host}} 失败：{{message}}",
    en: "Failed to resolve URL host {{host}}: {{message}}",
  },
  /** 主机是 IP 字面量且落在拒绝名单内（`assertSafeHttpUrl` 形态）。 */
  SSRF_HOST_DENIED: {
    status: 400,
    zh: "URL host {{host}} 在拒绝名单内（私有/回环/链路本地/基准测试/CGNAT）",
    en: "URL host {{host}} is on the deny list (private/loopback/link-local/benchmark/CGNAT)",
  },
  /** 同上，但 `assertAndPinHttpUrl` 变体在末尾追加了「— 已拒绝对外请求」。 */
  SSRF_HOST_DENIED_PINNED: {
    status: 400,
    zh: "URL host {{host}} 在拒绝名单内（私有/回环/链路本地/基准测试/CGNAT）— 已拒绝对外请求",
    en: "URL host {{host}} is on the deny list (private/loopback/link-local/benchmark/CGNAT) — outbound request refused",
  },
  /** 域名解析到被阻断地址（`assertSafeHttpUrl` 形态）。 */
  SSRF_RESOLVED_TO_BLOCKED_ADDRESS: {
    status: 400,
    zh: "URL host {{host}} 解析到被阻断的地址（{{address}}）",
    en: "URL host {{host}} resolved to a blocked address ({{address}})",
  },
  /** 同上，但 `assertAndPinHttpUrl` 变体追加了「— 已拒绝对外请求」。 */
  SSRF_RESOLVED_TO_BLOCKED_ADDRESS_PINNED: {
    status: 400,
    zh: "URL host {{host}} 解析到被阻断的地址（{{address}}）— 已拒绝对外请求",
    en: "URL host {{host}} resolved to a blocked address ({{address}}) — outbound request refused",
  },

  // git 仓库 URL 形态（assertSafeGitRepoUrl）
  GIT_REPO_URL_INVALID: {
    status: 400,
    zh: "Git 仓库 URL 无效：{{url}}",
    en: "Invalid Git repository URL: {{url}}",
  },
  GIT_REPO_URL_CREDENTIALS: {
    status: 400,
    zh: "Git 仓库 URL 不得内嵌凭据 — 请改用 GIT_ASKPASS / 凭据助手：{{url}}",
    en: "Git repository URL must not embed credentials — use GIT_ASKPASS / a credential helper instead: {{url}}",
  },
  GIT_REPO_URL_PASSWORD: {
    status: 400,
    zh: "Git 仓库 URL 不得内嵌密码 — 请改用 SSH 密钥 / GIT_ASKPASS：{{url}}",
    en: "Git repository URL must not embed a password — use an SSH key / GIT_ASKPASS instead: {{url}}",
  },
  GIT_REPO_URL_FORM_UNSUPPORTED: {
    status: 400,
    zh: "不支持的 Git 仓库 URL 形式：{{url}}",
    en: "Unsupported Git repository URL form: {{url}}",
  },
  GIT_REPO_HOST_MISSING: {
    status: 400,
    zh: "Git 仓库 URL 缺少主机：{{url}}",
    en: "Git repository URL is missing its host: {{url}}",
  },
  GIT_REPO_HOST_DNS_LOOKUP_FAILED: {
    status: 400,
    zh: "解析 Git 仓库主机 {{host}} 失败：{{message}}",
    en: "Failed to resolve Git repository host {{host}}: {{message}}",
  },
  GIT_REPO_HOST_UNRESOLVABLE: {
    status: 400,
    zh: "Git 仓库主机 {{host}} 无法解析 — 已拒绝克隆",
    en: "Git repository host {{host}} could not be resolved — clone refused",
  },
  GIT_REPO_HOST_BLOCKED: {
    status: 400,
    zh: "Git 仓库主机 {{host}} 解析到 {{address}}（{{risk}}）— 已拒绝克隆（SSRF 防护）",
    en: "Git repository host {{host}} resolved to {{address}} ({{risk}}) — clone refused (SSRF protection)",
  },

  // 执行器 URL 形态（assertSafeExecutorUrl）
  EXECUTOR_URL_INVALID: {
    status: 400,
    zh: "执行器 URL 无效：{{url}}",
    en: "Invalid executor URL: {{url}}",
  },
  EXECUTOR_URL_PROTOCOL_NOT_HTTP: {
    status: 400,
    zh: "执行器 URL 必须使用 http(s)；实际为 '{{protocol}}'",
    en: "Executor URL must use http(s); got '{{protocol}}'",
  },
  EXECUTOR_URL_HOST_MISSING: {
    status: 400,
    zh: "执行器 URL 缺少主机名",
    en: "Executor URL is missing a hostname",
  },
  EXECUTOR_URL_CREDENTIALS: {
    status: 400,
    zh: "执行器 URL 不得内嵌凭据",
    en: "Executor URL must not embed credentials",
  },
  EXECUTOR_HOST_DNS_LOOKUP_FAILED: {
    status: 400,
    zh: "解析执行器主机 {{host}} 失败：{{message}}",
    en: "Failed to resolve executor host {{host}}: {{message}}",
  },
  EXECUTOR_HOST_UNRESOLVABLE: {
    status: 400,
    zh: "执行器主机 {{host}} 无法解析",
    en: "Executor host {{host}} could not be resolved",
  },
  EXECUTOR_HOST_BLOCKED: {
    status: 400,
    zh: "执行器地址 {{host}} 解析到 {{address}}（{{risk}}）— 已拒绝对外请求",
    en: "Executor address {{host}} resolved to {{address}} ({{risk}}) — outbound request refused",
  },

  // ── 系统配置（modules/config/**）────────────────────────────────────
  //
  // ⚠️ 为什么 config 域的码记在本片（而不是新开 `catalog/config.ts`）：分片是
  // **并发迁移的写入边界**，不是领域模型的镜像——本轮 config/event-subscriptions/
  // ai/runtime 四域由同一个迁移者负责，故收在同一片里，避免多开文件造成的合并面。
  // 合并点 `error-codes.ts` 只按片 spread，键无前缀语义依赖（见该文件说明）。
  CONFIG_ITEM_NOT_FOUND: {
    status: 404,
    zh: '配置项 "{{key}}" 不存在',
    en: 'Config key "{{key}}" not found',
  },
  CONFIG_HISTORY_NOT_FOUND: {
    status: 404,
    zh: '历史记录 "{{historyId}}" 不存在',
    en: 'History record "{{historyId}}" not found',
  },
  /**
   * FEAT-08 回滚：action=update 但历史行没有 oldValue（无可回滚目标）。
   *
   * 与 `CONFIG_HISTORY_SECRET_MASK_ROLLBACK` 分开：那条是**掩码数据破坏防护**
   * （继续下去会把 '***' 写成真实密钥），这条只是"这条历史没东西可回滚"。
   * 处置动作不同（换一条历史 vs 认命），故不共用一个码。
   */
  CONFIG_HISTORY_NO_ROLLBACK_VALUE: {
    status: 400,
    zh: '历史记录 "{{historyId}}" 没有可回滚的 oldValue',
    en: 'History record "{{historyId}}" has no oldValue to roll back to',
  },
  /**
   * S3 回滚版镜像：历史行只存了 '***' 掩码（S3 修复前的旧行），而该键是密钥
   * ——继续回滚等于**把掩码当真实值写回**，是数据破坏。故 fail-closed 拒绝。
   *
   * zh 用到双引号包字面量、又含单引号包住的掩码，故整体用双引号 + `\"` 转义
   * （另一侧 `'***'` 保持字面）——分片解析器两种引号都认（见 error-catalog.mjs）。
   */
  CONFIG_HISTORY_SECRET_MASK_ROLLBACK: {
    status: 400,
    zh: '历史记录 "{{historyId}}" 对密钥 "{{configKey}}" 只保存了 \'***\' 掩码；拒绝把掩码当作真实值写回',
    en: 'History record "{{historyId}}" only holds the \'***\' mask for secret key "{{configKey}}"; refusing to write the mask back as a real value',
  },
  CONFIG_VALUE_TYPE_INVALID: {
    status: 400,
    zh: "valueType 非法：{{valueType}}。允许的类型：{{allowedTypes}}",
    en: "Invalid valueType: {{valueType}}. Allowed types: {{allowedTypes}}",
  },
  CONFIG_JSON_VALUE_INVALID: {
    status: 400,
    zh: "JSON 值非法",
    en: "Invalid JSON value",
  },
  CONFIG_BOOLEAN_VALUE_INVALID: {
    status: 400,
    zh: '布尔值必须为 "true" 或 "false"',
    en: 'Boolean value must be "true" or "false"',
  },
  CONFIG_NUMBER_VALUE_INVALID: {
    status: 400,
    zh: "数字值非法",
    en: "Invalid number value",
  },

  // ── 出站事件派发（modules/event-subscriptions/**）────────────────────
  //
  // 两条原为**裸 Error**（非 HttpException）：旧行为经全局 filter 落 500。迁到
  // 码表后 status 取 500，**保持对外状态码逐字不变**（"原为裸 Error，对外 500"
  // 的同款先例见 catalog/executor.ts 的派发组头注）。
  /** 订阅 url 被 SSRF 守卫拒绝（确定性失败，重试无意义）。 */
  EVENT_OUTBOUND_SSRF_BLOCKED: {
    status: 500,
    zh: "URL 被 SSRF 策略拒绝：{{message}}",
    en: "URL rejected by SSRF policy: {{message}}",
  },
  /** 补投面加载订阅快照失败（DB 抖动等）——由 outbox 侧行退避重试。 */
  EVENT_OUTBOUND_SUBSCRIPTIONS_LOAD_FAILED: {
    status: 500,
    zh: '外发重投 "{{eventName}}"：加载订阅失败：{{message}}',
    en: 'Outbound redeliver "{{eventName}}": failed to load subscriptions: {{message}}',
  },

  // ── AI 多模态（modules/ai/**）────────────────────────────────────────
  /**
   * P1 安全：媒体 URL 由**执行器 Agent 上报**（不可信），原样转给 DashScope 就是
   * SSRF 转嫁面。非 http(s) 一律拒绝。
   *
   * status=500 与旧行为一致（原为裸 Error，经全局 filter 落 500）——本条不是
   * 用户在表单里填错了什么，而是**上游上报了平台不允许的协议**，属平台侧拒绝。
   */
  AI_MEDIA_URL_SCHEME_NOT_ALLOWED: {
    status: 500,
    zh: "拒绝非 http(s) 的媒体 URL（协议不被允许）：{{url}}",
    en: "Refusing non-http(s) media URL (scheme not allowed): {{url}}",
  },

  /**
   * P3-1（2026-10-26 审计）：AI 配置数值字段（qwenMaxTokens/qwenTimeoutMs）
   * 此前保存面零校验——"abc" 落库后运行时 parseInt 失败**静默回退默认值**，
   * 管理员被「保存成功」误导。现在保存面直接 400（可解析整数 + 语义范围，
   * 空串放行 = 恢复默认）。用户在表单里填错属 400 语义，与平台侧拒绝的
   * AI_MEDIA_URL_SCHEME_NOT_ALLOWED（500）分开。
   */
  AI_CONFIG_NUMBER_INVALID: {
    status: 400,
    zh: "AI 配置项 {{field}} 必须是 {{min}} ~ {{max}} 之间的整数（留空恢复默认）",
    en: "AI config {{field}} must be an integer between {{min}} and {{max}} (leave empty to restore the default)",
  },

  /**
   * provider 条目非法（id 形态 / baseUrl / 数值范围）。400：管理员在设置页
   * 填错了，属可自助修复——错误文案带上具体字段，而不是笼统"参数错误"。
   */
  AI_PROVIDER_INVALID: {
    status: 400,
    zh: "模型接入配置不合法：{{detail}}",
    en: "Invalid model provider configuration: {{detail}}",
  },

  /** 删除不存在的 provider（可能已被别处删除）。 */
  AI_PROVIDER_NOT_FOUND: {
    status: 404,
    zh: "模型接入不存在：{{id}}",
    en: "Model provider not found: {{id}}",
  },

  // ── 视频转 SOP 交互式会话（modules/ai/ai-sop-session*）──────────────
  /**
   * 同一会话已有一轮在跑。409 语义：不是用户填错，也不是服务坏了，
   * 而是"这一次重复提交"——重试前先等上一轮结束（或刷新看结果）。
   */
  AI_SOP_TURN_IN_PROGRESS: {
    status: 409,
    zh: "这一轮还在生成中（同一会话不支持并发提交），请等它完成或刷新查看",
    en: "A turn is already running for this session — wait for it to finish or refresh",
  },

  /** 会话不存在（或已被保留期清理）。 */
  AI_SOP_SESSION_NOT_FOUND: {
    status: 404,
    zh: "编写会话不存在：{{id}}",
    en: "Authoring session not found: {{id}}",
  },

  /** 这一轮既没有文字也没有新视频——没什么可发给模型。 */
  AI_SOP_NO_INPUT: {
    status: 400,
    zh: "请补充一句话，或再传一段录屏",
    en: "Add a message or upload another recording",
  },

  /**
   * 会话挂的视频数已达上限。上限存在的理由：每轮都要把**全部**视频重发
   * （无状态 API 没有跨轮记忆），数量线性抬高每轮成本。
   */
  AI_SOP_VIDEO_LIMIT: {
    status: 400,
    zh: "一次会话最多挂 {{max}} 段录屏（每轮都要全量重发，成本随数量上升）",
    en: "At most {{max}} recordings per session (all of them are resent each turn)",
  },

  /**
   * 追问次数用尽后模型仍在追问。不静默截断：如实让人补信息或换更强的模型，
   * 而不是继续每轮重算全部视频。
   */
  AI_SOP_QUESTIONS_EXHAUSTED: {
    status: 400,
    zh: "本会话已追问 {{max}} 次仍未收敛——请补充关键信息，或换用更强的视频模型",
    en: "The model has asked {{max}} questions without converging — add the missing details or use a stronger video model",
  },

  // ── 视频转 SOP（modules/ai/ai-media*, ai-sop-draft）─────────────────
  /**
   * 上传的视频文件名不可用。文件名会参与**下载路径**（模型按其扩展名判类型），
   * 故只允许 `[A-Za-z0-9._-]` 且不得以点开头（防穿越/隐藏文件）。
   * 400：管理员在表单里选错了文件，属可自助修复。
   */
  AI_MEDIA_NAME_INVALID: {
    status: 400,
    zh: "文件名不可用：只允许字母、数字、点、下划线与连字符，且不能以点开头",
    en: "Invalid file name: only letters, digits, dot, underscore and hyphen are allowed, and it must not start with a dot",
  },

  /** 视频格式不在白名单（mp4/webm/mov/m4v）——发错类型会让模型侧直接拒。 */
  AI_MEDIA_TYPE_NOT_ALLOWED: {
    status: 400,
    zh: "不支持的视频格式（允许 mp4 / webm / mov / m4v）",
    en: "Unsupported video format (allowed: mp4 / webm / mov / m4v)",
  },

  /** 空文件。 */
  AI_MEDIA_EMPTY: {
    status: 400,
    zh: "上传的文件为空",
    en: "The uploaded file is empty",
  },

  /** 超过单文件上限（100MB）。 */
  AI_MEDIA_TOO_LARGE: {
    status: 413,
    zh: "视频超过单文件上限 {{max}} 字节",
    en: "Video exceeds the per-file limit of {{max}} bytes",
  },

  /** 解析后的存储路径越界（纵深防御，正常不可达）。 */
  AI_MEDIA_PATH_ESCAPED: {
    status: 500,
    zh: "媒体存储路径越界（平台拒绝）",
    en: "Media storage path escaped the allowed root (refused by the platform)",
  },

  /** 媒体不存在（或已被保留期清理）。 */
  AI_MEDIA_NOT_FOUND: {
    status: 404,
    zh: "视频不存在或已被清理：{{mediaId}}",
    en: "Video not found or already purged: {{mediaId}}",
  },

  /**
   * 签不出直链：没配 `AI_MEDIA_BASE_URL`（模型可达地址）或
   * `AI_MEDIA_URL_SECRET`（签名密钥）。503 语义——这是部署配置缺失，
   * 不是用户填错，也不是单次请求的问题。
   */
  AI_VIDEO_LINK_UNAVAILABLE: {
    status: 503,
    zh: "视频直链不可用（{{reason}}）——请管理员配置 AI_MEDIA_BASE_URL 与 AI_MEDIA_URL_SECRET",
    en: "Video link unavailable ({{reason}}) — ask an admin to configure AI_MEDIA_BASE_URL and AI_MEDIA_URL_SECRET",
  },

  /**
   * 没有可用的视频理解模型：`ai.routes.video` 没指向支持视频的条目，
   * 或模型返回空（fail-open）。400 语义——选错了模型/没接入视频模型。
   */
  AI_VIDEO_MODEL_UNAVAILABLE: {
    status: 400,
    zh: "没有可用的视频理解模型（请在 AI 设置里接入一个勾选「支持视频」的模型，并把它设为视频用途）",
    en: "No video-capable model available (add a model marked as supporting video and assign it to the video purpose)",
  },

  /** 模型输出不是可解析的 JSON 对象（或缺少 title/bodyMarkdown）。 */
  AI_DRAFT_UNPARSABLE: {
    status: 502,
    zh: "模型没有返回可解析的 SOP 草稿（可重试；持续失败请换更强的模型）",
    en: "The model did not return a parsable SOP draft (retry; if it persists, use a stronger model)",
  },

  /** front-matter 结构性非法（未知键/类型错）——草稿级校验就挡下了。 */
  AI_DRAFT_FRONTMATTER_INVALID: {
    status: 502,
    zh: "模型给出的 SOP front-matter 不合法：{{detail}}",
    en: "The model returned an invalid SOP front-matter: {{detail}}",
  },

  // ── 任务运行时注册表（modules/runtime/**）───────────────────────────
  /**
   * ARCH-25：重复注册同名 runtime（未显式声明 override）——防止插件静默改写
   * 内置（python/node/shell）语义。
   *
   * status=500 与旧行为一致（原为裸 Error）。含义是**注册方（代码/插件）写错
   * 了**，不是终端用户在界面上填错了什么。
   */
  TASK_RUNTIME_ALREADY_REGISTERED: {
    status: 500,
    zh: '任务运行时 "{{runtime}}" 已注册；如需替换请传入 { override: true }',
    en: 'Task runtime "{{runtime}}" is already registered; pass { override: true } to replace it',
  },
} as const satisfies Record<string, ErrorCodeDef>;
