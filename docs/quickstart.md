# 快速上手指南

> 🌐 **Language**: **中文** · [English](quickstart.en.md)
> **受众**：首次体验、本地试跑或快速接入 CLI / MCP 的开发者 · **状态**：稳定 · **最后核对**：2026-12-17

本指南提供三条上手路径：先用**一键本地 Demo** 几分钟跑通完整闭环，再按需切换到 **Docker Compose 自定义试跑**，或直接通过 **CLI / MCP** 接入现有服务。如需本地源码开发，请见 [开发指南](development.md)。

## 环境要求

| 工具 | 版本要求 | 说明 |
|------|----------|------|
| Docker + Docker Compose | Compose `>= 2.24.3` | 覆盖文件使用了 `!override` / `!reset` 语法 |
| Node.js | `>= 24` | 仓库根 `package.json` 要求；Demo 引导脚本零依赖直接运行 |
| curl | 系统自带 | 一键 Demo 用于轮询服务健康检查 |
| Python + `uv` | Python `3.12` | 仅本地源码开发 Python 执行器时需要 |

---

## 路径 A：一键本地 Demo（推荐）

无需手动编辑 `.env` 或争抢 `:80` 端口，适合第一次运行直接看完整效果（首次构建约 3–8 分钟，之后约 30 秒）：

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
./scripts/demo.sh          # 等价于 make demo
```

脚本会自动完成以下步骤：

1. 生成 `.env.demo`（含强随机口令，**不会修改**你的 `.env`）；
2. 启动隔离的 Compose 项目，仅绑定 `127.0.0.1`（UI 默认 `http://localhost:8088`，API 文档 `http://127.0.0.1:3105/api/docs`）；
3. 注入 3 个示例任务（`demo-hello-fixed`、`demo-cron-report`、`demo-fragile`）、3 条演示 SOP 与 1 个示例应用（`demo-app`）；
4. 自动触发 `demo-hello-fixed` 并等待执行 `SUCCESS`，最后在终端打印访问地址与管理员密码。

常用运维子命令与选项：

```bash
./scripts/demo.sh --status        # 查看容器状态
./scripts/demo.sh --logs          # 实时查看日志
./scripts/demo.sh --port 8090     # 指定其他 UI 端口（避免端口冲突）
./scripts/demo.sh --build         # 修改代码后重建镜像
./scripts/demo.sh --down          # 停止服务，保留数据卷
./scripts/demo.sh --reset         # 停止并删除数据卷与 .env.demo
```

> 首次生成 `.env.demo` 时如想一并接入 OpenAI 兼容模型，可在启动前传入环境变量：
> `ACF_LLM_API_KEY=... ACF_LLM_BASE_URL=... ACF_LLM_MODEL=... ./scripts/demo.sh`

---

## 路径 B：Docker Compose 自定义试跑

适合自定义端口、域名与持久化配置的场景：

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
cp .env.example .env
```

编辑 `.env`，至少修改以下两项后再启动：

- `INITIAL_ADMIN_PASSWORD`：改为至少 8 位的强密码（保留模板占位值会被 `admin-api` 启动校验直接拒绝）；
- 本机回环试跑需添加 `ALLOW_LOOPBACK_CORS=true`；真实域名部署请勿开启，改为设置 `CORS_ORIGINS=https://<你的域名>`。

启动服务并确认健康状态：

```bash
docker compose up -d
docker compose ps          # 所有核心服务 STATUS 为 healthy 即就绪
```

浏览器打开 `http://localhost`，使用用户名 `admin` 与你设置的 `INITIAL_ADMIN_PASSWORD` 登录，随后在 **「系统 → 用户管理」** 对应行点击 **「重置密码」** 更新初始口令。

### 可选：注入演示数据

如果希望立即体验完整界面数据，可按需运行幂等种子脚本：

