# 架构决策记录（ADR）索引

> 固化历轮开发中“代价高昂才学到”的架构/契约决策。每篇 ADR 记录：背景、决策、后果、被否掉的替代方案。
> 状态：Accepted（现行）/ Proposed（待拍板）/ Superseded（被 ADR-xxx 取代）。新决策按序号追加。最后核对：2026-11-26。

## 写作规则

- 新 ADR 使用 [adr-template.md](adr-template.md)，文件名格式为 `adr-XXX-short-title.md`。
- 只记录会影响后续代码、测试、运维或安全边界的决策；普通实现说明不要写成 ADR。
- 若修改既有决策，优先新增 ADR 并把旧 ADR 标为 `Superseded by ADR-XXX`，避免重写历史。
- 决策必须能落到可验证约束，例如测试、CI 检查、迁移规则、部署 runbook 或代码不变量。

## 索引

| ADR | 标题 | 状态 |
|---|---|---|
| [ADR-001](adr-001-per-execution-callback-token.md) | per-execution 回调 token（域分离 HMAC，v1.&lt;execId&gt;.&lt;exp&gt;.&lt;hmac&gt;） | Accepted |
| [ADR-002](adr-002-scheduler-dual-guard.md) | 调度器多实例双保险：Redis Leader Election + DB 条件 claim | Accepted |
| [ADR-003](adr-003-idempotent-token-issuance.md) | 执行器 per-executor token 幂等签发（startupId 稳态不轮换） | Accepted |
| [ADR-004](adr-004-response-envelope-contract.md) | 全局响应信封 `{code,message,data}` 是所有客户端的隐形契约 | Accepted |
| [ADR-005](adr-005-bundle-same-commit.md) | executor-node 源码与 ncc bundle 必须同 commit | Accepted |
| [ADR-006](adr-006-rbac-same-release.md) | RBAC 收紧与前端门控同批发布 | Accepted |
| [ADR-007](adr-007-config-first-ownership.md) | 多来源配置的优先级必须钉死在契约与测试里 | Accepted |
| [ADR-008](adr-008-mock-vs-reality.md) | 调度/队列/迁移改动的验收必须含真机冒烟 | Accepted |
| [ADR-009](adr-009-log-storage-dual-store.md) | S3 日志驱动的跨存储一致性边界 | Accepted |
| [ADR-010](adr-010-db-claim-dedup-window.md) | 触发去重窗口的语义：TTL 即窗口（renew:false） | Accepted |
| [ADR-011](adr-011-domain-event-bus.md) | 进程内领域事件总线——执行终态副作用与回调主链解耦（ARCH-21，FEAT-07 基座） | Accepted |
| [ADR-012](adr-012-executor-token-safestorage.md) | executorToken safeStorage 加密——三平台差异、basic_text 降级姿态与存量迁移（P0-4） | Accepted |
| [ADR-013](adr-013-project-roles.md) | 项目级角色细化——project_members 成员模型与 viewer/editor/admin 三档角色（AUTH-02） | Accepted |
| [ADR-014](adr-014-oidc-sso.md) | OIDC SSO 单点登录（授权码模式 / 无状态 state / oidcSub 三级绑定 / JIT 开关） | Accepted |
| [ADR-015](adr-015-executor-pull-dispatch.md) | 执行器 pull 模式派发——NAT 内执行器零入站回连（长轮询拉取，弃 WS 反连） | Accepted |
| [ADR-016](adr-016-executor-control-plane-pull.md) | 控制面 pull 通道——部署/停止/卸载/热更新/终止/包推送改走 pull 命令队列（协议 1→2，ARCH-33） | Accepted |
| [ADR-017](adr-017-executor-unique-identity.md) | 执行器唯一标识——设备指纹 + 安装实例盐（`address` 降级为可达性元数据，ARCH-34；阶段 3 已落地：指纹定位 + push 409 / pull 各自成行） | Accepted |
| [ADR-018](adr-018-executor-occupied-vs-running.md) | 心跳区分「已占槽位」与「在跑执行」——新增 `reservedSlots`（协议 3→4，E-01-RPT） | Accepted |
| [ADR-019](adr-019-center-agent-runtime.md) | 中台 Agent 运行时与隔离——独立队列 + 预算闸门 + fail-open 不回灌主链 | Accepted |
| [ADR-020](adr-020-agent-boundary-model.md) | 工具分级与边界闸门——五道检查 + 硬禁用不可配置 + scope 安全默认 | Accepted |
| [ADR-021](adr-021-sop-as-executable-contract.md) | SOP 即可执行契约——文档与契约分离、版本不可变 + contentHash | Accepted |
| [ADR-022](adr-022-executor-agent-arbitrary-code.md) | 执行器 Agent 与「受控的任意代码执行」信任模型变更——权限档位 + 硬闸门 + 默认最保守 | Accepted |
| [ADR-023](adr-023-params-env-injection-contract.md) | params → 子进程 env 的注入口径——字符串回归裸值 + 类型化 `AUTOFLOW_PARAMS_JSON` 通道（协议 4→5，A-11R） | Accepted |
| [ADR-024](adr-024-execution-record-archive.md) | 执行记录归档——保留期之外的 `task_executions` 是留是删（PLAN-BACKEND-ARCHITECTURE §2.2；四选项 + 触发条件 + 本轮不实施） | Proposed |
| [ADR-025](adr-025-audit-log-tamper-evidence.md) | 审计日志不可篡改性——append-only 触发器已是有效控制，不引入哈希链（PLAN-SECURITY-HARDENING §6.1-6.2；五类假阴性 + 实测 TRUNCATE/DBA 绕过边界 + 本轮不实施） | Accepted |
| [ADR-026](adr-026-conditional-state-writes.md) | 状态迁移写必须条件化——四个模块的同一根因（整行回写 / 无前置状态 UPDATE）与六条可验收规则（R32-C3 / R32-C1 / R33-B2 / R33-A2） | Accepted |
| [ADR-027](adr-027-test-double-fidelity.md) | 测试替身必须保真——替身不保真 ⇒ 整类缺陷隐形（FindOperator 求值 / 快照读 / save 逐列 diff / 并发交错钩子 / 未知操作符必须抛错） | Accepted |
| [ADR-028](adr-028-config-secret-at-rest.md) | 配置类密钥的静态加密边界——**接受现状**（现值明文），明确**拒绝**「只加密历史表」的安全剧场，并给出四条重开条件（R83 顺着密钥脱敏数据流发现） | Accepted |
| [ADR-029](adr-029-metadata-addresses-outbound-deny.md) | 出站地址闸的「元数据地址恒拒」契约段——把云元数据地址从 `restricted` 拆出单列，任何 posture/开关都拒，三端从契约派生（R07 裁决方案②） | Accepted |
| [ADR-030](adr-030-executor-token-cross-instance-idempotency.md) | per-executor 令牌签发的**跨实例幂等**——三方案对比（Redis 明文缓存 / hash+DB 幂等键 / 单写者 lease），采纳「确定性派生 + `tokenRotationEpoch` CAS」，否决另两条（R12 P1） | Accepted（设计；落地排下一轮） |
| [ADR-031](adr-031-replay-decision-hoist.md) | replay 决策前移——把「台账写哪一行」从两个判据（`opts.replayApproved` vs `verdict.approvedApprovalKey`）收成一个 per-call `ToolCallContext.ledger`，为 R57 blocked 的 `ToolCallLedger` 接缝清障（5 步计划 + 回滚开关；本轮零业务代码） | Proposed（步骤 1/2/4 已落地；步骤 3/5 另立项） |
| [ADR-032](adr-032-python-switch-posture-parity.md) | python 执行器出站闸的「开关姿态」与契约对齐——开关只放行 `privateIPv4`（原先额外放行 linkLocal/cgnat/unspecified/multicast/reserved，含云元数据 `169.254.169.254`），与 node gitRepo / admin 执行器同构；Step 1–3 已落地（`8f04f468`/`4cf4ebdb`），含失效半径、`PY_EXECUTOR_SWITCH_POSTURE_STRICT` 灰度与「粒度不足 ⇒ 契约层拆分」后续立项（R61 立、R63 落） | Accepted（Step 1–3 已落地；Step 4–5 待办） |
| [ADR-033](adr-033-admin-webhook-posture-parity.md) | admin webhook 出站面的开关姿态与契约同构——开关只解锁 `privateIPv4`，`loopback`/`cgnat`/`benchmark` 任何开关态都拒；覆盖 11 个共享谓词的调用点（事件订阅入站+出站、5 个通知渠道、AI/OIDC 出站），与 node 下载面 / python 闸门结论一致（R66；11 个面的清单 + 失效半径 + 表驱动收敛） | Accepted |
| [ADR-034](adr-034-network-category-table-in-contract.md) | 网络类别表收敛到契约——三份手抄表 + 一层运行时别名（`CATEGORY_ALIASES`）改为「契约 `networkPolicy.categories` → 三端生成物」的编译期同源；收益是**编译期同源而非修行为**（三端决策已逐格一致），admin 保留粗标签靠 `endLabels` 反查（R70；8 处文件 + 5 步计划 + 回滚零风险） | Accepted |
| [ADR-035](adr-035-zip-channel-determination-parity.md) | zip 渠道判定的两端对齐——歧义行「无 codeSource + 有 applicationId + 无 packageUrl」：admin 判 zip（派发期解析不到就失败）、python 判非 zip（照常跑）⇒ 同一行两结论；判定 **admin 侧正确**（契约 CONTRACT.md §2.1/§2.4 两处都是 admin 口径，且 admin 判定时还没有 packageUrl），python 去掉 `packageUrl` 条件对齐（R75；5 步计划，首步先加跨端对照判据） | Accepted |
| [ADR-036](adr-036-localhost-dns-bypass.md) | `localhost` 系主机名**先于 DNS** 拒绝——旧实现只在 DNS 解析到 127.x 时才拒，`*.localhost` 解析到公网即被放行（R80 实测：注入公网解析 ⇒ 4 条用例红）；改用 R79 的零依赖 `isLoopbackHostname` 在 `lookup()` 前短路，并**刻意接受错误码变更**（`SSRF_HOST_DNS_LOOKUP_FAILED` → `SSRF_HOST_DENIED[_PINNED]`）；同族 git/executor 面登记为遗留 | Accepted |
| [ADR-037](adr-037-heartbeat-lower-bound-atomic.md) | 心跳 `runningTaskCount` 的**服务端下限并入同一条 UPDATE**（原子化，消除 count→write 的 TOCTOU）；**否掉**两条热门方案：B「下限改读占坑数」会永久饥饿（I2）、C「claim 与建行同事务」前提不成立（执行行总在占坑前已存在，`scheduler.service.ts:2855` → `task.processor.ts:326`）⇒ 无迁移、无开关、不动派发事务 | Accepted |
| [ADR-038](adr-038-broadcast-occupancy-vs-heartbeat-floor.md) | **同一计数列上的两种相反语义**：广播扇出按每台 `+1`（`executor.service.ts:6034`）但只有一行执行记录（`:5852-5855`）⇒ 未持行目标 `计数1/行数0`（真 PG 实证）；ADR-037 的心跳下限按**行数**取大 ⇒ 看不见广播占坑、会把它抹掉，而 `:6020-6026` 又**依赖**心跳覆写纠正广播少计 ⇒ 两者在同一列上互相抵消 ⇒ **容量少计、可被多派单播**。推荐**方案 B**（独立列 `broadcastReservedCount`，容量 = 两列之和，心跳下限仍只管单播行数）；否掉 A（行语义崩塌）/ C（把超卖写成已声明）/ D（热路径 join + TTL 清理） | Accepted（已实现，步骤 1–5 全部完成） |
| [ADR-039](adr-039-execute-transaction-boundary.md) | `execute` 能否安全再拆？**结论：没有事务可拆** —— `execute`（`tool-executor.service.ts:275` 起，503 行）内**零显式事务**，正确性建立在「单语句 CAS（`agent-approvals.service.ts:788-826`）+ 幂等条件写 + 严格因果顺序（闸门→领取→副作用→台账）」上；否掉 C（凭空引入两个事务 ⇒ 重复执行/审批单永久作废/漏结清，且**三者都静默**）、D（把审批链搬协作者，被 R99 硬裁决禁止）；B 只能抽三个**拒绝**分支（CAS 抽不出去，收益 25–35 行）。⇒ 有界性记入本 ADR，建议**关闭 backlog `execute-further-slimming`** | Accepted（结论=不值得拆） |
| [ADR-040](adr-040-capability-and-merge-rules.md) | Capability 统一模型的**逐字段族合并规则**——标量同名替换 / map 按 key / permission·skill·plugin 追加 / command·MCP 同名整替换 / policy 只收紧 / 无规则默认 ask；`managed` 靠 managed policy 名单 + 引擎不可 disable，**不靠 `scope.locked`**；dump 三栏（分层来源/生效值/凭据占位符）；每族 selftest 反证用例 | Accepted |
| [ADR-041](adr-041-scope-guidance-orthogonal.md) | 治理档位 × 引导强度**正交二维**——`scope.mode`(managed/supervised/self_service) × `guidance.level`(L1/L2/L3)；合法矩阵 `managed⇒L≤2`、危险能力⇒L1、默认 Supervised+L2、L3 需授权；否决"同一事物两面"与三套命名漂移；组合矩阵 3×3 全格断言 | Accepted |
| [ADR-042](adr-042-workbench-vertical-slice.md) | 三端职责 + **纵向切片优先**——Workbench 是第三入口非替换（与现有 56 工具 MCP 反向编排旁路并存）、桌面壳只做窗口/凭证；red V5 证伪切片先用现有 SOP draft/publish 承载方案卡，暂不建注册表/Scope 链/Part 模型/编译 prompt/三档；通过判据=真浏览器 e2e"不填 cron/UUID/glue 拿到报表"；否掉"先建全量注册表" | Accepted |

