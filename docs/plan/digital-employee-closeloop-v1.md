# 数字员工闭环 Wave 63 契约 v1（对话→委派→交付、员工的一天、一句话雇员工）

> 状态：Wave 63 冻结合同 · 2026-12-29 · 只借 R16 / R11 的结构思路，独立命名重写；不出现参考库真名/owner/仓库地址。
> 下一可用迁移时间戳：`1790000000462`。

## 0. 三条用户路径与非目标

- A 对话→委派→交付→回流：群聊/单聊里把消息转成 pending 委派 → 接收员工受理 → 交付（工作项/产物）→ 交付卡片回推原会话并 @ 发起人；同一来源消息可重复发起但提示已存在。
- B 员工的一天：一页聚合某员工的在岗/值守、在办工作项、待我审批、最近交付、能力健康、今日成本，并提供开会话/派活/查看详情快捷入口。
- C 一句话雇员工：自然语言岗位描述 → AI 生成员工草稿卡（岗位名/人格/能力集/触发/授权清单/风险提示）→ 人确认后一键创建 draft 员工 + draft 版本 + 授权申请。
- 非目标：自动受理委派（pending→accept 闸不变）、自动发布员工、跨租户、移动端、真实 LLM 依赖（无模型时确定性回退）。

## 1. A 切片 · 交付回流（模块 `apps/admin-api/src/modules/employee-delivery/`）

### 1.1 迁移 `1790000000462-AddEmployeeDeliveryReplies.ts`
- `employee_delivery_replies`：`id uuid pk`、`delegation_id uuid`、`work_item_id uuid null`、`source_kind varchar(16)`（`chat_group` | `employee_session`）、`source_ref varchar(120)`（群 id / 会话 id）、`source_member_key varchar(120) null`（发起人 member_key，回推 @ 用）、`requested_by_user_id int null`、`reply_message_id uuid null`（回写到群时的消息 id）、`delivery_status varchar(16)`（`delivered` | `returned`）、`title varchar(200)`、`summary text null`、`deliverable_ids jsonb default '[]'`、`created_at`、`updated_at`。
- UNIQUE `(delegation_id, source_kind, source_ref)` 命名 `uq_employee_delivery_replies_source`，保证「同一委派在同一来源只回推一次」。
- up/down 对称、`IF [NOT] EXISTS`、所有索引/约束显式命名。

### 1.2 端点（`@Controller('employee-deliveries')`，JWT + `@Roles(ADMIN, USER)`）
1. `GET /` 查询参数 `delegationId?` `sourceKind?` `sourceRef?` `limit?`(≤50) → `{ items: DeliveryReply[] }`。
2. `POST /` body `{ delegationId, sourceKind, sourceRef, sourceMemberKey?, summary?, deliverableIds? }` → 201 `{ reply, messageId: string|null, duplicated: boolean }`：委派必须存在且可见且 `status=completed`；写 `employee_delivery_replies`；若 `sourceKind=chat_group` 则在群里插入一条 system 消息（`mode=notice`，**不进唤醒集**，正文含 @ 发起人、标题、摘要、产物数），把消息 id 回填；`duplicated=true` 时不重复插入群消息。审计 `employee_delivery.reply`。

### 1.3 自动触发（不新增定时器）
- `DelegationService.complete` 收尾后调用 `EmployeeDeliveryService.autoReplyForDelegation(delegationId)`（`@Optional()` 注入避免环）——仅当存在 `source_kind/source_ref`（由 A 切片的 `propose` 扩展写入 `structuredContext.deliverySource`）时生成回推；失败 fail-open 记日志，不影响 complete 结果。

## 2. B 切片 · 员工的一天（`GET /api/employee-desk/:employeeId/day`）

- 放在既有 `employee-desk` 控制器（`employee-desk-day.service.ts` 新增，端点加在 controller 末尾），响应 `EmployeeDayDto`：
  - `employee: { id, name, title, status, grade, projectId }`
  - `presence: { onDuty: boolean, shifts: ShiftSummary[], nextShiftAt: string|null }`（读 `presence` / `employee-duty` 现有查询，缺失降级 `onDuty=false, shifts=[]`）
  - `workItems: { open: number, dueSoon: number, overdue: number, recent: WorkItemSummary[] }`（≤5 条）
  - `approvals: { pending: number, recent: ApprovalSummary[] }`（≤5 条；无 `approval-center` 读权限的用户返回 0/空）
  - `deliveries: DeliverySummary[]`（≤5 条，来自切片 A 的 `employee_delivery_replies` + `artifacts/hub?source=employee_deliverable`）
  - `capabilityHealth: { total: number, ready: number, missingGrants: string[], missingCredentials: string[] }`（复用能力集与授权查询；缺数据降级为 `total=0, ready=0`）
  - `cost: { todayUsd: number|null, monthUsd: number|null }`（`employee-usage` 现有查询；不可得为 null）
  - `quickActions: { startSession: boolean, proposeDelegation: boolean }`（按当前用户对该员工的 grant 与员工状态计算）
