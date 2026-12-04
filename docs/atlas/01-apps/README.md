# 应用（01-apps）

> **最后核对**：2026-12-04

7 个应用逐一拆解。admin-api / admin-web / executor-desktop 有独立子目录（内含逐模块 / 逐页面 / 逐子系统文档），其余为单篇。

| 文档 | 内容 |
|---|---|
| [admin-api/README.md](admin-api/README.md) | NestJS 后端（含 modules/ 每模块一篇） |
| [admin-web/README.md](admin-web/README.md) | React 管理前端（含 pages/ 分组拆解） |
| [executor-node/README.md](executor-node/README.md) | Node.js 执行器 |
| [executor-python/README.md](executor-python/README.md) | Python 执行器 |
| [executor-desktop/README.md](executor-desktop/README.md) | Electron 桌面执行器（→ [desktop-surfaces](executor-desktop/desktop-surfaces.md) 窗口与页面 / [agent](executor-desktop/agent.md) 执行器 Agent / [local-agent](executor-desktop/local-agent.md) 离线工作台 / [ipc-and-security](executor-desktop/ipc-and-security.md)） |
| [registry-npm.md](registry-npm.md) | Verdaccio 私有 npm 仓库 |
| [registry-pypi/README.md](registry-pypi/README.md) | 自建 PyPI 私有仓库 |
| [executor-contract.md](executor-contract.md) | 执行器协议契约（单一事实源为 [packages/executor-protocol](../02-packages/executor-protocol.md) 的 `protocol.json`） |
| [executors-comparison.md](executors-comparison.md) | 三执行器能力对比 |