```bash
# 注入 3 个示例任务 + 3 条 SOP + 1 个示例应用（不自动触发可追加 -- --skip-trigger）
ACF_PASSWORD='<管理员密码>' npm run demo:seed

# 注入数字员工工位演示数据（员工、能力、业务用户与授权；追加 --clean 可清理）
node scripts/demo-employee-desk-seed.mjs \
  --base-url http://localhost:3105 \
  --username admin \
  --password '<管理员密码>'
```

### 手动跑通第一个任务

1. **创建应用**：进入 **「应用 → 应用管理」**，点击 **「新建应用」**，填写名称后保存。
2. **创建任务**：进入 **「任务 → 任务调度」**，点击 **「新建任务」**，选择所属应用、调度方式（如 `Cron` `*/5 * * * *`）与脚本类型（`JavaScript` / `Python`），粘贴脚本并点击 **「保存并启用」**：

```javascript
const msg = `Hello from AutoCodeFlow! Time: ${new Date().toISOString()}`;
console.log(msg);
return { message: msg, success: true };
```

3. **立即执行**：在任务详情页点击 **「立即执行」**，切到 **「执行记录」** 查看实时日志与结果。
4. **查看执行器**：在 **「执行器 → 执行器列表」** 可查看内置执行器在线状态；如需接入其他主机，点击 **「安装向导」** 生成目标机安装命令。

---

## CLI 与 MCP 一行接入

服务就绪后，无需反复操作浏览器，即可通过 CLI 或 MCP 直接管理任务与执行记录。

### CLI 接入（`@autocodeflow/cli`）

安装后提供 `acf` 命令行工具（共 74 个子命令）：

```bash
npm install -g @autocodeflow/cli
acf login --url http://localhost:3105 --user admin                 # 启用 TOTP 时追加 --code <6 位>
acf task create --file examples/daily-report/task.example.json     # 从示例 JSON 创建任务
acf task trigger <taskId> --wait                                   # 立即触发并等待结束
acf task logs <execId> --tail 200                                  # 查看执行日志尾部
```

> `acf task create` 通过 `--file <path>` 或 `--body <json>` 传入载荷（不提供 `-f` 短选项）。可用 `acf --help` 与 `acf task create --help` 查看所有子命令和参数；更多任务示例见 [官方示例库](../examples/README.md)。

### MCP 接入（`autocodeflow-mcp-server`）

MCP Server 通过 stdio 提供 67 个工具，支持 Claude Desktop、Cursor 等客户端。推荐直接使用 `npx` 免构建接入：

```json
{
  "mcpServers": {
    "autocodeflow": {
      "command": "npx",
      "args": ["-y", "autocodeflow-mcp-server"],
      "env": {
        "AUTOCODEFLOW_API_URL": "http://localhost:3105",
        "AUTOCODEFLOW_API_KEY": "acf_<your-api-key>"
      }
    }
  }
}
```

若在仓库本地源码调试，可先在 `packages/mcp-server` 执行 `npm ci && npm run build`，再将上面配置中的 `command` 改为 `"node"`、`args` 改为 `["/path/to/packages/mcp-server/dist/index.js"]`。

MCP 环境变量说明（与 `packages/mcp-server/src/api.ts` 保持一致）：

| 变量名 | 是否必填 | 说明 |
|--------|----------|------|
| `AUTOCODEFLOW_API_URL` | 否 | Admin API 基址，默认 `http://localhost:3105`（请求自动补 `/api` 前缀） |
| `AUTOCODEFLOW_API_KEY` | 二选一 | 推荐用于常驻 MCP 服务，格式 `acf_...`，作为 Bearer 凭据发送 |
| `AUTOCODEFLOW_API_TOKEN` | 二选一 | 用户 JWT 或 API Key；未设置 `AUTOCODEFLOW_API_KEY` 时必填 |
| `AUTOCODEFLOW_API_REFRESH_TOKEN` | 否 | 仅 JWT 模式生效；遇到 401 时自动刷新并重放一次请求 |
| `AUTOCODEFLOW_MCP_READONLY` | 否 | 设为 `1` 时拒绝所有写/破坏性工具，仅保留只读查询 |
| `AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE` | 否 | 逗号分隔的破坏性工具白名单（`*` 为全部放开），默认关闭 |