- 一次请求返回全部区块；任一区块读失败**只降级该区块并置 `degraded: ['cost']`**，不整页 500。
- 权限：与 `GET /api/employee-desk` 同口径（可见性按 grant / ADMIN），不可见员工 404。

## 3. C 切片 · 一句话雇员工（模块 `apps/admin-api/src/modules/employee-onboarding/`）

### 3.1 端点（`@Controller('employee-onboarding')`，JWT + `@Roles(ADMIN, USER)`）
1. `POST /draft` body `{ description: string(≤2000), projectId?: uuid }` → 200 `EmployeeOnboardingDraftDto`：`{ draftId, name, title, personaPrompt, capabilitySet: string[]（必须是已存在 Capability.key）, triggerConfig, memoryPolicy, approvalPolicy, grantRequests: [{capabilityKey, reason}], risks: string[], source: 'ai'|'heuristic' }`。AI 不可用/超时/输出非法 → 确定性启发式兜底（`source='heuristic'`），永不 500。
2. `POST /draft/:draftId/apply` body `{ confirmName?, acceptCapabilityKeys?: string[] }` → 201 `{ employeeId, versionId, pendingGrants: string[] }`：创建 draft 员工（`EmployeeService.create`）+ draft 版本（`EmployeeVersionService.createDraft`）；`acceptCapabilityKeys` 与草稿能力集取交集，能力 key 必须存在（未知 key 400 且零写入）。**不发布、不写 employee_grant_requests、不授全权**：`pendingGrants` 返回发布后仍需用户逐项申请的授权 key（`EmployeeGrantRequestService.create` 要求员工已发布，草稿阶段不可用）。审计 `employee_onboarding.apply`。
- `draftId` 为服务端签名令牌（HMAC-SHA256，密钥来自既有 config，载荷即草稿内容 + 过期时间 ≤30 分钟），无状态、不落表；篡改/过期 400。
- 能力清单来源：`Capability` 表已发布 key 集合（上限 200 个候选进 prompt，避免爆 token）。

## 4. 前端（admin-web）
- A：群聊消息操作区新增「交付回推」状态 chip；`/employee-delegations` 详情抽屉新增「来源会话」跳转与「已回推」标记。
- B：新页面 `/employee-desk/:employeeId/day`（gate 单元沿用 `employeeDesk`），卡片化区块 + 降级标记 + 快捷按钮。
- C：`/employees` 列表页顶部「一句话雇员工」抽屉（描述输入 → 草稿卡编辑 → 确认创建 → 结果跳转）。
- 语言包：新建 `locales/groups/employeeDay.*` 与 `employeeOnboarding.*`；shell/workbench 词条按需追加；i18n 单元表更新。

## 5. 文件边界（并行切片互不重叠）
- S1 `apps/admin-api/src/modules/employee-delivery/**` + 迁移 462 + `delegation.service.ts` 的 `complete` 尾部可选调用 + `employee-delegation.module.ts` 的 exports。
- S2 `apps/admin-api/src/modules/employee/employee-desk-day.service.ts` + `dto/employee-day.dto.ts` + `employee-desk.controller.ts` 追加端点 + `employee.module.ts` provider 行 + 单测。
- S3 `apps/admin-api/src/modules/employee-onboarding/**` + `app.module.ts` 登记 + 单测。
- S4 `apps/admin-web/src/pages/employee-day/**`、`apps/admin-web/src/api/employeeDay.ts`、`pages/employees/OnboardDrawer*`、`api/employeeOnboarding.ts` + 各自语言包与测试（`router.tsx`、`route-registry.ts`、`buildShellMenu.tsx`、`locales/zh.ts|en.ts`、`i18n/units.generated.ts` 由 lead 统一收口）。

## 6. 验收口径
- 每切片：`tsc --noEmit` 0 错；新增单测覆盖正常路径 + 降级路径 + fail-closed 路径；`check-module-cycles` 环数不增（基线 1）。
- 集成（lead）：admin-api 定向 Jest 全绿、admin-web tsc/vitest/build、`lint:i18n`、`check-web-type-drift`、`make ui-audit FAIL_ON=err`、ref-leak 新增 0；登记 PLAN-CLAIMS 462、audit.md 新动作、rest-api 地图、handoff。

## 7. 明确不做
- 不自动受理委派、不自动发布员工、不自动授予能力；不引入新外部依赖；不新增定时器；不改既有状态机语义。
