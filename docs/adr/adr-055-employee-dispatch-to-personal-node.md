# ADR-055: 员工会话派活到 personal 执行器与产物回流

状态：Accepted（首批纵切随本 ADR 落地）
- 日期：2026-12-23

## 背景与动机

ADR-054 二期「打通干活面」含两件事：本地能力进员工会话工具循环、派活到本机 personal 执行器并产物回流会话。本 ADR 裁决派活通道选型并落地首批纵切；本地能力目录级授权只给探查结论（见下），不在本批实现。

探查确认的现状（develop d25cc19）：

- 员工会话工具全在中台运行；`employee_chat` 白名单为只读集 + `notify.send` / `raise_decision` / `resolve_subordinate_decision` 三个受控例外，写工具经 employee_chat 门禁做能力求值（E∩G∩S，allow/ask/deny），未登记能力映射的写工具 fail-closed。
- pinned 派发已存在：`task.executorId` 钉定执行器，D-11 前置闸（`assertPinnedNodeOwner`）在 `TaskService.trigger` 内校验 pinned 执行器关联的 personal 节点 owner 必须等于任务 owner，拒绝 403 + `node.dispatch.denied` 审计；候选过滤保证 broadcast/fleet 不派 personal 节点。
- artifacts 只挂 execution（`execution_artifacts.executionId`）；会话→执行关联列 `task_executions.agentSessionId` 已建（迁移 1790000000040）但**无写入点**——触发上下文只把 agentSessionId 写进 `trigger_context` jsonb，独立列恒 NULL，workbench 按该列查产物摘要恒空。
- 本地能力仅 `local.file.read` 单文件票据：会话外问答、原生确认、短时一次性票据、回答不入会话/记忆，模型无工具。

## 决策

1. **通道选型：会话内受治理工具 + 既有 pinned 派发，不新造执行通道。** 新增工具 `dispatch_to_my_node(taskId, params?)`，仅 `employee_chat` 白名单可见。员工在对话中派活，本质是「以会话用户身份触发其本人已 pin 到 personal 节点的任务」；执行、重试、产物、审计全部复用任务/执行器底座。
2. **治理链五层，全部复用既有面：**
   - 能力层：工具映射能力键 `node.dispatch`，必须在员工有效能力集（E∩G）内，employee_chat 门禁求值；管理员先在能力注册表登记该键并纳入员工发布版本，否则 fail-closed 拒绝。
   - 人工层：`approvalRequired` 逐工具闸（在本机执行脚本属敏感动作，ADR-044 supervised 默认），不随全局写策略放宽。能力策略若同时配 ask 会出现两次审批，推荐能力策略配 allow、由逐工具闸做唯一人工门；策略 deny 仍优先拒绝。
   - 身份层：会话 id 由执行器注入（模型不可控），会话必须是 `employee_chat` 且 `createdBy=user:<id>`；工具不接受 executorId/nodeId/userId 等控制参数，目的地由服务端推导（仿 `notify.send`）。
   - 归属层：任务 `ownerUserId` 必须等于会话用户；任务必须已 pin 执行器且该执行器是会话用户本人的 personal 节点（非 orphaned/revoked）。未 pin、pin 到 shared/他人节点、无主/他人任务一律拒绝，零派发。本工具不做 fleet 调度、不改 pin、不建任务。
   - 派发层：走 `TaskService.trigger`，D-11 前置闸在其内部再验（403 + 审计），`assertCanOperate` 以会话用户主体参与判定；配额/预算仍由会话与任务既有链承担，本工具不新增配额面。
3. **产物回流靠关联列修复，不新增表。** `toExecutionTriggerColumns` 统一写 `task_executions.agentSessionId` 独立列（非 UUID 降 null、回退行清列，绝不阻断触发）。此后会话→执行→`execution_artifacts` 可查，客户端/工位读面按既有产物接口呈现；会话详情挂产物列表的读面不在本批（与中台线二期后端协调，避免双写同一面）。
4. **桌面侧本批零改动。** 派活发生在中台会话工具循环，personal 执行器经既有 dispatch 收任务；客户端只需已绑定的 personal 节点在线。节点离线时执行行按既有 pinned 语义等待/失败，不静默改派 fleet。
5. **本地能力目录级授权：探查结论，暂缓实现。** 单文件票据的安全骨架（原生确认、短时一次性、身份绑定、审计独立）可扩展到目录级，但目录授权引入新的持久授权面（范围、过期、撤销、在途失效 epoch，ADR-044）与桌面原生确认 UX，须单独 ADR 裁决授权模型后再做；本批不借派活通道夹带文件访问。

