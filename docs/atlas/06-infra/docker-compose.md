# docker-compose 逐服务拆解
> 所属: docs/atlas/06-infra · 最后核对: 2026-12-04 · 对应代码: [根 Compose](../../../docker-compose.yml)、[开发环境 Compose](../../../infra/docker-compose.yml)

## 怎么用

首次部署按[部署指南](../../deployment.md#必填环境变量)准备根目录 `.env`。已有实例先看[升级步骤](../../operations.md#升级-runbook)，不要用模板覆盖已有配置。

```bash
docker compose config --quiet   # 仅验证根 Compose 配置能否解析，不启动服务
./deploy.sh --mode docker --env production --build --dry-run
```

预览不等于实际部署。确认项目名、覆盖层和备份后，再按[部署脚本说明](../../deployment.md#一键部署推荐p0)执行。`rustfs`、`replica`、`backup` 和 `monitoring` 按需启用。

根 compose 网络：`autoflow-internal`（`internal: true`，服务间通信）+ `autoflow-public`（对外）。日志统一 `json-file`，`max-size 10m / max-file 5`。

## 服务清单（根 docker-compose.yml，20 个）

### postgres（基础设施）
- 镜像 `postgres:16-alpine`；env `POSTGRES_USER/PASSWORD/DB`；卷 `postgres_data`；`mem_limit 1g`、`shm_size 256mb`（审计聚合与迁移索引需要）。
- healthcheck `pg_isready -U $POSTGRES_USER`（10s/5 次.retry，start_period 30s）；仅 internal 网络。

### postgres-replica（profile: `replica`，ARCH-24）
- 同镜像；**演示形态**：不做真流复制，只提供可连空实例供联调 `DB_READ_REPLICA_URL` 的读写路由。真实读副本用云 RDS / PG 流复制。无端口映射。

### redis（基础设施）
- 镜像 `redis:7-alpine`；卷 `redis_data`；healthcheck 为 exec 形态 `['CMD','redis-cli','-a','${REDIS_PASSWORD}','ping']`（M-2：带密码鉴权，密码作为独立 argv 传入避免引号问题）；`requirepass` 强制（`REDIS_PASSWORD` 走 `:?` 显式注入）；deploy 限额 256M/0.5 CPU。

### admin-api（核心）
- build `./apps/admin-api`；端口 `127.0.0.1:3105:3105`（E-03：loopback-only，禁止 `0.0.0.0` 直暴）；`mem_limit 768m`。
- env：DB 指向 `postgres`、Redis 指向 `redis`、`JWT_SECRET/JWT_REFRESH_SECRET/EXECUTOR_SECRET`、`CORS_ORIGINS/ADMIN_WEB_ORIGIN`、`AI_PROVIDER`、`LOG_STORAGE_*`（driver db|s3）、`INITIAL_ADMIN_EMAIL/PASSWORD` 等（全表见 [env-vars.md](env-vars.md)）。
- **depends_on：postgres + redis 均 `service_healthy`**；healthcheck `wget http://localhost:3105/api/health/live`（start_period 60s）。
- **追踪**：默认关闭。在根 `.env` 中设 `OTEL_ENABLED=true` 只记录本地 span 日志；如需导出，还要将 `OTEL_EXPORTER_OTLP_ENDPOINT` 指向容器可访问的外部 OTLP/HTTP 收集器。容器中的 `localhost` 指向容器自身。根 Compose 不包含 Jaeger 服务，详见[可观测性指南 §6.2](../../observability/README.md)。

### admin-web（入口）
- build `./apps/admin-web`；端口 `80:80`；**depends_on：admin-api `service_healthy`**。
- env：`REACT_APP_API_URL`、`VITE_API_URL_INTERNAL/EXTERNAL`；镜像内置 nginx（`apps/admin-web/nginx.conf`）做 SPA + 反代；healthcheck `wget http://localhost/health`（nginx 直返 200 'ok'）。

### executor-python
- build `./apps/executor-python`；端口 `127.0.0.1:8001:8001`；`mem_limit 1G`。
- env：`APP_NAME=executor-python-1`、`PORT=8001`、`REQUIRE_TOKEN=true`（S9 fail-closed）、`EXECUTOR_ADDRESS=executor-python:8001`、`ADMIN_API_URL=http://admin-api:3105`、`PYPI_REGISTRY_URL=http://registry-pypi:8003/simple/`。
- **SEC-07 最小权限双闸**：`cap_drop: ['ALL']` + `security_opt: no-new-privileges:true`（镜像已 non-root）。卷 `executor_python_data:/data/tasks`；depends_on admin-api healthy；healthcheck `python -c urllib… http://localhost:8001/health`。

### executor-node
- build `./apps/executor-node`；端口 `127.0.0.1:8002:8002`；`mem_limit 1G`。
- env 同 python 侧对应项，另有 `MAX_CONCURRENT_TASKS=10`、`NPM_REGISTRY_URL=http://registry-npm:4873`、`PYTHON_REGISTRY_URL=http://registry-pypi:8003/simple/`；`cap_drop`/`no-new-privileges` 同上。
- 卷 `executor_node_data:/data/tasks`；depends_on admin-api healthy；healthcheck wget `http://localhost:8002/health`。

### registry-pypi
- build `./apps/registry-pypi`；端口 `127.0.0.1:8003:8003`；env `REGISTRY_USER/PASS`、`PACKAGES_DIR=/data/packages`；卷 `pypi_data`；healthcheck urllib 打本机 `/health`。

### registry-npm
- 镜像 `verdaccio/verdaccio:5`；端口 `127.0.0.1:4873:4873`；卷 `npm_data:/verdaccio/storage` + `./apps/registry-npm/config.yaml:/verdaccio/conf/config.yaml:ro`。
- healthcheck 必须打 **`http://127.0.0.1:4873/-/ping`**——verdaccio 5 只监听 IPv4，容器内 `localhost` 先解析 `::1` 导致恒 unhealthy（R8 实爆）。

### rustfs（profile: `rustfs`，2026-10-29 替代 MinIO）
- 镜像 `rustfs/rustfs:1.0.4@sha256:ed9210…dcc2`（CIR-05：钉 manifest list digest；Apache-2.0）；端口 `127.0.0.1:9000`（S3 API）、`127.0.0.1:9001`（Console）；卷 `rustfs_data:/data/rustfs0` + `rustfs_logs:/app/logs`；env `RUSTFS_VOLUMES=/data/rustfs0`、`RUSTFS_ADDRESS`、`RUSTFS_CONSOLE_ADDRESS/ENABLE`、`RUSTFS_ACCESS_KEY/SECRET_KEY`、`RUSTFS_OBS_LOG_DIRECTORY=/app/logs`；healthcheck `curl -fsS http://127.0.0.1:9000/health`。
- **以非 root `10001:10001` 运行**：命名卷首次创建属主是 root，必须先 chown——compose 里的 `volume-permission-helper`（`alpine:3.20` 钉 digest，`restart: "no"`）跑 `chown -R 10001:10001`，`rustfs` 用 `depends_on: condition: service_completed_successfully` 等它退出 0 才启动。
- `RUSTFS_SECRET_KEY` **无默认值**（缺失即启动失败）。admin-api 的 S3 客户端**不变**（仍是 npm `minio` 包）；启用后把 `LOG_STORAGE_DRIVER=s3`。日志对象回收由 admin 侧 WIKI-LOG-S3GC 每日 03:35 承担（随 `LOG_RETENTION_DAYS` 同源到期、单轮上限余量次轮续收），bucket 生命周期降级为可选兜底（NETOPT-8⑤，与 docs/operations.md「S3/RustFS 日志对象生命周期」同口径）。
- ⚠ **数据不可原地迁移**：MinIO 磁盘格式兼容是 RustFS 的 preview 构建，旧 `minio_data` 卷不能复用；历史日志走 `mc mirror`（S3 侧复制）或按 30/90 天保留期自然过期——见 docs/operations.md「MinIO → RustFS 迁移」。

### pg-backup（profile: `backup`，M-1）
- 镜像 `postgres:16-alpine`（复用 pg_dump）；卷 `backup_data:/backup`；挂载 `scripts/pg-backup.sh`（只读）为入口脚本，`scripts/pg-backup-entrypoint.sh` 把 `BACKUP_SCHEDULE`（busybox crond，缺省每日 02:00）写进 crontab 后前台跑 crond。
- 备份保留 `BACKUP_RETENTION_DAYS`（缺省 30）天；depends_on postgres `service_healthy`。脚本带 `-o pipefail` + 最小尺寸校验（NETOPT-4），pg_dump 失败不会伪装成空备份成功。

### monitoring 栈（profile: `monitoring`，M-3/M-4，8 服务）
- `prometheus`（`prom/prometheus:v2.53.0`，127.0.0.1:9090，卷 `prometheus_data`）+ `grafana`（11.1.0，127.0.0.1:3000，卷 `grafana_data`；管理口令 `GRAFANA_ADMIN_PASSWORD` 走 `:?` 显式注入，无 admin 弱缺省）+ `alertmanager`（v0.27.0，127.0.0.1:9093）。
- `alertmanager-hmac-proxy`（OBS-02 加签侧车）：镜像 `node:24-alpine`，只读挂载 `scripts/alertmanager-hmac-proxy.mjs`，**不映射宿主端口**（仅 `autoflow-internal` 可达），`restart: 'no'`——未配置 `ALERT_WEBHOOK_SECRET` 时 fail-closed 退出而非重启刷屏（`docker compose logs alertmanager-hmac-proxy` 可见）。
- `postgres-exporter` / `redis-exporter`（基础设施指标，仅 internal 网络）；`loki`（3.0.0，127.0.0.1:3100，卷 `loki_data`）+ `promtail`（经宿主 `/var/run/docker.sock` 聚合全部容器日志；`cap_drop: [ALL]` + `read_only: true` + tmpfs /tmp 最小加固，positions 由 tmpfs 承载）。
- 启用：`docker compose --profile monitoring up -d`；配置文件在 `config/monitoring/`。告警进平台通知渠道的链路 `Alertmanager → alertmanager-hmac-proxy（加签）→ POST /api/alerts/webhook` 已接线，接线与排障见 docs/deployment.md「监控」段 + docs/observability/README.md §3.5。

## 卷清单（14 个命名卷）

`postgres_data` `redis_data` `pypi_data` `npm_data` `executor_python_data` `executor_node_data` `admin_uploads`（基础栈）· `rustfs_data` `rustfs_logs`（rustfs）· `backup_data`（pg-backup）· `prometheus_data` `grafana_data` `loki_data`（monitoring）· `interpreter_cache`（python_task_multiversion：解释器缓存池，executor-python 与 executor-node 共享，豁免 TTL 清扫，见 docker-compose.yml 内注释）

## 依赖链（depends_on 汇总）

```text
postgres(healthy) ─┐
                   ├─► admin-api(healthy) ─┬─► admin-web
redis(healthy) ────┘                       ├─► executor-python
                                           └─► executor-node
registry-pypi / registry-npm：无 depends_on 约束（执行器经内网访问）；rustfs 例外——`depends_on: volume-permission-helper: condition: service_completed_successfully`（非 root 10001:10001 运行，卷必须先 chown）
```

## infra/docker-compose.yml（本地开发）

- 仅 `postgres`（`127.0.0.1:5432`）+ `redis`（`127.0.0.1:6379`），同镜像同健康检查，无应用服务。
- 用法：`docker compose -f infra/docker-compose.yml up -d` 后 `npm run start:dev` / `make dev`。

## 常见坑

1. admin-web 依赖 admin-api 的 healthcheck，admin-api `start_period 60s`——首次冷启动整体要 1~2 分钟。
2. 执行器容器内 `ADMIN_API_URL` 固定写 `http://admin-api:3105`，跨机部署才用 `EXECUTOR_*_PUBLIC_ADDRESS` 覆盖注册地址。
3. `docker-compose down` 不删卷；清库用 `down -v`（`make clean`、`dev.sh clean` 即此语义）。
4. 根 compose 没有映射 postgres/redis 到宿主；要本机连库请用 `infra/` compose 或自行覆盖。

## 相关文档

- [README.md](README.md)（端口表/拓扑）· [env-vars.md](env-vars.md)（变量全表）· [nginx-and-reverse-proxy.md](nginx-and-reverse-proxy.md)（反代细节）
- 各应用实现：[../01-apps/admin-api/README.md](../01-apps/admin-api/README.md) 等
