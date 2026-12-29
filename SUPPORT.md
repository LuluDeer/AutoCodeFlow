# Getting Help / 获取帮助

<p><a href="#english"><b>English</b></a> · <a href="#中文"><b>中文</b></a></p>

> **Audience / 受众**: Users and operators looking for help with using, deploying, or troubleshooting AutoCodeFlow / 在使用、部署或排查 AutoCodeFlow 过程中需要求助的用户与运维人员。
> **Status / 状态**: Stable / 稳定 · **Last checked / 最后核对**: 2026-12-17
> Documentation entry points, community support channels, pre-question checklist, and recommended diagnostic details / 文档入口、社区提问渠道、提问前自查清单以及提报问题时建议附带的诊断信息。

---

## English

### Support Channels

| What You Need | Recommended Channel | Details |
|---|---|---|
| Usage, deployment, and SDK docs | [Docs Hub](docs/README.md) / [Online Docs](https://luludeer.github.io/AutoCodeFlow/) | Role-oriented quickstarts, operations manuals, API & SDK references |
| "How do I use / configure X?" or design discussions | [GitHub Discussions](https://github.com/LuluDeer/AutoCodeFlow/discussions) | Q&A, best practices, and architecture discussions |
| Chat with other users in real time | QQ group `140441528` | Quick questions and feedback; detailed bug reports still belong in GitHub Issues |
| Report a bug | [Open Bug Issue](https://github.com/LuluDeer/AutoCodeFlow/issues/new?template=bug_report.yml) | Use the template to share repro steps, version info, and error logs |
| Request a feature | [Open Feature Issue](https://github.com/LuluDeer/AutoCodeFlow/issues/new?template=feature_request.yml) | Describe the use case, pain point, and expected behavior |
| Report doc errors or outdated pages | [Open Docs Issue](https://github.com/LuluDeer/AutoCodeFlow/issues/new?template=docs_issue.yml) | Note the page path and what is out of sync |
| Report a security vulnerability | [GitHub Security Advisories](https://github.com/LuluDeer/AutoCodeFlow/security/advisories/new) | **Do not open a public issue** — see [SECURITY.md](SECURITY.md) |
| Contribute code or documentation | [CONTRIBUTING.md](CONTRIBUTING.md) | Dev setup, commit conventions, and PR workflow |

### Before Asking (Self-Service Checklist)

Most setup and runtime issues are already covered in the documentation. Please run through these checks first:

1. [Quick Start](docs/quickstart.md) — Verify runtime versions, dependencies, and initial configuration.
2. [Deployment Guide](docs/deployment.md) — Double-check environment variables, port mappings, reverse proxy rules, and container parameters.
3. [Operations Manual](docs/operations.md) — Use health checks and common troubleshooting commands to isolate the failing component.
4. [Known Issues](docs/atlas/08-workflows/troubleshooting/known-issues.md) — Confirm whether this matches a documented issue or platform limitation.
5. [Upgrading Guide](docs/UPGRADING.md) — If the problem appeared after an upgrade, ensure database migrations and new config keys are in place.
6. [GitHub Discussions](https://github.com/LuluDeer/AutoCodeFlow/discussions) & [GitHub Issues](https://github.com/LuluDeer/AutoCodeFlow/issues) — Search for existing threads or workarounds.

### Information to Include

To help diagnose and reproduce your issue quickly, please include the following context in your issue or discussion:

- **Versions**: Platform version (from `version.txt` or container image tag), relevant executor version (shown on the Desktop app's "About" page), plus SDK / CLI versions if integrations are involved.
- **Environment & topology**: OS and CPU architecture, Node.js / Python / Docker versions, and deployment mode (Docker Compose / source / single-node / multi-replica).
- **Minimal reproduction**: Exact steps or a minimal runnable config/script that triggers the problem.
- **Full error output**: Complete error messages, HTTP status codes, and key stack traces—avoid pasting only a one-line summary.
- **Relevant log excerpts**: For example, server logs from `docker compose logs admin-api --tail 200`, or executor runtime logs.

> **Sanitize logs and configs before posting**: Always remove JWTs, API keys, executor tokens, database passwords, task secrets, and sensitive internal addresses. When sharing config structure, follow `.env.example` and replace real values with placeholders.

### Response Expectations

AutoCodeFlow is maintained by community contributors on a volunteer basis and does not include a commercial SLA:

- Please allow 3–5 business days for an initial response on regular issues and discussions.
- Avoid filing duplicate issues or cross-posting reminders across multiple channels for the same topic.
- Fixes are generally prioritized by impact and severity.

For private security reporting and response targets, see [SECURITY.md](SECURITY.md).

---

## 中文

### 求助路径

| 你的需求 | 推荐入口 | 说明 |
|---|---|---|
| 查阅使用、部署与 SDK 文档 | [文档中心](docs/README.md) / [在线文档站](https://luludeer.github.io/AutoCodeFlow/) | 按角色组织的入门教程、运维手册、API 与 SDK 文档 |
| 咨询「怎么用 / 怎么配置」与方案交流 | [GitHub Discussions](https://github.com/LuluDeer/AutoCodeFlow/discussions) | 使用问答、实践分享与架构讨论 |
| 实时交流与反馈 | QQ 群 `140441528` | 快速提问与交流；完整的问题报告仍建议走 GitHub Issue |
| 报告产品缺陷（Bug） | [新建 Bug Issue](https://github.com/LuluDeer/AutoCodeFlow/issues/new?template=bug_report.yml) | 按模板补充复现路径、版本信息与报错日志 |
| 提交功能建议 | [新建 Feature Issue](https://github.com/LuluDeer/AutoCodeFlow/issues/new?template=feature_request.yml) | 描述使用场景、痛点与期望行为 |
| 反馈文档错误或过时内容 | [新建文档 Issue](https://github.com/LuluDeer/AutoCodeFlow/issues/new?template=docs_issue.yml) | 注明页面路径与不一致处 |
| 报告安全漏洞 | [GitHub Security Advisories](https://github.com/LuluDeer/AutoCodeFlow/security/advisories/new) | **请勿开公开 Issue**，详见 [SECURITY.md](SECURITY.md) |
| 参与代码或文档贡献 | [CONTRIBUTING.md](CONTRIBUTING.md) | 开发环境搭建、提交规范与 PR 流程 |

### 提问前自查清单

大多数常见部署与运行问题在文档中已有说明，建议按以下顺序排查一遍：

1. [快速上手](docs/quickstart.md) —— 确认运行环境、依赖版本与初始配置是否完整。
2. [部署指南](docs/deployment.md) —— 核对环境变量、端口映射、反向代理与容器参数。
3. [运维手册](docs/operations.md) —— 使用健康检查与常见故障排查命令定位异常组件。
4. [已知问题](docs/atlas/08-workflows/troubleshooting/known-issues.md) —— 确认是否属于已登记的已知问题或平台限制。
5. [升级指南](docs/UPGRADING.md) —— 若发生在升级之后，检查数据库迁移与新增配置是否同步完成。
6. [GitHub Discussions](https://github.com/LuluDeer/AutoCodeFlow/discussions) 与 [GitHub Issues](https://github.com/LuluDeer/AutoCodeFlow/issues) —— 搜索是否已有同类讨论或现成解决方案。

### 提问时请附上的信息

为了便于快速复现与定位，建议在 Issue 或讨论中提供以下上下文：

- **版本信息**：平台版本（可查看 `version.txt` 或所用容器镜像 tag）、相关执行器版本（桌面执行器可在应用「关于」页面查看），如涉及集成请同时提供 SDK / CLI 版本。
- **部署与运行环境**：操作系统与 CPU 架构、Node.js / Python / Docker 版本，以及部署形态（Docker Compose / 源码部署 / 单机 / 多副本）。
- **最小复现步骤**：触发问题的具体操作路径或最小可运行配置/脚本。
- **完整报错原文**：保留完整错误提示、HTTP 状态码与关键堆栈，不要仅截取单句摘要。
- **相关日志片段**：例如通过 `docker compose logs admin-api --tail 200` 导出的服务端日志，或执行器侧运行日志。

> **日志与配置脱敏提醒**：公开张贴前请务必删除 JWT、API Key、执行器令牌、数据库口令、任务密钥与敏感内网地址；展示配置结构时请以 `.env.example` 为参考并用占位符替代真实值。

### 响应预期

本项目由社区维护者利用业余时间维护，不提供商业 SLA 承诺：

- 请为普通 Issue 与讨论预留 3–5 个工作日的响应窗口；
- 请避免就同一问题重复提交多个 Issue 或在多个渠道同时催促；
- 问题修复优先级通常依据影响范围与严重程度排序。

安全漏洞的私密上报与响应承诺见 [SECURITY.md](SECURITY.md)。