## 影响面

- 代码：`modules/agent/tools/dispatch-to-my-node.ts`（规格+执行体）、`tool-registry.ts:1630` employee_chat 白名单、`tool-capability-map.ts:31` 能力映射、`tool-binder.service.ts` 注册、`execution-trigger.util.ts` 写列；D-11 闸在 `task.service.ts:3413` 的 trigger 内复用，`task-execution.entity.ts:634` 列定义不变、无迁移。
- 数据/接口：无 schema 变更、无新 HTTP 端点；新能力键 `node.dispatch` 为管理员登记数据。
- 桌面/执行器：零改动，personal 节点经既有 dispatch 收任务。

## 分步计划

1. 本批：ADR + 工具纵切 + agentSessionId 列修复 + 单测（已落地）。
2. 集成验收：真 PG + 真 personal 执行器端到端（派发→执行→产物回会话、跨用户 403 审计）。
3. 后续：会话详情挂产物列表读面（与中台线协调）；目录级本地能力授权单独 ADR。

## 明确不做

- 不做员工临时生成脚本在本机执行、不做 fleet 调度/改 pin/建任务、不做目录级文件授权、不新建 session_artifacts 表、不放开 trigger_task 给 employee_chat。

## 回滚

- 工具面：从 employee_chat 白名单移除 `dispatch_to_my_node` 即停用（能力键未登记时本就 fail-closed）；执行体与映射可随之删除，无数据残留。
- 列修复：`agentSessionId` 写列为纯增量，保留不回滚（回滚会重新造成产物回流恒空）；如需回滚仅还原 util 写列逻辑，存量已写值无害。

## 后果

- 正向：业务人员在员工对话里即可让员工把活派到自己电脑上跑，审批卡、审计、产物回流全在既有链上；`agentSessionId` 列修复同时治好 workbench 产物摘要恒空。
- 代价/边界：只能派**已存在且已 pin** 的本人任务——员工不能临时生成脚本在本机跑（那是本地能力/代码执行面，风险等级不同，另行裁决）；能力键需管理员登记与员工版本纳入，未配置时工具对员工不可用（fail-closed，符合预期）；双审批配置需按决策 2 推荐姿态避免。
- 验收（本批，单测/内存替身级）：归属拒绝路径 trigger 零调用（他人任务、未 pin、shared/他人/吊销节点、控制参数、非 employee_chat）；放行路径 trigger 恰一次且主体/会话正确；`agentSessionId` 列落值与非 UUID 降 null。真 PG/真执行器端到端（派发→本机执行→产物回会话、跨用户 403 审计行）待集成验收，不以单测代替。

## 替代方案（被否）

- **本地能力票据扩展为通用执行通道**：票据模型为单文件只读问答设计，扩展到任意任务执行等于新造执行协议与桌面执行面，绕开任务/执行器底座的重试、产物、审计，风险与工作量都更高。
- **放开 `trigger_task` 给 employee_chat**：该工具无归属收窄（任意 taskId），等于员工可触发他人/生产任务，违反授权只收窄；且无能力键映射会被门禁 fail-closed，硬放行需拆治理。
- **员工会话直连桌面 IPC 派活**：会话在中台运行，桌面不在线即断链；且绕开 D-11 与任务底座，审计与产物无落点。
- **新建 session_artifacts 关联表**：`agentSessionId` 列已存在且语义正确，修写入点即可；新表是重复事实源。

## 关联

- ADR-054（客户端数字员工第三模式，二期范围）、ADR-044（企业管控 + 客户端自主）、ADR-047（员工身份/授权/node 表）、ADR-048（触发来源与谱系）
- D-11 personal 节点派发闸（C4-b/C4-d）
