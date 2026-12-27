# MCP 工具地图（100 个）
> 所属: docs/atlas/05-interfaces · 最后核对: 2026-12-27 · 对应代码: packages/mcp-server/src（tools.ts 及 tools/*.ts 注册 **100** 个 server.tool，27 个 register*Tools 注册函数（含 2 个聚合入口）；index.ts 入口）
>
> 数量由 `scripts/check-interface-maps.mjs` 守护：源码注册的工具名必须逐个出现在本页，缺一即红。**手写枚举必然单向腐烂**（本页曾停留在 40 个，实际 57 个，漏了 17 个；本轮再补 6 个高杠杆工具至 63 个）。

## 怎么连

- 包名 `autocodeflow-mcp-server`（npm），bin 名 **`autocodeflow-mcp`**；stdio 传输（JSON-RPC on stdin/stdout），服务器名 `autocodeflow`。
- 启动：`node dist/index.js`（无参数即跑）；`--help` / `--version` 直接退出。未设置 token 时进程直接 exit 1（fail-closed，W-07）。
- 客户端配置（Claude Desktop / Cursor 等）示例——**推荐用 API Key**（见下节「Token 从哪来」）：

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "npx",
      "args": ["-y", "autocodeflow-mcp-server"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://localhost:3105",
        "AUTOCODEFLOW_API_TOKEN": "acf_<你的 API Key>"
      }
    }
  }
}
```

> 本进程**没有账号密码登录**、**没有 `--token` 参数**、**不落盘**——凭据只能经环境变量注入，进程重启要重新注入。

## Token 从哪来（两条路，按 MCP 常驻时长选）

`AUTOCODEFLOW_API_TOKEN` **既接受 API Key 也接受用户 JWT**（都走 `Authorization: Bearer …`，服务端按 `acf_` 前缀分流到 API Key 校验链）。

### 路线 A：API Key（常驻 MCP 推荐）

1. 登录中台 → **系统 → 系统设置 → API Keys → 新建 API Key**；
2. 按要用的工具选 scope：

   | scope | MCP 能做什么 |
   |---|---|
   | `readonly` | 全部只读工具（`list_tasks` / `get_execution` / `get_execution_stats` …） |
   | `trigger` | 只读 + 单任务触发（`trigger_task`） |
   | `manage` | 只读 + 全部写工具（建/改/暂停任务、部署应用 …） |

3. 创建弹窗里的明文 `acf_…` **只显示这一次**（服务端只存 SHA-256），复制后填进 `AUTOCODEFLOW_API_TOKEN`。

API Key 可设有效期或永不过期，吊销下一次调用即生效；它是用户 JWT 的**真子集**（`/api-keys`、`/auth/*`、`/users`、`/config` 一律拒绝），但**本仓 100 个 MCP 工具都不碰这四个前缀**，所以对 MCP 够用。ADMIN-only 工具（如 `approve_deployment`、`list_pending_approvals`、`simulate_llm_failover_chaos`、`get_traffic_lanes_status`）及 JWT-only 工具（如 `list_expiring_credentials`、`list_orchestration_blueprints`、Wave 56 四个、Wave 57 三个与 Wave 58 三个 `@Roles(ADMIN, USER)` 工具）需要走路线 B。

### 路线 B：用户 JWT（只有它能用 ADMIN-only 工具）

中台前端**没有「复制我的 token」入口**；浏览器之外的正规获取方式是 CLI：

```bash
acf login --url http://localhost:3105 --user <你>   # 密码 + TOTP
acf config show                                    # 打印配置文件路径
```

- `AUTOCODEFLOW_API_TOKEN` = `~/.config/acf-cli/config.json`（0600）里的 `token` 字段——**只有 15 分钟**；
- `AUTOCODEFLOW_API_REFRESH_TOKEN` = 同文件的 `refreshToken` 字段（30 天）——配上它，401 时才会自动续期并重放；不配就得每 ~15 分钟重启一次 MCP 进程换新 token。

> 用 API Key 时**不需要** refresh 变量：`/auth/*` 是 JWT-only 面，无票可续。

## 鉴权（env 注入，非 OAuth）

| 环境变量 | 必填 | 说明 |
|---|---|---|
| `AUTOCODEFLOW_API_URL` | 否 | 默认 `http://localhost:3105` |
| `AUTOCODEFLOW_API_TOKEN` | **是** | API Key（`acf_…`，推荐）或用户 JWT；缺失则启动即退出 |
| `AUTOCODEFLOW_API_REFRESH_TOKEN` | 否 | **仅 JWT 有意义**：设置后 401 自动单飞 `POST /auth/refresh` 并重放原请求；token 只存内存（BUG-14） |

请求侧：30s 超时预算（`REQUEST_TIMEOUT_MS`）；工具调用即对应 REST 端点，因此同样受 scope / RBAC / 限流约束——建议给 Agent 建**独立低权用户或 readonly API Key**，而非共用 ADMIN。

## 工具地图（按注册域分组，共 100 个）

### Task 域 — registerTaskTools（0 个）

> `registerTaskTools` 现在是**聚合器**：它自己不注册工具，只按**搬走前逐字一致的顺序**调用下面 6 个子注册函数（`registerTaskDefinitionTools` / `registerTaskUpdateTools` / `registerTaskVersionTools` / `registerTaskExecutionTools` / `registerTaskOperationTools` / `registerTaskTemplateTools`）。**对外出口仍是它** ⇒ 消费方零改动。

### Task 域 — registerTaskDefinitionTools（3 个）

| 工具 | 参数概要 | 语义（→ REST 端点） |
|---|---|---|
| list_tasks | page/pageSize/status/name | 任务列表（GET /tasks） |
| get_task | taskId | 任务详情（GET /tasks/:id） |
| trigger_task | taskId, params? | 立即触发并返回 executionId（POST /tasks/:id/trigger）；不支持 per-run 钉扎（DTO 白名单 400） |

### Task 域 — registerTaskUpdateTools（1 个）

| 工具 | 参数概要 | 语义（→ REST 端点） |
|---|---|---|
| update_task | taskId + 任务字段…（2026-10-25 MCP-DTO-ALIGN 对齐 UpdateTaskDto，新增 15 字段：secrets / maintenanceWindows / priority / timeout / timeoutSeconds / timeoutAction / timeoutWarnRatio / estimatedDurationSec / requirements / dependencies / blockStrategy / misfireStrategy / executorAffinity(Anti)Tags / deploymentPolicy / expectedUpdatedAt） | PATCH 更新；`executorId` 钉扎/置 null 清除；与 `executeMode="broadcast"` 互斥 400；secrets 逐键合并（叶子 `"******"` 保留存量、null 删键，键名规则复述会被拒）；priority 1-4；expectedUpdatedAt 乐观锁（冲突 409 → get_task 重取重试） |

### Task 域 — registerTaskVersionTools（3 个）

| 工具 | 参数概要 | 语义（→ REST 端点） |
|---|---|---|
| list_task_versions | taskId | 配置版本历史（GET /tasks/:id/versions） |
| rollback_task_version | taskId, versionId | 版本回滚（POST …/rollback） |
| compare_task_versions | taskId, versionId1, versionId2 | 版本字段级 diff（GET /tasks/:taskId/versions/:versionId1/compare/:versionId2；三个参数均必填） |

### Task 域 — registerTaskExecutionTools（8 个）

| 工具 | 参数概要 | 语义（→ REST 端点） |
|---|---|---|
| list_executions | taskId?, status?, page?, pageSize? | 执行列表（GET /tasks/executions/all） |
| get_execution | executionId | 执行详情 + AI 分析（若有）；日志已剥离（logsStripped），用 get_execution_logs 分页（GET /tasks/executions/:execId） |
| analyze_execution | taskId, executionId | AI 根因分析（POST …/analyze） |
| get_execution_stats | taskId | 成功率/均时长/近 20 次（GET /tasks/:id/stats） |
| suggest_schedule | taskId | AI 建议 cron（POST /tasks/:id/suggest-schedule） |
| get_execution_logs | executionId, fromLine?, limit?, level? | 日志行分页（GET /tasks/executions/:execId/logs；level 可选 ERROR/WARN/INFO/DEBUG，设置后 fromLine 变为过滤后序号） |
| kill_execution | taskId, executionId | 强杀运行中执行（POST …/kill；需 taskId 因路由是 task 作用域） |
| retry_execution | taskId, executionId, params? | 经手动触发路径**新建**一次执行（无原生 retry 端点，非续跑；taskId 与 executionId 均必填） |

### Task 域 — registerTaskOperationTools（4 个）

| 工具 | 参数概要 | 语义（→ REST 端点） |
|---|---|---|
| pause_task / resume_task | taskId | 暂停/恢复调度（不影响进行中执行） |
| export_task | taskId | 导出任务定义为可回灌 JSON（不含凭据） |
| import_task | 导出体 | 从导出体建任务；**幂等按名**，同名冲突走 409 |

### Task 域 — registerTaskTemplateTools（2 个）

| 工具 | 参数概要 | 语义（→ REST 端点） |
|---|---|---|
| create_task_from_template | name, template, overrides? | 内置模板建任务：`scheduled_backup / health_check / data_sync / log_cleanup / webhook_ping`（tools.ts `TASK_TEMPLATES`） |
| list_task_templates | — | 列出内置模板清单（本地常量，不落 REST） |

### Application 域 — registerApplicationTools（6 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| list_applications | 分页 | 应用列表 |
| get_application | applicationId | 详情（版本/git/runtime） |
| create_application | name(≤100 唯一)/version/runtime… | 注册应用 |
| update_application | applicationId + 字段 | 更新；**DTO 无 name 字段，不支持改名** |
| delete_application | applicationId | 删除 |
| analyze_application | applicationId | AI 健康度评估（聚合任务执行统计） |

### Deployment 域 — registerDeploymentTools（0 个）

> `registerDeploymentTools` 现在是**聚合器**：它自己不注册工具，只按**搬走前逐字一致的顺序**调用下面 3 个子注册函数（`registerDeploymentDeployTools` → `registerDeploymentLifecycleTools` → `registerDeploymentApprovalTools`）⇒ 对外出口仍是它、`tools/list` 的顺序不变。
>
> ⚠️ **DEP-04 审批语义横跨两个文件，但仍是同一条语义链**：**产生侧** `deploy_application` / `deploy_app`（`deployment-deploy.ts`）把开了 `approvalRequired` 的部署冻结成 `approvalStatus=pending_approval`（不下发）；**闭环侧** `list_pending_approvals` / `approve_deployment` / `reject_deployment` / `cancel_deployment`（`deployment-approval.ts`）处理队列，**只有 approve 会真正派发**，第二人规则（审批人 ≠ 发起人）由后端强制。改任一侧前先读另一侧。

### Deployment 域 — registerDeploymentDeployTools（3 个）

> 部署面（list_deployments / 两种部署触发）。

| 工具 | 参数概要 | 语义 |
|---|---|---|
| list_deployments | applicationId?, page?, pageSize? | 部署列表（GET /app-deployments；applicationId 可选过滤） |
| deploy_application | applicationId, executorId?, runMode?, env?, startCommand? | 部署；executorId 空=自动选最低负载在线执行器；开启审批的应用返回 `pending_approval` |
| deploy_app | appName（按名解析）… | 同上，按名称部署（GET /applications 解析 id） |

### Deployment 域 — registerDeploymentLifecycleTools（2 个）

> 部署生命周期（升级 / 停止）。

| 工具 | 参数概要 | 语义 |
|---|---|---|
| upgrade_deployment | deploymentId | overlay 升级拉最新版本 |
| stop_deployment | deploymentId | 停止部署 |

### Deployment 域 — registerDeploymentApprovalTools（4 个）

> DEP-04 审批闭环（队列 / 通过 / 拒绝 / 撤回）。

| 工具 | 参数概要 | 语义 |
|---|---|---|
| list_pending_approvals | — | 审批队列（ADMIN） |
| approve_deployment / reject_deployment | deploymentId, reason? | 审批通过/拒绝；**第二人规则**：审批人≠发起人，否则 API 报错（ADMIN） |
| cancel_deployment | deploymentId | 发起人撤回自己的待审批请求 |

### Executor 域 — registerExecutorTools（3 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| list_executors | — | 执行器列表（在线状态/负载/心跳） |
| get_executor | executorId | 单执行器详情 |
| get_executor_metrics | executorId | 7 天执行统计 + 当前 runningTaskCount/CPU 等指标 |

### Observability 域 — registerObservabilityTools（3 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| get_execution_timeline | executionId | OBS-04 时间线：created→started→finished + 失败 triage 卡片（failureReason → 建议动作） |
| list_dead_letters | — | 各执行器回调死信积压量（本地目录，退避重放，5 轮后进死信） |
| get_scheduler_health | — | 调度健康：leader 选举、BullMQ 队列深度（null=Redis 不可达）、tick 速率、P99 触发延迟 |

### Audit 域 — registerAuditTools（1 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| list_audit_logs | 分页 + AuditQueryDto 白名单过滤 | 审计日志查询；越权查询字段 400 |

### Mutex 域 — registerMutexTools（4 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| list_mutex_groups | — | 互斥组列表（同组任务不并发跑） |
| create_mutex_group | name, taskIds? | 建互斥组 |
| update_mutex_group | groupId + 字段 | 改组（成员/名称）；列级补丁写（ADR-026） |
| delete_mutex_group | groupId | 删除组（不删任务） |

### Project 域 — registerProjectTools（3 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| list_projects | — | 当前用户可见的项目 |
| get_project_members | projectId | 项目成员与角色 |
| get_my_project_roles | — | 我在各项目里的角色（前端菜单/权限推导同源） |

### SOP 域 — registerSopTools（6 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| sop_list | 分页/状态 | SOP 列表 |
| sop_get | sopId | SOP 详情（含版本与当前指派） |
| sop_assignments_pending | — | 待我处理的 SOP 指派 |
| sop_clarification_reply | assignmentId, body | 回复澄清提问（写入审计 `sop.reply`） |
| agent_session_list | 分页 | 中心 agent 会话列表（ADR-019） |
| agent_session_get | sessionId | 单会话详情 |

### 元工具域 — withStructuredToolErrors 包装（1 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| tool_search | keyword?, tags?, limit? | 按关键词/标签**按需检索**已注册工具，返回排序且有界（默认 10 / 上限 50）的清单，避免把全部工具 schema 塞进模型上下文；只读（`readOnlyHint: true`）。运行时读 MCP server 的真实注册表 `_registeredTools`（内部字段，SDK 升级需复核），不是测试夹具。 |

### 高杠杆意图域 — registerTurnaroundTools（6 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| `create_task` | name, triggerType, status?, cronExpression?, … | 直接创建任务（弥补过去只有模板建任务的缺口） |
| `delete_task` | taskId | 删除任务 |
| `list_artifacts` | executionId?, taskId?, page? | 列出执行产物清单 |
| `send_agent_message` | sessionId, content, mode? | 向 agent 会话追加用户消息（followup/steer） |
| `cancel_agent_session` | sessionId | 中止正在运行的 agent 会话 |
| `decide_agent_approval` | sessionId, approvalKey, decision, scope? | 审批 agent 工具调用（grant 可带 scope=once\|session；deny 不接收理由） |

### 数字员工域 — registerEmployeeTools（4 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| `employee_list` | directory?, q?, 分页 | 我的员工（employee-desk）；directory=true 查目录（q 仅目录可用） |
| `employee_chat_start` | employeeId, prompt, title? | 向已授权数字员工开会话派活（grant 门控） |
| `employee_sessions` | employeeId, 分页 | 与该员工的会话历史 |
| `employee_task_board` | employeeId, 分页 | 该员工任务板（只读） |

### 企业运维域 — registerEnterpriseTools（9 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| `get_presence_overview` | — | 工作空间实时在席与负载总览（GET /presence/overview） |
| `export_session_markdown` | sessionId | 导出指定 Agent 会话为脱敏且有界（64 KiB）的 Markdown 复盘文档（GET /agent/sessions/:id/export/markdown） |
| `list_prompt_snippets` | page?, pageSize?, scope?, q?, slash?, category?, employeeId? | 分页检索企业提示词片段库（GET /prompt-snippets） |
| `get_event_subscriptions_health` | status?, enabled?, eventType? | 查询事件订阅（Webhook）投递健康度、24h 成功率与死信积压（GET /event-subscriptions/health） |
| `list_expiring_credentials` | withinDays? | 巡检即将到期凭据/授权及长期未轮换凭据（GET /user-credentials/expiring，JWT-only，仅返回脱敏预览） |
| `search_mcp_cached_tools` | q?, serverId?, readOnlyOnly?, limit? | 检索平台托管外部 MCP 服务器缓存的工具清单（GET /mcp-servers/tools/search，ADMIN） |
| `verify_evidence_pack` | packId | 只读校验合规证据包的 SHA-256 完整性与规范字节数（GET /evidence-packs/:id/verify，ADMIN） |
| `render_prompt_snippet` | snippetId, values? | 渲染参数化提示词片段并校验必填占位符（POST /prompt-snippets/:id/render） |
| `probe_mcp_server` | serverId | 主动探测外部 MCP 服务器健康状态并刷新工具漂移报告（POST /mcp-servers/:id/probe，ADMIN） |

### 诊断与对比域 — registerWave48DiagnosticTools（4 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| `compare_task_executions` | baseId?, targetId?, taskId?, executionId?, maxLogLines?, contextLines?, normalizeLogs? | 双模式只读执行回归对比与归一化日志差异（GET /tasks/executions/compare 或 compare-last-success） |
| `get_ops_briefing` | windowHours?, format?, lang? | 管理员运维值班简报（GET /ops-briefing/summary 或 markdown，ADMIN） |
| `preflight_employee` | employeeId, versionId?, projectId?, sampleInputs?, samplePrompt? | 数字员工只读发版预检与策略干跑（POST /employees/:employeeId/preflight，ADMIN） |
| `diff_sop_versions` | sopId, fromVersion?, toVersion? | SOP 版本差异对比与安全权限漂移风险提示（GET /sops/:sopId/diff） |

### 治理与诊断域 — registerGovernanceTools（4 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| `explain_policy` | toolName?, command?, filePath?, targetHost?, employeeId?, projectId?, executorId?, sampleOutputText?, sessionId?, mcpServerId?, fileAccessMode?, guardrailDirection? | 7 层企业治理策略只读溯源诊断（POST /governance/policy-explain，ADMIN，零副作用） |
| `simulate_change_impact` | targetKind, targetId, proposedAction | 变更前爆炸半径与单点依赖只读模拟（POST /governance/change-impact/simulate，ADMIN） |
| `check_maintenance_windows` | projectId?, tags?, at? | 评估当前或指定时刻生效的维护窗口与发布冻结策略（GET /maintenance-windows/active） |
| `get_delivery_diagnostics` | windowHours? | 统一出站投递健康汇总（Webhook/Outbox/通知/IM 审批卡/A2A 回调，GET /delivery-diagnostics/summary，ADMIN） |

### 企业巡检与晋升域 — registerWave55EnterpriseTools（4 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| `run_control_plane_doctor` | checks? | 零 LLM Token 只读控制面 7 项健康与配置诊断巡检（GET /health/doctor，ADMIN，64 KiB 脱敏有界返回） |
| `preview_doctor_fix` | actions?, resumeMarkerTtlHours? | 强制 `dryRun=true` 预演控制面自愈清理动作影响计数（POST /health/doctor/fix，ADMIN，零写库） |
| `preview_env_promotion` | bundleId, targetEnv? | 环境晋升包 SHA-256 完整性、字段 diff、缺失依赖与风险门禁只读预检（POST /env-promotion/bundles/:id/preflight，ADMIN） |
| `list_orchestration_blueprints` | category?, search? | 列出内置受治理多智能体编排蓝图目录（GET /orchestration-blueprints，JWT-only (USER/ADMIN)，支持按类别服务端过滤与关键词本地筛选） |

### 企业安全、错峰治理、能力权限面与 BM25 域 — registerWave56EnterpriseTools（4 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| `classify_shell_readonly` | command | 离线零 I/O Shell 只读安全分类（POST /agent/safety/classify-shell，JWT-only (USER/ADMIN)，识别 read_only_safe / requires_approval / hard_denied，不执行命令，64 KiB 脱敏有界返回） |
| `inspect_cron_fleet_clashes` | windowHours? | 扫描当前用户可见启用态 Cron 整点/半点惊群峰值与确定性 SHA-256 错峰削峰建议（GET /scheduler/cron-governance/fleet-clashes，JWT-only (USER/ADMIN)，只读） |
| `inspect_capability_surface` | key | 读取已安装能力的规范 7 维声明权限面与确定性 SHA-256 指纹（GET /capabilities/surface/:key/inspect，JWT-only (USER/ADMIN)，只读） |
| `search_mcp_tools_bm25` | query, serverId?, limit?, tools? | 零依赖 Okapi BM25 延迟 MCP 工具检索（POST /agent/context-tools/search-bm25，JWT-only (USER/ADMIN)，支持 camelCase/snake_case/CJK 与拼写建议，只读） |

### 企业依赖拓扑、能力矩阵、沙箱预检与故障演练域 — registerWave57EnterpriseTools（4 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| `get_dependency_dag_graph` | projectId? | 跨自动化依赖与触发拓扑 DAG 诊断（GET /scheduler/dependency-dag/graph，JWT-only (USER/ADMIN)，检测 Tarjan SCC 环路、孤立触发器与高扇出 SPOF，64 KiB 脱敏有界返回） |
| `get_employee_skill_matrix` | environment?, status?, capability?, projectId?, spofOnly?, overlapThresholdPct? | 数字员工能力×环境覆盖矩阵、bus-factor-1 SPOF、Jaccard 角色重叠与零覆盖缺口诊断（GET /employees/skill-matrix，JWT-only (USER/ADMIN)，只读） |
| `preflight_tool_call_sandbox` | toolName, args?, command?, riskTier?, projectId?, employeeId?, environment? | 单条工具调用四层干跑沙箱预检（POST /agent/tool-sandbox/preflight，JWT-only (USER/ADMIN)，零执行、零写库，返回风险分级与脱敏审计预览） |
| `simulate_llm_failover_chaos` | disabledProviders?, rateLimitedModels?, latencyPenaltyByProviderMs?, budgetMode?, includeLiveWorkloads?, workloads? | 多 Provider LLM 故障演练与容灾韧性干跑模拟（POST /admin/llm-gateway/fallback-simulator/run，ADMIN only，零配置写与外部 LLM 调用，64 KiB 脱敏有界返回） |

### 虚拟 MCP Hub、圆桌会议、知识库索引健康与流量隔离通道域 — registerWave58EnterpriseTools（4 个）

| 工具 | 参数概要 | 语义 |
|---|---|---|
| `list_mcp_hub_profiles` | enabled?, projectId? | 列出受控虚拟 MCP Hub Profile、实时投影工具数、命名空间路由规则、glob 过滤与渐进式 BM25 发现状态（GET /mcp-hub/profiles，JWT-only (USER/ADMIN)，64 KiB 脱敏有界返回） |
| `list_employee_roundtables` | status?, projectId?, moderatorMode?, limit? | 列出当前用户可见的多数字员工结构化技术圆桌讨论室与席位/主持模式/轮次摘要（GET /roundtables，JWT-only (USER/ADMIN)，64 KiB 脱敏有界返回） |
| `get_kb_index_health` | folderPath?, visibility? | 检查知识库文档分块覆盖率与过期分块健康统计（GET /kb-batch/index-health，JWT-only (USER/ADMIN)，存储异常时 fail-open 返回 degraded=true，只读） |
| `get_traffic_lanes_status` | — | 获取运行时控制/交互/后台数据三条流量隔离通道的实时并发、利用率、放行与 429 削峰计数及挂起诊断快照缓冲数（GET /runtime-ops/traffic-lanes/status，ADMIN only，64 KiB 脱敏有界返回） |

## 与 REST 的对应关系要点

1. 所有工具都是 **REST 的薄封装**（`apiRequest(method, path, body)` 注入式转发），无独立后端路由；端点语义以 [rest-api.md](rest-api.md) 为准。
2. 后端 ValidationPipe `forbidNonWhitelisted` → 任何工具传 DTO 外字段必 400（trigger_task 不设 executorId 正是因此）。
3. 工具返回值为 REST 响应 JSON 的 `text` content（`JSON.stringify` 缩进 2）。

## 常见坑

- **长进程 401**：不配 refresh token 时 access token 过期（默认 15 分钟）后所有工具永久 401，需重启进程换 token。
- MCP 侧**不持有** executor 共享 token；执行器面操作（注册/心跳/回调）不在工具范围内。
- stdio 传输：日志只允许写 stderr（`[autocodeflow-mcp] …`），stdout 全留给 JSON-RPC。

## 相关文档

- [../02-packages/mcp-server.md](../02-packages/mcp-server.md) — 包实现、测试与发布
- [rest-api.md](rest-api.md) — 工具背后的端点全集 · [../04-flows/approval-flow.md](../04-flows/approval-flow.md) — 审批第二人规则
- [../01-apps/admin-api/modules/task.md](../01-apps/admin-api/modules/task.md) — 任务域 DTO 细节
