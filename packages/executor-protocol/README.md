# executor-protocol

> **包名**：`executor-protocol`（仓内契约包，不对外发版） · **契约版本**：`$schemaVersion: 5` / `protocolVersion: 9` · **许可**：`MIT`
> `admin-api`、`executor-node` 与 `executor-python` 三方共享的执行器协议唯一契约源，以语言无关的 JSON Schema 与测试向量消除跨端协议漂移。

## 契约文件

| 文件 | 作用 |
| --- | --- |
| `protocol.json` | 执行器协议定义、版本兼容矩阵、运行时语义向量、JSON Schema（2020-12 受控子集）与合法/非法校验样本 |
| `device-identity.vectors.json` | 跨端设备指纹（`deviceFingerprint`）派生与规范化的共享测试向量 |

## `protocol.json` 字段域总览（共 15 个顶层数据域）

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
| `networkPolicy` | 执行器出站地址（`gitRepo` / `packageUrl` / entrypoint 下载）SSRF 拒绝清单（覆盖 RFC1918、回环、IPv6 回环、云元数据 `169.254.169.254`、CGNAT 等）、DNS 解析 fail-closed 规则、私网豁免开关与 accept 期同步 400 拒绝向量 | 双执行器出站校验与 `npm run check:protocol-three-way` 跨端四向对账 |
| `errorStatusCodes` | 执行器 4xx/5xx 拒绝状态码语义契约（畸形协议载荷统一 400、策略拒收 400、容量满 429、停机拒收 503）及 pull 路径等价语义 | 双执行器 `/api/execute` 错误映射与契约守卫单测 |
| `taskFieldAliases` | 任务字段正名与别名映射表（`gitRepo`/`git_repo`、`timeoutSeconds`/`timeout_seconds`/`timeout`、`codeSource`/`code_source`、`glueSource`/`glue_source`、`runtimeVersion`/`runtime_version`） | 双执行器任务载荷解析与跨端对账 |
| `timeoutPrecedence` | 多个超时别名同时出现时的优先级规则（正名优先：`timeoutSeconds` > `timeout_seconds` > `timeout`；旁键忽略且不校验；选中值遵守 `0` 不限时或 `1..86400` 边界） | 双执行器超时解析函数与契约测试向量 |
| `callbackLogRetention` | 执行器内存日志保留策略（`head-tail` 模式，头尾各 500 KB）、截断标记正则（触发控制面从落盘日志回填）及回调上报长度上限（默认 10,000 字符、DTO 硬上限 512,000） | 双执行器日志缓冲与回调组装、`admin-api` 截断回填检测 |
| `executorNodeOnly` | 执行器控制面与运维路由清单（共登记 16 条端点，见下表）：包含 `executor-node` 独有部署/更新/桌面回环/运行日志端点（9 条），以及已实现 Node/Python 双端对等的 Day-2 运维端点（7 条） | 不参与双端代码生成；由 `apps/executor-node/src/__tests__/executor-protocol-endpoints.spec.ts` 与路由表做**集合对拍**（删一条登记或多打一条都红） |

## `executorNodeOnly` 登记端点清单（16 条）

| 端点 | 双端状态 | 说明 |
| --- | --- | --- |
| `POST /api/deploy` | 仅 `executor-node` | 应用部署（`once` / `daemon` / `scheduled`） |
| `POST /api/update-package` | 仅 `executor-node` | 整包更新推送（`download-only` 落盘并校验 SHA-256） |
| `GET /api/update-package/status` | 仅 `executor-node` | 查询整包更新任务是否进行中 |
| `GET /api/app-status` | 仅 `executor-node` | 桌面端回环读面：返回 `deploymentId → { pid?, running }` 映射 |
| `POST /api/app-start` | 仅 `executor-node` | 桌面端回环写面：启动已部署应用（停机窗口返回 503 + `retryable: true`） |
| `POST /api/app-stop` | 仅 `executor-node` | 桌面端回环写面：幂等停止已部署应用进程树 |
| `POST /api/app-uninstall` | 仅 `executor-node` | 桌面端回环写面：停止应用名下全部 daemon 并清理目录 |
| `POST /api/shutdown` | 仅 `executor-node` | 桌面端回环写面：本地常时凭据校验并触发优雅停机（202） |
| `GET /api/oplog` | 仅 `executor-node` | 执行器本机运行/运维日志尾部读面（环形缓冲，经脱敏清洗，支持 `tail` 行数） |
| `GET /api/config/effective` | Node / Python 双端对等 | 返回白名单脱敏后的生效运行时配置及其来源归属（`env` \| `default` \| `runtime_override`） |
| `POST /api/gc-workdir` | Node / Python 双端对等 | 安全回收过期已完成任务工作目录（默认 `dryRun: true`，拒绝路径覆盖与逃逸，保护活跃任务） |
| `GET /api/diagnostics` | Node / Python 双端对等 | 执行器预检与运行诊断读面（脱敏白名单，不暴露凭据或原始环境变量） |
| `POST /api/drain` | Node / Python 双端对等 | 优雅排空控制写面（停止新接单、可选同步等待在途任务归零；支持 `cancel`/`cancelDrain`/`cancel_drain` 取消排空） |
| `POST /api/probe-egress` | Node / Python 双端对等 | 出网策略与代理连通性安全探测（默认 `dryRunPolicyOnly: true`，主动探测启用 DNS pinning 并阻断私网/元数据） |
| `POST /api/sandbox/self-test` | Node / Python 双端对等 | 非破坏性沙箱预检自测（验证 `bwrap` 可用性、工作目录可写性、干跑约束与金丝雀凭据擦洗） |
| `GET /api/telemetry/runtime` | Node / Python 双端对等 | 运行时资源遥测与产物磁盘预算观测（进程内存、事件循环延迟分位、并发利用率、排空状态与磁盘余量） |

> 注：后 7 条 Day-2 运维端点已在 `executor-node` 与 `executor-python` 双端对等实现；目前保留在 `executorNodeOnly` 段中，用于维持 `executor-protocol-endpoints.spec.ts` 路由集合对拍一致。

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
