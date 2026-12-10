# Phase 0 任务书 · 无人值守数字员工（MVP）

> 上游规划：[digital-employee-program.md](digital-employee-program.md)
> 日期：2026-12-08
> 目标分支：`develop`
> 验收基线：`make check` + 真栈集成

---

## 0. 总则（所有切片必须遵守）

### 0.1 探查纪律

- 先用 **CodeGraph MCP `codegraph_explore`**；MCP 不可用时用 `codegraph explore "<符号/问题>"` CLI；最后才 Grep/Read。
- 涉及中文需求语义检索时，可先 `make sem Q="..." EN="..."` 拿候选文件，再用 `codegraph node` 确认。
- 不要假设 watcher 在跑；改完代码统一 `make check`（它自带 `codegraph sync`）。

### 0.2 验收分级（汇报时必须注明最高一级）

| 级别 | 含义 |
|---|---|
| 静态探查 | 只读源码 |
| 单测 | jest，假仓储 |
| 真实进程内集成 | 真 PG + 真 Nest |
| 浏览器/真机 | 真实构建产物 |

### 0.3 禁止事项

- 不改 `Task` 实体的语义与现有 runtime 枚举。
- 不改 `agent-runtime.service.ts` 的执行语义；只允许新增 kind 与白名单条目。
- 不动 `workbench` 模块。
- 不新增 `@Cron` 裸奔方法（必须用 `guardedCron`）。
- 不修改 `apps/admin-api/src/modules/capability/scope/*`（Phase 0 不需要）。
- 不引入新依赖（除非有明确必要性并在汇报中说明）。

---

## 1. 切片划分与依赖

```text
A（employee 实体与版本发布）
 ├── B（触发与执行）   ← 依赖 A 的实体与版本发布
 └── C（管理页）       ← 依赖 A 的 API 契约，可按契约先写
D（ADR-046）           ← 可与 A 并行，纯文档
```

**并行策略**：A 与 D 同时开工；A 交付契约后 B、C 并行。

---

## 2. 切片 A · 员工实体与版本发布

### 2.1 目标

建立 `employee` / `employee_version` 两个实体与完整 CRUD + 发布流程。不涉及触发与执行。

### 2.2 文件边界（只允许改这些）

| 动作 | 路径 |
|---|---|
| 新增 | `apps/admin-api/src/modules/employee/entities/employee.entity.ts` |
| 新增 | `apps/admin-api/src/modules/employee/entities/employee-version.entity.ts` |
| 新增 | `apps/admin-api/src/modules/employee/dto/*.ts` |
| 新增 | `apps/admin-api/src/modules/employee/employee.service.ts` |
| 新增 | `apps/admin-api/src/modules/employee/employee-version.service.ts` |
| 新增 | `apps/admin-api/src/modules/employee/employee.controller.ts` |
| 新增 | `apps/admin-api/src/modules/employee/employee.module.ts` |
| 新增 | `apps/admin-api/src/modules/employee/__tests__/*.spec.ts` |
| 新增 | `apps/admin-api/src/migrations/1790000000209-AddEmployeeTables.ts` |
| 修改 | `apps/admin-api/src/app.module.ts`（仅新增 import 与 modules 数组一项） |
| 只读参考 | `modules/application/application.module.ts`、`application.controller.ts`、`application.service.ts` |

**不得触碰**：`modules/agent/**`、`modules/task/**`、`modules/capability/**`。

### 2.3 表结构（固定，不得改字段名）

```sql
CREATE TABLE employee (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NULL,
  name varchar(64) NOT NULL,
  title varchar(64) NULL,
  avatar varchar(256) NULL,
  current_version_id uuid NULL,
  status varchar(16) NOT NULL DEFAULT 'draft',
  created_by varchar(64) NULL,
  published_by varchar(64) NULL,
  published_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_employee_project ON employee(project_id);
CREATE INDEX idx_employee_status ON employee(status);

CREATE TABLE employee_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employee(id) ON DELETE CASCADE,
  version int NOT NULL,
  persona_prompt text NULL,
  capability_set jsonb NOT NULL DEFAULT '[]'::jsonb,
  memory_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  trigger_config jsonb NOT NULL DEFAULT '[]'::jsonb,
  approval_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  changelog text NULL,
  status varchar(16) NOT NULL DEFAULT 'draft',
  created_by varchar(64) NULL,
  published_by varchar(64) NULL,
  published_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_employee_version UNIQUE (employee_id, version)
);
CREATE INDEX idx_employee_version_employee ON employee_version(employee_id);
CREATE INDEX idx_employee_version_status ON employee_version(employee_id, status);
```

