# 数字员工批量授权 v1 · 一次把员工发给一批用户（M4c 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [digital-employee-program.md](digital-employee-program.md) D-31（批量账号/分配）、
> [employee-quota-v2.md](employee-quota-v2.md)（配额与调整口径）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G6）

**管理员此前只能一个一个给用户发员工授权；百人规模要么手工点一百次，要么绕过 UI 直接写库。本轮提供「选一批用户 → 一次提交 → 全成或全不成」的批量授权，带幂等跳过、原子写入、可审计结果，并在真栈浏览器里走通。**

一句话验收：
**①  ADMIN 在员工详情页点「批量授权」→ 勾选 2 个已有用户 → 提交 → 真库多 2 行 active grant；再提交同一批 ⇒ `created=0, skipped=2`，行数不变（幂等）；**
**② 任一 user id 不存在 ⇒ **400 `VALIDATION_FAILED` 且零写入**（不是写一半）；**
**③ 真 `audit_logs` 多一行 `employee.grant.batch_create`，detail 含 employeeId / created / skipped / 用户 id 列表；浏览器旅程第 4 级断言行级副作用。**

零新表、零迁移、零新 npm 依赖；不改 v1/v2 的单个 create/PATCH/verdict 语义。

---

## 1. 现状与缺口（已核实）

| 层 | 已有 | 缺（本程补） |
|---|---|---|
| 授权写面 | `POST /api/employees/:id/grants` 单条创建；DB 部分唯一索引挡重复 active grant；`employee_grant_narrowing_guard` 触发器挡越岗 | 批量端点（原子、幂等、明确报告 created/skipped） |
| 用户目录 | `GET /api/users` ADMIN-only，已有 `search` 过滤；前端 `usersApi.listAll` 可取全量 | 管理端「一次选多个用户」的授权入口 |
| 审计 | `employee.grant.create` 单条审计已登记 | 批量动作 `employee.grant.batch_create`（后端字面量 + audit 文档表 + **前端 audit 标签映射**，v2 踩过漏标签的坑） |
| 验收 | 单条 grant 真 PG e2e 已存在 | 批量的真库原子性/幂等/审计 + 真栈浏览器旅程 |

---

## 2. 冻结契约

### 2.1 切片 A：后端批量端点

**A-1 路由**：`POST /api/employees/:id/grants/batch`，类级 `JwtAuthGuard` + `@Roles(UserRole.ADMIN)`（与 grant controller 其它端点同口径）。

**A-2 DTO `BatchCreateEmployeeGrantDto`**（新增于 `dto/employee-grant.dto.ts`）：
- `userIds: number[]`，长度 1–200，`@IsInt({each:true})`，**去重后**处理；重复 id 只算一次。
- `quota?: EmployeeQuotaDto`（可选，复用 v1 typed quota；跨字段断言复用 `assertQuotaCompatible`）。
- `expiryAt?: string`（ISO，可选）。
- **不做 capabilitySubset**：批量授权发放员工当前岗位能力全集（不收窄）；需要收窄请走单条创建。写进边界。
- 非法输入 ⇒ 400 `VALIDATION_FAILED`（既有码，不新增）。

**A-3 服务 `EmployeeGrantService.batchCreate(employeeId, dto, user)`**：
- 用现有 `dataSource` 事务 + `manager.getRepository(User)` 批量查 user id（**不新增构造器参数**）；任一 id 查不到 ⇒ 400 `VALIDATION_FAILED` 并列出缺失 id，**零写入**。
- 同一事务内拿既有员工级 advisory lock；查该员工现有 active user grant 集合，**已存在的 user id 记为 skipped**（幂等跳过，不报错、不改既有 grant 的 quota/expiry）。
- 只对新 id 插入：字段口径与单条 `create` 一致（`principalKind='user'`、`principalRef=null`、`capabilitySubset=[]` 表示全量、`scopeJson={}`、`deviceBinding=[]`、`status='active'`、`grantedBy=user?.username`）。
- **全成或全不成**：任一 DB 错误（含 `employee_grant_narrowing_guard`、唯一冲突竞态）让整个事务回滚；错误映射沿用单条 create 的 SQLSTATE 判定。
- 返回 `{created:number, skipped:number, createdGrantIds:string[], skippedUserIds:number[]}`。
- 审计 action 字面量 `employee.grant.batch_create`（事务外 best-effort、失败只 warn）；resource `employee`；resourceId = employeeId；detail `{employeeId, created, skipped, userIds: createdUserIds, grantedBy, quota, expiryAt}`（不含凭据、不含用户邮箱/口令）。

