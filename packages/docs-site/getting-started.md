# 快速开始（5 分钟上手）

> 本页从 [docs/sdk-guide.md](https://github.com/LuluDeer/AutoCodeFlow/blob/main/docs/sdk-guide.md)
> 与双语言 SDK README 提炼，所有 API 均与 SDK 源码核对一致。

AutoCodeFlow 的任务脚本由执行器以子进程运行：执行器向任务进程注入作用域环境变量（任务标识、触发参数 `AUTOFLOW_*` 与 `AUTOFLOW_PARAMS_JSON`、一次性回调凭证与执行器身份），脚本可显式引入 SDK 读取上下文、记录日志并按需主动回调。

> **运行时说明**：Glue 内联脚本运行在系统运行时中，不安装 `requirements`；如需第三方依赖或引入 `@autocodeflow/sdk` / `autoflow-sdk`，请使用 Git 仓库或 Zip 应用包形式部署任务。

## Python（autoflow-sdk）

### 1. 安装

```bash
pip install autoflow-sdk
# 或在仓库内以可编辑模式安装：pip install -e packages/autoflow-sdk
```

<!-- x-release-please-version -->
当前 2.6.0，要求 Python ≥ 3.10。<!-- x-release-please-version -->

### 2. 编写任务脚本

```python
# tasks/fetch_data.py
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()                     # 缺失标识变量时回落为 "unknown"
ctx.log.info(f"task {ctx.task_id} started, execution={ctx.execution_id}")

source_url = ctx.get_param("source_url")         # 优先读取 AUTOFLOW_PARAMS_JSON，再回落 AUTOFLOW_*
limit = ctx.get_param("limit", 100)

rows = do_work(source_url, limit)                # 你的业务逻辑

# 主动回调 Admin API（绑定本次执行的一次性令牌）。
# 若当前环境未注入回调凭证，ctx.callback.enabled 为 False，跳过即可；
# 任务终态仍由执行器进程统一上报。
if ctx.callback.enabled:
    ctx.report_success(summary=f"{rows} rows written", duration_ms=1200)
```

### 3. 本地模拟（无需平台）

```bash
export EXECUTION_ID=exec-local-001
export TASK_ID=demo
export TASK_NAME=演示任务
python tasks/fetch_data.py       # 未注入回调凭证 → 走降级分支
```

完整示例（含失败上报与 `CallbackDisabledError` 降级处理）见
[examples/callback-report](https://github.com/LuluDeer/AutoCodeFlow/tree/main/examples/callback-report)。

## Node.js（@autocodeflow/sdk）

### 1. 安装

```bash
npm install @autocodeflow/sdk
```

<!-- x-release-please-version -->
当前 2.6.0，要求 Node ≥ 20。<!-- x-release-please-version -->

在平台以应用包形态部署任务时无需手工安装：在任务依赖 `requirements` 中声明 `["@autocodeflow/sdk"]`（或包内 `package.json` 声明），执行器会自动安装依赖并注入 `NODE_PATH`。

### 2. 编写任务脚本

```ts
// tasks/send_report.ts
import { TaskContext } from '@autocodeflow/sdk';

export default async function main() {
  const ctx = TaskContext.fromEnv();   // 缺 EXECUTION_ID / TASK_ID / TASK_NAME 时直接抛错
  ctx.logger.info('task started', { executionId: ctx.executionId });

  const rows = await doWork();

  if (ctx.http.enabled) {              // 能力探测（未注入回调凭证时自动降级）
    await ctx.reportSuccess({ summary: `${rows} rows written`, durationMs: 1200 });
  }

  return ctx.success('all done', { rows });   // 构造 TaskResult（自动附带结构化日志）
}
```

### 3. 本地模拟

```bash
export EXECUTION_ID=exec-local-001
export TASK_ID=demo
export TASK_NAME=demo-task
npx tsx tasks/send_report.ts
```

完整示例见
[examples/callback-report-node](https://github.com/LuluDeer/AutoCodeFlow/tree/main/examples/callback-report-node)。

## 执行器注入的环境变量

| 变量名 | 说明 | 示例值 |
|--------|------|--------|
| `TASK_ID` | 当前任务的唯一标识 | `task_abc123` |
| `TASK_NAME` | 当前任务名称 | `fetch_data` |
| `EXECUTION_ID` | 本次执行记录的唯一标识 | `exec_xyz789` |
| `AUTOFLOW_<KEY>` | 触发参数，按参数名转大写后注入。**字符串为裸值**（不加引号），数字/布尔/数组/对象为对应 JSON 字面量 | `AUTOFLOW_SOURCE_URL=https://api.example.com` |
| `AUTOFLOW_PARAMS_JSON` | 完整触发参数的 JSON 对象（协议 v5+）。需要精确区分字符串与数字/布尔类型时优先读取它 | `{"limit":100}` |
| `AUTOFLOW_ADMIN_API_URL` | Admin API 基地址（非机密路由信息） | `http://admin-api:3105` |
| `AUTOFLOW_CALLBACK_TOKEN` | 本次执行的一次性回调令牌（`v1.` HMAC，绑定 `executionId`，随任务超时加 15 分钟宽限期自动过期） | `v1.<uuid>.<exp>.<hmac>` |
| `AUTOFLOW_EXECUTOR_ADDRESS` | 当前执行器注册地址（非机密路由信息；SDK 会自动填入回调请求） | `executor-node:8002` |
| `AUTOFLOW_DEVICE_FINGERPRINT` | 当前执行器的稳定安装身份标识（非机密，协议 v6+；Node 经 `ctx.deviceFingerprint`、Python 经 `ctx.device_fingerprint` 暴露并自动填入回调请求），用于区分 Pull 模式下共用同一地址的执行器实例 | `<64 位小写十六进制>` |

> 触发参数 `{ "source_url": "https://api.example.com", "limit": 100 }` 会同时注入
> `AUTOFLOW_SOURCE_URL`、`AUTOFLOW_LIMIT` 以及完整的 `AUTOFLOW_PARAMS_JSON`。
> 其中逐键环境变量对字符串保持裸值（例如 `欧盟` 不带额外双引号），对数字与布尔使用 JSON 字面量（`100`、`true`）。
> 两侧 SDK 均优先从 `AUTOFLOW_PARAMS_JSON` 还原真实类型：Python 归一化至 `ctx.params`（并通过 `ctx.get_param()` 大小写不敏感读取），Node.js 通过 `ctx.getParam()` 读取；直接读取 `process.env.AUTOFLOW_*` 或 `os.environ` 同样可用。如需兼容旧版执行器，建议升级至协议 v5+ 并优先使用 SDK 读取参数。

## 下一步

- [Node.js SDK 参考](sdk-node) / [Python SDK 参考](sdk-python)
- [能力矩阵](capability-matrix)：双语言 SDK 行为对照与差异说明
- [官方示例库](https://github.com/LuluDeer/AutoCodeFlow/tree/main/examples)：场景示例、回调上报与私有仓库依赖完整链路
