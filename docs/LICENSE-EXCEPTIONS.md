# 许可例外裁定：MIT 子包独立性记录（DEP-06）

> **状态**：内部裁定痕迹，供审计与分发复核。**证据级别**：静态探查（逐文件读取
> `package.json` / `pyproject.toml` 与源码 import 关系；未做打包产物真机比对）。
> **非法律意见**：本文档是工程侧的独立性论证与可审计痕迹，最终许可/分发边界须由
> 法务或产品复核后确认。
>
> **复核日（review_by）**：2027-06-30 · **复核责任人**：仓库维护者；许可/分发结论
> 由法务或产品会签。**下次复核**：到期前 30 天内复核依赖面、打包产物与本节结论；
> 任一条目在复核日前若发生跨包依赖变化，须先更新本记录再发布。

## 1. 背景与问题

台账 DEP-06（本机审计记录 `audit-live/2026-12-15/12-dependencies-supply-chain.md`，未入库）记录：
本仓库根与应用面声明 **AGPL-3.0-only**，而 3 个已发布 npm 包与 5 个 Python 包声明
**MIT**；仓内此前没有「为何这些子包可以 MIT」的书面裁定。本文档逐包给出独立性论证、
仓内依赖图、复核日与复核口径，作为该结论的可审计痕迹。

判定口径（适用于下文所有条目）：一个子包可声明宽松许可，前提是——

1. **不 import、不打包、不衍生 AGPL 应用源码**：运行时源码与发布产物中不出现应用面
   （`apps/admin-api/**`、`apps/executor-node/**`、`apps/executor-desktop/**`、
   `apps/admin-web/**`、`apps/executor-python/**`、`apps/registry-pypi/**`）的模块；
2. **运行时第三方依赖均为宽松许可**（MIT / ISC / Apache-2.0 / BSD / BlueOak 等），
   无 GPL / AGPL / SSPL / 强 Copyleft 依赖反向带入；
3. **仓内边只到共享协议夹具或测试工具**：夹具本身是独立的 JSON 协议样本或测试桩，
   不承载应用业务逻辑；测试期引用不进发布产物；
4. **实现独立**：包内代码为独立编写，未复制 AGPL 应用的业务逻辑、配置或数据模型。

> 反证纪律：下文凡不满足上述任一条、或证据不足以判定的，均标注「存疑 / 需法务确认」，
> 不做强行论证。

## 2. 仓库与应用面的 AGPL-3.0-only 声明位置

| 位置 | 字段 / 文件 | 许可 |
|---|---|---|
| 仓库根 | `package.json` `license`（第 5 行） | AGPL-3.0-only |
| 仓库根 | `LICENSE`（AGPL-3.0 全文） | AGPL-3.0-only |
| `apps/admin-api` | `package.json` `license`（第 7 行） | AGPL-3.0-only |
| `apps/admin-web` | `package.json` `license`（第 4 行） | AGPL-3.0-only |
| `apps/executor-desktop` | `package.json` `license`（第 4 行） | AGPL-3.0-only |
| `apps/executor-node` | `package.json` `license`（第 4 行） | AGPL-3.0-only |
| `apps/executor-python` | 无 manifest 级 license 字段；继承仓库根 `LICENSE` | AGPL-3.0-only（继承，见 §8-A） |
| `apps/registry-pypi` | 无 manifest 级 license 字段；继承仓库根 `LICENSE` | AGPL-3.0-only（继承，见 §8-A） |
| `apps/registry-npm` | 仅静态 registry 配置（`config.yaml`），无可执行代码 | 随仓库根 |

## 3. npm 子包裁定（3 个）

### MIT-NPM-01 · `@autocodeflow/cli`（`packages/acf-cli`）

- **清单位置**：`packages/acf-cli/package.json`，`license: "MIT"`，`main: dist/index.js`，
  `bin.acf: dist/index.js`，发布文件 `files: ["dist", "!dist/__tests__"]`；包内 `LICENSE`
  为 MIT 全文（Copyright 2026 LuluDeer）。
