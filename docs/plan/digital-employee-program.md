# 数字员工专项规划（Digital Employee Program）

> 状态：**Phase 0 已交付，Phase 1 的中台与 Web 工作台多数切片已交付。客户端员工 C1、C2、C3 单文件问答 v1 与 C4 隔离红队均已在 develop 完成（C4：2026-12-14，真 PG + HTTP 13/13）。**
> 日期：2026-12-12（2026-12-08 更新：Q-01/02/03/07/08/10 已拍板，见 §2.7 与 §6；2026-12-12 方向更新：双模式、分身与层级编排见 [数字员工组织模型 v1](digital-employee-org-model-v1.md)，本文 §1.3 第 1 条与 Q-05 已按 REV-01/REV-03 修订）
> 代码基线：`develop` @ 2026-12-10
> 上游文档：[ADR-040 Scope 合并](../adr/adr-040-capability-and-merge-rules.md) · [ADR-042 工作台垂直切片](../adr/adr-042-workbench-vertical-slice.md) · [ADR-044 企业管控 + 客户端自主](../adr/adr-044-enterprise-control-client-autonomy.md) · [09-permission-profiles](../design/agent-and-deployment/09-permission-profiles.md)

---

## 0. 本文解决什么

前面若干轮讨论把"自动化中台 + 分布式执行器 + Agent 工作台"推到"数字员工"这个方向，但结论散落在对话里。本文做三件事：

1. 把**已经达成一致的决策**固化成可执行的约束（第 2 节 Decision Log）；
2. 把结论落到**领域模型和分阶段计划**（第 3、4 节）；
3. 把**尚未定死的边界**列清楚，标注阻塞关系和需要谁拍板（第 6 节）。

本文不替代 ADR。凡涉及"为什么这样选"的架构级判断，后续应拆成 ADR-046 起的独立裁决。

---

## 1. 定位：数字员工与现有 Agent 工作台的分界

### 1.1 一句话定义

**数字员工是组织的一等被治理实体：有岗位、有权限、有工作区、有记忆、可被多人使用、行为可审计。**

它不是一个更强的 agent，而是把"agent"从会话附属品提升为组织资产。

### 1.2 与现状的差别

| 维度 | 现在的 Agent 工作台 | 数字员工 |
|---|---|---|
| 生命周期 | 会话开始 / 结束 | 常驻，跨会话、跨月 |
| 身份 | 无（或绑当前用户） | 独立实体 ID + 版本 |
| 权限来源 | 当前用户权限 | 四层收窄：`managed`（中台硬策略层，不可被本地突破）∩ `employee`（岗位能力）∩ `grant`（使用授权）∩ `session`（会话授予），详见 §3.4 |
| 记忆 | 会话内上下文 | 四域持久记忆 + 工作事实 |
| 使用者 | 1 对 1 | 多对 1，会话隔离 |
| 触发 | 用户发起 | 用户发起 + cron + 事件 |
| 责任归属 | 模糊 | 审计三元组 + 审批链 |

### 1.3 明确的非目标

- **拟人化分级（REV-01，2026-12-12 修订）**：**表达层拟人、内核层克制**——允许稳定人格、在岗状态、主动汇报与自然语气；不允许情绪表演、无目的寒暄、伪造人类身份。员工既是岗位，也是业务人员眼里的「同事」，两者不矛盾。原「不做情绪、性格、在线状态、主动寒暄」作废。
- **不做员工替代人**：所有高风险动作必须 human-in-the-loop，员工不承担最终决策责任。
- **不做跨公司共享员工**：本期限定单租户内部，ISV 场景另议。
- **不改造 headless 执行器为业务入口**：沿用 ADR-044 N27，`executor-node` / `executor-python` 只做执行，`executor-desktop` 承载业务人员工作台。

---

## 2. 已确认决策清单（Decision Log）

编号规则：`D-xx`。状态列 `已定` = 讨论中确认；`待拍板` = 需要 operator 最终确认。

### 2.1 身份与权限

| ID | 决策 | 理由 / 影响 | 状态 |
|---|---|---|---|
| D-01 | 双身份 on-behalf-of：每次工具调用携带 `actor=employee_id` + `subject=principal_id` | 员工能力上限由岗位定，数据边界由使用者定 | 已定 |
| D-02 | 有效权限 = 员工能力集 ∩ 使用授权 ∩ 会话授予，**取最紧** | 复用 ADR-040 `aggregateDecisions` 的 any-deny 语义 | 已定 |
| D-03 | 权限在**工具调用边界**由策略引擎拦截，不依赖 system prompt | 多人共享后攻击面是"用户诱导员工越权"，prompt 层防不住 | 已定 |
| D-04 | 员工使用授权（`employee_grant`）**独立于中台 RBAC** | 业务人员可能没有中台账号，不能用 project role 推导 | 已定 |
| D-05 | 能力分三档：基线（岗位自带）/ 收窄（需用户有对应权限）/ 敏感（必须二次确认，审批人 ≠ 发起人） | 避免一刀切，也避免全放行 | 已定 |
| D-06 | 员工人格与岗位定义版本化，用户只能写私人记忆，不能改人设 | 防止人格漂移 | 已定 |

