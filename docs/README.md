# AutoCodeFlow 文档中心

> **受众**：所有使用者、运维、开发者与 AI 协作代理。
> **状态**：稳定 · **最后核对**：2026-12-17
> 本文件是 `docs/` 的**唯一入口**；版本基线以 [version.txt](../version.txt) 与 GitHub Releases 为准（当前平台 `v2.6.0` · 桌面执行器 `desktop-v1.12.4` · Python 辅助库 `0.3.5`）。

---

## 一、按角色选路线

| 你是谁 | 从这几篇开始 |
|---|---|
| **运维 / 自动化工程师（主用户）** | [产品总览](atlas/00-overview/01-product-overview.md) → [快速上手](quickstart.md) / [Quick Start (EN)](quickstart.en.md) → [任务生命周期](atlas/04-flows/task-lifecycle.md) → [执行器](atlas/01-apps/executor-node/README.md) |
| **第一次接触项目** | `./scripts/demo.sh` → [快速上手](quickstart.md) / [Quick Start (EN)](quickstart.en.md) → [产品定位](POSITIONING.md) → [路线图](ROADMAP.md) |
| **平台管理员 / 数字员工治理** | [数字员工专项规划](plan/digital-employee-program.md) → [员工模块](atlas/01-apps/admin-api/modules/employee.md) → [编排模块](atlas/01-apps/admin-api/modules/orchestration.md) → [记忆模块](atlas/01-apps/admin-api/modules/memory.md) |
| **业务人员 / 流程负责人** | [产品总览](atlas/00-overview/01-product-overview.md) → [工作台契约](design/workbench-contract.md) → [工作台模块](atlas/01-apps/admin-api/modules/workbench.md) → [业务工作台策略](plan/agent-workbench-strategy.md) |
| **要部署到生产** | [部署指南](deployment.md) → [运维手册](operations.md) → [发布检查清单](release-checklist.md) → [升级手册](UPGRADING.md) |
| **要开发后端模块** | [开发指南](development.md) → [新增 API 模块](atlas/08-workflows/add-new-api-module.md) → [数据实体](atlas/03-data/README.md) |
| **要开发前端页面** | [开发指南](development.md) → [新增 Web 页面](atlas/08-workflows/add-new-web-page.md) → [admin-web 拆解](atlas/01-apps/admin-web/README.md) |
| **要接 SDK / CLI / MCP** | [SDK 指南](sdk-guide.md) → [CLI 用法](atlas/05-interfaces/cli.md) → [MCP 工具](atlas/05-interfaces/mcp-tools.md) |
| **要排查线上问题** | [运维手册·故障排查](operations.md) → [已知问题](atlas/08-workflows/troubleshooting/known-issues.md) → [可观测性](observability/README.md) |
| **AI Agent 接任务** | [任务认领板](PLAN-CLAIMS.md) → [任务卡规范](atlas/08-workflows/task-board/README.md) → [会话交接](AGENT_HANDOFF.md) → [多 Agent 审计循环](AGENT-SWARM-PLAYBOOK.md) |

---

## 二、文档地图

### 2.1 核心指南与对外事实源（长期维护，改代码同步更新）

