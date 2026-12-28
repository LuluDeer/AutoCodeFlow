# 快速上手指南

> **中文** · [English](quickstart.en.md)
>
> **受众**：首次试用 AutoCodeFlow，或要通过 CLI / MCP 连接已有服务的开发者。
> **状态**：稳定 · **最后核对**：2026-12-28

第一次试用？在本机启动演示环境，查看一次成功执行、一次**预期失败**和一次从模板创建的任务。全程不需要 AI 密钥。已有服务可直接跳到 [CLI / MCP](#一行接入cli--mcp)；要修改源码或部署到服务器，请看[开发指南](development.md)或[部署指南](deployment.md)。

## 环境要求

- 宿主机安装 Git、Bash、`curl` 和 Node.js。演示脚本要求 Node.js ≥ 18，无需 `npm install`；后续要开发源码，建议直接用 Node.js ≥ 24。
- 启动 Docker，确认 `docker info` 可用，`docker compose version` 显示支持 [`!override`](https://docs.docker.com/reference/compose-file/merge/#replace-value) 的 Compose v2 或更新版本。[演示覆盖文件](../docker-compose.demo.yml)依靠该语法替换端口与环境文件。
- 默认占用本机回环端口 `8088`（Web）、`3105`（API）、`8002`（Node 执行器）、`8001`（Python 执行器）。首次运行需要拉取镜像、构建服务并执行数据库迁移。

## 初始化演示配置

首次从仓库根目录按以下顺序运行；已经克隆过的项目跳过前两行。

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
./scripts/demo.sh --status &&
  node -e 'const fs = require("node:fs"), file = ".env.demo";
    if (!/^SEC_SECRETS_KEY=/m.test(fs.readFileSync(file, "utf8")))
      fs.appendFileSync(file, "\nSEC_SECRETS_KEY=" + require("node:crypto").randomBytes(32).toString("hex") + "\n")' &&
  ./scripts/demo.sh
```

1. `--status` 创建或复用 `.env.demo`，查看默认 Compose 项目 `acf-demo` 的容器，不启动服务。首次显示空列表正常。脚本不改根目录的 `.env`。
2. 默认演示以 `NODE_ENV=production` 运行，API 要求 `SEC_SECRETS_KEY`，但[演示脚本](../scripts/demo.sh)生成的新配置尚未包含它。上面的 Node 命令只在缺少该键时追加随机值。**不要提交、分享或随意更换此文件中的密钥**；已有数据的环境应保留原密钥。
3. 最后一步启动服务、写入演示数据并验证执行结果。下次保留配置启动时只需 `./scripts/demo.sh`（或 `make demo`）。

端口冲突时，给最后一步指定其他空闲端口，例如 `./scripts/demo.sh --port 8090 --api-port 3110 --executor-port 8102 --python-executor-port 8101`。之后启动时沿用相同参数，并相应调整下文地址。

## 确认首个任务

等脚本退出，**退出码为 `0` 才算完整通过**。用终端打印的 `User`（默认 `admin`）和 `Password` 登录 [Web 控制台](http://localhost:8088)，在任务列表中按名称搜索，打开执行记录对照结果：

| 任务 | 预期结果 | 看哪里 |
|---|---|---|
| `demo-hello-fixed` | `success` | 日志中可看到 `demo run complete`，之后会按固定频率运行 |
| `demo-fragile` | `failed`，这是故意的 | 失败原因应有明确分类，执行日志含 `demo intentional failure` |
| `demo-from-template` | `success` | 脚本从 `webhook_ping` 模板创建或复用此任务并执行 |

[种子脚本](../scripts/demo-seed.mjs)的 `ACF_SEED_SUMMARY` 统计 3 个任务（`demo-hello-fixed`、`demo-cron-report`、`demo-fragile`）、3 条 SOP 和 1 个应用 `demo-app`。`demo-from-template` 是后续验证创建的，不计入这 3 个任务。重复运行会复用已有资源，但会产生新的执行记录。

想自己写一个任务？按[第一个定时任务](tutorials/01-first-scheduled-task.md)创建独立任务，保留演示任务供下次验证。

## 查看状态、停止与清理

```bash
./scripts/demo.sh --status    # 查看演示容器
./scripts/demo.sh --logs      # 跟踪日志，Ctrl+C 只退出查看
```

- **暂时停止**：`./scripts/demo.sh --down`，保留数据卷和 `.env.demo`。
- **彻底重置**：仅当确定不要演示数据时，执行 `./scripts/demo.sh --reset`。脚本会尝试删除项目数据卷并删除 `.env.demo`；下次从[初始化演示配置](#初始化演示配置)重新开始。不要把重置当作日常重启。

## 常见问题

| 现象 | 处理方式 |
|---|---|
| 页面打不开，或 `admin-api` 未就绪 | 先用上面的 `--status` 和 `--logs`，不要用其他 Compose 项目的日志。运行 `curl -fsS http://127.0.0.1:3105/api/health/ready` 检查 API 就绪状态。若日志提示缺少 `SEC_SECRETS_KEY`，先完成初始化。 |
| 脚本打印的 `/api/docs` 打不开 | 默认演示按生产模式启动，不开放 Swagger。查看 [API 参考](api-reference.md)，或在[本地开发环境](development.md)使用 Swagger。 |
| 无可用执行器 | 查看 `executor-node`、`executor-python` 的注册与心跳日志；在控制台确认执行器在线后重试。容器访问 API 使用 `http://admin-api:3105`，不是宿主机回环地址。 |
| 出现 `demo is ready` 但退出码非零 | 界面可用不代表所有数据就绪。查看 `ACF_SEED_SUMMARY` 中失败、跳过的项目和此前的报错，解决后重跑启动命令。`--no-seed` 只跳过写入示例数据，仍会检查示例任务，不适合空库首跑。 |
| 忘记演示密码 | 未改过密码时查看本机 `.env.demo` 的 `INITIAL_ADMIN_PASSWORD`。如已改过，可在默认演示栈运行时用 `./scripts/reset-admin-password.sh --demo` 交互重置；脚本不会同步更新 `.env.demo`，再次运行演示前需确保其登录口令一致。 |

## Docker Compose 自定义试跑

如果要配置域名、持久卷或生产服务，请按[部署指南](deployment.md)准备根目录 `.env`，核对包括 `SEC_SECRETS_KEY`、`REGISTRY_PASS`、两个执行器的对外地址和 CORS 在内的[必填环境变量](deployment.md#必填环境变量)。不要直接复用 `.env.demo`。根 Compose 默认 Web 端口为 `80`，API 也会占用 `127.0.0.1:3105`；先停止端口冲突的演示栈。

### 可选：注入演示数据

仅对**独立测试实例**运行。以下命令从 Bash 隐藏输入读取管理员口令，向指定实例写入样例。`--skip-trigger` 仅跳过种子脚本主动触发，不会禁用定时调度。

```bash
(
  read -rsp 'Admin password: ' ACF_PASSWORD || exit 1
  echo
  export ACF_PASSWORD
  npm run demo:seed -- --base-url http://127.0.0.1:3105 --username admin --skip-trigger
)
```

若要体验数字员工工位，可将上面的 `npm run` 一行换成 `node scripts/demo-employee-desk-seed.mjs --base-url http://127.0.0.1:3105 --username admin`。追加 `--clean` 可撤销演示授权、归档演示员工并删除演示用户，保留共享能力注册表。

## 一行接入（CLI / MCP）

下列示例使用演示 API 的默认地址。接入其他服务时请替换为实际地址，远程连接使用 HTTPS。

### CLI 接入（`@autocodeflow/cli`）

使用 Node.js ≥ 22.12.0。登录时按提示输入口令；启用 TOTP 的账号可追加 `--code` 和当前验证码。

```bash
npm install -g @autocodeflow/cli
acf login --url http://127.0.0.1:3105 --user admin
acf task list --keyword demo-hello-fixed --json
```

从 JSON 中复制完整任务 ID（默认表格只显示前缀），再按提示输入任务 ID 和新执行记录的 ID：

```bash
read -rp 'Task ID: ' task_id
acf task trigger "$task_id" --wait
read -rp 'Execution ID: ' exec_id
acf task logs "$exec_id" --tail 200
```

创建新任务可用 `acf task create --file` 或 `--body`。当前 CLI 已覆盖 **38 个命令域、145+ 子命令**（161 个可执行叶子命令，涵盖任务、执行器、审批、LLM 网关、运维排障与数字员工等）。先对照[示例库](../examples/README.md)配置脚本入口和参数；完整选项与命令地图见 [CLI 手册](../packages/acf-cli/README.md)与 [CLI 命令地图](atlas/05-interfaces/cli.md)。

### MCP 接入（`autocodeflow-mcp-server`）

使用 Node.js ≥ 20.19 和支持 stdio 的 MCP 客户端。建议先在控制台创建只读 API Key，在客户端的私有配置里替换占位符，不要把真实凭据提交到仓库。

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "npx",
      "args": ["-y", "autocodeflow-mcp-server"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://127.0.0.1:3105",
        "AUTOCODEFLOW_API_KEY": "acf_<your-api-key>",
        "AUTOCODEFLOW_MCP_READONLY": "1"
      }
    }
  }
}
```

客户端重启后，调用 `list_tasks` 检查连接。当前 MCP Server 提供 **100 个工具**（覆盖 27 个域，外加 5 个只读 Resources 与 7 个内置 Prompts），支持通过 `tool_search` 按需发现工具；未设置 `AUTOCODEFLOW_API_KEY` 时必须提供 `AUTOCODEFLOW_API_TOKEN`（JWT 模式可另配 `AUTOCODEFLOW_API_REFRESH_TOKEN`）。只读模式（`AUTOCODEFLOW_MCP_READONLY=1`）拒绝全部写操作，高影响/破坏性工具默认关闭并需显式配置白名单。完整配置和访问策略见 [MCP 手册](../packages/mcp-server/README.md)与 [MCP 工具地图](atlas/05-interfaces/mcp-tools.md)。

| 要做什么 | 只读工具 |
|---|---|
| 查任务和详情 | `list_tasks`、`get_task` |
| 看执行记录和日志 | `list_executions`、`get_execution`、`get_execution_logs` |
| 查找更多工具 | `tool_search` |

## 其他演示与启用 AI 能力

工作台 AI 会话、失败分析、录屏转 SOP 等功能需要额外配置模型。管理员可在**设置 → AI 配置**（`/settings?tab=ai`）添加并启用模型服务，再为对应用途选择路由。没有可用路由时，AI 会话可能返回 `route_unavailable`，不影响上面的任务演示。

在已安装 `xvfb xfwm4 xdotool xprop ffmpeg python3-tk` 的 Linux 上，先按照[桌面执行器说明](../apps/executor-desktop/README.md)准备依赖，再按需选择以下演示：

```bash
./scripts/demo-desktop-gui.sh               # X11 GUI 驱动
./scripts/demo-desktop-agent.sh             # 脚本化规划、GUI 操作与验收
./scripts/demo-desktop-agent-diagnose.sh    # 截图诊断与修正，默认模拟模型响应
```

后两个脚本可通过 `ACF_LLM_API_KEY`、`ACF_LLM_BASE_URL`、`ACF_LLM_MODEL` 接入真实模型。启用前请确认允许向该服务发送演示内容与截图。

## 下一步

- [实战教程](tutorials/index.md)和[官方示例](../examples/README.md)：定时任务、私服依赖、多执行器与告警。
- [SDK 指南](sdk-guide.md)和[API 参考](api-reference.md)：在任务中使用 Node.js / Python SDK 或对接外部系统。
- [部署指南](deployment.md)、[部署资产](../deploy/README.md)和[运维手册](operations.md)：部署、备份、升级与排障。
- [产品定位](POSITIONING.md#中文)和[路线图](ROADMAP.md#中文)：明确现有能力和规划。
