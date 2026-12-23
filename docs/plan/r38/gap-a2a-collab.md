# A2A 协议与多 agent 协作：现状盘点与可实施缺口清单

> 轮次：R38 · 状态：**调研结论（静态探查级）** · 日期：2026-12-23
> 调研口径：只读源码 + CodeGraph 1.6.7 索引 + 真 PG 用例清单；**未**跑真进程、未跑浏览器。
> 参考库一律用代号（R1/R4/R5/R6/R11）；真名与仓库地址不入库。

## 0. 一屏结论

1. **本项目今天"agent 之间不协作"，只有"图编排 + 人批"**。横向推进只由图边、审批结果与工具调用驱动（ADR-051 §6 明确否决 agent 自由聊天）；没有 agent 互发消息的工具或表。这不是遗漏，是 2026-12-14 的三条 ADR 一起拍下来的取舍。
2. **纵向"派活"只做了两个方向里的一个半**：向下到「我自己电脑上的执行器」有（ADR-055 `dispatch_to_my_node`），向上到「主管替我裁决」有（`raise_decision` / `resolve_subordinate_decision`），但**主管把活派给下属员工**这一条没有工具、没有表、没有 ADR。
3. **对外"能被别人家的 agent 调用"实际上已经存在，只是不叫 A2A**：`packages/mcp-server` 用 `acf_` API Key 以 stdio MCP 暴露 67 个工具，里面 `employee_list`（发现）+ `employee_chat_start`（委派）+ `agent_session_get` / `send_agent_message`（轮询/续聊）凑成了一条能跑通的链路。缺的是**协议层**：没有 Agent Card、没有任务句柄、没有标准错误语义、没有跨组织身份。
4. **能力底子比想象的好**：出站 webhook 已有 HMAC-SHA256 + outbox at-least-once + 死信重放（`event-subscriptions`），SSE 已有 `fromSeq` 断点续传 + `synced` 边界帧（`agent-event-stream`），工作项已有冻结状态机（`work-item-state-machine.ts`）。A2A 最小面主要是**接线与词表**，不是新建引擎。
5. **ADR-050 的红线必须守住**：任何对外委派都不得新建第二套派发/重试/审计引擎，只能复用 `TaskService.trigger` / `node_runtime` / 既有租约与规范。

**P0 建议 4 条**（详见 §4）：入站委派契约、agent/orchestration 事件进入订阅目录、Agent Card 发现面、把 API Key 升为调用方 agent 身份。

---

## 1. 调研方法与证据口径

| 项 | 做法 |
|---|---|
| 代码定位 | CodeGraph MCP `codegraph_explore` + CLI `codegraph node <文件> --symbols-only` 枚举路由；未用 grep 探查代码结构 |
| 参考库 | `refsearch.py brief` / `codegraph explore`（R5 的索引库文件不可读，按其源码目录直读，见 §3.2 注） |
| 已读 ADR | ADR-050 / 051 / 053 / 055 全文；ADR-054 §4（A2A 立项口径） |
| 验收级别 | **静态探查**。本文所有"已落地"结论均来自源码与既有 spec 文件名，未在本轮重放真实进程 |

---

## 2. 本项目现状盘点

### 2.1 「agent 之间怎么协作」：图编排，不是自由委派

事实源是六张新表（ADR-050 §方案 1/2），`Task.dependencies` 与 `params._dagRunId` 逐字未动：

```text
orchestration_graph   ── 图定义（version 只增不改，已启动 run 锁 graph_version）
orchestration_node    ── 七类节点：script/sop/agent_run/employee_node/human_approval/wait_event/merge_decision
orchestration_edge    ── 显式边：from_node_id / to_node_id / branch_key / condition
orchestration_run     ── 一次运行实例（idempotency_key 幂等）
orchestration_node_run── 节点实例事实源（attempt / join_policy / owner_user_id / input_snapshot）
agent_run             ── agent 节点的一次执行（session_id / thread_id / checkpoint_seq / error_code）
merge_decision        ── join 裁决（引用 employee_decision，不复制裁决引擎）
orchestration_intervention ── pause/resume/retry/reassign/takeover/cancel（ADR-053）
```

节点状态词表（`orchestration-node-run.entity.ts:9-20`）：`created / queued / running / blocked / escalated / succeeded / failed / cancelled / taken_over`，**特意没有 `pending`**。run 状态：`created / running / paused / blocked / succeeded / failed / cancelled`。

**推进动因只有四种**（ADR-051 §方案 6）：图边到达、审批结果、登记过的工具调用、干预动作。反证它的证据是缺席：`tool-registry.ts` 里 59 个 agent 工具名（`grep -oE 'name: "[a-z_.]+"' | sort -u | wc -l` → 59）**没有任何 `send_message_to_agent` / `delegate_to_agent`**；`employee_chat` 白名单只有 4 个非只读项（`notify.send`、`dispatch_to_my_node`、`raise_decision`、`resolve_subordinate_decision`，`tool-registry.ts:1630-1637`）。

