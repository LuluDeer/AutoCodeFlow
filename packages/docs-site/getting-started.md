# 快速开始：在本地运行第一个任务脚本

选择 **Python** 或 **Node.js** 中的一种，在自己的任务项目目录里安装对应 SDK。下面的示例从三条记录里取出前两条，验证脚本能读到执行 ID 和数字参数。无需启动 AutoCodeFlow，也无需提供回调令牌。

## 准备本地参数

在 Bash 或 Zsh 中运行一次，后续步骤使用同一终端。实际部署时这些变量由执行器注入，不要在业务脚本里写死。

```bash
export EXECUTION_ID=exec-local-001
export TASK_ID=demo
export TASK_NAME=demo-task
export AUTOFLOW_PARAMS_JSON='{"limit":2}'
```

## Python（autoflow-sdk）

### 1. 安装

<!-- x-release-please-version -->
当前 2.7.0，要求 Python ≥ 3.10。<!-- x-release-please-version -->

在已激活的虚拟环境中安装。包名使用连字符，导入时使用下划线。

```bash
python -m pip install autoflow-sdk
python -m pip show autoflow-sdk
```

### 2. 编写任务脚本

保存为 `demo.py`：

```python
from autoflow_sdk import TaskContext

ctx = TaskContext.from_env()
limit = ctx.get_param("limit", 1)
rows = ["A", "B", "C"][:limit]
print(f"execution={ctx.execution_id} rows={','.join(rows)}")
```

### 3. 本地模拟（无需平台）

```bash
python demo.py
# execution=exec-local-001 rows=A,B
```

若输出 `execution=unknown`，检查是否在同一个终端设置了 `EXECUTION_ID`。需要主动回调时，先检查 `ctx.callback.enabled`，再参考 [Python 回调示例](https://github.com/LuluDeer/AutoCodeFlow/tree/main/examples/callback-report)。

## Node.js（@autocodeflow/sdk）

### 1. 安装

<!-- x-release-please-version -->
当前 2.7.0，要求 Node ≥ 20。<!-- x-release-please-version -->

```bash
npm install @autocodeflow/sdk
npm ls @autocodeflow/sdk --depth=0
```

### 2. 编写任务脚本

保存为 `demo.cjs`，直接用 Node.js 执行，无需 TypeScript 编译器：

```js
const { TaskContext } = require('@autocodeflow/sdk');
const ctx = TaskContext.fromEnv();
const limit = ctx.getParam('limit', 1);
const rows = ['A', 'B', 'C'].slice(0, limit);
console.log(`execution=${ctx.executionId} rows=${rows.join(',')}`);
```

### 3. 本地模拟

```bash
node demo.cjs
# execution=exec-local-001 rows=A,B
```

若 `TaskContext.fromEnv()` 报缺少任务标识，检查 `EXECUTION_ID`、`TASK_ID` 和 `TASK_NAME`。需要主动回调时，先检查 `ctx.http.enabled`，再参考 [Node.js 回调示例](https://github.com/LuluDeer/AutoCodeFlow/tree/main/examples/callback-report-node)。

## 交给执行器运行

本地输出仅验证 SDK 安装和参数读取，不代表平台收到了回调。可以把 `AUTOFLOW_PARAMS_JSON` 中的 `limit` 改为 `1` 后重新运行，确认输出变为 `rows=A`。

发布任务时使用 Git 仓库或 Zip 应用包，在任务的 `requirements` 中声明 `["autoflow-sdk"]` 或 `["@autocodeflow/sdk"]`。**Glue 内联脚本不会安装 `requirements`**。按[官方示例](examples)配置入口，触发一次任务，再用执行 ID 核对日志与终态。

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
