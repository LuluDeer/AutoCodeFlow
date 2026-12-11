# P1 任务书 · 分身与主脑裁决（Employee Clone & Decision）

> **受众**：接下来承接 P1 实现的 agent 与评审人。
> **状态**：实现完成（S0 / S1 / S2 / S3 / S4 已落地，2026-12-12）· **最后核对**：2026-12-12
> 上游：[数字员工组织模型 v1](digital-employee-org-model-v1.md) §11 P1；[数字员工专项规划](digital-employee-program.md) D-01~D-60；[ADR-048](../adr/adr-048-trigger-provenance.md)。

> **进度**：S0（触发来源/谱系）、S1（分身隔离）、S2（主脑裁决）、S3（聊天三类消息）、S4（待裁决视图）均已实现。迁移 230/231/232 落库并登记；`make check`、迁移/错误码/i18n/体量/文档守卫全绿；真 PG 覆盖 S0 21/21、S1 7/7 + 25 个 e2e 150/150、S2 4/4；中台浏览器级 1440/1024 × 亮暗与深链已验证；桌面 S3 为单测/纯函数级（当前环境 Electron e2e 无法启动）。最新交接见 `docs/AGENT_HANDOFF.md` 顶部。

---

## 0. 总则（所有切片必须遵守）

> 路径记号：以 `./` 开头的路径表示相对仓库根、**尚未创建**的计划路径；不带 `./` 的为已存在文件。

### 0.1 探查纪律

- 先 `codegraph_explore`（MCP 不可用时 `codegraph explore "<符号/问题>"` CLI），再 Grep/Read。
- 中文需求先 `make sem Q="..." EN="..."` 拿候选，再用 `codegraph node` 确认。
- 改完统一 `make check FILES="..."`；不要凭感觉挑测试。
- 不假设 CodeGraph watcher 在跑；`make check` 自带 `codegraph sync`。

### 0.2 验收分级（汇报必须注明最高一级）

| 级别 | 含义 | 本任务书要求 |
|---|---|---|
| 静态探查 | 只读源码 | 允许用于前期 |
| 单测 | jest + 假仓储 | 每个切片必须 |
| 真实进程内集成 | 真 PG + 真 Nest | S1/S2 必须 |
| 浏览器/真机 | 真实构建产物 | S3/S4 必须 |

### 0.3 硬约束（违反即退回）

1. **不翻转 `principal_id` 语义**：沿用 D-01/D-27，`principal_id` = 人类使用者；主脑版本放 `brain_version`，分身放 `clone_id`。
2. **红档动作必须人批**：主脑不得成为报价、退款、对外承诺金额的最终批准人。
3. **记忆不新增第五域**：只用 `role / team / private / task`。
4. **权限只能收窄**：任何新代码不得放大 `employee_grant`；`managed` deny 不可覆盖。
5. **不改现有 `employee-desk` 的 API 语义**：分身对现有调用方透明，旧客户端不改也能用。
6. **不引入新依赖**；需要时先在汇报中说明。
7. **不新增消息表**：P1 的三类消息由现有 step/event 派生，持久化消息表留到 P2。

### 0.4 切片与并行

```text
S0 触发来源与执行谱系（后端 + MCP + 中台，独立先行）
 └── 与 P1 其余切片并行，不阻塞；但 S2 的审计链依赖它的来源字段

S1 分身与隔离（后端，基础）
 ├── S2 主脑裁决（后端，依赖 S1 的 clone/thread）
 │     ├── S3 聊天三类消息（桌面，按 S2 契约并行）
 │     └── S4 待裁决视图（中台，按 S2 契约并行）
 └── V 验收（QA，S2 交付后启动，最后收口）
```

- S1 先冻结契约（§3），S2/S3/S4 才能并行。
- S3 与 S4 只读契约，不改后端字段名。
- 同一文件只允许一个切片改；跨切片需求走 `send_message` 对齐，由主 agent 裁决。

---

## 1. 目标与非目标

### 1.1 P1 命题

**一个员工服务 3 个业务人员，各有独立关系记忆；主脑能裁一次真实的事实冲突；全程可审计。**

