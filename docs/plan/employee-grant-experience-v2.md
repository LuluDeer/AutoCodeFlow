# 员工授权体验 v2 · 目录搜索 + 批量审批（R350 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [employee-grant-request-v1.md](employee-grant-request-v1.md)（R347 申请闭环）、
> [digital-employee-program.md](digital-employee-program.md) Phase 1 M9
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G13）

**R347 的申请闭环已经可用，但真实员工目录超过 20/页后很难找到目标；ADMIN 面对多条 pending 只能一条一条批准/拒绝。本轮补员工授权体验 v2：**

1. **目录搜索**：工作台「发现员工」抽屉增加搜索框，按员工名/岗位过滤；后端 `GET /employee-desk/directory?q=` 返回过滤后的分页与总数。
2. **批量审批**：ADMIN 授权申请抽屉支持多选 pending 行，一次批准/拒绝 1..50 条；结果明确区分成功/失败（可部分成功），失败项保留并给出错误码，不静默吞。
3. **真实验收**：真 PG 验证搜索过滤 + 批量审批部分成功语义 + 真审计；真栈浏览器验证用户搜索、ADMIN 多选批量批准后用户工作台可见。

一句话验收：
**① 用户在「发现员工」搜索员工名/岗位，列表只剩匹配项；清空搜索恢复全量；**
**② ADMIN 勾选 2 条 pending → 批量批准 → 2 条都 approved、生成 2 条 active grant、申请人工作台出现 2 个员工；若其中 1 条已被处理，响应 `succeeded=1/failed=1`，已处理者不重复建 grant、失败项保留 pending/原状态；**
**③ 真 `audit_logs` 对每个成功批准都有 `employee.grant.request.approve`，批量动作不新增口令/敏感字段；**
**④ 双视口浏览器走通用户搜索 + ADMIN 多选批量批准；反假绿转红。**

零迁移、零新依赖；批量审批语义为**逐条独立事务、可部分成功**，响应逐条回报；不伪装成全批原子。

---

## 1. 现状与缺口（已核实）

| 项 | 现状 | 缺 |
|---|---|---|
| 目录 | R347 `GET /employee-desk/directory` 分页 20/100，无 `q` | 名字/岗位搜索；前端无搜索框 |
| 管理审批 | R347 单条 approve/reject | 无多选/批量端点；ADMIN 只能逐条点 |
| 批量授权 | R343 员工授权批量 create/revoke 先例 | 申请审批没有对应批量动作 |
| 验收 | R347 C/D 单条 | 搜索 + 批量部分成功 + 真栈多选 |

---

## 2. 冻结契约

### 2.1 切片 A：后端

**A-1 搜索**：
- `EmployeeDirectoryQueryDto` 增加 `q?: string`：`@IsOptional @IsString @MaxLength(100)`；服务层 trim，空串等价无过滤；对 `employee.name` / `employee.title` 做大小写不敏感子串匹配（`toLowerCase().includes`，内存过滤在已发布员工集合上；分页在过滤后计算，`total` 为过滤后总数）。
- 不改变 R347 的 `grantState` / `pendingRequestId` 语义与排序（仍按 name localeCompare）。

**A-2 批量审批端点**（`EmployeeGrantRequestController`，ADMIN-only）：
- `POST /api/employee-grant-requests/batch-approve` body `{ ids: string[]（1..50，@ArrayUnique，uuid shape）, note?: string ≤500 }`；响应 `{ requested:number; succeeded: Array<{id,status:"approved",grantId:string}>; failed: Array<{id,errorCode:string}> }`。
- `POST /api/employee-grant-requests/batch-reject` 同形，`succeeded` 行 `{id,status:"rejected"}`（无 grantId），失败同形。
- 服务 `approveMany/rejectMany`：按 ids 顺序逐条调用既有 `approve/reject`（每条自己的事务/锁/审计）；捕获 `AppError` 只记录 `errorCode`，继续处理后续；非 AppError 向上抛（不吞系统错误）。重复 id 由 DTO 拒绝；空/超 50 由 DTO 400 `VALIDATION_FAILED`。
- **部分成功语义**：调用前不预检整体；已成功项真实落库；失败项状态不变、不产生 grant/审计（若有失败发生在审批事务内，事务已回滚）。响应顺序与请求 ids 一致。
- 批量动作不额外写 batch 级审计，沿用每条 approve/reject 的既有审计（契约明确：`employee.grant.request.approve/reject` 每成功一条一行）。
- DTO：`EmployeeGrantRequestBatchDecisionDto`、`EmployeeGrantRequestBatchResultDto`、`EmployeeGrantRequestBatchSuccessDto`、`EmployeeGrantRequestBatchFailureDto`；OpenAPI 生成链。

