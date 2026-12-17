# 部署资产索引

> **受众**：负责部署与运维 AutoCodeFlow 的工程师 · **状态**：稳定 · **最后核对**：2026-12-17

本目录汇总 AutoCodeFlow 的可复用部署模板、跨网隧道配置与执行器预检脚本。通用生产配置（环境变量详解、HTTPS、数据库调优、监控告警、升级回滚）请以核心手册为准，本页作为选型导航与速查入口。

## 文档与资产导航

| 路径 | 用途 |
|------|------|
| [部署指南](../docs/deployment.md) | 完整生产部署手册（架构选型、环境变量、HTTPS、高可用、安全加固与升级） |
| [运维手册](../docs/operations.md) | 日常运维、备份恢复、扩容评估、审计校验与故障排查 |
| [单机与跨网参考方案](DEPLOYMENT-REFERENCE.md) | 控制面单机部署 + 外部执行器（局域网 push / 跨网 pull）完整拓扑与步骤 |
| [frp 跨网接入指南](frp/README.md) | 无公网 IP 中台经 VPS `frps` 暴露域名的配置模板与自检脚本 |
| [gost 跨网接入指南](gost/README.md) | 基于 `gost` smux 隧道的跨网方案（应用层心跳，可与 frp 并行平滑切换） |
| [本地配置目录说明](local/README.md) | 存放具体环境真实配置的忽略目录（`.gitignore` 排除，切勿提交密钥） |
| `deploy/executor-preflight.sh` | 外部执行器装前 6 项连通性预检脚本（只读，不修改目标机状态） |

---

## 统一部署入口（`deploy.sh`）

仓库根目录的 `./deploy.sh` 支持 **Docker（默认）** 与 **源码 systemd** 两种模式，共用根 `.env` 配置，并在健康检查失败时**默认自动回滚**到上一可用清单（可通过 `--no-auto-rollback` 关闭）。

前置要求：Docker 模式下需 Docker Compose `>= 2.24.3`（覆盖层使用 `!override` / `!reset` 语法）；源码生产模式需 Linux + root 权限 + systemd。

### 常用部署与运维命令

```bash
# 部署前环境体检（支持 --json 供自动化消费）
./deploy.sh doctor

# 源码模式试跑（仅打印步骤，不修改系统）
./deploy.sh --mode source --env production --dry-run

# 源码模式生产部署（高频短任务执行器推荐，避免容器 fork 开销）
sudo ./deploy.sh --mode source --env production

# Docker 模式生产部署（叠加单机覆盖层与外置执行器策略）
./deploy.sh --mode docker --env production --build \
  --project acf \
  --overlay docker-compose.local.yml,docker-compose.no-executor.yml

# 日常运维子命令（已有自定义栈时务必附带 --project 与 --overlay）
./deploy.sh status --project acf --overlay docker-compose.local.yml
./deploy.sh health --project acf --overlay docker-compose.local.yml
./deploy.sh logs admin-api --project acf --overlay docker-compose.local.yml
./deploy.sh restart admin-api --project acf --overlay docker-compose.local.yml
./deploy.sh rollback --project acf --overlay docker-compose.local.yml
```

完整参数与逃生开关可通过 `./deploy.sh --help` 查看。

---

## Docker Compose 文件矩阵

根目录提供基线编排文件与 8 个按需叠加的覆盖层，另有 `infra/` 供本地源码开发使用：

| 文件 | 适用场景 | 核心作用 |
|------|----------|----------|
| `docker-compose.yml` | 完整生产基线 | 启动 PG 16、Redis 7、admin-api、admin-web、双执行器、双私服；可选 profile：`monitoring`、`backup`、`rustfs`、`replica` |
| `docker-compose.local.yml` | 单机复用宿主 `:80` | 将 `admin-web` 改绑 `:8088`、`admin-api` 限回环 `:3105`，并只读挂载 `./artifacts` 供执行器安装包下发 |
| `docker-compose.no-executor.yml` | 控制面与执行器分离 | 将本机 `executor-node` / `executor-python` 收进 `on-host-executor` profile，默认不启动 |
| `docker-compose.ha.yml` | `admin-api` 多副本 | 清空 `admin-api` 宿主直连端口、挂载共享 `admin_uploads` 卷，经 `admin-web` 内置 nginx 轮询转发 |
| `docker-compose.staging.yml` | 预发/测试环境 | 容器内存、Node 堆上限与任务内存限额成组下调，默认启用 `debug` 日志 |
| `docker-compose.secure.yml` | Python 沙箱加固 | 为 `executor-python` 开启 `TASK_SANDBOX=bwrap`（需先验证宿主内核放行非特权 userns） |
| `docker-compose.frp.yml` | 跨网接入（frp） | 在 `frp` profile 下运行 `frpc`，直连容器内 `admin-web:80` |
| `docker-compose.gost.yml` | 跨网接入（gost） | 在 `gost` profile 下运行 `gost` 客户端，读取 `deploy/local/gost-client.yml` |
| `docker-compose.demo.yml` | 一键本地演示 | 仅由 `./scripts/demo.sh` 内部调用，绑定回环并隔离 `.env.demo`，勿手动裸启 |
| `infra/docker-compose.yml` | 本地源码开发 | 仅启动绑定 `127.0.0.1` 的 PostgreSQL 16 与 Redis 7 |