### 2.2 客户端形态与节点

| ID | 决策 | 理由 / 影响 | 状态 |
|---|---|---|---|
| D-07 | 客户端三种形态：业务员工位（personal）/ 公共执行节点（shared）/ 未登录通用 agent（不注册） | 未登录无身份，注册后无法归因 | 已定 |
| D-08 | **一个设备 = 一个节点记录**，personal/shared 是 `capability_profile` 属性，不是节点类型 | 避免升级/降级产生重复节点与指纹冲突 | 已定 |
| D-09 | 业务人员登录后**自动注册为 personal 节点**，不自动进公共调度池 | 零摩擦上线，但个人电脑不当公司服务器 | 已定 |
| D-10 | 设备 token 与用户 token **完全隔离**，不互相借权 | 防止"有人登录 → 调度任务拿到此人权限"的提权漏洞 | 已定 |
| D-11 | 派发前硬校验：`task.principal_id == node.owner_user_id`（personal 节点） | 一行校验，防止跨用户派发 | 已定 |
| D-12 | 执行上下文携带四元组 `(device_id, user_id, employee_id, thread_id)` | 同一设备切换两个员工时必须隔离 | 已定 |
| D-13 | 用户不在场（锁屏/退出/合盖）→ 节点 offline，长任务不留在个人机器过夜 | 不占用主人资源 | 已定 |
| D-14 | 兼任（工位兼共享节点）**默认关闭**，需显式开关 + 资源隔离 + 空闲判定 | 默认关闭降低运维复杂度 | 已定 |
| D-15 | 设备指纹必须稳定（`IOPlatformUUID` / `MachineGuid`），注册幂等 | 重装系统不得产生僵尸节点 | 已定 |
| D-16 | 个人节点不纳入"节点在线率"告警，只做活跃度统计 | 否则运维被几百条误告警淹没 | 已定 |

### 2.3 记忆与状态

| ID | 决策 | 理由 / 影响 | 状态 |
|---|---|---|---|
| D-17 | 记忆四域：岗位（共享只读）/ 团队（需审批写入）/ 私人（用户 × 员工）/ 任务（线程级 TTL） | 分层是隔离的基础 | 已定 |
| D-18 | 默认私有，升格到团队记忆需显式审批 + 脱敏 | default-deny | 已定 |
| D-19 | **事实 ≠ 记忆**：工作事实进结构化 `task_board`，不进记忆域 | 把事实当记忆存是最大的泄漏源 | 已定 |
| D-20 | 本地内容默认只进任务记忆或私人记忆，**永不自动进团队记忆** | 防跨用户污染 | 已定 |
| D-21 | 记忆归属「员工 × 用户」关系，**不属于设备**；换设备记忆跟人走 | 换人登录必须看到完全不同的记忆 | 已定 |
| D-22 | 记忆读过滤发生在**检索层**，不靠模型自觉 | 模型不可信 | 已定 |

### 2.4 多会话与并发

| ID | 决策 | 理由 / 影响 | 状态 |
|---|---|---|---|
| D-23 | 不做"一个员工同时和多人聊天"；用**无状态实例 + 共享外部状态** | 有状态多路复用是并发与故障恢复灾难 | 已定 |
| D-24 | 上下文（对话历史、推理）严格按会话隔离，永不共享 | 隐私底线 | 已定 |
| D-25 | 并发串行化按**资源锁**（同一 CRM 记录/浏览器会话），不按员工锁 | 按员工锁会让一个人卡住全公司 | 已定 |
| D-26 | 长任务进队列，会话层只做交互与审批 | 复用现有分布式执行器 | 已定 |

### 2.5 运维与治理

| ID | 决策 | 理由 / 影响 | 状态 |
|---|---|---|---|
| D-27 | 审计三元组 `(employee_id, principal_id, capability_id)` + 参数哈希，无匿名路径 | 责任可追溯 | 已定 |
| D-28 | 离职：grant 失效 → 节点 `orphaned` → **停派新任务** → 管理员处置（回收/注销） | 不能"调度保留无人管" | 已定 |
| D-29 | 退出登录 ≠ 离职：前者 offline + 清用户级本地授权，后者走 orphaned | 语义必须分开 | 已定 |
| D-30 | 节点记录物理归属 `asset_ownership`（corporate/personal/shared_workstation） | 决定离职时能否保留节点 | 已定 |
| D-31 | 账号分配支持批量导入（企微/钉钉/LDAP/CSV） | 上百人手工建账号会拖垮运维 | 已定 |
| D-32 | 员工持久任务必须跑在 shared 节点，不绑个人设备 | 防"员工占着张三电脑跑一夜" | 已定 |

### 2.6 横切工程（来自真栈验收）

