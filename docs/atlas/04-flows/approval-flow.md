# 审批治理全链：部署审批（DEP-04）与统一审批中心

> 所属: docs/atlas/04-flows · 最后核对: 2026-12-28 · 对应代码: apps/admin-api/src/modules/application/app-deployment.service.ts、apps/admin-api/src/modules/approval-center/、apps/admin-api/src/modules/approval-auto-policy/、apps/admin-api/src/modules/approval-escalation/、apps/admin-api/src/modules/approval-delegation/、apps/admin-api/src/modules/approval-im/、apps/admin-api/src/modules/im-warroom/、packages/mcp-server/src/tools/deployment-approval.ts

AutoCodeFlow 的审批链由两条互补层组成：**底层业务审批状态机**（以 DEP-04 应用部署二人审批、Agent 工具调用审批、SOP 发布四眼审批为代表）与**上层统一审批治理体系**（统一收件箱、自动放行策略与熔断、SLA 升级阶梯、审批委托、IM 交互审批卡片）。

## 一、应用部署二人审批（DEP-04）状态机与时序

```text
 提交人            admin-api (app-deployment)                    Executor              审计
   │                        │                                      │                    │
   │ deploy (manual/API Key/ │ application.approvalRequired=true?                    │
   │ MCP deploy_application) │        │                                              │
   │────────────────────────▶│ 是 → 建 status=PENDING + approvalStatus=pending_approval │
   │                        │     + approvalMeta{requestedBy,requestedByName,requestedAt}
   │                        │     （in-flight 唯一部分索引仍占坑，并发部署 409）  │
   │                        │     冻结：不派发（pushDeployToExecutor 只在 approve 里跑）│
   │◀─ 201 {approvalStatus:"pending_approval", ...}（读面脱敏）                     │
   │                        │                                      │                    │
   │  ┌─ 三条出口（均 ADMIN 路由，cancel 由提交人走）────────────────────────────────┐ │
   │  │ ①approve（第二人）      ②reject（第二人）           ③cancel（仅提交人）      │ │
   │  │ approveDeployment      rejectDeployment            cancelDeployment          │ │
   │  │ assertSecondPerson    同左                         requestedBy!==actor.id   │ │
   │  │ 原子认领 UPDATE WHERE approvalStatus='pending_approval' → 并发双审只有首者生效 │ │
   │  │   ↓ APPROVED            ↓ REJECTED + status=FAILED  ↓ CANCELLED + status=FAILED
   │  │ pushDeployToExecutor    从不派发                    从不派发                 │ │
   │  │ （fire-and-forget，PENDING→DEPLOYING→RUNNING/FAILED 语义由推送链独占）        │ │
   │  │ triggerType 覆写为 approval + 审批人（FEAT-20）                       │ │
   │  └─────────审计 deployment.approve/reject/cancel（writeApprovalAudit，fail-open）─┘ │
   │                        │                                      │                    │
   │                        │──POST http://<addr>/api/apps/deploy ─▶（approve 之后才发生）│
```

状态取值：`DeploymentApprovalStatus`（`apps/admin-api/src/modules/application/entities/app-deployment.entity.ts` 枚举）——`pending_approval` / `approved` / `rejected` / `cancelled`；NULL = 非审批路径。待审批行复用 `status=PENDING`（不扩 `DeploymentStatus` 枚举），天然被 in-flight 唯一部分索引挡并发。

### admin-api 部署审批路由（`app-deployment.controller.ts`）

| 方法 | 路径 | 鉴权 | 锚点 |
|---|---|---|---|
| GET | `/api/app-deployments?approvalStatus=pending_approval` | JWT | `app-deployment.controller.ts` 列表查询段 |
| GET | `/api/app-deployments/approvals/pending` | `@Roles(ADMIN)` | `app-deployment.controller.ts` `approvals/pending`（审批收件箱） |
| POST | `/api/app-deployments/:id/approval/approve` | `@Roles(ADMIN)` | `app-deployment.controller.ts` `:id/approval/approve` |
| POST | `/api/app-deployments/:id/approval/reject` | `@Roles(ADMIN)` | `app-deployment.controller.ts` `:id/approval/reject` |
| POST | `/api/app-deployments/:id/approval/cancel` | `@Roles(ADMIN)` | `app-deployment.controller.ts` `:id/approval/cancel`（服务层限定提交人） |

### mcp-server 的 4 个审批工具（`packages/mcp-server/src/tools/deployment-approval.ts`）

