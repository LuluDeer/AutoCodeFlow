# ADR-046: 数字员工身份与权限（双身份 on-behalf-of × 四层作用域 × 记忆归属隔离）

状态：Proposed（决策已定；双身份求值与四层 scope 为 Phase 1 落地计划，当前未实现）
- 日期：2026-12-08

## 动机（背景与判据来源）

数字员工被定义为"组织的一等被治理实体：有岗位、有权限、有工作区、有记忆、可被多人使用、行为可审计"（`docs/plan/digital-employee-program.md` §1.1）。与现状"会话附属品、绑当前用户"不同，员工是跨会话、跨月的常驻实体，且多对一被多人使用（plan §1.2）。这带来两个现有单身份模型回答不了的问题：

1. **谁定能力上限、谁定数据边界**：员工能做什么由岗位定，以谁的数据边界去访问由使用者定。现有 scope 链是单用户视角——`[managed, project, private]`（`apps/admin-api/src/modules/capability/scope/scope-engine.ts:3` 层序注释；`apps/admin-api/src/modules/capability/scope/merge-rules.ts:4` 层序注释），没有"岗位实体"与"使用者"两个身份轴的位置。
2. **多人共享后的攻击面是"用户诱导员工越权"**（plan 风险 R-02）：权限若落在 system prompt 或模型自觉上，prompt 层防不住（D-03）。必须在工具调用边界由策略引擎拦截，审计三元组可归因。

本 ADR 固化 plan D-01 ~ D-06、D-41、D-42 的身份与权限模型；求值引擎复用 ADR-040 已定的合并与 any-deny 语义，不另造一套权限体系。plan §1.3 的非目标（不拟人化、不做员工替代人、不跨公司共享、不改造 headless 执行器为业务入口）在本 ADR 中继续成立。

## 决策（方案）

### 1. 双身份 on-behalf-of：actor 定能力上限，subject 定数据边界（D-01）

每次工具调用必须同时携带两个身份：

- `actor = employee_id`：行为代表的员工实体；
- `subject = principal_id`：发起使用的自然人（或 `system:schedule` 等系统主体）。

**职责分工**：

- **actor 定能力上限**：取该员工当前发布版本的岗位能力集 `employee_version.capability_set`（记为 E）。员工能做什么，由岗位版本钉死，不由使用者身份推导。
- **subject 定数据边界**：以使用者身份去访问数据；查 `employee_grant(user, employee)`（记为 G）与会话级授予（记为 S），决定这个使用者能不能用、能用员工的哪些能力、能碰哪台设备。

**求值顺序固定为 actor 先行、subject 后行**：

```text
1. 解析 actor(employee) / subject(principal) / thread / node
2. 以 actor 取岗位能力集 E
3. 以 subject 查 grant G（无记录 → 403）
4. 取会话级授予 S
5. effective = E ∩ G ∩ S
```

**顺序不能颠倒**：若先按 subject 取其个人在中台可见的能力、再套到员工身上，等于把"用户个人权限"当成员工能力来源——岗位发布版本失去上限地位，使用者可以借自己的身份拓宽员工能力；岗位调岗、离职时，能力也无法随岗位版本回收。actor 先行保证"上限由岗位定、使用者只能收窄"这条单调性在求值链上可检查。

审计落 `audit_action` 三元组 `(employee_id, principal_id, capability_id)` + 参数哈希（D-27），actor / subject 缺一即 fail-closed，不存在匿名路径。

### 2. 四层 scope：现有三层扩展为 `[managed, employee, grant, session]`（D-02、D-03）

现有 `[managed, project, private]` 在数字员工语境下扩为四层，**只加层，不改求值算法**：

| 层 | 来源 | 语义 |
|---|---|---|
| `managed` | 中台硬策略名单（沿用现有 `MANAGED_LAYER`，`scope-engine.ts:82`） | 中台下发的强制策略；managed deny 不可被任何下层放行（`evaluatePolicy`，`scope-engine.ts:222-239`） |
| `employee` | `employee_version.capability_set`（E） | 岗位层，取代现有 `project` 层在员工语境中的位置，定能力上限 |
| `grant` | `employee_grant.capability_subset`（G） | 员工 × 使用者授权层；空子集 = 不额外收窄 |
| `session` | 会话级本地能力申请（S） | 会话层，按会话申请与确认，会话结束即失效 |

合并与聚合语义沿用 ADR-040，本 ADR 不改动：