| ID | 决策 | 理由 / 影响 | 状态 |
|---|---|---|---|
| D-33 | 执行日志读面开关式收紧：`TASK_LOG_READ_SCOPE=compat\|owner`，默认 `compat` | 行为变更需灰度 | 已定 |
| D-34 | `compat` 模式必须加跨主体读取埋点 + `SUNSET` 截止配置 | 否则 compat 永久化 | 已定 |
| D-35 | `readonly` API Key 能读日志是**语义 bug**，独立修复，不等开关 | readonly ≠ 读一切 | 已定 |
| D-36 | 日志别名 `/api/executions/:id/logs` **不新增**，只修文档；如需统一走 Deprecation 周期 | 双路径并存 = 永久双维护 | 已定 |
| D-37 | `level` 参数文档改为"行号游标"，记命名债（下个 API 版本考虑 `cursor`） | 行为不改 | 已定 |
| D-38 | registry 代际锁：**放弃 NFS 路线**，分布式互斥改 `pg_try_advisory_xact_lock`，文件锁降级为单机优化 | 用文件系统锁解决分布式一致性是选错层 | **已定**（2026-12-08） |
| D-39 | 金额归因：先做"成本可见"（按执行器/应用/项目出粗粒度报表），不做精确归因 | 归因需先定分摊规则，是组织问题 | **已定**（2026-12-08） |
| D-40 | 架构 P1 项：唯一判据是"是否阻塞数字员工"，不阻塞则冻结 | 避免功能债务累积 | 已定（判据） |

### 2.7 2026-12-08 拍板补充

| ID | 决策 | 理由 / 影响 | 状态 |
|---|---|---|---|
| D-41 | 记忆归属「员工 × 用户」（`owner_user_id` 为隔离键），**不做岗位继承**；离职时关键事实经审批归档到 team 域 | 日常隔离最强；岗位继承会让继任者看到前任的私人对话 | **已定** |
| D-42 | `employee_grant` 只能**收窄**员工岗位能力，不能放大；有效能力恒为 `岗位能力 ∩ grant` | grant 一旦能放大就是提权通道，且审计无法归因 | **已定** |
| D-43 | 本地能力授权粒度先做「目录 + 应用」两级；敏感动作由 D-05 的敏感档 + 二次确认兜底 | 动作级授权会让每次对话都弹窗，体验崩坏 | **已定** |
| D-44 | Phase 0 止损判据：demo 跑完若说不出 3 条「员工 vs 应用+定时任务」的实质差异，暂停并复盘抽象 | 避免在错误抽象上重投入 | **已定** |

---

## 3. 领域模型

### 3.1 实体关系

```text
        ┌──────────────┐
        │   employee   │ 数字员工（组织资产）
        └──────┬───────┘
               │ 1:N
        ┌──────▼────────────┐
        │ employee_version  │ 版本化人格/能力/策略
        └──────┬────────────┘
               │
     ┌─────────┼──────────┬─────────────┐
     │         │          │             │
┌────▼────┐ ┌──▼──────┐ ┌─▼────────┐ ┌──▼─────────┐
│ grant   │ │ thread  │ │  memory  │ │ task_board │
│(员工×人)│ │(会话)   │ │ (四域)   │ │ (工作事实) │
└────┬────┘ └──┬──────┘ └──────────┘ └────────────┘
     │         │
     │    ┌────▼─────┐
     │    │   node   │ 执行节点（personal/shared）
     │    └──────────┘
     │
┌────▼─────────┐
│ audit_action │ 三元组审计
└──────────────┘
```

### 3.2 表结构草案

> 命名遵循仓库既有 TypeORM 约定；字段类型为逻辑类型，落地时按 PG 实际类型映射。

**employee**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| project_id | uuid | 归属项目/部门 |
| name | varchar(64) | 岗位名，如"财务小美" |
| avatar | varchar(256) | 岗位头像（不用人脸） |
| current_version_id | uuid | 当前发布版本 |
| status | enum | draft / published / archived |
| created_by / published_by / published_at | | |

**employee_version**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| employee_id | uuid | |
| version | int | 单调递增 |
| persona_prompt | text | 人格与岗位描述（版本化） |
| capability_set | jsonb | 能力 ID 列表（引用现有 capability） |
| memory_policy | jsonb | 各域写入/升格策略 |
| trigger_config | jsonb | cron / event 订阅 |
| approval_policy | jsonb | 哪些能力走 ask |
| changelog | text | |
| status | enum | draft / published / deprecated |

**employee_grant**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| employee_id / user_id | uuid | |
| capability_subset | jsonb | 空 = 员工全部能力 |
| quota | jsonb | `{tokens, runs, minutes}` |
| device_binding | jsonb | 允许的设备指纹列表（空 = 不限） |
| expiry_at | timestamptz | |
| granted_by / granted_at | | |
| status | enum | active / revoked |

**node**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| device_fingerprint | varchar(128) UNIQUE | 稳定硬件 ID |
| machine_token_hash | varchar(128) | 设备身份凭据 |
| owner_user_id | uuid NULL | 当前绑定用户 |
| capability_profile | enum | personal / shared |
| asset_ownership | enum | corporate / personal / shared_workstation |
| status | enum | online / offline / orphaned / revoked |
| resource_limits | jsonb | CPU/内存/并发上限 |
| client_version | varchar(32) | |
| last_heartbeat_at | timestamptz | |