fork/join 的现状（ADR-051 实施注记）：fork 四层快照校验（消息 ID 列表 / 记忆版本 / `policy_version` / grant 子集）+ 预算逐层预留，任一失败整批回滚 409；join 三策略 `all`/`any`/`brain`，默认 `brain`；`any` 的晚到成功显式丢弃；红档走 `employee_decision` 的 `needs_human=true`，不自动 `applied`。

### 2.2 已有协作面清单（真实路径）

| 面向 | 机制 | 关键文件 / 路由 |
|---|---|---|
| agent ↔ agent（横向） | 图编排 + join 三策略 | `apps/admin-api/src/modules/orchestration/join/orchestration-join.service.ts`、`POST /api/orchestration/node-runs/nodes/:nodeRunId/fork`、`POST .../report-result` |
| agent → 人 | 审批单、上报裁决、通知、steer | `modules/agent/agent.controller.ts:1121-1181`（grant/deny/phrase）、`modules/employee/decision/employee-decision.service.ts`、`POST /api/agent/sessions/:id/steer` |
| 人 → agent | 会话 8 类 kind、追加消息、取消 | `modules/agent/entities/agent-session.entity.ts:31-62`、`modules/agent/agent-interaction.controller.ts:60/103/128` |
| 主管 → 下属 | **仅决策裁决**，无任务派发 | `resolve_subordinate_decision` → `decision.resolve` 能力键（`modules/employee/evaluation/tool-capability-map.ts:28`） |
| 员工 → 我这台机器 | pinned personal 执行器（ADR-055） | `modules/agent/tools/dispatch-to-my-node.ts`、D-11 闸 `modules/node/personal-node-dispatch.ts:28` |
| 人 ↔ agent 共编 | workbench SSE / 转 SOP / 审批 | `modules/workbench/workbench-session.controller.ts:133/198/243/298/328/366` |
| 任务生命周期 | 工作项冻结状态机 | `modules/employee/objects/work-item-state-machine.ts:7-40`、`POST /api/employee-work-items/:id/transition` |
| 机器面上报 | API Key 认证的 wait_event 事件 | `modules/orchestration/orchestration-node-gate-machine.controller.ts:73`（`@Public()` + `GateMachineReportGuard` + `@WriteGuard(scope:'token')`） |
| 出站状态订阅 | HMAC webhook + outbox + 死信重放 | `modules/event-subscriptions/outbound-event-dispatcher.service.ts:1-30`（签名约定在文件头）、`event-subscription.util.ts` |
| 实时状态 | SSE `fromSeq` 断点续传 | `modules/agent/agent-interaction.controller.ts:60`、`runtime/agent-event-stream.contract.ts:15-33`、`dto/agent-interaction.dto.ts:11-40` |
| 外部 agent 调我们 | **stdio MCP + `acf_` API Key**（事实上的 A2A 面） | `packages/mcp-server/src/`，工具分级表 `access-policy.ts:37-110`（35 只读 / 13 可变写 / 19 破坏性 = 67） |

### 2.3 对外协议面现状：有零件，无协议

**已有零件**

- **鉴权**：`acf_` + 64 hex 明文（一次性回显）、只存 sha256、粗粒度 `readonly/trigger/manage` + 细粒度词表（`task:trigger` / `spend:<n>`），见 `modules/api-keys/api-key.util.ts:13-101`。
- **发现（半成品）**：`GET /api/employee-desk/directory` 返回已发布员工 + 有效能力 `E ∩ G`（`EmployeeDeskCapabilityDto`）+ 我的授权状态（`modules/employee/dto/employee-desk.dto.ts:18-90`）；`GET /api/employees/org-tree` 给组织树。
- **委派（隐式）**：`POST /api/employee-desk/:employeeId/sessions`，MCP 侧叫 `employee_chat_start`（`packages/mcp-server/src/tools/employee.ts:122-160`）。
- **轮询**：`GET /api/agent/sessions/:id`；MCP 侧 `agent_session_get`。
- **订阅**：SSE（JWT + 30s 短效 ticket）与出站 webhook（HMAC）。出站信封已带版本与幂等键：`{ event, occurredAt, schemaVersion, deliveryId, data }`（`buildEventPayload`，`EVENT_SCHEMA_VERSION = 1`）。
- **错误语义**：稳定错误码目录已有 20 个 `ORCH_*`、13 个 `AGENT_*`、6 个 `API_KEY_*`（`common/errors/catalog/*.ts`）。
- **任务幂等与来源**：`work_item.dedupe_key`（部分唯一索引 `(employee_id, dedupe_key)`）+ `source ∈ human/trigger/parent/peer` + `parent_work_item_id` 已经就位（`modules/employee/objects/entities/work-item.entity.ts:9-10, 51, 84-90`），外部委派不需要新表。

**明确没有**

