# executor-protocol — 执行器三方协议契约向量（v9）

> 所属: docs/atlas/02-packages · 最后核对: 2026-12-28 · 对应代码: packages/executor-protocol/protocol.json

## 一句话定位

将 **`admin-api` / `executor-node` / `executor-python`** 三方必须一致的执行器协议语义固化为语言无关的单一事实源 **`packages/executor-protocol/protocol.json`**（当前 **5,353 行**、线缆协议 **`currentProtocolVersion = 9`**、`$schemaVersion = 5`、`supportedMinProtocolVersion = 1`、共 **15 个数据域**与 **16 条 `executorNodeOnly` 登记端点**）；由它生成 Node 侧 zod 与 Python 侧 pydantic schema，并由三端测试直接加载断言。

## 为什么有它

dispatch 载荷、心跳三态字段（`reservedSlots` / `deployedApps` / `registrationConflict` / `taskSandbox`）、回调载荷（`attemptSeq` / `failureReason` / 日志截断 / artifacts）以及运维诊断端点的一致性，过去只能靠注释互相约定。契约向量把协议变成可执行、可生成的硬门禁：**只改一侧不改协议或其他端，CI 立刻红灯**。

## 内容分区（`protocol.json` 15 个数据域）

| # | 数据域键 | 钉住什么 |
|---|---|---|
| 1 | `versioning` | 当前协议版本 **`9`**、最低支持版本 `1`、v1–v9 兼容矩阵（含 v8 `registrationConflict`、v9 `taskSandbox` 与 `RegisterPayload` 键集注记）及 4 条演进规则 |
| 2 | `executorNodeOnly` | **16 条登记端点**：覆盖 Node 独有部署/包升级/停机/oplog 面（`/api/deploy`、`/api/update-package`、`/api/update-package/status`、`/api/app-status`、`/api/app-start`、`/api/app-stop`、`/api/app-uninstall`、`/api/shutdown`、`/api/oplog`）以及运维诊断/排空/自检/遥测契约端点（`/api/config/effective`、`/api/gc-workdir`、`/api/diagnostics`、`/api/drain`、`/api/probe-egress`、`/api/sandbox/self-test`、`/api/telemetry/runtime`；后 7 项与 `/metrics` 现亦已在 `executor-python` 对等落地） |
| 3 | `readiness` | 三组件状态取值、ready / notReady 判据与载荷形状 |
| 4 | `timeout` | 无界哨兵值（`0`）与 min/max 边界 |
| 5 | `timeoutPrecedence` | 多来源超时参数的优先级顺序 |
| 6 | `failureReason` | 15 个失败枚举值（3 个 admin 内部专用 + 12 个允许执行器上报）与分类器规则 |
| 7 | `secrets` | 任务级 secrets 键名模式、保留前缀与注入规则（含测试向量） |
| 8 | `params` | 协议 v5 `AUTOFLOW_<KEY>` 裸字符串 + `AUTOFLOW_PARAMS_JSON` 注入向量 |
| 9 | `envForward` | 公共透传变量、仅运行时变量与永不透传黑名单 |
| 10 | `schemas` | 15 个载荷 JSON Schema：`TaskConfig`、`ExecuteRequest`、`RegisterPayload`、`HeartbeatPayload`（含 v8 `registrationConflict`、v9 `taskSandbox`、`capabilities`）、`ConfigReloadRequest` / `Response`、`HealthReadyResponse`、`HealthStatus`、`AdminStatus`、`KillResponse`、`LogsResponse`、`ControlCommand`、`CommandResult`、`CallbackArtifact`、`CallbackPayload`（含严格整数 `attemptSeq`） |
| 11 | `schemaVectors` | 与上述 Schema 对应的正/负边界测试向量（含 `RegisterPayload`、`taskSandbox` 三态、`attemptSeq` 严格整数拒绝字符串强转等） |
| 12 | `networkPolicy` | 地址分类（含云元数据地址）、DNS 解析与私网出网策略向量 |
| 13 | `errorStatusCodes` | 请求/协议/策略/容量/停机拒绝状态码与不变量 |
| 14 | `taskFieldAliases` | 任务字段旧名别名与归一规则 |
| 15 | `callbackLogRetention` | 内存日志上限、截断标记与终态回调字符预算 |

每个分区均带 `xConsumption` / `xConsumptionNote` 标明消费方，防止契约向量退化为无人读取的死配置。

## 生成链与守卫

`protocol.json` 配套「生成 → 漂移门 → 三向真跑 → 破坏性变更闸 → 并发竞态测试」完整守护链：

| 环节 | 入口 | 作用 |
|---|---|---|
| 生成 | `node scripts/generate-executor-protocol.mjs` | 生成 `apps/executor-node/src/generated/protocol.schemas.ts`（zod）与 `apps/executor-python/generated/protocol_schemas.py`（pydantic），以及两侧同名的 `failure-classifier` / `protocol-categories` / `protocol-metadata-addresses` |
| 漂移 | CI job `executor-protocol-drift` | 重跑生成并 `git diff --exit-code`，生成物漂移即红 |
| 三向 | `node scripts/check-protocol-three-way.mjs` | 用同一份向量真跑两侧实现并规范化比对，防止双端一起跑偏 |
| 破坏性 | `node scripts/check-protocol-breaking.mjs` | 将 `versioning.evolutionRules` 落成机检（基线 `scripts/protocol-breaking-baseline.json`，豁免走 `scripts/protocol-breaking-acknowledgements.json`） |
| 并发 | `npm run test:executor-protocol-layer-race` | 真 HTTP 心跳 × 真调度占坑竞态验证（需 PG，不进离线守卫链） |

**生成物一律禁止手改**：改协议先改 `packages/executor-protocol/protocol.json` 并补充向量 → 跑生成脚本 → 同步三端实现与测试 → 守卫全绿后再提交。

## 相关文档

- 执行器协议字段详解：[执行器协议契约（v9）](../01-apps/executor-contract.md)
- 执行器实现：[executor-node](../01-apps/executor-node/README.md) · [executor-python](../01-apps/executor-python/README.md) · [三种执行器对比](../01-apps/executors-comparison.md)
- 回调链路：[execution-callback](../04-flows/execution-callback.md) · 相邻契约包：[contract-fixtures](contract-fixtures.md)