**agent_thread**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| employee_id / user_id | uuid | |
| employee_version_id | uuid | **会话开始时锁定版本** |
| node_id | uuid NULL | 无本地能力时为 NULL |
| status | enum | active / idle / closed |
| context_summary | text | 压缩后上下文 |
| started_at / last_active_at | | |

**memory**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| employee_id | uuid | |
| scope | enum | role / team / private / task |
| owner_user_id | uuid NULL | private 必填 |
| team_id | uuid NULL | team 必填 |
| thread_id | uuid NULL | task 必填 |
| content | text | |
| embedding | vector | |
| sensitivity | enum | public / internal / sensitive |
| source_thread_id | uuid | 溯源 |
| promoted_from | uuid NULL | 升格来源 |
| ttl_at | timestamptz NULL | task 域 |
| created_at | | |

**task_board**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| employee_id | uuid | |
| entity_type / entity_id | varchar | 客户/订单/工单等 |
| state | jsonb | 当前事实快照 |
| version | int | 乐观锁 |
| updated_by_thread | uuid | |

**audit_action**

| 字段 | 类型 | 说明 |
|---|---|---|
| id | bigserial PK | |
| employee_id / principal_id / capability_id | | 三元组 |
| node_id / thread_id | uuid NULL | |
| args_hash | varchar(64) | 参数摘要，不存原值 |
| decision | enum | allow / ask / deny |
| result_status | enum | success / failure / rejected |
| approval_id | uuid NULL | |
| created_at | timestamptz | |

### 3.3 节点状态机

```text
[未注册]
   │ 登录（业务人员）
   ▼
personal:online ──锁屏/退出──▶ personal:offline
   ▲                              │ 重新登录
   └──────────────────────────────┘
   │
   ├──管理员升级──▶ shared:online ◀──┐
   │                    │            │
   │                    └──降级──────┘
   │
   └──主人离职/账号停用──▶ orphaned ──管理员回收──▶ personal(new owner)
                              │
                              └──管理员注销──▶ revoked
```

约束：

- `offline` 只是心跳超时标记，**不改归属**；
- `orphaned` 立即停止派发新任务，在途任务按 `inflight_policy` 处理（参考 ADR-043）；
- `revoked` 不可恢复，`machine_token` 作废，重新注册需管理员审批。

### 3.4 权限求值链路

```text
请求进入
  │
  ├─ 1. 解析 actor(employee) / subject(user) / thread / node
  │
  ├─ 2. 取 employee_version.capability_set          → E
  │
  ├─ 3. 查 employee_grant(user, employee)           → G（无 → 403）
  │
  ├─ 4. 取会话级授予（本地能力，按会话申请）          → S
  │
  ├─ 5. 能力集求交（集合层面收窄，不产出决策）：
  │     effective = E ∩ G ∩ S
  │     E = 岗位能力集，G = grant 授权子集，S = 会话级授予
  │
  ├─ 6. 逐能力策略决策（对 effective 内每条能力）：
  │     aggregateDecisions([managed, employee, grant, session])
  │     → allow / ask / deny（any-deny 生效：任一 deny → deny；
  │       决策集为空回落 ask，fail-closed）
  │
  ├─ 7. deny → 拒绝并审计；ask → 挂起等审批；allow → 继续
  │
  ├─ 8. 节点校验：personal 节点必须 principal == owner
  │
  └─ 9. 执行 → 落 audit_action（三元组 + args_hash + decision）
```

第 6 步是**已有代码的复用点**：`apps/admin-api/src/modules/capability/scope/scope-engine.ts` 的 layers 从 `[managed, project, private]` 扩为 `[managed, employee, grant, session]`，`tighterDecision` 与 `aggregateDecisions` 语义不变。

### 3.5 记忆分域规则

| 域 | 谁写 | 谁读 | 生命周期 | 升格路径 |
|---|---|---|---|---|
| role | 管理员发布（随版本） | 所有使用者 | 随版本 | — |
| team | 员工自动写 + 审批 | 部门内 | 长期 | 由 private 升格 |
| private | 员工自动写 | 仅该 user | 长期 | → team（需审批） |
| task | 员工自动写 | 仅该 thread | TTL 到期 | → private（需用户确认） |

硬规则：

1. 本地内容（文件、剪贴板、本地应用）**只能进 task 或 private**；
2. 跨用户可见的记忆必须带 `sensitivity <= internal`，`sensitive` 永远不能进 team；
3. 检索时先按 `(employee_id, scope, owner)` 过滤，再做向量召回。

---

## 4. 分阶段开发计划

切分原则：每个 Phase 都必须能**独立验收价值**，不做"三个模块一起上线才算完成"的长链。

### Phase 0 · 无人值守数字员工（MVP）

**目标**：验证"员工"这个抽象是否成立——一个配了岗位、能力、定时任务的实体，和现在的"应用"到底有什么区别。

**范围**

