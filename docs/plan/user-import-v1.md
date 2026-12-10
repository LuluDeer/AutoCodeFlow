# 用户批量导入 v1 · CSV 一次建一批账号，初始口令一次性交付（M10 切片任务书）

> 状态：契约冻结（2026-12-10）· 目标分支 `develop` · 上游：
> [digital-employee-program.md](digital-employee-program.md) D-31（账号分配支持批量导入）、
> [employee-grant-request-v1.md](employee-grant-request-v1.md)（先有账号才能申请员工）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G11）

**D-31 要求账号可批量导入（企微/钉钉/LDAP/CSV），当前管理员只能一次一个 `POST /users`；百人规模手工建号与后续批量授权脱节。本轮先做 CSV v1：管理员上传 `username,email` 两列（≤50 行），后端生成每个账号的 16 位强初始口令、同事务创建全部用户（任一冲突/失败整批回滚），响应一次性返回初始口令表；前端提供模板下载、文件解析、预览、导入与初始口令 CSV 下载；写 `user.import` 审计（绝不落口令）。零迁移、零新依赖。**

一句话验收：
**① 管理员在用户管理页点「批量导入」→ 上传/粘贴 2 行 CSV → 预览 2 行 → 导入 → 真库新增 2 个 active user，响应含 2 个 16 位初始口令；**
**② 同批含已存在用户名或邮箱 → 409 `USER_IMPORT_CONFLICT`，**零新增**；同批内部重复 username/email → 400/409 且零新增；超过 50 行 → 400 `VALIDATION_FAILED`；**
**③ 真 `audit_logs` 一行 `user.import`，detail 含 count/userIds/usernames，**不含任何口令**；**
**④ 用返回的初始口令可以真实登录刚导入的用户；浏览器第 4 级走通「上传 CSV → 预览 → 导入 → 下载初始口令」。**

零新表、零迁移、零新 npm 依赖；所有导入账号角色固定 `user`（ADMIN 仍需手工建/单独治理）。

---

## 1. 现状与缺口（已核实）

| 层 | 已有 | 缺（本程补） |
|---|---|---|
| 用户创建 | `POST /users` 单个，`CreateUserDto` 强密码校验 + bcrypt(12) + 唯一冲突归因 | 无 CSV/批量入口；无初始口令一次性交付 |
| 用户目录 | `GET /users` 分页/搜索 | 无法批量看到导入结果与初始口令 |
| 审计 | `user.create` 单条 | 无 `user.import` 批次级审计（不得记口令） |
| 前端 | 新建用户弹窗 | 无 CSV 模板/解析/预览/导入/结果下载 |
| 验收 | 用户单测 | 真库批量原子性/冲突回滚/初始口令登录 + 真栈浏览器 |

---

## 2. 冻结契约

### 2.1 切片 A：后端导入端点

**A-1 DTO**（新增 `dto/import-users.dto.ts`）：
- `ImportUserRowDto { username: string（3..128）; email: string（@IsEmail） }`。
- `ImportUsersDto { users: ImportUserRowDto[] }`：`@IsArray` + `@ArrayMinSize(1)` + `@ArrayMaxSize(50)` + `@ValidateNested({each:true})` + `@Type(() => ImportUserRowDto)`。
- `ImportedUserDto { id:number; username:string; email:string; initialPassword:string }`；`ImportUsersResponseDto { count:number; users: ImportedUserDto[] }`。

**A-2 `UserImportService.importUsers(rows, actor)`**（UsersModule provider）：
- 清洗：trim username/email；同批内 `username` 或 `email` 重复 ⇒ 409 `USER_IMPORT_CONFLICT`（params 列出重复值）；不允许空/非法（DTO 先守）。
- 存在性预检：一次 `find` 查 `username IN` / `email IN`；任一已存在 ⇒ 409 `USER_IMPORT_CONFLICT`，params `{usernames, emails}`；**零写入**。
- 为每行生成 16 位强初始口令：至少 1 大写、1 小写、1 数字、1 符号（`!@#$%^&*` 中随机），其余随机；使用 `node:crypto.randomInt`（不用 Math.random），保证每个都通过现有 `validatePasswordStrength`。
- 在同一个 `dataSource.transaction` 内逐行 `bcrypt.hash(password, 12)` + `manager.getRepository(User).insert`（角色固定 `user`、isActive true、loginFailCount 0 等默认）；任何一行 23505/其它错误 ⇒ 整批回滚，23505 翻译为 409 `USER_IMPORT_CONFLICT`。
- 事务提交后 best-effort 审计 `user.import`：`resource:"user"`、resourceId 可为 `null`/`"batch"`（按现有 AuditService payload 兼容），detail `{count, userIds:number[], usernames:string[]}`；**绝不含 initialPassword/password/hash**；失败只 warn。
- 响应只含本轮新建用户与初始口令；口令只出现在该响应，不落库明文、不写日志。

