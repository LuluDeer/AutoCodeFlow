# AutoCodeFlow · 自动化应用开发指南

> **受众**：在平台上开发和上线自动化应用的开发者（含 AI agent） · **状态**：稳定 · **最后核对**：2026-12-28
> 本文档面向在 AutoCodeFlow 平台上**开发和部署自动化应用**的开发者（人工或 AI agent）。
> 读完本文，你就能独立完成：编写任务脚本 → 注册执行器 → 创建任务 → 发布上线。

---

## 核心概念

```text
Application（应用）
  ├── manifest.yaml / manifest.json ← 打包上传到平台时声明应用元信息与任务入口
  └── Task（任务）                  ← 你定义的业务逻辑单元
        └── Execution（执行记录）    ← 每次运行的快照、日志与产物

Executor（执行器节点）               ← 实际运行脚本的进程/服务器，启动后自注册并维持心跳
```

**一句话流程**：部署并启动执行器（自注册上线）→ 直接写 Glue 脚本或上传应用代码包 → 在平台创建任务 → 配置调度 → 自动跑。

---

## 选择运行时

| 运行时 | 适用场景 |
|--------|----------|
| **Node.js**（`node`） | HTTP 调用、文件处理、前端自动化、发通知 |
| **Python**（`python`） | 数据处理、机器学习、爬虫、科学计算 |
| **Shell**（`shell`） | 运维巡检、CLI 编排、系统命令与轻量管道（Node / Python 执行器容器均内置 `bash` 运行时支持） |

内置 Node.js 与 Python 执行器均已集成在 `docker-compose.yml` 中，开箱即用；Shell 任务可由支持 `shell` 运行时的执行器直接调度运行。

---

## 快速上手：5 分钟跑第一个任务

### 1. 确认平台在跑

```bash
docker compose up -d
docker compose ps   # 所有服务 healthy
```

浏览器打开 http://localhost，用 `admin` / `INITIAL_ADMIN_PASSWORD` 登录——密码即部署时 `.env` 里设置的 `INITIAL_ADMIN_PASSWORD` 值（**无默认口令**：compose 以 `:?` 语法强制必填，`.env.example` 的 `change_me_immediately` 仅为占位示例，部署后立即修改）。

### 2. 在管理后台直接写脚本（最快路径）

1. 左侧菜单 → **应用** → 新建应用
2. 进入应用 → **新建任务**
3. 脚本类型选 `JavaScript`，粘贴：

```javascript
const name = process.env.AUTOFLOW_NAME || 'World';
console.log(`Hello, ${name}! 时间: ${new Date().toISOString()}`);
return { success: true, greeting: `Hello, ${name}!` };
```

4. 调度方式选 **手动**，保存并启用
5. 点击 **立即触发** → 执行记录 → 看到日志即成功

---

## 正式开发：自定义执行器

当内置执行器满足不了需求时（需要特定依赖、特定环境），部署自己的执行器。

### 目录结构

**Python 执行器：**
```text
my-executor/
├── manifest.yaml
├── tasks/
│   ├── task_a.py
│   └── task_b.py
├── requirements.txt
└── Dockerfile          # 容器化部署时需要
```

**Node.js 执行器：**
```text
my-executor/
├── manifest.json
├── tasks/
│   ├── taskA.js
│   └── taskB.js
└── package.json
```

### manifest.yaml 编写

```yaml
name: my-executor          # 执行器唯一名称
version: "1.0.0"
runtime: python            # python 或 node
description: "我的自动化执行器"

tasks:
  - name: daily_report
    description: "生成每日报表"
    entry: tasks/daily_report.py   # 入口文件（相对路径）
    timeout: 300                   # 超时秒数，默认 60
    params:
      - name: date
        type: string
        required: false
        default: "today"
        description: "报表日期，格式 YYYY-MM-DD 或 today"
      - name: output_format
        type: string
        required: false
        default: "json"
        enum: ["json", "csv"]

  - name: send_alert
    description: "发送告警通知"
    entry: tasks/send_alert.py
    timeout: 30
    params:
      - name: message
        type: string
        required: true
      - name: channel
        type: string
        required: false
        default: "webhook"
        enum: ["webhook", "email"]
```

### manifest.json 等价格式（Node.js 推荐）

