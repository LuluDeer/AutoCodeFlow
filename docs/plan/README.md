# 专项规划与任务书索引（docs/plan/）

> **受众**：参与功能演进、架构评审与需求追溯的维护者与贡献者。
> **状态**：内部 · **最后核对**：2026-12-17
> 本目录归集各领域的专项规划、契约任务书与指标口径；对外产品定位与路线图请阅读 [POSITIONING.md](../POSITIONING.md) 与 [ROADMAP.md](../ROADMAP.md)。

---

## 一、工作台策略与运营指标

| 文档 | 主题 |
|---|---|
| [agent-workbench-strategy.md](agent-workbench-strategy.md) | 业务工作台受众定位、交互收敛与能力治理策略 |
| [agent-workbench-ops-runbook.md](agent-workbench-ops-runbook.md) | 业务工作台运营分工与 SLA 值班手册 |
| [guided-capability-mode.md](guided-capability-mode.md) | 引导式能力编排模式（以业务语言串联审批与交付） |
| [approval-lost-wakeup-fix.md](approval-lost-wakeup-fix.md) | 审批通过后丢失唤醒竞态的专项修复方案 |
| [ttfv-funnel-instrumentation.md](ttfv-funnel-instrumentation.md) | 首次成功漏斗（TTFV）埋点设计与匿名化方案 |
| [north-star-business-confirmed.md](north-star-business-confirmed.md) | 北极星指标「被业务确认」的判定口径 |
| [north-star-enablement.md](north-star-enablement.md) | 北极星指标与 TTFV 漏斗生产启用手册 |
| [w4-retention.md](w4-retention.md) | W4 实例留存先行指标口径与复算方法 |
| [sop-success-rate.md](sop-success-rate.md) | SOP 成功率与人工接管率先行指标口径 |
| [metrics-health.md](metrics-health.md) | 先行指标健康度判定规则 |
| [metrics-health-collect.md](metrics-health-collect.md) | 先行指标健康度统一采集入口 |

---

## 二、数字员工基础：工位、授权、配额、记忆与治理

| 文档 | 主题 |
|---|---|
| [digital-employee-program.md](digital-employee-program.md) | 数字员工专项规划总览：定位、领域模型与分阶段计划 |
| [digital-employee-phase0-tasks.md](digital-employee-phase0-tasks.md) | 无人值守数字员工（MVP）切片划分与验收清单 |
| [employee-desk-v1.md](employee-desk-v1.md) | 员工工位 v1：数字员工可用闭环任务书 |
| [employee-desk-v2.md](employee-desk-v2.md) | 员工工位 v2：受控调用与使用情况可见任务书 |
| [employee-desk-v3.md](employee-desk-v3.md) | 员工工位 v3：审批闭环与可用性收尾任务书 |
| [employee-favorites-v1.md](employee-favorites-v1.md) | 常用员工收藏与置顶任务书 |
| [employee-grant-request-v1.md](employee-grant-request-v1.md) | 员工目录发现、授权申请与审批任务书 |
| [employee-grant-cancel-v1.md](employee-grant-cancel-v1.md) | 待审员工授权申请撤回任务书 |
| [employee-grant-batch-v1.md](employee-grant-batch-v1.md) | 数字员工批量授权任务书 |
| [employee-grant-lifecycle-v1.md](employee-grant-lifecycle-v1.md) | 授权生命周期：到期自动失效与批量撤销 |
| [employee-grant-experience-v2.md](employee-grant-experience-v2.md) | 员工授权目录搜索与批量审批任务书 |
| [employee-quota-v1.md](employee-quota-v1.md) | 员工授权配额治理 v1：成本边界与强制校验 |
| [employee-quota-v2.md](employee-quota-v2.md) | 员工授权配额治理 v2：动态调整与审计留痕 |
| [employee-quota-layers-p2-tasks.md](employee-quota-layers-p2-tasks.md) | 三层配额（user / employee / node）独立计量与取最小任务书 |
| [employee-quota-followup-budget-link-v1.md](employee-quota-followup-budget-link-v1.md) | 三层配额余量口径收尾与工作项预算预留接线 |
| [employee-memory-center-v1.md](employee-memory-center-v1.md) | 私人记忆中心：查看、搜索、新增与删除任务书 |
| [team-memory-promotion-v1.md](team-memory-promotion-v1.md) | 私人记忆经审批升格为团队记忆任务书 |
| [team-memory-context-v1.md](team-memory-context-v1.md) | 团队记忆上下文注入员工对话任务书 |
| [memory-promotion-notification-v1.md](memory-promotion-notification-v1.md) | 记忆升格审批结果主动通知任务书 |
| [employee-memory-four-domains-p2-tasks.md](employee-memory-four-domains-p2-tasks.md) | 四域记忆（private / team / role / task）完整实现任务书 |
| [employee-task-board-v1.md](employee-task-board-v1.md) | 员工工作事实看板：结构化状态与乐观锁任务书 |
| [employee-trigger-visibility-v1.md](employee-trigger-visibility-v1.md) | 员工定时触发计划与最近运行可见性任务书 |
| [employee-trigger-control-v1.md](employee-trigger-control-v1.md) | 员工定时触发启停与立即运行控制任务书 |
| [notification-inbox-v1.md](notification-inbox-v1.md) | 站内通知中心：审批结果主动送达任务书 |
| [user-import-v1.md](user-import-v1.md) | 用户 CSV 批量导入与一次性初始口令交付任务书 |
| [user-offboarding-v1.md](user-offboarding-v1.md) | 离职治理：停用账号、回收授权、节点脱管与审计留痕 |

