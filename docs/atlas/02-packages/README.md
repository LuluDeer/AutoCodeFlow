# packages/ 包生态总览

> 所属: docs/atlas/02-packages · 最后核对: 2026-12-28 · 对应代码: packages/

## 一句话定位

`packages/` 收纳 AutoCodeFlow 全部 **12 个可复用包**：两个面向人与 AI Agent 的操作入口（CLI、MCP Server）、两个任务侧 SDK（Node / Python）、一个跨 Web/桌面共享的工作台 UI 原语包（`workbench-ui`）、四个任务脚本可用的 Python 工具库、两份跨端契约向量（客户端信封 + 执行器三方协议 v9），以及 SDK 文档站。除 `workbench-ui`、`docs-site`、`contract-fixtures`、`executor-protocol` 外，其余均具备独立包发布形态（npm / PyPI）。

## 包索引表（名称与版本摘自各 package.json / pyproject.toml）

| 目录 | 发布名 | 当前版本 | 形态 | 一句话职责 | 文档 |
|---|---|---|---|---|---|
| `packages/acf-cli` | `@autocodeflow/cli`（bin: `acf`） | `2.8.0` | npm（scope 包） | 命令行管理中台全量能力（38 节 / 145 子命令 / 161 叶子动作） | [acf-cli](acf-cli.md) |
| `packages/mcp-server` | `autocodeflow-mcp-server`（bin: `autocodeflow-mcp`） | `2.8.0` | npm | MCP Server（100 工具 / 27 注册函数 + 7 Prompts + 5 Resources + `--doctor`） | [mcp-server](mcp-server.md) |
| `packages/autocodeflow-node-sdk` | `@autocodeflow/sdk` | `2.8.0` | npm | Node/TS SDK：TaskContext、结构化日志、回调客户端 | [node-sdk](autocodeflow-node-sdk.md) |
| `packages/autoflow-sdk` | `autoflow-sdk` | `2.8.0` | PyPI | Python SDK：TaskContext、回调客户端、HTTP 基础件（Python ≥ 3.10） | [autoflow-sdk](autoflow-sdk.md) |
| `packages/workbench-ui` | `@autocodeflow/workbench-ui`（private） | `2.8.0` | 仓内 TS 源码包 | 桌面优先、兼容 Web 的 Agent 工作台设计令牌（`tokens.css`）与核心 UI 原语 | 源码 `packages/workbench-ui/DESIGN.md` |
| `packages/autocodeflow-ai` | `autocodeflow-ai` | `0.4.1` | Python 辅助库 | AI 分析助手（错误诊断 / 日志问答，OpenAI/Ollama） | [python-libs/ai](python-libs/ai.md) |
| `packages/autocodeflow-db` | `autocodeflow-db` | `0.4.1` | Python 辅助库 | SQLAlchemy 会话工厂（任务脚本连库用） | [python-libs/db](python-libs/db.md) |
| `packages/autocodeflow-http` | `autocodeflow-http` | `0.4.1` | Python 辅助库 | 带重试 / 鉴权 / 熔断的 HTTP 客户端 | [python-libs/http](python-libs/http.md) |
| `packages/autocodeflow-notify` | `autocodeflow-notify` | `0.4.1` | Python 辅助库 | 通过 `admin-api` 发通知（企微/钉钉/Slack/邮件/Webhook） | [python-libs/notify](python-libs/notify.md) |
| `packages/executor-protocol` | —（无 package.json，不发布） | 协议 v9 | 静态 JSON | `admin-api` / `executor-node` / `executor-python` 三方共享协议契约（5,353 行，15 数据域） | [executor-protocol](executor-protocol.md) |
| `packages/contract-fixtures` | —（无 package.json，不发布） | — | 静态 JSON | 四个客户端包共享的信封/错误体契约测试向量 | [contract-fixtures](contract-fixtures.md) |
| `packages/docs-site` | `autocodeflow-docs-site`（private） | `1.0.1` | VitePress 站点 | SDK 文档站，发布到 GitHub Pages | [docs-site](docs-site.md) |

> 注意：根 `package.json` 是 `autocodeflow-monorepo`（private），**刻意不启用 npm/yarn workspace 提升**（ARCH-20，各 app/package 独立安装依赖），只提供统一命令转发入口。

## 包间依赖关系图