| 工具 | 后端调用 | 说明 |
|---|---|---|
| `list_pending_approvals` | `GET /app-deployments/approvals/pending` | 审批队列；行 id 喂给下面三个工具 |
| `approve_deployment` | `POST /app-deployments/:id/approval/approve` | 通过即派发；reason ≤200 字符入审计 |
| `reject_deployment` | `POST /app-deployments/:id/approval/reject` | 拒绝不派发；第二人规则同样适用 |
| `cancel_deployment` | `POST /app-deployments/:id/approval/cancel` | 提交人自助撤回 |

另有入口工具 `deploy_application` / `deploy_app`（`packages/mcp-server/src/tools/deployment-deploy.ts`）：响应 `approvalStatus=pending_approval` 时不派发，直接在 tool 结果里附 note 提示走审批闭环——AI Agent 无需离开会话即可完成「提交 → 另一人审批」。

## 二、统一审批治理体系（跨来源扩展）

除应用部署外，Agent 工具调用、SOP 发布等高风险动作统一汇聚至以下 5 个治理模块：

```text
  多来源待审项（部署 / Agent 工具调用 / SOP 发布 / 权限申请）
       │
       ├──① approval-auto-policy ──► 命中低风险白名单？ ─► 自动放行（受高危安全不变量 + 熔断器保护）
       │                                  └─ 未命中 / 熔断跳闸
       ▼
  ② approval-center（统一审批中心：聚合列表 / 批量处置 / 多签会签 / 策略快照存证）
       │
       ├──③ approval-delegation ──► 有效期内按来源范围代理审批（仍受 SOD_SELF_APPROVAL 第二人约束）
       ├──④ approval-escalation ──► 超 SLA 阈值按阶梯催办 / 升级抄送 / 处置（落 escalation 事件）
       └──⑤ approval-im + im-warroom ─► IM 交互式审批卡片推送 + HMAC 回调 / action_nonce 防重放
```

| 模块 | 后端前缀与核心端点 | 能力与安全边界 | 前端入口 |
|---|---|---|---|
| **统一审批中心**（`approval-center`） | `/api/approval-center/{items,batch-decision,cosign/:approvalKey,cosign/:approvalKey/require,sla-rules}`；`/api/approval-policy-snapshots/{:approvalKey/record,verify,:approvalKey}` | 聚合多来源审批待办，支持批量处置、多签会签（cosign）与每次审批决策时的**策略快照完整性存证与校验**（防事后改规则推翻证据链） | `apps/admin-web/src/pages/approval-center/ApprovalCenterPage.tsx` |
| **自动放行策略与熔断**（`approval-auto-policy`） | `/api/approval-auto-policy/{presets,rules,rules/:id/simulate,rules/:id/reset-breaker}` | 按来源/风险等级/条件声明自动放行规则，支持发布前干跑模拟；内置高危安全不变量（`assertAutoApproveSafetyInvariant`）禁止自动放行不可覆盖红线，且配备自动熔断器，异常超限时跳闸退回人工审批，须管理员显式 `/reset-breaker` 恢复 | `apps/admin-web/src/pages/approval-center/ApprovalAutoPolicyPanel.tsx` |
| **SLA 升级阶梯**（`approval-escalation`） | `/api/approval-escalation/{rules,pending-sla,simulate}` | 按待审时长与优先级配置多级升级阶梯（`ApprovalEscalationTier`），实时暴露待审 SLA 水位与演练模拟，超限时自动触发通知升级并写入 `ApprovalEscalationEvent` 账本 | `apps/admin-web/src/pages/approval-center/ApprovalEscalationPanel.tsx` |
| **审批委托**（`approval-delegation`） | `/api/approval-delegations/{mine,effective,:id,:id/notify}` | 支持请假/值班交接时按时间窗与来源范围将审批权委托给代理人，并支持提醒通知；委托链仍严格服从 `SOD_SELF_APPROVAL=enforce` 职责分离红线，禁止借委托实现变相自批 | `apps/admin-web/src/pages/approval-delegations/ApprovalDelegationsPage.tsx` |
| **IM 交互审批卡片与战情室**（`approval-im` / `im-warroom`） | `/api/approval-im/{cards,callback}`；`/api/im-warroom/{bindings,cards/preview,card-actions}` | 将待审批项推送为 IM 交互卡片并在群内一键回写决定：`approval-im` 回调强制校验 `APPROVAL_IM_CALLBACK_SECRET`（HMAC-SHA256，未配置时 fail-closed 返回 503）及卡片 TTL（`APPROVAL_IM_CARD_TTL_MINUTES`，默认 1440 分钟）；`im-warroom` 默认 `allow_interactive_approvals=false` 安全优先，卡片动作靠 `action_nonce` 唯一索引防重放 | `apps/admin-web/src/pages/approval-im/ApprovalImCardsPanel.tsx`、`apps/admin-web/src/pages/im-warroom/ImWarRoomPanel.tsx` |