| 缺什么 | 证据 |
|---|---|
| Agent Card / 发现文档 / `.well-known` | 全仓 `grep -rniE 'agent-card|agentcard|a2a' apps packages docs` 只命中 ADR-054 §4 的一句「另行立项」 |
| 入站「派一件活」的任务句柄 | 只能开 chat session；没有返回 `taskId + 状态 + 订阅地址` 的受理端点 |
| 调用方 = agent 的身份 | `api_keys` 只绑 `userId`；机器面用「人的 key」跑（`gate-machine-report.guard.ts` 注释原文：key 属主 ≠ 节点属主 ⇒ 403） |
| 跨组织身份 / 联邦 | 无 issuer/subject 绑定、无双向身份、无 agent 证书 |
| 协议版本协商 | `EVENT_SCHEMA_VERSION` 只管出站信封，不覆盖请求面 |
| agent / orchestration 事件可订阅 | `SUBSCRIBABLE_EVENTS` 只有 6 条：`execution.completed/failed/killed`、`executor.offline/online`、`deployment.completed`；`DOMAIN_EVENTS` 里 `executor.registered` / `execution.confirmed` / `capability.changed` 也未开放 |
| 主管向员工派活 | 无工具、无表；`delegate_to_subordinate` 之类命名在全仓不存在 |

---

## 3. 参考库对照

### 3.1 R4（Agent 框架）：会话消息总线 + 子会话 + ACP 协议面

**可借鉴的三层结构**

1. **会话级消息信封**（R4 的 `session/session_messages.py:18-24`）：
   ```python
   message_id / created_at_ms / expect_reply / source_handle / source_session_key / target_session_key
   ```
   配一个 `SessionMessageError` 与 reply timeout 校验；`SendSessionMessageTool` 把消息塞进 `MessageBus`。
   **对我们的意义**：这套字段正好是「谁派的、要不要回、回给谁、多久过期」的最小集合。我们不做自由聊天，但**交接单需要同样的五元组**，否则外部委派无法归因也无法判超时。
2. **子会话有界并发**（R4 的 `agent/subagent.py:279-303`）：`create(task, parent_key, origin_turn_id, origin_message_id, workspace_scope, model_preset, wait)`；`MAX_ACTIVE` 容量闸 + `admission.check()`；返回 `task_id / session_key` 并明确告知父会话「完成时通知你，别重复干」。
   **对我们的意义**：`origin_turn_id + origin_message_id` 就是我们的 `correlation_id + parent_execution_id`（ADR-048）等价物；`MAX_ACTIVE` 对应我们缺的**外部并发配额**（现在只有 `MAX_EVENT_SUBSCRIPTIONS = 200` 与 `spend:<n>`）。
3. **ACP 协议面**（R4 的 `acp/v1.py` / `acp/v2.py`）：连接级 `initialize(protocol_version)` → 返回协商版本 + `Implementation(name,version)` + capabilities（MCP http/sse、session close）；会话 `new_session / list_sessions / resume_session / close_session / set_config_option`；回合 `prompt(content blocks) → stop_reason` 与 `cancel`；流式 `session_update` 推送 `AgentMessageChunk / ToolCallStart / ToolCallProgress / RunningSessionStateUpdate / IdleSessionStateUpdate(stop_reason)`，重连后先 `replay_complete` 再进实时；错误 `-32002 Session not found`、未 `initialize` 先调一律 `invalid_request`。
   **对我们的意义**：这是我们 A2A 最小面**最该抄的骨架**——版本协商、能力声明、会话生命周期、`stop_reason`、重连重放边界标记。我们的 SSE 已经有 `synced` 边界帧（`agent-event-stream.contract.ts:15-23`），语义等价，缺的是把它写成协议。

### 3.2 R5（多智能体协作）：双角色握手 + 显式终止 token

R5 的实现很薄（`utils/enhanced_role_playing.py`，610 行；核心是对其底层角色扮演库 `RolePlaying` 的封装），可借的是**三条约束**而不是架构：

- **角色 = 系统提示 + 工具集**，职责边界写在 prompt 里（`_construct_gaia_sys_msgs`，:182-215）。
- **握手有协议**：助手先向用户侧要指令，完成任务必须只回一个终止 token `<TASK_DONE>`，且明确「未真正解决不得说 done」（:209-210）；不出现 token 就继续下一轮（:272/:303/:342/:372/:415/:458）。
- **运行可中断、可观测**：`STOP_REQUESTED` / `CURRENT_PROCESS` + 日志队列 + 实时流（R5 的 `webapp.py:84-215`）。

**对我们的意义**：`<TASK_DONE>` 这种「双方约定的终止信号」在我们这里是**结构化终态**（`work_item.done` / `node_run.succeeded`），比自由文本 token 强得多——这条不要往回退。反过来它提醒我们两件缺的事：(a) 外部调用方缺少**约定好的完成信号格式**（现在只有 SSE 帧与 webhook 事件，没有"这一轮结束了、结果是这个"的单一封闭语义）；(b) 中止必须能到达对端，我们对内靠 `intervention`，对外还没有 `cancel` 端点。

> 注：R5 的 CodeGraph 索引库文件在本次调研中不可读（`SQLITE_CANTOPEN`），上述结论按其源码目录直读得出，未经索引交叉验证；R1 / R6 / R11 在本轮**未核实**，不作为证据引用。

---

## 4. 缺口清单

排序规则：**P0** = 不做就没有"对外协议"这回事；**P1** = 内部协作闭环缺的那半；**P2** = 需要前置裁决或跨组织前提。

每条六要素：用户可感知价值 / 涉及模块文件 / 协议或数据模型 / 与既有 ADR 的关系 / 工作量 / 风险。