### 1.2 用户可验收路径

1. 管理员给员工 A 授权张三、李四、王五；
2. 三人分别在客户端与 A 对话，A 对三人的称呼、偏好、历史互不串；
3. 张三和李四分别告诉 A 两个不同的预算数字，A 发起一条「事实冲突」请示；
4. 工作台出现待裁决事项，显示双方证据与建议选项；
5. 主脑裁决（或人工覆盖）后，分身收到结论，后续回答一致；
6. 审计能查到：哪个分身、代表谁、依据哪版政策、谁做的决定。

### 1.3 非目标（P1 不做）

- 不做 `business_object` / `work_item` / 资源租约（P2）。
- 不做级别、管理链、预算链（P3）。
- 不做 DAG 编排、跨员工转交（P4）。
- 不做主动消息（日报/周报）持久化；`agent_message` 表留到 P2。
- 不做员工主人/主管双角色（P1 先由 ADMIN 裁决，Q-16 后续）。

---

## 2. 领域与数据契约（冻结）

### 2.1 新增表 `employee_clone`

```sql
CREATE TABLE employee_clone (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employee(id) ON DELETE CASCADE,
  employee_version_id uuid NOT NULL REFERENCES employee_version(id) ON DELETE RESTRICT,
  owner_user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  grant_id uuid NULL REFERENCES employee_grant(id) ON DELETE SET NULL,
  autonomy_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'provisioning',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_active_at timestamptz NULL,
  CONSTRAINT uq_employee_clone_owner UNIQUE (employee_id, owner_user_id),
  CONSTRAINT chk_employee_clone_status CHECK (status IN ('provisioning','active','paused','revoked'))
);
CREATE INDEX idx_employee_clone_owner ON employee_clone(owner_user_id);
CREATE INDEX idx_employee_clone_employee ON employee_clone(employee_id);
```

- **不落 `primary_thread_id`**：P1 用 `agent_thread.clone_id` 表达归属，避免循环外键。
- `autonomy_policy` 形状：`{ "version": 1, "rules": [{ "action": "notify.send", "tier": "yellow" }] }`；空对象 = 继承员工默认，只能更紧。
- 一个 `(employee_id, owner_user_id)` 只能有一个分身。

### 2.2 新增表 `employee_decision`

```sql
CREATE TABLE employee_decision (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES employee(id) ON DELETE CASCADE,
  clone_id uuid NULL REFERENCES employee_clone(id) ON DELETE SET NULL,
  thread_id uuid NULL REFERENCES agent_thread(id) ON DELETE SET NULL,
  kind varchar(16) NOT NULL,
  subject_type varchar(32) NOT NULL,
  subject_id varchar(128) NOT NULL,
  question text NOT NULL,
  options jsonb NOT NULL DEFAULT '[]'::jsonb,
  chosen varchar(128) NULL,
  rationale text NULL,
  policy_version varchar(64) NULL,
  status varchar(16) NOT NULL DEFAULT 'proposed',
  decided_by varchar(16) NULL,
  needs_human boolean NOT NULL DEFAULT false,
  sla_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz NULL,
  CONSTRAINT chk_employee_decision_kind CHECK (kind IN ('fact','strategy')),
  CONSTRAINT chk_employee_decision_status CHECK (status IN ('proposed','decided','applied','superseded')),
  CONSTRAINT chk_employee_decision_decided_by CHECK (decided_by IS NULL OR decided_by IN ('brain','human'))
);
CREATE INDEX idx_employee_decision_pending ON employee_decision(employee_id, status) WHERE status = 'proposed';
CREATE INDEX idx_employee_decision_sla ON employee_decision(sla_at) WHERE status = 'proposed';
```

- `options` 形状：`[{ "key": "A", "label": "以 10 万为准", "impact": "..." }]`，至少 2 项。
- `decided_by='brain'` 只允许 `kind in ('fact','strategy')`；红档动作不经此表，见 §5.3。

### 2.3 修改 `agent_thread`

```sql
ALTER TABLE agent_thread ADD COLUMN clone_id uuid NULL REFERENCES employee_clone(id) ON DELETE SET NULL;
CREATE INDEX idx_thread_clone ON agent_thread(clone_id);
```

