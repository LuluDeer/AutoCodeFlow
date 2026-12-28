# AutoCodeFlow 文档中心

> **受众**：第一次试用、编写任务、管理平台或参与开发的读者。
> **状态**：稳定 · **最后核对**：2026-12-28
> 从要完成的任务开始。查源码版本看 [version.txt](../version.txt)，查发布内容看[更新日志](../CHANGELOG.md)，下载安装包看 [Releases](https://github.com/LuluDeer/AutoCodeFlow/releases)。桌面端和 Python 辅助库独立发版。

**第一次使用？** [启动本地演示](quickstart.md) → [创建并验证第一个定时任务](tutorials/01-first-scheduled-task.md) → [了解任务从调度到回调的全过程](atlas/04-flows/task-lifecycle.md)。演示环境与正式部署使用不同配置，已有实例可直接从教程开始。

**English** · [Project overview](../README.en.md) · [Quick Start](quickstart.en.md) · [Roadmap](ROADMAP.md#english) · [Get help](../SUPPORT.md#english)

## 一、按角色选路线

| 我要做什么 | 建议阅读顺序 |
|---|---|
| **判断是否适合团队** | [产品定位与边界](POSITIONING.md) → [系统总览](atlas/00-overview/01-product-overview.md) → [路线图](ROADMAP.md) |
| **编写与运行任务** | [应用开发指南](app-development-guide.md) → [私服依赖](tutorials/02-private-registry-deps.md) → [多执行器扩容](tutorials/03-multi-executor-scaling.md) |
| **将流程交给 Agent** | [SOP 实战](tutorials/05-sop-agent-demo.md) → [工作台行为](design/workbench-contract.md) → [授权与撤销](agent-grant-governance.md) → [审批中心](atlas/01-apps/admin-api/modules/approval-center.md) |
| **管理数字员工** | [员工与权限](atlas/01-apps/admin-api/modules/employee.md) → [值守排班](atlas/01-apps/admin-api/modules/employee-duty.md) → [显式编排](atlas/01-apps/admin-api/modules/orchestration.md) → [记忆治理](atlas/01-apps/admin-api/modules/memory-governance.md) → [知识库](atlas/01-apps/admin-api/modules/knowledge-base.md) |
| **审批中心与权限治理** | [审批中心](atlas/01-apps/admin-api/modules/approval-center.md) → [授权与撤销](agent-grant-governance.md) → [LLM 网关](atlas/01-apps/admin-api/modules/llm-gateway.md) · [安全护栏](atlas/01-apps/admin-api/modules/guardrails.md) |
| **安全与合规取证** | [安全红线清单](SECURITY-REDLINE-CHECKLIST.md) → [合规基线](compliance-baseline.md) → [合规巡检](atlas/01-apps/admin-api/modules/compliance-checks.md) · [数据保留](atlas/01-apps/admin-api/modules/data-retention.md) · [隐私请求](atlas/01-apps/admin-api/modules/privacy.md) · [SCIM 2.0](atlas/01-apps/admin-api/modules/scim.md) |
| **可观测与运行简报** | [监控与追踪](observability/README.md) → [指标与追踪模块](atlas/01-apps/admin-api/modules/metrics.md) → [运营质量](atlas/01-apps/admin-api/modules/operation-quality.md) · [员工运行简报](atlas/01-apps/admin-api/modules/employee-digest.md) · [事故复盘](atlas/01-apps/admin-api/modules/incident-postmortems.md) |
| **接入现有工具** | [选包与运行时](../packages/README.md) → [SDK 指南](sdk-guide.md) · [CLI](../packages/acf-cli/README.md) · [MCP](../packages/mcp-server/README.md) · [A2A 协议](atlas/05-interfaces/a2a-protocol.md) · [REST API](api-reference.md) |
| **部署到生产** | [部署指南](deployment.md) → [运维手册](operations.md) → [发布检查清单](release-checklist.md) → [升级手册](UPGRADING.md) |
| **排查线上问题** | [运维手册](operations.md) → [已知问题](atlas/08-workflows/troubleshooting/known-issues.md) → [监控与追踪](observability/README.md) → [求助清单](../SUPPORT.md) |
| **修改平台源码** | [开发环境](development.md) → [新增 API 模块](atlas/08-workflows/add-new-api-module.md) / [新增 Web 页面](atlas/08-workflows/add-new-web-page.md) → [贡献指南](../CONTRIBUTING.md) |

查设计取舍看[架构决策](adr/README.md)；参与维护看[内部协作与专项规划](#26-内部协作与专项规划)。规划和历史记录不代表已发布功能。

---

## 二、文档地图

### 2.1 核心指南与对外事实源（长期维护，改代码同步更新）

| 文档 | 内容 |
|---|---|
| [quickstart.md](quickstart.md) · [Quick Start (EN)](quickstart.en.md) | 启动隔离演示栈、确认运行结果、停止或重置 |
| [POSITIONING.md](POSITIONING.md) | 产品定位、真实能力矩阵与明确不做清单（中英双语） |
| [ROADMAP.md](ROADMAP.md) | 开源路线图：已交付里程碑、近期重点与中长期探索（中英双语） |
| [deployment.md](deployment.md) | 部署形态、环境变量、迁移顺序与回滚方案 |
| [operations.md](operations.md) | 日常运维、备份恢复、扩容与故障排查 |
| [UPGRADING.md](UPGRADING.md) | 升级手册：跨版本迁移矩阵、破坏性变更与回滚判据 |
| [development.md](development.md) | 本地开发环境、测试命令与代码规范 |
| [api-reference.md](api-reference.md) | REST 接口契约、认证方式与错误码参考 |
| [sdk-guide.md](sdk-guide.md) | Node / Python 双 SDK 能力矩阵与用法 |
| [app-development-guide.md](app-development-guide.md) | 自动化应用与任务脚本开发指南 |
| [autoapp-skill.md](autoapp-skill.md) | 自动化应用开发 Skill（平台侧原文，与 `skills/` 同源） |
| [agent-grant-governance.md](agent-grant-governance.md) | 会话级免审授权治理：状态判定、巡检、撤销与审计 |
| [release-checklist.md](release-checklist.md) | 发版前逐项核对清单 |
| [rollback-semantics.md](rollback-semantics.md) | 两类回滚端点的语义对照 |
| [RELEASE-NOTES-ssrf-posture.md](RELEASE-NOTES-ssrf-posture.md) | 历史发版公告：SSRF 出站策略收紧说明 |

### 2.2 架构图谱（Atlas）

[`atlas/`](atlas/README.md) 是全仓库结构、模块与数据流的系统拆解，按九层目录组织：

| 目录 | 覆盖范围 |
|---|---|
| [00-overview](atlas/00-overview/) | 产品总览、系统架构、仓库布局、技术栈与核心概念 |
| [01-apps](atlas/01-apps/) | 7 个应用逐一拆解（admin-api / admin-web / 三执行器 / 双私服） |
| [02-packages](atlas/02-packages/) | `packages/*` 全部可复用包与工具 |
| [03-data](atlas/03-data/) | 数据实体、迁移机制与 ER 关系 |
| [04-flows](atlas/04-flows/) | 跨服务核心业务时序流程 |
| [05-interfaces](atlas/05-interfaces/) | REST / MCP / CLI / SDK 对外接口地图 |
| [06-infra](atlas/06-infra/) | 部署编排、CI 流水线、环境变量与运维脚本 |
| [07-testing](atlas/07-testing/) | 测试策略与各应用测试布局 |
| [08-workflows](atlas/08-workflows/) | 开发工作流、任务板与已知故障排查 |

### 2.3 设计与架构决策（ADR）

| 目录 / 文档 | 内容 |
|---|---|
| [adr/](adr/README.md) | 架构决策记录、替代方案和现行状态 |
| [design/agent-and-deployment/](design/agent-and-deployment/README.md) | Agent 协作与跨平台部署设计文档集 |
| [design/desktop-self-contained-runtime/](design/desktop-self-contained-runtime/DESIGN.md) | 桌面端自包含运行时设计 |
| [design/python-task-upload-and-multiversion/](design/python-task-upload-and-multiversion/) | Python 任务上传与多版本支持设计 |
| [design/console-redesign-2026-11.md](design/console-redesign-2026-11.md) | 中台「执行总览 / 工作台」重构设计稿 |
| [design/dashboard-contract.md](design/dashboard-contract.md) | 执行总览（`/dashboard`）行为契约与验证基准 |
| [design/workbench-contract.md](design/workbench-contract.md) | 工作台（`/workbench`）行为契约与验证基准 |
| [design/workbench-admin-redesign-spec.md](design/workbench-admin-redesign-spec.md) | 中台 AI 工作台设计规范 |
| [design/client-workbench-redesign-spec.md](design/client-workbench-redesign-spec.md) | 桌面端 AI 工作台设计规范 |
| [design/client-ui-design-system.md](design/client-ui-design-system.md) | 桌面端界面设计规范：颜色与间距、共享组件、页面组合与检查 |
| [requirements/python-task-upload-and-multiversion/](requirements/python-task-upload-and-multiversion/REQUIREMENTS.md) | Python 任务上传与多版本需求规格 |
| [../design-system/brand/](../design-system/brand/README.md) | 品牌视觉资产源文件与构建方式 |

### 2.4 运维、安全与容量

| 文档 | 内容 |
|---|---|
| [observability/README.md](observability/README.md) | Prometheus 指标抓取、Grafana 面板、告警规则与排查手册 |
| [生效配置](../config/monitoring/alerts.yml) · [阅读版](observability/alerting-rules.yml) | Prometheus 告警规则；调试时先核对实际挂载的配置 |
| [observability/grafana-dashboard.json](observability/grafana-dashboard.json) | Grafana 监控面板定义 |
| [health-baseline.md](health-baseline.md) | 全仓健康基线（由 `npm run health:snapshot` 生成，勿手工改数字） |
| [ARCH-MULTI-INSTANCE-MATRIX.md](ARCH-MULTI-INSTANCE-MATRIX.md) | 控制面多实例行为矩阵 |
| [DB-LEAST-PRIVILEGE.md](DB-LEAST-PRIVILEGE.md) | 数据库最小权限角色方案 |
| [CAPACITY-WHITEPAPER.md](CAPACITY-WHITEPAPER.md) | 容量与性能边界白皮书 |
| [compliance-baseline.md](compliance-baseline.md) | 合规基线：等保映射、日志留存、分类分级与模型出域 |
| [审批中心](atlas/01-apps/admin-api/modules/approval-center.md) · [委托](atlas/01-apps/admin-api/modules/approval-delegation.md) · [IM 审批](atlas/01-apps/admin-api/modules/approval-im.md) | 跨源审批待办、会签、外出委托、SLA 催办升级与 IM 卡片回调 |
| [LLM 网关](atlas/01-apps/admin-api/modules/llm-gateway.md) · [内容护栏](atlas/01-apps/admin-api/modules/guardrails.md) · [SCIM 2.0](atlas/01-apps/admin-api/modules/scim.md) | 多协议模型网关、可逆脱敏与出站防火墙、双向安全护栏与目录同步 |
| [合规巡检](atlas/01-apps/admin-api/modules/compliance-checks.md) · [数据保留](atlas/01-apps/admin-api/modules/data-retention.md) · [隐私请求](atlas/01-apps/admin-api/modules/privacy.md) | 合规巡检与风险豁免、数据保留与法律保留、DSAR 导出与匿名化 |
| [运营质量](atlas/01-apps/admin-api/modules/operation-quality.md) · [运行简报](atlas/01-apps/admin-api/modules/employee-digest.md) · [事故复盘](atlas/01-apps/admin-api/modules/incident-postmortems.md) | 运营质量评分、数字员工周期运行简报、事故作战室与复盘 |
| [记忆模块](atlas/01-apps/admin-api/modules/memory.md) · [记忆治理](atlas/01-apps/admin-api/modules/memory-governance.md) | 四域记忆隔离、半衰期衰减、结晶治理与来源血缘 |
| [SECURITY-REDLINE-CHECKLIST.md](SECURITY-REDLINE-CHECKLIST.md) | 安全红线回归检查清单 |
| [DEPENDENCY-REVIEW-LOG.md](DEPENDENCY-REVIEW-LOG.md) | 依赖安全审计豁免与到期复查记录 |
| [LICENSE-EXCEPTIONS.md](LICENSE-EXCEPTIONS.md) | MIT 子包独立性论证与许可例外裁定 |

### 2.5 教程

[教程索引与阅读前提](tutorials/index.md) · [定时任务](tutorials/01-first-scheduled-task.md) → [私服依赖](tutorials/02-private-registry-deps.md) → [执行器扩容](tutorials/03-multi-executor-scaling.md) → [告警值班](tutorials/04-alerting-oncall.md) → [SOP 与 Agent](tutorials/05-sop-agent-demo.md)

### 2.6 内部协作与专项规划

接手工作先看[会话交接](AGENT_HANDOFF.md)和[任务卡规范](atlas/08-workflows/task-board/README.md)。专项设计见[数字员工](plan/digital-employee-program.md)、[业务工作台](plan/agent-workbench-strategy.md)和[工作台模块](atlas/01-apps/admin-api/modules/workbench.md)。

| 文档 / 目录 | 内容 |
|---|---|
| [plan/](plan/README.md) | **专项规划与任务书索引**：工作台与指标、数字员工与组织模型、显式编排、客户端节点、契约与桌面瘦身及历史迭代记录 |
| [PLAN-CLAIMS.md](PLAN-CLAIMS.md) | 迁移时间戳分配事实源（认领表与 2026-09~10 任务池已归档到[archive/plans/](archive/plans/plan-claims-boards-2026-11.md)；历史变更见[归档](archive/plans/plan-claims-changelog-2026-11.md)） |
| [AGENT_HANDOFF.md](AGENT_HANDOFF.md) | 跨会话交接快照（滚动保留近期记录，早期记录见[归档](archive/handoffs/README.md)） |
| [AGENT-SWARM-PLAYBOOK.md](AGENT-SWARM-PLAYBOOK.md) | 多 Agent 审计-修复循环与并行写边界约定 |
| [OPEN-DECISIONS.md](OPEN-DECISIONS.md) | 待决策技术议题清单（附证据出处与选项代价） |
| [VERIFY-MATRIX.md](VERIFY-MATRIX.md) | 按变更类型划分的真机验收矩阵 |
| [audit-playbook.md](audit-playbook.md) | 常态化代码审计与优化编排手册 |
| [feature-dev-workflow.md](feature-dev-workflow.md) | 新功能开发与交付检查清单 |
| [DOCS-STYLE.md](DOCS-STYLE.md) | 文档写作与维护规范（分层、文首三行、链接、图片与归档） |
| [skills/](skills/README.md) | 面向 AI 助手的可复用任务规范与模板清单 |

### 2.7 归档区

[`archive/`](archive/README.md) — 历史快照区，集中收纳一次性审计、验收记录、已完成计划、滚动交接与事故复盘。**归档文档不随代码更新**，仅供历史追溯，命名与目录规范见[归档区说明](archive/README.md)。

---

## 三、维护规则

1. **遵循写作规范**：新建或大改文档前先阅读 [DOCS-STYLE.md](DOCS-STYLE.md)。
2. **代码与文档同改**：局部修改标「最后更新」，逐段复核全文后再标「最后核对」。
3. **入口唯一、零孤儿**：新文档必须能从本文件（直接或经由 `plan/`、`atlas/` 等子索引）链达，否则 CI 会判孤儿。
4. **一次性产物进归档**：临时审计、排查与验收报告放进 `docs/archive/`，不要堆积在 `docs/` 根目录。
5. **提交前验证**：仓库根目录运行 `npm run check:docs`，检查相对路径、文档可达性、行号、格式、CLI 参数和示例；标题锚点和外链另行核对。改动 SDK 文档站时再运行 `npm run check:docs-site-sync` 和 `npm run build:docs-site`（先按[站点说明](../packages/docs-site/README.md)安装依赖）。
6. **小文件与单一事实源**：单篇建议控制在 80–200 行，超长按主题拆分；版本号、指标等统一引用事实源。
7. **禁止编造**：路径、命令与接口必须与仓库实现一致；暂未核实的内容明确标出 `> ⚠️ 待核实`。