```json
{
  "name": "my-node-executor",
  "version": "1.0.0",
  "runtime": "node",
  "description": "Node.js 通用执行器",
  "tasks": [
    {
      "name": "fetch_and_notify",
      "description": "拉取数据并发送通知",
      "entry": "tasks/fetchAndNotify.js",
      "timeout": 60,
      "params": [
        { "name": "url", "type": "string", "required": true },
        { "name": "webhook", "type": "string", "required": true }
      ]
    }
  ]
}
```

---

## 平台注入的环境变量

每次执行任务时，执行器只向子进程注入任务作用域变量，避免泄露执行器密钥：

| 变量名 | 说明 | 示例值 |
|--------|------|--------|
| `TASK_ID` | 任务唯一标识 | `task_abc123` |
| `TASK_NAME` | 任务名称 | `daily_report` |
| `EXECUTION_ID` | 本次执行记录 ID | `exec_xyz789` |
| `AUTOFLOW_<KEY>` | 触发时传入的运行时参数（**字符串是裸值**，数字/布尔/数组为 JSON 字面量） | `AUTOFLOW_DATE=2024-01-01` |
| `AUTOFLOW_PARAMS_JSON` | 整个参数的 JSON 对象（协议 v5 起）。需要精确类型时读它 | `AUTOFLOW_PARAMS_JSON={"limit":100,"dry_run":true}` |
| `AUTOFLOW_ARTIFACTS_DIR` | 本次执行的产物输出目录；任务结束时双执行器自动扫描该目录顶层普通文件并上传（上限 20 个、单文件 ≤ 100 MB） | `/var/lib/autoflow/tasks/exec_xyz789/artifacts` |
| `AUTOFLOW_ADMIN_API_URL` | Admin API 基地址（非机密路由信息），供任务内 SDK 主动回调使用 | `http://admin-api:3105` |
| `AUTOFLOW_CALLBACK_TOKEN` | 本次执行的一次性 HMAC 回调令牌（`v1.<executionId>.<exp>.<hmac>`），仅绑定当前执行且随 TTL 过期 | `v1.<uuid>.<exp>.<hmac>` |
| `AUTOFLOW_EXECUTOR_ADDRESS` | 当前执行器注册地址（非机密路由信息），SDK 主动回调时自动填入 | `executor-node:8002` |
| `AUTOFLOW_DEVICE_FINGERPRINT` | 当前执行器的稳定安装身份（64 位小写十六进制，协议 v6 起注入），多实例/Pull 模式下唯一标识执行器行 | `<64 位小写十六进制>` |
| `<凭据名>`（**无前缀**） | 任务级凭据（secrets），按**原名**注入 | `FEISHU_APP_ID=cli_xxx` |

> 任务参数会以 `AUTOFLOW_` 前缀注入环境变量；例如触发参数 `{ "date": "2024-01-01" }` 会变成 `AUTOFLOW_DATE=2024-01-01`。默认由执行器进程统一上报最终状态；如需在任务脚本内主动回调，可通过 SDK 读取 `AUTOFLOW_ADMIN_API_URL` 与一次性 `AUTOFLOW_CALLBACK_TOKEN`（执行器共享密钥 `EXECUTOR_SECRET` 绝不会注入任务子进程）。
>
> **参数值的注入形态（协议 v5 起）**：字符串按**原样裸值**注入——`os.environ["AUTOFLOW_DATE"]` 直接得到 `2024-01-01`，空串就是空串（**假值**，`if` 判断正确）。数字/布尔/数组/对象是对应 JSON 字面量：`100`、`true`（**不是** Python 的 `True`）、`["a",1]`。要拿到精确类型（例如区分字符串 `"true"` 与布尔 `true`），读 `AUTOFLOW_PARAMS_JSON` 并用 `json.loads` 解析；SDK 的 `TaskContext.from_env()` 已自动优先使用它。
>
> ⚠️ **早期版本（2026-10-02 ~ 10-14 期间部署的执行器）的已知兼容点**：旧版本曾将字符串也做了 JSON 序列化，导致控制台配置的参数带上一对首尾双引号（`AUTOFLOW_REGION='"欧盟"'`），空串变成 `'""'`（**真值**）。该行为已在协议 v5 修复；请确认执行器已升级，或让脚本对首尾引号做一次容错剥离。
>
> **凭据（secrets）与参数不是一回事**：在控制台「凭据（secrets）」区配置的键值对按**原名**注入——配置 `FEISHU_APP_ID`，脚本就写 `os.environ["FEISHU_APP_ID"]`（或 `process.env.FEISHU_APP_ID`），**不要**加 `AUTOFLOW_` 前缀。第三方 SDK 认的规范名（boto3 的 `AWS_ACCESS_KEY_ID`、openai 的 `OPENAI_API_KEY`）因此可以直接用。凭据名需是合法环境变量名且不得占用平台保留名（`PATH`、`PYTHON*`、`AUTOFLOW_*` 等），否则保存时接口直接返回 400。凭据值加密存储、保存后不可回读（接口只回 `******`）。
>
> 若脚本按带前缀的名字读凭据（历史写法 `AUTOFLOW_FEISHU_APP_ID`），两种读法并存仍然可用；但**推荐改用原名**。注意：带前缀的旧通道同样受上面早期版本引号问题影响，按原名注入的通道不受影响。