**A-3 路由**：`POST /api/users/import`，ADMIN-only（`RolesGuard` + `@Roles(ADMIN)`），`@Header("Cache-Control","no-store")`；路由必须放在 `@Post(":id/offboard")` 之前（静态段优先不影响，但显式置前）。
- 新增错误码 `USER_IMPORT_CONFLICT`（409，zh/en）；`error-i18n` 生成链。

**A-4 文档/生成链**：`docs/atlas/01-apps/admin-api/modules/audit.md` user 域补 `user.import`、头部计数按脚本；`docs/atlas/05-interfaces/rest-api.md` 用户节补 `POST /users/import`；`docs/PLAN-CLAIMS.md` R348 claim 行（无迁移，不占时间戳）。按序 `gen:error-i18n → openapi:export → gen:api-types → gen:api-reference`，二次运行逐字节一致；需要时补 `openapi-en-map.json`。

**A-5 单测**：批量成功（2 行/角色 user/密码 16 位且满足四类字符）、同批重复、DB 已存在（用户名/邮箱）、23505 回滚、超 50 行 400、审计 detail 无口令、审计失败不影响导入。

### 2.2 切片 B：前端导入向导

**B-1 `api/users.ts`**：类型从生成 schema 派生（`ImportUserRowDto` / `ImportUsersDto` / `ImportUsersResponseDto`）；`usersApi.import(rows)`。

**B-2 新 `UserImportModal.tsx`**（独立组件，`UserManagementPage` 只加 1 个入口按钮）：
- 入口「批量导入」（PageHeader.extra，放在新建用户旁；若列宽/结构紧张可放次要按钮）。
- 弹窗步骤：① 上传 CSV（`input[type=file]` accept .csv）或粘贴文本；解析 `username,email` 两列（支持 BOM、CRLF、跳过空行/表头；报告行号错误：列数不是 2 / 重复 / 超 50）；② 预览表格（行号/用户名/邮箱/错误）；③ 提交「导入 N 个用户」；成功后展示结果表（用户名/邮箱/初始口令）+「下载初始口令 CSV」+「完成」；失败 `showApiError` 不关闭，保留输入。
- 不把口令写入 localStorage/URL；关闭后清空内存中的口令。
- 初始口令 CSV 转义：单元格中文表头 `用户名,邮箱,初始口令`，对 `,`/`"`/换行做双引号转义；口令不经过日志。
- 模板下载 `username,email\n`（带 BOM 可选）。
- i18n `users.import.*` 成对（trigger/title/step1/step2/step3/template/downloadTemplate/fileHint/pasteLabel/parseError/rowError/tooMany/preview/username/email/import/importing/importDone/downloadCredentials/done/fail/conflict/overwriteHint?）。
- 测试：CSV 解析（BOM/CRLF/表头/空行/坏列/超 50/重复）、预览、成功结果/下载、失败不关。

**B-3 `UserManagementPage`**：导入成功后 `queryClient.invalidateQueries({queryKey:['users']})`；不改变现有新建/编辑/重置密码/禁用/删除/离职行为。

### 2.3 切片 C：真 PG 验收（第 3 级）

新增 `apps/admin-api/test/user-import-real-pg.e2e-spec.ts`（独立 schema `uimp_${RUN}`，真 Nest + 真 TypeORM + 真 HTTP + 真 `AuditService`，真实 users 表迁移 `InitialSchema` + `1790000000017` + 必要用户列迁移）：
- C1 两行导入 ⇒ 201 `count=2`，响应 2 个不同 16 位口令；真 users 2 行 `role=user/isActive=true`，密码为 bcrypt 哈希（≠明文）；用返回口令真实 `POST /auth/login` 两账号均成功。
- C2 同批重复 username / 重复 email ⇒ 409 `USER_IMPORT_CONFLICT`，零新增；已存在 username/email ⇒ 409，零新增。
- C3 `users=[]` / 51 行 / 非 email ⇒ 400 `VALIDATION_FAILED`，零新增。
- C4 真 `audit_logs` 一行 `user.import`，detail 含 `count/userIds/usernames`，JSON 字符串不含任何 `initialPassword`/明文口令；`resource=user`。
- C5 回滚：构造一行会在插入时触发 23505（同批并发/预检后插入冲突可用 DB 触发器或 mock？以真实唯一索引制造）⇒ 201 失败整批零新增（若难构造，可用同批重复已在 C2 覆盖；C5 可作为可选）。
- 反假绿两条：① 把事务内 insert 短路成只返回结果 ⇒ C1 DB 行断言红；② 把审计 detail 加上 `initialPassword` ⇒ C4 红；`cp` 逐字还原 + `diff -q` 0 + sha256 一致后复跑全绿。
- 产物 `artifacts/verification/user-import-v1/patch/`。