---

## 三、数字员工组织模型与显式编排

| 文档 | 主题 |
|---|---|
| [digital-employee-org-model-v1.md](digital-employee-org-model-v1.md) | 数字员工组织模型 v1：双模式界面、分身、主脑裁决与层级编排 |
| [employee-clone-p1-tasks.md](employee-clone-p1-tasks.md) | 分身与隔离、主脑裁决与待裁决视图任务书 |
| [employee-p1.5-design-lock.md](employee-p1.5-design-lock.md) | 双模式三界面信息架构与工作台驾驶舱最小面设计锁 |
| [employee-work-item-readmodel-p15-tasks.md](employee-work-item-readmodel-p15-tasks.md) | 工作项读模型名称回填与前端展示任务书 |
| [employee-business-object-lease-p2-tasks.md](employee-business-object-lease-p2-tasks.md) | 业务对象、工作项与资源租约（Fencing Token）任务书 |
| [employee-grade-org-p3-tasks.md](employee-grade-org-p3-tasks.md) | 员工级别、直属主管管理链校验与组织树只读视图任务书 |
| [employee-manager-approval-p3b-tasks.md](employee-manager-approval-p3b-tasks.md) | L2 主管审批直接下属裁决与并发唯一约束任务书 |
| [employee-budget-allocation-p3c-tasks.md](employee-budget-allocation-p3c-tasks.md) | 逐层预算分配、预留/结算/释放与层级耗尽任务书 |
| [employee-orchestration-p4-tasks.md](employee-orchestration-p4-tasks.md) | 显式编排图：节点类型、Fork/Join、检查点与图 API 任务书 |
| [employee-orchestration-transport-tasks.md](employee-orchestration-transport-tasks.md) | 显式编排真传输层：会话接线、完成回写与对账任务书 |

---

## 四、客户端员工、契约与桌面瘦身

| 文档 | 主题 |
|---|---|
| [client-employee-device-binding-v1.md](client-employee-device-binding-v1.md) | 客户端个人节点：设备指纹、幂等注册、心跳与下线契约 |
| [client-employee-employee-list-v1.md](client-employee-employee-list-v1.md) | 客户端员工列表、工作台深链与跨端会话历史 |
| [client-employee-local-file-access-v1.md](client-employee-local-file-access-v1.md) | 客户端只读本地文件访问：OS 选择器、原生确认与能力审计 |
| [contract-closure-v1.md](contract-closure-v1.md) | 契约收口：MCP 审批范围透传与 API 文档中文化 |
| [desktop-package-slimming.md](desktop-package-slimming.md) | 桌面安装包瘦身：首装最小化、运行时按需下载与体积硬闸 |

---

## 五、能力面缺口调研（R38）

| 文档 | 主题 |
|---|---|
| [r38/gap-skill-marketplace.md](r38/gap-skill-marketplace.md) | 技能市场：可发现 / 可安装 / 可版本化 / 可校验 / 可撤销五维缺口与 P0 清单 |
| [r38/gap-a2a-collab.md](r38/gap-a2a-collab.md) | A2A 协议面与多 agent 协作：入站委派契约、Agent Card 发现与对外最小可行面 |
| [r38/gap-app-authorization.md](r38/gap-app-authorization.md) | 应用授权与凭据隔离：应用注册表、用户级凭据库、凭据代理与统一撤销 |

---

## 六、历史迭代记录

- [rounds/](rounds/README.md) — 历史阶段复盘记录与自治循环状态卡索引。