## admin-web 侧入口

- 部署审批 API 封装：`apps/admin-web/src/api/applications.ts`（`approve` / `reject` / `cancel` 方法段）；页面：`apps/admin-web/src/pages/AppDeploymentPage.tsx`；测试守卫：`apps/admin-web/src/__tests__/app-deployment-approval.test.tsx`。
- 统一审批中心与子面板：`/approval-center`（含自动放行策略与 SLA 升级子面板）、`/approval-delegations`（我的审批委托）、`/incident-war-room`（IM 战情室绑定与卡片账本），词条按路由分包存放在 `apps/admin-web/src/locales/groups/approvalCenter.{zh,en}.ts`、`approvalIm.{zh,en}.ts` 等。

## 排查入口

| 现象 | 先看哪里 |
|---|---|
| 部署提交后执行器没收到任何请求 | `app_deployments.approvalStatus` 是否 `pending_approval`（冻结是设计行为，非故障） |
| 提交即 409 | 该应用已有 in-flight 行（含挂着的待审批行），`GET /api/app-deployments?approvalStatus=pending_approval` 找到并处置 |
| approve 报 403 | 第二人规则命中：`approvalMeta.requestedBy === 审批人 id`（或 `SOD_SELF_APPROVAL=enforce` 拦截自批）；换人或由提交人 cancel 后重提 |
| approve 报 409 "already decided" | 并发审批，首者已生效——刷新行状态即可 |
| approve 后执行器侧仍无部署 | 行 status 已转 DEPLOYING/FAILED？看 `statusMessage` 与 admin-api 日志 `Approved deploy push failed`（推送链 fire-and-forget） |
| 自动放行策略不再触发 | 检查规则是否处于熔断跳闸态（`POST /api/approval-auto-policy/rules/:id/reset-breaker` 前先查跳闸原因） |
| IM 审批卡片点击回调 503 或被拒 | 核对 `APPROVAL_IM_CALLBACK_SECRET` 是否配置、卡片是否超出 `APPROVAL_IM_CARD_TTL_MINUTES`、`im_warroom_channel_bindings.allow_interactive_approvals` 是否已显式开启，或 `action_nonce` 是否重复提交 |
| 审计缺痕 | audit 是 fail-open：查 admin-api warn 日志 + `audit_logs` 中 `deployment.` / `approval.` 前缀动作 |

## 失败分支与边界

- **409**：应用已有 in-flight 部署（含挂着的待审批行）→ `ConflictException`（`isInFlightUniqueViolation`）。待审批行会一直占坑，须 approve/reject/cancel 三选一释放。
- **第二人规则（SoD）**：`assertSecondPerson` 比较 `approvalMeta.requestedBy === actor.id` → 403；API Key 主体的 `userId` 即属主用户 id（同域可比）；审批委托与 IM 卡片回写均执行同一主体职责分离校验。
- **并发双审批**：原子认领 `UPDATE ... WHERE approvalStatus='pending_approval'`，`affected=0` → 409 "already decided by a concurrent action"。
- **approve 后推送失败**：推送链 fire-and-forget，行转 `status=FAILED`（`PENDING → DEPLOYING → FAILED` 由 `pushDeployToExecutor` 独占）——审批记录不回滚，可重新发起部署。
- **审计 fail-open**：写 `audit_logs` 失败只 warn，不阻断主链。

## 常见改动场景

- **给某应用开/关审批**：`applications.approvalRequired` 字段（`application.service.ts` 更新面）；开关只影响新提交，存量 pending 行仍按原状态机走完。
- **新增审批出口**（如超时自动拒绝）：仿 `cancelDeployment` 的「findPendingApproval → 原子认领 → 终态 + 审计」四段式；切勿绕过原子认领直接 UPDATE。
- **扩展自动放行/升级条件**：先走 `/simulate` 干跑验证命中面，不得放宽 `assertAutoApproveSafetyInvariant` 对高危动作的强制人工红线。
- **MCP 侧加工具**：照 `packages/mcp-server/src/tools/deployment-approval.ts` 模式注册 + [MCP 工具](../05-interfaces/mcp-tools.md)登记。

## 相关文档

- [application 模块](../01-apps/admin-api/modules/application.md) · [app-deployment 实体](../03-data/entities/app-deployment.md) · [application 实体](../03-data/entities/application.md)
- [mcp-server 包](../02-packages/mcp-server.md) · [admin-web README](../01-apps/admin-web/README.md)
- [audit-log 实体](../03-data/entities/audit-log.md) · [安全模型](security-model.md)