- `employee` / `employee_version` 实体与 CRUD
- 版本发布流程（复用现有 draft → publish 审批链）
- `capability_set` 绑定现有 application / SOP / capability
- `trigger_config`：cron + 事件订阅（复用现有 scheduler）
- 执行走 shared 节点（`executor-node`）
- 审计三元组（principal 为 `system:schedule`）

**不做**

- 对话、记忆、grant、personal 节点

**交付物**

- `apps/admin-api/src/modules/employee/`（新增模块）
- admin-web 员工管理页（列表 / 版本 / 发布 / 触发配置）
- 一份可跑的 demo：一个"日报员工"，每天 9:00 抓数据 + 生成日报 + 发通知

**验收标准**

1. 创建员工 → 发布版本 → 挂 cron → 到点在 shared 节点执行 → 审计可按员工/能力查到记录
2. 能力超出岗位集时被 deny（负向用例）
3. 版本回滚不影响在途任务（在途按旧版本跑完）
4. 员工与现有"应用"的差异在 UI 上可见（有岗位、有版本、有审计）

**依赖**：无（纯增量）
**风险**：抽象过度——如果 demo 跑完发现"员工"和"应用 + 定时任务"没有区别，要及时止损，不要硬推

### Phase 1 · 有人值守最小闭环

**目标**：业务人员能像聊天一样用员工，且权限与会话边界正确。

