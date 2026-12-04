# 产品定位与能力地图

> 所属: docs/atlas/00-overview · 最后核对: 2026-12-04 · 对应代码: README.md、docs/quickstart.md

## 一句话定位

AutoCodeFlow 是**跑在网络内的 SOP 执行运行时，也是业务与技术共用的自动化平台**：业务人员在工作台提交"什么算完成"，技术团队定义、发布 SOP 并管理执行器，AI Agent 在真实桌面上按 SOP 执行，每一步留下可审计证据。Cron 调度、动态脚本、日志/产物回收、监控与通知是这条主线的底座能力，不再是产品定位本身。

## 能力地图

标注口径：`已落地` = 当前代码可用；`部分` = 有真实能力但未接通全链；`计划中` = 尚未交付。

```text
┌─ SOP 执行主线（业务 + 技术共用）────────────────────────────┐
│ 【已落地】SOP 链：草稿 → 四眼发布 → 指派 → 桌面真实执行 → 澄清 → 机器验收 → 受控修订 │
│ 【部分】业务工作台（前台主线入口）：目标 → 方案卡 → 审批 → SOP 草稿 → 发布指派 → 留证 │
│         边界：工作台会话 → SOP 指派直连未接通，发布/指派仍走 SOP 主线       │
└──────────────────────────────────────────────────────────┘
┌─ 调度与任务（已落地）───────────────────────────────────────┐
│ 任务 CRUD / Cron 调度 / 手动触发 / 启停 / 任务模板          │
│ 重试策略 / 超时策略 / 任务依赖 / 失败链路追踪               │
└──────────────────────────────────────────────────────────┘
┌─ 执行侧（已落地）───────────────────────────────────────────┐
│ Node.js / Python / Electron桌面 三种执行器                 │
│ 自动注册 + 心跳保活 + 并发控制                              │
│ Glue 脚本动态下发执行                                       │
└──────────────────────────────────────────────────────────┘
┌─ 治理与能力面 ──────────────────────────────────────────────┐
│ 【已落地】能力注册表：/capabilities CRUD + resolve + dump 三栏披露      │
│ 【已落地】Scope 链：项目层/个人层合并解析、逐字段规则、dump 来源披露     │
│ 【部分】IM 前置：sender→用户绑定验签、prompt injection 扫描、intake 编排 │
│         真实 IM Gateway adapter（回调/加解密/challenge）计划中          │
│ 【部分】离线 Agent：桌面离线工作台 + 本地 provider 已落地；              │
│         企业真实 provider 端到端尚未在本仓验收                         │
└──────────────────────────────────────────────────────────┘
┌─ 支撑设施（已落地）─────────────────────────────────────────┐
│ 私有 npm(Verdaccio) / PyPI 仓库 → 任务可装内部依赖          │
│ 执行产物(Artifacts) 上传与下载                              │
│ 通知渠道: 企微 / 钉钉 / Slack Webhook / SMTP 邮件          │
│ Prometheus 指标 + 健康检查 + 审计日志                       │
└──────────────────────────────────────────────────────────┘
┌─ 生态入口 ──────────────────────────────────────────────────┐
│ admin-web 管理台 / 业务工作台 / acf CLI / MCP Server(AI Agent)│
│ Python SDK(autoflow-sdk) / Node SDK(@autocodeflow/sdk)     │
│ AI 辅助(OpenAI/Ollama/Qwen): 失败分析 + 排程建议 + 健康检查 │
└──────────────────────────────────────────────────────────┘
```

## 目标用户与典型场景

- **业务人员 / 流程负责人（前台主线）**：在工作台用自然语言提交重复工作目标，看确定性方案卡、跟审批、拿回带证据的产物；不需要写 Cron、UUID 或 Glue 脚本（当前发布/指派仍需技术侧按 SOP 主线完成）。
- **运维 / 自动化工程师**：把重复脚本变成有调度、有告警、有审计的正式任务；定义并发布 SOP，管理执行器。
- **开发团队**：通过"应用（Application）"分组隔离不同业务线的任务与执行器；用双 SDK / MCP 接入自动化。
- **AI Agent**：通过 MCP Server 创建任务、触发执行、分析失败原因；同时在 SOP 链中作为真实桌面执行者。

## 核心用户旅程

1. **业务人员（前台主线）**：在工作台提交目标 → 确定性方案卡（AI 建议仅展示、不进判定）→ 四眼审批 → SOP 草稿发布并指派 → 桌面 Agent 在真实桌面执行 → 时间线 + 产物留证。**边界**：工作台会话 → SOP 指派直连尚未接通，发布/指派经 SOP 主线完成。
2. 管理员登录 admin-web → 创建应用 → 创建任务（选语言、写 Glue 脚本、配 Cron / 重试 / 超时）。
3. 执行器（预先注册）通过心跳领取任务 → 动态加载脚本与依赖（可从私有仓库安装）→ 执行。
4. 执行器回调 admin-api 上报状态 / 日志 / 产物。
5. 用户在管理台看执行详情、对比历史；失败时收通知，可用 AI 分析失败原因。

## 术语表

| 术语 | 含义 | 详见 |
|---|---|---|
| Task | 一次可调度的任务定义（脚本 + 调度 + 策略） | [05-core-concepts.md](05-core-concepts.md) |
| Execution | Task 的一次实际运行记录 | 同上 |
| Executor | 执行器实例（node/python/desktop），注册后领任务 | [02-system-architecture.md](02-system-architecture.md) |
| Application | 任务分组单元，权限与批量操作边界 | [05-core-concepts.md](05-core-concepts.md) |
| Glue 脚本 | 任务运行时动态下发的 JS/Python 胶水代码 | [04-flows/task-lifecycle.md](../04-flows/task-lifecycle.md) |
| Manifest | 脚本的依赖/入口声明，随任务下发 | [04-flows/task-lifecycle.md](../04-flows/task-lifecycle.md) |
| Artifact | 执行产物文件，执行器上传、管理台下载 | [04-flows/execution-callback.md](../04-flows/execution-callback.md) |
| Executor Package | 应用级安装包，由执行器下载安装 | [01-apps/admin-api/modules/executor-package.md](../01-apps/admin-api/modules/executor-package.md) |

## 相关文档

- 总体架构: [02-system-architecture.md](02-system-architecture.md)
- 仓库目录: [03-repo-layout.md](03-repo-layout.md)
- 产品定位（对外口径）: [POSITIONING.md](../../POSITIONING.md)
- REST 接口（能力注册表 / 工作台 / IM 前置）: [rest-api.md](../05-interfaces/rest-api.md)
- 业务工作台模块: [workbench.md](../01-apps/admin-api/modules/workbench.md)