**A-3 文档**：`docs/atlas/05-interfaces/rest-api.md` 补 2 条路由；audit.md 不变（无新 action）；`docs/PLAN-CLAIMS.md` R350 claim 行（无迁移）。生成链 `openapi:export → gen:api-types → gen:api-reference` 二次 sha256 一致；`check:api-reference` 321 路径（实际以脚本为准）。

### 2.2 切片 B：用户端目录搜索

- `api/employee-desk.ts`：`fetchEmployeeDirectory({page,pageSize,q})`；q 透传。
- `EmployeeDirectoryDrawer`：抽屉顶部 `Input.Search`（`data-testid="employee-directory-search"`，placeholder「搜索员工姓名/岗位」）；输入回车或搜索按钮触发 `q`；清空恢复；加载/空态区分「无匹配员工」与「暂无已发布员工」；不改变申请流程。
- i18n `workbench.employeeDiscover.searchPlaceholder` / `searchEmpty` 等成对。
- 单测：q 透传、搜索后清空、空匹配文案、申请仍正常。

### 2.3 切片 C：管理端批量审批

- `api/employeeGrantRequests.ts`：批量类型从生成 schema 派生；`batchApproveGrantRequests(ids, note?)` / `batchRejectGrantRequests`。
- `EmployeeGrantRequestsDrawer`：pending 列表加 `rowSelection`（仅 pending 可选，`getCheckboxProps` 禁用非 pending）；toolbar 显示「已选 N 条」+「批量批准」「批量拒绝」按钮，打开确认弹窗（复用单条 note 输入，message 明确「将处理 N 条，失败项会保留」）；提交后 toast `成功 X / 失败 Y`，失败列表/错误码展示（至少 toast description），刷新列表+summary，清空选择；加载/失败不关闭。
- 单测：多选只允许 pending、批量批准/拒绝 payload、部分成功 toast、刷新、失败不关。
- i18n `empList.grantRequests.batch.*` 成对。

### 2.4 切片 D：真 PG（第 3 级）

新增 `apps/admin-api/test/employee-grant-request-batch-decision-real-pg.e2e-spec.ts`（独立 schema `egbd_${RUN}`，真 Nest/TypeORM/HTTP/AuditService，迁移 209/210/211/215/217/222）：
- D1 目录搜索：创建 3 个已发布员工（研发/财务/运营），`q=研` 只返回研发；`q=财务` 只返回财务；`q=` 返回 3；total 正确；无匹配返回 0。
- D2 批量批准成功：2 条 pending → batch-approve → requested=2/succeeded=2/failed=[]；真 grant 2 行 active；2 条 request approved；2 条 approve 审计；用户 desk 出现 2 员工。
- D3 部分成功：3 条 pending，其中 1 条先人工 approve，再 batch-approve 全部 3 → succeeded=2/failed=1（失败码 `EMPLOYEE_GRANT_REQUEST_NOT_PENDING`）；先处理的那条 grant 行数不变；其余 2 条各 1 个 grant；审计 2 条对应成功项。
- D4 批量拒绝：2 条 pending → batch-reject → succeeded=2/failed=[]；无 grant、2 条 reject 审计。
- D5 保护：空 ids / 51 ids / 重复 id / 非法 uuid ⇒ 400 `VALIDATION_FAILED`；非 ADMIN 403；不存在的 id 在批次中为 failed=`EMPLOYEE_GRANT_REQUEST_NOT_FOUND`，其它项继续成功。
- 反假绿至少两条：① 批量 approve 不调用单条 approve（短路返回成功）⇒ D2 grant 行断言红；② 部分成功把 failed 项也计为 succeeded ⇒ D3 状态/计数断言红；`cp` 逐字还原 + `diff -q` 0 + sha256 一致后复跑。

### 2.5 切片 E：真栈浏览器 L4