- **仓内依赖图**：
  - 入边：无（独立 CLI，不被任何应用面以 npm 依赖形式引用）。
  - 出边（运行时）：无仓内业务包；源码仅通过测试夹具
    `../../../contract-fixtures/contract.json` 读取共享协议样本（测试面）。
  - 第三方运行时依赖：`axios`、`chalk`、`cli-table3`、`commander`、`conf`、`ora`
    （均为宽松许可；依赖面许可直方图见分片 12 §2.3，仓内无 GPL/AGPL/SSPL 命中）。
- **源码 import 证据**：`src/**` 的仓内引用只到自身模块（`../client.js`、`../commands/*`
  等）与上述测试夹具；未 import 任何 `apps/**` 应用模块；`dist/` 产物 grep 不到
  应用面模块标识（`modules/orchestration` / `employee-budget` / `orchestration-node`
  等，0 命中）。
- **独立性论证**：CLI 是对服务端 HTTP/协议面的独立命令行封装，业务流程、鉴权状态、
  编排逻辑均在应用面；本包不携带应用源码，运行时第三方依赖无强 Copyleft，满足 §1 四条。
- **存疑 / 待复核**：无阻断项。发布前仍需按 §7 复核 `dist/` 未误打包应用源码。
- **复核日**：2027-06-30 · **复核口径**：重新跑仓内 import 扫描 + 发布产物内容核对。

### MIT-NPM-02 · `@autocodeflow/sdk`（`packages/autocodeflow-node-sdk`）

- **清单位置**：`packages/autocodeflow-node-sdk/package.json`，`license: "MIT"`，
  `main: dist/index.js`，`files: ["dist"]`；包内 `LICENSE` 为 MIT 全文。
- **仓内依赖图**：
  - 入边：无（独立 SDK；应用面不以 npm 依赖引用本包）。
  - 出边（运行时）：无仓内业务包；测试夹具 `../../../contract-fixtures/contract.json`
    （测试面）。
  - 第三方运行时依赖：`axios`（宽松许可）。
- **源码 import 证据**：`src/**` 仓内引用仅自身模块（`../context`、`../http-client`、
  `../logger`、`../types`）与测试夹具；`@autocodeflow/sdk` 字样为包名自指（注释与
  自引用），非跨包依赖；`dist/` 无应用面模块标识命中。
- **独立性论证**：SDK 是任务执行上下文、回调客户端与 HTTP 封装的独立 TypeScript 实现，
  不复制应用面的服务端编排、预算、租约等业务逻辑；满足 §1 四条。
- **存疑 / 待复核**：无阻断项。注意 SDK 与 `autoflow-sdk`（Python）保持版本 lockstep，
  两侧实现各自独立，未跨语言复制源码。
- **复核日**：2027-06-30 · **复核口径**：import 扫描 + 产物核对 + 两侧 SDK 实现边界复查。

### MIT-NPM-03 · `autocodeflow-mcp-server`（`packages/mcp-server`）

- **清单位置**：`packages/mcp-server/package.json`，`license: "MIT"`，
  `main: dist/index.js`，`bin.autocodeflow-mcp: dist/index.js`，`files: ["dist"]`；
  包内 `LICENSE` 为 MIT 全文。
- **仓内依赖图**：
  - 入边：无。
  - 出边（运行时）：无仓内业务包；测试夹具 `../../../contract-fixtures/contract.json`。
    测试文件引用 `../../../../scripts/lib/mcp-tool-sources.mjs`（仓内工具库，
    仅 `__tests__/admin-hints.test.ts` import；`files: ["dist"]`，该库不进发布产物）。
  - 第三方运行时依赖：`@modelcontextprotocol/sdk`、`zod`（宽松许可）。