**A-4 文档与生成链**：`docs/atlas/01-apps/admin-api/modules/audit.md` employee 行补 `employee.grant.batch_create`（有计数则同步）；按序 `npm run openapi:export` → `npm run gen:api-types` → `npm run gen:api-reference`，新字段若触发 `inject-openapi-en.mjs --check` 补 `scripts/api-i18n/data/openapi-en-map.json`。生成物不手改。**不改 error catalog / status registry / error-i18n**（无新错误码）。

### 2.2 切片 B：前端批量授权入口

**B-1 `api/employees.ts`**：新增 `batchCreateGrants(employeeId, body)`，请求/响应类型从生成 schema 派生，**禁止顶层手写镜像**（web-type-drift）。

**B-2 新增独立组件 `apps/admin-web/src/pages/employee-detail/EmployeeGrantBatchModal.tsx`**（**不要**把逻辑塞进已有 437 行的 `EmployeeGrantsPanel.tsx`，size-caps 函数体上限 300）：
- 用户多选列表：用 `usersApi.listAll`（已有，ADMIN）拿候选，支持 `search` 关键字过滤；表格显示 username / 姓名 / 状态，checkbox 勾选，显示已选数。
- 复用 v2 的 `QuotaFields`（从 `EmployeeGrantCreateModal.tsx` 导出）设置**整批共同配额**，留空=不限。
- 提交前展示确认信息「将向 N 名用户发放 X 的全部岗位能力」，提交调用批量端点；成功后关闭弹窗 + `fetchGrants()` 重拉 + 成功提示含 `created/skipped`。
- 400/500 走既有错误提示，不吞；失败不重拉也不关闭。

**B-3 `EmployeeGrantsPanel.tsx`**：只加一个「批量授权」按钮与弹窗开关（**净增行数 ≤2**，若触 size-caps 须真拆分而不是调基线）。

**B-4 审计标签**（v2 教训，必做）：`pages/audit/index.tsx` 的 `ACTION_LABEL_KEYS` 加 `'employee.grant.batch_create'` 映射；`locales/groups/audit.{zh,en}.ts` 加成对词条。**注意**：该文件基线 maxLines 刚在 v2 重签为 590，+1 行会触棘轮 ⇒ 按同先例由 lead 重签 590→591（回滚 590），写清理由；此例外由 lead 独占执行，B 不碰基线文件。

**B-5 i18n 单元归属**：弹窗文案放 `employeeDetail.{zh,en}`；审计标签放 `audit.{zh,en}`；**不要**把新键放进 shell 单元（本程不经过 `utils/error.ts` 静态图）。成对点号字面量键。

### 2.3 切片 C：真 PG 验收 + 反假绿

新增 `apps/admin-api/test/employee-grant-batch-real-pg.e2e-spec.ts`（独立 schema `gbatch_${RUN}`，沿用现有 grant e2e 的 seed/仅 `*_test` 库约束）：
- C1 两个用户 ⇒ 201 + 真 `employee_grant` 多 2 行（字段逐字断言：principalKind/userId/capabilitySubset/quota/status/grantedBy）。
- C2 同批再提交 ⇒ `created=0, skipped=2`，行数不变（幂等），既有行 quota 不被覆盖。
- C3 含一个不存在 user id ⇒ 400 `VALIDATION_FAILED` + **零新增行**（全成全不成）。
- C4 真审计行：真 `AuditService` 写 `audit_logs`，断言 action=`employee.grant.batch_create` 与 detail 的 created/skipped/userIds。
- **反假绿**：把事务内插入短路成「只返回 created=N 不写库」⇒ C1/C2 必须在 DB 行断言处转红；`cp` 快照逐字还原、`diff -q` 一致、复跑全绿。

### 2.4 切片 D：真栈浏览器 L4（可选但本程要求）

