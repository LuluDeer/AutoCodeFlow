# packages — 共享 SDK、CLI、MCP 与契约包

> **受众**：在任务脚本、终端、AI 客户端或平台协作开发中引入共享包的工程师。
> **状态**：稳定 · **最后更新**：2026-12-28
> 按使用场景选择包，区分安装名、导入名和可执行命令。开发整个平台请先看[开发指南](../docs/development.md)。

## 包清单与命名对照

### 主线发行包（MIT）

这组包的源码版本与[平台版本](../version.txt)同步。安装时以对应的 npm 或 PyPI 软件包为准；仓库主分支可能包含尚未发布的功能。

| 需求与用法 | 安装 / 启动 | 导入模块 / 命令 | 最低运行时（见清单） |
| --- | --- | --- | --- |
| [写 Node.js 任务](autocodeflow-node-sdk/README.md) | `npm install @autocodeflow/sdk` | `@autocodeflow/sdk` | [Node.js 20](autocodeflow-node-sdk/package.json) |
| [写 Python 任务](autoflow-sdk/README.md) | `python -m pip install autoflow-sdk` | `autoflow_sdk` | [Python 3.10](autoflow-sdk/pyproject.toml) |
| [在终端或 CI 管理任务与运维控制面](acf-cli/README.md)（56 顶层命令/组 · 161 叶子命令） | `npm install -g @autocodeflow/cli` | `acf` | [Node.js 22.12.0](acf-cli/package.json) |
| [连接 MCP 客户端](mcp-server/README.md)（100 工具 · 5 Resources · 7 Prompts） | `npx -y autocodeflow-mcp-server` | `autocodeflow-mcp`（stdio） | [Node.js 20.19](mcp-server/package.json) |

### Python 任务辅助库（MIT）

这些库要求 Python ≥ 3.10，采用[独立版本线](../scripts/version-lines.json)，不随主线发布到公共 PyPI。请从仓库根目录安装源码（如 `python -m pip install -e packages/autocodeflow-http`），或从已上传对应包的私有 PyPI 安装。

| 包名与用法 | 导入模块 | 用途 | 版本与依赖 |
| --- | --- | --- | --- |
| [`autocodeflow-ai`](autocodeflow-ai/README.md) | `autocodeflow_ai` | 分析任务日志与错误根因 | [包清单](autocodeflow-ai/pyproject.toml) |
| [`autocodeflow-db`](autocodeflow-db/README.md) | `autocodeflow_db` | 管理短生命周期任务的 PostgreSQL 会话 | [包清单](autocodeflow-db/pyproject.toml) |
| [`autocodeflow-http`](autocodeflow-http/README.md) | `autocodeflow_http` | 发起带重试、Bearer 鉴权与熔断的异步 HTTP 请求 | [包清单](autocodeflow-http/pyproject.toml) |
| [`autocodeflow-notify`](autocodeflow-notify/README.md) | `autocodeflow_notify` | 经控制面发送多渠道告警通知 | [包清单](autocodeflow-notify/pyproject.toml) |

### 仓内契约、共享界面与文档站

| 目录 | 定位 | 契约或包清单 |
| --- | --- | --- |
| [`executor-protocol/`](executor-protocol/README.md) | 执行器协议与设备身份测试向量（MIT） | [protocol.json](executor-protocol/protocol.json) |
| [`contract-fixtures/`](contract-fixtures/README.md) | 客户端响应信封与参数注入共享测试向量（MIT） | [contract.json](contract-fixtures/contract.json) |
| [`workbench-ui/`](workbench-ui/README.md) | Web 与桌面工作台共享的设计令牌和 7 个 React 基础原语（私有包；详见 [DESIGN.md](workbench-ui/DESIGN.md)） | [package.json](workbench-ui/package.json) |
| [`docs-site/`](docs-site/README.md) | VitePress 文档站构建与源文档同步校验（私有包，AGPL-3.0-only） | [package.json](docs-site/package.json) |

## 常见命名注意事项

- **不要安装 `autocodeflow-sdk`**：这不是本项目的发行名。Node.js 选 `@autocodeflow/sdk`，Python 选 `autoflow-sdk`。
- **目录名不等于发行名**：`autocodeflow-node-sdk/` 对应 `@autocodeflow/sdk`，`autoflow-sdk/` 对应 `autoflow-sdk`（导入名 `autoflow_sdk`）。编写依赖声明与安装命令时请以上表为准。

## 相关文档

- [SDK 使用指南](../docs/sdk-guide.md)
- [CLI 命令地图](../docs/atlas/05-interfaces/cli.md)
- [MCP 工具目录](../docs/atlas/05-interfaces/mcp-tools.md)
- [版本线登记表](../scripts/version-lines.json)