- **源码 import 证据**：生产 `src/**` 未 import `apps/**` 模块；`@nestjs/common`
  仅出现在测试注释里（`__tests__/admin-hints.test.ts` 的反例说明），无生产 Nest 依赖；
  `dist/` 无应用面模块标识命中。
- **独立性论证**：MCP 服务端是工具面网关实现，把任务/审批/部署等动作暴露给 MCP 客户端；
  其业务编排仍在应用面，本包不携带 AGPL 应用源码，满足 §1 四条。
- **存疑 / 待复核**：工具面含 `delete_task` / `kill_execution` / `broadcast` /
  `approve_deployment` 等破坏性动作（台账 PKG-03，权限面另案处理）；该问题是访问控制
  议题，不改变本包许可独立性结论，但发布前须确认破坏性动作开关已落地。
- **复核日**：2027-06-30 · **复核口径**：import 扫描 + 产物核对 + 工具权限面复查。

## 4. Python 子包裁定（5 个）

### MIT-PY-01 · `autocodeflow-ai`（`packages/autocodeflow-ai`）

- **清单位置**：`packages/autocodeflow-ai/pyproject.toml`，`license = { text = "MIT" }`，
  包内 `LICENSE` 为 MIT 全文。
- **仓内依赖图**：
  - 入边：无（应用面 `executor-python` 生产代码不 import 本包；仅测试用
    `pytest.importorskip('autoflow_sdk.context')` 做可选集成探测，见 §6）。
  - 出边（运行时）：无其它已发布 Python 包；第三方依赖见 pyproject：`openai>=1.0.0`、
    `httpx>=0.25.0`。
- **源码 import 证据**：`autocodeflow_ai/analyzer.py` 仅导入标准库（`asyncio`、`json`、
  `logging`、`re`、`dataclasses`、`typing`）与延迟导入的 `httpx`；未 import 应用面模块，
  未 import 其它 `autocodeflow_*` / `autoflow_sdk` 包。
- **独立性论证**：AI 结果分析 / 错误诊断 / 摘要封装为独立实现，提示词模板、长度边界与
  脱敏调用均在包内自洽；不衍生 AGPL 应用逻辑，满足 §1 四条。
- **存疑 / 待复核**：pyproject 声明 `openai` 依赖，但当前源码经 `httpx` 直连 Provider，
  未 `import openai`；该声明与实现存在偏差（见 §8-B），待复核清理或补回使用。
- **复核日**：2027-06-30 · **复核口径**：源码 import 扫描 + pyproject 依赖与实现对齐复查。

### MIT-PY-02 · `autocodeflow-db`（`packages/autocodeflow-db`）

- **清单位置**：`packages/autocodeflow-db/pyproject.toml`，`license = { text = "MIT" }`，
  包内 `LICENSE` 为 MIT 全文。
- **仓内依赖图**：
  - 入边：无。
  - 出边（运行时）：无其它已发布 Python 包；第三方依赖 `sqlalchemy>=2.0`、
    `psycopg2-binary>=2.9`（宽松许可）。
- **源码 import 证据**：`autocodeflow_db/connection.py` 仅导入标准库与 `sqlalchemy`
  （`create_engine`、`Engine`、`make_url`、`Session`、`sessionmaker`）；无应用面模块、
  无跨已发布包 import。
- **独立性论证**：数据库会话 / 引擎配置辅助为独立实现；表结构、迁移与业务事务边界在
  应用面，本包不携带 AGPL 代码，满足 §1 四条。
- **存疑 / 待复核**：无阻断项。已知待办（台账 DATA-09）：本包未注会话时区，与 Node 侧
  时区口径不一致——属正确性议题，不影响许可独立性。
- **复核日**：2027-06-30 · **复核口径**：import 扫描 + 依赖许可复查。

### MIT-PY-03 · `autocodeflow-http`（`packages/autocodeflow-http`）

- **清单位置**：`packages/autocodeflow-http/pyproject.toml`，`license = { text = "MIT" }`，
  包内 `LICENSE` 为 MIT 全文。