### 2.4 切片 D：真栈浏览器 L4

新增 `apps/admin-web/e2e/user-import-real-stack.spec.ts` + `apps/admin-web/scripts/playwright.user-import.config.ts`（API 3116 / web 5183，真 `dist/main` + 真 PG/Redis + 真 Chromium，双视口）：
- D1 ADMIN 真 UI 登录 → 用户管理页 →「批量导入」。
- D2 用 `setInputFiles` 上传含 2 行 `username,email` 的 CSV → 预览显示 2 行 → 点「导入 2 个用户」。
- D3 成功结果表显示 2 个初始口令；点击/验证下载初始口令 CSV 含 2 行且表头正确；截图。
- D4 真 DB users 2 行 active；用结果表第一个口令通过真实 `POST /auth/login` 成功；审计 `user.import` 1 行且无口令；截图。
- D5 重复导入同 CSV → 409 `USER_IMPORT_CONFLICT` 提示，用户行数不变；截图。
- 双视口 desktop/narrow；截图 ≤6 合计 + evidence JSON；反假绿：把 UI 提交改为 API 直提交 ⇒「结果表显示 2 个口令/导入按钮触发后界面」断言转红，还原后复跑全绿。

---

## 3. 文件边界（写域互斥）

**A（后端）**：新增 `apps/admin-api/src/modules/users/user-import.service.ts`、`dto/import-users.dto.ts`；改 `users.controller.ts`、`users.module.ts`、`common/errors/catalog/auth.ts`、`docs/atlas/01-apps/admin-api/modules/audit.md`、`docs/atlas/05-interfaces/rest-api.md`、`docs/PLAN-CLAIMS.md`、生成物（error-i18n / openapi / api-types / api-reference / en-map）；新增 `src/modules/users/__tests__/user-import.service.spec.ts` 并改 `users.controller.spec.ts`。**不得改**前端、e2e、`docs/plan/**`、`AGENTS.md`、`Makefile`、`scripts/source-size-baseline.json`、迁移。

**B（前端）**：新增 `src/components/users/UserImportModal.tsx`、`src/__tests__/user-import.test.tsx`；改 `src/api/users.ts`、`src/pages/UserManagementPage.tsx`、`src/locales/groups/users.{zh,en}.ts`。**不得改** `src/types/generated/**`、`src/locales/generated/**`、`scripts/source-size-baseline.json`、`apps/admin-api/**`、`e2e/**`。

**C（真 PG）**：新增 `apps/admin-api/test/user-import-real-pg.e2e-spec.ts` + `artifacts/verification/user-import-v1/patch/**`；不改 `src/**`。

**D（浏览器）**：新增 `apps/admin-web/e2e/user-import-real-stack.spec.ts`、`apps/admin-web/scripts/playwright.user-import.config.ts` + `artifacts/verification/user-import-v1/browser/**`；不改 `src/**`。

**公共纪律**：只改自己写域；别人改动不动、不 stage；用户工作区 `AGENTS.md` / `Makefile` 永不 stage；不新增依赖；不新增迁移。

---

## 4. 验证矩阵（AGENTS.md §4.4）

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级（服务/控制器单测）+ 生成链 | 成功/重复/已存在/回滚/超限/审计无口令；`check:error-i18n`、`check:api-reference`、`check:audit-doc`、`check:size-caps` 绿 |
| B | 第 2 级（组件/页面单测） | CSV 解析边界、预览、结果/下载、失败不关；`lint:i18n`、`check:web-type-drift` 绿 |
| C | 第 3 级（真 PG） | C1–C4 行级断言 + 真 audit_logs + 真登录；反假绿两条转红 + 字节还原 |
| D | 第 4 级（真栈浏览器） | 上传 CSV → 预览 → 导入 → 结果口令 → 登录成功 → 重复冲突；反假绿；截图 + evidence |

---

## 5. 非目标 / 边界

1. 不做企微/钉钉/LDAP 对接、不做 CSV 字段扩展（部门/角色/手机号）；角色固定 `user`。
2. 不做邮件/短信发送初始口令；口令只一次性显示 + CSV 下载，管理员自行分发。
3. 不做强制首次改密（`mustChangePassword` 未实现）；导入用户可立即登录，边界写进交接。
4. 不做部分成功/跳过：任一冲突/错误整批回滚，最多 50 行/批。
5. 仅 Chromium；D 不证明真实邮件/通知。

---

## 6. 汇报格式（每切片）

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