### P0-1 入站委派契约：把「派一件活」变成任务句柄

| 项 | 内容 |
|---|---|
| **用户可感知价值** | 外部系统（别人的 agent、CI、业务系统）调一次就拿到 `taskId`，能查状态、能取消、能被通知；不用开一个 chat 会话靠猜它什么时候干完，也不用解析中文回话 |
| **涉及模块文件** | 新增 `apps/admin-api/src/modules/a2a/`（controller + service + dto）；复用 `modules/employee/objects/work-item.controller.ts`、`work-item.service.ts`、`work-item-state-machine.ts`、`modules/orchestration/orchestration-run.controller.ts`、`dispatch/orchestration-dispatch.service.ts`、`modules/task/task.service.ts`（`trigger`） |
| **协议 / 数据模型** | `POST /api/a2a/tasks` → `202 { taskId, state, pollUrl, subscribeUrl }`；请求 `{ target: {employeeId} | {skill}, objective, inputs, callback?, idempotencyKey, budget?, slaMs? }`。落一行 `work_item`（`created → assigned → running → …`，冻结状态机不改）+ 一行 `orchestration_run`（单节点图）或直接 `agent_run`。**四个字段已经存在，直接复用**：`dedupe_key` 按 `(employee_id, dedupe_key)` 部分唯一索引幂等（`work-item.entity.ts:32-33, 84-85`）、`source` 的既有值域 `human / trigger / parent / peer` 里 **`peer` 就是为同侪委派预留的**（`:9-10`）、`parent_work_item_id` 直接承载委派谱系（`:51`）、`sla_at` 给 SLA（`:90`）。**两个真实约束**：(a) `business_object_id` 必填——纯外部派活也要落一条 `object_type=internal` 的对象记录，否则 ACL 无落点；(b) 若要把 `source` 扩到 `a2a`，`chk_work_item_source` 是 DB CHECK，**必须走迁移**，光改 TS 联合类型不够 |
| **与 ADR-050/051/053/055 关系** | **补齐** ADR-050：050 只定义了"run 怎么跑"，没定义"外部怎么把活递进来"。**必须守住 050 的红线**——不得新建第二套派发/重试/审计引擎，`agent` 节点仍走 `NodeRuntimeService.start` + `AgentSession`，`script/sop` 仍走 `TaskService.trigger`。与 051 不冲突（不接受自由聊天）。与 053 复用（取消写 `orchestration_intervention`）。与 055 无关（那是到 personal 执行器） |
| **工作量** | **M**（受理端点 + 幂等 + 状态映射 + 单测；不含订阅，订阅见 P0-2） |
| **风险** | 双写 `work_item` 与 `orchestration_run` 需要同事务；`P4-Q2`（跨员工成本归属）未决会影响"外部调用方发起时这笔钱记谁" |

### P0-2 agent / orchestration 事件进入出站订阅目录

| 项 | 内容 |
|---|---|
| **用户可感知价值** | 调用方不用轮询：任务进 `running`、`done`、`blocked`、`escalated` 都会收到带 HMAC 的 webhook，溃了还能在死信里重放 |
| **涉及模块文件** | `apps/admin-api/src/common/events/domain-events.ts`、`modules/event-subscriptions/event-subscription.util.ts`（`SUBSCRIBABLE_EVENTS`）、`outbound-event-dispatcher.service.ts`、`outbox-dispatcher.service.ts`、`modules/orchestration/trace-writer.util.ts`（span → 事件桥） |
| **协议 / 数据模型** | 追加至少 4 条：`agent.session.finished`、`agent.session.escalated`、`orchestration.node.run.completed`、`orchestration.run.finished`；载荷复用既有信封 `{ event, occurredAt, schemaVersion, deliveryId, data }`，`data` 带 `taskId / workItemId / state / correlationId / traceId`。订阅端点无需改，只加事件名与 DTO 的 `@IsIn` 值域 |
| **与 ADR 关系** | **补齐** ADR-052（trace 归因是"能查"，订阅是"能推"，052 只做了前者）；与 ADR-053 必须对齐——`escalated` 有事件才能让外部知道"卡在等人批"，而不是无限等 |
| **工作量** | **S**（既有 HMAC / outbox / 死信 / replay 全部复用，只加事件源与值域） |
| **风险** | 事件风暴：`node.run.completed` 在高并发图下量大，需要沿用`MAX_EVENT_SUBSCRIPTIONS` 与逐订阅兜底；`schemaVersion` 仍为 1 时加事件属向后兼容（旧订阅方忽略未知事件名），但**不得改已有事件载荷字段语义** |

### P0-3 Agent Card 发现面

