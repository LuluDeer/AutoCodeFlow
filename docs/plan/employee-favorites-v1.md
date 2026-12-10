# 员工收藏与置顶 v1 · 常用员工一键置顶（R353 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [employee-grant-experience-v2.md](employee-grant-experience-v2.md)（目录搜索）、
> [digital-employee-program.md](digital-employee-program.md) Phase 1
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G16）

**员工目录超过一页后，业务用户每天要用的员工被最近活跃/名称排序淹没。本轮补员工收藏：用户可在「发现员工」和「我的员工」星标常用员工；星标在服务端持久化，工位/目录返回 `favorite`，工位排序收藏优先，目录搜索仍可用。个人偏好不是授权，不改变 grant/申请语义。**

一句话验收：
**① 用户在目录星标一个已发布员工 → `PUT /employee-desk/:id/favorite` 幂等成功，刷新后 `favorite=true`；取消星标同理；**
**② `GET /employee-desk` 返回 favorite 且收藏员工排在未收藏前（同组仍按 lastActive/name）；`GET /employee-desk/directory` 返回 favorite；**
**③ 个人收藏跨登录持久化（真 PG 表），不泄露他人收藏、不影响 grantState；**
**④ 真栈浏览器双视口：目录星标 → 我的员工置顶 → 取消星标恢复；反假绿转红。**

---

## 1. 现状

R350 目录有搜索；`listDesk` 按 lastActive/name 排序。无个人收藏表/接口/UI。

---

## 2. 冻结契约

### 2.1 后端

**A-1 迁移 223 `CreateEmployeeFavorite`**（先登记 `docs/PLAN-CLAIMS.md` 时间戳）：
- 新表 `employee_favorite`：`id uuid PK`、`user_id int NOT NULL → users(id) ON DELETE CASCADE`、`employee_id uuid NOT NULL → employee(id) ON DELETE CASCADE`、`created_at timestamptz NOT NULL DEFAULT now()`；`UNIQUE (user_id, employee_id)`；索引 `(user_id, created_at DESC)`。
- 实体 `employee-favorite.entity.ts`；`EmployeeModule` 注册。
- 零回填；down 逆序删索引/表。

**A-2 API**：
- `PUT /api/employee-desk/:employeeId/favorite`（JWT）：员工不存在 404 `EMPLOYEE_NOT_FOUND`；未发布 409 `EMPLOYEE_NOT_PUBLISHED`；INSERT ... ON CONFLICT DO NOTHING 幂等；返回 `{employeeId,favorite:true}`。
- `DELETE /api/employee-desk/:employeeId/favorite`：幂等删除，返回 `{employeeId,favorite:false}`；员工不存在 404（已发布校验同 PUT）。
- `GET /employee-desk` 行加 `favorite:boolean`；排序 `favorite DESC` 优先，再原 `lastActiveAt DESC NULLS LAST, name ASC`。
- `GET /employee-desk/directory` 行加 `favorite:boolean`；排序 `favorite DESC, name ASC`（搜索过滤保持）。
- 收藏查询按 user_id 批量 IN，无 N+1；不改变 `grantState`/`pendingRequestId`/grant 逻辑。
- 文档 rest-api 补 2 条；`docs/PLAN-CLAIMS` R353 claim；生成链二次一致。

### 2.2 前端

- `api/employee-desk.ts`：`favorite` 类型、`favoriteEmployee(id)` / `unfavoriteEmployee(id)`。
- `EmployeeDirectoryDrawer` 行内星标按钮（`employee-directory-favorite`，StarOutlined/StarFilled；点击调 API，成功刷新/更新行，失败 `showApiError`）。
- `WorkbenchEmployeeSection` 我的员工行加星标按钮（`workbench-employee-favorite`）；工位刷新后收藏优先；不改变选择/会话逻辑。
- i18n `workbench.employeeDiscover.favorite/unfavorite/favoriteFail`、`workbench.employees.favorite/unfavorite` 成对。
- 测试：目录星标/取消、工位星标、失败不误改、收藏排序。

