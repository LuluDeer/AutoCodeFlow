# AutoCodeFlow 文档中心

> 本文件是 `docs/` 的**唯一入口**。按「我要做什么」找路径，不要凭文件名猜。
> 当前发布：**v2.5.0**（2026-12-07）· 桌面 **desktop-v1.12.3** · 最后核对：2026-12-10 · 维护规则见文末。

---

## 一、按角色选路线

| 你是谁 | 从这几篇开始 |
|---|---|
| **运维 / 自动化工程师（主用户）** | [产品总览](atlas/00-overview/01-product-overview.md) → [快速上手](quickstart.md) → [任务生命周期](atlas/04-flows/task-lifecycle.md) → [执行器](atlas/01-apps/executor-node/README.md) |
| **第一次接触项目** | `./scripts/demo.sh` → [快速上手](quickstart.md) → [产品定位](POSITIONING.md) → [路线图](ROADMAP.md) |
| **管理员 / 员工治理（Preview）** | [数字员工专项规划](plan/digital-employee-program.md) → [员工模块](atlas/01-apps/admin-api/modules/employee.md) → [工作台模块](atlas/01-apps/admin-api/modules/workbench.md) → [记忆模块](atlas/01-apps/admin-api/modules/memory.md) |
| **业务人员 / 流程负责人** | [产品总览](atlas/00-overview/01-product-overview.md) → [工作台契约](design/workbench-contract.md) → [业务工作台策略](plan/agent-workbench-strategy.md) → [数字员工专项规划（Preview）](plan/digital-employee-program.md) |
| **要部署到生产** | [部署指南](deployment.md) → [运维手册](operations.md) → [发布检查清单](release-checklist.md) → [升级手册](UPGRADING.md) |
| **要开发后端模块** | [开发指南](development.md) → [新增 API 模块](atlas/08-workflows/add-new-api-module.md) → [数据实体](atlas/03-data/README.md) |
| **要开发前端页面** | [开发指南](development.md) → [新增 Web 页面](atlas/08-workflows/add-new-web-page.md) → [admin-web 拆解](atlas/01-apps/admin-web/README.md) |
| **要接 SDK / CLI / MCP** | [SDK 指南](sdk-guide.md) → [CLI 用法](atlas/05-interfaces/cli.md) → [MCP 工具](atlas/05-interfaces/mcp-tools.md) |
| **要排查线上问题** | [运维手册·故障排查](operations.md) → [已知问题](atlas/08-workflows/troubleshooting/known-issues.md) → [可观测性](observability/README.md) |
| **AI Agent 接任务** | [任务认领板](PLAN-CLAIMS.md) → [任务卡规范](atlas/08-workflows/task-board/README.md) → [会话交接](AGENT_HANDOFF.md) → [多 Agent 审计循环](AGENT-SWARM-PLAYBOOK.md) |

---

## 二、文档地图

### 2.1 核心文档（长期维护，改代码要同步改）

| 文档 | 内容 |
|---|---|
| [quickstart.md](quickstart.md) | 一键 demo（隔离栈）+ 手动 Docker / 源码路径 |
| [deployment.md](deployment.md) | 部署形态、环境变量、升级与回滚 |
| [operations.md](operations.md) | 日常运维、备份恢复、扩容、故障排查 |
| [agent-grant-governance.md](agent-grant-governance.md) | 会话级免审授权：状态判断、巡检、撤销、导出与审计 |
| [development.md](development.md) | 本地开发、测试、代码规范 |
| [UPGRADING.md](UPGRADING.md) | 升级手册：v1.15 → v2.x 迁移矩阵与破坏性变更、回滚判据 |
| [api-reference.md](api-reference.md) | REST 端点契约、认证、错误码 |
| [sdk-guide.md](sdk-guide.md) | 双 SDK 能力矩阵与用法 |
| [app-development-guide.md](app-development-guide.md) | 应用与任务脚本开发 |
| [autoapp-skill.md](autoapp-skill.md) | 自动化应用开发 Skill（平台侧原文，与 `skills/` 同源） |
| [release-checklist.md](release-checklist.md) | 发版逐项核对 |
| [rollback-semantics.md](rollback-semantics.md) | 两种 rollback 端点语义对照 |
| [POSITIONING.md](POSITIONING.md) | 产品定位与「不做清单」 |
| [ROADMAP.md](ROADMAP.md) | 开源路线图：阶段 / P0–P2 / 指标 |
| [RELEASE-NOTES-ssrf-posture.md](RELEASE-NOTES-ssrf-posture.md) | 历史发版公告：SSRF 出站闸收紧（随 v2.3.0 发布） |