| 项 | 内容 |
|---|---|
| **用户可感知价值** | 外部先 GET 一张卡就知道：这家有什么员工、各自能干什么、支持哪个协议版本、怎么鉴权、回调要什么格式——不用读我们的 OpenAPI 与内部文档 |
| **涉及模块文件** | 新增 `apps/admin-api/src/modules/a2a/agent-card.controller.ts`；数据源复用 `modules/employee/employee-desk.controller.ts`（`GET directory`）、`dto/employee-desk.dto.ts`（`EmployeeDeskCapabilityDto`）、`modules/employee/employee-version.service.ts`（已发布版本 = 能力快照）；错误码 `common/errors/catalog/common.ts` |
| **协议 / 数据模型** | `GET /.well-known/acf-agent`（组织级：`protocolVersion`、`endpoints{createTask,getTask,cancelTask,stream}`、`authSchemes`、`eventEnvelopeVersion`）+ `GET /api/a2a/agents/:employeeId/card`（`{ employeeId, name, title, description, version, capabilities[{key,label}], skills[], limits{dailyRuns, maxConcurrency} }`）。**只暴露已发布 + 我有授权的员工**，能力只列 `E ∩ G`，不泄露未发布版本与内部 capability 全集 |
| **与 ADR 关系** | **新增 ADR**（ADR-054 §4 已把它记为「对外互操作在员工链路打通后另行立项」，本轮属于兑现该立项）；与 050/051/053/055 无冲突。与 ADR-046（员工身份）需要一句对齐：卡片上的身份是**员工**，不是**调用方** |
| **工作量** | **S** |
| **风险** | 能力清单本身就是攻击面（暴露内部工具名）：卡片只列 `Capability.key`（业务语义），不列底层 tool 名；且必须带 `@Public()` 之外的鉴权决策——建议卡片本身也走 API Key，只有 `/.well-known` 的最小元数据公开 |

### P0-4 把 API Key 升为「调用方 agent 身份」

| 项 | 内容 |
|---|---|
| **用户可感知价值** | 外部 agent 的每次调用都能归因到"哪个系统/哪个 agent"，配额与撤销按调用方走，而不是借某个人的 key；出错时能一眼看出是哪个集成方 |
| **涉及模块文件** | `modules/api-keys/api-key.util.ts`、`modules/api-keys/entities/api-key.entity.ts`、`modules/api-keys/api-keys.service.ts`、`modules/auth/strategies/`、机器面范式 `modules/orchestration/transport/gate-machine-report.guard.ts`、`modules/orchestration/orchestration-node-gate-machine.controller.ts:45-62` |
| **协议 / 数据模型** | `api_keys` 增 `principalKind`（`user` / `system` / `agent`）+ `agentRef`（外部标识，如 `org:acme/agent:planner`）+ 能力键词表（复用 `scopes` 空格分词先例，如 `a2a:task:create` / `a2a:task:read` / `a2a:task:cancel`）。沿用 `acf_` 前缀 + sha256 + 一次性明文 + `spend:<n>`。已有 `principalKind` 先例：`agent_thread.principalKind = 'system'`（`CreateEmployeeThreadForSessionInput`，`modules/employee/employee-thread.service.ts:69-89`） |
| **与 ADR 关系** | **补齐** ADR-046 / ADR-047（身份与授权只覆盖"人"和"系统主体"，没有第三类调用方）。**与 ADR-053 有张力**：053 的授权三档是 `owner / manager / ADMIN`，外部 agent 不落在任何一档——必须显式决定"映射到 owner"还是"新增第四档"，**不能默认放行** |
| **工作量** | **M**（含迁移、guard 分流、既有 `@Public()`+token 路由的回归） |
| **风险** | 机器面已有 6 处 `@Public()` + token 路由（executor 回调、execution-callback、task-webhook、orchestration machine 面、sop-collab 执行器面、app 发版 webhook），改 guard 分流必须逐条过 `route-authz-matrix`（`apps/admin-api/src/common/guards/__tests__/route-authz-matrix.spec.ts` + `apps/admin-api/scripts/check-route-authz-matrix.mjs`），否则"一条路由只落进一个具名形态"的判据会被打破 |

### P1-1 主管 → 下属员工的结构化派活

| 项 | 内容 |
|---|---|
| **用户可感知价值** | 主管员工在对话里能说「把这份对账交给小李办，周五前，预算 200」，系统落一张带归属/预算/SLA 的工作项，而不是主管自己干或凭空转述 |
| **涉及模块文件** | `modules/agent/tools/tool-registry.ts`（白名单）、`tool-binder.service.ts`（执行体）、`tools/gate-inventory.ts`（门禁清单）、`modules/employee/evaluation/tool-capability-map.ts`（能力映射，新增 `work.delegate`）、`modules/employee/objects/work-item.service.ts`、`modules/employee/employee-thread.service.ts`（子会话） |
| **协议 / 数据模型** | 新工具 `delegate_work_item(subordinateEmployeeId, objective, inputs, budgetReservation, slaMs)`：`subordinateEmployeeId` **只能从服务端会话上下文 + `employee.managerId` 链推导**（模型参数不可信，仿 `resolve_subordinate_decision` 的 `managerEmployeeId` 只从 `session.contextJson` 读的既有纪律）；落 `work_item`（`assigned`）+ 预算预留（`budget_reserved_ru` 检查点，ADR-049） |
| **与 ADR 关系** | **补齐** ADR-051：051 只裁了 fork/join（同层并行），没裁纵向委派；051 §7「跨员工成本先记发起员工」正好是这里的成本口径。必须显式写死"不做聊天式往返"——派活是一次结构化写入，不是两个 agent 对话 |
| **工作量** | **M** |
| **风险** | 越权链：主管只能派给**直接下属**（`managerId` 一跳），跨级必须拒绝；红档任务必须 `needs_human` 而不是自动派工 |