```text
                        ┌────────────────────────┐
                        │   apps/admin-api       │  REST + 全局 {code,message,data} 信封
                        └──┬───────┬────────┬────┘
           JWT/API Key     │       │ JWT/Key│ 一次性 v1. HMAC 回调凭证
              ┌────────────┘       │        └──────────────┐
   ┌──────────┴─────────┐  ┌───────┴────────┐   ┌──────────┴──────────┐
   │ acf-cli (axios)    │  │ mcp-server     │   │ executor-node /     │
   │ conf + commander   │  │ (fetch +       │   │ executor-python     │
   └────────────────────┘  │  MCP SDK)      │   └──────┬──────────────┘
                           └────────────────┘          │ 注入 env + 下发
                                            ┌──────────┴──────────┐
              任务脚本（Glue/入口文件）        │ TaskContext         │
   ┌──────────────┐  ┌──────────────┐        │  ├ @autocodeflow/sdk│(axios)
   │autocodeflow- │  │autocodeflow- │        │  └ autoflow-sdk     │(httpx)
   │http/ai/db/   │  │notify        │        └─────────────────────┘
   │notify (0.4.1)│  └──────┬───────┘
   └──────────────┘         │ POST /api/notification/send
                            ▼
                       admin-api

   packages/workbench-ui ──共享设计令牌与工作台原语──▶ admin-web / executor-desktop
   packages/executor-protocol/protocol.json (v9) ──生成双端 schema + 三向验真──▶ admin-api / node / python
   packages/contract-fixtures/contract.json ──被 4 端测试加载──▶ acf-cli / mcp-server / 双 SDK
```

- **运行时依赖方向**：CLI / MCP / 双 SDK 均为 `admin-api` 客户端，互不依赖；四个 Python 辅助库彼此零相互依赖，也不依赖 `autoflow-sdk`；`workbench-ui` 仅声明 React / Lucide peerDependencies，不反向依赖控制面或客户端业务。
- **构建期 / 测试期关系**：`contract-fixtures` 与 `executor-protocol` 为跨端唯一契约事实源；`docs-site` 独立构建，不进入任何运行时包。

## lockstep 版本发布策略（证据：`release-please-config.json` + `.github/workflows/`）

四个**对外发布**的包走 **lockstep 单版本线**（`@autocodeflow/sdk`、`autocodeflow-mcp-server`、`@autocodeflow/cli`、`autoflow-sdk`，当前均 2.8.1）：<!-- x-release-please-version -->

1. **`release-please.yml`**（push main 触发）：以单一 root 条目（`.`，`release-type: simple` + `version-file: version.txt`）承担主版本线，`include-component-in-tag: false` 输出裸 tag `vX.Y.Z`，并通过 `extra-files` 广播同步三 npm 包的 `package.json`/`package-lock.json`、`autoflow-sdk` 的 `pyproject.toml` 与 `__init__.py`、`workbench-ui/package.json` 及文档站版本落点。
2. **`release.yml`**（push tag `v*` 触发）：`version-guard` 强校验 tag 与四发布包五处版本号完全一致后，经 `environment: release` 人工审批分别发布 npm（`@autocodeflow/sdk`、`@autocodeflow/cli`、`autocodeflow-mcp-server`）与 PyPI（`autoflow-sdk`）。

四个 Python 辅助库（`autocodeflow-ai` / `db` / `http` / `notify`，当前均 **`0.4.1`**）归独立的 `linked-versions` 组，带组件前缀 tag（如 `autocodeflow-http-v0.4.1`），退出 `v*` 命名空间，不误触发主发布流水线；`workbench-ui` 与 `docs-site` 为仓内私有包，不进对外发布矩阵。

## 各包测试命令速查（根 `package.json` 核实）

| 包 | 根命令 | 底层 |
|---|---|---|
| `acf-cli` | `npm run test:cli` | vitest run |
| `mcp-server` | `npm run test:mcp` | vitest run |
| `autocodeflow-node-sdk` | `npm run test:node-sdk` | jest |
| `autoflow-sdk` | `npm run test:sdk-py` | pytest -q |
| `autocodeflow-http` / `ai` / `notify` / `db` | `npm run test:lib-http` / `ai` / `notify` / `db` | pytest tests -q |
| `docs-site` | `npm run build:docs-site`（构建即死链校验） | vitepress build |
| `executor-protocol` | `node scripts/check-protocol-three-way.mjs`、`check-protocol-breaking.mjs` | 三向与破坏性守卫 |
| `contract-fixtures` | 无独立命令（被四个客户端包的契约测试直接加载） | — |

类型检查：`npm run typecheck:cli` / `typecheck:mcp` / `typecheck:node-sdk`；全量收口 `npm run test:unit` 与 `npm run typecheck:all`。

## 包生态的两条硬约束

1. **ARCH-20**：根 `package.json` 禁用 workspace 依赖提升与 pnpm，各包独立安装依赖，禁止跨包相对路径 import 业务依赖。
2. **契约单向源头**：客户端信封一致性由 [contract-fixtures](contract-fixtures.md) 锁定，执行器线缆协议由 [executor-protocol](executor-protocol.md)（v9）单源生成与三向校验。

## 相关文档

- [产品总览](../00-overview/01-product-overview.md) · [仓库目录树](../00-overview/03-repo-layout.md)
- [admin-api 应用总览](../01-apps/admin-api/README.md) · [executor-node](../01-apps/executor-node/README.md) · [executor-python](../01-apps/executor-python/README.md)
- [MCP 审批流（DEP-04）](../04-flows/approval-flow.md) · [执行回调链路](../04-flows/execution-callback.md)
- [扩展 SDK 能力](../08-workflows/add-new-sdk-capability.md) · [发版流程](../08-workflows/release-process.md)