日常高频工具（其余工具可通过 `tool_search` 按需检索）：

| 工具名 | 用途 |
|--------|------|
| `list_tasks` / `get_task` / `trigger_task` | 查询任务列表、查看详情、手动触发任务 |
| `list_executions` / `get_execution` / `get_execution_logs` | 查看执行记录、详情与分页日志 |
| `list_applications` / `analyze_application` | 查看应用列表与触发 AI 健康分析 |
| `tool_search` | 按关键词检索已注册工具，避免一次性注入过多工具描述 |

---

## 其他演示与启用 AI 能力

### 桌面 GUI 与 Agent 演示（Linux X11/Xvfb，无需 Docker）

在安装了 `xvfb xfwm4 xdotool xprop ffmpeg python3-tk` 的 Linux 环境下可直接体验桌面自动化链路（首次运行需在 `apps/executor-desktop` 安装依赖）：

```bash
./scripts/demo-desktop-gui.sh               # 验证 X11 GUI 驱动
./scripts/demo-desktop-agent.sh             # SOP → 规划 → GUI 动作 → 沙箱试跑 → 验收（默认脚本化规划）
./scripts/demo-desktop-agent-diagnose.sh    # 错误输入 → 截图诊断 → 模型修正（需设置 ACF_LLM_*）
```

如需体验中台运维 Agent 或无桌面 Headless 执行器 Agent（需先配置 AI Provider），可分别运行 `node scripts/demo-ops-agent.mjs` 与 `node scripts/demo-headless-agent.mjs`。

### 启用 AI 能力

AI 工作台会话、失败日志分析与 SOP 录屏转草稿等能力默认关闭（`AI_PROVIDER=disabled`，未配置时创建的 AI 会话会以 `route_unavailable` 结束，属预期行为）。启用方式二选一：

1. **控制台配置（推荐）**：管理员登录后打开 **「设置 → AI 配置」**（`/settings?tab=ai`），新增 OpenAI 兼容 Provider 并启用，再为对应用途路由（`analysis` / `agent` / `video`）选择该 Provider。
2. **环境变量配置**：在 `.env` 设置 `AI_PROVIDER=openai | qwen | ollama` 及对应密钥（字段定义见 `.env.example`），重启 `admin-api` 生效。

---

## 常见问题

### 启动后访问页面空白？

入口流量由 `admin-web` 容器内置的 nginx 转发，先排查前后端容器日志：

```bash
docker compose logs admin-web
docker compose logs admin-api
```

### 触发任务提示「无可用执行器」？

1. 运行 `docker compose ps executor-node` 与 `docker compose logs executor-node` 确认执行器正常在线；
2. 容器内 `ADMIN_API_URL` 必须使用容器服务名 `http://admin-api:3105`，不可填 `localhost`；
3. 执行器首次注册后需等待 10–15 秒完成心跳同步，稍后重试即可。

### 忘记管理员密码？

使用仓库自带脚本重置（使用 Postgres `pgcrypto` 生成 bcrypt 哈希并自动吊销旧会话）：

```bash
./scripts/reset-admin-password.sh                 # 交互重置生产 .env 栈密码
./scripts/reset-admin-password.sh --demo          # 重置本地 Demo 栈密码
./scripts/reset-admin-password.sh --dry-run       # 仅输出 SQL（适用于非 Docker 数据库）
```

---

## 下一步

- [教程系列：从 0 到生产](tutorials/index.md) — 定时任务、私服依赖、多执行器扩容与告警值班
- [官方示例库](../examples/README.md) — 8 组自包含可运行任务示例
- [部署指南](deployment.md)与[部署资产索引](../deploy/README.md) — 生产部署、双模脚本、HTTPS 与跨网隧道
- [开发指南](development.md) — 本地源码环境搭建、测试门与代码规范
- [SDK 指南](sdk-guide.md) — Node.js / Python SDK 与私有包仓库用法
- [API 参考](api-reference.md) — REST 接口与外部系统集成