### P1-2 节点级机器面扩展到「取活 / 认领 / 完成」

| 项 | 内容 |
|---|---|
| **用户可感知价值** | 第三方执行器或外部 agent 能真正认领我们的一次 `node_run` 并在完成后回报，A2A 的双向才闭环（现在机器面只能上报 `wait_event`，不能取活） |
| **涉及模块文件** | `modules/orchestration/orchestration-node-run.controller.ts`（现有 `claim/start/recover/complete`，:69/85/105/126）、`orchestration-node-gate-machine.controller.ts`、`transport/gate-machine-report.guard.ts`、`transport/wait-event-transport.adapter.ts`、`modules/employee/lease/employee-lease.service.ts` |
| **协议 / 数据模型** | 新增机器面 `POST /api/orchestration-node-runs/machine/:id/claim|start|complete`，语义与人工面逐字一致（条件写 + `attempt` 谓词 + fencing token）；认证复用 P0-4 的 agent 身份 + 能力键 `a2a:node:claim` |
| **与 ADR 关系** | **补齐** ADR-053：fencing 契约已存在（旧 token 的 `renew/release/checkpoint` 一律 409 `RESOURCE_LEASE_FENCED`），这里是**把既有语义搬到机器面**，不新造。**不得**给机器面任何 `approval` 路由（现有机器面注释已明确这条：ApiKeyUser 没有 role ⇒ RolesGuard 403） |
| **工作量** | **L** |
| **风险** | 租约 TTL 300s 与长任务冲突（既有结论：长跑必须心跳 `renew`）；外部持有者掉线需要 sweep 兜底（`sweep/orchestration-budget-reclaim-sweep.service.ts` 已有范式） |

### P1-3 委派上下文的结构化交接单（不是自由聊天）

| 项 | 内容 |
|---|---|
| **用户可感知价值** | 派活后能追加约束（截止时间、口径变更），每次追加都能追到"谁在何时改的"，且不会退化成两个 agent 无限对聊 |
| **涉及模块文件** | `modules/agent/agent-interaction.controller.ts`（`messages` 已有 `followup`/`steer` 两模式，:103）、`modules/agent/dto/agent-interaction.dto.ts`、`runtime/agent-event-stream.service.ts`、新增 `a2a_exchange` 投影 |
| **协议 / 数据模型** | 借 R4 的五元组但要收窄：`{ exchangeId, taskId, fromPrincipal, toPrincipal, expectReply, replyBySla, payload }`；`expectReply=false` 为默认（单向追加），`true` 时必须带 `replyBySla` 且**只允许一次回复**（防对聊） |
| **与 ADR 关系** | **与 ADR-051 §6 有直接张力**。若实施，必须新立 ADR 写明「父任务→子任务的单向窄接口，禁止任意主题、禁止无界轮次」，否则**应当否决**——051 已经用四条理由（不可审计/不可复现/成本无上界/无法归因）否决过自由聊天 |
| **工作量** | **M** |
| **风险** | 一旦开放双向就退化成 051 否决的东西；建议先只做 `expectReply=false`，把 `true` 留到有真实需求再加 |

### P1-4 错误语义表对外稳定化

| 项 | 内容 |
|---|---|
| **用户可感知价值** | 外部 agent 能按 `code` 决定重试 / 放弃 / 升级到人，而不是解析中文文案 |
| **涉及模块文件** | `common/errors/catalog/common.ts`（已有 20 `ORCH_*`）、`catalog/employee.ts`、`modules/api-keys/`（6 个 `API_KEY_*`）、新增 `catalog/a2a.ts` |
| **协议 / 数据模型** | 对外只承诺一组稳定码，且**必须能区分这五类**：`IDEMPOTENCY_CONFLICT`（同键不同体）、`TASK_STATE_INVALID`（`WORK_ITEM_STATE_INVALID` 的对外映射）、`RESOURCE_LEASE_FENCED`（你已不是持有者）、`ESCALATED_NEEDS_HUMAN`（红档等人工批，别重试）、`QUOTA_EXCEEDED`。每码带 `retryable: boolean` |
| **与 ADR 关系** | 中立补齐；不改既有码语义（ADR-053 §7「错误码只追加到既有 catalog，不改既有码语义」） |
| **工作量** | **S** |
| **风险** | `ESCALATED_NEEDS_HUMAN` 是我们的特色（红档必须人批），对外必须显式表达，否则外部会把它当超时无限轮询 |

### P2-1 协议版本协商与弃用策略（S）

借 R4 ACP 的 `initialize(protocol_version) → negotiated version`：入站请求带 `A2A-Version` 头，不认识则 `400 UNSUPPORTED_PROTOCOL_VERSION` 并返回支持区间。现在只有出站 `EVENT_SCHEMA_VERSION = 1`，入站零版本概念。

### P2-2 外部并发/费用配额（S）

P1-1 与 P0-1 都会放大外部速率。现有只有 `MAX_EVENT_SUBSCRIPTIONS = 200` 与 `spend:<n>`；缺与 R4 `MAX_ACTIVE` 等价的"每调用方在途任务上限"。