- 存量行不 backfill（`NULL` 合法）；新会话必须写 `clone_id`。
- `agent_thread.user_id` 与 `employee_clone.owner_user_id` 必须一致；服务层与单测双重校验。

### 2.4 现有 `employee_version.approval_policy`

三色矩阵存在既有 `approval_policy` 的 `tiers` 子键，不改表结构：

```json
{
  "tiers": [
    { "action": "employee_chat.read_only", "tier": "green" },
    { "action": "notify.send", "tier": "yellow" },
    { "action": "employee.local_file.read", "tier": "red" }
  ]
}
```

缺省规则：未列出的动作沿用现有 `decideEmployeeChatTool` 行为（不改变现网语义）。

### 2.5 审计字段扩展

`audit_action` 只加列，不改既有语义：

| 列 | 类型 | 说明 |
|---|---|---|
| `clone_id` | uuid NULL | 分身 |
| `brain_version` | varchar(64) NULL | 主脑裁决时锁定的员工版本 |
| `manager_employee_id` | uuid NULL | P3 用，P1 写 NULL |
| `human_owner` | int NULL | 业务人员（`users.id`） |

**`principal_id` 继续表示人类使用者**；旧报表不迁移。

---

## 3. API 契约（冻结）

### 3.0 S0 · 触发来源与执行谱系（先行，独立于 P1）

上游：[ADR-048](../adr/adr-048-trigger-provenance.md)。**所有后续执行（分身、裁决、编排）都要回答「谁触发的」**；没有这层，P1 的审计链会缺一角。

#### S0-a 后端（admin-api）

| 动作 | 路径 |
|---|---|
| 新增 | `./apps/admin-api/src/migrations/1790000000230-AddExecutionTriggerProvenance.ts` |
| 修改 | `apps/admin-api/src/modules/task/entities/task-execution.entity.ts`（加 4 列） |
| 修改 | `apps/admin-api/src/modules/task/task.service.ts`（`trigger` 增可选 `TriggerContext`） |
| 修改 | `apps/admin-api/src/modules/task/task.controller.ts`（从 `RequestUser` 推导） |
| 修改 | `apps/admin-api/src/modules/task/task-webhook.service.ts`（source=webhook） |
| 修改 | `apps/admin-api/src/modules/task/dependency-fanout-exec.util.ts`（source=dependency + parent） |
| 修改 | `apps/admin-api/src/modules/scheduler/scheduler.service.ts`（source=schedule） |
| 修改 | `apps/admin-api/src/modules/agent/tools/tool-binder.service.ts`（source=agent + sessionId） |
| 新增 | `./apps/admin-api/src/modules/task/__tests__/execution-trigger-provenance.spec.ts` |
| 新增 | `./apps/admin-api/src/migrations/__tests__/add-execution-trigger-provenance.migration.spec.ts` |

字段契约（与 ADR-048 §决策 2/3 逐字一致）：

```text
trigger_source      varchar(16) NULL   human | agent | schedule | webhook | dependency | system
trigger_context     jsonb NULL         { actorType, actorId, actorLabel, principalId, apiKeyId, agentSessionId, client }
correlation_id      uuid NULL
parent_execution_id uuid NULL
```

规则：

1. JWT 用户 → `human`；API Key → `agent`（同时 `triggerType='agent'`）；webhook → `webhook`；scheduler → `schedule`；依赖扇出 → `dependency`；内部工具 → `agent` + `agentSessionId`。
2. `trigger_context` 写失败只 warn，不阻断触发；来源回退 `system`。
3. `correlation_id` 由 `X-ACF-Correlation-Id` 头带入（非法 400），缺省服务端生成；响应回传。
4. 链深 > 5 拒绝，错误码 `EXECUTION_TRIGGER_CHAIN_TOO_DEEP`。
5. 存量行不 backfill；读面新字段为空时回退 `triggerType`。

#### S0-b MCP（packages/mcp-server）

