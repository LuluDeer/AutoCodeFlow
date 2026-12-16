# packages — 共享 SDK / CLI / 协议包

> 最后核对：2026-12-16 · 对应代码：`packages/*`

本目录是 monorepo 内跨应用复用的发布物：Node/Python 双 SDK、CLI、MCP 服务端、
执行器协议与契约向量、文档站构建链。各包的职责与用法见其自身 README；本文件只做
**目录名 ↔ 发行名 ↔ 导入模块名**对照，避免按名字猜依赖踩空。

## 名字对照表

### npm 发行物

| 目录 | npm 发行名 | 导入包名 | 版本 | 许可 |
|---|---|---|---|---|
| `acf-cli/` | `@autocodeflow/cli` | —（可执行命令树） | 2.5.0 | MIT |
| `autocodeflow-node-sdk/` | `@autocodeflow/sdk` | `@autocodeflow/sdk` | 2.5.0 | MIT |
| `mcp-server/` | `autocodeflow-mcp-server` | —（MCP 服务端进程） | 2.5.0 | MIT |
| `docs-site/` | `autocodeflow-docs-site` | —（预发布文档站构建链） | 1.0.1 | AGPL-3.0-only |

### PyPI 发行物

| 目录 | PyPI 发行名 | 导入模块名 | 版本 | 许可 |
|---|---|---|---|---|
| `autoflow-sdk/` | `autoflow-sdk` | `autoflow_sdk` | 2.5.0 | MIT |
| `autocodeflow-ai/` | `autocodeflow-ai` | `autocodeflow_ai` | 0.3.4 | MIT |
| `autocodeflow-db/` | `autocodeflow-db` | `autocodeflow_db` | 0.3.4 | MIT |
| `autocodeflow-http/` | `autocodeflow-http` | `autocodeflow_http` | 0.3.4 | MIT |
| `autocodeflow-notify/` | `autocodeflow-notify` | `autocodeflow_notify` | 0.3.4 | MIT |

### 不发版的协议/契约目录

| 目录 | 内容 |
|---|---|
| `executor-protocol/` | `protocol.json` 执行器注册/心跳/回调协议与兼容性矩阵 |
| `contract-fixtures/` | `contract.json` 四端共享契约向量与生成的分类器 |

## 已知名字坑（登记，勿再踩）

- **`autocodeflow-sdk` 这个包名不存在**：Node SDK 是 scoped 名 `@autocodeflow/sdk`，
  Python SDK 是 `autoflow-sdk`。`pip install autocodeflow-sdk` / `npm i autocodeflow-sdk`
  都会解析失败。
- **目录名 ≠ 发行名**：`autocodeflow-node-sdk/` 目录对应的 npm 名是 `@autocodeflow/sdk`；
  `autoflow-sdk/` 目录对应的 PyPI 名是 `autoflow-sdk`。写安装示例、文档引用与依赖声明时
  以本表为准，不要照目录名拼发行名。
- 两套命名（`autoflow-*` 与 `autocodeflow-*`、scoped 与非 scoped）是历史遗留；
  统一命名列入后续 major 评估，未拍板前不要在本目录外改名。