### P2-3 跨组织身份联邦（L）

需要 issuer/subject 绑定、密钥轮换、双向身份。**前置**：本仓与外部企业之间还没有这种契约，属产品决策，不建议本轮动。

### P2-4 共享上下文图（M，仅在确有需求时）

R4 的 context graph 思路。我们已有 `input_snapshot`（fork 快照）+ `agent_thread` 记忆版本；在没有人能说清"跨 agent 共享哪一层上下文"之前不做，否则会与 ADR-051 §1（只继承快照，不继承当前状态）正面冲突。

---

## 5. A2A 对外协议最小可行面

目标：**让别人家的 agent 能调用我们一次，并把结果拿回去**。以下是"不做完这些就不算有协议"的最小集。

### 5.1 发现

- `GET /.well-known/acf-agent`（无鉴权，只有元数据）：`{ protocolVersion, organization, endpoints: { createTask, getTask, cancelTask, stream }, authSchemes: ["bearer-api-key"], eventEnvelopeVersion }`。
- `GET /api/a2a/agents/:employeeId/card`（需鉴权）：员工级能力卡，字段见 P0-3。
- **为什么必须有**：调用方不应该读我们的 OpenAPI 或内部文档才能找到入口；而且是版本协商的落点。
- **最小可接受的替代**：如果不想开 `.well-known`，退而求其次把两个端点写进 `GET /api/employee-desk/directory` 的响应头 + 一个 `GET /api/a2a/` 索引端点。但"外部要靠猜"这件事本身会让集成方成本翻倍。

### 5.2 鉴权

- `Authorization: Bearer acf_<64hex>`，语义见 P0-4：`principalKind='agent'` + `agentRef` + 能力键（`a2a:task:create` / `a2a:task:read` / `a2a:task:cancel`）。
- **不要**允许外部用 JWT（那是人的面）；**不要**允许外部用既有 `manage` 粗桶直接跑（`manage` 覆盖了太多写工具）。
- **必须**带 `spend:<n>` 与每调用方在途上限（P2-2），否则一个外部循环就能打穿预算。

### 5.3 任务

- `POST /api/a2a/tasks`：`{ target: {employeeId} | {skill}, objective, inputs, callback?, idempotencyKey, budget?, slaMs? }` → `202 { taskId, state, pollUrl, subscribeUrl, createdAt }`。
- `GET /api/a2a/tasks/:id` → `{ taskId, state, stateReason?, outputs?, artifacts?, escalatedTo?, slaAt?, updatedAt }`。
- `POST /api/a2a/tasks/:id/cancel` → 复用 `orchestration_intervention`（`action=cancel` + `reason` 必填 + `idempotencyKey`），返回最终状态。
- **状态词表直接用 `work_item` 的八个状态**（`created/assigned/running/blocked/escalated/done/failed/cancelled`），**不要**压扁成 `pending/running/done` 三态——`blocked` 与 `escalated` 承载了"在等人"与"升级给人"这两种必须被外部看见的语义，压扁就等于丢信息。
- 幂等：同 `idempotencyKey` 重复 POST 返回原 `taskId`，零新增行（复用 ADR-050 §6 的既有口径）。

### 5.4 回调 / 轮询

- **轮询**（必需）：`GET /api/a2a/tasks/:id` 是 O(1) 读，必须先有，因为它不依赖外部能否收我们的包。
- **回调**（推荐）：复用 `event-subscriptions` 的既有契约，调用方注册 `callback.url` 拿到 `secret`；我们发 `POST` 带
  `X-AutoCodeFlow-Event` / `X-AutoCodeFlow-Timestamp` / `X-Hub-Signature-256: sha256=HMAC(secret, `${timestamp}.${rawBody}`)`
  （与 `outbound-event-dispatcher.service.ts` 文件头的签名约定逐字节一致，也与 app 发版 webhook 入站校验同款）。
- **至少一次 + 幂等**：outbox 已保证 at-least-once（`MAX_OUTBOX_ATTEMPTS = 20`，退避 5s → 5min），调用方必须按 `deliveryId` 去重；终败进死信并可 `replay`（既有端点）。
- **流式**（可选）：SSE 复用 `fromSeq` + `synced` 边界帧语义，但外部鉴权要换成 P0-4 的能力键（现有 ticket 只给浏览器 30s 用）。

### 5.5 错误语义

| 场景 | HTTP | code | retryable |
|---|---|---|---|
| 同键不同体 | 409 | `IDEMPOTENCY_CONFLICT` | false |
| 非法状态迁移 | 409 | `TASK_STATE_INVALID` | false |
| 目标员工未发布/无授权 | 403 | `EMPLOYEE_GRANT_MISSING` / `EMPLOYEE_NO_EFFECTIVE_CAPABILITY` | false |
| 配额/预算 | 429 / 409 | `EMPLOYEE_QUOTA_EXCEEDED` / `EMPLOYEE_BUDGET_EXHAUSTED` | false |
| 红档等人工 | 200 + `state=escalated` | ——（**不是错误**，是状态） | false |
| 租约被换发 | 409 | `RESOURCE_LEASE_FENCED` | false |
| 版本不支持 | 400 | `UNSUPPORTED_PROTOCOL_VERSION` | false |
| 依赖不可用 | 503 | `DEPENDENCY_UNAVAILABLE` | true |