> **进度（2026-12-10）**：Phase 1 的第一个垂直切片「员工工位 v1」已交付，契约与文件边界见
> [employee-desk-v1.md](employee-desk-v1.md)，执行记录见
> [ORCHESTRATION-LEDGER Round 338](../archive/reports/orchestration-ledger.md)。
> 切片范围：`GET /api/employee-desk`（我的可用员工）、`POST /api/employee-desk/:id/sessions`
> （服务端闸门 + `employee_chat` 会话）、`GET /api/employee-desk/:id/sessions`（我的历史），
> 以及工作台「我的员工」入口。
> **明确边界**：`employee_chat` v1 **只有只读工具面**；`scope = {}` ⇒ 资源绑定工具一律拒绝；
> 不做员工使用情况管理面 / 员工市场 / 团队记忆 / 配额计量；工具级 E∩G∩S 求值审计留到下一片。
> 本阶段其余条目（账号体系、设备绑定、personal 节点、私人记忆升格、本地能力按会话申请）仍未交付。
>
> **M2（2026-12-10）**：第二个切片「员工工位 v2 · 受控做事 + 使用情况可见」契约见
> [employee-desk-v2.md](employee-desk-v2.md)——只放开 `notify.send` 一个非只读工具并接用户主体
> 求值门禁（allow/ask/deny，ask 走真审批），管理面新增员工使用情况（会话数 / 使用人数 /
> 决策分布 / 最近会话）。
>
> **M3（2026-12-10）**：第三个切片「审批闭环上 L4 + 可用性收尾」契约见
> [employee-desk-v3.md](employee-desk-v3.md)——用本地 OpenAI 兼容 mock provider 在真栈把
> ask → 批准 → 重放 → 恰好一次发送走到浏览器级，并收窄屏抽屉开关、员工历史接线、
> 错误码文案，给使用情况补时间窗与 CSV 导出。
>
> **M4（2026-12-10）**：第四个切片「员工配额治理 v1」契约见
> [employee-quota-v1.md](employee-quota-v1.md)——Q-04 拍板「取最小 + 独立计量」，
> 把 `employee_grant.quota` 从只存不计量变成 typed 校验 + 开会话闸门 + 工位剩余提示 +
> 拒绝审计；零新表、零迁移。v1 的 v2 续篇见 [employee-quota-v2.md](employee-quota-v2.md)
> （可调整配额 + 真审计 + 真栈浏览器）。
>
> **M5（2026-12-10）**：批量入职切片「数字员工批量授权 v1」契约见
> [employee-grant-batch-v1.md](employee-grant-batch-v1.md)——一次向 ≤200 名已有用户发放
> 同一员工的授权（原子、幂等、审计、浏览器可验收），解百人规模手工点选的瓶颈。
>
> **M6（2026-12-10）**：授权生命周期切片「到期自动失效 + 批量撤销」契约见
> [employee-grant-lifecycle-v1.md](employee-grant-lifecycle-v1.md)——过期 grant 自动转
> `expired`（不再占 active 唯一槽、可立即重新授权）、管理员一次批量撤销 ≤200 人，
> 补齐 D-28 的「授权失效 → 停派新任务」写面与审计。
>
> **M7（2026-12-10）**：私人记忆切片「员工记忆中心 v1」契约见
> [employee-memory-center-v1.md](employee-memory-center-v1.md)——把已存在的 private 记忆
> API 做成工作台可见/可搜/可增/可删的用户入口，写/删留元数据审计，跨用户零泄漏。
>
> **M8（2026-12-10）**：离职治理切片「员工离职治理 v1」契约见
> [user-offboarding-v1.md](user-offboarding-v1.md)——ADMIN 一次软离职：停用账号 +
> 撤销全部 active 员工授权 + personal 节点 orphaned + 关闭在途员工线程 + `user.offboard`
> 审计，账号与审计历史保留。
>
> **M9（2026-12-10）**：授权申请切片「员工授权申请 v1」契约见
> [employee-grant-request-v1.md](employee-grant-request-v1.md)——业务用户发现已发布员工、
> 提交一次申请，ADMIN 队列批准（建 active grant）/拒绝，申请与决定全留审计；
> 补上「没有人主动发授权时，用户如何获得员工」的入口。
>
> **M10（2026-12-10）**：账号导入切片「用户批量导入 v1」契约见
> [user-import-v1.md](user-import-v1.md)——ADMIN 上传 CSV（username/email，≤50 行），
> 后端生成 16 位强初始口令并同事务建号、一次性交付口令 CSV，`user.import` 审计留痕；
> 补 D-31 的账号批量导入面。
>
> **M11（2026-12-10）**：授权体验切片「员工授权体验 v2」契约见
> [employee-grant-experience-v2.md](employee-grant-experience-v2.md)——员工目录按名称/岗位
> 搜索；ADMIN 对授权申请多选批量批准/拒绝（逐条独立事务、可部分成功），补 R347 之后的
> 日常运营效率。
>
> **M12（2026-12-10）**：定时运行可见性切片「员工定时运行可见性 v1」契约见
> [employee-trigger-visibility-v1.md](employee-trigger-visibility-v1.md)——员工详情页
> 显示定时计划与最近 `employee_run` 运行记录（只读）；把已实现的调度器变成可运营、可观测
> 的能力。
>
> **M13（2026-12-10）**：定时运行控制切片「员工定时运行控制 v1」契约见
> [employee-trigger-control-v1.md](employee-trigger-control-v1.md)——ADMIN 停用/启用
> 单条定时计划、立即运行一次，全部留审计；把 R351 的只读面板变成可运营动作面。
>
> **M14（2026-12-10）**：个性化切片「员工收藏与置顶 v1」契约见
> [employee-favorites-v1.md](employee-favorites-v1.md)——用户星标常用员工，工位/目录
> 返回 favorite 且工位收藏优先；收藏是个人偏好，不改变授权语义。
>
> **M15（2026-12-10）**：申请生命周期切片「员工授权申请撤销 v1」契约见
> [employee-grant-cancel-v1.md](employee-grant-cancel-v1.md)——申请人可撤回自己的
> pending 申请（cancelled）、不生成 grant、可重新申请；ADMIN 队列不再出现。
>
> **M16（2026-12-11）**：团队记忆切片「团队记忆升格 v1」契约见
> [team-memory-promotion-v1.md](team-memory-promotion-v1.md)——私人记忆经 ADMIN
> 审批升格为员工团队记忆（sensitive 永不升格），拥有员工 active grant 的用户可读；
> v1 不引入 team 实体，team_id 取员工项目/默认项目。
>
> **M17（2026-12-11）**：团队记忆上下文切片「团队记忆上下文注入 v1」契约见
> [team-memory-context-v1.md](team-memory-context-v1.md)——把已批准团队记忆接入
> 员工对话 system context（private/team 分段预算、失败 fail-closed），补 R355 的
> 「共享可见」到「LLM 可用」最后一段。
>
> **M18（2026-12-11）**：工作事实切片「工作事实看板 v1」契约见
> [employee-task-board-v1.md](employee-task-board-v1.md)——结构化 entity_type/entity_id/state
> 事实快照 + version 乐观锁；事实独立于 memory，拥有员工 active grant 的用户可读写。
>
> **M19（2026-12-11）**：站内通知切片「通知中心 v1」契约见
> [notification-inbox-v1.md](notification-inbox-v1.md)——授权申请批准/拒绝主动生成用户通知，
> 顶栏铃铛未读气泡；v1 只覆盖授权申请结果，不替代审计或 channel 通知。
>
> **M20（2026-12-11）**：通知扩展切片「记忆升格结果通知 v1」契约见
> [memory-promotion-notification-v1.md](memory-promotion-notification-v1.md)——复用收件箱把
> 升格批准/拒绝结果主动送达申请人，补齐 R359 的非目标。

**范围**

- 业务人员账号体系（管理员分配 + 批量导入）
- 设备绑定 + 长期登录态
- personal 节点自动注册（含设备指纹、幂等、状态机）
- `employee_grant` 授权管理（后台）
- 双身份求值（扩展现有 scope-engine 为四层）
- 会话创建与隔离（复用现有 agent runtime）
- 私人记忆（仅 private 域，先不做升格）
- 本地能力按会话申请 + 用户确认
- 客户端工作台改造：联系人列表（通用助手 + 被授权员工）

**不做**

- 团队记忆、task_board、员工主动性、handoff

**交付物**

- 表：`employee_grant` / `node` / `agent_thread` / `memory`(private only) / `audit_action`
- 客户端 personal 节点注册与本地上线
- 权限求值四层扩展 + 负向测试集
- 离职 orphaned 流程（含管理员处置界面）

**验收标准（这一阶段的验收必须到"真机 + 红队"级别）**