典型叠加示例：

```bash
# 多副本 admin-api（HA）
docker compose -f docker-compose.yml -f docker-compose.ha.yml up -d --scale admin-api=2

# 启用监控栈（Prometheus / Grafana / Alertmanager / Loki）
docker compose --profile monitoring up -d

# 先验证宿主支持 bwrap 再启用安全加固层
docker compose -f docker-compose.yml -f docker-compose.secure.yml \
  exec executor-python bwrap --ro-bind / / --dev /dev --proc /proc --unshare-all --share-net echo bwrap-ok
```

---

## 外部执行器接入速查

当控制面不运行本机执行器、外部机器通过局域网或公网域名接入时，按以下三步操作（详见 [单机与跨网参考方案](DEPLOYMENT-REFERENCE.md)）：

1. **在中台生成执行器安装包**（修改 `executor-node` 代码后需重新生成）：

```bash
bash scripts/bundle-executor-artifact.sh   # 输出 artifacts/executor-node.tar.gz
```

2. **在目标执行器主机做连通性预检**（检查 DNS、TCP、TLS 有效期、`/api/health/ready`、`install.sh` 与 `/api/executors/pull` POST 可达）：

```bash
bash deploy/executor-preflight.sh https://<ACF_DOMAIN>     # 跨网 pull 模式
bash deploy/executor-preflight.sh http://<LAN_IP>:8088     # 局域网 push 模式
```

3. **六项全绿后执行安装**（也可从管理后台「执行器 → 安装向导」直接复制）：

```bash
# 局域网（push：控制面主动连执行器）
curl -fsSL 'http://<LAN_IP>:8088/api/executors/install.sh' | bash -s -- \
  --api-url 'http://<LAN_IP>:8088' --secret '<EXECUTOR_SECRET>'

# 跨网 / NAT 后（pull：执行器长轮询，无需入站端口）
curl -fsSL 'https://<ACF_DOMAIN>/api/executors/install.sh' | bash -s -- \
  --api-url 'https://<ACF_DOMAIN>' --secret '<EXECUTOR_SECRET>' --pull
```

---

## 关键运维要点

- **健康探针口径**：编排与负载均衡请探测 `/api/health/ready`；`/api/health` 在尚无在线执行器时会处于降级/非健康态，第一台执行器完成心跳后自动恢复。
- **上游自愈与单源 nginx**：`apps/admin-web/nginx.conf` 已配置容器内嵌 DNS `resolver 127.0.0.11 valid=10s` 与变量化 `proxy_pass`，重建或扩容 `admin-api` 后会自动收敛（`infra/nginx/default.conf` 为测试用逐字镜像副本，改动须以 `apps/admin-web/nginx.conf` 为准）。
- **域名与前端镜像**：前端静态资源默认走同源 `/api` 代理，切换域名无需重新构建 `admin-web` 镜像；修改 `.env` 中的 `CORS_ORIGINS`、`ADMIN_WEB_ORIGIN`、`ADMIN_API_URL` 或 `API_BASE_URL` 后需重建 `admin-api` 容器使其生效。
- **配置与密钥隔离**：仓库内所有 `deploy/` 模板仅使用 `<ACF_DOMAIN>`、`<VPS_IP>`、`<LAN_IP>` 等占位符；真实域名、站点配置放 `deploy/local/`，密钥一律保存在根 `.env`（`chmod 600`），两者均已被 `.gitignore` 忽略。