`capability_set` 形状：`string[]`，元素为 `Capability.key`（不是 uuid）。原因是 key 稳定可读、跨环境可移植。
`trigger_config` 形状：`{ kind: "cron"; expression: string; timezone: string; params?: Record<string, unknown> }[]`。
`memory_policy` / `approval_policy` Phase 0 只存不用，形状留空对象即可。

### 2.4 API 契约（路径前缀 `/api/employees`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/employees` | 列表，支持 `projectId` / `status` / `page` / `pageSize` |
| POST | `/api/employees` | 创建，body `{ name, title?, avatar?, projectId? }` |
| GET | `/api/employees/:id` | 详情，含 currentVersion |
| PATCH | `/api/employees/:id` | 改名/改岗位/换头像 |
| POST | `/api/employees/:id/archive` | 归档 |
| GET | `/api/employees/:id/versions` | 版本列表（倒序） |
| POST | `/api/employees/:id/versions` | 创建草稿版本，version 自动 +1 |
| GET | `/api/employees/:id/versions/:vid` | 版本详情 |
| PATCH | `/api/employees/:id/versions/:vid` | 仅 `draft` 可改 |
| POST | `/api/employees/:id/versions/:vid/publish` | 发布 |

**发布语义（固定）**：

1. 只有 `draft` 可发布；发布后该版本 `status='published'`；
2. 同一 employee 之前处于 `published` 的版本置 `deprecated`；
3. `employee.current_version_id` 指向新版本，`employee.status='published'`；
4. 发布动作写 `AuditService`（action 名沿用现有命名风格，如 `employee.version.publish`）。

### 2.5 鉴权

参照 `application.controller.ts` 的 guard 用法，管理面接口需要管理员角色。不要自造新 guard。

### 2.6 单测要求

- 版本号自增：连续创建两个草稿 → 2、3（列表倒序）
- 发布唯一性：发布 v2 后 v1 变 `deprecated`，`current_version_id` 指向 v2
- 非 draft 不可编辑（PATCH 返回业务错误）
- 归档后不可再创建版本

### 2.7 验收

1. `make check FILES="..."` 全绿
2. 真栈：迁移可正向执行、可回滚；`GET /api/employees` 返回空列表
3. 真栈：创建 → 建版本 → 发布 → 详情可见 `currentVersion`

---

## 3. 切片 B · 触发与执行

### 3.1 目标

员工版本发布后，按 `trigger_config` 定时触发，创建一次 `employee_run` 类型的 agent session，走现有 runtime 执行。

### 3.2 关键技术事实（已确认，不要再探索）

- `AGENT_SESSION_KINDS` 是 `as const` 数组（`agent-session.entity.ts:31`），`kind` 列是 `varchar(32)`，**无 DB enum** → 新增 kind 不需要迁移。
- `SESSION_TOOL_ALLOWLIST`（`tool-registry.ts:1329`）是 `Record<kind, readonly string[] | null>`，**未登记 = 空集**（fail-closed）→ 新 kind 必须显式登记工具。
- 触发参考实现：`modules/agent/trigger/agent-trigger.service.ts`（有 `@Cron` + leader 门禁 + `createWatchSession`）。
- 队列常量 `AGENT_QUEUE_NAME` 与 `AgentJobData` 在 `modules/agent/runtime/agent.processor.ts`。

### 3.3 文件边界