| 文档 | 内容 |
|---|---|
| [quickstart.md](quickstart.md) · [Quick Start (EN)](quickstart.en.md) | 一键隔离演示栈（`scripts/demo.sh`）与 Docker / 源码启动路径（中/英文独立文档） |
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
| [adr/](adr/README.md) | 架构决策记录（ADR-001 ~ ADR-053），**改架构前必读** |
| [design/agent-and-deployment/](design/agent-and-deployment/README.md) | Agent 协作与跨平台部署设计文档集 |
| [design/desktop-self-contained-runtime/](design/desktop-self-contained-runtime/DESIGN.md) | 桌面端自包含运行时设计 |
| [design/python-task-upload-and-multiversion/](design/python-task-upload-and-multiversion/) | Python 任务上传与多版本支持设计 |
| [design/console-redesign-2026-11.md](design/console-redesign-2026-11.md) | 中台「执行总览 / 工作台」重构设计稿 |
| [design/dashboard-contract.md](design/dashboard-contract.md) | 执行总览（`/dashboard`）行为契约与验证基准 |
| [design/workbench-contract.md](design/workbench-contract.md) | 工作台（`/workbench`）行为契约与验证基准 |
| [design/workbench-admin-redesign-spec.md](design/workbench-admin-redesign-spec.md) | 中台 AI 工作台重设计 spec（R1/R4/R6/R7/R8 参考 + R7/R8 校验） |
| [design/client-workbench-redesign-spec.md](design/client-workbench-redesign-spec.md) | 客户端 Electron AI 工作台重设计 spec（R1/R4/R6/R7/R8 参考 + R7/R8 校验） |
| [design/client-ui-design-system.md](design/client-ui-design-system.md) | 客户端 UI 设计系统规范 v1：语义令牌、共享原语、页面组合与守卫（借 R9 的设计逻辑） |
| [requirements/python-task-upload-and-multiversion/](requirements/python-task-upload-and-multiversion/REQUIREMENTS.md) | Python 任务上传与多版本需求规格 |
| [../design-system/brand/](../design-system/brand/README.md) | 品牌视觉资产源文件与构建方式 |

### 2.4 运维、安全与容量

| 文档 | 内容 |
|---|---|
| [observability/README.md](observability/README.md) | Prometheus 指标抓取、Grafana 面板、告警规则与排查手册 |
| [observability/alerting-rules.yml](observability/alerting-rules.yml) | 告警规则事实源（CI 守卫校验） |
| [observability/grafana-dashboard.json](observability/grafana-dashboard.json) | Grafana 监控面板定义 |
| [health-baseline.md](health-baseline.md) | 全仓健康基线（由 `npm run health:snapshot` 生成，勿手工改数字） |
| [ARCH-MULTI-INSTANCE-MATRIX.md](ARCH-MULTI-INSTANCE-MATRIX.md) | 控制面多实例行为矩阵 |
| [DB-LEAST-PRIVILEGE.md](DB-LEAST-PRIVILEGE.md) | 数据库最小权限角色方案 |
| [CAPACITY-WHITEPAPER.md](CAPACITY-WHITEPAPER.md) | 容量与性能边界白皮书 |
| [compliance-baseline.md](compliance-baseline.md) | 合规基线：等保映射、日志留存、分类分级与模型出域 |
| [SECURITY-REDLINE-CHECKLIST.md](SECURITY-REDLINE-CHECKLIST.md) | 安全红线回归检查清单 |
| [DEPENDENCY-REVIEW-LOG.md](DEPENDENCY-REVIEW-LOG.md) | 依赖安全审计豁免与到期复查记录 |
| [LICENSE-EXCEPTIONS.md](LICENSE-EXCEPTIONS.md) | MIT 子包独立性论证与许可例外裁定 |

### 2.5 教程

[`tutorials/`](tutorials/index.md) — 五篇按真实上线顺序编排的实战教程，可独立阅读也可连读。

### 2.6 内部协作与专项规划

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
2. **代码与文档同改**：改动实现时同步更新对应文档，并在文首更新「最后核对」日期。
3. **入口唯一、零孤儿**：新文档必须能从本文件（直接或经由 `plan/`、`atlas/` 等子索引）链达，否则 CI 会判孤儿。
4. **一次性产物进归档**：临时审计、排查与验收报告放进 `docs/archive/`，不要堆积在 `docs/` 根目录。
5. **自动守卫校验**：死链、孤儿、裸路径与锚点由 `scripts/docs/check-docs.mjs` 校验；结构、新鲜度与格式由 `scripts/docs/check-doc-style.mjs` 校验。
6. **小文件与单一事实源**：单篇建议控制在 80–200 行，超长按主题拆分；版本号、指标等统一引用事实源。
7. **禁止编造**：路径、命令与接口必须与仓库实现一致；暂未核实的内容明确标出 `> ⚠️ 待核实`。
