# contract-fixtures

> **包名**：`contract-fixtures`（仓内契约夹具包，不对外发版） · **契约版本**：`$schemaVersion: 2` · **许可**：`MIT`
> AutoCodeFlow 各端共享的 HTTP 响应信封拆包、错误体解析、通知渠道清单、任务参数注入、日志行切分与失败分类器测试向量（`contract.json`），作为语言无关的唯一契约源防止多端漂移。

## 响应信封与错误体契约面

响应信封由 `admin-api` 全局 `ResponseInterceptor`（`apps/admin-api/src/common/interceptors/response.interceptor.ts`）统一产出，各客户端须遵守以下四条判据：

1. **envelope**：成功响应一律 `{ code, message: "success", data }`；客户端必须拆出 `data`，`data: null` 拆包结果为 `null`。
2. **passthrough**：非信封形态的 body 原样返回（数组永远不是信封）。
3. **2xx 区间**：200..299 一律按成功处理。
4. **错误体 detail 提取顺序**：`message`(string) → `message`(string[], `"; "` 连接) → `error`(string) → 空串（不得吞掉原始状态码或状态文本）。

## 任务参数注入序列化契约

`contract.json` 中的 `executorEnvSerializationV2` 定义双执行器将任务 `params` 注入子进程环境变量的逐字节一致规范（`executorEnvSerialization` 为早期归档向量，按只追加纪律冻结保留，不再作为当前实现断言）：

| 参数类型 | 逐键通道 `AUTOFLOW_<KEY>` | 类型化通道 `AUTOFLOW_PARAMS_JSON` |
| --- | --- | --- |
| 字符串 | **裸值**（不额外包裹双引号） | 完整 JSON 对象内保留原始类型 |
| 布尔 / 数字 / `null` / 数组 / 对象 | 对应 JSON 字面量（`true` / `3` / `null` / `[1,"a"]`） | 同上 |
| 空或未配置 `params` | 不注入 | **不注入** |
| 典型消费方 | 直读环境变量的脚本与 Shell 任务 | Node.js / Python SDK 类型还原 |

`executor-python` 通过 `apps/executor-python/js_json.py` 对齐 JavaScript `JSON.stringify` 的浮点指数格式与整数键序规则，确保与 `executor-node` 逐字节一致。

## 通知渠道清单、日志切分与跨端失败分类器

除响应信封与参数注入外，`contract.json` 还固化了另外四组跨端契约向量与登记表：

- **`channelList`**：规范通知渠道 ID 全集（`email`、`slack`、`dingtalk`、`wecom`、`webhook`、`feishu`，共 6 项），将 `admin-api` 的 `AlertChannel` 枚举、各渠道实现类与 `admin-web` 告警选择器钉在同一份清单上。
- **`executorLogLineSplitting`**：双执行器 `GET /logs/{executionId}` 的行切分语义向量——同一段日志原始字节在 `executor-node` 与 `executor-python` 上必须产出逐行相同的 `lines[]`（按 `\n` 切行并剥行尾 `\r\n`、保留空行、末行无换行照常成行、空文件零行）。
- **`failureClassification`**：跨端 `failureReason` 文本分类器共享测试向量，确保执行器阶段与中台阶段对重叠域文本给出一致分类码。由 `scripts/generate-failure-classifiers.mjs` 生成的跨语言分类器落盘在 `generated/failure-classifier.mjs` 与 `generated/failure-classifier.py`（可用 `npm run gen:protocol:classifiers` 重生）；离线守卫 `npm run check:failure-classifiers` 会在真实 Node 与 Python 进程中逐条执行两份生成物并校验跨语言等价与无漂移。
- **`divergenceRegistry`**：跨端已知能力级差异的棘轮登记表（文本分类器差异收敛后仅保留 `kind=capability` 条目）。每条登记都附带源码证据断言，当对应差异被消除而未及时清理登记时，守卫自动报红。

## 消费者清单

| 消费包 / 应用 | 测试落点 | 覆盖契约面 |
| --- | --- | --- |
| `packages/acf-cli` | `packages/acf-cli/src/__tests__/client.test.ts` | 信封拆包、passthrough、错误体提取 |
| `packages/mcp-server` | `packages/mcp-server/src/__tests__/api.test.ts` | 信封拆包、passthrough、错误体提取 |
| `packages/autocodeflow-node-sdk` | `packages/autocodeflow-node-sdk/src/__tests__/contract.test.ts` | 信封拆包、passthrough、错误体提取 |
| `packages/autoflow-sdk` | `packages/autoflow-sdk/tests/test_contract.py` | 信封拆包、passthrough、错误体提取 |
| `apps/executor-desktop` | `apps/executor-desktop/src/main/acf-console/acf-console.selftest.ts` | 信封拆包与错误体三段提取 |
| `apps/executor-node` | `apps/executor-node/src/__tests__/executor-protocol-contract.spec.ts` | 参数环境变量序列化与日志行切分 |
| `apps/executor-python` | `apps/executor-python/tests/test_audit_fixes.py` · `apps/executor-python/tests/test_logs.py` | 参数环境变量序列化与日志行切分 |
| `apps/admin-api` · `apps/admin-web` | `apps/admin-api/src/modules/notification/__tests__/channel-list-contract.spec.ts` · `apps/admin-web/src/__tests__/alarm-config-channels.test.tsx` | `channelList` 通知渠道三方一致 |
| 跨语言分类器守卫 | `scripts/check-failure-classifiers.mjs`（`npm run check:failure-classifiers`） | `failureClassification`、`divergenceRegistry` 与 `generated/failure-classifier.{mjs,py}` 跨语言等价 |

## 消费方式

TypeScript（Vitest / Jest）：

```ts
import vectors from '../../contract-fixtures/contract.json';
```

Python（pytest）：

```python
import json
import pathlib

vectors = json.loads(
    (pathlib.Path(__file__).parents[2] / "contract-fixtures" / "contract.json")
    .read_text(encoding="utf-8")
)
```

## 变更纪律

- **只能追加向量，不能修改既有向量**：已发布客户端包依赖旧向量做回归断言。
- **破坏性契约变更**：修改信封或错误体语义须先更新 `admin-api` 源头与 `contract.json` 的 `$schemaVersion`，并同步更新所有消费端与文档站镜像。