| [ADR-043](adr-043-inflight-policy-invalidation.md) | 在途策略失效（N14 interrupt）的接线边界——三层已交付(代际 bump + scopedRules + commit 第五闸) + approval policy 实时重读已成立；capability 代际在途中断缺"方案卡→会话 generation 传递契约"(AgentSession 无 generation 字段、workbench 不建会话) ⇒ 暂缓完整接线、固化方案 A(显式传递+setGenerationProvider+作废集合)与重开条件；否决假绿/全局 DENY/混用 approval 指纹 | Accepted |
| [ADR-044](adr-044-enterprise-control-client-autonomy.md) | 企业管控 + 客户端自主工作台的治理边界——硬边界走引擎级 restrict deny（不可被 scope.locked/CLI flag/项目 allow/客户端 enabled:false 撤销），客户端自主限白名单内追加；N21 出域+分级标签/N11 Plan 闸门只收紧/N14 事件 invalidate+wait/N22 中台渠道只追加接收人/N26 CLI 共用策略引擎/N24 P4 待第三方能力触发| Accepted |
| [ADR-045](adr-045-sop-release-four-eyes.md) | 方案卡发布的四眼审批与系统代理发布——业务人员 commit 落 draft 后建 sop_publish 审批单（session.createdBy=user:username 作四眼申请人、contentHash 锚定），主管 grant 端点四眼强制自批校验（phrase 端点禁用），系统代理 consume+publish(publishedBy=agent:tool-call)；业务人员永不拿 publish 权，发布权=指令注入权是 ADR-044 硬边界 | Accepted |
| [ADR-046](adr-046-digital-employee-identity.md) | 数字员工身份与权限——双身份 on-behalf-of（actor=employee_id 定上限、subject=principal_id 定数据边界）；四层 scope `[managed, employee, grant, session]` 扩层不改 any-deny 算法；grant 只收窄（有效能力=岗位∩grant，无记录 403）；记忆按「员工×用户」隔离、不做岗位继承、离职归档走审批 | Proposed |
| [ADR-047](adr-047-digital-employee-phase1-evaluation-and-grants.md) | 数字员工 Phase 1 表结构冻结与四层求值落库——`employee_grant` / `node` / `agent_thread` / `memory` 四张表 DDL 草案；D-42 收窄落库（子集触发器 + 部分唯一索引 + 求值求交）；D-41 隔离落库（归属键 NOT NULL + 域 CHECK + 隔离键前缀索引）；四层求值链路与 reason 码；增量迁移边界与 Phase 2 钩子 | Proposed |
| [ADR-048](adr-048-trigger-provenance.md) | 执行触发来源与执行谱系——不新增触发通道、接口不变，按认证凭证推导 `trigger_source` / `trigger_context` / `correlation_id` / `parent_execution_id`；Agent 必须独立 API Key；MCP 增 `get_execution_progress` / `wait_execution`，不伪造百分比；链深上限与幂等去重 | Accepted |
| [ADR-049](adr-049-agent-checkpoint.md) | agent 节点检查点必须单列前置能力——会话 resume/replay 只是事件重放、不等于图节点检查点；P4-B 派发门禁；原子性/保留/恢复判据与 fail-closed | Accepted |
| [ADR-050](adr-050-graph-vs-task-dag.md) | 显式编排图/边表与任务 DAG 的边界——新建 `orchestration_edge` 事实源，`Task.dependencies` 与 `params._dagRunId` 语义不变；复用调度派发/重试/审计底座，不造第二套引擎 | Accepted |
| [ADR-051](adr-051-fork-join-snapshot.md) | fork 快照继承与 join 三策略——上下文消息 ID/记忆版本/政策版本 + grant 子集 + 预算预留切片；`all` / `any` / `brain`（默认 `brain`）；不做 agent 自由聊天 | Accepted |
| [ADR-052](adr-052-cross-run-trace.md) | 跨 run trace 与触发谱系对齐——沿用 ADR-048 `correlation_id` / `trigger_source`，span 不写敏感 payload，一条业务请求一条可查时间线 | Accepted |
| [ADR-053](adr-053-takeover-reassignment.md) | 暂停/接管/改派的授权与 fencing 契约——授权主体 + fencing token + 审计四元组；禁止绕过 `resource_lease` 旧持有者写入；超时 fail-closed | Accepted |
| [ADR-054](adr-054-client-employee-module.md) | 客户端数字员工原生模块（第三模式）——ModeSwitch 扩为工作台/数字员工/执行器，原生渲染、数据全走中台 employee-desk/agent 接口、复用 acf-console 登录态；员工会话不混入本地 agent 会话栏；console 回归管理面；一期打通使用面（列表/发现/申请/会话对话/审批/节点状态，零新后端），二期本地执行与产物回流另行裁决；否掉工作台内子区与独立外窗扶正 | Accepted |
| [ADR-055](adr-055-employee-dispatch-to-personal-node.md) | 员工会话派活到 personal 执行器与产物回流——会话内受治理工具 dispatch_to_my_node（仅 employee_chat、能力键 node.dispatch、逐工具人工闸、任务/节点双归属收窄）复用 pinned 派发与 D-11 闸，不新造执行通道；修复 task_executions.agentSessionId 列无写入点使产物可回流会话；本地能力目录级授权暂缓另行裁决 | Accepted |
| [ADR-056](adr-056-client-employee-directory-access.md) | 客户端员工目录级本地授权——会话内单目录只读票据：复用 `local.file.read` 与既有票据状态机，`employee_local_file_access.scope`（file/directory，迁移 361）区分范围且不进审计；原生目录选择 + 确认框展示员工名、目录名、可读文件数、合计字节；仅顶层普通文件、扩展名允许表、最多 20 个、单文件读 64 KiB、聚合含标记不超过 15360 字节（后端上限 16384）、按文件名排序并以总截断标记声明内容不完整；持久目录授权、递归遍历、新能力键、服务器读文件均被否 | Accepted |

## DOC-04 覆盖状态

DOC-04 原目标是把历轮关键决策固化为 ADR-001~010。当前已覆盖到 ADR-039，并补充了后续写作模板与索引规则，因此该项视为已完成；后续新增架构决策按模板继续顺延编号。