1. 业务人员绑定设备 → 登录 → 与员工对话 → 调用本地工具（读文件）→ 用户确认 → 审计可见
2. **跨用户零泄漏**：A 退出、B 登录同一设备，看不到 A 的任何会话与记忆
3. **跨用户派发被拒**：人工向 personal 节点下发他人任务，返回 403 并落审计
4. 退出登录后，用户级本地授权全部失效（重新登录需重新授权）
5. 无 grant 的用户访问员工，返回 403
6. `sensitive` 能力的 `ask` 分支：审批人不能是发起人

**依赖**：Phase 0 的 employee/version 实体
**风险**：这是分水岭。做完这一步"数字员工"在架构上成立；做不完说明多租户隔离的成本被低估了

#### 客户端员工 C1–C4

> 桌面端通过独立的「打开工作台」窗口加载中台工作台。以下四个切片以业务用户在自己的电脑上完成一次真实使用为验收单位。

| 切片 | 交付物 | 验收口径 | 状态 |
|---|---|---|---|
| **C1 设备绑定 + personal 节点** | 客户端长期登录态、稳定设备指纹、幂等注册 `personal` 节点、锁屏/退出转离线 | 同一设备重启/重登不产生重复节点；锁屏或退出后心跳停止，节点转 offline | 已交付（R361：见 `docs/plan/client-employee-device-binding-v1.md`，真栈 3/3） |
| **C2 客户端员工列表** | 桌面工作台「通用助手 + 已授权员工」，中台 `/client-employees` 设备视图 | 员工深链可分享与刷新，有授权可发起 `employee_chat`，无授权返回 403。桌面与 Web 看到同一账户的会话历史 | R362，见 [C2 契约](client-employee-employee-list-v1.md) |
| **C3 本地能力按会话申请** | 桌面员工会话中对单个 UTF-8 文本文件发起临时问答 | 原生确认后读取；批准与拒绝可审计；同账号在线个人节点只能用票据一次；失效后不向模型发送内容 | R364 单文件 v1 已交付，见 [C3 契约](client-employee-local-file-access-v1.md)。目录和应用级授权待交付 |
| **C4 隔离红队** | personal 节点派发校验、同设备 A/B 隔离测试 | 向 personal 节点派发他人任务返回 403 并落审计；A 退出 B 登录同设备，零跨用户会话/记忆泄漏 | 已交付（2026-12-14：local-file 越权审计缺口修复 + D-11 双入口派发闸 + `node.executor` 绑定面；真 PG + HTTP 13/13，详见 `docs/AGENT_HANDOFF.md` 顶部） |

**统一验收场景**：一个业务用户在自己的电脑上登录客户端，让已授权员工读取一个本地文件并拿到回答；全过程有用户确认、有审计、跨用户零泄漏。完成 C1–C4 之前，对外只称"中台 + Web 工作台 Preview"，不称"客户端数字员工已可用"。

### Phase 2 · 多会话与记忆体系

**目标**：多人同时使用同一员工时，上下文不串、事实共享、记忆可控。

**范围**

- 四域记忆完整实现（role / team / private / task）
- 记忆升格审批流
- `task_board` 工作事实层
- 资源锁（同一实体并发写串行化）
- 三层配额（user / employee / node）
- 会话压缩与归档

**不做**

- 员工主动性、员工间协作

**交付物**

- 记忆检索层（先过滤后召回）
- task_board 的乐观锁与冲突提示
- 配额计量与超限降级（拒绝而非静默限流）
- 记忆管理界面：用户可查看/删除"我的私人记忆"

**验收标准**

1. A 与 B 同时与同一员工对话，上下文零交叉（构造交叉提问用例）
2. 员工写入的客户事实，A 和 B 都能在 task_board 看到；A 的私人对话不可见
3. 私人记忆升格到团队需审批，审批记录可查、可撤销
4. 同一客户记录被两个会话并发修改，后到者收到冲突提示而非静默覆盖
5. 配额用尽时返回明确错误码，不静默降级

**依赖**：Phase 1
**风险**：记忆检索的过滤顺序写反（先召回后过滤）就是泄漏，必须有测试守住

### Phase 3 · 主动性与协作

**目标**：员工能按事件主动工作，员工之间能移交。

**范围**

- 员工主动发起会话（事件触发 + 频率上限 + 用户可静音）
- 员工间 handoff（带上下文裁剪）
- 跨员工任务转交（不共享记忆，只传必要上下文）

**验收标准**

1. 事件触发后员工主动推送，同一用户 24 小时内不超过 N 次
2. handoff 后新员工只拿到 `grant` 允许范围内的上下文
3. 被移交方拒绝时，原员工能恢复原状态

**风险**：主动性容易做成骚扰；默认采用「每日一次 + 异常即时」的汇报节奏，用户可调（REV-03）

---

## 5. 横切工程项（不阻塞主线，但要排期）