### 2.2 架构图谱（Atlas — 一棵树、多个小文件）

[`atlas/`](atlas/README.md) 是全项目结构 / 功能 / 关系的彻底拆解，按目录分九层：

| 目录 | 覆盖 |
|---|---|
| [00-overview](atlas/00-overview/) | 产品定位、系统架构、仓库布局、技术栈、核心概念 |
| [01-apps](atlas/01-apps/) | 7 个应用逐一拆解（admin-api / admin-web / 三执行器 / 双私服） |
| [02-packages](atlas/02-packages/) | `packages/*` 全部可复用包 |
| [03-data](atlas/03-data/) | 数据实体逐一拆解 + 迁移机制 + ER 图 |
| [04-flows](atlas/04-flows/) | 跨服务关键流程（时序图） |
| [05-interfaces](atlas/05-interfaces/) | REST / MCP / CLI / SDK 对外接口地图 |
| [06-infra](atlas/06-infra/) | 部署、compose、CI、环境变量、脚本 |
| [07-testing](atlas/07-testing/) | 测试策略与各应用测试 |
| [08-workflows](atlas/08-workflows/) | 面向人的工作流、任务板、故障记录 |

### 2.3 设计与决策

| 目录 / 文档 | 内容 |
|---|---|
| [adr/](adr/README.md) | 架构决策记录（ADR-001 ~ ADR-047），**改架构前必读** |
| [design/agent-and-deployment/](design/agent-and-deployment/README.md) | Agent 与部署设计（14 篇，含执行器 GUI 跨平台） |
| [design/desktop-self-contained-runtime/](design/desktop-self-contained-runtime/DESIGN.md) | 桌面端自包含运行时 |
| [design/python-task-upload-and-multiversion/](design/python-task-upload-and-multiversion/) | Python 任务上传与多版本 |
| [design/console-redesign-2026-11.md](design/console-redesign-2026-11.md) | 中台「执行总览 / 工作台」全面重构设计稿（实现中，与代码冲突时改实现） |
| [design/dashboard-contract.md](design/dashboard-contract.md) | 执行总览（/dashboard）行为契约与测试钉子 |
| [design/workbench-contract.md](design/workbench-contract.md) | 工作台（/workbench）行为契约与测试钉子 |
| [requirements/python-task-upload-and-multiversion/](requirements/python-task-upload-and-multiversion/REQUIREMENTS.md) | 需求文档 |
| [../design-system/brand/](../design-system/brand/README.md) | 品牌视觉资产与生成方式 |

### 2.4 运维、安全与容量

| 文档 | 内容 |
|---|---|
| [observability/README.md](observability/README.md) | Prometheus 抓取、Grafana、告警规则与 runbook |
| [observability/alerting-rules.yml](observability/alerting-rules.yml) | 告警规则事实源（脚本会读取校验） |
| [observability/grafana-dashboard.json](observability/grafana-dashboard.json) | Grafana 面板 |
| [health-baseline.md](health-baseline.md) | 全仓健康基线（`npm run health:snapshot` 生成，勿手改数字） |
| [ARCH-MULTI-INSTANCE-MATRIX.md](ARCH-MULTI-INSTANCE-MATRIX.md) | 多实例行为矩阵 |
| [DB-LEAST-PRIVILEGE.md](DB-LEAST-PRIVILEGE.md) | 数据库最小权限角色方案 |
| [CAPACITY-WHITEPAPER.md](CAPACITY-WHITEPAPER.md) | 容量边界白皮书 |
| [compliance-baseline.md](compliance-baseline.md) | 合规基线：等保映射、日志留存、分类分级、模型出域 |
| [SECURITY-REDLINE-CHECKLIST.md](SECURITY-REDLINE-CHECKLIST.md) | 安全红线回归清单 |
| [DEPENDENCY-REVIEW-LOG.md](DEPENDENCY-REVIEW-LOG.md) | 依赖审计豁免的到期复查记录（常设追加） |
| [LICENSE-EXCEPTIONS.md](LICENSE-EXCEPTIONS.md) | MIT 子包独立性论证与许可例外裁定（DEP-06，含复核日） |

### 2.5 教程

[`tutorials/`](tutorials/index.md) — 五篇按真实上线顺序编排，可独立阅读也可连读。

### 2.6 协作与流程（Agent / 多会话）