---

## 编写任务脚本

### Python 任务模板

```python
import os
import json
import logging

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


def main() -> dict:
    """
    任务入口函数。平台调用此函数执行任务。
    - 返回 dict → 记录为执行结果（成功）
    - 抛出异常 → 执行状态置为 FAILED
    """
    # 读取上下文
    task_id      = os.environ["TASK_ID"]
    task_name    = os.environ.get("TASK_NAME", "")
    execution_id = os.environ["EXECUTION_ID"]

    logger.info("task=%s name=%s execution=%s", task_id, task_name, execution_id)

    # 读取参数：触发参数以 AUTOFLOW_ 前缀注入
    date = os.environ.get("AUTOFLOW_DATE", "today")
    output_format = os.environ.get("AUTOFLOW_OUTPUT_FORMAT", "json")

    # ── 业务逻辑 ──────────────────────────────────
    result = do_work(date, output_format)
    # ─────────────────────────────────────────────

    logger.info("[%s] done: %s", execution_id, result)
    return {"success": True, **result}


def do_work(date: str, output_format: str) -> dict:
    # 在这里写你的业务逻辑
    return {"date": date, "format": output_format, "rows": 0}


if __name__ == "__main__":
    # 本地调试时直接运行
    print(json.dumps(main(), ensure_ascii=False))
```

### Python 进度记录（可选）

任务脚本的 stdout/stderr 会被执行器采集并写入执行日志。推荐用结构化日志记录进度，平台会在执行结束后保存日志：

```python
import logging

logger = logging.getLogger(__name__)

def report_progress(percent: int, message: str) -> None:
    """记录任务进度；执行结果回调由执行器统一处理。"""
    logger.info("progress=%s%% %s", percent, message)
```

### Node.js 任务模板

```javascript
/**
 * 任务入口。module.exports 导出的异步函数。
 * resolve 的值 → 记录为执行结果（成功）
 * reject / throw → 执行状态置为 FAILED
 */
async function main() {
  const taskId      = process.env.TASK_ID;
  const executionId = process.env.EXECUTION_ID;
  const taskName    = process.env.TASK_NAME || '';

  console.log(`task=${taskId} name=${taskName} execution=${executionId}`);

  // 触发参数以 AUTOFLOW_ 前缀注入
  const url     = process.env.AUTOFLOW_URL;
  const webhook = process.env.AUTOFLOW_WEBHOOK;

  if (!url) throw new Error('缺少必填参数: url');

  // ── 业务逻辑 ─────────────────────────────────
  const result = await doWork(url, webhook);
  // ─────────────────────────────────────────────

  console.log(`[${executionId}] done`, result);
  return { success: true, ...result };
}

async function doWork(url, webhook) {
  // 在这里写你的业务逻辑
  return { url, fetched: 0 };
}

module.exports = main;
```

### Node.js 进度记录（可选）

```javascript
function reportProgress(percent, message) {
  // stdout/stderr 会被执行器采集为执行日志；执行结果回调由执行器统一处理。
  console.log(`progress=${percent}% ${message}`);
}
```

---

## 错误处理规范

| 情况 | 做法 |
|------|------|
| 参数缺失/非法 | 抛 `ValueError` / `Error`，message 描述清楚缺了什么 |
| 外部服务超时 | 设合理 timeout，抛异常让平台记录失败，不要无限等待 |
| 可忽略的副作用失败 | try/catch 吞掉，用 `logger.warning` 记录，不影响主结果 |
| 进度上报失败 | 同上，吞掉，不 raise |
| 任务本身业务失败 | 返回 `{"success": false, "reason": "..."}` 或直接抛异常均可 |