| 项 | 内容 | 优先级 | 说明 |
|---|---|---|---|
| E-01 | `readonly` API Key 日志读权限修复 | P0 | 语义 bug，独立于开关 |
| E-02 | `TASK_LOG_READ_SCOPE` 开关 + 跨主体读取埋点 + SUNSET | P1 | 见 D-33/34 |
| E-03 | 日志别名文档修正 | P1 | 若任务书是对外交付物，需发更正 |
| E-04 | `level` 参数文档改"行号游标" | P2 | 记命名债 |
| E-05 | registry 锁改 `pg_try_advisory_xact_lock` | P1 | 需先拍板 D-38 |
| E-06 | 文档漂移清理（本轮已发现的 3 处） | P2 | — |

---

## 6. 待定边界（需要拍板）

**2026-12-08 已拍板 6 条**：Q-01 → D-41、Q-02 → D-42、Q-03 → D-43、Q-07 → D-38、Q-08 → D-39、Q-10 → D-44。原表保留供追溯。

| ID | 问题 | 结论 | 状态 |
|---|---|---|---|
| ~~Q-01~~ | 记忆归属粒度 | 员工 × 用户 + 离职审批归档（D-41） | 已定 |
| ~~Q-02~~ | grant 越岗取交集还是并集 | 交集，grant 只能收窄（D-42） | 已定 |
| ~~Q-03~~ | 本地能力授权粒度 | 目录 + 应用两级（D-43） | 已定 |
| ~~Q-07~~ | registry 锁是否放弃 NFS | 放弃，改 PG advisory lock（D-38） | 已定 |
| ~~Q-08~~ | 金额归因粒度 | 只做成本可见（D-39） | 已定 |
| ~~Q-10~~ | Phase 0 止损判据 | 3 条实质差异（D-44） | 已定 |

### 仍需拍板（不阻塞 Phase 0 开工）

| ID | 问题 | 选项 | 我的建议 | 阻塞 | 需要谁定 |
|---|---|---|---|---|---|
| Q-04 | 三层配额（user / employee / node）如何叠加？ | A. 取最小<br>B. 分层独立扣减 | **A 取最小 + 各自独立计量**，报错时指明哪一层先耗尽 | Phase 2 | operator |
| ~~Q-05~~ | 员工主动发起的默认状态 | A. 默认关闭，用户手动开<br>B. 默认开启，可静音 | **REV-03：改为「首次授权时选择汇报节奏」，默认每日一次 + 异常即时，可调** | 已定（2026-12-12） | operator |
| Q-06 | 离职时私人记忆归档的审批人 | 直属主管 / HR / 员工本人（离职前） | 直属主管 + HR 双签 | Phase 1 流程设计 | operator |
| Q-09 | 架构 P1 清单是否冻结 | 需要清单才能判断 | 提供 P1 条目后按"是否阻塞数字员工"逐条分类 | 不阻塞 | operator |

---

## 7. 风险登记

| ID | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R-01 | 记忆跨用户泄漏 | 最高（信任崩塌） | 检索层过滤 + 红队测试 + 默认 deny |
| R-02 | 用户诱导员工越权 | 高 | 工具边界策略引擎，不信 prompt |
| R-03 | 成本失控（每人每会话一实例） | 中高 | 模型分级路由 + 三层配额 |
| R-04 | 人格漂移 | 中 | 版本化 + 发布评审 |
| R-05 | 责任真空（员工做错事谁负责） | 高（产品层） | 审批链 + 审计 + 产品协议明确 |
| R-06 | 节点碎片化（几百台离线节点） | 中 | 个人节点不告警，只统计 |
| R-07 | Phase 1 做不完 | 高 | 先做 Phase 0 验证抽象，避免重投入后返工 |
| R-08 | 抽象过度（员工 = 应用 + 定时任务） | 中 | Phase 0 设止损判据（Q-10） |

---

## 8. 下一步（2026-12-08 拍板后）

1. **Phase 0 拆任务书**：按第 4 节拆成 3 个可独立验收的切片——实体与版本发布 / 触发与执行 / 审计与管理页。现在可以开工，无阻塞项。
2. **E-01 独立 PR**：`readonly` API Key 的日志读权限修复，不等开关。
3. **写 ADR-046**：把 D-01 ~ D-06 + D-41/42 的身份与权限模型固化成正式裁决。
4. **Phase 1 表结构设计**：Q-01~Q-03 已定，可以开始画 DDL 与迁移。
5. **P1 清单**：仍需你提供条目，我按"是否阻塞数字员工"分类。
6. **Q-04 / Q-06**：分别到 Phase 2 / 1 流程设计前再定，不阻塞当前工作。

---

## 附：本文与其他文档的关系

| 文档 | 关系 |
|---|---|
| ADR-040 | 本文 D-02 的求值引擎来源，需扩展 layers |
| ADR-042 | 工作台垂直切片，Phase 1 的 UI 基础 |
| ADR-044 | 企业管控 + 客户端自主，本文 D-07~D-16 的上位约束 |
| 09-permission-profiles | 能力档位模型，本文 D-05 的落地形式 |
| agent-workbench-strategy | 工作台策略，本文是其"数字员工"方向的延伸 |
