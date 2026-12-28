# 部署指南

> **受众**：负责把平台部署到服务器/生产环境的运维与实施人员 · **状态**：稳定 · **最后核对**：2026-12-28
> **入口与部署步骤更新**：2026-12-28。只想试用请看[快速上手](quickstart.md)；已有实例请按[升级指南](#升级指南)操作，不要覆盖现有 `.env`。

| 目标 | 从这里开始 | 部署前确认 |
|---|---|---|
| 在服务器上运行整套服务 | [Docker 部署脚本](#一键部署推荐p0)或[手动部署](#快速部署5-步docker-模式手动路线)，二选一 | 在仓库根目录准备[环境变量](#必填环境变量)，确认项目名、覆盖层和端口 |
| 在 Linux 上由 systemd 托管进程 | [源码模式](#为什么生产端用源码模式) | 需要 root、systemd、nginx、Node.js 24+ 和 npm；运行 Python 执行器还需 Python。数据库与 Redis 地址必须从宿主机可达。生产环境应使用已启用认证的 Redis，并匹配 `REDIS_PASSWORD`；[开发用 Redis](../infra/docker-compose.yml) 默认未启用密码认证 |
| 只接入执行器 | [执行器部署形态](#执行器部署形态对比e-4) | 确认控制面与执行器之间的网络方向、注册地址和认证配置 |

部署完成后按[第 5 步](#第-5-步验证服务状态)验证。若服务已启动但无法接收请求，先看[就绪探针与排障](operations.md#查看服务状态)。

## 目录

- [系统要求](#系统要求)
- [端口暴露面与生产边界](#端口暴露面与生产边界)
- [容器安全（SEC-07）](#容器安全sec-07)
  - [任务内存上限的次序不变量：任务上限 < 容器上限（S4 §C1）](#任务内存上限的次序不变量任务上限--容器上限s4-c1)
- [必填环境变量](#必填环境变量)
- [一键部署（推荐，P0）](#一键部署推荐p0)
  - [部署形态：--project 与 --overlay（2026-10-31）](#部署形态--project-与---overlay2026-10-31)
  - [为什么生产端用源码模式](#为什么生产端用源码模式)
  - [8 阶段流水线](#8-阶段流水线)
  - [运维子命令](#运维子命令)
  - [常用选项](#常用选项)
  - [源码模式的 systemd 布局](#源码模式的-systemd-布局)
  - [回滚](#回滚)
  - [自检](#自检)
- [快速部署（5 步，Docker 模式手动路线）](#快速部署5-步docker-模式手动路线)
  - [第 1 步：克隆仓库](#第-1-步克隆仓库)
  - [第 2 步：配置环境变量](#第-2-步配置环境变量)
  - [第 3 步：执行数据库迁移](#第-3-步执行数据库迁移必须先于服务启动)
  - [第 4 步：启动所有服务](#第-4-步启动所有服务)
  - [第 5 步：验证服务状态](#第-5-步验证服务状态)
- [服务访问地址](#服务访问地址)
  - [/uploads/ 必须单独代理（APP-002 生产故障）](#uploads-必须单独代理app-002-生产故障)
  - [应用部署的 release 目录与 Windows 注意事项（APP-002 后续）](#应用部署的-release-目录与-windows-注意事项app-002-后续)
  - [反代 SSE/长流验证（部署前必跑，BUG-17）](#反代-sse长流验证部署前必跑bug-17)
  - [sourcemap 排障取用与 .map 不可下载（F5）](#sourcemap-排障取用与-map-不可下载f5)
- [裸机执行器安装（artifact 通道，第八轮 N24 根治）](#裸机执行器安装artifact-通道第八轮-n24-根治)
- [常用运维命令](#常用运维命令)
  - [查看日志](#查看日志)
  - [服务管理](#服务管理)
  - [数据库操作](#数据库操作)
  - [上传面 zip bomb 防护与病毒扫描（SEC-05）](#上传面-zip-bomb-防护与病毒扫描sec-05)
  - [读写分离与只读副本（可选，ARCH-24，默认关闭）](#读写分离与只读副本可选arch-24默认关闭)
  - [分布式追踪与可选的 OTLP 外发](#分布式追踪obs-01--r34-f3进程内父子--可选-otlp-外发)
  - [Redis 操作](#redis-操作)
  - [日志对象存储（profile: rustfs，LOG-02）](#日志对象存储profile-rustfslog-02)
  - [定时备份（profile: backup，M-1）](#定时备份profile-backupm-1)
  - [监控与告警（profile: monitoring，M-3/M-4）](#监控与告警profile-monitoringm-3m-4)
- [升级指南](#升级指南)
- [常见问题排查](#常见问题排查)
  - [服务启动后无法访问](#服务启动后无法访问)
  - [数据库连接失败](#数据库连接失败)
  - [迁移失败](#迁移失败)
  - [执行器无法注册](#执行器无法注册)
  - [执行器注册后心跳失败（401 / 429）](#执行器注册后心跳失败401--429)
  - [部署任务卡在 deploying 状态](#部署任务卡在-deploying-状态)
  - [内存不足](#内存不足)
- [执行器部署形态对比（E-4）](#执行器部署形态对比e-4)
- [Linux 桌面端（executor-desktop，DSK-02/DSK-03）](#linux-桌面端executor-desktopdsk-02dsk-03)
  - [安装](#安装)
  - [开机自启动](#开机自启动)
  - [Ubuntu 信任注记（对应 Windows 的 Gatekeeper/SmartScreen）](#ubuntu-信任注记对应-windows-的-gatekeepersmartscreen)
  - [桌面端自动更新（DSK-03）](#桌面端自动更新dsk-03)
  - [桌面端安装包发布（DSK-06）](#桌面端安装包发布dsk-06)
- [Windows 部署（R14 实测路线，2026-09）](#windows-部署r14-实测路线2026-09)
  - [1. 前置](#1-前置)
  - [2. admin-api](#2-admin-api)
  - [3. executor-node（手动路线，替代 systemd）](#3-executor-node手动路线替代-systemd)
  - [4. shell 任务在 Windows 的语义（R-09 / W-11）](#4-shell-任务在-windows-的语义r-09--w-11)
  - [4b. 任务资源上限在 Windows 不生效（Job Object 登记项，2026-10-07）](#4b-任务资源上限在-windows-不生效job-object-登记项2026-10-07)
  - [4c. 浏览器侧 HTTP/2 与首屏并发（WEB-2，2026-10-29）](#4c-浏览器侧-http2-与首屏并发web-22026-10-29)
  - [5. 停服与优雅退出（R-08，重要）](#5-停服与优雅退出r-08重要)
  - [6. 已知限制](#6-已知限制)
- [OIDC SSO（单点登录，AUTH-04 / ADR-014）](#oidc-sso单点登录auth-04--adr-014)
  - [解释器缓存与私有化模式（python_task_multiversion）](#解释器缓存与私有化模式python_task_multiversion)
- [多副本（HA）部署（DEP-HA-1）](#多副本ha部署dep-ha-1)
  - [何时需要](#何时需要)
  - [步骤](#步骤)
  - [nginx 侧行为（infra/nginx/default.conf，DEP-HA-1 已改）](#nginx-侧行为infranginxdefaultconfdep-ha-1-已改)
  - [约束与建议](#约束与建议)
- [执行器 pull 派发模式（NAT 回连，ARCH-32 / ADR-015 + ARCH-33 / ADR-016）](#执行器-pull-派发模式nat-回连arch-32--adr-015--arch-33--adr-016)
  - [使用步骤](#使用步骤)
  - [语义与边界](#语义与边界)
  - [控制面 pull 通道（ARCH-33 / ADR-016）](#控制面-pull-通道arch-33--adr-016)
- [应用部署亲和与派发策略 deploymentPolicy（ARCH-35 / FEAT-22）](#应用部署亲和与派发策略-deploymentpolicyarch-35--feat-22)
  - [背景](#背景)
  - [取值与层级](#取值与层级)
  - [prefer（默认，软偏好）](#prefer默认软偏好)
  - [strict（硬约束，排队不换机）](#strict硬约束排队不换机)
  - [版本跟随（FEAT-22 方案 B）](#版本跟随feat-22-方案-b)
  - [灰度与可观测性](#灰度与可观测性)

---

## 系统要求

| 组件 | 最低要求 | 推荐配置 |
|------|----------|----------|
| Docker | 24.0+ | 最新稳定版 |
| Docker Compose | v2 插件 ≥ 2.24.3（`deploy.sh` 预检要求） | 用 `docker compose version` 确认 |
| CPU | 2 核 | 4 核+ |
| 内存 | 4 GB | 8 GB+ |
| 磁盘 | 20 GB | 50 GB+ |
| 操作系统 | Linux / macOS / Windows (WSL2) | Ubuntu 22.04 LTS |

## 端口暴露面与生产边界

默认 Compose 配置仅将基础设施和包 registry 的宿主端口绑定到本机回环地址：`infra/docker-compose.yml` 的 PostgreSQL `127.0.0.1:5432`、Redis `127.0.0.1:6379`，以及根目录 `docker-compose.yml` 的 PyPI registry `127.0.0.1:8003`、npm registry `127.0.0.1:4873`，以及两个执行器端口 `127.0.0.1:8001`（executor-python）与 `127.0.0.1:8002`（executor-node）。执行器容器同时设置 `REQUIRE_TOKEN=true`——任务派发/执行接口要求携带共享 token（与 `EXECUTOR_SECRET` 一致），回环绑定加 token 校验保证宿主机之外无法绕过 admin-api 直连执行器。应用、执行器和 registry 之间优先使用 Compose 内部网络和服务名，不依赖宿主端口映射；生产环境不要将这些端口直接绑定到 `0.0.0.0`。

如确需远程管理或发布包，应使用受控的 Compose override 将端口绑定到指定管理网卡，或通过认证的反向代理暴露，并同步配置主机防火墙/云安全组和访问控制。外部客户端若必须连接数据库或 Redis，应明确评估其加密、认证和来源限制。CI 的服务容器和测试端口属于隔离测试环境，不代表生产暴露面。

`.env.example` 中的密码和密钥均为开发占位值；生产部署必须覆盖数据库密码（包括 `POSTGRES_PASSWORD`/`DB_PASSWORD`）、`REDIS_PASSWORD`、`JWT_SECRET`、`EXECUTOR_SECRET`、registry 凭据和 `INITIAL_ADMIN_PASSWORD`，并通过密钥管理系统或受控环境变量注入。CI/e2e 中出现的测试凭据只用于自动化测试，不得复制到生产；本仓库未据此证明生产使用默认口令，生产防火墙和安全组仍需部署方核实。

## 容器安全（SEC-07）

执行器是平台的代码执行面（`/api/execute` 接收并运行任意任务脚本），最小权限按「镜像层 + 运行时层」双闸收敛：

**镜像层 non-root**（SEC-07 前置侦察确认已在位，无需改动）：

- `apps/executor-node/Dockerfile`（Q-09）：运行段 `addgroup -S appgroup && adduser -S appuser -G appgroup`，`/data/tasks` 与 `/app` 均 `chown` 到该用户后 `USER appuser`。
- `apps/executor-python/Dockerfile`（Q-08）：`addgroup --system appgroup && adduser --system --ingroup appgroup --no-create-home appuser`，同样 `chown /data/tasks /app` 后 `USER appuser`。
- 镜像内进程以 `appuser`（非 root，alpine 分配的系统 uid）运行；任务脚本继承同一 uid，即使被容器逃逸面利用也无法获得 root。

**运行时层 capability 收敛**（本轮 SEC-07 落地，见根 `docker-compose.yml` 两个 executor 服务）：

```yaml
cap_drop: ['ALL']              # 移除全部 Linux capabilities——任务派发/执行/依赖安装均不需要特权操作
security_opt:
  - no-new-privileges:true     # 阻断 setuid/setgid 文件提权路径
```

- `cap_drop: ['ALL']` 从内核 capability 边界表清空全部能力（含 CHOWN/SETUID/NET_ADMIN 等），配合 non-root uid 形成双保险：即使容器内进程被提权利用，也无法获取任何 capability。
- `no-new-privileges:true` 通过内核 `NoNewPrivs` 标志使 `execve` 无法经 setuid 位或其他途径获得比父进程更多权限。
- admin-api/admin-web/nginx 等基础设施服务**未**默认加 `cap_drop`（nginx 需绑定 80 端口、admin-api 镜像当前以 root 启动 node），后续可单独评估；执行器作为最高风险面先行收敛。
- 回滚：若某任务确需特殊 capability（罕见），在受控的 compose override 中按能力白名单 `cap_add` 单项放开，不要整体恢复 `cap_drop` 缺省。

**任务沙箱 bwrap（DEEP-AUDIT D2-P1-1，2026-09-22；2026-10 修订为 opt-in）**：基础 `docker-compose.yml` 的 `executor-python` 默认 `TASK_SANDBOX` 为空——任务直接在容器内以 non-root + `cap_drop: ALL` + `no-new-privileges` + rlimit 运行。需要最强隔离时叠加 `docker-compose.secure.yml`：它设置 `TASK_SANDBOX=bwrap` 并放开 seccomp，让任务进程经 bubblewrap 用户命名空间（`--unshare-all --share-net`）+ 只读根文件系统 + PrivateTmp 隔离。镜像已内置 bubblewrap，但 bwrap 还依赖宿主内核 **unprivileged user namespaces**：容器内可先执行

```bash
docker compose -f docker-compose.yml -f docker-compose.secure.yml \
  exec executor-python bwrap --ro-bind / / --dev /dev --proc /proc \
  --unshare-all --share-net echo bwrap-ok
```

或确认 `kernel.unprivileged_userns_clone=1`、未被 seccomp/AppArmor 策略禁用。前提不满足时执行器 **fail-closed**：任务直接失败（`failureReason=sandbox_unavailable`，前端 runbook 有处置指引），绝不静默降级为无沙箱运行——此时不要启用 secure overlay，或先修宿主前提。

**为什么默认关闭**：2026-09 曾把基础 compose 硬编码为 `TASK_SANDBOX=bwrap`，但镜像不含 bwrap，且 `cap_drop: ALL` / `no-new-privileges` 与多数宿主 seccomp 不允许非特权 userns，导致默认部署里每个 Python 任务都失败（`sandbox_unavailable`）。默认直跑保证开箱可用；安全敏感部署请显式叠加 secure overlay 并完成上面的验证。

```bash
# 验证通过后再用 secure overlay 启动
docker compose -f docker-compose.yml -f docker-compose.secure.yml up -d
```

**真机验收清单**（留真机轮执行，本轮本机无 docker 环境未实测）：

1. `docker compose build executor-node executor-python` 成功；
2. `docker compose run --rm executor-node id` 输出 `uid=<非0> appuser`、`docker compose run --rm executor-python id` 同理；
3. 派发一个真实任务（script 执行 + 依赖安装），确认 `/data/tasks` 读写、回调上报均正常（非 root 下常见坑：工作目录属主、npm/pip 缓存目录 `HOME` 不可写——如遇 EACCES，在 Dockerfile 中补 `ENV HOME=/app` 或 `NPM_CONFIG_CACHE=/app/.npm` 级别的环境变量，不要回退 USER）。

### 任务内存上限的次序不变量：任务上限 < 容器上限（S4 §C1）

两个执行器都各自有 per-task 内存上限（`executor-python` 是 `TASK_MEMORY_LIMIT_MB` → RLIMIT_AS；`executor-node` 同名 → 任务进程树 RSS 看门狗），容器还有一道 `mem_limit`。**任务上限必须严格小于容器上限**：

- 次序正确时，先触发的是执行器**自己**的进程树杀 + 专属失败文案，只死一个任务，并且知道是谁超了。
- 倒挂（任务上限 ≥ 容器上限）时任务级上限**永远不会先触发**：内存涨到容器 cap 时接手的是**内核 cgroup OOM killer**，它按内核自己的规则挑受害者——可能是同容器里另一个任务的进程，甚至执行器自身。执行器只能事后说一句“SIGKILL 只能由外部发出”，**归因丢失 + 邻任务陪葬**。

默认 compose 的参数（改动请**成组**改，并在同一 diff 里复核）：

| compose | 容器 `mem_limit` | 任务 `TASK_MEMORY_LIMIT_MB` | 说明 |
|---|---|---|---|
| `docker-compose.yml`（基线） | `1G`（两个 executor） | `768` | 两个数是成对的，写在同一个服务块内 |
| `docker-compose.staging.yml` | `768m` | `512` | overlay 把容器减半，任务上限必须跟着降——否则「任务上限 = 容器上限」，与同文件 `NODE_OPTIONS` 的 `STAGING-HEAP` 事故同型 |

- 机械守卫：`node scripts/check-sandbox-limit-order.mjs`（自检 `--selftest`）。它从**真实配置来源**读两个数：容器侧 `mem_limit`（或 `deploy.resources.limits.memory`），任务侧服务块的 `TASK_MEMORY_LIMIT_MB`（缺省回落到两端代码里的默认常量），并对每个 overlay 按 compose 合并语义再判一次。它只判**次序反转**（≥，含 `0 = 不限`），不判具体数值漂移；数值无法静态判读时判**结构红**（判据瞎了），绝不静默放行——所以两个数都请写**字面量**：`${…}` 插值的默认值会被 `.env` 静默覆盖，守卫只看到一半真相，此时报绿就是假绿。
- `.env` 的 `TASK_MEMORY_LIMIT_MB` 对 **compose 容器无效**（两个 executor 的 environment 逐个声明、不挂 env_file），容器路径以 `docker-compose.yml` 的字面量为准；该键只对裸机/桌面形态生效。
- 本不变量**只**约束任务级上限，不含执行器自身占用（如 `executor-node` 的 `NODE_OPTIONS=--max-old-space-size`）：容器里「执行器自身峰值 + 任务峰值 < mem_limit」是更强的一条账本，本次未做机械校验（staging 已用 `STAGING-HEAP` 的思路单独特判）。


## 必填环境变量

首次部署先按[示例配置](../.env.example)准备根目录 `.env`。以下是根 Compose 的首启清单；下方长表还列出可选配置。不要提交 `.env`，也不要把展开后的 Compose 配置贴到工单里。

- **口令与签名**：分别生成 `JWT_SECRET`、`JWT_REFRESH_SECRET`（各至少 32 字符）、`EXECUTOR_SECRET`、`REDIS_PASSWORD`、`DB_PASSWORD`（各至少 16 字符）。默认同一数据库账号下，`POSTGRES_PASSWORD` 必须与 `DB_PASSWORD` 一致，`POSTGRES_USER` 与 `DB_USERNAME` 一致。
- **管理与存储**：设置强随机 `INITIAL_ADMIN_PASSWORD`、`REGISTRY_PASS` 和 `GRAFANA_ADMIN_PASSWORD`。生产必须另设 `SEC_SECRETS_KEY`（首次用 `openssl rand -hex 32` 生成并安全备份）。**升级时保留原密钥**，不能重新生成来解密旧数据。
- **访问来源**：`ADMIN_WEB_ORIGIN` 填实际 Web 来源，例如 `https://flow.example.com`；将其加入 `CORS_ALLOWED_ORIGINS`（优先）或 `CORS_ORIGINS`。仅本机试跑时才可显式设置 `ALLOW_LOOPBACK_CORS=true`。根 Compose 默认 `NODE_ENV=production`，`deploy.sh --env staging` 不会自动切换容器内的 `NODE_ENV`。
- **执行器**：单副本同栈可用示例中的 `EXECUTOR_PYTHON_PUBLIC_ADDRESS=executor-python:8001`、`EXECUTOR_NODE_PUBLIC_ADDRESS=executor-node:8002`，跨机或多副本请按实际可达地址分别配置。

`deploy.sh` 自动生成的配置不含全部必填值，尤其要补齐 `REGISTRY_PASS` 与 `SEC_SECRETS_KEY`。运行 `docker compose config --quiet` 可检查 Compose 解析和必填插值；这不验证应用口令强度、网络连通性或生产启动条件。

| 变量名 | 示例值 | 说明 |
|--------|--------|------|
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | 分别生成 | JWT 签名与刷新密钥，不要复用 |
| `JWT_EXPIRES_IN` | `15m` | Access JWT 有效期：默认 `15m`，启动期硬上限 **`24h`（`1d`）**（`parseJwtExpiresIn`），配置超限（如旧 `7d`）将拒绝启动 |
| `METRICS_SCRAPER_TOKEN` | 随机生成 | Prometheus 抓取 `/api/metrics` 的专用静态令牌（恒时比较，仅授予 `GET /api/metrics` 文本端点，不授予其他 JSON 接口）；启用 `--profile monitoring` 时必填并注入同源凭据 |
| `SOD_SELF_APPROVAL` | `enforce` | 职责分离自批阻断：`enforce`（默认，阻断申请人自批）或 `warn`（仅告警观测） |
| `AGENT_SUBAGENT_MAX_CONCURRENT` / `AGENT_SUBAGENT_TIMEOUT_MS` | `5` / `900000` | Agent 单会话并发子代理上限与超时毫秒数 |
| `EMPLOYEE_PROACTIVE_ENABLED` / `EMPLOYEE_PROACTIVE_WINDOW_HOURS` / `EMPLOYEE_PROACTIVE_MAX_PER_WINDOW` / `EMPLOYEE_PROACTIVE_URGENT_BYPASS` | `true` / `24` / `1` / `false` | 数字员工主动触达开关、频控窗口（小时）、每窗最大次数与紧急旁路开关 |
| `REDIS_SENTINEL_HOSTS` / `REDIS_SENTINEL_NAME` / `REDIS_CLUSTER_NODES` | 空 / `mymaster` / 空 | Redis 高可用拓扑配置（逗号分隔 `host:port`）；建连优先级 `REDIS_CLUSTER_NODES > REDIS_SENTINEL_HOSTS > REDIS_HOST/PORT` |
| `EXECUTOR_METRICS_AUTH` / `EXECUTOR_METRICS_TOKEN` | `required` / 空 | 双端执行器 `GET /metrics`（`acf_executor_*`）鉴权策略：默认 `required`（fail-closed）；`EXECUTOR_METRICS_TOKEN` 为最小权限专用抓取令牌，仅限 `/metrics` |
| `EXECUTOR_EGRESS_ALLOW_HOSTS` | 空 | 执行器出站主机/通配符白名单（逗号分隔，如 `api.github.com,*.npmjs.org`），供出站策略与 `/api/probe-egress` 使用 |
| `EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES` | 内置阈值 | 执行器产物收集与 `/api/telemetry/runtime` 最小可用磁盘保护阈值（字节） |
| `LOG_FORMAT` | `json`（Compose 执行器） | 执行器日志输出格式：Compose 默认 `${LOG_FORMAT:-json}`（单行 JSON 供 Promtail/Loki 提取）；裸机/桌面默认 `text`，可显式设 `text` 回退 |
| `DB_HOST` | `postgres` | PostgreSQL 主机名 |
| `DB_PORT` | `5432` | PostgreSQL 端口 |
| `DB_DATABASE` | `autoflow` | 数据库名称 |
| `DB_USERNAME` | `autoflow` | 数据库用户名 |
| `DB_PASSWORD` | 随机生成 | 数据库密码（必须修改） |
| `REDIS_HOST` | `redis` | Redis 主机名 |
| `REDIS_PORT` | `6379` | Redis 端口 |
| `REDIS_PASSWORD` | 随机生成 | Redis 密码（根 Compose 强制认证） |
| `PORT` | `3105` | admin-api 进程监听端口；根 Compose 的端口映射、反代和探针依赖默认值，不要单独修改 |
| `EXECUTOR_SECRET` | 随机生成 | 执行器认证密钥 |
| `AI_API_KEY` | `sk-...` | AI 服务 API Key（可选） |
| `AI_BASE_URL` | `https://api.openai.com/v1` | AI 服务端点（可选） |
| `THROTTLE_LIMIT` / `THROTTLE_TTL` | `60` / `60000` | admin-api 全局限流（次/窗口毫秒，默认 60/分钟）；压测前建议调高，见 `scripts/load-test.README.md` |
| `LOGIN_THROTTLE_LIMIT` | `20` | 登录接口限流（默认 20/分钟，生产建议 5） |
| `STALE_RECOVERY_RETRY_ENABLED` | `true` | stale sweep 兑现重试预算开关（`false` 恢复旧行为：只置 FAILED 不重试） |
| `EXECUTOR_ALLOW_PRIVATE_NETWORK` | `false` | SSRF 防护私网出站白名单开关（R05/ADR-029 契约口径）：**`true` 仅放行 RFC1918 `privateIPv4`（`10/8`、`172.16/12`、`192.168/16`）**；`loopback`（`127.0.0.1`/`::1`/`localhost`）、`cgnat`（`100.64/10`）、`link-local`/`metadataAddresses`、`restricted` 在**任何开关状态下恒拒**。内网执行器需设 `true`（compose 默认栈已内置）；同机部署不可用 `127.0.0.1`/`localhost`，必须改用宿主机 RFC1918 内网 IP 或容器网络地址（见 [UPGRADING.md §11](UPGRADING.md#11-执行器出站姿态r05-起破坏性)） |
| `EXECUTOR_MIN_VERSION` | （空） | 执行器最低版本门禁（EXE-VER-1）：点分数字 1~4 段（如 `1.3.0`），空=关闭零行为变化。开启后 register 的 version 低于下限被拒 403（报文含升级指引），未上报版本的存量执行器放行；heartbeat 响应回显 `minVersion`/`versionCompliant`，执行器侧打版本漂移告警日志（10 分钟节流） |
| `AI_ALLOW_PRIVATE_NETWORK` | `false` | AI 出站私网豁免（R66/ADR-033 契约口径）：`true` **仅放行 RFC1918 `privateIPv4`**（`10/8`、`172.16/12`、`192.168/16`）；`loopback`（`127.0.0.1`/`::1`/`localhost`）、`cgnat`（`100.64/10`）、`restricted` 及云元数据地址（`networkPolicy.metadataAddresses`，如阿里云 `100.100.100.200`，ADR-029）在**任何开关状态下恒拒**。自建内网 Ollama/vLLM 请监听宿主机内网 IP 或容器网络地址，勿指向 `localhost` |
| `EVENT_WEBHOOK_ALLOW_PRIVATE_NETWORK` | `false` | 事件订阅 webhook 私网豁免（R66/ADR-033）：订阅校验与派发复核共用；`true` **仅放行 RFC1918 `privateIPv4`**，`loopback`/`cgnat`/`restricted`/云元数据恒拒；生产建议 `false` |
| `NOTIF_ALLOW_PRIVATE_NETWORK` | `false` | 通知渠道私网豁免（R66/ADR-033）：企业微信/钉钉/Slack/飞书/自定义 webhook 五渠道共用；内网自建 RFC1918 网关需 `true`；`loopback`/`cgnat`/`restricted`/云元数据任何开关态恒拒；email 走 SMTP 不受影响 |
| `OIDC_ENABLED` | `false` | OIDC SSO 总开关（AUTH-04，ADR-014）：false 时 SSO 端点关闭、本地密码登录零变化；OIDC_* 其余键见 `.env.example` 与「OIDC SSO」段 |
| `OIDC_AUTO_PROVISION` | `false` | SSO JIT 自动建号开关：true 时未知 IdP 用户首登自动建 USER 账号；生产建议保持 false（管理员预建同名账号 → 首登绑定） |
| `OIDC_ALLOW_PRIVATE_NETWORK` | `false` | IdP 私网豁免（R66/ADR-033）：自建内网 RFC1918 Keycloak/Entra 网关需 `true`；`loopback`/`cgnat`/`restricted`/云元数据任何开关态恒拒 |
| `OIDC_GROUPS_CLAIM` | `groups` | 组声明名（R20）：组→角色映射的数据来源 |
| `OIDC_ADMIN_GROUPS` | （空） | 命中即授 ADMIN 的组清单（逗号分隔）；空=SSO 建号恒 USER；**仅在 JIT 建号时生效**，已绑定账号角色不受 IdP 组影响 |
| `EXECUTION_CALLBACK_SECRET` | - | 执行回调 token 的 HMAC 密钥（可选，≥16 字符；缺省回落 `EXECUTOR_SECRET`，两侧须同源） |
| `NPM_REGISTRY_TOKEN`（或 `NPM_REGISTRY_USER`/`NPM_REGISTRY_PASS`） | - | npm registry 服务账号/预签发 token（registry-npm 全量要求认证，不配置则 admin 的 npm 包列表为空） |
| `REGISTRY_UPLOAD_TIMEOUT_MS` | `60000` | registry 上传代理超时（毫秒，慢链路可调大） |
| `REQUIRE_TOKEN` | `true` | 执行器无 token 时拒绝 `/api/*` 请求（fail-closed，compose 已内置 `true`） |
| `DISK_CLEANUP_TTL_DAYS` | `7` | executor-python 工作目录 TTL 回收天数（配套 `DISK_CLEANUP_INTERVAL_SECONDS`/`DISK_CLEANUP_INITIAL_DELAY_SECONDS`） |
| `LOG_STORAGE_DRIVER` | `db` | 执行日志存储：`db` 或 `s3`（`s3` 需启用 rustfs profile 并配置 `LOG_STORAGE_*` 与 `RUSTFS_SECRET_KEY`；`LOG_STORAGE_ACCESS_KEY`/`SECRET_KEY` 留空时自动跟随 `RUSTFS_*`） |
| `LOG_STORAGE_ENDPOINT` | `rustfs:9000` | S3 兼容端点。服务端是 RustFS（Apache-2.0）；**客户端不变**，仍是 npm `minio` 包（通用 S3 SDK）。接云 S3/OSS 时改这里 + SSL/region |
| `RUSTFS_ACCESS_KEY` / `RUSTFS_SECRET_KEY` | `autoflow` / - | RustFS 凭证（`--profile rustfs`）。**secret 无默认值**，缺失则容器启动失败；`LOG_STORAGE_*` 未显式配置时按此派生 |
| `LOG_RETENTION_DAYS` | `7` | 执行器工作目录/日志 TTL 回收天数；**可配域 `[1, 30]`**，0/负数钳到 1，`>30` 钳到 30 并 warn（上限 30 与 admin 死信对账窗口同源，避免死信活得比查询窗口长）；旧表述「下限 1」漏了上限，配 31d/999d 不会真的延长保留期 |
| `TASK_EXECUTION_RETENTION_DAYS` | `90` | **`task_executions` 执行记录保留天数**（Q7 每日 02:00 cron，仅 cron Leader 执行）。⚠️ **硬删除且不可逆**：到期行连同其执行日志与 S3 日志对象一并回收，**没有归档表**——需要留存的历史必须在到期前自行导出。缺省 90 与硬编码时期行为一致；非法/零/负数一律回落 90（绝不让配错把 cutoff 推到未来而删空表）。调小=更早丢历史，调大=占更多磁盘 |
| `TASK_LOG_READ_SCOPE` / `TASK_LOG_READ_SCOPE_SUNSET` | `compat` / （空） | 执行日志读面归属口径（E-02 / D-33 / D-34）。`compat`（默认）= 保持既有开放读面（非 ADMIN 非属主也能读），但每次跨主体读取 +1 `autoflow_task_log_cross_subject_read_total{outcome="compat_allowed"}` 并打结构化 warn；`owner` = 仅 ADMIN / 任务属主 / 任务所属项目 editor 及以上可读，其余 403 `TASK_LOG_READ_FORBIDDEN`。`SUNSET` 是 compat 档的截止日期（ISO 日期/日期时间）：过期后启动 `logger.error` 提示切 owner + `autoflow_task_log_read_scope_sunset_expired=1`，只告警不阻断启动 |
| `SEC_SECRETS_KEY` | - | 任务级 secrets（tasks.secrets）落库加密密钥，32 字节 hex（`openssl rand -hex 32`）或 base64。生产留空会拒绝启动；非生产留空会告警并明文存储。配置后新写入的值加密（AES-256-GCM，`enc:v1:` 信封格式，明文/密文行可共存）。**必须备份原密钥**：丢失后旧密文无法解密，不要直接替换。它同时是 TTFV 匿名 install_id 的 HMAC 派生密钥；换 key 会使历史 install_id 失效，见[北极星/TTFV 生产启用 runbook](plan/north-star-enablement.md) §1.2/§5.2 |
| `ZIP_MAX_RATIO` | `100` | SEC-05 上传面 zip bomb 防护——解压比上限（中央目录声明的 uncompressed 总量 / compressed 总量），超出拒绝上传（400） |
| `ZIP_MAX_ENTRIES` | `10000` | SEC-05——zip 条目数上限，超出拒绝上传（400） |
| `ZIP_MAX_FILE_BYTES` | `536870912` | SEC-05——单文件解压后大小上限（字节，默认 512 MiB；2026-09-23 OOM 事故后由 1 GiB 下调），超出拒绝上传（400） |
| `ZIP_MAX_TOTAL_BYTES` | `1073741824` | SEC-05——全包声明解压总量上限（字节，默认 1 GiB；比率上限无法约束绝对膨胀；2026-09-23 由 2 GiB 下调），超出拒绝上传（400） |
| `ZIP_MAX_NESTING_DEPTH` | `1` | SEC-05——嵌套 zip 积极探测层数；更深层按其声明大小计入外层比率/总量（探测成本有界），执行器解压时按同规则再校验 |
| `ZIP_MAX_NESTED_INFLATE_BYTES` | `67108864` | SEC-05——单个嵌套 zip 成员解压进内存的上限（字节，默认 64 MiB）。嵌套成员是唯一「CD 声明大小→真实堆分配」路径，必须远小于 `ZIP_MAX_FILE_BYTES`；2026-09-23 OOM 事故根因，超出即拒绝上传（400，violation `nested_zip_too_large`） |
| `CLAMD_ENABLED` | `false` | SEC-05 可选 clamd（ClamAV 守护进程）病毒扫描钩子。**默认 false = 零影响**；`true` 时 application / executor-package 上传包流式 INSTREAM 送扫。**失败策略 = fail-closed**：扫描不可达/超时/异常一律拒绝上传（503），检出威胁 400（签名名仅入服务端日志）——未获 verdict 绝不放行（安全缺省） |
| `CLAMD_HOST` / `CLAMD_PORT` | `127.0.0.1` / `3310` | SEC-05——clamd TCP 地址（`CLAMD_ENABLED=true` 时必达，否则上传全拒） |
| `CLAMD_TIMEOUT_MS` | `10000` | SEC-05——单次扫描超时（毫秒），超时按 fail-closed 拒绝 |
| `OTEL_ENABLED` | `false` | OBS-01 OpenTelemetry 分布式追踪开关。**默认 false = 零开销零行为变化**（不生成 traceId、不带头、不落库、不加载 SDK）；`true` 时 traceId 贯穿落库（`task_executions.traceId`）+ W3C traceparent 头 dispatch 透传/回调回传，执行详情页展示追踪标识。R34 F3：`true` 且配 `OTEL_EXPORTER_OTLP_ENDPOINT` 时另经 OTLP/HTTP 外发 span（未配仅进程内日志） |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | 空 | R34 F3b：OTLP/HTTP collector 基址（自动补 `/v1/traces`）或完整 `/v1/traces` URL。**只有 `OTEL_ENABLED=true` 且此项非空才懒加载 OTel SDK 并外发**；空=仅进程内 `[trace]` 日志、零出站 |
| `OTEL_TRACES_SAMPLER` | `parentbased_always_on` | R34 F3b：`always_on` / `always_off` / `traceidratio` / `parentbased_always_on` / `parentbased_always_off` / `parentbased_traceidratio`（未知值回落默认） |
| `OTEL_TRACES_SAMPLER_ARG` | 空（比例默认 1） | R34 F3b：`traceidratio` / `parentbased_traceidratio` 的采样比例 0~1 |
| `OTEL_EXPORTER_OTLP_HEADERS` | 空 | R35：OTLP/HTTP 请求 header（W3C 形态 `key=value,key2=value2`；值可 percent-encode）。用于 collector 认证/租户标识；**值是秘密**——只透传给 exporter，绝不进日志/错误/健康输出。默认空 = R34 行为（无 header） |
| `OTEL_EXPORTER_OTLP_COMPRESSION` | 空（=none） | R35：导出压缩 `none` / `gzip`。未知值启动不失败：runtime 告警一句（不含原值）后按 none 处理 |
| `OTEL_EXPORTER_OTLP_TIMEOUT_MS` | 空（SDK 默认 10000） | R35：单次 OTLP 导出超时（毫秒）。非法/≤0 忽略并回落 SDK 默认 |
| `OTEL_SHUTDOWN_TIMEOUT_MS` | `5000` | R35：`OnModuleDestroy` 的 forceFlush / shutdown **各自**上限（毫秒）。collector 不可达时停机最多各等这么久，不会无限挂起 |
| `OTEL_EXPORTER_OTLP_CERTIFICATE` | 空 | R36：OTLP/HTTPS 自定义 CA 文件路径（PEM，UTF-8）→ https.Agent `ca`。不设 = Node 系统默认 CA 校验；**不提供跳过 TLS 验证的开关**。文件缺失/非法 → 告警（不含内容）并忽略，继续默认校验 |
| `OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE` / `OTEL_EXPORTER_OTLP_CLIENT_KEY` | 空 | R36：mTLS 客户端证书/私钥文件路径（PEM，UTF-8）→ https.Agent `cert`/`key`。**必须成对**；只配其一 → 告警并忽略两者（不启用半套 mTLS）；读失败/非法只告警不阻断启动 |
| `PYTHON_RUNTIME_VERSION_MIN` / `PYTHON_RUNTIME_VERSION_MAX` | `3.7` / `3.14` | Python 任务可声明的运行时版本区间（主.次，`^\d+\.\d+$`）。**admin-api（写面校验）与 executor-python（运行时）必须同源一致**，compose 已对两侧注入同一变量；非法值静默回退契约缺省，不会让写面 500。区间外声明 → 400。3.7 需离线预填（见「解释器缓存与私有化模式」段） |

### 内网部署 LLM / webhook 的最小 env 清单

默认所有出站都按公网姿态拦截非 public 地址；只有当模型端点或通知 webhook 落在内网时才需要放开对应开关。两类开关互不影响，按需开启：

- **内网/本机 LLM（OpenAI 兼容端点，含 Ollama/vLLM）**
  - `AI_ALLOW_PRIVATE_NETWORK=true`（仅当 provider `baseUrl` 指向 RFC1918 内网 IP：`10/8`、`172.16/12`、`192.168/16`）。
  - 端点须用**内网 IP 或容器网络地址**，不要指向 `127.0.0.1`/`localhost`——loopback 在任何开关态都恒拒。
  - 只连公网模型（如 DashScope、OpenAI）时保持 `false`，以缩小 SSRF 暴露面。
- **内网通知 webhook（企业微信/钉钉/Slack/飞书/自定义 webhook）**
  - `NOTIF_ALLOW_PRIVATE_NETWORK=true`（仅当渠道 webhook 指向 RFC1918 内网 IP）；SMTP 邮件走独立通道，不受此开关影响。
  - 只连公网 webhook 时保持 `false`。
- **恒拒例外（任何开关状态都不可达）**：云元数据地址 `169.254.169.254`、阿里云 `100.100.100.200` 等 link-local / metadata 段，以及 loopback、cgnat（`100.64/10`）、reserved 段。
- 启动期预检：控制面启动时会扫描运行期配置的 AI 路由与已保存通知渠道，若指向内网 RFC1918 地址但对应开关仍为 `false`，在启动日志打 **warn**（不阻断启动）；开关开启后该 warn 不再出现。

> 根 Compose 的 admin-api 通过 `env_file` 读取 `.env`，同名配置以服务的 `environment` 为准。执行器并不自动继承 admin-api 的环境变量；请逐个检查对应服务的 `environment`。
>
> **解释器缓存相关变量**（`UV_PYTHON_INSTALL_DIR` / `UV_PYTHON_INSTALL_MIRROR` / `INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS` / `INTERPRETER_SINGLE_VERSION_MB` / `INTERPRETER_TOTAL_GB` / `PYTHON_RUNTIME_VERSION_MIN` / `PYTHON_RUNTIME_VERSION_MAX` / `UV_BIN`）根 compose **已注入并带缺省值**（见 `docker-compose.yml` 两个执行器服务与 `admin-api` 服务），无需配置即可用；需要覆盖时在根 `.env` 设同名变量。执行器侧逐项说明见 `apps/executor-python/.env.example` 与 `apps/executor-node/.env.example`，完整说明见下方「解释器缓存与私有化模式」段。

## 一键部署（推荐，P0）

`deploy.sh` 提供 `docker` 与 `source` 两种模式。先完成[配置](#必填环境变量)，再从以下命令中**选择一条**。正式部署前可追加 `--dry-run` 预览步骤；预览不代表部署成功。

```bash
# Docker 模式（生产）——使用当前检出的代码重建镜像
./deploy.sh --mode docker --env production --build --i-know-its-production

# 源码模式（生产）——需 Linux、systemd 和 root
sudo ./deploy.sh --mode source --env production --i-know-its-production

# Docker 模式（试跑）——注意 --build：不给它就**不会重建镜像**
./deploy.sh --mode docker --env staging --build
```

> **镜像不会自动重建**（2026-10-27 审计轮 #7 修正）：docker 模式的 `--build` 是
> 显式动作。代码变了却没加 `--build` 时，`compose up` 仍会成功、清单仍会记下
> 新 commit、横幅仍报"部署完成"——而线上跑的是旧镜像（管理台还是旧前端、新接口
> 404），下一次 `rollback` 还会"回滚"到同一个版本。现在脚本会在清单 `gitCommit`
> 与当前 HEAD 不一致时**告警**（`--env production` 直接拒绝），确属配置类变更
> 可用 `--allow-stale-image` 显式放行，清单会记 `imageState`。

> **就绪检查默认从严**（同上）：`/api/health/ready` 不通过时部署**判失败**——
> 该端点会真的连 DB/Redis（连错库、Redis 口令轮换未同步、读副本配错都会 503），
> 而 `/live` 只证明进程活着。依赖抖动窗口内确需放行时用 `--allow-degraded`，
> 清单会记 `readiness=degraded`。

> **验证失败默认自动回滚**（S6-§6-2，2026-11-01）：健康门失败不再只是报错退出，
> 而是自动切回上一份**已知可用**的版本并复验一次，详见下文「回滚」一节的
> 「验证失败自动回滚」。一键关：`--no-auto-rollback` 或 `DEPLOY_AUTO_ROLLBACK=off`。

> 不带 `--mode` 时默认为 `docker`，不带 `--env` 时默认为 `development`。选项以 `./deploy.sh --help` 为准；生产实部署必须显式传入 `--i-know-its-production`。

### 部署形态：`--project` 与 `--overlay`（2026-10-31）

这两项解决「**部署报成功、线上却没变**」，两个坑都不会报错：

```bash
# 本机生产形态（中台只跑控制面，执行器是局域网里的 Windows 客户端）
./deploy.sh --mode docker --env production --build --i-know-its-production \
  --project acf \
  --overlay docker-compose.local.yml,docker-compose.no-executor.yml,docker-compose.frp.yml
```

**`--project`** —— compose 项目名。缺省值时 compose 用**仓库目录名小写**
（本仓 = `autocodeflow`），而生产实际是 `acf`。两者不符时 `deploy.sh` 会在旁边
**新建一整套 `autocodeflow-*` 容器**去抢 3105/8088/5432 端口，而不是替换
`acf-*`；旧容器继续跑旧代码，而验证探的是 `127.0.0.1:3105`（旧容器还在响应）
→ 报「部署完成 / 验证通过」。

**`--overlay`** —— 按序叠加在根 `docker-compose.yml` 之后的覆盖层（相对仓根，
逗号分隔）。只认根 compose 时，`compose up -d` 会把**本机 executor-node /
executor-python 容器**也起起来，与机房里的真实执行器抢同一个注册面。

| 覆盖层 | 作用 |
|---|---|
| `docker-compose.local.yml` | 宿主 80 被占 → admin-web 挪到 8088；admin-api 绑回环 |
| `docker-compose.no-executor.yml` | 两个执行器进 `on-host-executor` profile，默认不创建 |
| `docker-compose.frp.yml` | 公网入口（frpc 隧道） |

**子命令同样接受这两个参数**（`status` / `logs` / `restart` / `rollback` /
`health`）——它们探的是同一套栈，不带就看不到真实容器：

```bash
./deploy.sh status --project acf --overlay docker-compose.local.yml,docker-compose.no-executor.yml,docker-compose.frp.yml
```

校验：`--project` 只接受小写字母/数字/`_`/`-`（大写会被 compose 自行归一化，
反而对不上既有 `acf-*` 容器）；`--overlay` 的文件必须真实存在（typo 会明确报错，
不静默少叠一层）；两者在 `--mode source` 下**明确拒绝**（源码模式用 systemd，
不读 compose，静默忽略等于让人以为生效了）。

### 为什么生产端用源码模式

执行器**高频 fork 短命任务**，容器化的固定开销在这个场景下是复利的：

| 开销项 | Docker 模式 | 源码模式 |
|---|---|---|
| 网络 | 用户态 NAT/bridge，每包一次 netfilter | 直连 loopback |
| 文件 IO | overlayfs 双层（写放大） | 原生文件系统 |
| 冷启动 | 镜像层解压 | 磁盘直读（mmap） |
| 任务子进程 | 多一层容器隔离 | 直接 fork，解释器池可预热复用 |

**基础设施仍用容器**（PostgreSQL / Redis / 监控 / 备份）——它们低频、无 fork 风暴，
容器化的运维收益远大于那点开销。这是刻意的取舍：**性能敏感组件源码，其余容器**。

### 8 阶段流水线

两种模式共用以下阶段，依赖安装、构建、基础设施与进程托管方式不同：

```text
① 预检 Preflight    平台/版本/端口/磁盘（--skip-preflight 可跳过）
② 配置解析 Config   .env 缺失则自动生成 + 填充 openssl 随机密钥（含
                    INITIAL_ADMIN_PASSWORD，只打印一次）；非生产写
                    ALLOW_LOOPBACK_CORS=true，生产缺真实域名则 fail-fast；
                    --env production 检查长度、占位值与回环 CORS（不替代应用校验）
③ 依赖准备 Deps     源码模式：npm ci / uv venv（复用 Makefile 的 uv 优先策略）
④ 构建 Build        source 执行 npm run build；docker 按 --build 决定是否重建
⑤ 基础设施 Infra    docker 用根 Compose；source 按数据库配置决定是否启动 infra 栈
⑥ 迁移 Migration    迁移前**强制备份**（复用 scripts/pg-backup.sh；失败原因
                    落 logs/pg-backup-last-error.log，生产失败即中止）
⑦ 启动 Start  ★分叉  source=systemd + nginx / docker=compose up
⑧ 验证 Verify       指数退避轮询健康端点（替代旧的 sleep 30）；**失败默认自动
                    回滚**到上一份可用 manifest 并复验一次（见「回滚」一节）
```

### 运维子命令

```bash
./deploy.sh doctor            # 环境体检（部署前/排障）
./deploy.sh doctor --json     # 结构化输出（供中台 Agent 程序化消费）
./deploy.sh status            # 组件状态
./deploy.sh health            # 深度健康（含 DB/Redis 连通性）
./deploy.sh logs admin-api    # Docker 日志；源码部署用 journalctl -u acf-admin-api
./deploy.sh restart executor-node
./deploy.sh rollback          # 回滚代码到上一版本
```

`doctor` 的检查项：平台/Bash/Docker/Node/npm/Python 版本、端口占用（3105/80/8001/8002/5432/6379）、
磁盘、服务存活、DB+Redis 连通性、`.env` 必填项与 JWT 强度、**Node 堆上限 vs systemd `MemoryMax` 一致性**
（防 `docs/archive/incidents/incident-2026-09-23-admin-api-oom.md` 那类 OOM：堆上限高于 cgroup 上限时 systemd 会先杀进程）。

### 常用选项

| 选项 | 说明 |
|---|---|
| `--mode <source\|docker>` | 部署模式（默认 docker） |
| `--env <development\|staging\|production>` | 环境 |
| `--component <name,...>` | 只部署指定组件（滚动升级） |
| `--with <monitoring,backup>` | 启用附加 profile |
| `--dry-run` | 只打印将执行的步骤，**不改系统** |
| `--i-know-its-production` | 生产部署额外确认（防误操作） |
| `--no-auto-rollback` | 验证失败时**不**自动回滚（默认自动回滚，见「验证失败自动回滚」） |

### 源码模式的 systemd 布局

| 项 | 值 |
|---|---|
| 安装目录 | `/opt/autocodeflow` |
| 运行用户 | `acf`（系统用户，非 root） |
| 服务名 | `acf-admin-api` / `acf-executor-node` / `acf-executor-python` |
| 日志 | journald（`journalctl -u acf-admin-api`） |
| 退出 | `SIGTERM` + `TimeoutStopSec=60`（配合项目 R-08 的优雅退出） |
| 自愈 | `Restart=always` / `RestartSec=5` |

> `admin-web` 是静态产物，由 nginx 直接服务（无独立进程）；部署脚本会生成
> `/etc/nginx/conf.d/autocodeflow.conf`，其中 `/api/` 反代**已关闭 `proxy_buffering`**
> 并把读超时设为 300s（SSE/长轮询必需，见下方 BUG-17）。

### 回滚

```bash
./deploy.sh rollback
```

每次部署写入 `.deploy-manifest.json`（含 git commit / 组件 / 时间 / **已执行迁移
列表**——从 typeorm `migrations` 记录表尽力回填，查不到时为空数组），并保留上一份为
`.deploy-manifest.prev.json`。回滚**默认只回滚代码，不回滚迁移**——这与
`docs/rollback-semantics.md` 的既有语义一致（迁移单向，反向回滚会丢数据）。
需回滚迁移时脚本会提示人工执行 `npm run migration:revert`。

回滚会把仓库留在 **detached HEAD**：rollback 会记录原分支名（`.deploy-state/detached-from-branch`），
回滚结束时提示切回命令；下一次 `deploy.sh` 启动检测到 detached HEAD 会告警并
**基于该 commit 继续部署**（不自动切回分支——是否回到分支由 operator 决定）。

#### 验证失败自动回滚（S6-§6-2，2026-11-01）

健康门（`⑧ 验证`：admin-api 的 `/api/health/live` 与 `/api/health/ready`）失败时，
deploy.sh **默认自动回滚**，而不是像旧版那样只报错退出、把一个「新代码 + 未就绪」
的实例留在线上（人工路径已经出过一次「回滚走错 mode 报假成功」的事故）。

**会回滚的唯一情形**：验证阶段（`⑧`）的健康门失败。其它阶段（预检/依赖/构建/
基础设施/迁移/启动）失败**不触发**回滚——它们要么还没切换版本，要么需要人判断。

**不回滚的情形**：① 关掉了开关（见下）；② 没有可回滚的上一份记录（例如首次
部署就失败）；③ 上一份清单里的 `gitCommit` 在当前仓库**解析不出来**（无法
`git checkout`）——这三种情况一律如实报错并以非零码退出，绝不假装回滚过。

**回滚目标 = 上一份已知可用的版本**：

1. 本次失败尝试记进 `.deploy-manifest.failed.json`（失败 commit / 回滚目标 /
   开关状态 / 时间）——它是**证物**，不是回滚的输入；
2. `.deploy-manifest.json` 是最后一次**部署成功**的版本（验证失败时还没被
   覆盖写），失败分支先把它提升为 `.deploy-manifest.prev.json` 再交给
   `cmd_rollback` —— 因此只会退**一版**；这一点与旧的手工 `rollback` 语义一致，
   只是把「轮转」从成功路径提前到了失败路径；
3. 用**同一次运行的 mode** 调 rollback（docker 部署就走 docker、source 走
   source，不串味）；
4. 回滚后**再验一次** health，并把结论写成可复制的输出：通过 → `回滚后
   health=ok`；不通过 → `回滚后仍失败`（**不会**被渲染成「已回滚，成功」）；
5. 无论回滚是否成功，部署都以**非零码退出**：回滚成功也代表这次发布失败了。

```bash
# 默认行为（自动回滚 on）
./deploy.sh --mode docker --env production --build --i-know-its-production

# 一键关（单次）：保持旧行为——只报错退出，不回滚；失败清单仍会写入
./deploy.sh --no-auto-rollback --mode docker --env production --build --i-know-its-production

# 一键关（环境变量，便于 CI/整机全局关闭；取值 off|false|0|no，大小写不敏感）
DEPLOY_AUTO_ROLLBACK=off ./deploy.sh --mode docker --env production --build --i-know-its-production
```

**回退这一特性**：加 `--no-auto-rollback`（或上面那个环境变量）即可，零迁移、
零配置变更，行为立即回到旧版。

**明确不做**：不自动回滚数据库迁移——迁移单向、反向会丢数据，语义见
`docs/rollback-semantics.md`；需要时仍按脚本提示人工执行 `npm run migration:revert`。

留证物：`.deploy-manifest.failed.json`（失败版本 / 回滚目标 / 开关状态）与日志。
自检：`bash scripts/deploy-rollback.selftest.sh`（假 `curl` 注入「live 通过、ready
失败」，断言退出码非 0、失败清单存在、回滚后清单指回回滚目标、输出含
`回滚后 health=ok` 或 `回滚后仍失败`；关掉开关后 HEAD 不被改动）。

### 自检

```bash
npm run test:deploy-script     # 或 make selftest-deploy
bash scripts/deploy-rollback.selftest.sh   # 验证失败自动回滚链（S6-§6-2，假 curl 离线跑）
```

87 项纯逻辑回归（参数校验/封闭枚举/JSON 契约/生产防护/部署形态/dry-run 安全性），
**不改系统、不起服务、不写 .env**；自动回滚自检另有 37 项（同样离线、不碰真网络/
真 systemd/真容器，用假 `curl` 注入「live 通过、ready 失败」）。

## 快速部署（5 步，Docker 模式手动路线）

以下以全新安装、根 Compose、默认端口为例。手工操作不会自动备份或回滚。**每一步成功后再继续**，已有实例请看[升级指南](#升级指南)。

### 第 1 步：克隆仓库

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
```

### 第 2 步：配置环境变量

```bash
test -e .env || (umask 077 && cp .env.example .env)
# 按上方「必填环境变量」填写，保留已有配置
nano .env
docker compose config --quiet
```

### 第 3 步：执行数据库迁移（必须先于服务启动）

> **顺序硬约束**：数据库迁移必须**先于**新版本服务代码启动/发布完成。凡「加列即写」
> 类迁移（如 0206 `agent_sessions.reviewKey`、0207 `sops.convertKey`），新服务
> 代码在 INSERT 时就会带上新列；若先起新服务、后跑迁移，迁移窗口内的写入会撞
> `42703 undefined column`（列尚未创建）。列可空只解决存量行回填，**不豁免**这条
> 顺序约束。旧服务不写新列，因此「旧服务在跑 + 迁移先行」是安全窗口；反向的
> 「新服务在跑 + 迁移未跑」必然踩坑。`deploy.sh` 已按此顺序实现（备份 → 迁移 →
> 启动 → 健康门，见 `deploy.sh` 的 `main`），手工
> 部署必须对齐同一顺序。该约束覆盖所有「加列即写」迁移，不逐条列出。

> 容器镜像无 ts-node，必须用 `:prod` 入口（`node dist/migration-lock-cli.js`）；
> 不带 `:prod` 的 npm script 依赖 ts-node（devDependencies），容器内必然
> `ts-node: not found`。下同。

```bash
# 先构建目标镜像，避免复用旧版迁移；只启动数据库和 Redis
docker compose build && docker compose up -d --wait postgres redis

# run --rm 在「全新部署（admin-api 尚未运行）」与「存量升级」两种场景都可用，
# 与 deploy.sh 的迁移步骤同形；exec 仅适用于 admin-api 已在运行且用的是目标镜像。
docker compose run --rm -T admin-api npm run migration:run:prod
```

### 第 4 步：启动所有服务

```bash
docker compose up -d
```

### 第 5 步：验证服务状态

```bash
docker compose ps
curl -fsS http://127.0.0.1:3105/api/health/ready
curl -fsS http://127.0.0.1/health
```

等待服务启动，确认 API 返回 HTTP 200、`data.status` 为 `ready`，Web 的 `/health` 返回 200。再从实际入口登录，确认目标执行器在线，并触发一个低风险测试任务，检查成功状态与日志。探针通过不等于任务已能执行。失败时见[运维手册](operations.md#查看服务状态)。

## 服务访问地址

| 服务 | 地址 | 说明 |
|------|------|------|
| Admin Web | http://localhost:80 | 管理后台界面 |
| Admin API | http://localhost:3105 | REST API 接口 |
| API 文档 | `/api/docs` | 仅非生产环境提供 Swagger UI；生产环境请查 [API 参考](api-reference.md) |
| Executor Python | http://localhost:8001 | Python 执行器 |
| Executor Node | http://localhost:8002 | Node.js 执行器 |

默认管理员账号：`admin` / 密码由环境变量 `INITIAL_ADMIN_PASSWORD` 决定（首次登录后请立即修改密码）

Admin Web 容器内置 Nginx 是所有 `/api` 请求的统一入口，三条代理语义需要了解：`/api/` 前缀 location 使用**不带 URI** 的 `proxy_pass`，原样保留 `/api` 前缀（与 admin-api 的 `setGlobalPrefix("api")` 对齐，误写成尾斜杠形式会剥离前缀导致全量 404）；`client_max_body_size 510m` 为上传体积预留——执行器包最大 500MB、应用包 200MB、PyPI 代理包 50MB，nginx 默认 1m 会让大包上传直接 413；执行日志 SSE 流（`/api/tasks/<id>/executions/<execId>/logs/stream`）有专有正则 location（`proxy_read_timeout 1h`、`proxy_buffering off`），避免被通用 `/api/` 的 60s 读超时掐断，也不受上传体积语义影响。两份配置 `apps/admin-web/nginx.conf` 与 `infra/nginx/default.conf` 需保持同步。

### `/uploads/` 必须单独代理（APP-002 生产故障）

**`/uploads` 不在 `/api` 前缀下**：admin-api 的 `app.use("/uploads", …)` 注册在 `setGlobalPrefix("api")` **之前**（`main.ts`），故应用包下载路径是 `/uploads/packages/<file>.zip`（`docs/api-reference.md` 亦如此记载）。若反代只配了 `/api/`，该请求会落进 SPA 回退 `location / { try_files $uri $uri/ /index.html; }` → 磁盘上无此文件 → 回退成 `/index.html` → **HTTP 200 + HTML**。执行器把这段 HTML 当 zip 落盘，zip-guard 解析中央目录时找不到 EOCD 签名，报：

```text
Unsafe package rejected by zip-guard [unparseable]
```

这个形态**极难定位**：错误信息指向执行器、根因在代理层；状态码是 **200** 而非 404，任何"看状态码"的排查都会认为下载成功；且只有 `packageUrl` 渠道受影响，`gitRepo` 渠道完全正常，表现为"部分应用能部署、部分不能"。

**自建反代（宝塔/Nginx 手配）必须加**（注意三个细节）：

```nginx
location ^~ /uploads/ {
    client_max_body_size 510m;
    proxy_pass http://127.0.0.1:3105;   # ① 不带 URI——带尾斜杠会剥掉 /uploads 前缀
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 300s;
    proxy_connect_timeout 10s;
}
```

① `proxy_pass` **不得带 URI**（`http://host:3105/;` 会重写路径 → 404）。
② **不得**用 `alias`/`root` 直接指向 `uploads` 目录——该目录的下载鉴权（JWT 或执行器共享 token）由 admin-api 的 `uploadAuth` 中间件强制，绕过它等于把应用包源码重新公开（ARCH-002 专门修掉的破坏性变更）。
③ `^~` 不可省——普通前缀 location 命中后仍会检查正则 location，`/uploads` 下的 `.js`/`.png` 等会被静态资产正则抢走。

**验证**（zip 魔数是 `PK`，HTML 开头是 `<!`）：

```bash
curl -s  -H "Authorization: Bearer $EXECUTOR_TOKEN" \
  https://<域名>/uploads/packages/<已上传文件名>.zip | head -c 2   # 期望 PK
curl -sI -H "Authorization: Bearer $EXECUTOR_TOKEN" \
  https://<域名>/uploads/packages/<已上传文件名>.zip | grep -i content-type  # 不得是 text/html
```

回归闸：`apps/admin-api/src/common/__tests__/uploads-proxy-consistency.spec.ts` 断言两份仓库内配置都有 `location ^~ /uploads/`（反证：删掉即转红）。

### 应用部署的 release 目录与 Windows 注意事项（APP-002 后续）

执行器把应用发布到 `<workDir>/apps/<appId>/releases/<version>-<deploymentId>/`，并用 `current` 软链（**Windows 上是 junction**）指向当前生效的 release。两个与平台相关的坑：

**① Windows 上 junction 不能被 rename 覆盖。** "把新 junction 改名到已存在的 junction 上"抛 `EPERM`，而 POSIX 上覆盖目录符号链接是合法的。所以升级路径必须先 `unlink` 旧链接再 `rename`（`unlink` 对 junction **不穿透**，只删链接、目标目录与内容完好）。表现为：

```text
EPERM: operation not permitted, rename
'...\tasks\apps\<appId>\current.next-<pid>-<ts>' -> '...\tasks\apps\<appId>\current'
```

典型特征是**首次部署成功、之后每次升级都失败**（首次 `current` 尚不存在，rename 无冲突）。

**② 同 `(version, deploymentId)` 重复部署会命中同一个 release 目录。** 若不处理，`removePathIfExists(finalReleaseDir)` 会删掉 `current` 正在指向的**活目录**，磁盘上无法保留历史版本；最严重的是失败回滚 `restoreCurrentRelease` 会把 `current` 指回一个刚被删除的目录 → 应用彻底不可用。执行器现用 `resolveReleasePaths` 在目标已存在时改用带唯一后缀的新目录规避。

**③ `runMode` 三档的真实语义**（此前 UI 无任何说明，且"单次"与"常驻"实现上等价）：

| 模式 | 行为 |
| --- | --- |
| `once` 单次执行 | 启动进程；退出后不重启（退出码 0 记 stopped，非 0 记 failed） |
| `daemon` 常驻进程 | 启动进程；**异常退出自动重启**（1s 起指数退避至 60s，连续 10 次后放弃并记 failed）。退出码 0 视为主动结束，不重启 |
| `scheduled` 定时任务 | **只下发代码，不启动进程**——由「任务调度」里的任务触发运行 |

`daemon` 的重启由 `daemonSpecs` 登记驱动：`stop`/`app-uninstall`/`upgrade` 通过摘除登记阻止复活（这是"该不该继续跑"的唯一权威——进程退出处理器里 `runningApps` 已删除，用它判定会让重启永不发生）。执行器自身停机时不重启，避免拉起孤儿进程。

回归闸：`apps/executor-node/src/routes/deploy-fs.spec.ts` 用**真实文件系统**构造 junction 断言上述行为（反证：删掉 `EPERM` 处理 → 3 条用例转红；让 `resolveReleasePaths` 不换目录 → 3 条转红）。`deploy-restart.spec.ts` 覆盖重启决策矩阵。注意 `deploy.spec.ts` 把 `fs`/`child_process` 全 mock 了，平台语义在那种测试里**根本不存在**——这正是这两类缺陷能上线的直接原因。

### 反代 SSE/长流验证（部署前必跑，BUG-17）

SSE 能否存活**完全取决于代理层**（缓冲、读取超时、连接复用），应用侧单测覆盖不到。
用真实 nginx 跑一遍代理层门禁：

```bash
npm run test:nginx-sse                                    # 默认 180s soak + 500 并发长流档
NGINX_SOAK_SECONDS=86400 npm run test:nginx-sse           # 24h 长流（发布门禁/大版本上线前）
NGINX_SSE_CONNS=0 npm run test:nginx-sse                  # 跳过 500 并发档（快速冒烟）
```

脚本用 `infra/nginx/default.conf` **原件**（仅替换上游地址与监听端口）起真实 nginx
容器，并自带**探针执行器**（接受派发但不回报结果 + 周期心跳）把执行稳定维持在
RUNNING，从而让"专用 SSE 位置的长流"有真实载体。断言 **24 项**，重点：

- 流式语义：`text/event-stream` + 无 `Content-Length`（chunked）+ **首帧不迟滞**（缓冲开启时首帧会被攒到 buffer 满才下发，正是"日志不实时"的根因）；
- 长流存活：专用位置日志流持续不断连（该位置 `proxy_read_timeout 1h`；通用位置仅 60s，soak 超过 60s 不断连即为专用位置生效的证据）、保活帧间隔 ≤ 45s；
- 事件穿透：executor 回调 → 终态 winner → 领域事件 → `executions/stream` 帧经 nginx 到达订阅方，且日志流在终态后正常收尾；
- 并发长流：**500 条并发 SSE 经 nginx**（`NGINX_SSE_CONNS`，默认 500，0 跳过）建连率/存活率/保活帧均 ≥99%、RSS 涨幅受控、批量断流后槽位回收干净；三条代表性 SSE 并存互不干扰、长流期间普通请求延迟 < 5s。

> 本机实测（2026-09-12）：默认档 **24/24 通过**（含 500 并发长流：1.04s 建连、
> 35s 后 500/500 存活且有帧、RSS +14MB）；`NGINX_SOAK_SECONDS=100` 长稳档 19/19。
> 24h 档建议在目标环境（含真实执行器）跑一次，作为上线前门禁。
>
> **两个必读细节**（实测踩过）：
> ① 并发长流的 hold 必须 > `EXECUTIONS_STREAM_IDLE_PING_MS`（默认 30s）——事件流
> 无初始快照，短于该值会出现「一半连接零帧」的假象；
> ② 并发数受 nginx `worker_connections` 与上游连接数共同约束（500 条客户端 + 500
> 条 upstream ≈ 1000 连接）。默认镜像 `worker_connections 1024` 在 500 档可通过，
> **更高并发（>1000 长连接）需显式调大 `worker_connections`/`worker_processes`**，
> 否则表现为连接被拒而非应用报错。

### sourcemap 排障取用与 `.map` 不可下载（F5）

**结论先说**：部署形态里**没有任何一条路径能通过 HTTP 取到 `.map`**——镜像里没有这些文件，nginx 也把它们一律判 404。线上故障要还原堆栈，从**构建产物**（CI artifact 或本地 `npm run build`）里取，而不是从线上站点拉。

背景：`apps/admin-web/vite.config.ts` 刻意保留 `sourcemap: 'hidden'`（产出 `.map` 但不往 bundle 里注入 `sourceMappingURL`，浏览器不会自动加载，专供排障）。代价是 `dist` 里会多出近 200 个 `.map`、合计约 26 MB（占 `dist` 的七成；实测 2026-12-01 本地产物：197 个 / 26.66 MiB / dist 37.53 MiB），而 `.map` 内容是**逐行可读的 TypeScript 源码**。此前它们被 `Dockerfile` 的 `COPY --from=builder /app/dist …` 一并打进镜像，且 nginx 的静态资产正则扩展名清单不含 `map`，于是 `/assets/index-<hash>.js.map` 落到 SPA 回退 `location / { try_files … }`，磁盘有文件即 **200** ⇒ 源码可被直接下载。

现在有**两层**，任一层单独生效都够：

| 层 | 位置 | 作用 |
|---|---|---|
| 镜像层 | `apps/admin-web/Dockerfile`：`RUN find /usr/share/nginx/html -name '*.map' -type f -delete` | 镜像内不再有 `.map`（同时也省掉约 26 MB 镜像体积） |
| 代理层 | `apps/admin-web/nginx.conf`：`location ~ \.map$ { return 404; }` | 任何路径以 `.map` 结尾直接 404，防误挂 `dist`、防手工 `docker cp` 进运行中的容器 |

> 代理层那条 location **必须写在静态资产正则之前**。nginx 的正则 location 在同一个「正则层」里按**配置出现顺序**逐个尝试、第一个匹配即胜出（不是"更具体者优先"）；一旦它被排到静态资产正则后面、而有人把 `map` 加进了那份扩展名清单，`.map` 会先被正则抢走并 `try_files $uri` 命中 → 200，防护变成死代码。`apps/admin-web/nginx.conf` 里该块带完整注释说明这条顺序约束。

**验证（两条都要过）**：

```bash
# ① 线上/容器入口：任意 .map 都必须 404（把 hash 换成实际资产名）
curl -sS -o /dev/null -w '%{http_code}\n' \
  http://<域名或宿主机>/assets/index-<hash>.js.map          # 期望 404

# ② 镜像内不再有 map（期望输出 0）
docker compose run --rm --entrypoint sh admin-web \
  -c "find /usr/share/nginx/html -name '*.map' | wc -l"
```

**排障取用**（拿到 `.map` 后本地还原堆栈 / 上传到错误追踪平台）：

```bash
# 路线 A（最快）：本地或构建机全量构建。产物在 dist 里，镜像外不受上面两层影响
cd apps/admin-web && npm run build
ls dist/assets/*.map | wc -l                  # 与 .js chunk 数量同量级（实测 197）

# 路线 B：CI artifact。本仓 admin-web-build / admin-web-lighthouse job 会执行
# 全量 `npm run build`，但**当前没有把 dist 归档成 artifact 的步骤**——需要
# 长期留存 sourcemap 时，在该 job 的 build 之后补一段（.github/** 不在本节
# 改动面，按需自行添加，artifact 名与 retention 按团队口径定）：
```

```yaml
      - name: Upload admin-web sourcemaps
        if: always()
        uses: actions/upload-artifact@<固定到 commit sha 的版本>
        with:
          name: admin-web-sourcemaps-${{ github.sha }}
          path: apps/admin-web/dist/assets/*.map
          retention-days: 30
```

```bash
# 从 artifact 取回后按资产 URL 前缀上传到错误追踪平台（sentry-cli 为例，
# 不是本仓依赖，用容器或全局安装；<...> 全部替换为实际值）
sentry-cli sourcemaps upload \
  --url-prefix '~/assets' \
  --release '<release>' --dist '<dist>' \
  apps/admin-web/dist/assets

# 本地手工还原某一帧（不走平台）：页面里 .js 的相对位置 + 该 .js 同名 .map
node -e "const fs=require('fs');console.log(fs.readFileSync('apps/admin-web/dist/assets/index-<hash>.js.map','utf8').slice(0,200))"
```

> 为什么不再"线上直接拉"：`sourcemap: 'hidden'` 的语义本来就是"产出但不公开"，靠 nginx 的路径策略来保护是拿配置当权限用——任何一次反代改写、任何一次把 `dist` 挂到别的 server 块都会重新泄漏。改成"线上根本没有文件"，这条路径就不再依赖配置正确性。代价是排障必须走构建产物：**发版时把 `.map` 一起归档**（路线 B）比事后重建更重要——`.js` 的 contenthash 只有本次构建那一份，重建出的 hash 不同，旧线上堆栈对不上新 map。

## 裸机执行器安装（artifact 通道，第八轮 N24 根治）

compose 栈之外的目标机（裸机/虚机）可用一键脚本安装 executor-node，安装
代码经 admin-api 承载的 **真 artifact 通道** 下发（不再要求目标机有项目
checkout）：

1. **生成 artifact**（在有仓库 checkout 的构建机上）：

```bash
bash scripts/bundle-executor-artifact.sh
# 产物: <repo>/artifacts/executor-node.tar.gz（dist + package.json + 生产 node_modules）
```

2. **放到 admin-api 可读位置**（`EXECUTOR_ARTIFACT_DIR`，默认进程 `<cwd>/artifacts`）：

```bash
# 裸机 admin-api（cwd=apps/admin-api）：脚本默认输出改指或直接拷贝
cp artifacts/executor-node.tar.gz apps/admin-api/artifacts/
# docker 部署：compose 为 admin-api 增加卷 + 环境变量，例如
#   volumes: - ./artifacts:/app/artifacts:ro
#   environment: EXECUTOR_ARTIFACT_DIR=/app/artifacts
```

3. **目标机安装**（管理后台「执行器 → 安装命令」即 `GET /api/executors/install-cmd` 生成同款命令）：

```bash
curl -fsSL 'http://<admin>:3105/api/executors/install.sh' \
  | bash -s -- --api-url 'http://<admin>:3105' --secret '<EXECUTOR_SECRET>'
```

鉴权姿态：artifact 端点 `@Public` + 执行器共享 token，**仅接受
`Authorization: Bearer <EXECUTOR_SECRET>` 请求头**（`scripts/install.sh` 即
此形态），token 即 `--secret` 传入值，缺失/无效或未配置共享 token 时
fail-closed 401；artifact 未生成时 404。查询串形态（`?token=`）SEC-2 起默认
关闭——它会把机队共享令牌写进 nginx/ALB access log、shell history、`ps` 与
Referer。确需过渡用查询串的旧调用方，临时置
`EXECUTOR_ARTIFACT_QUERY_TOKEN_COMPAT=true`（默认 false，每次命中打一条 warn
日志；仓库内已无 `?token=` 消费者，故默认关不打断任何仓库内链路）。脚本在
下载失败时回退本地 checkout 复制（开发场景），两者皆无
则明确报错退出。可选参数：`--name --port --runtime --work-dir --install-dir`。

## 常用运维命令

### 查看日志

```bash
# 查看所有服务日志
docker compose logs -f

# 查看单个服务日志
docker compose logs -f admin-api
docker compose logs -f executor-python
```

### 服务管理

```bash
# 重启单个服务
docker compose restart admin-api

# 停止所有服务（保留数据）
docker compose stop

# 停止并删除容器（保留数据卷）
docker compose down

# 强制重新构建镜像
docker compose build --no-cache
docker compose up -d

# ARM64 / Apple Silicon 部署前核对 multi-arch manifest（发布镜像模式）
docker buildx imagetools inspect <image>:<tag>
docker compose pull && docker compose up -d
```

CI 的 `docker-multiarch-build` job 只构建不推送，覆盖 `admin-api`、`executor-node`、
`executor-python` 的 `linux/amd64,linux/arm64` 构建可达性；生产发布镜像接入后，应在
发布闸保留 manifest inspect 与 ARM64 冒烟。

> **本机核验记录（DSK-05，2026-09-11）**：安装 buildx 0.17.1 + QEMU binfmt（qemu-aarch64），
> 建 `docker-container` builder（`--platform linux/amd64,linux/arm64`）后，三镜像
> `docker buildx build --platform linux/amd64,linux/arm64` 全部构建通过（CI
> `docker-multiarch-build` 同款形态：不 push 不 load，结果留 buildkit 缓存）。
> 细节：Dockerfile 全 alpine/slim 无 native 编译依赖（node:24-alpine ×2 +
> python:3.12-slim + uv 0.8.17），arm64 构建无交叉编译载荷；非 root
> `adduser/APP_USER` 与 `uv venv --no-project` 探针两条 arm64 路径均已实际执行。

### 数据库操作

```bash
# 连接数据库
docker compose exec postgres psql -U autoflow -d autoflow

# 备份数据库
docker compose exec postgres pg_dump -U autoflow autoflow > backup_$(date +%Y%m%d).sql

# 恢复数据库
docker compose exec -T postgres psql -U autoflow autoflow < backup.sql
```

> **SEC-02 备份安全注记**：配置 `SEC_SECRETS_KEY` 后，DB 备份中的 `tasks.secrets`
> 为 AES-256-GCM 密文（`enc:v1:` 信封），备份文件泄露不再直接泄密——但**密钥与
> 备份必须分开保管**（密钥入密钥管理系统，不入同一备份介质），否则攻击者可解密。
> 未配置 key 的部署中 secrets 为明文，备份即明文，生产环境务必配置。

### 上传面 zip bomb 防护与病毒扫描（SEC-05）

上传纵深分两层，独立生效：

**第 1 层（admin-api 上传口）**：`POST /applications/upload` 与
`POST /executor-packages` 在包落库/对外可见前，对 zip 家族（.zip/.whl，含
PEP 427 wheel）做零依赖的中央目录结构解析，按上表 `ZIP_MAX_*` 阈值校验
解压比/条目数/单文件与总量上限，超限返回 400（`Package rejected by
zip-bomb guard (<violation>)`），具体规则命中记服务端 warn 日志。结构
损坏（截断、中央目录尺寸被篡改、zip64 哨兵）同样拒绝——无法核验的包不
入库。gzip 流（.tar.gz/.tgz）无中央目录，由 500 MB multer 上限 + 第 2 层
防护覆盖。嵌套 zip 积极探测 1 层（`ZIP_MAX_NESTING_DEPTH` 可调），更深层
按声明大小计入外层总量/比率，探测成本有界。

**第 2 层（executor-node 解压口）**：应用包部署（`/deploy`，zip 路径）在
下载落盘后、Expand-Archive/unzip 执行前，先过同规则的 zip-guard（声明
尺寸校验，拒绝在真实磁盘字节产生之前），再过既有的 S6 路径穿越校验
（`assertSafeZipEntries`，两闸独立）。被拒包标记部署失败并回传原因，
临时目录自动清理。

**可选 clamd 病毒扫描（默认关闭）**：`CLAMD_ENABLED=true` 时上传包流式
INSTREAM 送 ClamAV 守护进程（docker 部署建议 `clamav/clamd` 镜像 + 内网
端口 3310）。**失败策略 = fail-closed**（安全缺省，有意决策）：扫描服务
不可达/超时/异常响应一律拒绝上传（503 `antivirus scan is unavailable`），
检出威胁 400（签名名仅入服务端日志，如 EICAR 测试串
`EICAR-STANDARD-ANTIVIRUS-TEST-FILE`）。开启前请确认 clamd 可达，否则
上传通道整体拒绝。可用性优先于严格扫描的部署保持默认 `false` 即可。

### 读写分离与只读副本（可选，ARCH-24，默认关闭）

`DB_READ_REPLICA_URL`（可选，默认空 = **关闭**）为 admin-api 配置一个 PostgreSQL 只读副本连接串。未配置时 TypeORM 使用既有的单连接形态，行为与本节引入前**完全一致**；配置后 TypeORM 改用内建 replication 形态（`{ replication: { master, slaves } }`），**无需改动任何业务查询代码**——读写路由是驱动内建行为：

- **走 slaves（副本）**：SELECT 读面——repository `find*` / `findOne*`、query builder `getMany/getManyAndCount/getRawMany` 等（TypeORM 0.3 的 `SelectQueryBuilder` 以 `defaultReplicationModeForReads()`（默认 `"slave"`）取连接）。
- **恒走 master（主库）**：`save/update/delete/insert`、事务（`dataSource.transaction`）、迁移（`migrationsRun` → `MigrationExecutor` 以默认 master 模式取连接，**迁移永远写主库**）、事务内的 `SELECT ... FOR UPDATE`。
- master/slaves 连接池共享同一 `extra` 池参数（`DB_POOL_SIZE` 等）；slave 凭据支持 `postgres://user:pass@host:port/db` 连接串（密码/SSL 参数经 URL 传递）。

**何时值得开**：列表/聚合读压力成为主库瓶颈（大量执行日志查询、任务列表翻页）且已有（或计划建）热备副本时。单机或读写压力不大时**不建议开**——复制延迟带来的可见性代价通常大于收益（见下）。

**如何配**：

```bash
# .env（admin-api 侧）
DB_READ_REPLICA_URL=postgres://readonly@<replica-host>:5432/autocodeflow
# 云 RDS：直接填 read replica endpoint；自建 PG：配置流复制后填备库地址
# 本地联调（演示形态，不真正同步数据）：
docker compose --profile replica up -d postgres-replica
```

**注意点**：

1. **复制延迟与「创建后立即列表可见」**：异步流复制下，写入 master 后副本存在毫秒~秒级滞后。触发任务/创建应用后立即刷新列表，可能在副本上读不到刚写入的行。若业务要求强一致读，保持该配置关闭（默认）；或开启后把关键列表读改走主库（需代码介入，本实现未做）。
2. **调度主链的结论——会走 slaves**：本实现是纯配置面，TypeORM 内建路由对所有 `find*`/`getMany` 生效，**scheduler 的轮询读（`taskRepo.find`/`execRepo.find` 等调度决策输入）同样会走副本**。调度写回（claim/状态机条件 UPDATE、入队）走 master 且多在事务内，正确性不受影响；但「刚落库的执行被下一轮 sweep 读到」存在副本滞后窗口。stale sweep 的条件 UPDATE 以 `WHERE status='PENDING'`（乐观条件）在 master 上执行，读到旧数据最多延迟一轮 sweep，不会覆盖新状态。延迟敏感场景建议将 `DB_READ_REPLICA_URL` 留空（保持默认关闭）。
3. **副本必须是真只读/流复制形态**：云 RDS read replica 天然满足；自建用 `standby.signal` + `primary_conninfo`。compose 的 `postgres-replica`（`--profile replica`）**只是演示形态**（独立空实例，不自动同步主库数据），仅用于本地联调连接与路由行为。
4. **迁移不写副本**：`migrationsRun`/手动迁移恒走 master；副本以只读身份跟随回放 WAL，请勿给应用配置带写权限的副本账号，避免误写。

### 分布式追踪（OBS-01 / R34 F3：进程内父子 + 可选 OTLP 外发）

平台在 `OTEL_ENABLED=true` 时启用 admin-api → 执行器 → 回调的全链路 traceId 贯穿（W3C Trace Context）；**默认 `false`，开启与否不影响任何既有行为**（关闭时不生成 traceId、不加请求头、`task_executions.traceId` 保持 null）。trace-id 在触发/入队侧生成落库，dispatch 指令以 `traceparent` 头透传执行器并注入任务 env `AUTOFLOW_TRACE_ID`（任务代码可读），执行器终态回调回传同名头关联。管理台执行详情页在 traceId 有值时展示追踪标识与「复制 traceId」按钮。契约细节见 api-reference.md「Distributed Tracing」段。

**R34 F3 起的现状**：admin-api 进程内以 `[trace] start/end` 结构化日志输出 span 树，并由每实例 `AsyncLocalStorage` 串起父子（同 traceId 的嵌套 span `parentSpanId === 外层 spanId`，独立 span 为 null）；`end` 幂等并恢复外层。请求 `X-Trace-Id` 另经请求级 ALS 进入 JSON logger 顶层 `traceId` 字段（F4；与 W3C traceId 是两套标识，无请求上下文时不输出该键）。

**OTLP 外发（可选，默认关）**：`OTEL_ENABLED=false` 时全方法短路、不加载 SDK。`OTEL_ENABLED=true` 且**未配** `OTEL_EXPORTER_OTLP_ENDPOINT` 时仍只有进程内日志、不发起任何出站。配了 endpoint 后首次 `startSpan` 懒加载 `@opentelemetry/sdk-trace` + `OTLPTraceExporter`（OTLP/HTTP、BatchSpanProcessor），根 span 沿用任务 traceId；`OnModuleDestroy` 先 forceFlush 再 shutdown；初始化/映射失败 warn 降级仅日志。采样由 `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` 控制（默认 `parentbased_always_on`）；未知 sampler 名不阻断启动——告警一次（文案不含原值）后回落 `parentbased_always_on`。

**R35 platform-otlp-options（OTLP 生产化）**：新增 4 项配置，默认全部不配 = 与 R34 行为一致（无 header / 无压缩 / SDK 默认超时 / 关闭上限 5000ms）：

- `OTEL_EXPORTER_OTLP_HEADERS`：W3C 形态 `key=value,key2=value2`（值可 percent-encode，如空格写 `%20`），用于 collector 认证/租户标识。**值是秘密**：只透传给 exporter，绝不进日志、错误或健康输出；本服务所有 OTel 告警统一经脱敏 helper 处理。
- `OTEL_EXPORTER_OTLP_COMPRESSION`：`none` / `gzip`（大小写不敏感，默认 none）。未知值启动不失败：告警一句（不含原值）后按 none 处理。
- `OTEL_EXPORTER_OTLP_TIMEOUT_MS`：单次 OTLP 导出超时（毫秒；缺省用 SDK 默认 10000）。非法/≤0 忽略。
- `OTEL_SHUTDOWN_TIMEOUT_MS`：`OnModuleDestroy` 的 forceFlush / shutdown **各自**上限（毫秒，默认 5000）。超时 reject 会被 catch 并 warn，停机总时长有界；**超时后底层导出请求可能仍在后台**直到 exporter 自身 timeout（属于外部 HTTP 生命周期的已知边界）。

**R36 platform-otlp-tls（可选 TLS/mTLS）**：仅 `https://` endpoint 生效；三项全不设 = 与 R35 完全一致（不传 `httpAgentOptions`，`https://` 走 Node 默认 CA 校验）。只支持这三个 OTel 标准通用变量（无别名；`OTEL_EXPORTER_OTLP_TRACES_*` signal-specific 变量不在本服务契约内，别混用）：

- `OTEL_EXPORTER_OTLP_CERTIFICATE`：自定义 CA 文件（PEM）→ `ca`。不设 = 系统默认 CA。
- `OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE` / `OTEL_EXPORTER_OTLP_CLIENT_KEY`：mTLS 客户端证书/私钥文件（PEM）→ `cert`/`key`，**必须成对**；只配其一 → 告警并忽略两者，不启用半套 mTLS。
- 只在配置了对应路径时读文件；文件不存在/读失败/为空/不是有效 PEM 或证书私钥不匹配 → 明确告警（只含 env 名/路径/errno，**绝不含文件内容/私钥**）并**不把坏材料传给 agent**，继续按默认 TLS 校验（fail-safe，不阻断启动）。**无 `rejectUnauthorized=false` 跳过开关**。
- 边界：TLS 仅用于 `https://` endpoint（配了证书但 endpoint 是 `http://` 会告警且不生效）；仅 OTLP/HTTP（无 gRPC）；异常退出（SIGKILL）可能丢队列中未 flush 的 span；`enterWith` 下同一同步上下文连续 start 的 span 会成父子链。Jaeger collector 组件仍不在 compose 中（需运维自备 OTLP collector）。详细口径见 `docs/observability/README.md` §6。

**执行器侧行为**：双执行器读取 dispatch 头 → 记日志（trace-id 段）→ 注入 `AUTOFLOW_TRACE_ID` env → 回调回传；执行器侧不做完整 span 树（缩水声明，见 api-reference 契约段）。

### Redis 操作

> **M-2（2026-09 修复）**：compose 的 redis 服务现已强制 `--requirepass`（密码来自
> `.env` 的 `REDIS_PASSWORD`，未设置时 compose 解析即报错）。admin-api 侧已同步
> 注入同源 `REDIS_PASSWORD`，无需额外配置；下方示例密码请换成 `.env` 实际值。

```bash
# 连接 Redis CLI（密码从 .env 取）
REDIS_PASSWORD=$(grep -E '^REDIS_PASSWORD=' .env | cut -d= -f2-)
docker compose exec redis redis-cli -a "$REDIS_PASSWORD"

# 查看队列状态
docker compose exec redis redis-cli -a "$REDIS_PASSWORD" INFO keyspace
```

### 日志对象存储（profile: rustfs，LOG-02）

执行日志默认存 PG（`LOG_STORAGE_DRIVER=db`）。量级上来后可切到对象存储：**服务端是 RustFS**（Apache-2.0，S3 兼容），**admin-api 的 S3 客户端不变**——仍是 npm `minio` 包（通用 S3 SDK）。

```bash
# 0) 必填：RUSTFS_SECRET_KEY 无默认值（缺失则 rustfs 启动即失败）
#    RUSTFS_ACCESS_KEY 默认 autoflow；接云 S3/OSS 时另配 LOG_STORAGE_* 与 SSL/region
grep -E '^RUSTFS_(ACCESS|SECRET)_KEY=' .env

# 1) 起对象存储（20 个服务里 12 个在 profile 下；8 个常驻服务不受影响，默认零资源占用）
docker compose --profile rustfs up -d rustfs
#    S3 API 127.0.0.1:9000 / Console 127.0.0.1:9001（loopback-only）
curl -fsS http://127.0.0.1:9000/health && echo OK

# 2) admin-api 切驱动（.env 改完重建容器才生效）
#    LOG_STORAGE_DRIVER=s3
#    LOG_STORAGE_ENDPOINT=rustfs:9000（默认值已指向 rustfs）
docker compose up -d admin-api
```

要点：

- **卷属主**：rustfs 以**非 root `10001:10001`** 运行，命名卷首次创建属主是 root。compose 里的 `volume-permission-helper`（一次性 alpine，`chown -R 10001:10001`，`restart: "no"`）负责修正，rustfs 用 `depends_on: condition: service_completed_successfully` 等它退出 0。**手工 `docker run` 起 rustfs 时必须自己 chown**，否则报 `Permission denied (os error 13)`。
- **卷**：`rustfs_data:/data/rustfs0`（对象数据，与 `RUSTFS_VOLUMES` 必须一致）+ `rustfs_logs:/app/logs`（rustfs 自身日志）。
- **对象回收**：由 admin 侧 WIKI-LOG-S3GC（每日 03:35）承担，bucket lifecycle 只是可选兜底——见 [operations.md](operations.md)「S3/RustFS 日志对象生命周期」。
- **从 MinIO 迁过来**：旧 `minio_data` 卷**不能**复用（RustFS 的 MinIO 磁盘格式兼容是 preview 构建），历史日志走 `mc mirror` 或按保留期自然过期——见 [operations.md](operations.md)「MinIO → RustFS 迁移」。

### 定时备份（profile: backup，M-1）

compose 内置每日自动备份服务（**默认未启用**，需显式开 profile）：

```bash
# 启用（默认每日 02:00 pg_dump 全量 + gzip，保留 30 天）
docker compose --profile backup up -d pg-backup

# 立即手动备份一次（验证连通性与产物）
docker compose --profile backup exec pg-backup /usr/local/bin/pg-backup.sh

# 查看备份产物（backup_data 卷）与执行日志
docker compose --profile backup exec pg-backup ls -lh /backup
docker compose logs pg-backup
```

- 调度用 `BACKUP_SCHEDULE`（busybox crond 格式，默认 `0 2 * * *`）、保留天数用
  `BACKUP_RETENTION_DAYS`（默认 30）覆盖。
- **生产建议**：`backup_data` 卷另挂宿主目录或对象存储做异地副本（备份与库同
  机同卷 = 单点失效，防勒索/误删场景必须异地）。
- 文档级方案（宿主机 cron + pg_dump）仍有效，见 operations.md「数据备份与恢复」；
  容器方案更开箱即用。

**deploy.sh 的迁移前备份**（⑥ Migration 阶段自动执行，与上面的定时备份共用
pg-backup.sh）：docker 模式经 `docker compose run --rm pg-backup` 走同一条服务
定义（PG 连接参数由 compose 注入、产物进 `backup_data` 卷）；source 模式在宿主
机直跑 pg-backup.sh，连接参数由 deploy.sh 从 `.env` 解析后显式传入（`DB_PASSWORD`
/`POSTGRES_PASSWORD` 双兜底），产物落 `logs/db-backups/`。备份失败的原因完整落
`logs/pg-backup-last-error.log`（**不再静默吞 stderr**）——生产环境备份失败会
中止迁移并在报错里带上该日志路径。空库（首次部署、尚无迁移）没有可备份内容，
自动跳过备份而不算失败。

### 监控与告警（profile: monitoring，M-3/M-4）

compose 内置可观测性栈（**默认未启用**，`--profile monitoring` 一键拉起）：

```bash
docker compose --profile monitoring up -d
# Grafana  http://localhost:3000   默认 admin/admin（生产务必设 GRAFANA_ADMIN_PASSWORD）
# Prometheus http://localhost:9090  Alertmanager http://localhost:9093
# Loki      http://localhost:3100
```

- **指标**：Prometheus 自动抓取 postgres / redis / admin-api（`/api/metrics`，
  prom-client 内置）；启用 `monitoring` profile 前请在 `.env` 配置随机
  `METRICS_SCRAPER_TOKEN`（Compose 会自动同步给 `admin-api` 与 Prometheus 的
  `credentials_file`，经恒时比较仅放行 `GET /api/metrics`）；Grafana 已预置 Prometheus+Loki 数据源。
- **告警进平台通知渠道**（OBS-02，已接线）：`Alertmanager → alertmanager-hmac-proxy
  → POST /api/alerts/webhook → 企业微信/钉钉/Slack/邮件`。启用只需两步：

  ```bash
  # 1) .env 里设置与 admin-api 同源的 secret（侧车用它签名、admin-api 用它验签）
  #    ALERT_WEBHOOK_SECRET=<随机串>
  # 2) 拉起 monitoring profile
  docker compose --profile monitoring up -d
  ```

  侧车是仓库内的 `scripts/alertmanager-hmac-proxy.mjs`（**零依赖，只用 Node
  标准库**，容器镜像 `node:24-alpine`，仅挂载该脚本只读运行）。为什么必须多
  这一个组件：Alertmanager 原生 `webhook_configs` **不支持自定义签名头**，而
  `/api/alerts/webhook` 强制 HMAC-SHA256——`ALERT_WEBHOOK_SECRET` 未配置时
  端点直接 503、鉴权失败 401（安全缺省，防公网路由面被伪造成告警注入入口）。

  - **fail-closed 而非降级**：侧车拿不到 secret 时**拒绝启动**（exit 1，
    `restart: 'no'` 因此不会变重启刷屏）。症状是 Alertmanager 自身日志报投递
    失败——**可见的失败**，刻意不做成静默黑洞。
  - **时钟**：签名头用侧车本机时间戳，接收侧只接受 ±5 分钟窗口。同一宿主上的
    容器天然一致；跨机部署须保证 NTP 漂移 < 5 分钟。
  - **网络**：侧车只在 `autoflow-internal` 网络暴露 `9099`，**不映射宿主端口**；
    对外无需任何开放面。
  - **自检**：`npm run test:alert-proxy`（金向量 + 与 admin-api 签名工具的源码级
    契约对账 + 真实 HTTP 端到端 + fail-closed），已进 CI。
  - 只想在 Alertmanager UI 看告警、不推送任何渠道时，把
    `config/monitoring/alertmanager.yml` 的 `route.receiver` 改回 `'noop'`。
- **日志聚合**：Promtail 经宿主 `docker.sock` 采集全部容器日志推 Loki（Grafana
  Explore 可按 `container` 标签过滤）；日志保留 7 天（`config/monitoring/loki.yml`
  的 `limits_config.retention_period`）。

## 升级指南

先读[跨版本注意事项](UPGRADING.md)，再按[运维手册的升级流程](operations.md#升级-runbook)执行：备份并核对恢复条件 → 选定目标版本并核对配置 → 构建目标镜像 → 用目标镜像迁移 → 启动新服务 → 验证就绪与业务任务。**迁移失败时停止切换**，不要在旧容器里补跑新版本的迁移。

### 上线预检与执行器滚动升级建议

完成控制面与执行器部署或版本升级时，建议结合双端执行器（Node `:8002` / Python `:8001`）内置的 Day-2 端点做上线预检与零中断排空：

```bash
# 1. 上线前预检：运行态快照、运行时遥测、沙箱自检与出站策略探针
curl -fsS -H "Authorization: Bearer $EXECUTOR_SECRET" http://127.0.0.1:8002/api/diagnostics
curl -fsS -H "Authorization: Bearer $EXECUTOR_SECRET" http://127.0.0.1:8002/api/telemetry/runtime
curl -fsS -X POST -H "Authorization: Bearer $EXECUTOR_SECRET" http://127.0.0.1:8002/api/sandbox/self-test
curl -fsS -X POST -H "Authorization: Bearer $EXECUTOR_SECRET" -H "Content-Type: application/json" \
  -d '{"dryRunPolicyOnly":true,"urls":["https://api.github.com"]}' http://127.0.0.1:8002/api/probe-egress

# 2. 滚动升级单台执行器前：先排空在途任务，确认 activeJobs 归零后再重启/替换容器或进程
curl -fsS -X POST -H "Authorization: Bearer $EXECUTOR_SECRET" -H "Content-Type: application/json" \
  -d '{"timeoutMs":30000}' http://127.0.0.1:8002/api/drain
```

- 启用 `docker-compose.secure.yml`（`TASK_SANDBOX=bwrap`）时，务必确认 `/api/sandbox/self-test` 全项通过后再承接业务流量；
- 多执行器节点滚动升级应逐台执行 `/api/drain` → 重建启动 → `/api/diagnostics` 验收，同时通过 `GET /api/executors/capacity/health` 确认集群剩余容量充足且无 SPOF 任务受阻。

## 常见问题排查

### 服务启动后无法访问

- 检查端口是否被占用：`ss -tlnp | grep -E '80|3105|8001|8002'`
- 检查防火墙规则是否放行了对应端口
- 查看服务日志：`docker compose logs admin-api`

### 数据库连接失败

- 确认 `.env` 中 `DB_HOST`、`DB_PORT`、`DB_DATABASE`、`DB_USERNAME`、`DB_PASSWORD` 填写正确
- 确认 postgres 容器已启动：`docker compose ps postgres`
- 检查数据库日志：`docker compose logs postgres`

### 迁移失败

- 确认数据库已成功启动且可连接
- 保留失败命令输出，用目标镜像查看状态：`docker compose run --rm -T admin-api node node_modules/typeorm/cli.js migration:show -d dist/data-source.js`。不要用再次迁移代替查看日志。
- 核实已应用的迁移、备份和[回滚边界](operations.md#回滚边界)，不要对失败的迁移盲目执行 `revert`，它可能撤销上一条成功的迁移。

### 执行器无法注册

- 确认 `EXECUTOR_SECRET` 与 admin-api 配置一致
- 检查执行器容器网络能否访问 admin-api：`docker compose exec executor-python curl http://admin-api:3105/api/health/live`
- 查看执行器日志：`docker compose logs executor-python`
- **关键**：`ADMIN_API_URL` 必须使用 Docker 服务名（`http://admin-api:3105`），不能用 `localhost`

### 执行器注册后心跳失败（401 / 429）

心跳接口出现 401 说明执行器 Token 失效，需要重新注册；出现 429 说明触发了限流：

```bash
# 查看执行器心跳日志
docker compose logs executor-node | tail -50
docker compose logs executor-python | tail -50

# 强制重启执行器（重新注册）
docker compose restart executor-node
```

### 部署任务卡在 deploying 状态

极少情况下部署任务因网络抖动卡住，此时执行器状态不更新：

```bash
# 查看 admin-api 调度日志
docker compose logs admin-api | grep -i 'deploy\|timeout' | tail -30

# 重启 admin-api 触发超时检测与状态回收
docker compose restart admin-api
```

### 内存不足

- 检查各容器内存用量：`docker stats`
- 适当调整 `docker-compose.yml` 中各服务的 `mem_limit` 配置
- 建议生产环境至少配备 8 GB 内存

---

## 执行器部署形态对比（E-4）

「执行器」有三种互不排斥的部署形态，新运维请按表选择，**不要误以为桌面端也走
compose**：

| 形态 | 载体 | 分发渠道 | 适用场景 |
|---|---|---|---|
| `executor-python`（compose 服务） | Docker 容器（python:3.12-slim） | `docker compose up -d executor-python` | 与 admin-api 同栈的标准容器部署；多版本 Python 解释器按需下载 |
| `executor-node`（compose 服务） | Docker 容器（node:24-alpine） | `docker compose up -d executor-node` | 同上；当前镜像未内置 uv/python，解释器池能力主要在桌面端消费 |
| `executor-desktop`（桌面应用） | Electron 安装包（.exe/.dmg/.AppImage/deb） | **GitHub Releases**（electron-builder 打包，见 ci.yml `desktop-*` jobs） | 目标机不在 compose 栈内/无 Docker/需直连宿主 Python 与解释器池；内含 uv + 宿主 Python 多版本 |
| `executor-node`（裸机 artifact 通道） | 裸机脚本安装 | admin-api 下发 `artifacts/executor-node.tar.gz`（见上文「裸机执行器安装」） | 无 Docker 的目标虚机，走内网回连 |

---

## Linux 桌面端（executor-desktop，DSK-02/DSK-03）

> ⚠️ **状态标注**：打包配置已 CI 化（`.github/workflows/ci.yml` 的
> `desktop-linux-bundle` job，PR / 手动触发时构建 AppImage + deb 并上传
> artifact），但 **Ubuntu 22.04 真机验证待做**（本节安装/自启动/更新三项
> 均按 electron-builder 26 + electron-updater 6.8.9 文档化行为编写）。

### 安装

两种产物形态（x64），按发行版习惯二选一：

**AppImage（免安装，便携）**

```bash
chmod +x AutoCodeFlow.Executor-*.AppImage
./AutoCodeFlow.Executor-*.AppImage
```

- 建议固定放置路径（如 `~/Applications/`）再运行——开机自启动条目会记录
  AppImage 的**当前绝对路径**，事后挪动/重命名文件会使自启动失效（重新在
  设置里开关一次自启动即可修复）。
- 运行 AppImage 需要 FUSE2（`libfuse2`）。Ubuntu 22.04+ 默认可能未装：
  `sudo apt install libfuse2`。

**deb（系统集成）**

```bash
sudo dpkg -i executor-desktop_*.deb
# 缺依赖时补一次：
sudo apt -f install
```

- deb 安装到 `/opt/AutoCodeFlow Executor/`，并写入
  `/usr/share/applications/` 桌面入口与 hicolor 图标（electron-builder 自动
  生成 `.desktop`）；菜单/启动器里显示为 "AutoCodeFlow Executor"。
- Ubuntu 24+ 安装 AppArmor 提示时按发行版指引确认即可（electron-builder
  已支持 per-target AppArmor profile，本仓当前未自定义）。

### 开机自启动

应用内设置（托盘菜单或配置页）打开「开机自启动」后：

- 实现走 `auto-launch` 5.0.6：**Linux 上写入
  `~/.config/autostart/AutoCodeFlow Executor.desktop`**（XDG Autostart 规范），
  关闭即删除该文件。
- 依赖桌面环境实现 XDG autostart（GNOME / KDE / XFCE 均支持）；纯 WM 用户
  需自行确认会话管理器读取 `~/.config/autostart`。
- deb 安装时自启动 Exec 指向 `/opt/...` 固定路径，升级后仍有效；AppImage
  见上方路径提醒。

### Ubuntu 信任注记（对应 Windows 的 Gatekeeper/SmartScreen）

Ubuntu 无 Gatekeeper；对应关注点是 **apt/dpkg 签名与来源信任**：

- 官方渠道为 GitHub Releases；从 Releases
  下载的 deb 是未签名的自发布包，`dpkg -i` 直接装，不经过 apt 签名校验。
  请只从本仓库 Releases 页面下载，并核对随产物提供的按平台拆分的校验清单（Linux 为 `SHA256SUMS-ubuntu-24.04.txt`，Windows/macOS 对应 `SHA256SUMS-windows-latest.txt` / `SHA256SUMS-macos-latest.txt`，DSK-06 起每个平台 runner 都会生成各自清单）。
- AppImage 首次运行如被文件管理器拦截（"untrusted application launcher"
  提示），右键 → Properties → Allow executing（或终端 `chmod +x`）即可；
  这是 GNOME 对可执行位 + 自定义 launcher 的常规提示，不是病毒告警。
- 更严格环境可用 `AppArmor`/`bwrap` 沙箱运行 AppImage（本仓未做 snap/flatpak
  封装，缩水声明）。

### 桌面端自动更新（DSK-03）

**双更新源**（优先级从高到低）：

1. **通用 HTTP 源**：设置环境变量 `AUTOUPDATE_URL` 后优先生效，指向任何
   提供 electron-builder 产物布局的静态服务器（`latest-linux.yml` +
   `*.AppImage` / `*.deb`），适配 executor-packages / 私有化部署通道。
2. **GitHub Releases**（默认）：未设置 `AUTOUPDATE_URL` 时使用
   `electron-builder.yml` 的 `publish: { provider: github, owner: LuluDeer,
   repo: AutoCodeFlow }`，检测 Releases 上的 `latest-linux.yml`。

**版本流（独立桌面发版线 `release-desktop.yml`）**：

```text
git tag desktop-v<version> → push tag → release-desktop.yml
  ├→ desktop-version-guard（tag == apps/executor-desktop/package.json version，违反即拒绝）
  ├→ build-desktop（win/mac/linux 三平台原生 runner 构建安装包 + latest*.yml + SHA256SUMS-<os>.txt）
  └→ publish-desktop-release（上传三平台安装包与 latest*.yml 至 GitHub Releases 并设为 latest）
客户端：启动 30s 延迟检查 → 发现新版本 → 状态监控页顶部提示 → 用户点「下载更新」
      → 进度条（updater:progress）→ 下载完成 →「重启并安装」
      → quitAndInstall（AppImage 原地替换；deb/rpm 无应用内自更新，需手动装包）
```

> 说明：平台包发布 workflow（`release.yml`，由 `v*` tag 触发）**只发布四个 lockstep 包**（`@autocodeflow/sdk`、`@autocodeflow/cli`、`autocodeflow-mcp-server`、`autoflow-sdk`），不构建桌面包，且通过 `demote-sdk-release` 把 `v*` Release 标为 `prerelease`，确保 GitHub `/releases/latest` 始终指向最新的 `desktop-v*` 桌面发布。

### 桌面端安装包发布（DSK-06）

**当前姿态：已通过独立 workflow `release-desktop.yml` 自动发布至 GitHub Releases**（当前桌面最新发版线为 **`desktop-v1.12.5`**）。

推送 `desktop-v<version>` tag 后，`release-desktop.yml` 会执行：

1. **`desktop-version-guard`**：校验 tag 与 `apps/executor-desktop/package.json` 的 `version` 逐字一致（不参与平台 4 包 lockstep），防止版本号漂移导致 `electron-updater` 失效；
2. **三平台构建**：在 Windows / macOS / Linux 原生 runner 构建安装包，产出：
   - Linux：`AutoCodeFlow-Executor-<version>.AppImage`、`executor-desktop_<version>_amd64.deb`、`latest-linux.yml`
   - Windows：`AutoCodeFlow-Executor-Setup-<version>.exe`、`latest.yml`
   - macOS：`AutoCodeFlow-Executor-<version>-{x64,arm64}.dmg`、`latest-mac.yml`
   - 校验清单：`SHA256SUMS-windows-latest.txt`、`SHA256SUMS-macos-latest.txt`、`SHA256SUMS-ubuntu-24.04.txt`
3. **发布到 GitHub Releases**：将上述安装包、更新清单（`latest.yml` / `latest-mac.yml` / `latest-linux.yml`）与三平台校验清单（`SHA256SUMS-{windows-latest,macos-latest,ubuntu-24.04}.txt`）附到对应 `desktop-v<version>` Release；客户端 `electron-updater` 直接从 `/releases/latest` 拉取更新元数据。

> **平台签名注记**：macOS 如未配置 Apple Developer ID 公证，CI 默认跳过签名（`CSC_IDENTITY_AUTO_DISCOVERY=false`），首次打开需在系统设置中放行 Gatekeeper；私有化/离线环境可通过 `AUTOUPDATE_URL` 指向自建静态 HTTP 源托管同款产物布局。

**行为细节**：

- 仅生产包启用（`app.isPackaged` 守卫）；开发模式跳过更新检查。
- `autoDownload=false`：检测到新版本只提示，不静默下载；离线/私服无网络/
  检查失败一律静默（仅写主进程日志 `userData/logs/main.log`），不打扰用户。
- **deb 更新**：electron-updater 6.x 依据包内 `resources/package-type`
  自动分派 DebUpdater，`quitAndInstall` 会弹系统授权（pkexec/sudo）执行
  dpkg 安装——无桌面授权代理的环境（纯 WM）建议手动升级。
- **AppImage 更新**：原地替换运行中的 AppImage 文件，重启后生效。

#### 回退：从 Releases 重装上一版（不做自动降级）

**客户端自动更新不做降级**：`electron-updater` 的 `allowDowngrade` 保持默认
`false`，`electron-builder.yml` 里也没有降级开关。因此一次失败的升级**没有
自动退路**，唯一路径是**下载上一版安装包覆盖安装**。安装包文件名由
`electron-builder.yml` 的 `artifactName` 决定且带版本号（Linux
`AutoCodeFlow-Executor-<版本>.AppImage`、Windows
`AutoCodeFlow-Executor-Setup-<版本>.exe`、macOS
`AutoCodeFlow-Executor-<版本>-<arch>.dmg`），所以上一版产物可以按名字精确定位。
旧包来自 `release-desktop.yml` 在 `desktop-v<版本>` tag 上发布的 Release
（`release.yml` 不产桌面包）。

> 实测参考：`desktop-v1.9.3` 起各 `desktop-v*` Release 均带三平台安装包与 `latest*.yml`（例如 `AutoCodeFlow-Executor-1.9.3.AppImage`、`AutoCodeFlow-Executor-Setup-1.9.3.exe`、`AutoCodeFlow-Executor-1.9.3-{x64,arm64}.dmg`、`executor-desktop_1.9.3_amd64.deb`）。

配置与任务数据都在 Electron 的 userData 目录（`app.getPath('userData')`；
Linux 为 `${XDG_CONFIG_HOME:-$HOME/.config}/executor-desktop/`）。目录名取
`apps/executor-desktop/package.json` 的 `name`：本包没有 `productName` 字段，
`electron-builder` 的 `productName` 只用于安装器/显示名，不写进
`app.asar/package.json`（2026-11-01 以 `electron-builder --dir` 产物核实）。
安装包只改程序目录、不碰 userData，**重装回旧版不丢配置**。

下面以「`1.10.0` 升级失败 → 回退到 `1.9.3`」为例，整段可直接复制：

```bash
# 0) 先记下配置路径（回退后要核对它还在）
CFG="${XDG_CONFIG_HOME:-$HOME/.config}/executor-desktop/config.json"
ls -l "$CFG"

# 1) 从 Releases 取上一版安装包（tag 形如 desktop-v1.9.3；三平台按需取一条）
mkdir -p ~/acf-rollback && cd ~/acf-rollback
gh release download desktop-v1.9.3 --repo LuluDeer/AutoCodeFlow \
  --pattern 'AutoCodeFlow-Executor-1.9.3.AppImage'    # Linux
gh release download desktop-v1.9.3 --repo LuluDeer/AutoCodeFlow \
  --pattern 'AutoCodeFlow-Executor-Setup-1.9.3.exe'   # Windows
gh release download desktop-v1.9.3 --repo LuluDeer/AutoCodeFlow \
  --pattern 'AutoCodeFlow-Executor-1.9.3-*.dmg'       # macOS（x64/arm64 各一）

# 2) 覆盖安装回旧版
chmod +x AutoCodeFlow-Executor-1.9.3.AppImage
./AutoCodeFlow-Executor-1.9.3.AppImage                # Linux AppImage
sudo dpkg -i executor-desktop_1.9.3_amd64.deb         # Linux deb（与上一条二选一）
# Windows: 双击 AutoCodeFlow-Executor-Setup-1.9.3.exe
# macOS: 打开 dmg，覆盖 /Applications 里的旧版本

# 3) 装完验证（两条都要过）
ls -l "$CFG"     # ① 配置未丢：config.json 仍在 userData 下
                 # ② 版本回旧：状态窗「关于/版本」显示 1.9.3（deb 可再跑
                 #    dpkg-query -W -f='${Version}\n' executor-desktop 复核）
```

- 没有 `gh` 时，直接在 Releases 页面（`desktop-v1.9.3`）按上面三个文件名下载。
- 回退后**不要**再点「检查更新」，否则会立刻又被提示升到失败的那个版本。
- 回退只换程序本体，不动执行器已部署的应用与 `releases/` 目录。

---

## Windows 部署（R14 实测路线，2026-09）

> 本章按 Windows 深度测试轮（`docs/archive/plans/windows-testing-plan.md` / `docs/archive/reports/windows-findings.md`）实测行为编写。
> `install.sh` 一键脚本依赖 systemd，**仅支持 Linux**；非 Linux 平台脚本会主动报错并给出指引（R-02）。
> Windows 上 executor-node 作为普通前台/后台进程运行即可，功能与 Linux 一致（R14 全链路 9 项冒烟通过）。

### 1. 前置

- Node.js **24.x**（与 CI 对齐）、Git for Windows。PostgreSQL 16 + Redis 7 用 Docker Desktop（WSL2 后端）或 WSL2 内原生服务；WSL 开 **mirrored 网络模式**时 Windows 侧直接 `localhost:5432/6379` 可达。
- 行尾：仓库已配 `.gitattributes`（`*.sh` / `*.py` 使用 LF）。若脚本报行尾错误，用 `git ls-files --eol` 检查出错文件，在编辑器里仅将该文件转换为 LF，不要覆盖未提交的修改。

### 2. admin-api

```powershell
cd apps\admin-api
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# 先按本机数据库、Redis 与认证配置编辑 .env，确认目标库已经创建
npm ci
npm run build
if ($LASTEXITCODE -ne 0) { throw 'API build failed' }
npm run migration:run:prod
if ($LASTEXITCODE -ne 0) { throw 'Database migration failed' }
node dist\main.js         # 运行模式取决于 NODE_ENV；开发可用 npm run start:dev
```

- 生产模式启动前须核对[必填环境变量](#必填环境变量)，包括 `SEC_SECRETS_KEY` 和 CORS 来源；示例占位值会被拒绝。仅做本地开发请看[开发指南](development.md)。
- 同机部署（admin-api 与 executor 都在本机）时，**不要把 `EXECUTOR_ADDRESS` 设为 `127.0.0.1` 或 `localhost`**——按 SSRF 契约口径，`loopback` 在任何开关状态下恒拒（`EXECUTOR_ALLOW_PRIVATE_NETWORK=true` 仅放行 RFC1918 `privateIPv4`）。请将执行器注册地址设为本机 RFC1918 内网 IP（如 `http://192.168.x.y:8002`）并在 admin-api `.env` 中设 `EXECUTOR_ALLOW_PRIVATE_NETWORK=true`（详见 [UPGRADING.md §11](UPGRADING.md#11-执行器出站姿态r05-起破坏性)）。

### 3. executor-node（手动路线，替代 systemd）

```powershell
# 在仓库根目录另开一个 PowerShell 窗口
cd apps\executor-node
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# 填 ADMIN_API_URL / EXECUTOR_SHARED_TOKEN（与 API 的 EXECUTOR_SECRET 一致）/ EXECUTOR_ADDRESS / WORK_DIR
npm ci
npm run build
node dist\main.js
```

- 成功标志：日志 `Registered to admin-api (runtimes: shell, node, python, ...)`，admin 侧 `GET /api/executors` 显示 `online`。
- `WORK_DIR` 支持中文与空格（如 `C:/测试 目录/af`，R14-2.7 实测通过）；POSIX 风格路径（`/var/lib/...`）会被解析到当前盘根，建议显式用盘符路径。
- 运行机需 `git`（任务 git 检出）；`node.exe` 与 `python.exe`（runtime=node/python）**在桌面客户端形态下不再强制**：node 可由客户端自带的 Electron 运行时复用（`ELECTRON_RUN_AS_NODE=1`），python 若宿主没有则由 uv 解释器池按声明版本提供。executor-python 侧已统一用 `sys.executable` 免 `python3` 依赖（W-02）。
  - **裸机（非桌面）部署仍需自行安装** `node` / `python` / `git`：容器镜像把运行时焊进了镜像（`FROM node:24-alpine` / `FROM python:3.12-slim`），而裸机没有这层保证。
  - **已知未收敛项**：裸机部署的 `npm` 仍是宿主依赖（执行器只探测、调用点尚未消费结果）；`git` 已随两个执行器镜像安装（node 镜像 `apk add git`、python 镜像 `apt-get install git`），容器部署的 `gitRepo` 渠道不再缺件。需要装 node 依赖的任务在全无工具链的裸机上仍会失败——见 `docs/design/desktop-self-contained-runtime/DESIGN.md` 的 D-4。
  - **Windows 特有陷阱**：`python.exe` / `python3.exe` 可能是 **Microsoft Store 的 App Execution Alias 占位程序**——文件存在、能被 `spawn` 命中，但实跑必失败（exit 9009）并打印一句 "Python was not found… from the Microsoft Store"。执行器的判定一律用**实跑 `--version`**，故 stub 会被正确识别为"不可用"并给出可读的失败原因，而不是抛一句莫名英文。若看到该失败，从 python.org 安装 Python 3.8+，或给任务声明 `runtimeVersion` 让执行器用 uv 取解释器。

### 4. shell 任务在 Windows 的语义（R-09 / W-11）

- 调度中心 runtime=shell 在 Windows 用 `cmd.exe /c` 执行，glue 脚本以 `glue_script.cmd` 落盘（Windows 下写 `.sh` 会被 cmd.exe 挂死，已修）。**bash 语法脚本不保证可用**——POSIX 语法预期失败，请改用 node/python runtime 或写 cmd 兼容脚本。
- POSIX 风格入口 `./x.cmd` 会被自动归一化为 `x.cmd`（W-09）。

### 4b. 任务资源上限在 Windows 不生效（Job Object 登记项，2026-10-07）

`task_memory_limit_mb` / `task_cpu_limit_seconds` / `TASK_SANDBOX=bwrap` 三项资源隔离在 **POSIX（生产路径，Linux 容器）完整生效**（RLIMIT_AS/CPU + bubblewrap userns）；**win32 上全部跳过**（`sandbox.py` 的 `build_rlimit_limits` 返回 None，仅首任务记一行 info 日志，不刷屏）：

- **影响面**：Windows 开发机上 `a=[0]*10**10` 类失控任务不会被 RLIMIT_AS 截断，内存失控时由 OS OOM 或人工干预兜底；CPU 超时仍由**执行器侧的 timeoutSeconds 树杀兜底**（`taskkill /T /F`，见 §5），故「任务永杀不死」不会发生——缺的只是**细粒度资源闸**，不是失控兜底。
- **补齐方案（登记，未实施）**：Windows Job Object（`CreateJobObject` + `JOB_OBJECT_LIMIT_PROCESS_MEMORY` + `JOB_OBJECT_LIMIT_CPU_RATE_CONTROL`，经 `AssignProcessToJobObject` 绑定任务进程树；pywin32 或 ctypes 可达）。工作量 L 级：需处理 job 句柄生命周期（父进程崩溃时 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 联动——与桌面端 R5-B-1 crash-guard 同族语义）、嵌套 job 兼容（Win8+ 已支持）与 IO limit 语义取舍。
- **运维取舍**：生产/资源隔离敏感部署请用 Linux 容器（secure overlay 下 bwrap 沙箱 + rlimit 全生效）；Windows 仅建议开发/冒烟用途——与 R14 章开头「Windows 上作为普通进程运行」的定位一致。
- **实现注记（EXEC-02，2026-10-29）**：POSIX 的资源上限不再经 `preexec_fn` 施加（多线程进程 fork 后跑 Python 有死锁面），改为「新 exec 的单线程 launcher」`task_launcher.py`：`start_new_session=True` 先建会话 → launcher 设 RLIMIT → `execvpe` 真实命令（PID 不变，树杀语义不变）。每次 spawn 多约 15ms；limits 不合规时 fail-closed（任务失败，绝不静默无限制执行）。

### 4c. 浏览器侧 HTTP/2 与首屏并发（WEB-2，2026-10-29）

`apps/admin-web/nginx.conf` 只监听明文 80——**浏览器不会在明文端口协商 h2**
（h2c 仅少数非浏览器客户端使用），所以 HTTP/1.1 的「同 host 6 连接」上限是否
生效取决于 TLS 落在哪一层：

- **推荐形态**：TLS 终止在反代/ingress，admin-web 容器只服务内网。浏览器到
  反代那一段走 HTTP/2（多路复用，无 6 连接约束），本文件无需改动。
- **本容器直接对公网提供 TLS**：挂载证书后新增 `443` server 块并开
  `http2 on;`（nginx ≥1.25.1；镜像为 1.27），保留 80→443 跳转。默认镜像不内置
  ssl 配置，避免缺证书时容器起不来。
- **代码侧**：命令面板与快捷键速查已从 entry 拆成按需 chunk（`MainLayout` 懒
  加载 + 打开才挂载），首屏资源数不再包含它们；`web-entry-chunk-split.test.ts`
  以源码级守卫防止静态 import 回潮。

### 5. 停服与优雅退出（R-08，重要）

- `taskkill <pid>`（不带 /F）**无法**停 Windows 控制台程序；`taskkill /F` = 强杀，**不会**执行优雅收尾，运行中任务的子进程树会泄漏为孤儿。
- 正确姿势：用 **NSSM / 任务计划程序「停止任务」**（转发 Ctrl+C→SIGINT），或在控制台按 **Ctrl+Break**（→SIGBREAK）。两者都已注册进 executor-node / admin-api 的优雅退出链（P-10，实测收到信号→`Waiting for N task(s)...`→宽限期内收割任务进程树→`shutdown complete`）。
- 超时/取消的任务经 `taskkill /T /F` **树杀**，孙进程不残留（P-7 / R14-2.4 实测 0 泄漏）。

### 6. 已知限制

- **长路径（R-06 实测结论）**：把 WORK_DIR 设到 MAX_PATH 附近本身可行——执行器文件操作（libuv 自动 `\\?\`）支持长路径；但**任务进程的 cwd 不行**（CreateProcess 限制：未启用系统长路径时 >260 字符 cwd 会 spawn 失败；执行器将该任务干净失败并提示 MAX_PATH，不崩进程）。要求：`WORK_DIR + 36 字符 executionId` 拼完保持 **<260 字符**；确需更长则启用 `LongPathsEnabled`（`reg add HKLM\SYSTEM\CurrentControlSet\Control\FileSystem /v LongPathsEnabled /t REG_DWORD /d 1`，重启生效）——部分 Win11 镜像默认仍为 0，勿假设已开。
- 任务日志文件以 UTF-8 读取；cmd 子进程的 GBK 中文输出会乱码但不影响执行（W-10）。
- executor-desktop（Electron）在 Windows 的打包验证见路线图 R16。
- 服务化 admin-api 用 `pm2`（`ecosystem.config.js`）或任务计划程序自启 + 失败重启均可。

## OIDC SSO（单点登录，AUTH-04 / ADR-014）

企业 IdP（Keycloak / Entra ID / Okta 等）接入，授权码模式（confidential client）。默认关闭，开启步骤：

1. **IdP 侧注册客户端**：类型=confidential；Redirect URI = `{API_BASE}/auth/oidc/callback`（如 `https://acf.example.com/api/auth/oidc/callback`）；Scope 至少 `openid` + 用户名声明（默认取 `preferred_username`，可用 `OIDC_USERNAME_CLAIM` 更换）。
2. **平台侧配置**：`OIDC_ENABLED=true` + `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` / `OIDC_REDIRECT_URI`（完整清单见 `.env.example`），重启 admin-api。discovery 从 `{issuer}/.well-known/openid-configuration` 自动拉取（进程内缓存 1h）。
3. **账号绑定策略**（关键安全拍板，见 ADR-014）：
   - `OIDC_AUTO_PROVISION=false`（默认，生产推荐）：未知 IdP 身份登录被拒；管理员先在「用户管理」建**同名**账号，该用户首次 SSO 登录时自动写入 `oidcSub` 绑定；
   - `OIDC_AUTO_PROVISION=true`：未知身份首登自动建 USER 账号（占位随机密码，该账号不走密码登录）；适合全员开通场景。
4. **前端**：登录页在 `GET /auth/oidc/status` 返回 enabled 时自动出现「企业账号（SSO）登录」按钮，回调落地页 `/auth/sso/complete` 完成 token 注入。

**部署注意**：
- IdP 在内网 RFC1918 地址（`10/8`、`172.16/12`、`192.168/16`）时：需设 `OIDC_ALLOW_PRIVATE_NETWORK=true`；注意 `loopback`（`127.0.0.1`/`localhost`）、`cgnat`、`restricted` 与云元数据地址在任何开关态下均恒拒，同机 Keycloak 须改用宿主机内网 IP 或容器网络地址；
- 反代需放行 `/api/auth/oidc/*` 且**不得缓存** callback 响应；token 仅经 `#fragment` 回传前端，不会出现在访问日志；
- 多实例部署无需共享会话存储：state/nonce 为 HMAC 签名 cookie（密钥复用 `JWT_REFRESH_SECRET`），任一实例均可独立完成回调校验；
- SSO 与 TOTP 正交：IdP 侧 MFA 责任面由 IdP 承担，平台侧 TOTP 仍只作用于密码登录。


### 解释器缓存与私有化模式（python_task_multiversion）

Python 任务可声明 `runtimeVersion`（主.次版本，如 `3.7` / `3.12` / `3.13`），执行器按声明**按需获取对应 CPython 解释器**并以其创建 venv 运行；不声明版本的任务沿用宿主解释器（存量语义逐字节不变）。解释器由执行器内置的 uv 下载（`uv python install <version>`）到**本地解释器缓存池**，同宿主多个任务 venv 复用同一解释器层，避免重复下载。

#### 主路径与两种可选模式（D9）

| 模式 | 启用方式 | 适用 |
|---|---|---|
| **在线主路径**（默认，所有部署必有） | 无需配置 | 执行器可达 Astral CDN / GitHub Releases。声明的版本首跑触发 `uv python install`，约 13~17s |
| **可选模式 A：内网镜像** | `UV_PYTHON_INSTALL_MIRROR=https://mirror.internal/...` | 无外网、仅内网镜像可达 |
| **可选模式 B：离线预填缓存卷** | 部署期预置解释器到 `interpreter_cache` 卷 | 无外网无镜像，或需要 **3.7**（见下） |

镜像地址格式约束（复用 `validate_pypi_registry_url` 规则）：**仅 http(s)，且不得含 userinfo（凭据）/ query / fragment**——该值会进入 uv 的 argv，不得携带密钥。

**镜像必须复刻 uv 的路径布局**（实测：设 `UV_PYTHON_INSTALL_MIRROR=https://mirror.internal/pbs` 后，uv 0.8.17 请求的是）：

```text
<mirror>/<pbs发布tag>/cpython-<完整版本>%2B<tag>-<pbs平台三元组>-install_only_stripped.tar.gz
# 实例（uv 0.8.17 实测请求 URL）：
#   https://mirror.internal/pbs/20250902/cpython-3.9.23%2B20250902-x86_64-pc-windows-msvc-install_only_stripped.tar.gz
```

即：镜像根 → `/<tag>/` → 文件名（`+` 被 URL 编码为 `%2B`）。**注意此处用的是 python-build-standalone 的三元组**（与池目录名的 uv 三元组不同，见 runbook §1.2）。内网镜像可直接反向代理 `github.com/astral-sh/python-build-standalone/releases/download/` 实现。

> 镜像**只替换下载源，不改变 uv 的可下载版本清单**：3.7 不在清单内，镜像放什么都不会被查询到——这是 3.7 必须走离线预填而非镜像的原因。

#### 桌面客户端（Windows/macOS）的对应配置

上面用环境变量描述的模式，在**桌面客户端**上等价地在「设置 → Python 运行环境」里配置
（内部同样以环境变量下发给执行器子进程，语义完全一致）。运维无需改配置文件：

| 部署文档里的变量 | 桌面客户端设置项 | 说明 |
|---|---|---|
| `UV_BIN` / uv 位置 | **uv 可执行文件路径** | 留空 = 用安装包自带 uv |
| `UV_PYTHON_INSTALL_MIRROR` | **解释器镜像源** | 内网镜像地址 |
| `UV_PYTHON_INSTALL_DIR` | **解释器池目录** | 离线预填的落点 |
| `PYPI_REGISTRY_URL` | **私有 PyPI 源** | 仅影响依赖安装 |
| `INTERPRETER_DOWNLOAD_TIMEOUT_MS` | **解释器下载超时（毫秒）** | 0 = 默认 |

设置页顶部会实时显示**实际生效**的 uv 路径、解释器池目录与池内已就绪的版本，
是排查「配置了却没生效」最快的一手信息。

> **重要前提：安装包只自带 uv，不含 Python 本体。** uv 是包管理器，负责按任务声明的
> `runtimeVersion` **去获取**解释器。因此「自带 uv」不等于「离线可用」：
> - **能访问外网** → 首跑自动下载（默认主路径，无需配置）；
> - **纯内网** → 必须配镜像源，或按本手册离线预填解释器池；
> - **3.7** → 无论哪种情况都必须离线预填（不在 uv 可下载清单内）。

#### ⚠ 关于 Python 3.7（必读）

**uv 的可下载清单只覆盖 `3.8 ~ 3.14`，不含 3.7**——`uv python install 3.7` 必然失败（`error: No download found for request: cpython-3.7-<platform>`，exit 2），**升级 uv 也无法解决**（已交叉实测 0.11.14，下界同样是 3.8）。

3.7 因此**只能由部署方离线预填缓存卷**（可选模式 B 的强制场景）。完整操作步骤、平台三元组对照表、故障诊断见 **[`docs/design/python-task-upload-and-multiversion/OFFLINE-PROVISIONING.md`](design/python-task-upload-and-multiversion/OFFLINE-PROVISIONING.md)**；支持矩阵定稿（含 3.7 仅 x86_64 可用等限制）见同目录 [`SUPPORT-MATRIX.md`](design/python-task-upload-and-multiversion/SUPPORT-MATRIX.md)。

可声明区间 `3.7 ~ 3.14`；在线可下载区间 `3.8 ~ 3.14`。区间外版本声明被拒绝保存。

#### 降级语义（D14：明确失败，不回退）

未启用 A/B 且网络不可达时，声明缺失版本的任务**明确失败**：

- 失败分因 `interpreter_unavailable`；
- 错误消息含声明版本、失败原因、候选执行器及其已缓存解释器快照；
- 声明 3.7 而缓存缺失时，消息**明确指引**"3.7 不支持在线下载，需部署方离线预填解释器缓存卷"。

**为什么不回退到宿主解释器**：回退会让"版本不匹配"被静默掩盖——任务看起来跑成功了，实际用的是错误版本，问题推迟到生产环境才暴露（例如 3.7 项目在 3.12 下依赖解析失败或行为漂移）。**明确的失败比静默的错误结果更有价值**。若未来需要"降级到最接近可用版本"，属新需求，须显式评估语义风险后另行决策。

#### 容量规划（NFR-12 / NFR-15）

```text
缓存池总占用 = 已缓存版本数 × 单版本解压后体积
约束：版本数 × 单版本体积(≤ INTERPRETER_SINGLE_VERSION_MB = 250MB) ≤ INTERPRETER_TOTAL_GB = 4GB
```

实测输入（作容量测算基准）：

| 项 | 实测值 |
|---|---|
| 单版本压缩包 | 21 ~ 30 MiB |
| 单版本解压后 | **≈ 57 MB** |
| 首次下载耗时 | **≈ 13~17 s**（D11 默认超时 300s，余量 18~23 倍） |
| 3.7.9 Windows 产物（含 `.pdb`） | 121.9 MB（剔除 `.pdb` 后 70.6 MB） |

**工作示例**：验收矩阵四版本（3.7 + 3.9 + 3.12 + 3.13）≈ **230 MB**，仅占 4 GB 上限的 **5.6%**；全区间七版本（3.8~3.14）≈ 400 MB（10%）。

**治理方式（与常规 TTL 的区别，重要）**：解释器层**豁免常规 TTL 清扫**——`DISK_CLEANUP_TTL_DAYS`（默认 7 天）的清扫只作用于 `WORK_DIR`（任务工作目录与 venv），**不删解释器**。解释器是可复用资产，被 TTL 删掉就要重新下载（离线环境下永久不可恢复）。因此：

- 物理隔离：`UV_PYTHON_INSTALL_DIR`（compose 为 `/data/interpreters`）**独立于** `WORK_DIR`（`/data/tasks`），两者挂不同命名卷；
- 显式豁免：`maintenance.py` 跳过解释器层（物理隔离是主防线，豁免是第二道——即便部署方把池配进了 `WORK_DIR`，清扫也会放过它）；
- 改由**体积红线**治理：单版本 > `INTERPRETER_SINGLE_VERSION_MB`（250MB）或总池 > `INTERPRETER_TOTAL_GB`（4GB）→ **告警 + 回收最久未使用版本**（按目录 mtime）。

> **回收是「引用感知」的**：仍被任务 venv 依赖的版本一律跳过（venv 的 `bin/python` 只是指向池内目录的 shim，删了 venv 当场报废）。若所有超限候选都被引用，则**一个都不删**、只告警——宁可池暂时超红线，也不静默弄废用户 venv。此时需等 `.venvs` 到期被 TTL 清扫，或调大 `INTERPRETER_TOTAL_GB`。详见 [`docs/operations.md`](operations.md)「解释器缓存池运维」。

> ⚠️ **不要**把 `UV_PYTHON_INSTALL_DIR` 设成 `WORK_DIR` 的子目录（如 `/data/tasks/interpreters`），否则会被 TTL 清扫误删。

#### 并发模型（NFR-16 / D13）

多任务并发首次请求同一版本时，执行器保证**该版本只下载一次**：

- **per-version 锁**：同版本请求串行化，先到者下载，后到者等待；
- **全局单下载队列**：任意时刻全局至多一个 in-flight 下载（避免多版本并发下载打满带宽）；
- 等待者阻塞至下载完成后走"缓存命中"分支复用，**不重复下载、不产生目录写竞争**。

#### compose 配置（已内置，默认即可用）

根 `docker-compose.yml` 已为两个执行器声明池目录与命名卷，**默认无需改动**：

```yaml
services:
  executor-python:
    environment:
      UV_PYTHON_INSTALL_DIR: /data/interpreters   # 独立于 WORK_DIR
      UV_PYTHON_INSTALL_MIRROR: ${UV_PYTHON_INSTALL_MIRROR:-}   # 留空 = 在线主路径
      INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS: ${INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS:-300}
      INTERPRETER_SINGLE_VERSION_MB: ${INTERPRETER_SINGLE_VERSION_MB:-250}
      INTERPRETER_TOTAL_GB: ${INTERPRETER_TOTAL_GB:-4}
      PYTHON_RUNTIME_VERSION_MIN: ${PYTHON_RUNTIME_VERSION_MIN:-3.7}
      PYTHON_RUNTIME_VERSION_MAX: ${PYTHON_RUNTIME_VERSION_MAX:-3.14}
    volumes:
      - executor_python_data:/data/tasks          # 任务工作目录（受 TTL 清扫）
      - interpreter_cache:/data/interpreters      # 解释器缓存池（豁免 TTL）
  executor-node:
    environment:
      UV_BIN: ${UV_BIN:-}                          # 留空 = 自动解析（desktop 注入内置 uv）
      UV_PYTHON_INSTALL_DIR: /data/interpreters
      # …同名变量同义
    volumes:
      - executor_node_data:/data/tasks
      - interpreter_cache:/data/interpreters       # 与 python 执行器共享同一卷

volumes:
  interpreter_cache:
```

> **⚠️ 两个执行器基底 libc 不同，解释器产物不可互换**：`executor-python` 基于 `python:3.12-slim`（Debian/**glibc**，池目录用 `linux-x86_64-**gnu**`），`executor-node` 基于 `node:24-alpine`（Alpine/**musl**，用 `linux-x86_64-**musl**`）。**共卷是安全的**（uv 按平台分量过滤，非本平台条目被安全跳过——实测池内混放时 `uv python list --only-installed` 仍 exit 0），但**离线预填时须两个 libc 各放一份**，否则其中一个执行器探测不到该版本。详见 [`OFFLINE-PROVISIONING.md`](design/python-task-upload-and-multiversion/OFFLINE-PROVISIONING.md) §5.4。

> **⚠️ 池内同平台损坏条目会拖垮整份清单**：一个"目录名看着对、但 uv 查询其版本失败"的条目，会让 `uv python list --only-installed` **整条 exit 2**；执行器随即 fail-safe 上报**空清单**（正常版本其实仍可用，只是上报被拖垮，管理台该执行器 `interpreters` 列变空）。预填后务必按 runbook §3.5 三关验证，**只把验证通过的解释器放进生产池**。详见 runbook §5.5 / §7.5。

**启用内网镜像（可选模式 A）**：在 `.env` 设 `UV_PYTHON_INSTALL_MIRROR=https://mirror.internal/...` 后 `docker compose up -d`。

**启用离线预填（可选模式 B）**：

```bash
# 1) 在能联网的机器上按 runbook 备好池目录（含 3.7 时必做）
#    步骤见 docs/design/python-task-upload-and-multiversion/OFFLINE-PROVISIONING.md
# 2) 确认卷名（compose 会加项目名前缀）
docker volume ls | grep interpreter_cache
# 3) 拷入卷
docker run --rm -v autocodeflow_interpreter_cache:/pool \
  -v "$PWD/seed/interpreters:/seed:ro" alpine sh -c 'cp -a /seed/. /pool/ && chmod -R a+rX /pool'
# 4) 重启执行器并验证
docker compose restart executor-python
docker compose exec executor-python uv python list --only-installed
```

> 池内文件须对非 root 的 `appuser` **可读可执行**（执行器容器以 `appuser` 运行）。若预填后报 `Permission denied`，补 `chmod -R a+rX`。

**多副本（HA）**：`docker-compose.ha.yml` 无需改动——`interpreter_cache` 定义在基线文件，admin-api 多副本与执行器解释器缓存无耦合；执行器不随 `--scale` 扩展，池仍是每台执行器一份（符合"同宿主复用同一解释器层"语义）。执行器横向扩容时每台各有独立池，各自按需下载或各自预填。

**观测点**：执行器启动/心跳上报 `interpreters` 清单（缓存池已装版本），管理台「执行器」列表可见；任务执行详情页展示 `interpreter_unavailable` 分因与 `result.interpreter` 快照。

## 多副本（HA）部署（DEP-HA-1）

admin-api 无状态层支持水平扩展：多实例行为一致性（渠道配置落库读穿、调度 Leader 恰一、灰度租约、outbox 恰一次派发）已由 ARCH-31 闭环并真机验证（`npm run test:arch31-multi-instance` 15/15、`npm run test:arch31-outbox-dup` 13/13）。本段给出部署菜谱与约束。

> **适用边界（E-1）**：`docker-compose.ha.yml` 只解决**应用层**（admin-api）多副本
> ——postgres 与 redis 在本 compose 中仍是**单实例单点**（数据库/缓存故障时所有
> 副本同时不可用）。本 override 不是数据层 HA。生产级数据层方案：
> - PostgreSQL：云 RDS 主从 + 自动故障切换，或自建 PG 流复制 + Patroni（compose
>   中的 `postgres-replica` 仅为演示只读路由联调用，**不做真流复制**）；
> - Redis：Sentinel 或 Cluster（应用侧已有 fail-open 降级：Redis 不可用退化为
>   DB 条件 UPDATE claim 兜底，但队列/锁语义会降级）；
> - admin-web/nginx 同为单点（入口可用云 LB 或多副本 nginx 解决）。

### 何时需要

- 单实例 CPU/内存水位长期偏高（任务派发、回调写入、SSE 推送为的主要负载）；
- 滚动重启不中断服务（一台重启时另一台继续接流量）。

### 步骤

```bash
# 1. 多副本启动（--scale 指定副本数；override 负责清空宿主端口 + 共享 uploads 卷）
docker compose -f docker-compose.yml -f docker-compose.ha.yml up -d --scale admin-api=2

# 2. 验证：经 admin-web（nginx）访问，请求应轮询命中两个副本
curl -si http://localhost/api/health | grep -i x-upstream   # X-Upstream 取证头显示实际命中的容器
npm run test:ha-compose                                     # 真机自检：多副本轮询断言（4/4）

# 3. 回到单副本
docker compose -f docker-compose.yml -f docker-compose.ha.yml up -d --scale admin-api=1
```

要求 Docker Compose v2.24.3+（`docker-compose.ha.yml` 使用 `ports: !reset []` 清空基线的 `127.0.0.1:3105:3105` 宿主端口发布——多副本共用宿主端口必冲突，流量统一走 admin-web 内置 nginx 反代）。

### nginx 侧行为（infra/nginx/default.conf，DEP-HA-1 已改）

- 上游为「变量 + 运行时再解析」形态：`resolver 127.0.0.11 valid=10s`（Docker 内嵌 DNS）+ `set $admin_api_upstream admin-api:3105`，两个 proxy_pass 位置（通用 `/api/`、SSE 专用位置）全部走变量（F-4：`/socket.io/` 块已删除，全仓无 WebSocket 实际使用）；
- `--scale` 出的多副本容器 = 服务名多条 A 记录，nginx 每请求轮询命中（自检实测 20 请求命中 2 副本，12:8）；容器重建 IP 漂移后 10s 内收敛，**滚动重启无需重启代理**；
- 响应带 `X-Upstream: <ip>:3105` 取证头（`always`，内网信息），排障可定位实例、自检据此断言轮询；
- 单副本部署行为不变（一条 A 记录 = 原直连语义）。

### 约束与建议

| 项 | 说明 |
|---|---|
| 调度 Leader 恰一 | cron 调度由 ARCH-31 Leader 选举保证不会双跑，无需运维动作 |
| 限流计数器 | `THROTTLE_*` 为进程内存态，多副本按实例独立计数；依赖精确限流阈值时建议入口层（云 LB/网关）统一限流 |
| uploads 一致性 | override 已为两副本挂同一命名卷 `admin_uploads:/app/uploads`；经实例 A 上传的应用包/artifact 对实例 B 可见 |
| 执行日志 | `LOG_STORAGE_DRIVER=db`（默认）存 PG 天然一致；切 `s3`（rustfs profile，S3 兼容）同样共享 |
| 会话/令牌 | JWT 无状态校验 + OIDC state 为 HMAC 签名 cookie，多副本无需共享会话存储 |
| 入口单点 | nginx/admin-web 仍为单容器；入口级高可用用云 LB 或 K8s Ingress 前置 |
| 升级 | 拉新镜像后 `up -d --scale admin-api=2` 逐副本替换；迁移在副本启动时幂等执行，多副本同刻启动由「空库多实例种子竞态」防护兜底 |

## 执行器 pull 派发模式（NAT 回连，ARCH-32 / ADR-015 + ARCH-33 / ADR-016）

默认 **push** 派发要求执行器接受中心端入站连接。执行器位于多层 NAT 内（无公网 IP、不可端口映射）时，设 **pull 模式**即可零入站接入：执行器只用出站连接（长轮询取件 + 心跳 + 回调，同一方向），只要出站能访问中心端 URL（心跳已要求）即可收任务。

> **ARCH-33（ADR-016）起，pull 通道同时承载控制面。** ADR-015 只把「任务派发」搬上了 pull；部署/停止/卸载/配置热更新/终止执行/包推送这些**中台主动拨入执行器**的调用仍是入站 POST，在公网中台 + 内网执行器拓扑下必然超时（生产实证：`app_deployments.statusMessage = "Failed to reach executor after 3 attempts: timeout of 30000ms exceeded"`）。ADR-016 把它们改为经 pull 响应的 `commands` 字段下发，执行器本地回环执行。**协议 v2** 起生效。

### 使用步骤

```bash
# 1. 执行器侧：启动时设 EXECUTOR_PULL_MODE=true（executor-node / executor-python 同名变量）
#    重启后重注册自动上报 dispatchMode=pull + protocolVersion（>=2 即可启用控制面 pull，当前最新为 9），管理台执行器列表可见
# 2. 中心端（可选调参，默认即工作）：
#    EXECUTOR_PULL_WAIT_MS=25000   # 长轮询等待窗口，须 < 反代 60s 读超时
#    EXECUTOR_PULL_TTL_MS=900000   # 任务载荷过期丢弃阈值（15min）
#    EXECUTOR_CMD_TTL_MS=1800000   # 控制命令载荷过期阈值（30min，长于任务——丢命令无兜底）
# 3. 触发任务：调度侧选择语义（分组/标签/亲和/loadScore/占坑）与 push 完全一致
```

### 语义与边界

| 项 | 说明 |
|---|---|
| 选择语义 | 与 push 逐字节一致——仅传输层分支：占坑成功后载荷入 Redis 队列 `acf:pull:{executorId}`，执行器长轮询取走 |
| 派发时延 | 执行器空闲即挂长轮询（25s 窗口），载荷入队后 ≤500ms 被取走 |
| 零行为变化 | 不设 `EXECUTOR_PULL_MODE` 的执行器默认 push，存量部署不受影响 |
| 多副本（HA） | 队列在共享 Redis，任意 admin-api 副本可应答拉取——与 DEP-HA-1 轮询负载均衡天然兼容 |
| never-pulled 兜底 | 执行器长期不拉取：载荷超 TTL 丢弃；执行行由既有 stale sweep 收敛（失败→重试预算） |
| 广播/钉死 | broadcast 对 pull 执行器逐台入队；pinning 到 pull 执行器同样生效 |
| 真机验证 | `npm run test:pull-dispatch`——执行器地址设不可达值跑通触发→取件→执行→回调全链（9/9），成功本身即零入站依赖的证明 |

### 控制面 pull 通道（ARCH-33 / ADR-016）

| 项 | 说明 |
|---|---|
| 命令队列 | `acf:cmd:{executorId}`，与任务队列 `acf:pull:{executorId}` **物理分离**——任务派发这条已验收链路的语义逐字节不变，命令的更长 TTL 与批量语义互不污染 |
| 命令类型 | **封闭枚举**六类：`deploy` / `app-stop` / `app-uninstall` / `config-reload` / `kill-execution` / `update-package`。本地路径由执行器按类型**自行构造**，绝不接受中台下发的自由路径 |
| 协议门禁 | 仅当执行器上报 `protocolVersion >= 2` 才下发 `commands`。v1/未上报的执行器会**静默忽略**该字段——中台若照发会把「静默丢弃」误判成「投递成功」，故退回 push（失败可见） |
| 满载仍可运维 | 执行器长轮询时上报 `freeSlots`；`0` = 满载 → 服务端**只发命令、不出队任务**（取走也没槽位跑，等于把瞬态容量问题固化成执行失败）。旧实现在满载时连轮询都不发，控制命令永远送不到 |
| 结果上报 | `POST /api/executors/command-result`（best-effort，仅可观测性）。**业务终态另有通道**：deploy 靠 `/app-deployments/heartbeat` 收敛，update-package 靠 `push-result` |
| kill 通知 | **ADR-016 起对 v2 pull 执行器可达**（走命令队列）。此前 best-effort 入站对 NAT 执行器不可达，只能依赖执行器自身硬超时；现在队列不可达时仍回落既有 fail-open 语义 |
| 同步→异步 | `deploy`/`stop`/`uninstall`/`kill` 无损失；`config-reload` 与 `update-package` 失去同步结果，接口如实返回 `queued: true`（**不谎报成功**），终态看执行器上报 |
| python 能力缺口 | python 执行器只有 `config-reload` / `kill-execution` 两个本地路由；`deploy`/`app-stop`/`app-uninstall`/`update-package` 是 node-only（`protocol.json` 的 `executorNodeOnly` 段已登记）。python 收到这四类**如实回报 unsupported**，而非回环打一个必然 404 的请求。这是**既有**缺口，不是本改动引入的回归 |
| 日志回填 | `GET api/logs/:id` 属**读**方向，单向 pull 通道载不了响应体——**明确不在本机制范围内**。NAT 执行器维持既有降级路径（终态回调携带日志尾部） |
| 升级顺序 | 无约束：中台先升级 → 旧执行器回落 push（行为不变）；执行器先升级 → 上报 v2，旧中台忽略该字段（行为不变） |
| 桌面端开关 | 设置页 → **网络 & 地址** → 「回连模式」。桌面的典型部署「公网中台 + 内网办公机」下办公机在 NAT 后没有可填的公网地址，push 必然超时——回连模式是该拓扑的唯一正解。落 `config-store.pullMode`，经 `buildExecutorChildEnv` 下发 `EXECUTOR_PULL_MODE=true`，保存即重启内核生效；缺省 `false`（旧配置文件由 schema default 补齐，升级后行为不变） |

---

## 应用部署亲和与派发策略 deploymentPolicy（ARCH-35 / FEAT-22）

> 本节描述「任务应该派给哪台执行器」时**应用部署归属**的参与方式。单一事实源
> 是 `apps/admin-api/src/modules/executor/executor-deployment-affinity.util.ts`
> 与 `executor.service.ts` 的模式解析；本文与其实现同步（2026-10 快照）。

### 背景

任务执行不依赖执行器本地是否部署过该应用（git/glue/zip 各 codeSource 都由
执行器自行拉取到 per-execution 临时目录），因此「部署在哪台」默认只是**调度
偏好**而非硬过滤。但如果完全不感知部署归属，就会出现「应用只部署在执行器 A，
任务却跑到执行器 B」的生产事故（2026-09-23，ARCH-35 的动因）。`deploymentPolicy`
把「部署归属」以两档强度纳入派发。

### 取值与层级

| 层级 | 字段/变量 | 取值 | 说明 |
|---|---|---|---|
| 任务级 | `deploymentPolicy`（CreateTaskDto / PATCH） | `strict` / `prefer` / `null` | 省略或 `null` = 跟随全局；PATCH 省略 = 保留，显式 `null` = 回到跟随全局 |
| 全局 | `EXECUTOR_DEPLOYMENT_POLICY`（admin-api 环境变量） | `prefer`（默认）/ `strict` | 见 configuration.ts 的 `deploymentPolicy` |
| 总开关 | 执行器 `preferDeployedExecutor` | `true`（默认）/ `false` | `false` 时部署感知**整体下线**——软偏好与 strict 约束都不生效，`deploymentPolicy` 只在开关开启时有意义 |

派发优先级链（从高到低）：`executorId` 钉死 > `executorAppName` >
deployment 约束/偏好 > 全机队负载评分。deployment 感知**不改变**既有
分组/标签/解释器过滤与 `loadScore` 评分，只调整候选集或候选顺序。

### prefer（默认，软偏好）

对**已按负载评分排好序**的候选列表做一次**稳定分区**：

- 匹配键：该应用 `app_deployments` 中 `status=running` 的部署行，
  `executorId` 精确命中优先，`executorAddress` 兜底（存量行无 id、设备重注册
  id 变地址不变）。
- 部署命中的候选整体前置，组内保持原评分顺序（最优负载仍是首选）；
- 命中设备接不了（满载/离线/被过滤）→ 平滑降级回全机队按序占坑。
- 注意：prefer **不绕开**全机队 Top-K 截断——负载高的部署设备可能根本不在
  候选池里。不能容忍这个盲区的场景请用 strict。

### strict（硬约束，排队不换机）

任务关联应用存在「用户显式指定过设备」的部署行时，候选集**直接收窄**为这些
设备（`id IN (...) OR address IN (...)` 的 ONLINE 查询，绕开 Top-K 截断盲区）：

- 状态口径：`running` / `stopped`（once 跑完即 stopped，必须计入）/
  `upgrading` 三态计入；`failed` / `pending` / `deploying` **不计入**；
- 集合内仍走既有 group/tags/解释器过滤 + 负载评分 + 原子占坑链；
- 集合内全部不可派发（离线/满载/被过滤）→ 抛 `DeploymentConstraintWaitError`
  → 任务置 **WAITING 排队**（不烧重试预算，10s sweep 唤醒重试），
  **绝不静默换机**——这正是「部署到哪台就只在哪台跑」的直觉语义；
- 解除出口：删除部署行（`DELETE /app-deployments/:id`，仅终态行可删）。

### 版本跟随（FEAT-22 方案 B）

派发命中部署设备时，任务执行改用**该设备部署行记录的当版包**
（`deployedVersion` → `application_versions.snapshot.packageUrl`，设备上是什么
版本就跑什么版本），与 strict 组合即闭环「指定机器 + 指定版本」；未命中部署
设备（含 prefer 降级回全机队的设备）跑应用**当前版本**。同一设备多行部署时：
id/address 匹配 → running 行优先 → 同状态取 `deployedAt` 最新 → 无版本痕迹
（legacy 行）回退当前版。

### 灰度与可观测性

strict 对存量任务是有行为变化的硬约束，建议灰度：单实例置
`EXECUTOR_DEPLOYMENT_POLICY=strict`，观察 admin-api 日志 `dispatch.decision`
中的 `deploymentConstraint` 字段（strict 候选集收窄取证）与 `source` 字段
（`task` = 任务级覆盖 / `global` = 全局默认），确认派发落点符合预期后再全量。