### 2.3 真 PG（第 3 级）

新增 `apps/admin-api/test/employee-favorites-real-pg.e2e-spec.ts`（独立 schema `efav_${RUN}`，迁移 209/210/211/215/222/223）：
- C1 星标已发布员工 → 表 1 行、GET desk/directory favorite=true；重复 PUT 幂等仍 1 行；DELETE 后 0 行/false。
- C2 两用户各自收藏同一员工互不影响；A 收藏 B 不收藏；GET 各自 favorite 正确。
- C3 工位排序收藏优先（构造两个已授权员工，收藏第二个 → 第二个在前）；目录排序同样。
- C4 未发布 409、不存在 404、未登录 401；失败零写入。
- 反假绿：① favorite 只改内存不写表 ⇒ C1 表行红；② 排序不加 favorite ⇒ C3 顺序红；逐字还原 + sha256 一致后复跑。

### 2.4 真栈浏览器 L4

新增 `apps/admin-web/e2e/employee-favorites-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.employee-favorites.config.ts`（API 3120 / web 5187，真 dist+PG/Redis+Chromium）：
- 用户 A 登录 → 发现员工 → 星标员工 → 星标态可见；我的员工区出现/置顶；取消星标恢复；双视口截图 ≤6 + evidence JSON；反假绿把星标 UI 改只本地 state 不调 API → 刷新后状态回退断言红，还原后 2 passed。

---

## 3. 文件边界

**A（后端）**：新增 `apps/admin-api/src/migrations/1790000000223-CreateEmployeeFavorite.ts`、`src/modules/employee/entities/employee-favorite.entity.ts`、`dto/employee-favorite.dto.ts`（如需）、改 `employee-desk.service.ts`、`employee-desk.controller.ts`、`employee.module.ts`、`__tests__/employee-desk.service.spec.ts`/`employee-desk.controller.spec.ts`、`docs/atlas/01-apps/admin-api/README.md`/`docs/atlas/06-infra/deployment-and-ci.md`、`docs/atlas/05-interfaces/rest-api.md`、`docs/PLAN-CLAIMS.md`、生成物。**不得改**前端源码、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、size 基线。

**B（前端）**：`apps/admin-web/src/api/employee-desk.ts`、`EmployeeDirectoryDrawer.tsx`、`WorkbenchEmployeeSection.tsx`、`locales/groups/workbench.{zh,en}.ts`、`__tests__/employee-directory.test.tsx`、`__tests__/workbench-employee-desk.test.tsx`。**不得改**生成物、e2e、`apps/admin-api/**`。

**C（真 PG）**：新增 `apps/admin-api/test/employee-favorites-real-pg.e2e-spec.ts` + `artifacts/verification/employee-favorites-v1/patch/**`；不改 `src/**`。

**D（浏览器）**：新增 `apps/admin-web/e2e/employee-favorites-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.employee-favorites.config.ts` + `artifacts/verification/employee-favorites-v1/browser/**`；不改 `src/**`。

**公共纪律**：只改自己写域；不 stage；用户工作区文件永不 stage；不新增依赖。

---

## 4. 验证矩阵

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级单测 + 迁移/生成链 | 收藏幂等/排序/隔离/404/409；`check:migrations`、`check:api-reference`、`check:size-caps` 绿 |
| B | 第 2 级组件单测 | 目录/工位星标、失败、排序 |
| C | 第 3 级真 PG | C1–C4 + 反假绿 |
| D | 第 4 级真栈 | 星标/置顶/取消 + 双视口 + 反假绿 |

---

## 5. 非目标

1. 收藏不是授权：不改变 grant/申请/可见性；未授权员工可在目录收藏，但不进工位。
2. 不做收藏分组/排序拖拽/跨用户共享。
3. 不做目录标签/高级筛选。
4. 仅 Chromium；D 不证明真实 LLM 会话。

---

## 6. 汇报格式

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