- 层内多条命中与跨层聚合走 `aggregateDecisions`（`apps/admin-api/src/modules/capability/scope/merge-rules.ts:33`），any-deny：任一 deny → deny；否则任一 ask → ask；全 allow → allow；空列表 → ask（fail-closed）。
- 两层决策取最紧走 `tighterDecision`（`merge-rules.ts:25`），收紧度 `allow < ask < deny`。
- 单资源四语义求值 `evaluateSemanticPolicy`（`scope-engine.ts:250`）、多资源聚合 `evaluateAll`（`scope-engine.ts:297`）的行为不变。

求值位置在**工具调用边界**由策略引擎拦截（D-03）：不读 system prompt、不信模型自觉。这条与 ADR-044"硬边界走引擎级 restrict deny、不可被配置/客户端撤销"一致。

**现状定位**：Phase 0 不修改 `apps/admin-api/src/modules/capability/scope/*`；四层扩展是 Phase 1 的落地计划（plan §4 Phase 1"双身份求值（扩展现有 scope-engine 为四层）"），本 ADR 先固化契约，不宣称已实现。

### 3. grant 只能收窄：有效能力恒为 `岗位能力 ∩ grant`（D-04、D-42）

- **有效能力恒为 `E ∩ G ∩ S`，即 effective ⊆ E**。grant 只能从岗位能力集里圈子集，不能新增岗位之外的能力。
- **为什么并集就是提权通道**：若允许 `E ∪ G`，任何一份 grant 都能给岗位增设新能力；岗位发布版本的能力清单不再是上限，管理岗位能力的人对越岗能力失去控制，中台 managed deny 之外多出一条来自授权记录的拓宽路径。
- **为什么审计会因此无法归因**：并集路径下，一条"越岗能力"的生效来源可能是某次 grant 而非岗位。审计三元组记录了 employee / principal / capability，但无法区分"这条能力是岗位自带，还是被授权放大进来的"；事后回答不了"谁放进去的、该不该回收"，责任链断裂。
- **grant 独立于中台 RBAC**（D-04）：业务人员可能没有中台账号，不能用 project role 推导授权；`employee_grant` 是员工 × 人的独立授权记录，不与中台角色表 join 出权限。
- 语义边界：空 grant 子集 = 员工全部岗位能力（不收窄），不等于空集放行；**无 grant 记录 → 403**（plan §3.4 第 3 步）。

### 4. 记忆归属「员工 × 用户」隔离，不做岗位继承（D-06、D-41）

- **隔离键**：private 域记忆以 `(employee_id, owner_user_id)` 为隔离键，`owner_user_id` 必填（plan §3.2 memory 表）；检索时先按 `(employee_id, scope, owner)` 过滤，再做向量召回（plan §3.5 硬规则 3；D-22，模型不可信，读过滤发生在检索层）。
- **为什么不做岗位继承**：若记忆随岗位头衔继承给继任者，前任与员工的私人对话会跨人可见。隔离键必须落在"员工 × 用户"关系上，而不是岗位头衔上；换人登录必须看到完全不同的记忆（D-21）。
- **离职归档走审批**：离职时私人记忆不自动并入继任者、也不自动进团队；关键事实经审批（审批人按 plan Q-06 后续拍板）脱敏后升格到 team 域（D-41）。升格即跨用户可见，必须留审批记录与可撤销轨迹，不做自动归档。
- **记忆不属于设备**：换设备记忆跟人走（D-21）；设备指纹只标识节点，不参与记忆隔离键。
- 使用者只能写私人记忆，不能改人设；人格与岗位定义随 `employee_version` 版本化，会话开始锁定版本（D-06），防止人格漂移。

### 5. 能力档位与版本化人格的边界（D-05）

能力分三档：基线（岗位自带）/ 收窄（需使用者有对应权限）/ 敏感（必须二次确认，审批人 ≠ 发起人）。档位细则落 `09-permission-profiles` 与 ADR-041 的档位 × 引导强度正交矩阵；本 ADR 只锚定一条约束：**档位判定同样在工具调用边界求值**，敏感档的 ask 分支审批人不得是发起人。

## 影响面（后果与代价）

- **正向**：能力上限随岗位版本、数据边界随使用者，两条轴互不架空；岗位调岗/离职时能力随版本回收；审计三元组可归因；私人记忆跨用户零泄漏有隔离键与检索层先过滤后召回兜底。
- **代价**：求值链路比单身份多一次 actor/subject 解析与 grant 查询；四层策略表需要按 ADR-040 dump 三栏（分层来源 / 生效值 / 凭据占位符）标注每层来源；grant 与中台 RBAC 两套授权需要在管理界面与运维文档上说清分界。
- **验收口径**：Phase 1 按 plan §4 的真机 + 红队级别验收——跨用户零泄漏、跨用户派发被拒 403、无 grant 访问 403、退出登录后用户级本地授权全部失效、敏感 ask 审批人 ≠ 发起人。本 ADR 自身只到静态探查级，不证明上述行为已成立。