| 动作 | 路径 |
|---|---|
| 修改 | `packages/mcp-server/src/tools/task-execution.ts`（扩展 `get_execution` 三个可选参数） |
| 修改 | `./packages/mcp-server/src/__tests__/execution-wait.test.ts`（现有 MCP 测试在 `packages/mcp-server/src/__tests__/`） |

- `get_execution` 新增可选参数：`waitSeconds`（0–60，默认 0）、`fromLine`（默认 0）、`includeProgress`（默认 false）。
- `includeProgress=true` 返回 `progress: { status, phase, elapsedMs, logLineCount, nextFromLine }`，无百分比。
- `waitSeconds>0` 长轮询至终态或超时；超时返回 `{ timedOut: true, retryAfterMs }`，不重复返回已读行。
- **不新增 MCP 工具，不改 `EXPECTED_TOOL_COUNT`**。

#### S0-c 中台（admin-web）

| 动作 | 路径 |
|---|---|
| 修改 | `apps/admin-web/src/api/tasks.ts`（执行行类型加 4 字段） |
| 修改 | `apps/admin-web/src/pages/ExecutionsPage.tsx`（「触发来源」筛选/列） |
| 修改 | `apps/admin-web/src/pages/ExecutionDetailPage.tsx`（触发来源区） |
| 修改 | `apps/admin-web/src/locales/groups/*.zh.ts` / `*.en.ts`（成对） |

验收：JWT/API Key/Webhook/Cron/依赖五类来源各一条执行，列表与详情显示正确；旧数据回退 `triggerType` 不空白；1440/1024 亮暗无溢出。

### 3.1 分身管理（ADMIN）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/employees/:employeeId/clones` | 列表：分身、owner、状态、最近活跃 |
| POST | `/api/employees/:employeeId/clones` | body `{ userId }`；幂等，已存在返回现有行 |
| PATCH | `/api/employee-clones/:id/autonomy` | body `{ rules: [...] }`；只能更紧，服务层校验 |
| POST | `/api/employee-clones/:id/pause` | 暂停接新工作 |
| POST | `/api/employee-clones/:id/resume` | 恢复 |

**不新增** `/api/employee-desk/*/clones` 客户端接口：`POST /api/employee-desk/:employeeId/sessions` 内部按 `(employeeId, 当前用户)` 取或建 clone，API 响应不变。