> 抛出未捕获异常 → 执行状态 `FAILED`，异常信息自动出现在执行日志里。

---

## 将执行器接入平台与上传代码包

执行器采用**自注册 + 心跳保活**机制，启动后自动向控制面 `POST /api/executors/register` 登记自身支持的运行时（`node` / `python` / `shell`）、协议版本、设备指纹与并发上限，**无需也不再支持在后台手工填写 `manifest.yaml` 来注册执行器**。任务代码则以 Glue 内联脚本或应用 `.zip` 代码包的形式托管到平台。

### 方式 A：使用内置执行器 + 上传应用代码包（推荐）

内置的 `executor-node` 与 `executor-python` 已在 `docker-compose.yml` 中配置好自注册与心跳。将 `manifest.yaml`（或 `manifest.json`）放在代码目录根目录并打成 `.zip` 包，通过管理后台「应用管理」或 `POST /api/applications/upload`（亦可用 `acf app upload`）上传后关联任务即可：

```bash
# 在应用目录打包（确保 manifest.yaml/manifest.json 位于 zip 根目录）
zip -r my-app.zip manifest.yaml tasks/

# 上传至平台（也可直接在管理后台「应用管理」上传）
curl -X POST http://localhost:3105/api/applications/upload \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -F "name=my-app" \
  -F "runtime=python" \
  -F "file=@my-app.zip"
```

上传后可调用 `POST /api/applications/:id/sync-tasks` 或在控制台根据清单同步/绑定任务；派发时执行器自动拉取对应版本代码包并按内容寻址缓存。

### 方式 B：部署独立执行器容器或主机进程

当需要特定系统环境或内网访问能力时，可单独部署执行器并配置自注册凭据：

1. 在管理后台「执行器管理 → 安装向导」（`/executors/install`，仅 ADMIN）获取一键安装命令，或在容器/宿主机部署 `executor-node` / `executor-python` / `executor-desktop`；
2. 设置核心环境变量：
   - `ADMIN_API_URL=http://admin-api:3105`（容器内）或控制面可达地址
   - `EXECUTOR_SECRET=<与平台一致的共享密钥>`
   - NAT 或内网环境建议设置 `EXECUTOR_PULL_MODE=true`，由执行器主动拉取任务，无需向控制面开放入站端口
3. 如需在自定义镜像中预装系统级依赖，可基于平台执行器镜像扩展并在 `docker-compose.yml` 中加入同一网络；执行器启动后会自动完成自注册并按心跳周期保持在线。

---

## 在平台创建并配置任务

### 调度方式

| 方式 | `triggerType` | 说明 | 示例 |
|------|---------------|------|------|
| **Cron** | `cron` | 按 5 段标准 Cron 表达式定时执行（支持 IANA 时区） | `0 9 * * 1-5`（工作日早 9 点） |
| **固定间隔** | `fixed_rate` | 按固定周期（`fixedRate`，单位秒）循环触发 | `300`（每 5 分钟执行一次） |
| **API / 事件** | `api` | 由外部 Webhook（`POST /api/webhooks/tasks/:taskId`）或 API 触发 | 适合流水线、邮件/IM 入站与事件驱动集成 |
| **手动** | `manual` | 仅通过控制台「立即触发」按钮、CLI 或 API 执行 | 适合按需运维与调试任务 |

### 任务依赖声明（`requirements`）与 Glue 边界

打包上传（entrypoint）的任务可在任务配置中声明 `requirements` 字符串数组，指定任务级第三方依赖：

- **Python 运行时**：`executor-python` 自动为任务建立独立虚拟环境并执行 `uv pip install`（如配置 `PYPI_REGISTRY_URL` 则走私有 PyPI 仓库）；
- **Node.js 运行时**：`executor-node` 在隔离目录生成 `.npmrc` 并执行 `npm install --prefix`（如配置 `NPM_REGISTRY_URL` 则走私有 npm 仓库）；
- 拒绝以 `-` 开头的选项形态条目，空数组或 `null` 表示无额外依赖。

> **重要边界**：**Glue 内联脚本走系统运行时，不会安装 `requirements`**（配置项会被忽略）。若任务需要第三方依赖或 `@autocodeflow/sdk` / `autoflow-sdk`，请使用应用代码包上传并声明 `requirements`，详见[私服依赖教程](tutorials/02-private-registry-deps.md)与 [SDK 指南](sdk-guide.md)。