关键一条：**`escalated` 不是错误**。我们红档必须人批（ADR-051 §4/§6、`brain-decision.service.ts` 的 `markNeedsHuman`），所以外部会看到"任务停住等人"。这必须作为**一等状态**暴露 + `slaAt`，否则调用方只能当超时重试，造成重复派工。

### 5.6 明确不做

- 自由聊天式 A2A 端点（ADR-051 §6 已否决，理由四条，本轮不改）。
- 让外部 agent 直接调我们的内部 agent 工具（工具白名单与能力求值是我们治理的核心，不能被协议面绕过）。
- 跨组织身份联邦（P2-3）。

---

## 6. 与既有 ADR 的关系登记

| 缺口 | ADR-050 | ADR-051 | ADR-053 | ADR-054/055 | 结论 |
|---|---|---|---|---|---|
| P0-1 入站委派 | **补齐**（050 无"受理口"） | 不冲突 | 复用（取消写 intervention） | 无关 | 需新 ADR 或 050 增补 |
| P0-2 事件目录 | 不涉及 | 不涉及 | 对齐（escalated 必须有事件） | 不涉及 | **补齐** ADR-052 |
| P0-3 Agent Card | 不涉及 | 不涉及 | 不涉及 | **兑现** 054 §4 立项 | 需新 ADR |
| P0-4 agent 身份 | 不涉及 | 不涉及 | **有张力**（三档不含外部 agent） | 046/047 补齐 | 需新 ADR 或 053 修订 |
| P1-1 纵向派活 | 不涉及 | **补齐**（051 只裁横向 fork/join） | 复用授权链 | 055 同族（到设备） | 需新 ADR |
| P1-2 节点机器面 | 不涉及 | 不涉及 | **补齐**（语义搬到机器面） | 不涉及 | 053 增补即可 |
| P1-3 交接单 | 不涉及 | **直接冲突风险** | 不涉及 | 不涉及 | 先做单向；双向必须新 ADR 否则否决 |
| P1-4 错误语义 | 不涉及 | 不涉及 | 遵循（只追加不改） | 不涉及 | 无需 ADR |

---

## 7. 验证与验收计划（按级别）

| 级别 | 能证明什么 | 本轮状态 | 下一步要跑什么 |
|---|---|---|---|
| 静态探查 | 代码"看起来是这样" | **本文结论的最高级别** | —— |
| 单测/内存替身 | 分支逻辑成立 | 未跑 | P0-1 幂等/状态映射、P0-4 guard 分流的单测 |
| 真进程内集成 | 持久化、约束、队列行为 | 未跑 | 真 PG + 真 Nest：`POST /api/a2a/tasks` 同 `idempotencyKey` 两次 ⇒ `work_item` 恰好 1 行、`orchestration_run` 恰好 1 行；取消后 `intervention` 恰好 1 行且 `state=cancelled` |
| 浏览器/真机 | 用户路径可达 | 未跑 | 外部调用方视角：拿卡 → 建任务 → 收 webhook → 查结果 |

**必须断言实际副作用的点**（不接受"接口返回成功"）：
1. 同幂等键两次 POST ⇒ `SELECT count(*) FROM work_item WHERE idempotency_key=...` = 1。
2. `cancel` ⇒ `orchestration_intervention` 有且仅有 1 行，`before_state/after_state` 与 `work_item.state` 一致。
3. `escalated` ⇒ 有 `sla_at` 非空 + 恰好 1 条订阅事件，且**没有**自动 `applied`。
4. 机器面 `claim` 后旧 token 的 `renew` ⇒ 409 `RESOURCE_LEASE_FENCED`，且零写行。

---

## 8. 残余与边界

1. **本文全部结论属静态探查级**。ADR-050/051/053 的"已落地"以其各自的实施核实注记 + spec 文件名为准，本轮**未**重放真实进程、未跑浏览器、未跑 `make check`。
2. **R5 的索引不可读**（`SQLITE_CANTOPEN`），其结论来自源码直读；R1 / R6 / R11 本轮未核实，未作为证据引用。
3. **`P4-Q2`（跨员工/跨调用方成本归属）未决**会直接影响 P0-1 的计费归集：外部调用方发起的任务，成本记发起员工（051 §7 口径）还是记调用方账号？建议在 P0-1 的 ADR 里一并拍板。
4. **`P4-Q3`（改派是否允许跨级）未决**会影响 P0-4：外部 agent 的授权若映射到 `owner/manager/ADMIN` 之外，需要先定"第四档"的存在性。
5. **既有机器面的 6 处 `@Public()` + token 路由**是 P0-4 的主要回归面，改 guard 必须逐条过 `route-authz-matrix`；本文未验证这些路由在改造后仍各自只落一个具名形态。
6. **未做的事**：没有改任何代码、没有新增依赖、没有跑迁移、没有动 `Task.dependencies` / `params._dagRunId` / 依赖闸。