- **仓内依赖图**：
  - 入边：无。
  - 出边（运行时）：无其它已发布 Python 包；第三方依赖 `httpx>=0.25.0`、
    `tenacity>=8.0.0`（宽松许可）。
- **源码 import 证据**：`autocodeflow_http/client.py` 仅导入标准库、`httpx`、`tenacity`；
  无应用面模块、无跨已发布包 import。
- **独立性论证**：HTTP 客户端（重试、鉴权、熔断器）为独立实现，与应用面的服务端路由、
  队列、鉴权逻辑无代码复用，满足 §1 四条。
- **存疑 / 待复核**：无阻断项。
- **复核日**：2027-06-30 · **复核口径**：import 扫描 + 依赖许可复查。

### MIT-PY-04 · `autocodeflow-notify`（`packages/autocodeflow-notify`）

- **清单位置**：`packages/autocodeflow-notify/pyproject.toml`，`license = { text = "MIT" }`，
  包内 `LICENSE` 为 MIT 全文。
- **仓内依赖图**：
  - 入边：无。
  - 出边（运行时）：无其它已发布 Python 包；第三方依赖 `httpx>=0.25.0`（宽松许可）。
- **源码 import 证据**：`autocodeflow_notify/notify.py` 仅导入标准库与 `httpx`；
  无应用面模块、无跨已发布包 import。
- **独立性论证**：通知通道客户端为独立实现；通知模板、订阅与调度在应用面，本包不携带
  AGPL 代码，满足 §1 四条。
- **存疑 / 待复核**：无阻断项。
- **复核日**：2027-06-30 · **复核口径**：import 扫描 + 依赖许可复查。

### MIT-PY-05 · `autoflow-sdk`（`packages/autoflow-sdk`）

- **清单位置**：`packages/autoflow-sdk/pyproject.toml`，`license = { text = "MIT" }`，
  包内 `LICENSE` 为 MIT 全文；版本与 `@autocodeflow/sdk` lockstep（发布版本一致性守卫
  在 release 流水线）。
- **仓内依赖图**：
  - 入边：应用面 `executor-python` 生产代码不 import 本包；测试经
    `pytest.importorskip` 可选探测（SDK 未安装即跳过，非失败）。
  - 出边（运行时）：无其它已发布 Python 包；第三方依赖 `httpx>=0.24.0`、`pyyaml>=6.0`、
    `pydantic>=2.0`（宽松许可）。
- **源码 import 证据**：`autoflow_sdk/` 内模块互引（`context`、`callback`、`http`、
  `logger`、`models`、`result`）均为包内自指；`from autoflow_sdk import TaskContext`
  为自引用；无应用面模块、无跨已发布包 import。
- **独立性论证**：Python 任务执行 SDK（上下文、回调、结果、模型）为独立实现；与 Node
  SDK 两侧代码各自编写，未跨语言复制，满足 §1 四条。
- **存疑 / 待复核**：无阻断项。
- **复核日**：2027-06-30 · **复核口径**：import 扫描 + 与 Node SDK 实现边界复查。

## 5. 仓内依赖图汇总

```text
应用面（AGPL-3.0-only）
  apps/admin-api ──┐
  apps/admin-web ──┤
  apps/executor-node ──┼── 仅读取共享协议夹具（测试/样本，MIT）：
  apps/executor-desktop ┤   packages/contract-fixtures/contract.json
  apps/executor-python ──┤   packages/executor-protocol/protocol.json
  apps/registry-pypi ──┘

已发布 npm（MIT）
  @autocodeflow/cli        运行时第三方：axios chalk cli-table3 commander conf ora
  @autocodeflow/sdk        运行时第三方：axios
  autocodeflow-mcp-server  运行时第三方：@modelcontextprotocol/sdk zod
  （三者仓内边：仅测试夹具 contract.json；mcp-server 测试另引 scripts/lib 工具库，不进产物）

已发布 Python（MIT）
  autocodeflow-ai     运行时第三方：httpx（pyproject 另声明 openai，见 §8-B）
  autocodeflow-db     运行时第三方：sqlalchemy psycopg2-binary
  autocodeflow-http   运行时第三方：httpx tenacity
  autocodeflow-notify 运行时第三方：httpx
  autoflow-sdk        运行时第三方：httpx pyyaml pydantic

  方向：应用面 ─✕→ 已发布子包（无运行时 import）；
        已发布子包 ─✕→ 应用面（无反向依赖）；
        子包之间：npm 三个互无依赖，Python 五个互无依赖。
```

