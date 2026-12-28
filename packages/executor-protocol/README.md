# executor-protocol

> **包名**：`executor-protocol`（仓内契约包，不对外发版） · **契约版本**：`$schemaVersion: 5` / `protocolVersion: 9` · **许可**：`MIT`
> `admin-api`、`executor-node` 与 `executor-python` 三方共享的执行器协议唯一契约源，以语言无关的 JSON Schema 与测试向量消除跨端协议漂移。

## 契约文件

| 文件 | 作用 |
| --- | --- |
| `protocol.json` | 执行器协议定义、版本兼容矩阵、运行时语义向量、JSON Schema（2020-12 受控子集）与合法/非法校验样本 |
| `device-identity.vectors.json` | 跨端设备指纹（`deviceFingerprint`）派生与规范化的共享测试向量 |

## `protocol.json` 字段域总览

| 字段域 | 内容说明 | 三端消费落点 |
| --- | --- | --- |
| `versioning` | 协议版本协商矩阵（`supportedMinProtocolVersion: 1`，`currentProtocolVersion: 9`）与演进规则 | `admin-api` 注册/心跳兼容分支、`executor-node` / `executor-python` 版本上报 |
| `readiness` | `/health/ready` 状态码与扁平响应体形状（`ready` → 200 / `not_ready` → 503，必含非空 `reason`）；`probePaths` 登记**探针路径集合**（两个执行器的 liveness 统一 `/health/live`、readiness 统一 `/health/ready`，`/health/readiness` 为保留一版的 deprecated alias） | 三端健康检查路由与单测、`apps/executor-node/src/__tests__/executor-protocol-endpoints.spec.ts` |
| `timeout` | 任务超时语义（`0` = 不限时，`1..86400` 合法，负值或越界一律 400 拒绝） | `admin-api` DTO、双执行器 `/api/execute` 协议闸门 |
| `failureReason` | 失败原因枚举全集（15 项）与执行器可上报子集（12 项，排除中台内部专用项） | `admin-api` 回调 DTO、`executor-node` / `executor-python` 回调载荷、`autoflow-sdk` 白名单 |
| `secrets` | 任务级密钥键名白名单正则与保留前缀跳过语义向量 | 双执行器密钥注入过滤与单测 |
| `params` | 任务参数键名规则（`^[A-Za-z0-9_]{1,64}$`）与大小写折叠冲突（400 fail-closed）向量 | `admin-api` 参数构建、双执行器参数注入与碰撞检查 |
| `envForward` | 子进程环境变量转发白名单（`common` 公共集、`runtimeOnly` 运行时差异集与 `neverForward` 禁止转发集） | 双执行器环境变量过滤守卫 |
| `schemas` | 跨端线缆载荷 JSON Schema：`ExecuteRequest`、`TaskConfig`、`ConfigReloadRequest`、`ConfigReloadResponse`、`HealthReadyResponse`、`HealthStatus`（`GET /health`）、`AdminStatus`（`GET /health/admin-status`）、`KillResponse`、`LogsResponse`、`ControlCommand`、`CommandResult`、`CallbackArtifact`、`CallbackPayload`、`RegisterPayload`、`HeartbeatPayload` | 代码生成器唯一输入源，生成 Zod 与 Pydantic 模型；`HealthStatus` / `AdminStatus` 在两端做**出站自校验**（形状漂移即 500，而不是静默发出去） |
| `schemaVectors` | 上述每个 Schema 的 valid / invalid 样本（含精确 `expectErrorPath`） | 三端契约测试套件 |
| `executorNodeOnly` | `executor-node` 独有端点的文档型契约：`POST /api/deploy`、`POST /api/update-package`、`GET /api/update-package/status`，以及桌面**回环控制面**的 5 条（`GET /api/app-status`、`POST /api/app-start`、`POST /api/app-stop`、`POST /api/app-uninstall`、`POST /api/shutdown`——逐条登记状态码分支与 `retryable` 只允许 `true`/缺席） | 不参与双端代码生成；由 `apps/executor-node/src/__tests__/executor-protocol-endpoints.spec.ts` 把「desktop 回环字面量 / node 路由表」与登记集合做**集合对拍**（删一条登记或多打一条都红） |

## 协议版本演进概要（v1 – v9）

执行器在注册与心跳中上报 `protocolVersion`，中台按兼容矩阵处理可选字段（缺席表示旧版未上报，不按默认值猜想）：

- **v1**：基础注册、心跳、执行回调与拉取协议。
- **v2**：控制面 Pull 通道（`commands` 下发与 `POST /executors/command-result` 回报）。
- **v3**：注册与心跳携带稳定设备安装指纹 `deviceFingerprint`（64 位小写 hex）。
- **v4**：心跳携带 `reservedSlots`（Pull 长轮询预留槽位计数）。
- **v5**：任务参数逐键通道字符串裸值注入，并新增完整类型通道 `AUTOFLOW_PARAMS_JSON`。
- **v6**：回调载荷携带可选 `deviceFingerprint`，支持同址多实例回调归属判定。
- **v7**：注册与心跳支持可选 `deployedApps` 与 `installedPackages` 设备应用事实（`executor-python` 按协议允许缺席）。
- **v8**：心跳支持可选 `registrationConflict` 状态与 `params` 键名运行时校验向量。
- **v9**：心跳支持三态 `taskSandbox`（缺席 = 未上报、`""` = 直跑、`"bwrap"` = bubblewrap 沙箱）。

## 三方代码生成与同步校验

修改 `protocol.json` 的 `schemas` 段后，必须在仓库根目录运行生成器并提交生成产物：

```bash
# 从 protocol.json 重新生成 Node (Zod) 与 Python (Pydantic strict) 校验模型
npm run gen:protocol

# 重新生成并校验工作区无漂移（CI 门禁同款命令）
npm run check:protocol-sync
```

生成产物落点：

| 目标语言 / 框架 | 生成产物路径 | 运行时与单测特性 |
| --- | --- | --- |
| TypeScript / Zod | `apps/executor-node/src/generated/protocol.schemas.ts` | 接入 `/api/execute`、`/api/config/reload`、`/health`、`/health/admin-status`、`/health/ready`、`kill`、`logs` 与回调对账 |
| Python / Pydantic | `apps/executor-python/generated/protocol_schemas.py` | 强制 `strict=True`（禁止将数字字符串或 `0/1` 隐式强转为数值/布尔），与 Zod 行为完全一致 |

## 在测试中加载契约

TypeScript（Jest / Vitest）：

```ts
import protocol from '../../../packages/executor-protocol/protocol.json';
```

Python（pytest）：

```python
import json
import pathlib

protocol = json.loads(
    (pathlib.Path(__file__).parents[2] / "packages" / "executor-protocol" / "protocol.json")
    .read_text(encoding="utf-8")
)
```

## 变更纪律

- **向量只追加不改写**：已发布客户端与执行器依赖既有测试向量，不得修改或删除历史向量。
- **受控 JSON Schema 子集**：`schemas` 仅允许生成器支持的受控关键字，内联对象须抽取为顶层 Schema 再经 `$ref` 引用；别名字段须与规范字段保持同等校验强度。
- **破坏性变更同批发布**：变更既有字段语义或值域必须同步升级 `$schemaVersion` 并协同发布三端。