### 3.2 裁决

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/employee-decisions` | 过滤 `status` / `employeeId` / `cloneId`；分页 |
| GET | `/api/employee-decisions/:id` | 详情含 options、证据、SLA |
| POST | `/api/employee-decisions/:id/resolve` | body `{ chosen, rationale }`；ADMIN 或该员工主人（P1 仅 ADMIN） |
| POST | `/api/employee-decisions/:id/override` | body `{ chosen, rationale }`；人工推翻，`decided_by='human'` |

- 状态流转：`proposed → decided → applied`；被新裁决替代 → `superseded`。
- `resolve` 必须校验 `chosen ∈ options[].key`；`rationale` 非空。
- 超 `sla_at` 未处理：定时任务写 `escalated` 事件（复用通知），不改状态。

### 3.3 工具 `raise_decision`

在现有工具注册表新增（P1 只对 `employee_chat` 开放）：

```json
{
  "name": "raise_decision",
  "args": {
    "kind": "fact | strategy",
    "subjectType": "customer | order | ticket | custom",
    "subjectId": "string",
    "question": "string",
    "options": [{ "key": "A", "label": "string", "impact": "string" }],
    "evidence": ["string"]
  }
}
```

行为：

1. 校验至少 2 个 option、key 唯一；
2. 创建 `employee_decision(status='proposed', sla_at=now+30min)`；
3. 向 thread 写入一条 `ask` 展示消息（含 `decisionId`）；
4. 审计 `decision.raise`，带 `clone_id`；
5. 返回 `{ decisionId, status: "proposed" }`，**不阻塞当前 agent 回合**。

---

## 4. 切片 S1 · 分身与隔离（后端）

### 4.1 目标

员工 × 用户自动分身；会话归到分身；私有记忆按分身隔离；审计带 `clone_id`。不改现有客户端。

### 4.2 文件边界

| 动作 | 路径 |
|---|---|
| 新增 | `./apps/admin-api/src/modules/employee/entities/employee-clone.entity.ts` |
| 新增 | `./apps/admin-api/src/modules/employee/employee-clone.service.ts` |
| 新增 | `./apps/admin-api/src/modules/employee/employee-clone.controller.ts` |
| 新增 | `./apps/admin-api/src/modules/employee/dto/employee-clone.dto.ts` |
| 新增 | `./apps/admin-api/src/modules/employee/__tests__/employee-clone.service.spec.ts` |
| 新增 | `./apps/admin-api/src/modules/employee/__tests__/employee-clone-isolation.real-pg.spec.ts` |
| 新增 | `./apps/admin-api/src/migrations/1790000000231-AddEmployeeClone.ts` |
| 修改 | `apps/admin-api/src/modules/employee/entities/agent-thread.entity.ts`（仅加 `cloneId` 列） |
| 修改 | `apps/admin-api/src/modules/employee/employee-thread.service.ts`（`createForSession` 增 `cloneId` 入参） |
| 修改 | `apps/admin-api/src/modules/employee/employee-desk.service.ts`（`startSession` 取/建 clone） |
| 修改 | `apps/admin-api/src/modules/employee/employee.module.ts`（注册） |
| 修改 | `apps/admin-api/src/modules/employee/entities/audit-action.entity.ts`（仅加列） |

**不得触碰**：`modules/agent/runtime/**`、`modules/capability/scope/**`、`modules/memory/**` 的检索逻辑。

### 4.3 行为契约

1. `startSession(employeeId, user)`：
   - 校验 grant（沿用现有路径）；
   - `getOrCreateClone(employeeId, userId)`：锁版本 = 当前 published 版本；状态 `active`；
   - `createForSession` 写 `clone_id`；
   - 若该用户已有 `active` thread，复用（沿用现有逻辑）；否则新建。
2. `getOrCreateClone` 幂等：唯一键冲突时回读已有行，不抛 500。
3. 暂停/回收的分身：`startSession` 返回 403 `EMPLOYEE_CLONE_INACTIVE`。
4. 私有记忆检索：现有 `(employee_id, owner_user_id)` 已是隔离键，不改检索逻辑；只补单测证明 A/B 不交叉。
5. 审计：`employee_chat` 现有审计行补 `clone_id`、`human_owner`；`principal_id` 不变。

### 4.4 验收

1. `make check` 全绿；
2. 真 PG：张三/李四/王五各开一次会话 → `employee_clone` 三行、`agent_thread.clone_id` 三行互异；
3. 张三的私人记忆不出现在李四的检索结果（构造同名不同值）；
4. 暂停张三的分身后，张三开会话 403，李四不受影响；
5. 审计行含 `clone_id` 与 `human_owner`，`principal_id` 仍为原用户。

---

## 5. 切片 S2 · 主脑裁决（后端）

### 5.1 目标

决策实体、`raise_decision` 工具、主脑裁决服务、待裁决 API。P1 不挂起 agent 回合。

### 5.2 文件边界

| 动作 | 路径 |
|---|---|
| 新增 | `./apps/admin-api/src/modules/employee/entities/employee-decision.entity.ts` |
| 新增 | `./apps/admin-api/src/modules/employee/decision/employee-decision.service.ts` |
| 新增 | `./apps/admin-api/src/modules/employee/decision/employee-decision.controller.ts` |
| 新增 | `./apps/admin-api/src/modules/employee/decision/brain-decision.service.ts` |
| 新增 | `./apps/admin-api/src/modules/employee/decision/__tests__/*.spec.ts` |
| 新增 | `./apps/admin-api/src/migrations/1790000000232-AddEmployeeDecision.ts` |
| 修改 | `apps/admin-api/src/modules/agent/tools/tool-registry.ts`（仅 `employee_chat` allowlist + `raise_decision`） |
| 修改 | `apps/admin-api/src/modules/agent/tools/tool-binder.service.ts`（仅绑定新工具） |
| 修改 | `apps/admin-api/src/modules/employee/employee.module.ts`（注册） |
| 修改 | `apps/admin-api/src/modules/employee/employee-desk.service.ts`（ask 消息展示派生，不改 API 形状） |

**不得触碰**：`employee-chat-gate.ts` 的求值顺序；`scope-engine.ts`。

### 5.3 主脑裁决语义

`BrainDecisionService.decide(decisionId)`：

1. 载入员工当前版本 `persona_prompt` + `approval_policy.tiers` + decision 的 `question/options/evidence`；
2. 调用既有 `AiService.chatMultimodal`（参考 `ai-analysis.service.ts` 的 JSON 解析与失败处理），要求返回 `{ chosen, rationale, confidence }`；
3. 校验：`chosen ∈ options`、`rationale` 非空、`confidence >= 0.7`；任一不满足 → 保持 `proposed` 并标记 `needs_human`（新增可空布尔列，见 DDL 变更）；
4. 通过 → `status='decided'`, `decided_by='brain'`, 写 `rationale` 与 `policy_version`；
5. 审计 `decision.resolve`。

**红档**：`approval_policy.tiers` 中 `tier='red'` 的动作不进入 `BrainDecisionService`，必须由 `POST /resolve` 的人工调用处理；`decided_by` 只能 `human`。

### 5.4 DDL 说明

`needs_human` 已在 §2.2 的建表语句中落库，S2 不新增第二个迁移。

### 5.5 验收

1. 单测：选项校验、confidence 低走人工、AI 失败 fail-closed、红档拒绝 brain；
2. 真 PG：张三/李四分别提供不同预算 → 产生一条 `kind=fact` 的 decision；
3. 主脑裁决后 `status=decided`、`decided_by=brain`、`rationale` 非空；
4. 审计含 `clone_id`、`brain_version`、`policy_version`；
5. 人工 override 后 `decided_by=human`，原裁决 `superseded`。

---

## 6. 切片 S3 · 聊天三类消息（桌面）

### 6.1 目标

客户端聊天窗能区分并正确渲染：普通文本、工作回执、请示/交接。默认不露步骤；「详情」按需展开。员工状态可见。

### 6.2 文件边界

| 动作 | 路径 |
|---|---|
| 修改 | `apps/executor-desktop/src/renderer/local-agent/components/ConversationPane.tsx` |
| 修改 | `apps/executor-desktop/src/renderer/local-agent/components/ConversationStep.tsx` |
| 修改 | `apps/executor-desktop/src/renderer/local-agent/view-model.ts`（派生 `displayKind` / `decisionId`） |
| 修改 | `apps/executor-desktop/src/renderer/local-agent/types.ts` |
| 修改 | `apps/executor-desktop/src/renderer/i18n.ts`（中英成对） |
| 修改 | `apps/executor-desktop/src/renderer/styles/local-workbench.css`（仅新增类，不改既有类） |
| 新增 | `./apps/executor-desktop/src/renderer/local-agent/__tests__/message-kinds.spec.ts` |

**不得触碰**：`src/main/**`、preload 白名单、`SessionRail.tsx`。

### 6.3 行为

- `text`：普通气泡；
- `receipt`：结论卡（一句话结论 + 产物入口 + 「详情」）；
- `ask`：请示卡（question + options + 当前状态 + 跳工作台深链）；
- 员工状态：在岗 / 工作中 / 等你决定 / 离岗（数据来自 session/decision 状态，不伪造）；
- 默认隐藏 step/tool；「详情」打开现有 Inspector。
- 兼容旧数据：无 `displayKind` 的消息按 `text` 渲染。

### 6.4 验收

1. `test:renderer` 全绿 + 新增用例；
2. Electron 真机：三类消息各 1 张、亮/暗各 1 组、1440/1024 两视口截图；
3. 点击请示卡 → 打开工作台对应 decision 深链；
4. 无横向溢出、无 <11px 正文、键盘可达（Tab/Enter/Esc）。

---

## 7. 切片 S4 · 待裁决视图（中台）

### 7.1 目标

中台出现「待裁决」最小视图：列表 + 详情 + 裁决/覆盖 + SLA 倒计时。P1 不做完整驾驶舱。

### 7.2 文件边界

| 动作 | 路径 |
|---|---|
| 新增 | `./apps/admin-web/src/pages/employee-decisions/EmployeeDecisionsPage.tsx` |
| 新增 | `./apps/admin-web/src/pages/employee-decisions/DecisionDetailDrawer.tsx` |
| 新增 | `./apps/admin-web/src/pages/employee-decisions/__tests__/*.test.tsx` |
| 新增 | `./apps/admin-web/src/api/employee-decisions.ts` |
| 修改 | `apps/admin-web/src/routes/route-registry.ts`（仅新增一条路由） |
| 修改 | `./apps/admin-web/src/locales/groups/*.zh.ts` / `*.en.ts`（成对） |
| 修改 | `./apps/admin-web/src/pages/employee-detail/EmployeeDetailPage.tsx`（仅加「待裁决」入口角标） |

**不得触碰**：`EmployeeDetailTabPanels.tsx` 的四个 Tab 结构、`MainLayout`、`workbench` 页面。

### 7.3 行为

- 列表列：员工 / 分身（业务人员）/ 类型（事实/策略）/ 问题 / SLA 剩余 / 状态；
- 详情抽屉：证据、选项、建议、裁决理由输入；
- 操作：`裁决`（brain 默认建议）与`人工覆盖`两个按钮；红档只显示`人工覆盖`；
- SLA 超时行标红并置顶；空态给「去员工详情」入口。

### 7.4 验收

1. admin-web typecheck/lint/test 全绿；
2. 浏览器真机：1440/1024 × 亮/暗 4 组截图，无横向溢出；
3. 键盘：Tab 到抽屉、Esc 关闭、焦点归还；
4. 端到端：S2 产生的 decision 能在页面看到并 resolve，状态与审计同步。

---

## 8. 验收切片 V（QA）

### 8.1 必须覆盖

| 用例 | 级别 | 断言 |
|---|---|---|
| A/B/C 三人同员工会话 | 真 PG | 三个 clone、三个 thread、私有记忆零交叉 |
| 事实冲突 → 主脑裁决 | 真 PG + AI stub | decision 状态、rationale、审计三字段 |
| 红档拒绝 brain | 真 PG | `decided_by` 不能为 brain，必须人工 |
| 暂停分身 | 真 PG | 403 且不影响他人 |
| 聊天三类消息 | Electron | 截图 + 交互 + 无溢出 |
| 待裁决页 | 浏览器 | 4 组截图 + resolve 全链 |
| 回归 | 全量 | 现有 `employee-desk` 测试不红 |

### 8.2 汇报格式

每个切片回报四行：**做了什么 / 改了哪些文件 / 验证到哪一级 / 明确没覆盖什么**。不接受「接口返回成功」代替副作用断言。

---

## 9. 风险与回滚

| 风险 | 影响 | 缓解 |
|---|---|---|
| 分身自动创建影响存量会话 | 中 | `clone_id` 可空；旧 thread 不 backfill；新会话才写 |
| 私有记忆串味 | 高 | 现有 `(employee_id, owner_user_id)` 隔离 + 真 PG 交叉用例 |
| 主脑裁决越权 | 高 | 红档禁 brain；`decided_by` CHECK；人工 override 审计 |
| AI 裁决不稳定 | 中 | confidence + JSON 校验 + fail-closed 到人工 |
| 消息派生破坏旧客户端 | 中 | 无 `displayKind` 按 text；不改现有 DTO 字段 |

**回滚**：两个迁移均提供 `down()`；`agent_thread.clone_id` 回滚即删列。回滚不删除已有 `employee_clone` 数据（先导后删）。

---

## 10. 交付顺序与时间盒

| 周 | 切片 | 出口 |
|---|---|---|
| W1 | S1 | 真 PG 三用户隔离验收 |
| W1–W2 | S2 | 真 PG 一次事实冲突裁决 |
| W2 | S3 / S4（并行） | Electron + 浏览器截图验收 |
| W2 末 | V | 全链 + 回归，最高到浏览器/真机级 |

P1 不追求「漂亮」，追求「三人不打架、一次裁决可追溯」。视觉精修放 P1.5 的设计锁。