## 替代方案（被否）

- **单身份（只带 principal_id 或只带 employee_id）**：只带员工 → 数据边界随岗位，多人共享后使用者之间无法隔离；只带用户 → 员工能力上限被用户身份架空，岗位回收失效。双身份是两条轴不可合并的结果。
- **grant 取并集（可放大岗位能力）**：提权通道 + 审计不可归因，见决策第 3 条。
- **记忆按岗位继承**：继任者看到前任私人对话，触碰隐私底线；隔离键必须是员工 × 用户。
- **权限靠 system prompt / 模型自觉**：多人共享后攻击面是用户诱导员工越权，prompt 层防不住（D-03、R-02）；必须引擎边界拦截。

## 回滚

- **四层求值未上线时**：回滚 = 保留现有三层 scope 链，双身份字段不参与求值，员工调用回到既有单身份路径。
- **已上线后**：不允许把 grant 改成并集语义（会重新引入提权通道与归因缺口）；只允许整体关闭 employee / grant / session 三层并落到 fail-closed 默认 `ask`，再由运维按层恢复。
- 记忆隔离键若后续调整，必须走双写迁移期；运行期不允许把 private 记忆改挂岗位继承。

## 分步计划

1. **Phase 0**：employee / version 实体与 cron 执行，审计 principal 为 `system:schedule`；本 ADR 的双身份求值、四层 scope、私人记忆隔离均不在 Phase 0 范围（plan §4 Phase 0"不做：对话、记忆、grant、personal 节点"）。
2. **Phase 1**：接线 actor / subject 解析与 grant 查询；scope-engine layers 扩为 `[managed, employee, grant, session]`（只加层，不改 `aggregateDecisions` / `tighterDecision`）；私人记忆 `owner_user_id` 隔离 + 检索层先过滤后召回；负向测试集覆盖：无 grant → 403、跨用户不可见私人记忆、越岗能力 → deny、敏感 ask 审批人 ≠ 发起人。
3. **Phase 2**：四域记忆完整实现与升格审批；离职归档审批流落地（审批人按 Q-06 拍板后补入）。

## 明确不做

- 不改造 scope-engine 的合并与聚合算法；ADR-040 的字段族规则、any-deny、默认 ask 语义不动。
- 不在本 ADR 定义配额叠加方式（plan Q-04，Phase 2）、员工主动发起默认态（Q-05，Phase 3）、离职归档审批人（Q-06，Phase 1 流程设计前拍板）。
- 不做跨公司共享员工（plan §1.3）；不把 headless 执行器改造为业务入口（ADR-044 N27）。
- 不在 Phase 0 实现 grant、双身份求值与 personal 节点。

## 可验证约束

- **双身份**：工具调用上下文缺 actor 或 subject → fail-closed；审计记录三元组 `(employee_id, principal_id, capability_id)` 齐全。
- **四层收窄**：存在"grant 含岗位外能力 ⇒ 该能力 deny"的断言；managed deny 不可被 employee / grant / session 任何一层放行。
- **记忆隔离**：检索结果按 `(employee_id, owner_user_id)` 过滤；存在"A 登录看不到 B 的 private 记忆"的断言；私人记忆不存在岗位继承代码路径。
- **文档锚点**：本 ADR 引用的函数名与行号以当前 `develop` 代码基线为准。

## 关联

- 计划项：[`docs/plan/digital-employee-program.md`](../plan/digital-employee-program.md) D-01 ~ D-06、D-41、D-42；§3.4 权限求值链路；§3.5 记忆分域规则；§1.3 非目标。
- 相关 ADR：
  - **ADR-040**（[`adr-040-capability-and-merge-rules.md`](adr-040-capability-and-merge-rules.md)）：scope 合并规则与 any-deny / 默认 ask 语义的来源。本 ADR **扩展而非取代**——只在其链上新增 employee / grant / session 三层，`aggregateDecisions`、`tighterDecision` 语义不变；ADR-040 的 managed 名单 + 引擎不可 disable 仍是最高硬边界。
  - **ADR-044**（[`adr-044-enterprise-control-client-autonomy.md`](adr-044-enterprise-control-client-autonomy.md)）：企业管控 + 客户端自主的治理边界。本 ADR **扩展而非取代**——ADR-044 的引擎级 restrict deny、白名单内客户端自主、事件代际在途失效规则继续生效；双身份是在这条硬边界之下补"组织资产身份"这一轴，不改变出站 / 来源白名单 / 在途失效规则。按 N27，`executor-node` / `executor-python` 只做 headless 执行，工作台业务入口在 executor-desktop。
  - ADR-041（治理档位 × 引导强度正交）、ADR-020（工具分级与边界闸门）。