| 动作 | 路径 |
|---|---|
| 新增 | `apps/admin-api/src/modules/employee/entities/employee-trigger.entity.ts` |
| 新增 | `apps/admin-api/src/modules/employee/trigger/employee-trigger.service.ts` |
| 新增 | `apps/admin-api/src/modules/employee/trigger/employee-run.service.ts` |
| 新增 | `apps/admin-api/src/modules/employee/trigger/__tests__/*.spec.ts` |
| 新增 | `apps/admin-api/src/migrations/1790000000210-AddEmployeeTriggers.ts` |
| 修改 | `apps/admin-api/src/modules/agent/entities/agent-session.entity.ts`（**仅**在 `AGENT_SESSION_KINDS` 数组加一行 `"employee_run"` + 注释） |
| 修改 | `apps/admin-api/src/modules/agent/tools/tool-registry.ts`（**仅**在 `SESSION_TOOL_ALLOWLIST` 加 `employee_run` 条目） |
| 修改 | `apps/admin-api/src/modules/employee/employee.module.ts`（注册新 service） |
| 修改 | `apps/admin-api/src/modules/employee/employee-version.service.ts`（发布时同步触发器） |

**不得触碰**：`agent-runtime.service.ts`、`agent.processor.ts` 的执行逻辑。

### 3.4 表结构

```sql
CREATE TABLE employee_trigger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employee(id) ON DELETE CASCADE,
  employee_version_id uuid NOT NULL REFERENCES employee_version(id) ON DELETE CASCADE,
  kind varchar(16) NOT NULL,
  cron_expression varchar(128) NOT NULL,
  timezone varchar(64) NOT NULL DEFAULT 'Asia/Shanghai',
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  next_run_at timestamptz NULL,
  last_run_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_employee_trigger_due ON employee_trigger(next_run_at) WHERE enabled = true;
CREATE INDEX idx_employee_trigger_employee ON employee_trigger(employee_id);
```

### 3.5 行为契约

**发布时的同步**（`employee-version.service.ts` 的 publish 分支内）：

1. 该 employee 旧的 `employee_trigger` 全部置 `enabled=false`（不删，保留审计痕迹）；
2. 按新版本的 `trigger_config` 插入新行，`employee_version_id` 指向新版本；
3. `next_run_at` 用 cron 表达式计算下一次触发时间。

**扫描器**（`employee-trigger.service.ts`）：

- `@Cron` 每分钟（用 `guardedCron` 包裹）；
- 多副本安全：复用 `agent-trigger.service.ts` 的 leader 门禁方式（参照其实现，不要自造分布式锁）；
- 查询 `enabled=true AND next_run_at <= now()`，逐条：
  1. 调 `employee-run.service.ts` 创建 session；
  2. 更新 `last_run_at=now()`、`next_run_at=下一次`；
  3. 单次扫描上限 50 条，防止积压时打爆。

**执行**（`employee-run.service.ts`）：

1. 加载 `employee` + `employee_version`（必须是 `published`；若版本已 `deprecated` 则跳过并记 warn）；
2. 校验 `capability_set` 中的 key 都存在，否则该次执行失败（fail-closed）；
3. 创建 agent session：
   - `kind = "employee_run"`
   - 会话的 system prompt 注入 `persona_prompt`
   - 用户消息用 `trigger.params.goal`（缺省 `"按岗位职责执行本次任务"`）
4. 入 `AGENT_QUEUE_NAME` 队列；
5. 写审计：`actor=employee:<id>`，`principal=system:employee_trigger`，`capability=employee.run`。

**工具白名单**（`SESSION_TOOL_ALLOWLIST` 的 `employee_run` 条目）：

- Phase 0 只放**只读 + 通知类**工具（参照 `ops_watch` 的集合，加上通知发送）；
- **不放任何写操作、外发、删除类工具**；
- 理由：Phase 0 是无人值守，没有人在场审批；有副作用的工具必须等 Phase 1 有了 human-in-the-loop 再放。

### 3.6 单测要求

- 发布 v2 后：v1 的触发器全 `enabled=false`，新触发器指向 v2
- `next_run_at` 计算：`0 9 * * *` + `Asia/Shanghai` → 次日 09:00 CST
- 扫描器：到期的被取走、未到期的不动、单次上限 50
- 版本已 deprecated 时跳过执行
- `capability_set` 含不存在的 key 时执行失败

### 3.7 验收

1. `make check` 全绿
2. 真栈：创建员工 → 发布带 `*/2 * * * *` 触发器的版本 → 2 分钟内出现一条 `employee_run` 会话
3. 该会话的审计记录含 `actor=employee:<id>` 与 `principal=system:employee_trigger`
4. 会话工具列表不含写操作（断言 allowlist 结果）
5. 多副本：两台实例同时跑扫描器，同一触发点只产生一个会话（leader 门禁生效）