## 6. 应用面与已发布包的接触点（如实记录）

- `apps/executor-python/tests/test_execute.py` 等用 `pytest.importorskip('autoflow_sdk.context')`
  做跨模块契约探测：SDK 未安装时跳过而非失败；生产代码不 import 已发布 Python 包
  （`routers/execute.py` 中相关引用仅为注释与 AST 守卫说明）。
- 三个 npm 已发布包的测试读取 `packages/contract-fixtures/contract.json`；该夹具是
  独立 JSON 协议样本（MIT），不包含应用业务逻辑。
- `packages/mcp-server` 测试引用 `scripts/lib/mcp-tool-sources.mjs`；发布文件仅 `dist`，
  该仓内工具库不进入 npm 产物。

## 7. 复核安排

| 项 | 口径 |
|---|---|
| 复核日 | 2027-06-30（所有条目统一） |
| 复核责任人 | 仓库维护者；许可/分发结论由法务或产品会签 |
| 复核动作 | ① 重跑仓内 import 扫描，确认无应用面模块进入子包；② 核对发布产物（`dist/`、
  Python 包）内容；③ 复查第三方依赖许可直方图；④ 更新本表结论与复核日 |
| 提前复核触发 | 任一子包新增仓内依赖、发布链路变更、或收到第三方许可问询 |
| 到期未复核 | 视为该条 MIT 声明证据失效；未完成复核前不应对外发布对应子包 |

## 8. 未决 / 存疑清单

- **8-A（manifest 缺口）**：`apps/executor-python`、`apps/registry-pypi` 无 manifest
  级 license 字段，仅继承仓库根 `LICENSE`；建议补 `pyproject.toml` license 声明或在
  应用清单显式标注，避免分发时许可归属不清。属应用面缺口，不影响 §3/§4 子包结论。
- **8-B（声明与实现偏差）**：`autocodeflow-ai` pyproject 声明 `openai>=1.0.0`，当前
  源码走 `httpx` 直连、未 `import openai`；需复核是补回 SDK 使用还是移除该依赖。
  属依赖清单清理议题，不构成许可耦合证据。
- **8-C（证据级别）**：本文档基于静态源码与清单读取；打包产物是否夹带 AGPL 代码未经
  真机构建/分发验证。对外分发前建议在可复现构建环境核对产物清单。
- **8-D（法务确认）**：各子包与 AGPL 应用「同仓开发、独立发布」的边界在具体司法辖区的
  适用性，须法务确认；工程侧结论不替代法律意见。

## 9. 相关台账条目归属

- **DEP-06（本条目）**：本文档承接；独立性论证、依赖图、复核日均已落盘。
- **DEP-09**：8 份清单 `overrides` 单一事实源与守卫，见 `scripts/overrides.json`、
  `scripts/check-overrides-single-source.mjs` 与 `round4-S4-3.md`。
- **DEP-13（FSL / 无 license 依赖登记）**：`sentry@0.49.0`（FSL-1.1-Apache-2.0，dev 链）、
  `pause@0.0.1`（无 license 字段）、`applescript@1.0.0`（无 license 字段）三处的处置
  登记不在本文档边界内，移交依赖审查台账（`docs/DEPENDENCY-REVIEW-LOG.md`）维护；
  本机静态读取的许可字段证据已记入 `round4-S4-3.md` 报告。