新增 `apps/admin-web/e2e/employee-grant-batch-real-stack.spec.ts` + `playwright.employee-grant-batch.config.ts`（独立端口 API 3111 / web 5178，仿 v2 真栈 config）：
- ADMIN 真 UI 登录 → 员工详情 →「批量授权」→ 勾选 2 个用户 → 提交 → 真 API 回读 grant 行数 +2 → 再提交同批看到 `skipped=2`。
- 双视口 desktop/narrow；截图 ≤6 + evidence JSON；**不启动 LLM/执行器**（本程只到授权写面）。
- 反假绿：把 UI 勾选改为 API 直提交（绕过 UI 选择）⇒ 「弹窗内已选 2 人」断言必须转红；还原后复跑全绿。

---

## 3. 文件边界（写域互斥）

**A**：`dto/employee-grant.dto.ts`、`employee-grant.service.ts`、`employee-grant.controller.ts`、`__tests__/employee-grant.controller.spec.ts`、`docs/atlas/01-apps/admin-api/modules/audit.md`、生成物（openapi.json / api-types.ts / api-reference.md / openapi-en-map.json）。**不得改** v1/v2 的 `employee-quota.util.ts`、`employee-desk.service.ts`、`updateQuota`、前端、e2e spec、`docs/plan/**`、`AGENTS.md`、`Makefile`。

**B**：新增 `src/pages/employee-detail/EmployeeGrantBatchModal.tsx`；改 `src/api/employees.ts`、`EmployeeGrantCreateModal.tsx`（仅导出 `QuotaFields`）、`EmployeeGrantsPanel.tsx`（≤2 行新逻辑）、`pages/audit/index.tsx`、`locales/groups/{employeeDetail,audit}.{zh,en}.ts`、`src/__tests__/{employee-grants-panel,audit-action-labels}.test.tsx`。**不得改** `src/types/generated/**`、`src/locales/generated/**`、`scripts/source-size-baseline.json`（lead 独占）、apps/admin-api/**、e2e/**。

**C**：新增 `apps/admin-api/test/employee-grant-batch-real-pg.e2e-spec.ts` + `artifacts/verification/employee-grant-batch-v1/patch/**`。不改任何 `src/**`（反假绿临时改动须 `diff -q` 还原）。

**D**：新增 `apps/admin-web/e2e/employee-grant-batch-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.employee-grant-batch.config.ts` + `artifacts/verification/employee-grant-batch-v1/browser/**`。不改任何 `src/**` / 别人的 spec。

**公共纪律**：只改自己写域；别人改动不动、不 stage；用户工作区 `AGENTS.md` / `Makefile` 永不 stage；不新增依赖、不新增迁移。

---

## 4. 验证矩阵（AGENTS.md §4.4）

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级（服务/控制器单测）+ 生成链幂等 | 原子/幂等/校验/审计分支单测；`check:audit-doc`、`check:api-reference`、`check:web-type-drift`、`check:size-caps` 绿 |
| B | 第 2 级（组件/页面单测） | 多选→payload→结果提示→重拉；审计标签测试绿（v2 教训）；`lint:i18n`、`i18n-route-units`、`check:web-type-drift` 绿 |
| C | 第 3 级（真 PG） | C1–C4 行级断言 + 真审计；反假绿转红 + 字节还原 |
| D | 第 4 级（真栈浏览器） | 真 UI 勾选 → 真库行变化 → 幂等重提；反假绿转红；截图 + evidence |

**反假绿至少两条**：C 的插入短路；D 的 UI 勾选绕过。

---

## 5. 非目标 / 边界

1. 不做用户账号批量创建/导入（D-31 的账号导入另立切片）；本程只对**已有用户**发授权。
2. 批量授权不收窄能力（`capabilitySubset=[]`），需要收窄走单条创建。
3. 不做审批流；ADMIN 单步直发 + 审计。
4. 不更新既有 grant 的配额/过期时间（幂等跳过即跳过，不静默改写）。
5. 上限 200 用户/批；超过 200 需分次（避免单事务过大）。
6. 浏览器仅 Chromium；无 LLM/执行器证明。

---

## 6. 汇报格式（每切片）

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