---

## 4. 切片 C · 管理页

### 4.1 目标

admin-web 提供员工列表、详情、版本编辑与发布、触发器查看。

### 4.2 文件边界

| 动作 | 路径 |
|---|---|
| 新增 | `apps/admin-web/src/api/employees.ts` |
| 新增 | `apps/admin-web/src/pages/EmployeeListPage.tsx` |
| 新增 | `apps/admin-web/src/pages/EmployeeDetailPage.tsx` |
| 新增 | `apps/admin-web/src/pages/employee-list/*`（如需拆子组件） |
| 新增 | `apps/admin-web/src/pages/employee-detail/*` |
| 修改 | 路由注册文件（按现有路由组织方式，参照 `ApplicationListPage` 的注册位置） |
| 新增 | `apps/admin-web/src/__tests__/employee-*.test.tsx` |

**不得触碰**：其他页面、`agent-sessions` 页面、`workbench` 相关组件。

### 4.3 页面要求

**列表页**

- 列：名称、岗位、状态、当前版本、更新时间
- 操作：新建、归档
- 空态、加载态、错误态按现有页面惯例

**详情页**

- 基本信息编辑（名称、岗位、头像 URL）
- 版本列表（倒序），每行：版本号、状态、发布时间、changelog
- 版本编辑：`persona_prompt`（多行文本）、`capability_set`（多选，数据源走现有 capability 列表接口）、`trigger_config`（cron 表达式 + 时区，可增删行）
- 发布按钮：二次确认弹窗，提示"发布后旧版本将标记为 deprecated"

### 4.4 验收

1. `make check` 全绿（含前端 lint 与相关测试）
2. 真栈：在浏览器走通 创建 → 编辑草稿 → 发布 → 列表刷新可见
3. 发布二次确认生效

---

## 5. 切片 D · ADR-046

### 5.1 目标

把 D-01 ~ D-06 + D-41 / D-42 的身份与权限模型固化成正式 ADR。

### 5.2 文件

- 新增：`docs/adr/adr-046-digital-employee-identity.md`
- 格式参照 `adr-040-capability-and-merge-rules.md`

### 5.3 必须覆盖

- 双身份 on-behalf-of 的语义与求值顺序
- 四层 scope 如何从现有三层扩展
- grant 只能收窄的证明（为什么不能并集）
- 记忆归属「员工 × 用户」的隔离证明
- 与 ADR-040 / ADR-044 的关系

---

## 6. 跨切片契约（必须一致）

### 6.1 TypeScript 类型

```ts
type EmployeeStatus = "draft" | "published" | "archived";
type EmployeeVersionStatus = "draft" | "published" | "deprecated";

interface EmployeeTriggerConfig {
  kind: "cron";
  expression: string;
  timezone: string;
  params?: Record<string, unknown>;
}
```

### 6.2 术语

| 术语 | 含义 |
|---|---|
| employee | 数字员工实体 |
| employee_version | 版本化的人格与能力定义 |
| employee_trigger | 定时触发器 |
| employee_run | 一次无人值守执行（= 一个 agent session） |

### 6.3 审计 action 命名

| 动作 | action |
|---|---|
| 员工创建 | `employee.create` |
| 版本发布 | `employee.version.publish` |
| 触发执行 | `employee.run` |

---

## 7. 整体验收清单（Phase 0 收尾）

1. `make check` 全绿
2. 真栈迁移正向 + 回滚通过
3. 端到端 demo：创建"日报员工" → 绑 `*/2 * * * *` → 发布 → 两次执行成功 → 审计可查
4. 多副本扫描器不重复触发
5. `employee_run` 会话工具集不含写操作
6. **止损判据（D-44）**：能否说出 3 条「员工 vs 应用 + 定时任务」的实质差异？写进汇报。

---

## 8. 汇报格式（子 agent 返回时必须包含）

1. 改动的文件清单（按切片）
2. 实际执行的验证命令与结果
3. **最高验收级别**（静态 / 单测 / 真栈 / 浏览器）
4. 未覆盖的边界与已知缺口
5. 与契约的偏差（如有，必须显式说明）