| 文档 | 内容 |
|---|---|
| [PLAN-CLAIMS.md](PLAN-CLAIMS.md) | **多会话并行认领唯一事实源**（含迁移时间戳分配表，脚本读取）；2026-11 及更早的变更日志已[归档](archive/plans/plan-claims-changelog-2026-11.md) |
| [AGENT_HANDOFF.md](AGENT_HANDOFF.md) | 跨会话交接与状态快照（滚动保留近 30 天；更早的见[归档](archive/handoffs/agent-handoff-2026-11.md)） |
| [AGENT-SWARM-PLAYBOOK.md](AGENT-SWARM-PLAYBOOK.md) | 多 Agent 审计-修复循环：五域划分 / 写冲突规则 / 验证矩阵 |
| [OPEN-DECISIONS.md](OPEN-DECISIONS.md) | 待决策清单（需人拍板，带证据出处与选项代价） |
| [VERIFY-MATRIX.md](VERIFY-MATRIX.md) | 真机验证矩阵（按变更类型必跑） |
| [audit-playbook.md](audit-playbook.md) | 常态化审计/优化编排手册 |
| [feature-dev-workflow.md](feature-dev-workflow.md) | 新功能开发 checklist |
| [DOCS-STYLE.md](DOCS-STYLE.md) | 文档写作与维护规范（分层 / 文首三行 / 链接 / 图片 / 归档） |
| [skills/](skills/README.md) | 面向 AI 助手的可复用任务规范（Python 任务包与任务模板） |

**专项计划**（`plan/`，每条仍在推进或作为口径依据）：

| 文档 | 内容 |
|---|---|
| [agent-workbench-ops-runbook.md](plan/agent-workbench-ops-runbook.md) | 业务工作台运维手册 |
| [agent-workbench-strategy.md](plan/agent-workbench-strategy.md) | 业务工作台策略：受众定位与能力治理 |
| [guided-capability-mode.md](plan/guided-capability-mode.md) | 引导式能力编排（业务语言串审批与交付） |
| [ttfv-funnel-instrumentation.md](plan/ttfv-funnel-instrumentation.md) | TTFV 首次成功漏斗埋点方案 |
| [north-star-business-confirmed.md](plan/north-star-business-confirmed.md) | 北极星「被业务确认」判据 PM 拍板 |
| [north-star-enablement.md](plan/north-star-enablement.md) | 北极星 / TTFV 生产启用 runbook |
| [approval-lost-wakeup-fix.md](plan/approval-lost-wakeup-fix.md) | 审批 granted 丢失唤醒竞态的专项修复 |
| [w4-retention.md](plan/w4-retention.md) | W4 实例留存先行指标口径与可复算脚本 |
| [sop-success-rate.md](plan/sop-success-rate.md) | SOP 成功率 / 人工接管率先行指标 |
| [metrics-health.md](plan/metrics-health.md) | 先行指标健康度判定 |
| [metrics-health-collect.md](plan/metrics-health-collect.md) | 健康度采集入口（一条命令跑三指标） |
| [digital-employee-program.md](plan/digital-employee-program.md) | 数字员工层（Preview）：定位、领域模型、分阶段计划与已交付切片，含客户端员工 C1 和 C2 |
| [digital-employee-org-model-v1.md](plan/digital-employee-org-model-v1.md) | 数字员工组织模型 v1：双模式界面、分身 / 主脑 / 工作项 / 裁决模型、级别与编排、分期与指标 |
| [employee-clone-p1-tasks.md](plan/employee-clone-p1-tasks.md) | P1 任务书：分身与隔离、主脑裁决、聊天三类消息、待裁决视图，含 DDL / API / 文件边界与验收 |
| [employee-p1.5-design-lock.md](plan/employee-p1.5-design-lock.md) | P1.5 设计锁：双模式三界面 IA、聊天三类消息、状态语义、token、驾驶舱最小面与响应式验收 |
| [employee-business-object-lease-p2-tasks.md](plan/employee-business-object-lease-p2-tasks.md) | P2 任务书：业务对象 / 工作项 / 资源租约与 fencing，含 DDL / API / 状态机 / 文件边界与并发验收 |
| [employee-grade-org-p3-tasks.md](plan/employee-grade-org-p3-tasks.md) | P3-A 任务书：员工 manager_id/grade、管理链校验与组织树只读视图 |
| [employee-manager-approval-p3b-tasks.md](plan/employee-manager-approval-p3b-tasks.md) | P3-B 任务书：L2 主管审批直接下属裁决、decided_by=manager、P2-C 并发唯一索引 |
| [employee-budget-allocation-p3c-tasks.md](plan/employee-budget-allocation-p3c-tasks.md) | P3-C 任务书：budget_allocation 逐层预算分配、预留/结算/释放与层级耗尽 |
| [employee-quota-layers-p2-tasks.md](plan/employee-quota-layers-p2-tasks.md) | Phase 2 任务书：user / employee / node 三层配额（取最小 + 独立计量 + layer 报错） |
| [employee-quota-followup-budget-link-v1.md](plan/employee-quota-followup-budget-link-v1.md) | 配额收尾（remainingDailyRuns 三层口径）+ 工作项 budget_reservation_id 接线（迁移 240） |
| [employee-memory-four-domains-p2-tasks.md](plan/employee-memory-four-domains-p2-tasks.md) | Phase 2 四域记忆任务书：role 岗位共享只读 + task 线程级 TTL，先过滤后召回 |
| [employee-work-item-readmodel-p15-tasks.md](plan/employee-work-item-readmodel-p15-tasks.md) | P1.5 第一批：工作项读模型三字段（对象/员工/分身主人名称）与前端名称展示 |
| [employee-orchestration-p4-tasks.md](plan/employee-orchestration-p4-tasks.md) | P4 编排上图任务书：节点类型、fork/join、检查点 ADR 缺口、图 API 与真栈验收 |
| [employee-orchestration-transport-tasks.md](plan/employee-orchestration-transport-tasks.md) | P4-D 真传输层任务书：agent 节点真会话接线、完成/审批回写与 reconciler 对账、4 个切片与真实进程内验收 |
| [client-employee-device-binding-v1.md](plan/client-employee-device-binding-v1.md) | 客户端员工 C1 契约：设备身份/注册/心跳/主动下线、桌面状态面与真栈验收（R361） |
| [client-employee-employee-list-v1.md](plan/client-employee-employee-list-v1.md) | 客户端员工 C2：工位读面、工作台员工深链与跨客户端会话历史 |
| [client-employee-local-file-access-v1.md](plan/client-employee-local-file-access-v1.md) | 客户端员工 C3：选择本地文本文件、原生确认、临时问答和能力审计 |
| [digital-employee-phase0-tasks.md](plan/digital-employee-phase0-tasks.md) | 数字员工 Phase 0 任务书：切片 A/B/C/D 划分、文件边界与验收清单 |
| [contract-closure-v1.md](plan/contract-closure-v1.md) | 契约收口：MCP 审批 scope 透传 + API 文档中文化 |
| [desktop-package-slimming.md](plan/desktop-package-slimming.md) | 桌面安装包瘦身任务书：首装最小化 + runtime 按需下载，含实测体积、三个实现坑、切片与体积闸 |
| [plan/rounds/](plan/rounds/README.md) | 历史轮次记录与里程碑复盘 |

