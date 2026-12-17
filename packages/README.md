# packages — 共享 SDK、CLI、MCP 与契约包

> **受众**：在任务脚本、终端、AI 客户端或平台协作开发中引入共享包的工程师。
> **状态**：稳定 · **最后核对**：2026-12-17
> 总览本仓库全部 **11 个共享包**（4 个 lockstep 主线包、4 个 Python 辅助库、2 个协议/契约包与 1 个文档站构建包），提供目录名、发行名、导入名与版本线对照。

## 包清单与命名对照

### 主线 lockstep 发行包（`2.6.0`，`MIT`）

与平台根版本线（`version.txt`）同步发版：

| 目录 | 发行渠道 | 发行名 | 导入模块 / 命令 | 运行时要求 | 版本 | 许可 |
| --- | --- | --- | --- | --- | --- | --- |
| [`acf-cli/`](acf-cli/README.md) | npm | `@autocodeflow/cli` | `acf`（CLI 命令） | Node `>= 22.12.0` | `2.6.0` | `MIT` |
| [`autocodeflow-node-sdk/`](autocodeflow-node-sdk/README.md) | npm | `@autocodeflow/sdk` | `@autocodeflow/sdk` | Node `>= 20` | `2.6.0` | `MIT` |
| [`mcp-server/`](mcp-server/README.md) | npm | `autocodeflow-mcp-server` | `autocodeflow-mcp`（stdio） | Node `>= 20.19` | `2.6.0` | `MIT` |
| [`autoflow-sdk/`](autoflow-sdk/README.md) | PyPI | `autoflow-sdk` | `autoflow_sdk` | Python `>= 3.10` | `2.6.0` | `MIT` |

### Python 任务辅助库（独立版本线 `0.3.5`，`MIT`）

仓内独立版本线，当前未对外发布至公共 PyPI（支持源码安装或发布至私有 PyPI，版本线治理见 `scripts/version-lines.json`）：

| 目录 | 包名 | 导入模块名 | 运行时要求 | 版本 | 许可 | 用途 |
| --- | --- | --- | --- | --- | --- | --- |
| [`autocodeflow-ai/`](autocodeflow-ai/README.md) | `autocodeflow-ai` | `autocodeflow_ai` | Python `>= 3.10` | `0.3.5` | `MIT` | 任务日志与错误根因 AI 分析 |
| [`autocodeflow-db/`](autocodeflow-db/README.md) | `autocodeflow-db` | `autocodeflow_db` | Python `>= 3.10` | `0.3.5` | `MIT` | 短生命周期任务 PostgreSQL 会话封装 |
| [`autocodeflow-http/`](autocodeflow-http/README.md) | `autocodeflow-http` | `autocodeflow_http` | Python `>= 3.10` | `0.3.5` | `MIT` | 带重试、Bearer 鉴权与熔断的异步 HTTP 客户端 |
| [`autocodeflow-notify/`](autocodeflow-notify/README.md) | `autocodeflow-notify` | `autocodeflow_notify` | Python `>= 3.10` | `0.3.5` | `MIT` | 经控制面发送多渠道告警通知 |

### 协议、契约与文档站包

| 目录 | 定位 | 版本 / 契约版本 | 许可 | 说明 |
| --- | --- | --- | --- | --- |
| [`executor-protocol/`](executor-protocol/README.md) | 协议契约（不发版） | `$schemaVersion: 5` · `protocolVersion: 9` | `MIT` | `protocol.json` 与 `device-identity.vectors.json`，三端唯一契约源 |
| [`contract-fixtures/`](contract-fixtures/README.md) | 契约向量（不发版） | `$schemaVersion: 2` | `MIT` | `contract.json`，客户端响应信封与参数注入共享测试向量 |
| [`docs-site/`](docs-site/README.md) | 文档站（私有，不发版） | `1.0.1` | `AGPL-3.0-only` | VitePress 文档站构建链与源文档同步校验 |

## 常见命名注意事项

- **不存在 `autocodeflow-sdk` 包名**：Node.js SDK 的 npm 发行名是带作用域的 `@autocodeflow/sdk`，Python SDK 的 PyPI 发行名是 `autoflow-sdk`。执行 `npm i autocodeflow-sdk` 或 `pip install autocodeflow-sdk` 会解析失败。
- **目录名不等于发行名**：`autocodeflow-node-sdk/` 对应 `@autocodeflow/sdk`，`autoflow-sdk/` 对应 `autoflow-sdk`（导入名 `autoflow_sdk`）。编写依赖声明与安装命令时请以上表为准。

## 相关文档

- [SDK 使用指南](../docs/sdk-guide.md)
- [CLI 命令地图](../docs/atlas/05-interfaces/cli.md)
- [MCP 工具目录](../docs/atlas/05-interfaces/mcp-tools.md)
- [版本线登记表](../scripts/version-lines.json)