### 常用 Cron 表达式

```text
*/5 * * * *      每 5 分钟
0 * * * *        每小时整点
0 9 * * *        每天 09:00
0 9 * * 1-5      工作日 09:00
0 0 * * 0        每周日零点
0 0 1 * *        每月 1 日零点
```

### 默认参数 vs 运行时参数

- **任务参数**：在任务配置页或触发弹窗里填写
- **脚本读取**：执行器会将参数以 `AUTOFLOW_<KEY>` 注入环境变量

脚本里推荐的读取方式：

```python
# Python
date = os.environ.get("AUTOFLOW_DATE", "today")
```

```javascript
// Node.js
const date = process.env.AUTOFLOW_DATE || 'today';
```

---

## 本地调试

不需要启动整个平台，直接模拟平台环境跑脚本：

### Python

```bash
export TASK_ID=test-task
export EXECUTION_ID=test-exec-001
export TASK_NAME=daily_report
export AUTOFLOW_DATE=2024-01-01
export AUTOFLOW_OUTPUT_FORMAT=json

python tasks/daily_report.py
```

### Node.js

```bash
export TASK_ID=test-task
export EXECUTION_ID=test-exec-001
export TASK_NAME=fetch_and_notify
export AUTOFLOW_URL=https://example.com

node -e "require('./tasks/taskA')().then(r => console.log(r)).catch(console.error)"
```

或者写一个 `.env.dev` 文件配合 `dotenv` 加载，避免每次 export。

---

## 发布上线 Checklist

- [ ] 脚本在本地用模拟环境变量跑通
- [ ] 参数读取逻辑：从 `AUTOFLOW_` 前缀变量读取，并有合理默认值
- [ ] 超时时间合理（`timeout` 字段 ≥ 脚本实际最长耗时 × 1.5）
- [ ] 所有外部请求都有 `timeout` 参数，不会无限阻塞
- [ ] 异常都有明确的错误信息，便于排查
- [ ] 如为打包应用：`manifest.yaml` / `manifest.json` 已置于 zip 根目录、`entry` 路径正确，并已重新上传代码包
- [ ] 目标执行器已在控制台显示在线（心跳正常，且包含所需 `runtime` 能力）
- [ ] 如任务需要第三方包：已改用打包任务并在 `requirements` 中声明依赖（未在 Glue 脚本中依赖 `requirements`）
- [ ] 在平台手动触发一次，执行记录状态为「成功」
- [ ] Cron 表达式用「Cron 助手」验证过
- [ ] 任务已启用（状态为「运行中」）

---

## 常见问题

| 症状 | 原因 | 解决 |
|------|------|------|
| 触发后「无可用执行器」 | 执行器未在线、心跳未同步或运行时能力不匹配 | 检查 `docker compose ps` 与控制台执行器在线状态，核对 `ADMIN_API_URL` 与 `EXECUTOR_SECRET`，等待心跳恢复后重试 |
| 执行状态 FAILED，日志显示 KeyError | 脚本读了不存在的环境变量 | 用 `.get()` 并给默认值，或在任务参数与凭据区核对变量名 |
| 脚本超时 | 任务 `timeoutSeconds` 设置太小 | 在平台任务配置中调大 `timeoutSeconds`（单位秒）并保存 |
| 运行时参数没生效 | 没读 `AUTOFLOW_` 前缀变量 | 脚本里加 `os.environ.get("AUTOFLOW_KEY")` 或解析 `AUTOFLOW_PARAMS_JSON` |
| 代码包或 manifest 改了没生效 | 未上传新版本代码包或未切换当前版本 | 重新打包并调用 `POST /api/applications/upload` 上传，确认任务绑定版本已更新 |
| Glue 脚本报缺包（`ModuleNotFoundError` / `Cannot find module`） | Glue 内联脚本不安装 `requirements` | 改为打包应用上传并声明 `requirements`，或配置私有包仓库 |
| 执行日志为空 | 脚本没有输出 stdout/stderr | 增加 `print` / `console.log` / logger 输出，执行器会采集为日志 |

---

## 参考文档

- [快速上手](quickstart.md) — 5 分钟跑起来
- [SDK 详细参考](sdk-guide.md) — 完整 API 和参数 Schema
- [API 参考](api-reference.md) — 通过 HTTP API 触发任务、查询执行记录
- [部署指南](deployment.md) — 生产环境部署
