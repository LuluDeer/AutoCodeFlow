# executor-protocol — 执行器三方协议契约向量（A3）

> 所属: docs/atlas/02-packages · 最后核对: 2026-12-04 · 对应代码: packages/executor-protocol

## 一句话定位

把 **admin-api / executor-node / executor-python** 三方必须一致的执行器协议语义，固化成语言无关的 `protocol.json`（3609 行）；三端测试套件加载**同一份文件**断言，替代过去"注释里互相引用见某某行"的对齐方式。

## 为什么有它

评审 A3 指出：dispatch 载荷（`timeout=0` / `requirements` / `traceparent`）、回调载荷（`failureReason` 枚举 / 日志截断 / artifacts）、运维端点（`/health/ready` 形状与状态码）的一致性，此前只靠两侧注释维持（"见 node execute.ts:xxx parity"、"python 侧同步"），每轮都在补漏。契约向量把「已确认一致」的语义变成可执行断言——**改一侧不改另一侧，测试立刻红**。

## 内容分区（`protocol.json` 顶层键）

| 区域 | 钉住什么 |
|---|---|
| `versioning` | 当前协议版本、最低支持版本、9 条兼容矩阵、4 条演进规则 |
| `schemas` + `schemaVectors` | 13 个载荷的 JSON Schema 与正/负向量：TaskConfig、ExecuteRequest、HeartbeatPayload、ConfigReload(Request/Response)、HealthReadyResponse、KillResponse、LogsResponse、ControlCommand、CommandResult、CallbackArtifact、CallbackPayload |
| `timeout` / `timeoutPrecedence` | 无界哨兵值（0）、min/max 边界、多来源超时的优先级顺序 |
| `failureReason` | 15 个取值，其中 3 个 admin 内部专用、12 个允许执行器上报；8 类分类器 |
| `secrets` / `params` | 键名模式、保留前缀、注入语义、16 / 10 条向量 |
| `envForward` | 24 个公共透传变量、2 个仅运行时、3 个永不透传（含理由） |
| `networkPolicy` | 地址分类（含云元数据地址）、解析与执行策略、16 条向量 |
| `errorStatusCodes` | 请求拒绝 / 协议违规 / 策略拒绝 / 容量拒绝 / 停机拒绝的状态码与 4 条不变量 |
| `taskFieldAliases` | 8 组字段别名与归一规则（旧名兼容层） |
| `callbackLogRetention` | 内存日志上限、截断标记、终态回调字符预算 |
| `readiness` | 三组件状态取值、ready / notReady 判据、载荷规则 |
| `executorNodeOnly` | 仅 Node 执行器暴露的运维端点 |

每个分区都带 `xConsumption` / `xConsumptionNote`，写明**谁读它、怎么读**——避免向量变成没人用的死 JSON。

## 生成链与守卫（代码不在本包，在本包之外）

`protocol.json` 不靠自觉遵守，有一条「生成 → 静态比对 → 真跑比对 → 破坏性变更闸」的链：

| 环节 | 入口 | 作用 |
|---|---|---|
| 生成 | `node scripts/generate-executor-protocol.mjs` | 从 `schemas` 段生成 `apps/executor-node/src/generated/protocol.schemas.ts`（zod）与 `apps/executor-python/generated/protocol_schemas.py`（pydantic），另有 `failure-classifier` / `protocol-categories` / `protocol-metadata-addresses` 两侧同名产物 |
| 漂移 | CI job `executor-protocol-drift`（ci.yml） | 重跑生成并 `git diff --exit-code`——生成物与 JSON 不一致直接红 |
| 三向 | `node scripts/check-protocol-three-way.mjs` | 拿同一份向量**真跑两侧实现**再规范化比对，补「协议写 A、两端都实现成 B」这类静态 diff 看不出的盲区 |
| 破坏性 | `node scripts/check-protocol-breaking.mjs` | 把 `versioning.evolutionRules` 的 4 条文字规则变成判据（借鉴 oasdiff/buf 的三级严重度与规则名），基线在 `scripts/protocol-breaking-baseline.json`，豁免要走 `protocol-breaking-acknowledgements.json` |
| 并发 | `npm run test:executor-protocol-layer-race` | 真 HTTP 心跳 × 真调度占坑（需 docker + 真 PG，**刻意不进离线守卫链**，理由写在脚本头注） |

**生成物一律「GENERATED — DO NOT EDIT」**：改协议改 `protocol.json` 再重跑生成，手改会下次被覆盖且不生效。

## 使用方式

- 三端测试各自读 `packages/executor-protocol/protocol.json`，按分区跑向量断言；不是生成本地副本，避免二次漂移。
- 改协议的顺序：先改 `protocol.json`（含新增向量）→ 三端测试变红 → 分别改实现 → 三端变绿 → 提交。**不要先改一端再回头补向量**。
- 版本演进按 `versioning.evolutionRules`：新增字段向后兼容、删除字段必须升 `currentProtocolVersion` 并进兼容矩阵。

## 与其他文档的关系

- 执行器实现：[executor-node](../01-apps/executor-node/README.md) · [executor-python](../01-apps/executor-python/README.md)
- 回调链路：[execution-callback](../04-flows/execution-callback.md)
- 相邻契约包：[contract-fixtures](contract-fixtures.md)（客户端信封/错误体向量，与执行器协议是两套）