新增 `apps/admin-web/e2e/employee-grant-request-batch-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.employee-grant-request-batch.config.ts`（API 3117 / web 5184，真 dist + 真 PG/Redis + Chromium，双视口）：
- E1 用户 A 在工作台发现员工抽屉搜索「研发」→ 只显示研发员工；清空恢复；截图。
- E2 A 对两个员工提交申请（真 UI）；ADMIN 打开授权申请抽屉，勾选 2 条 pending →「批量批准」→ 确认 note → toast 成功 2；列表 pending 消失；截图。
- E3 A 刷新工作台「我的员工」出现 2 个员工；真 DB 2 条 grant active；真 audit 2 条 approve；截图。
- E4 批量拒绝（可选，若时间允许）：另一条申请 ADMIN 多选批量拒绝 → A 的申请记录 rejected；无 grant。
- 双视口 desktop/narrow；截图 ≤6 + evidence JSON；反假绿：把 E2 的批量批准 UI 改为单条调用或不勾选 →「成功 2/列表 pending 清空」断言转红，还原后 2 passed。

---

## 3. 文件边界（写域互斥）

**A（后端）**：`apps/admin-api/src/modules/employee/employee-desk.service.ts`、`employee-desk.controller.ts`、`employee-grant-request.service.ts`、`employee-grant-request.controller.ts`、`dto/employee-grant-request.dto.ts`、`__tests__/{employee-desk.service,employee-grant-request.service,employee-grant-request.controller}.spec.ts`、`docs/atlas/05-interfaces/rest-api.md`、`docs/PLAN-CLAIMS.md`、生成物（openapi/api-types/api-reference）。**不得改**前端源码、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、`scripts/source-size-baseline.json`、迁移。

**B（用户端）**：`apps/admin-web/src/api/employee-desk.ts`、`components/workbench/EmployeeDirectoryDrawer.tsx`、`locales/groups/workbench.{zh,en}.ts`、`__tests__/employee-directory.test.tsx`。**不得改**管理端、生成物、e2e、`apps/admin-api/**`。

**C（管理端）**：`apps/admin-web/src/api/employeeGrantRequests.ts`、`components/employee-list/EmployeeGrantRequestsDrawer.tsx`、`locales/groups/employeeList.{zh,en}.ts`、`__tests__/employee-list-grant-requests.test.tsx`。**不得改**用户端、生成物、e2e、`apps/admin-api/**`。

**D（真 PG）**：新增 `apps/admin-api/test/employee-grant-request-batch-decision-real-pg.e2e-spec.ts` + `artifacts/verification/employee-grant-request-batch-v1/patch/**`；不改 `src/**`。

**E（浏览器）**：新增 `apps/admin-web/e2e/employee-grant-request-batch-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.employee-grant-request-batch.config.ts` + `artifacts/verification/employee-grant-request-batch-v1/browser/**`；不改 `src/**`。

**公共纪律**：只改自己写域；别人改动不动、不 stage；用户工作区 `AGENTS.md` / `Makefile` 永不 stage；不新增依赖/迁移。

---

## 4. 验证矩阵（AGENTS.md §4.4）

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级（服务/控制器单测）+ 生成链 | q 过滤、批量部分成功/失败码/审计、部分 DTO 校验；`check:api-reference`、`check:size-caps` 绿 |
| B | 第 2 级（组件单测） | 搜索 q 透传/清空/空态/申请不回退 |
| C | 第 2 级（组件单测） | 多选仅 pending、批量 payload、部分成功/失败、刷新 |
| D | 第 3 级（真 PG） | D1–D5 行级断言 + 真 audit；反假绿两条转红 + 字节还原 |
| E | 第 4 级（真栈浏览器） | 用户搜索 + ADMIN 多选批量批准 + 用户可见；双视口；反假绿 |

---

## 5. 非目标 / 边界

1. 不做跨页全选、不做批量审批的回滚/撤销、不做审批流多级会签、不做通知/SLA。
2. 批量审批明确是**逐条独立事务**：部分成功合法；失败项保留原状态，调用方按 `failed[].errorCode` 决定重试。
3. 不做员工目录高级筛选（能力/项目/标签）；只做 name/title 子串搜索。
4. 不做真实 LLM/执行器会话；仅 Chromium；D5/E4 可选按时间取舍。

---

## 6. 汇报格式（每切片）

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