### 2.7 归档区

[`archive/`](archive/README.md) — 历史快照：一次性审计、实施报告、已完成计划、
轮次进度、会话交接、真机验证、事故复盘。**不随代码更新**，仅供追溯。

2026-12 清库把长期堆积的一次性产物集中迁入：`docs/audit/` 22 篇按日期审计、
`docs/ui-audit/` 2 篇、`docs/delivery/` 交付计划，以及根目录的
`QA-05-*`、`COMMIT-PLAN-*`、`ARCH-28*`、`PROJECT-STATUS`、`ORCHESTRATION-LEDGER`。
两个 append-only 日志（`AGENT_HANDOFF`、`PLAN-CLAIMS` 变更日志）也做了滚动切分。
具体清单与命名规则见[归档区说明](archive/README.md)。

---

## 三、维护规则

1. **写作规范**：新建或大改文档先读 [DOCS-STYLE.md](DOCS-STYLE.md)。
2. **谁改谁更新**：改代码时同步更新对应文档，并在文首「最后核对」写日期。
3. **入口唯一**：新文档必须在本文件挂链，否则视为孤儿（CI 会检查）。
4. **一次性产物直接进 `archive/`**：审计、验收、排查报告不要堆在 `docs/` 根目录。
5. **链接必须可解析**：死链由 `scripts/docs/check-docs.mjs` 在 CI 拦截；
   结构、新鲜度标记与代码围栏由 `scripts/docs/check-doc-style.mjs` 拦截。
6. **小文件原则**：单篇建议 80–200 行，超了按主题拆分；append-only 日志按月滚动归档。
7. **禁止编造**：路径、命令、接口必须与仓库实际一致；未核实的写 `> ⚠️ 待核实`。
