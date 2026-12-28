# 回调与信封契约（contract-fixtures）

> 重组自 [packages/contract-fixtures/README.md](https://github.com/LuluDeer/AutoCodeFlow/blob/main/packages/contract-fixtures/README.md)。

`contract-fixtures` 是 AutoCodeFlow 四个客户端包（`acf-cli`、
`mcp-server`、`autocodeflow-node-sdk`、`autoflow-sdk`）及双执行器/控制面之间的**共享契约测试向量**——语言无关的唯一事实源（当前 `$schemaVersion: 2`）。

## 背景

跨语言客户端与执行器如果各自维护响应拆包、通知渠道清单、参数注入与失败分类规则，极易发生静默漂移。通过将共享契约固化在 `contract.json` 中，各端测试套件加载**同一份文件**断言，可在构建阶段及时拦截契约分歧。

## 契约面

信封源头是 admin-api 的全局 `ResponseInterceptor`
（`apps/admin-api/src/common/interceptors/response.interceptor.ts`）：

1. **envelope**：成功响应一律 `{ code, message: "success", data }`；
   客户端必须拆出 `data`，`data: null` 拆包结果为 `null`。
2. **passthrough**：非信封形态的 body 原样返回（数组永远不是信封）。
3. **2xx 区间**：200..299 一律按成功处理。
4. **错误体 detail 提取顺序**：`message`(string) → `message`(string[],
   `"; "` 连接) → `error`(string) → 空串（不得吞原始状态码/文本）。

## 消费方式

```ts
// TS (vitest / jest)
import vectors from '../../contract-fixtures/contract.json';
```

```python
# Python (pytest)
import json, pathlib
vectors = json.loads((pathlib.Path(__file__).parents[2] / "contract-fixtures" / "contract.json").read_text(encoding="utf-8"))
```

| 包 / 守卫 | 测试文件 |
| --- | --- |
| `acf-cli` | `packages/acf-cli/src/__tests__/client.test.ts`（contract-fixtures describe 块） |
| `mcp-server` | `packages/mcp-server/src/__tests__/api.test.ts`（同上） |
| `autocodeflow-node-sdk` | `packages/autocodeflow-node-sdk/src/__tests__/contract.test.ts` |
| `autoflow-sdk` | `packages/autoflow-sdk/tests/test_contract.py` |
| 通知渠道与分类器守卫 | `apps/admin-api/src/modules/notification/__tests__/channel-list-contract.spec.ts`、`apps/admin-web/src/__tests__/alarm-config-channels.test.tsx`、`scripts/check-failure-classifiers.mjs` |

## 已知分歧（knownDivergence）

**信封拆包分歧已统一关闭。** 四端（`acf-cli` / `mcp-server` / `autocodeflow-node-sdk` / `autoflow-sdk`）的信封拆包判据完全一致：
**载荷是对象、含 `data` 键、且 `code` 为数值**（对齐 admin-api
`ResponseInterceptor` 的 `code = statusCode ?? 200` 恒数值语义），
`message` 是否存在不再参与判定。

- 字符串 `code`（如 `{code:"200",message:"x",data:{...}}`）不是信封，
  四端一致原样透传——由 `passthrough.stringCodeEnvelope` 向量钉住。
- `knownDivergence` 条目保留为历史档案：其 `cli_mcp_unwrapped` 键记录的
  是早期 cli/mcp 宽松启发式（`data+(code|message)` 即拆）的旧行为，已无任何在发客户端如此表现；`data+message` 无 `code` 的载荷现在四端一致保留。

## 通知渠道清单与跨端失败分类器

除响应信封与参数注入外，`contract.json` 还维护以下跨端共享契约段：

- **`channelList`**：规范通知渠道 ID 全集（`email`、`slack`、`dingtalk`、`wecom`、`webhook`、`feishu`，共 6 项），将后端 `AlertChannel` 枚举、各渠道实现类与前端告警选择器钉在同一份清单上，避免新增渠道时某一侧漏配。
- **`executorLogLineSplitting`**：`GET /logs/{executionId}` 的跨端行切分向量，保证 `executor-node` 与 `executor-python` 对同一原始日志字节产出完全一致的行数组（按 `\n` 切分并剥行尾 `\r\n`、保留空行、末行无换行照常成行、空文件零行）。
- **`failureClassification`**：跨端 `failureReason` 文本分类器共享向量，断言执行器阶段与中台阶段对重叠域文本给出一致的分类码。跨语言分类器代码由 `npm run gen:protocol:classifiers` 生成至 `packages/contract-fixtures/generated/failure-classifier.{mjs,py}`，并由离线守卫 `npm run check:failure-classifiers` 在真实 Node 与 Python 进程中逐条验证跨语言等价。
- **`divergenceRegistry`**：跨端能力级差异棘轮登记表（文本分类器差异收敛清零后仅保留 `kind=capability` 条目，每条附源码验证，差异消除即提示回收）。

## 参数注入契约（params → env）

`executorEnvSerialization` 段是早期旧语义的冻结档案（将字符串也额外 JSON 序列化包裹双引号，导致直接按环境变量裸读的脚本解析失败）。该段按只追加纪律保留，不再对当前实现断言。

现行语义定义在 **`executorEnvSerializationV2`** 段（协议 v5 起）：

| 参数类型 | 逐键通道 `AUTOFLOW_<KEY>` | 类型化通道 `AUTOFLOW_PARAMS_JSON` |
| --- | --- | --- |
| 字符串 | **裸值**（如 `欧盟`，不加引号） | 一份 JSON 里按真实类型 |
| 布尔/数字/null/容器 | JSON 字面量（`true`/`3`/`null`/`[1,"a"]`） | 同上 |
| 空 / 缺省 params | 无 | **不注入** |

`AUTOFLOW_PARAMS_JSON` 存在的唯一理由：逐键通道的值恒为**字符串**，原理上无法
区分字符串 `"true"` 与布尔 `true`。它在逐键循环之后注入（用户参数不得覆盖平台
变量）。两端逐字节一致：python 经 `apps/executor-python/js_json.py` 对齐 JavaScript `JSON.stringify` 的浮点指数排版与整数键序规则。

## 修改纪律

- **只能追加向量，不能修改既有向量**——已发布的客户端包按旧向量断言。
- 改动信封/错误体行为本身属破坏性契约变更：先改 admin-api 源头 + 本文件
  `$schemaVersion`，四端同批发布。

## 回调契约（CallbackItemDto）

`POST {AUTOFLOW_ADMIN_API_URL}/api/executions/callback`，请求体为
`CallbackItemDto[]`：

| 字段 | 说明 |
|------|------|
| `executionId` | 必填（SDK 自动补齐本执行） |
| `status` | `success` \| `failed` |
| `attemptSeq` | 尝试世代（可选，int ≥ 0）：claim 时由 admin 写入派发载荷，执行器原样回传。终态写入优先用它做并发世代门禁；缺省回退服务端快照以兼容旧执行器。非有限整数按缺省处理 |
| `traceparent` | 执行器回传的 W3C traceparent（可选，≤256 字符）。admin 主通道从请求头解析，本字段仅为协议兼容而声明——不声明时 `forbidNonWhitelisted` 会把执行器既有回调整批 400 |
| `executorAddress` | 执行器注册地址（SDK 自动补齐，缺省不发送空串） |
| `deviceFingerprint` | 稳定安装身份（协议 v6 起，可选）：SDK 从环境变量 `AUTOFLOW_DEVICE_FINGERPRINT` 读取并**自动补齐**，与执行器 register/heartbeat 上报的是同一个值。**它是回调的行身份**——当两台执行器共用同一 `executorAddress`（pull 模式允许，见 ADR-017 §5）时，仅靠地址无法判断回调来自哪一行。服务端按「指纹 → 凭据归属行 → 地址」三级阶梯判定归属；**缺省时逐级回落，绝不会因缺少该字段拒绝合法回调**。采集失败时不发送该键（不是发空串/`null`） |
| `logs` | 阶段性摘要（截断 512 KB） |
| `errorMessage` | 失败信息（截断 4 KB） |
| `failureReason` | 失败分类枚举（默认 `script_error`；**两个 SDK 都在客户端做白名单早拒**——py 抛 `ValueError`、node 抛 `TypeError`）。**执行器可上报子集 12 项** = admin 枚举全集 15 项减去 admin 内部专用的 `stale_recovered` / `application_missing` / `never_dispatched`——上报它们会被 DTO 的 `@IsIn` 拒绝，且一个非法取值会拒掉**整批**回调。取值清单单一事实源：`packages/executor-protocol/protocol.json` |
| `exitCode` | 进程退出码（可选，int） |
| `durationMs` | 耗时毫秒 |
| `artifacts` | 产物清单（FEAT-05，best-effort 至多 20 条，终态回调时落盘 manifest） |
| `result` | 结构化执行留痕（可选，JSON 对象，序列化后 ≤4 KB、嵌套 ≤6 层，原样落库 `task_executions.result`）。`python_task_multiversion` 起承载解释器快照 `{interpreter: {requested, resolved, reason, detail, pool}}`——解释器不可用时运维据此判断"请求了哪个版本 / 池里有什么"，无需重跑任务。**只在非空对象时写入**：缺省不会把已有值覆盖成 null（旧执行器不发送该字段） |

per-execution token（`AUTOFLOW_CALLBACK_TOKEN`）仅授权本 `executionId`
的回调，越权或过期一律 401（fail-closed）；执行器共享 token 绝不进入任务子进程。
