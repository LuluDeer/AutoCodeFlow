# 运维手册

> **受众**：日常值守与故障处置的运维值班人员 · **状态**：稳定 · **最后核对**：2026-12-28
> **值班入口与升级步骤更新**：2026-12-28。首次安装看[部署指南](deployment.md)；下列命令默认在仓库根目录操作根 Compose 栈。

| 现象或任务 | 第一步 | 接下来 |
|---|---|---|
| 页面打不开、请求返回 503 | [区分进程存活与依赖就绪](#查看服务状态) | [数据库](#数据库连接失败)或 [Redis](#redis-连接失败) |
| 服务就绪但任务不执行 | [检查执行器及队列](#任务一直处于-pending-状态) | [查看日志](#查看日志)或[诊断具体任务](#用中台-agent-排查任务) |
| 准备升级 | [核对备份对象](#备份对象清单) | [标准升级步骤](#标准升级步骤) → [升级后验证](#升级后验证) → [回滚边界](#回滚边界) |

## 目录

- [日常运维](#日常运维)
  - [用中台 Agent 排查任务](#用中台-agent-排查任务)
  - [查看服务状态](#查看服务状态)
  - [查看日志](#查看日志)
  - [策略快照读面](#策略快照读面)
  - [重启服务](#重启服务)
  - [更新到最新版本](#更新到最新版本)
  - [方式一（推荐）：compose 内置 pg-backup profile（M-1）](#方式一推荐compose-内置-pg-backup-profilem-1)
  - [备份 PostgreSQL 数据库](#备份-postgresql-数据库)
  - [定时自动备份（Linux cron 示例）](#定时自动备份linux-cron-示例)
  - [恢复数据库](#恢复数据库)
  - [备份执行器日志文件](#备份执行器日志文件)
  - [S3/RustFS 日志对象生命周期](#s3rustfs-日志对象生命周期)
  - [MinIO → RustFS 迁移（服务端替换）](#minio--rustfs-迁移服务端替换)
  - [备份对象清单](#备份对象清单)
  - [恢复步骤骨架](#恢复步骤骨架)
  - [物理备份建议（pgBackRest）与定期 dump](#物理备份建议pgbackrest与定期-dump)
  - [恢复演练清单](#恢复演练清单)
- [执行器生命周期管理](#执行器生命周期管理)
  - [注销执行器](#注销执行器)
  - [执行器重新注册](#执行器重新注册)
  - [执行器重启后的任务恢复](#执行器重启后的任务恢复)
  - [桌面执行器 Agent 的 GUI 能力（Linux 依赖清单）](#桌面执行器-agent-的-gui-能力linux-依赖清单)
- [横向扩容（多执行器）](#横向扩容多执行器)
  - [添加执行器节点](#添加执行器节点)
  - [执行器负载均衡策略](#执行器负载均衡策略)
- [容量规划](#容量规划)
  - [容量水位指标清单与建议告警阈值](#容量水位指标清单与建议告警阈值)
  - [僵尸执行被门禁挡住：槽位泄漏的已知代价与处置（S3-C5）](#僵尸执行被门禁挡住槽位泄漏的已知代价与处置s3-c5)
  - [横向扩容要点](#横向扩容要点)
  - [解释器缓存池运维（python_task_multiversion）](#解释器缓存池运维python_task_multiversion)
  - [压测与容量基线（占位）](#压测与容量基线占位)
- [混沌演练（chaos-drill）](#混沌演练chaos-drill)
  - [前置条件](#前置条件)
  - [运行方式](#运行方式)
  - [四场景说明](#四场景说明)
  - [已知边界（需真机确认的断言）](#已知边界需真机确认的断言)
- [故障演练演示包（demo-failure-seed）](#故障演练演示包demo-failure-seed)
- [轮换执行器令牌派生密钥](#rotate-token-derivation-secret)
- [升级 runbook](#升级-runbook)
  - [升级前准备](#升级前准备)
  - [标准升级步骤](#标准升级步骤)
  - [升级后验证](#升级后验证)
  - [回滚边界](#回滚边界)
  - [升级记录归档](#升级记录归档)
- [故障排查](#故障排查)
  - [任务一直处于 pending 状态](#任务一直处于-pending-状态)
  - [任务执行失败，报 timeout](#任务执行失败报-timeout)
  - [数据库连接失败](#数据库连接失败)
  - [Redis 连接失败](#redis-连接失败)
  - [上传大包报 413 或 /api 请求 404](#上传大包报-413-或-api-请求-404)
  - [执行日志实时流中断](#执行日志实时流中断)
  - [磁盘空间告警](#磁盘空间告警)
- [监控与告警](#监控与告警)
  - [Prometheus 指标](#prometheus-指标)
  - [接入 Grafana](#接入-grafana)
  - [通知告警配置](#通知告警配置)
  - [告警规则与 Runbook（config/monitoring/alerts.yml）](#告警规则与-runbookconfigmonitoringalertsyml)
  - [执行器 Day-2 运维端点（Node / Python 双端对等）](#执行器-day-2-运维端点node--python-双端对等)
- [企业运维控制面 Runbook 速查](#企业运维控制面-runbook-速查)
- [安全加固](#安全加固)
  - [生产环境必做事项](#生产环境必做事项)
  - [审计防篡改（SEC-10）](#审计防篡改sec-10)
- [数据库维护](#数据库维护)
  - [审计时间口径（audit_logs.createdAt）](#审计时间口径audit_logscreatedat)
  - [手动执行迁移](#手动执行迁移)
  - [清理历史执行记录（按需）](#清理历史执行记录按需)
  - [执行日志分区表运维（ARCH-22）](#执行日志分区表运维arch-22)
- [升级注意事项](#升级注意事项)
- [Operator 升级 Runbook（DOC-07）](#operator-升级-runbookdoc-07)
  - [前置检查（升级前 1 天）](#前置检查升级前-1-天)
  - [升级步骤（低峰期执行，预计 10~30 分钟）](#升级步骤低峰期执行预计-1030-分钟)
  - [回滚](#回滚)
  - [已知升级坑（历轮沉淀）](#已知升级坑历轮沉淀)

---

## 日常运维

### 用中台 Agent 排查任务

前提：以管理员身份登录，已配置可用的 AI 服务商与路由。这里使用的是中台运维 Agent，不是桌面执行器，也不需要为一次只读诊断发布 SOP。

1. 打开要排查的**任务详情 → 请 Agent 诊断此任务**。例如输入「最近一次失败发生在哪一步？请引用执行记录并给出下一步排查建议」。确认后，系统创建只读巡检会话，将当前任务 ID 写进资源范围，不触发、暂停或编辑任务。要针对另一任务排查，请从那项任务重新进入。
2. 不针对具体资源时，可从 **Agent 会话 → 新建会话** 直接输入「问题或目标」。标题用于识别会话；若人工对话只填标题，该文本也会作为问题。高级 JSON 可选，在上下文中提及某个任务 ID 不等于授予访问权限。
3. 创建后自动打开刚建立的会话，即使当前列表筛选不包含它。详情展示本次问题、运行进度和最终答复，可切换到推理步骤或工具调用核对依据。保持页面可见时，活动会话每 15 秒刷新；终态停止轮询。从卡住项打开时，可以看到最后一次实际记录的步骤时间，而不是会话的维护更新时间。**已入队不等于已完成**。如果显示失败，先看错误信息，再决定是否恢复或调整 AI 配置。
4. 从**待办收件箱**审阅审批请求。链接定位到实际会话和指定单据，而不是同名会话或同工具的另一张单。核对工具、入参与理由后再决定；批准只放行该次调用，并不表示已经执行。已处置单只读；如果链接的单据已不存在，页面不会自动选择另一张。

可将详情页地址复制给另一位有权限的管理员。刷新保留会话和页签，关闭详情保留列表筛选。运行中但久无进展的会话先查步骤和队列，不重复点恢复。判断依据见[卡住会话判据](observability/agent-stalled-criterion.md)与[队列积压判据](observability/agent-backlog-criterion.md)。

### 查看服务状态

有自定义项目名或覆盖层时，所有 Compose 命令都要沿用部署时的 `-p` 与 `-f` 参数，参见[部署形态](deployment.md#部署形态--project-与---overlay2026-10-31)。源码部署先看 `systemctl status acf-admin-api` 和 `journalctl -u acf-admin-api -n 100`。下列探针从部署主机访问默认 API 端口；若不发布该端口，请改用实际反代入口。

```bash
docker compose ps -a
docker stats --no-stream
curl -sS -i --max-time 10 http://127.0.0.1:3105/api/health/live
curl -sS -i --max-time 10 http://127.0.0.1:3105/api/health/ready
```

- **`live` 不通**：先查地址、端口、容器退出状态及 [API 启动日志](#查看日志)。`live` 返回 200 只表示进程存活，根 Compose 的 API 容器健康检查也只探这一项。
- **`live` 200、`ready` 503**：查看响应的 `data.reason` 和 `data.checks`，按 `database` 或 `redis` 的 `fail` 项排查。两项均通过时 `ready` 返回 200、`data.status` 为 `ready`。
- **两项均为 200**：若任务仍失败，继续核对执行器心跳、队列与执行记录。`/api/health/services`、`/api/health/metrics` 和 `/api/health/detailed` 需 JWT；未登录返回 401 不代表服务宕机。

### 查看日志

```bash
# 实时日志（所有服务）
docker compose logs -f

# 单个服务日志
docker compose logs -f admin-api
docker compose logs -f admin-web
docker compose logs -f executor-node
docker compose logs -f executor-python

# 查看最近 100 行
docker compose logs --tail=100 admin-api
```

### 策略快照读面

ADMIN-only（JWT）。`GET /api/agent/policy/snapshot` 读取当前进程内审批策略同步快照（R291 `AgentPolicySnapshotService` 的只读投影），运维/验收不必再走进程内探针即可对照闸门实际生效的策略。

```bash
# ADMIN access JWT
curl -H "Authorization: Bearer <admin-jwt>" \
  http://localhost:3105/api/agent/policy/snapshot
```

| 字段 | 含义 |
|------|------|
| `policy.writeRequiresApproval` | write 类调用是否需要人工审批（布尔） |
| `policy.dangerousRequiresApproval` | dangerous 类调用是否需要人工审批（布尔） |
| `policy.allowDangerous` | 是否允许 dangerous 类工具（布尔；false = 直接拒，不给审批机会） |
| `executableSourceGate` | 可执行源闸：是否校验命令/脚本来源（布尔） |
| `source` | `db` = 四个开关全部来自 DB `system_configs`；`env` = 任一缺行/异常回落 env/default |
| `refreshedAt` | 快照最近一次刷新时间（ISO-8601） |
| `fingerprint` | 策略指纹（sha256 十六进制），与 boundary / tool-executor / inbox 日志同源计算 |
| `keys` | 本快照覆盖的四个受治理 DB 开关键名（`agent.policy.*`） |

- **用 fingerprint 对照日志**：审批单、闸门判定与 inbox 记录携带的策略指纹，与本端点 `fingerprint` 用同一份 `computeApprovalPolicyFingerprint` 求值；两者相等即同一策略版本，不等说明两次采样之间策略被改动过。
- **`source=env` 不等于策略已关闭**：它只表示 DB 四键没能取齐（缺行/异常），逐键回落 env 与默认值；fail-closed 默认（`dangerousRequiresApproval=true`、`allowDangerous=false`）仍然生效。读到 `env` 时应核对 DB `system_configs` 与环境变量，不要把回落口径误判成「审批已放开」。
- 响应体只有布尔、枚举、指纹与键名：**不含密钥，也不含原始 DB 字符串值**。快照服务装配缺席时端点返回 503 `DEPENDENCY_UNAVAILABLE`，不回 200 空信封。

### 重启服务

```bash
# 重启单个服务（不影响其他服务）
docker compose restart admin-api

# 重启所有服务
docker compose restart

# 强制重新创建容器（配置变更后使用）
docker compose up -d --force-recreate admin-api
```

### 更新到最新版本

按[升级前准备](#升级前准备)保存备份、确认目标版本，再执行[标准升级步骤](#标准升级步骤)。**先构建目标镜像并迁移，成功后才启动新服务**；只重启旧容器不会加载新镜像或更新配置。

> **为什么用 `:prod` 变体**：容器镜像 `npm ci --omit=dev` + 只 COPY dist，**没有
> ts-node**；不带 `:prod` 的 `migration:run/show/revert`（ts-node + src/）在容器内
> 必然报 `ts-node: not found`（详见「恢复步骤骨架」第 4 步）。`:prod` 入口
> `node dist/migration-lock-cli.js` 同样带 pg_advisory_lock 互斥，语义与 dev 版一致。

### 方式一（推荐）：compose 内置 pg-backup profile（M-1）

compose 已内置每日自动备份容器，无需在宿主机另配 cron：

```bash
# 启用（默认每日 02:00 全量 pg_dump + gzip，保留 30 天）
docker compose --profile backup up -d pg-backup

# 立即手动备份一次
docker compose --profile backup exec pg-backup /usr/local/bin/pg-backup.sh

# 查看备份与日志
docker compose --profile backup exec pg-backup ls -lh /backup
docker compose logs pg-backup
```

调度与保留天数可覆盖：`BACKUP_SCHEDULE`（busybox crond 格式，默认 `0 2 * * *`）、
`BACKUP_RETENTION_DAYS`（默认 30）。**生产必须把 `backup_data` 卷挂到宿主目录
或对象存储做异地副本**（同机同卷 = 单点失效，防勒索/误删场景必须异地）。

### 备份 PostgreSQL 数据库

```bash
# 创建备份目录
mkdir -p /backup/autoflow

# 备份数据库（每日建议放入 cron）
docker compose exec -T postgres pg_dump \
  -U autoflow autoflow \
  | gzip > /backup/autoflow/db_$(date +%Y%m%d_%H%M%S).sql.gz

# 验证备份文件
ls -lh /backup/autoflow/
```

### 定时自动备份（Linux cron 示例）

```bash
# 编辑 crontab
crontab -e

# 每天凌晨 2 点备份，保留 30 天
0 2 * * * cd /path/to/AutoCodeFlow && docker compose exec -T postgres pg_dump -U autoflow autoflow | gzip > /backup/autoflow/db_$(date +\%Y\%m\%d).sql.gz && find /backup/autoflow -name '*.sql.gz' -mtime +30 -delete
```

### 恢复数据库

先在隔离环境校验备份，确认目标库、恢复点与停写窗口。按[恢复步骤骨架](#恢复步骤骨架)执行，不要将普通 SQL 全量备份直接回放到已有业务数据的库中。

### 备份执行器日志文件

执行器日志存储在容器的 `/app/logs` 目录，建议挂载到宿主机：

```yaml
# docker-compose.yml 中已配置 volume
volumes:
  - ./data/executor-logs:/app/logs
```

```bash
# 备份日志
tar -czf /backup/autoflow/logs_$(date +%Y%m%d).tar.gz ./data/executor-logs/
```

### S3/RustFS 日志对象生命周期

对象存储服务端用 **RustFS**（Apache-2.0，S3 兼容；`--profile rustfs`，S3 API 端口 9000、Console 9001）。admin-api 侧的 S3 客户端**没有变**——仍是 npm `minio` 包（通用 S3 SDK，连 RustFS 同样可用），所以 `LOG_STORAGE_*` 的语义与以前一致。

`LOG_STORAGE_DRIVER=s3` 时执行日志以对象形式写入 RustFS 的 `execution-logs/` 前缀（桶名默认 `autoflow-logs`），落盘位置是 `rustfs_data` 卷（容器内 `/data/rustfs0`）。

**admin 侧已内置对象回收（WIKI-LOG-S3GC）**：`S3LogObjectRetentionService`（每日 **03:35** cron，LeaderGate 门禁）按 `task_executions` 的过期 s3 指针（终态 + 终态时间早于保留期截止 + `logStorage='s3' AND logObjectKey IS NOT NULL`）批量 remove 对象并清空指针；保留期与日志同源（`LOG_RETENTION_DAYS`，默认 30）。单轮有候选/轮数上限——超额候选**留给下一轮 cron 续收**，而非一次性扫完。另：`task_executions` 90 天 retention（NETOPT-8①）在删行前会先回收行上仍存活指针的日志对象，行删除不会让对象变成无主孤儿。因此 `rustfs_data` 卷在 admin 正常运行时不会随日志对象无限增长。

**bucket lifecycle 是可选的补充兜底**（不再是必须配置）——用于 admin 长期停机、cron 持续失败等 S3GC 无法运转的场景。如需配置（`mc` 是任意 S3 兼容客户端，对 RustFS 同样有效；alias 名 `autoflow-rustfs` 只是本机标识）：

```bash
# 一次性配置（mc 客户端指向部署的 RustFS）
mc alias set autoflow-rustfs http://127.0.0.1:9000 "$RUSTFS_ACCESS_KEY" "$RUSTFS_SECRET_KEY"
mc ilm rule add --expiry-days 30 --prefix "execution-logs/" autoflow-rustfs/autoflow-logs

# 验证
mc ilm rule ls autoflow-rustfs/autoflow-logs
```

`--expiry-days` 若配置应与 `LOG_RETENTION_DAYS`（默认 30）保持一致。执行器本地 `workDir/logs`（7 天）与死信回调（50 个文件上限）由执行器自身清理，不在本节范围内。

### MinIO → RustFS 迁移（服务端替换）

2026-10-29 起 compose 的日志对象存储服务端由 MinIO 换成 RustFS。**先说结论：数据不能原地复用。**

- RustFS 的「MinIO 磁盘格式兼容」是 **preview / 非默认构建**，官方也明确「MinIO 加密的对象 RustFS 读不了」；
- 所以**不要**把旧 `minio_data` 卷挂到 `rustfs_data` 的位置（`/data/rustfs0`）。compose 里已经不再声明 `minio_data`，容器也不会去读它。

历史执行日志只有两条路，按实际需要选一条：

**路线 ①：新旧并存，用 `mc mirror` 走 S3 复制（要留历史日志时用）**

```bash
# 1) 先按旧版本把 MinIO 单独拉起来（旧 .env 里的 MINIO_ROOT_USER/PASSWORD 仍在；
#    compose 已不再声明 minio 服务，用一次性 docker run 挂旧卷最省事）
docker run -d --name acf-minio-old -p 127.0.0.1:9002:9000 \
  -e MINIO_ROOT_USER=... -e MINIO_ROOT_PASSWORD=... \
  -v "<project>_minio_data":/data minio/minio:RELEASE.2024-10-13T13-34-11Z \
  server /data

# 2) 起 RustFS 并把 admin-api 指过去（LOG_STORAGE_ENDPOINT 默认已是 rustfs:9000）
docker compose --profile rustfs up -d rustfs

# 3) 两个 alias，然后镜像整个桶（mc mirror 走 S3 API，与服务端实现无关）
mc alias set old-minio http://127.0.0.1:9002 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD"
mc alias set new-rustfs http://127.0.0.1:9000 "$RUSTFS_ACCESS_KEY" "$RUSTFS_SECRET_KEY"
mc mb --ignore-existing new-rustfs/autoflow-logs
# --preserve 保留对象时间戳；对象键不变 ⇒ 服务端无需任何元数据改动
mc mirror --preserve --overwrite old-minio/autoflow-logs new-rustfs/autoflow-logs
# 4) 校验条数/总字节一致（不采样，逐对象比对）
mc du old-minio/autoflow-logs && mc du new-rustfs/autoflow-logs

# 5) 确认 admin-api 能读到旧执行日志（页面上打开一条 2026-10-29 之前的执行）
#    再清理临时容器（卷先留着）
docker rm -f acf-minio-old
```

**路线 ②：不迁移，让历史日志按保留期自然过期（推荐；日志不是业务数据）**

- `LOG_RETENTION_DAYS`（默认 30）与 `task_executions` 保留期（90 天，`TASK_EXECUTION_RETENTION_DAYS`）到期后，admin 的 S3GC/retention cron 会尝试 remove 旧对象——它 remove 的是**新端点 RustFS** 上不存在的键（S3 的 DELETE 对不存在的键幂等返回成功），因此 **旧 `minio_data` 卷不会被自动清空**；
- 切换后的新执行日志照常写入 RustFS，功能不受影响；只是 2026-10-29 之前的历史执行日志在页面上会读不到——`task.service` 读 S3 失败（`NoSuchKey`）时只 warn 并回退 DB 日志行，而 s3 驱动下 DB 本来就不存日志行，所以表现为**空日志**（不是 500，也不影响新日志写入）；
- 若「读不到历史日志」不可接受，请走路线 ①。

**旧卷清理**：确认保留期走完、且已按需备份后，再删卷（**别在切换当天删**）：

```bash
docker volume ls | grep -i minio          # 确认卷名（通常 <project>_minio_data）
docker volume rm "<project>_minio_data"    # 仅在确认不再需要历史日志后执行（卷名按 compose 项目名前缀）
```

### 备份对象清单

上述 pg_dump 只覆盖数据库。完整备份需包含以下对象：

| 对象 | 内容 | 说明 |
|------|------|------|
| PostgreSQL 全库 | tasks / task_executions / execution_log_lines / 系统配置、用户与审计等全部业务表 | 上文 `pg_dump` 命令（每日 cron）；或对 `postgres_data` 卷做物理快照（见下文 pgBackRest 建议） |
| `.env` secrets | `JWT_SECRET` / `DB_PASSWORD` / `REDIS_PASSWORD` / `EXECUTOR_SECRET` / `RUSTFS_SECRET_KEY` / `INITIAL_ADMIN_PASSWORD` 等 | 文件级备份并妥善保管权限；丢失后按「安全加固」节重建并轮换 |
| 上传包目录 | admin-api 容器内 `uploads/packages`（应用包）与 `uploads/executor-packages`（执行器包） | **注意**：compose **已**为 admin-api 挂命名卷 `admin_uploads`（`docker-compose.yml` 的 `volumes: - admin_uploads:/app/uploads`），因此容器重建**不会**丢；但**从不自动备份**，卷损坏/误删即永久丢失。备份（写卷，不依赖容器在跑）：`docker run --rm -v autoflow_admin_uploads:/data -v "$PWD":/backup alpine tar czf /backup/uploads_$(date +%F).tar.gz /data`；回灌把源/目标对调。**新增命名卷挂运行时目录前必须在镜像内预建目录并 chown 给 appuser**——否则首挂载点由卷以 root 属主创建，容器内 EACCES 崩溃循环（本仓库已两次踩中：registry-pypi 与 admin-api uploads）。 |
| S3/RustFS 日志桶 | `LOG_STORAGE_DRIVER=s3` 时 `autoflow-logs` 桶 `execution-logs/` 前缀对象（`rustfs_data` 卷，容器内 `/data/rustfs0`） | `mc mirror autoflow-rustfs/autoflow-logs /backup/autoflow/rustfs/`（S3 侧导出，与服务端实现无关）；RustFS 卷本身无内置备份，仅镜像导出 |
| 上游包缓存（可选） | `pypi_data`（registry-pypi `/data/packages` 中代理自 PyPI 的上游缓存） | 仅上游包缓存，可从 PyPI 重新拉取重建，备份优先级低 |
| 私有发布包（必须备份） | `npm_data`（registry-npm verdaccio storage，含私有发布的 `@autoflow/*`）与 `pypi_data` 中手动 `twine upload` 的私有 wheel | 私有发布物**无法从 PyPI/npm 上游重建**——必须备份（如 `docker run --rm -v autoflow_npm_data:/data -v $(pwd):/backup alpine tar czf /backup/npm_data_$(date +%F).tar.gz /data`），或在恢复预案中明确接受「从源码重新走 CI 发布」的替代流程并演练 |

### 恢复步骤骨架

```bash
# 在独立 Bash 脚本中执行，任一步失败即停止
set -e -o pipefail
# 1. 停止依赖数据库的服务
docker compose stop admin-api

# 2. 核对已准备好的空目标库与备份路径（示例使用默认库名和用户）；失败即停止
gunzip -c /backup/autoflow/db_20240101_020000.sql.gz \
  | docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U autoflow autoflow

# 3. 按备份对象清单回放其余对象：.env、uploads 包目录（docker compose cp 回灌）、
#    RustFS 日志对象（mc mirror --overwrite 回放；RustFS 与旧 MinIO 卷不同，见「MinIO → RustFS 迁移」）

# 4. 确认已备好目标镜像，先迁移再启动
#    注意用 :prod 入口——镜像是 npm ci --omit=dev + 只 COPY dist，**没有 ts-node**，
#    因此 `npm run migration:show` / `migration:run`（ts-node + src/）在容器里
#    必然报 "ts-node: not found"。查已应用清单与其等价 psql 写法二选一：
docker compose run --rm -T admin-api npm run migration:run:prod
docker compose exec -T postgres psql -U autoflow -d autoflow \
  -c "SELECT name FROM migrations ORDER BY id;"

# 5. 仅在恢复和迁移成功后启动，等待就绪
docker compose up -d admin-api
curl -fsS http://127.0.0.1:3105/api/health/ready
```

**迁移链幂等性说明**：全部迁移以 `IF NOT EXISTS` / `IF EXISTS` 编写，重复执行与
revert 重放均无副作用；CI 已有「空库 + 续跑」双轮幂等 job 兜底。恢复点版本落后于
当前代码版本时，`migration:run` 会补齐差异迁移——这正是恢复步骤中总是跑一次
`migration:run` 的原因。存量库跨 3 个版本升级的演练（QA-08 第三态）尚未完成
（见 `docs/archive/plans/development-plan-2026-09.md` §7），跨大版本升级后的恢复演练应先在
测试环境执行。

### 物理备份建议（pgBackRest）与定期 dump

逻辑备份（上文每日 `pg_dump` cron）适合当前规模。数据量增长后建议引入 pgBackRest
（支持增量与时间点恢复 PITR），骨架如下（未随 compose 交付，落地前需在测试环境验证）：

```ini
# /etc/pgbackrest/pgbackrest.conf 骨架
[global]
repo1-path=/backup/pgbackrest
repo1-retention-full=2

[autoflow]
pg1-port=5432
pg1-user=autoflow
```

```bash
# crontab 示例：每周日全量 + 工作日增量
0 3 * * 0 pgbackrest --stanza=autoflow backup --type=full
0 3 * * 1-6 pgbackrest --stanza=autoflow backup --type=incr
```

### 恢复演练清单

建议每季度演练一次，逐项验证：

- [ ] 恢复后[存活与就绪探针](#查看服务状态)通过，认证后检查 `/api/health/services`（各组件 healthy）、`/api/health/metrics`（`queueSize` 可读）
- [ ] 任务列表抽查：`GET /api/tasks` 返回记录数量与备份点一致，抽样任务可查看
      执行记录与日志明细
- [ ] 执行器重注册：`docker compose restart executor-node executor-python` 后约
      10-15 秒心跳出现（见上文「执行器重新注册」），`GET /api/executors` 可见且为
      在线状态
- [ ] 恢复耗时记录归档，作为 QA-08 升级 runbook 的输入

---

## 执行器生命周期管理

### 注销执行器

#### 方法一：管理界面（推荐）

1. 进入 **「执行器」** 列表
2. 选中目标执行器，点击 **「注销」** 或 **「删除」**
3. 系统会将该执行器标记为下线，并从调度队列移除

#### 方法二：API

```bash
# 获取执行器列表，记录 ID
curl -H 'Authorization: Bearer <token>' http://localhost:3105/api/executors

# 注销指定执行器
curl -X DELETE -H 'Authorization: Bearer <token>' \
  http://localhost:3105/api/executors/<executorId>
```

### 执行器重新注册

执行器注销后，下次启动时会自动重新注册。也可以手动重启触发：

```bash
# 重启执行器容器（触发重新注册）
docker compose restart executor-node
docker compose restart executor-python

# 确认重新注册成功（约 10-15 秒后心跳出现）
curl -H 'Authorization: Bearer <token>' http://localhost:3105/api/executors
```

#### 地址接管自愈与静默窗（E-8 警示）

容器化执行器**重建**（而非重启）后安装身份会漂移（指纹盐/容器 MAC 不落卷），
重新注册会撞上同地址旧行的 409。中台的自愈机制：旧行已被判死（OFFLINE）且
静默超过接管窗后，允许新安装**接管**该行（复用行 id，部署/执行历史不断裂）。

接管窗默认 5 分钟，可经 `EXECUTOR_ADDRESS_TAKEOVER_SILENCE_MS` 环境变量覆盖。

> ⚠️ **不要把该值配成 0**：0 等价于「只剩 OFFLINE 单闸」——stale sweep 的
> 判死只代表约 3 分钟无心跳，一次网络分区就足以让**活着的**安装被同地址的
> 任何注册方接管，旧进程回来后进入 401 自愈风暴。建议 ≥60000（1 分钟）；
> 若无特殊需要保持默认 5 分钟。

### 执行器重启后的任务恢复

执行器重启后，系统会自动将该执行器上处于 `running` 状态的任务标记为 `failed`，并根据任务的重试配置自动重新调度。无需手动干预。

---

### 桌面执行器 Agent 的 GUI 能力（Linux 依赖清单）

executor-desktop 的 Agent（实验性）能力域中，`gui`（操作本机应用窗口）在 Linux 上由
X11/XWayland 后端承载（设计见
[agent-and-deployment/12-executor-gui-linux.md](design/agent-and-deployment/12-executor-gui-linux.md)）。
按「依赖文档化 + probe 如实降级」交付——不装依赖不会报错，只是能力租约里**不出现** `gui`，
中台不会把需要 GUI 的 SOP 派到这台机器：

```bash
# Ubuntu/Debian：GUI 后端的系统依赖
sudo apt-get install -y xdotool ffmpeg
```

只想在本机验证 GUI 驱动（不装桌面执行器、不接 LLM）：

```bash
sudo apt-get install -y xvfb xfwm4 xdotool xprop ffmpeg python3-tk
./scripts/demo-desktop-gui.sh      # 只验证 GUI 驱动
./scripts/demo-desktop-agent.sh    # SOP → plan → GUI → 试跑 → 验收（默认 mock；ACF_LLM_* 接真实 provider）
./scripts/demo-desktop-agent-diagnose.sh  # 截图诊断：wrong-token → 模型看截图 → 修正 → delivered
./scripts/demo-headless-agent.mjs   # 无 Electron：真实 SOP 指派 → AgentHost → 试跑 → 验收
./scripts/demo-ops-agent.mjs        # 中台 ops Agent：真实模型调只读工具分析任务
```

两者都用同一个 `X11GuiDriver` 在 Xvfb 里跑 focus → type → screenshot → Enter，并校验
目标应用收到文本；截图固定为 **PNG 字节**（驱动会校验 PNG 签名，非 PNG 捕获直接失败，
不会把 PostScript 之类的内容改名成 `.png`）。

| 依赖 | 用途 | 缺失时的表现 |
| --- | --- | --- |
| `xdotool` | 窗口枚举 / focus / 点击 / 键入（XWayland） | 能力上报不含 `gui`（probe 失败） |
| `ffmpeg`（x11grab） | 目标窗口区域截图 | 仅 screenshot 动作报 `x11_tool_unavailable`，其余动作可用 |

**会话要求（S2 实测，[VERIFY-2026-09-27-gui-x11.md](archive/verifies/verify-2026-09-27-gui-x11.md)）**：
probe 的第三道硬条件是 EWMH 活动窗口可读——GNOME **Wayland** 会话上该属性恒空，
能力会被如实 withhold；**Xorg/X11 会话**（登录界面选「Ubuntu on Xorg」，或 XFCE/KDE-X11）
完整可用。旧版 ImageMagick `import` 在本机栈 XGetImage 报 EAGAIN，已由 ffmpeg 替代
（ImageMagick 仍作为其他栈的后备被探测）。

部署约束（如实）：

- 仅覆盖 **X11/XWayland 窗口**（Electron/Chrome/多数 C/S 客户端）；GNOME 等
  **Wayland 原生窗口**无标准注入协议，agent 侧如实拒绝，不做假闸门。
- 需要**交互桌面会话**（DISPLAY 有效）；无头服务器上能力自动不可用。
- 启用路径：桌面端设置 → Agent（实验性）→ hostAccess 显式升到 `app-scoped` +
  应用白名单；中台 `sopPolicy.permissionPolicy` 需同步放宽（默认 `standard` 会钳回）。
- 动作安全边界：逐动作核对前台窗口进程名 == 应用白名单；点击限制在目标窗口
  矩形内；截图仅截目标窗口（非全屏）。

---

## 横向扩容（多执行器）

### 添加执行器节点

#### 方法一：通过管理界面（推荐）

1. 登录管理后台，进入 **「执行器」→「安装执行器」**
2. 填写新节点的访问地址
3. 复制生成的安装命令
4. 在目标服务器上执行

#### 方法二：Docker Compose 扩展

在同一台机器上启动多个执行器实例：

```bash
# 启动 3 个 executor-node 实例
docker compose up -d --scale executor-node=3
```

注意：每个实例会自动注册到 admin-api，任务调度时会选择空闲的执行器。

#### 方法三：独立服务器部署执行器

```bash
# 在目标服务器上一键安装（脚本由 Admin API 承载，@Public、不含密钥；
# 登录管理后台「执行器 → 安装执行器」或调用
# GET /api/executors/install-cmd 可生成含地址与 token 的完整命令，
# 见 docs/api-reference.md）
curl -fsSL http://your-admin-api-host:3105/api/executors/install.sh \
  | bash -s -- --api-url http://your-admin-api-host:3105 --secret your-executor-secret
```

> 注意：executor-node **不经 npm 分发**——`@autoflow/executor-node` 从未
> 发布，且 `@autoflow` org 已被第三方抢注，切勿照抄 `npm install -g` 该
> 名称（当前 404，将来若被抢注者发布同名包即成供应链投毒面）。真实通道
> 是安装脚本从 Admin API 拉取 artifact tarball
> （`GET /api/executors/artifact/executor-node.tar.gz`，产物由
> `scripts/bundle-executor-artifact.sh` 生成：dist + 生产 node_modules），
> 下载失败时回退项目 checkout 本地复制（开发场景）。

> **私服模式必须为执行器配置 npm 凭据：`NPM_REGISTRY_TOKEN` 或
> `NPM_REGISTRY_USER`/`NPM_REGISTRY_PASS` 任一**：registry-npm
> （Verdaccio）对 `**` 与 `@autoflow/*` 的 access 均为 `$authenticated`，
> 两者皆缺时 executor-node 安装任务依赖（含 `@autoflow/*` 私包与经私服
> 代理的公共包）会收到 401。token（Bearer）为可选的高优先通道；未配
> token 时执行器把 `NPM_REGISTRY_USER/PASS` 写成临时 `.npmrc` 的 `_auth`
> （Basic）行。compose 形态下二者默认回落 `REGISTRY_USER/PASS`（与
> admin-api 代理面同源凭据，见 docker-compose.yml executor-node 服务注释）；
> 独立部署执行器时在执行器进程环境中显式设置（见 docs/deployment.md 环境
> 变量表与 `.env.example`）。凭据皆缺时执行器会在安装前打 warn 日志、
> 失败信息中附带该提示。

### 执行器负载均衡策略

系统默认采用 **最空闲优先** 策略：
- 优先选择当前运行任务数最少的执行器
- 执行器离线时自动从调度队列中移除
- 超时未响应的执行器会被标记为 `offline`

可在任务设置中指定执行器：
- **不限定**（默认）：由系统自动选择空闲执行器
- **指定执行器**：固定在某台执行器上运行（适合需要特定环境的任务）
- **指定执行器组**（通过标签）：在一组执行器中负载均衡

---

## 容量规划

> 本节为 DOC-02 规划内容：水位指标与告警阈值提炼自
> `docs/observability/README.md` 4.2 节（OBS-05 容量水位四件套）与
> `docs/observability/alerting-rules.yml`。**容量白皮书已产出：
> [`docs/CAPACITY-WHITEPAPER.md`](CAPACITY-WHITEPAPER.md)**（QA-05 并发压测专项，
> 2026-09-12 真机实测：四档目标全部达成 + 服务端水位 + 瓶颈定位 + 调参清单 +
> 扩容公式）。下列阈值与白皮书 §8 一致；白皮书未覆盖的场景（24h 长稳、多主机
> 拓扑、真实业务时长分布）在该文 §10 逐条列出。

### 容量水位指标清单与建议告警阈值

| 信号 | series（逐字） | 水位读法 / 建议阈值 | 前提与备注 |
|------|----------------|----------------------|------------|
| PG 连接池水位 | `autoflow_db_pool_max_connections` / `autoflow_db_pool_active_connections` / `autoflow_db_pool_idle_connections` / `autoflow_db_pool_waiting_requests` | 利用率 = active/max，**> 0.8（80%）持续 5m 建议告警**；`waiting_requests > 0` 持续 5m = 池饱和（有人在排队等连接），建议告警 | 告警须以 `max_connections > 0` 为前提——`max == 0` 表示池句柄不可读（进程启动早期 / 非 PG 驱动），此时其余三项一并置 0。池上限 = `DB_POOL_SIZE`（默认 20，PERF-04），实际承载能力**待压测确认** |
| SSE 日志流槽位 | `autoflow_sse_streams_active` / `autoflow_sse_streams_limit` | 占用率 = Σ(active)/Σ(limit)，**> 0.8 持续 10m 关注** | 配合 `autoflow_sse_streams_rejected_total` 观察拒绝速率；limit = `SSE_MAX_STREAMS_GLOBAL`（默认 64，进程内计数） |
| 队列积压 | `autoflow_queue_depth{state="waiting"}` | **> 100 持续 10m 告警**（`AUTOFLOW_QUEUE_BACKLOG` 已启用） | Redis 不可读时 `autoflow_queue_up == 0` 且 depth 全部置 0，勿把抓取故障误读为「无积压」 |
| executor 磁盘水位 | `autoflow_executor_disk_usage_percent{executor="<address>"}` | **> 90（90%）持续 10m 建议告警** | 仅在线且心跳上报 `diskUsage` 的执行器有 series（旧版执行器缺席而非 0）；per-executor label，执行器下线/换址后 series 随抓取消失 |

阈值来源：`docs/observability/README.md` 4.2 节与 `alerting-rules.yml`（6 条启用告警）。
series 名已与唯一注册处
`apps/admin-api/src/modules/metrics/prometheus-metrics.service.ts` 逐字核对（见该 README
附录 A）。注意抓取端点 `/api/metrics` 需要 Bearer JWT，抓取配置见该 README 第 1 节。

### 僵尸执行被门禁挡住：槽位泄漏的已知代价与处置（S3-C5）

**背景**：stale sweep（`recoverStaleExecutions`，每 2 分钟）会把「看起来卡住」的
RUNNING 执行判死。但自 S3-C5 起，置态前多了一道**「不得覆盖更新工作」门禁**
（`STALE_FINALIZATION_GUARD_ENABLED`，默认开）：同任务已有更新的执行、任务被别的
在跑执行占用、或另一个收尾者持有活跃租约时，sweep **拒绝**收尾。

**为什么这是对的**：拒绝掉的是一次「用旧快照（旧参数/旧包）重跑一遍」——它会覆盖
新 run 已经落下的成果（数据丢失）。宁可留一条待人工处置的 RUNNING 行，也不用旧快照
覆盖新成果。

**已知代价（容量泄漏语义）**：被拒绝的行**保持 RUNNING**，而执行器槽位**只随终态
释放**，因此该行会一直占着槽位 ⇒ `runningTaskCount` 虚高（该执行器的容量看起来被
占满，实际有一条是僵尸）。存量越多，派发越保守。

**监控信号（唯一）**：`autoflow_stale_finalization_deferred_total{reason}` ——
`reason` ∈ `newer_execution_exists` / `task_occupied_by_another_run` / `lease_held`
/ `unknown_guard`。它**只在真的新写入一条 deferral 证据时 +1**（同一原因 + 同一
successor 的重复拒绝会被去重），所以：

- **恒 0** = 门禁没有拒绝过任何收尾（健康态）；
- `increase(autoflow_stale_finalization_deferred_total[1h]) > 0` = 这一小时里
  **新出现**了被挡住的僵尸行 ⇒ 槽位泄漏开始累积（告警
  `AUTOFLOW_STALE_FINALIZATION_DEFERRED`，severity=warning，见下方
  「告警规则与 Runbook」表）；
- 稳定的存量积压**不会**让计数器继续增长（刻意的：避免告警在存量期间长响）。

**存量巡检（不看 `increase`）**：

```sql
-- 当前有多少条 RUNNING 行被门禁挡着（含最近一次拒绝的原因与 successor）
SELECT e."id" AS execution_id, e."taskId", f."attempt",
       f."recoveryHistory" -> -1 AS last_recovery_entry
FROM task_executions e
JOIN execution_finalizations f ON f."executionId" = e."id"
WHERE e."status" = 'running'
  AND f."recoveryHistory" @> '[{"kind":"finalization_deferred"}]'::jsonb;
```

**处置步骤**（按优先级）：

1. **确认新工作是否真的成功**：`GET /api/tasks/:id/executions`（或管理台执行历史）
   看 `successorExecutionId` 那条的终态。新工作已成功、旧行确实无望推进 → 第 2 步；
   新工作还在跑 → 等它收敛（旧行会被后续 tick 重新收尾，通常无需人工介入）。
2. **人工收尾那条僵执行**（首选逃生门）：管理台「终止」或
   `POST /api/tasks/executions/:id/kill`。它走 `transitionToTerminal` 的另一条
   调用路径，**不经**本门禁，会立即把行置终态并释放槽位。
3. **临时关闸**（仅在确认门禁误伤时）：置 `STALE_FINALIZATION_GUARD_ENABLED=false`
   并重启 admin-api，回到「只记录收尾证据、不做门禁」的形态。**代价**：失去数据
   丢失保护（旧快照可能重跑并覆盖新成果），关闸前必须人工核对全部在途执行。
4. `lease_held` 通常自愈：租约 TTL 30 秒（`STALE_FINALIZATION_LEASE_MS`），下一 tick
   即可接管；持续 10 分钟以上才需要查是否有实例僵死在收尾窗口里。

长文 runbook：`docs/observability/README.md` §3.6 `autoflow_stale_finalization_deferred`。

### 执行日志读面灰度：`TASK_LOG_READ_SCOPE`（E-02 / D-33 / D-34）

第 279 轮真栈验收实测：非属主用户的 JWT 读取他人任务的执行日志返回 **200**
（读面没有主体判定）。D-33 拍板用**开关式**收紧，默认 `compat`（逐字节保留现状），
`owner` 档只允许 ADMIN、任务属主、任务所属项目的 editor 及以上读取。

| 信号 | 含义 | 值班动作 |
|------|------|----------|
| `autoflow_task_log_cross_subject_read_total{outcome="compat_allowed"}` | `TASK_LOG_READ_SCOPE=compat` 下**真的放行了一次跨主体读取**（非 ADMIN、非属主、非项目 editor+）。增长量 = 切 owner 后会受影响的调用量 | 切 owner 前先看这条的增长曲线；切换后它应降为 0（compat 不再生效） |
| `autoflow_task_log_cross_subject_read_total{outcome="owner_denied"}` | `TASK_LOG_READ_SCOPE=owner` 下拒绝了越权读取（403 `TASK_LOG_READ_FORBIDDEN`） | 增长说明有调用方仍按旧习惯读他人日志——按调用方排查，不要直接放宽开关 |
| `autoflow_task_log_read_scope_sunset_expired` | `1` = compat 档已越过 `TASK_LOG_READ_SCOPE_SUNSET` 截止日期（旧开放读面仍在生效） | **必须**安排切换 owner；启动日志同时有一条 `logger.error` |

- 项目角色判定**不可用**（DB 抖动）时 owner 档返回 503 `PROJECT_ROLE_UNAVAILABLE`
  （可重试），**不计入** `owner_denied`——依赖故障不是授权结论。
- API-Key 主体按其 key 属主的 `userId` 判定，不享受 ADMIN 短路。
- compat 档的跨主体读取另有一条结构化 warn（`[task-log-read-scope]
  compat_cross_subject_read`，含 taskId/execId/actorType/actorId，**不含日志内容**）。

### 横向扩容要点

> 全部进程内单例状态的多实例兼容盘点与风险分级见
> [`docs/ARCH-MULTI-INSTANCE-MATRIX.md`](ARCH-MULTI-INSTANCE-MATRIX.md)
> （调度链已安全；**通知静默 / 渠道配置 / 灰度批次 / 本地文件系统**为已知单实例约束）。

- **admin-api 多实例与 SSE 容量**：SSE 流计数为**进程内** gauge（per-instance，进程重启
  归零），多实例 SSE 总容量 = 实例数 × `SSE_MAX_STREAMS_GLOBAL`（默认 64）线性叠加
  （占用率按 Σ(active)/Σ(limit) 计算）——该上限值**待压测确认**。每实例独立抓取
  （`instance` label 由 Prometheus 注入），告警按 `job=autoflow-admin-api` 聚合。
- **Leader Election 双实例语义**：调度扫描由 Redis 锁选主（`lock:scheduler:leader`，锁
  TTL 30s + 竞选重试 15s，接管窗 60s），同一时刻仅 Leader 实例执行调度；任务触发去重的
  唯一跨进程保障也是 Redis 分布式锁——进程内 `runningTasks` Map 不跨实例。Redis 不可用时
  持锁实例 fail-open（保持 `isLeader=true` 继续调度）。双实例滚动重启的行为验证见
  「混沌演练」C 场景。
- **执行器侧并发与派发闸门**：执行器自身并发上限 `MAX_CONCURRENT_TASKS`（compose 缺省
  10；管理界面可调，执行器 `/config/reload` 热更后随下个心跳回传，admin 侧按正整数
  1..10000 校验采纳，非法值视为未上报不改 DB）。admin 派发闸门：候选池先按在线/分组/
  标签/runtime 过滤，再剔除 `runningTaskCount >= maxConcurrentTasks` 的满载执行器，按
  加权分（负载 50% / CPU 25% / 内存 25%）选优；全部满载即抛 `ServiceUnavailableException`
  （"No available executor — all online executors are at maximum capacity"），本次派发
  失败；pin 指定执行器满载时同样派发失败且**不回落**其他实例。全系统执行并发理论值 =
  各执行器上限之和，实际极限**待压测确认**。
- **全局限流**：`THROTTLE_LIMIT` 默认 60 req/min（登录另有 `LOGIN_THROTTLE_LIMIT`
  20/min），是 API 侧最先到达的容量墙；压测前按 `scripts/load-test.README.md` 建议临时
  调高（如 600）并重启 admin-api，避免 429 退避主导吞吐数字。

### 解释器缓存池运维（python_task_multiversion）

> 部署侧配置与容量公式见 [`docs/deployment.md`](deployment.md)「解释器缓存与私有化模式」；
> 离线预填完整 runbook 见 [`docs/design/python-task-upload-and-multiversion/OFFLINE-PROVISIONING.md`](design/python-task-upload-and-multiversion/OFFLINE-PROVISIONING.md)。

#### 它是什么

Python 任务声明 `runtimeVersion`（如 `3.7`/`3.13`）时，执行器按需把对应 CPython 解释器下载进**解释器缓存池**（`UV_PYTHON_INSTALL_DIR`，compose 为 `/data/interpreters`，命名卷 `interpreter_cache`），多任务 venv 复用同一解释器层。

**与任务工作目录的区别（运维必须分清）**：

| | 任务工作目录 | 解释器缓存池 |
|---|---|---|
| 路径 | `/data/tasks`（`WORK_DIR`） | `/data/interpreters`（`UV_PYTHON_INSTALL_DIR`） |
| 卷 | `executor_python_data` / `executor_node_data` | `interpreter_cache` |
| 回收策略 | **TTL 清扫**（`DISK_CLEANUP_TTL_DAYS`，默认 7 天） | **豁免 TTL**，由**体积红线**治理 |
| 内容 | 任务代码解压目录、`.venvs`、`.git_cache` | uv 管理的解释器（`cpython-<版本>-<平台>-none/`） |
| 删了会怎样 | 下次运行重建 | **要重新下载**（离线环境永久不可恢复） |

#### 日常巡检

```bash
# 池占用（宿主侧，卷名按实际项目名前缀替换）
docker run --rm -v autocodeflow_interpreter_cache:/pool alpine du -sh /pool

# 池内已装解释器清单
docker compose exec executor-python uv python list --only-installed

# 单版本占用明细
docker run --rm -v autocodeflow_interpreter_cache:/pool alpine \
  sh -c 'du -sh /pool/*/ 2>/dev/null | sort -h'

# 执行器上报的解释器清单（管理台「执行器」列表的 interpreters 列同源）
docker compose exec executor-python uv python list --only-installed | wc -l
```

#### 容量水位与红线（NFR-12 / NFR-15）

| 信号 | 阈值 | 动作 |
|---|---|---|
| 单版本占用 | > `INTERPRETER_SINGLE_VERSION_MB`（默认 **250MB**） | 告警 + 回收最久未使用版本 |
| 池总占用 | > `INTERPRETER_TOTAL_GB`（默认 **4GB**） | 告警 + 回收最久未使用版本（按目录 mtime） |

**测算公式**：`版本数 × 单版本体积(≤250MB) ≤ INTERPRETER_TOTAL_GB`。

实测基准：单版本解压后 **≈ 57MB**（3.7.9 Windows 产物含 `.pdb` 时 122MB）；四版本（3.7+3.9+3.12+3.13）≈ **230MB**（占 4GB 的 5.6%）；全区间七版本 ≈ 400MB。

> **⚠️ 回收是「引用感知」的（重要，排障必读）**：回收**只删没有被任何任务 venv 依赖的版本**。任务 venv 里的 `bin/python` 只是指向池内目录的 shim——池目录被删，该 venv 当场报废。因此实现会跳过仍被引用的版本：
>
> - 若**所有**超限候选都被任务 venv 引用，**一个都不删**，只打一条醒目告警：
>   `Interpreter pool is still over the total limit ... every candidate version is still referenced by a task venv, so nothing was reclaimed. Remove the dependent task venvs under <WORK_DIR>/.venvs (or raise INTERPRETER_TOTAL_GB) to allow reclamation.`
> - 这意味着**池可能长期停在红线之上**——这是有意的取舍：宁可池暂时超红线，也不能悄悄弄废用户的 venv。
> - 运维处置：等任务 venv 到期被 TTL 清扫（`.venvs` 走常规 TTL，默认 7 天），或调大 `INTERPRETER_TOTAL_GB`，或手工清理确认无用的 `.venvs/<task_id>-<版本>` 目录后等下一轮回收。
> - 回收**只碰解释器池**，任务 venv 与工作目录一概不动（那是 TTL 清扫的职责）。

> **巡检建议**：把池占用纳入 `autoflow_executor_disk_usage_percent` 告警（阈值 >90% 持续 10m，见上文容量水位表）之外的**独立观察项**——该指标是执行器整体磁盘水位，无法区分是解释器池还是任务目录导致的增长。

#### 手工回收某版本（磁盘紧张时）

```bash
# ⚠ 只在确认没有任务在跑该版本时执行；回收后需重启执行器或等心跳刷新清单
docker run --rm -v autocodeflow_interpreter_cache:/pool alpine \
  sh -c 'rm -rf /pool/cpython-3.9.23-linux-x86_64-gnu && ls /pool'

docker compose restart executor-python   # 刷新解释器清单
```

> 自动回收已由执行器维护模块按体积红线执行（LRU，按目录 mtime），手工回收仅用于紧急处置。**不要手工删 `.lock` 与 `.temp/`**（uv 的池级锁与下载临时目录）。

#### 常见故障

| 现象 | 原因 | 处置 |
|---|---|---|
| 任务失败分因 `interpreter_unavailable`，reason=`download_failed` / `mirror_unreachable` | 外网/镜像不可达 | 检查网络；配 `UV_PYTHON_INSTALL_MIRROR` 或离线预填 |
| 同上，reason=`download_timeout` | 超过 `INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS`（默认 300s） | 查带宽；或调大该值 |
| 同上，reason=`not_downloadable` | 声明版本 < 3.8（**uv 无法在线下载，3.7 属此类**） | 必须离线预填缓存卷（runbook §3） |
| 同上，reason=`corrupt` | 池内产物损坏/不可执行 | 删除该版本目录后重新预填或让它重新下载 |
| 同上，reason=`uv_missing` | 找不到 uv 可执行文件（node 侧） | 安装 uv 或确认 `UV_BIN`；桌面端确认内置 uv 存在 |
| 某版本"昨天还能跑今天不行" | 池被放在 `WORK_DIR` 内，被 TTL 清扫删掉 | 把 `UV_PYTHON_INSTALL_DIR` 移出 `WORK_DIR` 并重新预填 |
| 预填后 uv 看不见该版本 | 目录名用了 pbs 三元组而非 **uv 三元组**（uv 静默忽略，不报错） | 按 runbook §1.2 对照表重命名 |
| 预填后报 `Python interpreter not found at .../python.exe` | 摆放层级错（放了压缩包根或 `python/` 目录） | 放 `python/install/` 的**内容**（runbook §1.3） |
| 预填后报 `Permission denied (os error 13)` | Linux 可执行位丢失，或卷内文件对 `appuser` 不可读 | `chmod +x bin/python3`；`chmod -R a+rX` |

> **D14 提醒**：以上失败都是**明确失败**，平台**不会**回退宿主解释器。这是有意的设计——静默的版本不匹配（任务"跑成功"但用了错版本）比明确失败更危险。排障时不要期待"自动降级"兜底。

#### 一键自检

```bash
docker compose exec executor-python sh -c '
  echo "--- uv ---";        uv --version
  echo "--- pool dir ---";  echo "$UV_PYTHON_INSTALL_DIR"; ls -1 "$UV_PYTHON_INSTALL_DIR"
  echo "--- installed ---"; uv python list --only-installed
  echo "--- 3.7 probe ---"; uv venv --python 3.7 /tmp/p && /tmp/p/bin/python --version && rm -rf /tmp/p
'
```

### 压测与容量基线（占位）

压测工具与用法见 `scripts/load-test.mjs` 与 `scripts/load-test.README.md`（并发创建/触发
glue 任务 → 轮询终态 → 吞吐 / p50/p95 / 429 / 重复执行违规报告，可进 CI/巡检）。注意该
工具刻意**不做执行器饱和打满**（速率压在限流之下），测的是「调度正确性 + 限流内吞吐」，
不是执行器极限容量。

**容量白皮书（QA-05 并发压测专项）尚未产出**：单实例 500 并发执行、1000 任务/分钟入队、
SSE 500 连接、回调风暴等规划目标，以及 PG 连接池 / BullMQ / 回调路由的瓶颈定位，全部
**待压测确认**后再回填本节（规划项见 `docs/archive/plans/development-plan-2026-09.md` §7 QA-05）。
本节当前不给出任何经验证的容量上限数字。

---

## 混沌演练（chaos-drill）

`scripts/chaos-drill.sh` 对在跑的 compose 栈做受控故障注入，每个场景按
**注入 → 断言 → 恢复 → 二次断言** 推进；退出码 = 失败场景数。场景语义均
已对 `apps/admin-api/src` 实现核实（fail-open 判定、判离线阈值、Leader 锁
TTL），脚本内注释标注了断言窗口与实现常量的对应关系。

> **实测报告**：`docs/archive/incidents/chaos-drill-report.md`（2026-09-12）。本轮**修掉一个严重缺陷**：
> 场景体原以管道子 shell 运行，`fail_scenario` 对 `FAILED` 的改动随子 shell 退出丢失，
> 导致**任何失败都被静默报成通过**（已复现 A1 失败却打印「通过 1/失败 0」）；改为进程
> 替换后计数正确（B 通过→正确计过、A 失败→正确计败）。场景 B（执行器断网判离线 70s /
> 恢复 10s）已真机跑通；场景 A 因本环境只能取到 R5 旧镜像（Redis 客户端坏）而失败，
> 当前源码 `health` 端点恒返回 200-with-degraded（已核实），需在当前镜像上重跑。

> **复跑任务书（2026-10）**：`docs/archive/incidents/chaos-drill-report-2026-10.md`。本轮（2026-09 下旬
> 至 10-01）develop 合入了大量故障路径修复（空库 boot 容错、BullMQ retryStrategy、
> SSE relay fail-open、失败通知聚合降级、killed 计数 + KILLED_SPIKE 告警、COVER_EARLY
> 补 kill 下发、Leader watchdog 抖动容忍、心跳 diskUsage 两级告警、迁移 advisory-lock
> 互斥），该任务书列出**七个必须注入验证的场景**（注入方法 / 预期观测点 / 通过判据
> 逐项给全，附结果回填表）。全部场景需要 Docker/Linux 主场，Windows 侧无法执行；
> 复跑时先原样跑一遍 `--scenario A,B` 作回归基线，③-⑦ 首轮手工注入、稳定后建议
> 回填进 chaos-drill.sh 的场景框架。

### 前置条件

- docker compose 完整栈在跑：admin-api(:3105)、redis、executor-node 至少各一
- 管理员凭据可用（用户 `admin`；密码 = 部署时 `.env` 里设置的 `INITIAL_ADMIN_PASSWORD`——**无默认口令**，compose 以 `:?` 语法强制必填，`.env.example` 的 `change_me_immediately` 仅为占位示例，部署后立即修改）
- 容器按 compose label（`com.docker.compose.service=redis/admin-api/executor-node`）自动发现，非标命名用 `CHAOS_*_CONTAINER` 环境变量覆盖

### 运行方式

```bash
bash scripts/chaos-drill.sh --scenario A            # 单场景
bash scripts/chaos-drill.sh --scenario a,b          # 逗号组合
bash scripts/chaos-drill.sh --scenario all          # 默认：全部场景
bash scripts/chaos-drill.sh --scenario B --with-task          # B 场景恢复后加派发验证
bash scripts/chaos-drill.sh --scenario B --pause-seconds 30   # B 短断网变体
```

- 每场景独立日志写入 `mktemp -d` 目录（`CHAOS_LOG_ROOT` 可改根），结束时打印路径
- **Ctrl-C / 退出即恢复**：trap 只做逆操作（unpause/start 还原容器状态），绝不 `rm` 用户容器
- 常用环境变量：`CHAOS_API_URL`（默认 `http://localhost:3105`）、`CHAOS_USERNAME/PASSWORD`、`CHAOS_PAUSE_SECONDS`（默认 150）、`CHAOS_OFFLINE_THRESHOLD_SEC`（默认 90）、`CHAOS_HTTP_TIMEOUT`（默认 10）；完整清单见脚本头注释
- 无 docker 环境的验收路径：`bash scripts/chaos-drill.selftest.sh`（bash -n 语法 + 33 例纯函数自检，覆盖场景名解析 / 断言窗口计算 / 日志路径生成 / JSON 取值助手）

### 四场景说明

| 场景 | 注入 | 核心断言 | 恢复 / 二次断言 |
|------|------|----------|------------------|
| A Redis 宕机 | `docker stop redis` | 观察窗（默认 30s）内 `/api/health` 存活；admin 日志出现 `Redis connection error`（锁客户端感知故障） | `docker start redis` + `redis-cli PONG`；`/api/health/metrics` 的 `queueSize` 恢复可读且 `/api/health/services` 的 queue 组件回 healthy（BullMQ 重连，队列深度 series 回归） |
| B 执行器断网 | `docker pause executor-node`（默认 150s） | 预算窗 = 阈值 90s + 扫描 30s + 缓冲 30s 内 `onlineExecutors` 下降（`markStaleOffline` 每 30s cron，阈值 = `EXECUTOR_HEARTBEAT_INTERVAL` 30s × `EXECUTOR_HEARTBEAT_TIMEOUT_MULTIPLIER` 3 = 90s） | `docker unpause`；默认 90s 内 `onlineExecutors` 回归基线；`--with-task` 再创建/触发任务并等终态 success |
| C admin 双实例滚动重启 | 逐个 `docker restart` 两 admin 容器 | 全程轮询双地址，任一时刻至少一个 `/api/health` 200（容忍 1 次瞬时抖动）；锁在 Redis（`EXISTS lock:scheduler:leader`）前提下，全程日志必现 `leadership acquired`（接管窗 = 锁 TTL 30s + 竞选重试 15s + 缓冲 15s = 60s） | 双实例同时恢复 200 |
| D PG 主从切换 | ——（跳过） | 本机 compose 仅单主 postgres，无从库可注入；脚本保留 TODO 骨架（pg_promote 提升 / 复制流断言 / pg_rewind rejoin），需真机拓扑后补齐 | —— |

注意：**30s 短断网不会触发判离线**（阈值 90s），这是实现语义而非缺陷；
`--pause-seconds 30` 会走反向断言「短断网不误判离线」。

### 已知边界（需真机确认的断言）

- **A 的 fail-open 降级日志**：`degrading to leader` 仅当注入前该实例非 Leader 才出现；已持锁实例的 fail-open 语义是保持 `isLeader=true` 继续调度，不打新日志。脚本把它作为 best-effort 观测落日志，硬断言落在 `/api/health` 存活与队列深度回归上。停机期 `/api/health` 单次响应可能被 BullMQ 重连拖慢（无 commandTimeout），脚本在观察窗内取到一次 200 即判存活
- **C 的双实例拓扑**：compose 里 admin-api 固定映射 `3105:3105`，`--scale admin-api=2` 会端口冲突，需手工起第二实例（同 env、`-p 3106:3105`、加入同一 autoflow internal/public 网络）后用 `CHAOS_ADMIN2_CONTAINER` 指定；接管日志断言的前提是锁确实在 Redis——若两实例都处于 fail-open 降级（锁不在 Redis），该断言自动降级为观测项
- **D 完全依赖真机**：需真实 PG 主从拓扑，脚本只保留骨架与窗口建议（只读窗口 ≤60s、写恢复 ≤120s，受 TypeORM 重连退避影响）
- 开发环境（本机无 docker）无法真跑注入：以上断言设计均已对实现核实，但「真跑通过」需在 docker 环境执行一次确认

---

## 故障演练演示包（demo-failure-seed）

chaos-drill 注入的是**基础设施故障**；要演练**应用层故障面**（失败任务、
告警 runbook、事件订阅死信、部署审批待办），用 `scripts/demo-failure-seed.mjs`
一键预置四件套（全部 `demo-failure-` 前缀，幂等可重跑）：

```bash
ACF_PASSWORD='<你的管理员口令>' npm run demo:failure:seed   # 预置 + 触发
node scripts/demo-failure-seed.mjs --clean                  # 一键清理
node scripts/demo-failure-seed.mjs --skip-trigger           # 只建不触发
```

| 四件套 | 资源 | 演练点 |
|--------|------|--------|
| ① 失败任务 | `demo-failure-fragile`（glue 故意 throw） | 执行记录 failed 终态 + failureReason 失败分类 + 重试链路 |
| ② runbook | `demo-failure-runbook`（带 markdown runbook，FEAT-11） | 任务详情页 runbook 段；失败告警消息拼 `Runbook:` 内容 |
| ③ 死信 | `demo-failure-deadend` 事件订阅（FEAT-07/19） | url 指向公网形状但不可达的 203.0.113.1（TEST-NET-3，可过 SSRF 校验、出站必败）→ 触发失败任务后 3 次重试退避（1s+2s）落 `event_subscription_dead_letters`，死信列表/手动重放可演示 |
| ④ 审批待办 | `demo-failure-gated` 应用（approvalRequired，DEP-04） | 一次 deploy 冻结为 `pending_approval` 行（零派发），审批收件箱 approve/reject/cancel 全流程可演示 |

教程四篇的演练点直接复用本包：失败样本见[教程 01 §6](tutorials/01-first-scheduled-task.md)、
审批样例见[教程 03](tutorials/03-multi-executor-scaling.md)、告警/runbook/死信
验收见[教程 04 §5](tutorials/04-alerting-oncall.md)。脚本逻辑自检：
`npm run demo:failure:seed:selftest`。

---

## 改了 `executor-node/src` 之后：一条命令回填 bundle 摘要

`check:desktop-bundle-drift` 比对两样东西，**只有第一样本地能算**：

| # | 比什么 | 怎么算 | 谁回填 |
|---|---|---|---|
| ① | `source-digest`（**源码语义摘要**：bundle 输入文件的相对路径 + 内容 sha256，与打包器版本/构建路径无关） | `node scripts/check-desktop-bundle-drift.mjs --print` 现算 | **本地一条命令**：`npm run digest:regen` |
| ② | 产物字节哈希（清单里 `<sha256>  index.js` 行） | 需要真实 ncc 产物（`dist/` **gitignored**，本地通常没有；且受打包器版本影响） | **CI 回填**（本地不许伪造） |

所以改完 `apps/executor-node/src/**`（含 `main.ts`、新增文件）后，先跑：

```bash
npm run digest:regen      # 只改 source-digest 那一行；② 字节哈希原样保留
npm run check:desktop-bundle-drift   # 应为 0（② 的差异由 CI 侧判定）
```

`--regen` 沿用 `--print` 的结构关：事实源缺失 / 扫描面塌方 ⇒ **结构红、一律不写**
（把空摘要写进清单会让下一次检查"绿得毫无意义"）。
历史上这一项漂移共复发 **5 次**（R08/R09/R11/R23/R29），每次都靠人肉回填 —— 现在是一条命令。

## admin-api 全量测试的**量尺**（必须用 `npm test --`）

> R26 教训（㊼）：**看到异常大的失败数，先怀疑调用方式**。

`apps/admin-api` 的全量/定向测试一律用：

```bash
cd apps/admin-api
npm test                       # 全量
npm test -- --testPathPatterns "<正则>"   # 定向
```

**不要用 `npx jest`**。在本机（Node 24 + jest 30.5.2 + 本仓 ts-jest 配置）直接 `npx jest` 会以
`Must use import to load ES Module: …/node_modules/@nestjs/common/index.js` **把 614 个 suite 打挂**，
于是日志里只剩"幸存套件"的用例数（实测 1846，而真实全量是 **7920**），**与任何被测逻辑都无关**。
同一 spec 的对照：

| 调用 | 结果 |
|---|---|
| `npx jest src/common/utils/__tests__/safe-http.util.spec.ts` | **exit 1**，`0 tests`（ESM 崩） |
| `SELFTEST_SKIP_ENV_FILE=1 npx jest <同一 spec>` | **exit 1**，同样 ESM 崩（**与开关无关**） |
| `npm test -- --testPathPatterns "safe-http.util.spec"` | **exit 0**，**51 passed** |

**并发度**：本机单独跑全量时请加 `--maxWorkers=2`（默认按 CPU 核数起 12 个 worker，实测两次被 SIGTERM 终止；
`--maxWorkers=2` 两态各约 6–7 分钟跑完，2026-11-05 实测 **465/465 suites、7946/7946 tests、exit 0**）：

```bash
cd apps/admin-api
npm test -- --maxWorkers=2                      # 全量（默认环境）
SELFTEST_SKIP_ENV_FILE=1 npm test -- --maxWorkers=2   # 全量（夹具干净态）
```

**做法**：拿到失败数先做一次「同 spec × 两种调用」的 30 秒对照；`npx` 崩而 `npm test --` 正常，
就是调用方式问题，不是代码回归。历史案例：R25 曾据此误判"57 个 spec 依赖开发者 `.env`"并立了
一整轮立项，R26 用上述对照证伪（真实缺口只有 4 个 suite，见 `artifacts/autonomy/R26/spec-classification.md`）。

## 改动检查单（改完立刻跑，每条都是踩过的坑）

| # | 你改了什么 | 立刻执行 | 为什么 |
|---|---|---|---|
| ① | `.github/workflows/ci.yml`（尤其插入新 step） | `npm run check:guards-wired` | YAML 插入位置错会**拆坏相邻步骤的 `run:` 块**，报出来的却是「别的守卫没接线」（R46 假红） |
| ② | `apps/executor-node/src/**`（含新增文件） | `npm run digest:regen` | bundle 语义摘要（①）必须回填，否则 `check:desktop-bundle-drift` 红；**② 字节哈希由 CI 回填**，本地不伪造（R29） |
| ③ | 要跑 admin-api 全量 | `npm test -- --maxWorkers=2` | 默认按 CPU 核数起 worker（本机 12），swap 已满 ⇒ 会被 SIGTERM（R28 实测两次） |
| ④ | 守卫链 `test:guards:chain` 或 `package.json` 的脚本键 | `grep -rn "test:guards:repo\|test:guards:chain" scripts/ --include=*.mjs` | 链被工具解析（`check-guards-wired` / `guards-repo-report` / 矩阵入口）；改键前先找读者（R22 教训㊺） |
| ⑤ | 要验收某段守卫是否真的绿 | `npm run check:ops-runbook`（**链内同形式，含 `--selftest`**） | 链内该段是 `npm run <key>` = `node … --selftest && node …`；只跑 `node <script>` 会得出「单独绿但链内红」的假结论（R49 血案） |
| ⑥ | 要复现某一段守卫 / 跑真机并发脚本 | `node scripts/guards-repo-matrix.mjs --only <k>` | 单段复现用 `--only <k>`（输出仍是 `[k/N] … => exit N`）；**R51/R52 的真机并发脚本是「慢通道」**：需 docker + 本地 PG，**不进链**（`needs-env`） |
| ⑦ | **新增/删除脚本或测试文件** | `npm run atlas:refresh` | `check:atlas-counts` 量级层（脚本数/测试文件数的文档数字）会因新增而红 —— 这是**第 4 次**踩到；该入口**故意不接链、不自动跑**（自动衍生会让「文档数字」失去守卫意义），必须显式执行并 review diff |
| ⑧ | **改 CI 的 job 数 / 步数**（如给 `ci.yml` 加 job） | 同步 `docs/atlas/06-infra/deployment-and-ci.md` 里的 job 数 | 那里是**定点断言**，`atlas:refresh` **不会**自动刷新（R135 加 `web-flake-watch` 时 job 数 38→39 漏改 ⇒ 链第 24 段红） |
| ⑨ | **改迁移文件数** | 同步 **两处**：`docs/atlas/01-apps/admin-api/README.md`（`ADMIN_DOC`，守卫读它）与 `docs/atlas/06-infra/deployment-and-ci.md:36`（定点断言）；**别改 `03-data/README.md`** | 只有这两处有守卫读；改错位置等于没改，链在别人机器上红（R129 踩过） |

> **通用规则（R136）**：上面 ⑧⑨ 里的数字是**定点断言，不是自动生成物** ⇒ 改结构后按守卫报错**逐个改**；`npm run atlas:refresh` 只管**量级层**（脚本数/测试文件数），**不覆盖**这些定点数字。别指望自动刷 —— 那会让文档数字变成无人核对的关灯键。

> 一句话：**①②③④ 都不是"最佳实践"，而是本仓真实翻车过的地方**。改完不跑，红会在别人那里出现。

## SSRF 姿态闸：守卫覆盖边界（R70 裁决）

本条登记**两处「守卫覆盖边界」**，避免后来者把"没被覆盖"误读成"三端承诺分歧"（W4 已核实三端逐类一致）。契约事实源：`packages/executor-protocol/protocol.json` 的 `networkPolicy`（含 `addresses` / `metadataAddresses` / `switch.semantics` / `enforcement`）。

| # | 边界 | 裁决 | 依据 | 处置 |
|---|---|---|---|---|
| ① | admin `assertSafeGitRepoUrl` **恒放行 private-lan**（与执行器面差一档） | **契约允许的差异，不算缺口** | 契约 `networkPolicy` **没有 git 面**；`switch.semantics` 描述的是执行器/webhook 面；git 面在 `apps/admin-api/src/common/utils/safe-http.util.ts:540` 被显式定义为「public + IPv4 private-lan only」（内网自建 git 必须可用，属产品决定） | **不并入**四向/姿态比对；若契约将来新增 `git` 面再按新契约调整 |
| ② | admin **webhook 面不在真四向判据内** | **覆盖缺口**（守卫没跟上实现，不是承诺分歧） | R66 已把 webhook 面收紧到与契约**逐类同构**（`safe-http.util.ts:89-94` 注释），它有明确 posture，**应当**被四向判据覆盖；而 `check:protocol-three-way` 目前只看执行器面 | 登记为下一步：给 `check:protocol-three-way` 补 webhook 面覆盖（需真跑两侧实现，属独立改动） |

> 守卫侧的同款裁决写在 `scripts/check-posture-matrix-tables.mjs` 头注（`## 两处「覆盖边界」的裁决`）。
> 台账（`docs/AGENT-SWARM-PLAYBOOK.md` / `docs/PLAN-CLAIMS.md`）由 Lead 独占，本 worker 未改。

## 自检环境隔离（SELFTEST_SKIP_ENV_FILE）

> 一句话：**跑测试/自检时不许读开发者 `.env`**。键名全仓统一为 `SELFTEST_SKIP_ENV_FILE`，
> 三态语义见 `apps/admin-api/src/config/selftest-env.ts` / `apps/executor-node/src/config/env-file.ts` /
> `apps/executor-python/config_env_file.py`（三处实现逐字对齐，由 `check:env-entry-sweep` 钉住）。

### 语义（三态，只有显式 `"1"` 才跳过）

| 取值 | 行为 |
|---|---|
| **未设置** | **照常读** `.env`（生产 / compose / CI 行为与引入开关前逐字节一致） |
| `SELFTEST_SKIP_ENV_FILE=1` | **不读**任何 env 文件 |
| 其它任意值（`"0"` / `"true"` / 空串） | **照常读**（不发明宽松真值，避免"看起来关了其实开着"） |

### 三条约定

1. **测试夹具默认开**：任何跑测试的夹具/入口，必须在**任何断言之前**把
   `SELFTEST_SKIP_ENV_FILE=1` 放进环境。
   - `apps/executor-python/tests/conftest.py`：`os.environ.setdefault('SELFTEST_SKIP_ENV_FILE', '1')`；
   - `apps/admin-api`：jest `setupFiles: ["<rootDir>/../test/setup-env-file.ts"]`（该文件置键）。
     用 `setupFiles` 而非 `setupFilesAfterEnv`，因为它在**测试框架加载前**执行，早于
     `data-source.ts` 的 import 期 `dotenv.config()`；
   - `apps/executor-node`：**结构化豁免** —— 本包测试从不导入 `src/main.ts`（唯一的 dotenv 加载点），
     `collectCoverageFrom` 也排除它；豁免声明写在 `package.json` 的 `jest["//envHermetic"]`，
     并由 `check:executor-node-env-hermetic` 钉住「无 spec 导入 main」。
2. **生产代码不得隐式默认开**：只有**显式** `=1` 才跳过 `.env`。缺省值必须是"读"——
   任何"没配就默认关掉 .env"的写法都会让生产静默丢失配置。
3. **自检脚本必须显式传**：任何跑自检/守卫/真机压测、且**子进程会读 `.env`** 的脚本，必须显式设置该键，
   不许依赖「本机恰好没有 `.env`」。
   - **机制**：统一走 `scripts/lib/selftest-hermetic.mjs` 的 `hermeticEnv()` —— 它把
     `SELFTEST_SKIP_ENV_FILE=1` 合并进子进程 env（冻结常量 `HERMETIC_ENV`）；
   - 起 admin-api 的自检由 `check:guard-harness` 的接线判据（⑩）钉住"必须经 `hermeticEnv`"；
   - 起 **executor-node** 等其它应用进程的自检由 `check:env-switch-default-policy` 钉住同一件事
     （判据按行：同一行既有启动动作又有应用入口路径才判定为"起应用进程"）。

### 为什么不用「把 `.env` 藏起来」

删/改开发者 `.env`、或把它 `.gitignore` 掉，只是让本机"看起来绿"——CI 上本来就没有 `.env`，
本地差异反而被掩盖。开关的意义是**让同一份代码在两种环境下给出同一个结论**。

<a id="rotate-token-derivation-secret"></a>

## 轮换 per-executor 令牌派生密钥 {#rotate-token-derivation-secret}

> 适用：已把 `EXECUTOR_TOKEN_EPOCH_MODE=on` 的部署（ADR-030 ②′，令牌确定性派生）。
> 相关代码：`apps/admin-api/src/config/token-derivation-posture.ts`（启动告警）、
> `apps/admin-api/src/modules/executor/token-epoch-derivation.util.ts`（派生）、
> `apps/admin-api/src/modules/executor/executor.service.ts`（`mintEpochToken`，CAS 轮换）。

### 语义（先读这条，否则会误判影响面）

`EXECUTOR_TOKEN_DERIVATION_SECRET`（缺省回落 `EXECUTOR_SECRET`）只参与**签发时**的派生：
`token = HMAC-SHA256(K, 身份 ‖ startupId ‖ 轮换纪元)`。而**校验**只用
`bcrypt.compare(出示值, 行上 tokenHash)`（`executor-credentials.collaborator.ts:209/245/297`），
**从不重新派生**。

⇒ **换密钥不会吊销已签发的令牌**（这一点在 ADR-030 §5.5 有实测记录：旧令牌校验仍是 `true`）。
真正会变的是：**跨实例幂等**（K 不一致时两实例对同一纪元派生出不同令牌，输家复核失败会退到
「随机兜底」，多花一次轮换）与**下次按需轮换的产出**（该行旧令牌被覆盖 = 正常轮换语义）。

| 受影响 | 表现 | 自愈 |
|---|---|---|
| 已签发令牌 | **不受影响** | — |
| 跨实例幂等 | 混跑期两个实例派生不同令牌 ⇒ 输家复核不中 ⇒ 兜底随机（令牌仍可用，但多一次轮换） | 全部实例换成同一 K |
| 按需轮换的那一行 | 该身份下次取令牌拿到用新 K 派生的令牌，旧哈希被覆盖 ⇒ 该行旧令牌作废 | 执行器下一次 `POST /executors/token` 即拿到新令牌 |
| 回调 HMAC | 执行器仍用旧 `tokenHash` 签回调 ⇒ 回调校验被拒 | 取令牌/心跳时同步新哈希（≤ 一次心跳间隔） |
| 数据 | **无丢失**：执行、历史、派发都不依赖令牌明文 | — |

**失败半径量化**：以「一台执行器」为单位，影响面 = 该执行器下一次取令牌时多一次轮换 +
最多一次回调被拒；**不是**全机队 401。⇒ 但**仍不要在业务高峰做**：会叠加「取令牌 + 回调重试」
的额外请求与日志噪音。

### 流程

1. **准备**：生成新密钥（≥32 字符随机串，**不要**与 `EXECUTOR_SECRET` 相同）。

   ```bash
   openssl rand -hex 32      # 输出即为新密钥；只写进密钥管理系统，不进仓库/聊天记录
   ```

2. **灰度一台**：只给**一个** admin-api 实例注入新 `EXECUTOR_TOKEN_DERIVATION_SECRET` 并重启，
   其余实例保持旧值。观察两件事（各 5–10 分钟）：

   | 看什么 | 怎么判断「正常」 | 怎么判断「要回退」 |
   |---|---|---|
   | `foreign-rotation` 告警——即日志里 `Token idempotency: the cached plaintext … another admin-api instance has likely rotated it`（R13 过渡措施，`executor.service.ts` 的 `!plaintextVerifies` 分支） | 频率与换密钥前**同量级**（混跑期本来就会有，见上表第二行） | 出现数量级上升 ⇒ 说明实例间派生不一致被放大，回退 |
   | 执行器 401 率（`GET /api/executors/...` 与回调端点的 401 计数） | 与基线持平，且**不出现持续 401 循环** | 单台执行器连续 401 > 1 个心跳周期 ⇒ 回退 |

3. **全量**：灰度观察无异常后，给其余实例注入同一新密钥并逐个重启（**逐个**，不要同时）。

4. **回退**（可行，且不需要迁移）：把各实例的 `EXECUTOR_TOKEN_DERIVATION_SECRET` **写回旧值**
   并重启即可恢复幂等一致性。
   > 注意：回退**不会**让「已经被轮换掉的令牌」复活（那枚哈希已被新令牌覆盖）。这是正常轮换语义，
   > 执行器在下一次取令牌/心跳时自动换成可用令牌，**不丢数据**。

### 禁止事项

- **不要**在生产高峰做（会叠加取令牌 + 回调重试的额外请求）。
- **不要**把 `EXECUTOR_TOKEN_DERIVATION_SECRET` 设成与 `EXECUTOR_SECRET` 相同——
  共享口令会被复用为派生密钥（启动时会打 `Bootstrap` 级告警，见 `token-derivation-posture.ts`）。
- **不要**在 `EXECUTOR_TOKEN_EPOCH_MODE=off` 的实例上期待「换密钥」有任何效果：那条路径根本不派生。

## 升级 runbook

> 本节为 DOC-02 operator 手册补全项：给生产值班提供可重复的升级流程。详细发版检查项见 `docs/release-checklist.md`；这里强调运维执行顺序、回滚边界与升级后观测。

### 升级前准备

1. **确认版本与窗口**：记录当前 git tag/commit、目标 tag/commit、计划维护窗口、回滚负责人。
2. **冻结高风险操作**：暂停非必要批量任务、部署任务和人工触发，避免迁移窗口内产生难以归因的新执行记录。
3. **备份必需对象**：至少完成 PostgreSQL 逻辑备份和 `.env` secrets 备份；如启用 S3 日志或上传包依赖容器内 `uploads/`，同步按「备份对象清单」导出。
4. **核对环境变量**：对比 `.env.example` 与生产 `.env`，新增必填变量先补齐；新增安全开关保持默认值时要记录理由。
5. **查看迁移状态**：

```bash
# 容器内无 ts-node（dev 版 migration:show 依赖 src/ + ts-node），用纯 JS 等价命令：
docker compose exec admin-api node node_modules/typeorm/cli.js migration:show -d dist/data-source.js
```

> typeorm CLI shim 本身是纯 JS，不需要 ts-node；`dist/data-source.js` 已随镜像交付。
> `migration:run` / `migration:revert` 有现成 `:prod` 入口（`node dist/migration-lock-cli.js`，
> 带 pg_advisory_lock 互斥），直接用；`migration:show` 只读、无锁需求，无需加脚本。

### 标准升级步骤

> **顺序硬约束**：迁移必须先于新服务代码上线。凡「加列即写」迁移
> （如 0206 `agent_sessions.reviewKey`、0207 `sops.convertKey`），新服务 INSERT
> 立即带上新列；先起新服务、后跑迁移 ⇒ 迁移窗口内写入撞 `42703 undefined column`。
> 列可空只解决存量回填，不豁免此顺序。只有确认迁移向后兼容，才能在旧服务运行时迁移；
> 否则应先安排停写窗口。`deploy.sh` 已按迁移先行实现（备份 → 迁移 → 启动 → 健康门），
> 手工升级对齐同一顺序。

```bash
# 在已备份的干净部署目录中执行。子 shell 任一步失败即退出，不继续切换服务。
(
set -e
read -rp '目标发布标签或提交：' target
test -n "$target"
git fetch --tags origin
git checkout --detach "$target"

# 2. 根 Compose 的 admin-api 从源码构建，仅 pull 不会更新它的迁移文件
docker compose config --quiet
docker compose build admin-api
docker compose run --rm -T admin-api npm run migration:run:prod

# 3. 保持检出版本与构建配置不变，启动 API 和 Web
docker compose up -d --build admin-api admin-web --wait

# 4. 重启执行器，使运行时配置和 artifact 版本收敛
docker compose up -d --build executor-node executor-python
)
```

多 admin-api 实例部署时，先升级非 Leader 实例并确认健康，再切 Leader/流量；Redis Leader Election + DB 条件 claim 会保护调度唯一性，但维护窗口内仍建议避免人为批量触发。

### 升级后验证

- [ ] `docker compose ps` 全部关键服务 healthy。
- [ ] [存活与就绪探针](#查看服务状态)均返回 200，认证后确认 `/api/health/services` 中 DB/Redis/queue 正常。
- [ ] `docker compose exec admin-api node node_modules/typeorm/cli.js migration:show -d dist/data-source.js` 无待执行迁移。
- [ ] 管理后台可登录，任务列表、执行器列表、执行详情可打开。
- [ ] 手动触发一个低风险测试任务，执行记录进入终态且日志可读。
- [ ] `/api/metrics` 可抓取，Grafana dashboard 无新增 target down / queue backlog / DB pool 饱和告警。
- [ ] 如启用通知渠道，发送一条测试通知或触发低风险告警链路验证外发。

### 回滚边界

- **仅代码/UI 回滚**：若迁移未执行或确认迁移为向后兼容，可切回上一 tag 并 `docker compose up -d --build`。
- **迁移已执行**：优先查迁移是否提供安全 `revert`；涉及数据结构收缩、加密信封、append-only 守卫等变更时，不要盲目 `migration:revert`，先在测试库用升级前备份演练。
- **数据回滚**：只有在业务接受恢复到备份点、并确认会丢弃备份点之后的新任务/审计/执行记录时，才从 pg_dump 恢复。

```bash
# 代码回滚
git checkout <previous-tag-or-commit>
docker compose up -d --build admin-api admin-web executor-node executor-python

# 迁移回滚（仅限已确认可逆迁移）
docker compose exec admin-api npm run migration:revert:prod

# 极端情况：从备份恢复数据库
gunzip -c /backup/autoflow/db_YYYYMMDD_HHMMSS.sql.gz \
  | docker compose exec -T postgres psql -U autoflow autoflow
```

### 升级记录归档

每次升级后归档：目标版本、迁移列表、备份路径、验证截图/日志、异常与回滚动作。存量库跨 3 个版本升级演练仍归 QA-08，演练结果应反哺本 runbook。

---

## 故障排查

### 任务一直处于 `pending` 状态

先在管理后台核对执行器在线状态、运行时类型和最后心跳。再在根 Compose 栈检查 BullMQ 队列（默认 Redis 逻辑库 0，使用其他库时请加 `-n` 指定库号）。

```bash
# 按提示输入 Redis 口令，不要将口令直接写入命令行
docker compose exec redis redis-cli --askpass
```

```text
LLEN bull:task-queue:wait
LLEN bull:task-queue:active
ZCARD bull:task-queue:failed
ZCARD bull:task-queue:delayed
QUIT
```

结合 `docker compose logs --tail=100 admin-api` 和执行记录判断是否持续积压。`wait`、`active` 是列表，`failed`、`delayed` 是有序集合；单次计数不能证明某个任务的状态。

常见根因：
- 执行器全部下线或未注册（检查 `EXECUTOR_SECRET` 配置是否一致）
- 执行器类型不匹配（任务指定了 `node` 但只有 `python` 执行器在线）
- Redis 连接中断导致队列不消费（先按[Redis 连接失败](#redis-连接失败)核对认证和连通性）

### 任务执行失败，报 `timeout`

1. 检查任务脚本是否有死循环或长时间等待
2. 在任务设置中调大 **超时时间**（默认 60 秒）
3. 检查执行器机器的网络连通性

```bash
# 查看执行器资源占用
docker compose stats --no-stream executor-node
```

### 数据库连接失败

```bash
# 检查 PostgreSQL 是否正常运行
docker compose ps postgres

# 测试连接
docker compose exec postgres pg_isready -U autoflow

# 查看 PostgreSQL 日志
docker compose logs postgres
```

### Redis 连接失败

```bash
# 根 Compose 强制认证；按提示输入 Redis 口令
docker compose exec redis redis-cli --askpass PING
# 应返回 PONG

# 查看内存使用
docker compose exec redis redis-cli --askpass INFO memory
```

### 上传大包报 413 或 /api 请求 404

Admin Web 内置 Nginx 的 `/api/` 前缀 location 承担所有 API 代理：`proxy_pass` 不带 URI，原样保留 `/api` 前缀（与 admin-api 的全局前缀 `api` 对齐），若手工调整配置误加尾斜杠会剥离前缀，导致所有接口 404。`client_max_body_size 510m` 是为上传体积预留的（执行器包最大 500MB、应用包 200MB、PyPI 代理包 50MB，nginx 默认仅 1m），收到 413 时先确认该指令未被移除或被其他 location 覆盖。

### 执行日志实时流中断

执行日志 SSE 流（`/api/tasks/<id>/executions/<execId>/logs/stream`）使用专有正则 location 代理（`proxy_read_timeout 1h`、`proxy_buffering off`），与通用 `/api/` 的 60s 读超时隔离。若实时日志在固定时间点断开，检查两份 nginx 配置（`apps/admin-web/nginx.conf` 与 `infra/nginx/default.conf`）中该 location 是否存在且 `proxy_read_timeout` 未被调小；应用侧另有 15s `": ping"` 保活帧兜底，勿在其之前叠加会缓存响应的代理层。

### 磁盘空间告警

```bash
# 查看磁盘使用
df -h

# 清理 Docker 不再使用的镜像、容器、卷
docker system prune -f

# 清理旧的执行日志（超过 90 天）
find ./data/executor-logs -name '*.log' -mtime +90 -delete
```

> **执行记录（`task_executions`）的保留期**：由 `TASK_EXECUTION_RETENTION_DAYS`
> （默认 **90**）控制，每日 02:00 cron（`executor.service.cleanupOldRecords`，
> 多实例下仅 cron Leader 执行）分批删除 `createdAt` 早于该天数的行 —— 这是
> **不可逆的硬删除**，且**没有归档表**：删行会连带回收该行的执行日志、并在
> `LOG_STORAGE_DRIVER=s3` 下先 `remove` 对应的 S3 日志对象再删行（否则指针随
> 行消失、对象永远无人回收）。因此：
>
> - 需要留档的历史（审计、复盘、计费口径）**必须在到期前自行导出**，没有
>   "先归档再删除"的自动路径；
> - 调小该值等于**提前丢弃历史**，属于破坏性变更，改前先备份；
> - 非法/零/负数会被归一为 90（取用点也再归一一次）——这是刻意的危险方向防护：
>   cutoff 一旦被推到未来就会把整张表删空。

---

## 监控与告警

### Prometheus 指标

指标端点：`http://localhost:3105/api/metrics`。该端点挂 `MetricsScraperAuthGuard`：推荐在 `.env` 配置专用抓取令牌 **`METRICS_SCRAPER_TOKEN`**（`Authorization: Bearer <METRICS_SCRAPER_TOKEN>` 恒时比较放行，且**仅授予 `GET /api/metrics`**，不授予其余 JSON 业务读面；Compose `monitoring` profile 已自动将该令牌写入 Prometheus `credentials_file`）。未配置 `METRICS_SCRAPER_TOKEN` 时端点回落普通 JWT 校验，切勿写死 15 分钟 TTL 的用户 access token，按 `docs/observability/README.md` 第 1 节配置反代注入或令牌刷新 sidecar。

关键指标：

| 指标名 | 说明 |
|--------|------|
| `autoflow_scheduler_ticks_total` | 调度扫描 tick 次数；停增通常表示调度停摆 |
| `autoflow_queue_depth{state="waiting"}` | BullMQ 等待队列深度；`>100` 持续 10m 为默认积压告警 |
| `autoflow_db_pool_active_connections` / `autoflow_db_pool_max_connections` | PG 连接池水位，active/max 超过 80% 需关注 |
| `autoflow_sse_streams_active` / `autoflow_sse_streams_limit` | SSE 日志流槽位水位；多实例按 Prometheus 的 instance 维度求和 |
| `autoflow_execution_callback_auth_total{result}` | 执行回调认证结果分类，bad signature / shared invalid 应接近 0 |
| `autoflow_scheduler_trigger_latency_ms_bucket` | 调度触发延迟直方图，用于 Grafana P99 面板 |
| `autoflow_node_heartbeat_sweep_total{outcome}` | 5 分钟 leader cron：一次 tick 恒 +1。`outcome=leader_skipped`（非 leader 跳过，零 DB 查询）/ `no_candidate`（扫描 0 行）/ `offline`（≥1 台 online 节点置 offline）/ `error`（扫描抛错，已被 guardedCron 吞掉，原有 warn 不丢）。 |
| `autoflow_employee_thread_sweep_total{outcome}` | 10 分钟 leader cron：一次 tick 恒 +1。`outcome=leader_skipped` / `no_candidate` / `closed`（≥1 个 active thread 置 closed）/ `error`（同上）。成功档仅有各自专属标签（node=`offline`，thread=`closed`），两指标均铺全部 5 档 0 值基线。 |
| `process_resident_memory_bytes` | admin-api 进程 RSS 内存占用（默认指标开启时存在） |

**维护 sweep 告警建议**（多实例按 Prometheus `instance` 维度看，leader 漂移会让
`leader_skipped` 在非 leader 实例上稳定增长，属正常）：

- **调度停摆**：`sum(rate(autoflow_node_heartbeat_sweep_total{outcome=~"offline|no_candidate"}[30m])) == 0` 持续 30m ⇒ 没有任何实例在执行 node sweep（leader 竞选 / Redis 租约 / cron 注册故障），同时对照 `autoflow_scheduler_ticks_total`。
- **持续失败**：`increase(autoflow_node_heartbeat_sweep_total{outcome="error"}[15m]) > 0`（或 employee 同式）⇒ 查 PG 连接 / 条件 UPDATE 异常；原 `CRON-GUARD:` warn 仍在日志里。
- **异常掉线风暴**：`rate(autoflow_node_heartbeat_sweep_total{outcome="offline"}[15m]) > 0.05` ⇒ 大量节点心跳超时（网络抖动 / 执行器批量离线），`NODE_HEARTBEAT_TIMEOUT_MS` 调得过小会放大此信号。
- **线程收敛活跃**：`increase(autoflow_employee_thread_sweep_total{outcome="closed"}[1h]) > 0` 通常为健康收敛；若长期为 0 且 `no_candidate` 也为 0，说明 sweep 未真正运行。

**接线状态（R289）**：以上建议已落地为 `config/monitoring/alerts.yml` 的三条规则 `AUTOFLOW_SWEEP_STALLED` / `AUTOFLOW_SWEEP_ERROR` / `AUTOFLOW_NODE_SWEEP_OFFLINE_STORM`（阅读版 `docs/observability/alerting-rules.yml` 同步）；其中停摆判据先排除 `leader_skipped` 再求和（否则 follower 的每 tick +1 会掩盖真停摆），掉线风暴按「每 tick 恒 +1」口径改用 1h `increase >= 3`（原建议 `rate(...[15m]) > 0.05` 在该口径下理论不可达），线程 sweep 的「长期无 `closed`/`no_candidate`」由停摆 + error 两条联合覆盖，不另设重复告警。

相关环境变量：`NODE_HEARTBEAT_TIMEOUT_MS`（默认 180000ms，显式配置必须 30000..3600000；Joi 启动期拒绝越界，resolver 对绕过 ConfigModule 的调用仍 clamp）。

### 接入 Grafana

观测性资产在 `docs/observability/`：

- `grafana-dashboard.json`：可导入 dashboard，uid `autoflow-obs-v1`，覆盖调度健康、回调认证、进程资源、容量水位和调度延迟。
- `alerting-rules.yml`：Prometheus 告警规则，包含 scheduler down、metrics target down、queue backlog、callback auth 异常等规则。
- `README.md`：抓取鉴权、Grafana 导入、Alertmanager → 平台通知渠道路由和完整指标字典。

Grafana 中添加 Prometheus 数据源后导入 dashboard JSON；多实例部署时按 `instance` 变量查看单实例，按 job 聚合查看整体水位。

### 通知告警配置

在管理后台 **「设置 → 通知配置」** 中配置：

- **企业微信**：填写群机器人 Webhook URL
- **钉钉**：填写钉钉机器人 Webhook + Secret
- **Slack**：填写 Incoming Webhook URL
- **邮件**：配置 SMTP 服务器信息

任务执行失败时，系统会自动向已配置的渠道发送告警通知。

### 告警规则与 Runbook（config/monitoring/alerts.yml）

compose monitoring profile 的接线告警规则集在 `config/monitoring/alerts.yml`（共 **54 条**规则；prometheus.yml 的 `rule_files: /etc/prometheus/alerts.yml` 挂载，evaluation_interval 15s）。每条规则的表达式、`for` 时长与中文 annotations（summary/description 内嵌排查指引）以该文件为准；本节是运维侧全量速查表。

规则集覆盖四个层次：**基础可达性**（InstanceDown / 全局与单实例指标抓取失联）、**业务与安全信号**（调度活性与丢拍、执行结果与僵尸收尾门禁、通知投递与 SSRF 拦截、AI 分析、SSE 槽位与票据安全、Agent 预算/边界/静默降级、HTTP RED 与 503 容量面、回调认证与配置推送鉴权）、**容量水位**（执行器在线与磁盘水位、PG 连接池、Redis 内存 noeviction 防线）以及**维护 sweep 与编排/队列健康**。阈值均为低流量自部署场景的保守起点，建议上线观察两周基线后按 p99 的 2~3 倍回调。

| 分组 | alert | severity | 触发条件（表达式要点） | 首响排查方向 |
|------|-------|----------|------------------------|--------------|
| 可达性 | `InstanceDown` | warning | `up == 0` 持续 5m（per-target） | 目标进程存活、容器网络 |
| 可达性 | `AUTOFLOW_METRICS_TARGET_DOWN` | critical | `absent(autoflow_scheduler_ticks_total)` 持续 5m | admin-api 全体 target 失联：进程挂死 / 端点被关 / 抓取 401（核对 `METRICS_SCRAPER_TOKEN` 或 JWT，见上文「Prometheus 指标」） |
| 可达性 | `AUTOFLOW_METRICS_INSTANCE_DOWN` | critical | `up{job="admin-api"} == 0` 或 `up == 1` 但该 instance 缺 `autoflow_scheduler_ticks_total` 持续 5m | 单副本指标失联（多副本下全局 absent 不响）：定位该副本容器日志、抓取凭据与 `METRICS_PROMETHEUS_ENABLED` |
| 调度 | `AUTOFLOW_SCHEDULER_DOWN` | critical | `sum(rate(autoflow_scheduler_ticks_total[10m])) == 0` 持续 5m | tick 仅 leader 递增，集群求和为 0 = 无实例在调度；查 leader 竞选、Redis（leader 锁）、DB |
| 调度 | `AUTOFLOW_SCHEDULER_SLOT_MISSED` | critical | `increase(autoflow_scheduler_cron_slots_missed_total[10m]) > 0` 持续 1m | 计划落点丢失：查事件循环长阻塞、容器 CPU 节流或时钟跳变；丢拍不自动补发，人工确认受影响 cron 并补跑 |
| 调度 | `AUTOFLOW_QUEUE_UNREADABLE` | critical | `autoflow_queue_up == 0` 持续 5m | Redis 断链：进程、密码同源、与 redis-exporter 的 `redis_up` 对照定位故障面 |
| 调度 | `AUTOFLOW_QUEUE_BACKLOG` | warning | `waiting > 100` 持续 10m | 对比 active 曲线：高等待低活跃 = 消费端停摆；高等待高活跃 = 执行器容量不足 |
| 调度 | `AUTOFLOW_SCHEDULER_TRIGGER_FAILURES` | warning | `failed` 触发 15m 内增长 | PG 触发领取异常：触发日志、连接池水位 |
| 执行 | `AUTOFLOW_EXECUTION_FAILURE_RATE_HIGH` | warning | `failed+timeout` 速率 > 0.01/s（≈3 个/5 分钟）持续 10m | 按 failureReason 分组定位；单类任务失败查脚本，普遍失败查执行器资源/网络 |
| 执行 | `AUTOFLOW_EXECUTION_FAILURE_STORM` | critical | `failed+timeout` 速率 > 0.05/s（≈15 个/5 分钟）持续 10m | 系统性故障口径：失败原因是否集中、执行器是否批量离线、最近发版是否回滚 |
| 执行 | `AUTOFLOW_EXECUTION_KILLED_SPIKE` | warning | `killed` 15m 内 > 5 | killed 只来自人工 kill，成批出现 = 上游信号（自动化失控或批量止损），查操作来源 |
| 执行 | `AUTOFLOW_STALE_FINALIZATION_DEFERRED` | warning | 按 `reason` 分组，`increase(autoflow_stale_finalization_deferred_total[1h]) > 0` 持续 5m | 僵尸收尾门禁拒绝：被拒行保持 RUNNING、继续占执行器槽位。查 `execution_finalizations.recoveryHistory` 确认新工作已成功 → 人工 kill/cancel 该 executionId |
| 通知 | `AUTOFLOW_NOTIFICATION_FAILURE_RATE_HIGH` | warning | 单渠道 `failure` 15m 内 > 3 | 渠道凭据失效 / 出网受限；管理台测试通知复现 |
| 通知 | `AUTOFLOW_NOTIFICATION_FAILURE_STORM` | critical | 全渠道 `failure` 15m 内 > 10 | 多渠道齐挂 = admin-api 出网故障；恢复前告警外发静默，盯 Alertmanager UI |
| 通知 | `AUTOFLOW_NOTIFICATION_BLOCKED_SPIKE` | warning | 单渠道 `blocked` 15m 内 > 0 持续 1m | SSRF 策略拦截（正常应恒 0）：核对渠道 URL 是否被改为内网/回环/云元数据，或查审计日志排查安全事件 |
| AI | `AUTOFLOW_AI_ANALYSIS_CONTINUOUS_FAIL` | warning | 30m 内 `fail ≥ 3` 且 `ok == 0` | fail-open 生效中（分析缺失落库）：provider key/额度/网络；恢复后不自动补分析 |
| SSE | `AUTOFLOW_SSE_STREAMS_REJECTED` | warning | 拒绝计数 10m 窗口增长持续 10m | 槽位饱和已发生（用户侧 503）：查前端连接泄漏，必要时调大 `SSE_MAX_STREAMS_GLOBAL` |
| SSE | `AUTOFLOW_SSE_STREAM_CAPACITY_HIGH` | warning | `sum(active)/sum(limit) > 0.8` 持续 10m | 拒绝前的先行水位：定位长挂流页面 |
| SSE 安全 | `AUTOFLOW_SSE_TICKET_REJECTED` | warning | `autoflow_sse_ticket_rejected_total{reason="wrong_path"}` 15m 内 > 0 持续 1m | 安全信号（正常恒 0）：SSE 票据被复用于非 stream 路由，立即定位 `sub`/来源 IP、吊销该用户全部会话并检查反代日志脱敏 |
| Agent | `AUTOFLOW_AGENT_BUDGET_EXCEEDED_SPIKE` | warning | 单 `reason` 30m 内 > 5 | 按 reason 分辨循环空转 / 模型变慢 / 预算失配；成本对账用 `autoflow_agent_tokens_total` |
| Agent | `AUTOFLOW_AGENT_DENIED_SPIKE` | warning | 单 `reason` 15m 内 > 10 | 边界拦截突增 = 安全信号：越界尝试保留轨迹取证，或工具集配置漂移 |
| Agent 降级 | `AUTOFLOW_AGENT_EVENT_APPEND_FAILED_TOTAL` | warning | 按 `kind` 分组，`autoflow_agent_event_append_failed_total` 10m 内 > 0 持续 10m | 旁路取证事件写入失败（主链不受影响但证据面有缺口）：查 DB 写入面与 `agent_events` 约束/迁移 |
| Agent 降级 | `AUTOFLOW_AGENT_APPROVAL_STATUS_READ_FAILED_TOTAL` | warning | `autoflow_agent_approval_status_read_failed_total` 10m 内 > 0 持续 10m | 审批状态读取失败导致重放降级为「状态未知」：修 DB 查询面并核对挂起会话的真实审批状态 |
| Agent 降级 | `AUTOFLOW_AGENT_WATCH_BREAKER_CHECK_FAILED_TOTAL` | warning | `autoflow_agent_watch_breaker_check_failed_total` 15m 内 > 0 持续 15m | 巡检熔断器读数失败（fail-open 放行会继续烧 LLM 额度）：查 `agent_sessions` 查询面，provider 异常时手工关 `agent.trigger.cronEnabled` |
| Agent 降级 | `AUTOFLOW_AGENT_EVENT_TRIGGER_FAILED_TOTAL` | critical | 按 `stage` 分组，`autoflow_agent_event_trigger_failed_total` 15m 内 > 0 持续 15m | 领域事件达阈值却未起会话：`session_create` 查 DB 写入，`enqueue` 查 Redis/BullMQ 并清理永久 pending 行 |
| Agent 上下文 | `AUTOFLOW_AGENT_CONTEXT_UNRECOVERABLE_TOTAL` | warning | `autoflow_agent_context_unrecoverable_total` 15m 内 > 0 持续 10m | 预判上下文无法靠折叠救回并终止（默认开关关闭）：核对 `AGENT_CONTEXT_MAX_TOKENS` 与模型真实窗口 |
| Agent 上下文 | `AUTOFLOW_AGENT_CONTEXT_NOT_CONVERGING_TOTAL` | warning | `autoflow_agent_context_not_converging_total` 15m 内 > 0 持续 10m | 折叠连续 ≥2 轮未收敛：检查 `contextFoldLedger`，调小 `AGENT_CONTEXT_MIN_RECENT_MESSAGES` 或缩短大工具输出 |
| HTTP RED | `AUTOFLOW_HTTP_5XX_RATE_HIGH` | warning | `status_class="5xx"` 占比 > 5% 持续 10m（不含 503） | 按 route 定位报错处理器或 `unmatched` 全局过滤器异常栈，伴生观察 PG/Redis 告警 |
| HTTP RED | `AUTOFLOW_HTTP_TEMPORARY_UNAVAILABLE_RATE_HIGH` | warning | `status_class="5xx-temporary"`（仅 503）占比 > 2% 持续 15m | 容量面信号（非代码 500）：查执行器在线数/槽位、滚动升级窗口或 fail-closed 依赖 |
| HTTP RED | `AUTOFLOW_HTTP_LATENCY_P99_HIGH` | warning | 非 5xx/503 请求 P99 > 2000ms 持续 10m | 对照均值与 P99，结合 `autoflow_db_pool_waiting_requests` 与事件循环延迟定位慢 SQL 或长尾 |
| 容量 | `AUTOFLOW_ALL_EXECUTORS_OFFLINE` | critical | `sum(autoflow_executors_online) == 0` 且 `total > 0` 持续 10m | 全部执行器离线：查进程存活、心跳与 `offlineReason`、网络回连与 token 轮换状态 |
| 容量 | `AUTOFLOW_EXECUTOR_DISK_USAGE_HIGH` | warning | `> 85` 持续 10m（per-executor） | 清理任务产物 / 解释器缓存池（见上文「磁盘空间告警」及执行器 `/api/gc-workdir`） |
| 容量 | `AUTOFLOW_EXECUTOR_DISK_USAGE_CRITICAL` | critical | `> 95` 持续 5m | 即将写满：立即清理或排空摘除节点，避免写入失败把执行打成 FAILED |
| 容量 | `AUTOFLOW_DB_POOL_WAITING` | warning | `waiting_requests > 0` 持续 5m | 池饱和：利用率 active/max、慢查询、连接泄漏；评估 `DB_POOL_SIZE` |
| Redis | `AUTOFLOW_REDIS_MEMORY_HIGH` | warning | `used/maxmemory > 0.9` 持续 10m | noeviction 防线：`redis-cli --bigkeys`、未设 TTL 集合，评估扩容 `--maxmemory` |
| Redis | `AUTOFLOW_REDIS_MEMORY_CRITICAL` | critical | `used/maxmemory > 0.95` 持续 5m | 写入拒绝临界：BullMQ 入队 / leader 锁 / 心跳即将失败，立即清理或扩容 |
| Redis | `AUTOFLOW_REDIS_UNREACHABLE` | critical | `redis_up == 0` 持续 2m | exporter 活着但连不上 Redis：密码轮换不同源、容器假死 |
| 推送鉴权 | `AUTOFLOW_PUSH_AUTH_STILL_UNAUTHORIZED` | critical | `still_unauthorized` 15m 内增长 | 重签重试后仍 401 = token 顽固失配，rotate-token 重新下发 |
| 回调认证 | `AUTOFLOW_CALLBACK_AUTH_EXPIRED_ELEVATED` | warning | `v1_expired` 速率 > 0.05/s 持续 15m | 宽松：多为超时后迟到的合法回调，核对 token TTL 与任务超时配置 |
| 回调认证 | `AUTOFLOW_CALLBACK_AUTH_SIGNATURE_CRITICAL` | critical | `v1_bad_signature\|legacy_shared_invalid` > 0.01/s 持续 5m | 应≈0：secret 轮换不同步或伪造探测，安全口径取证 |
| 回调认证 | `AUTOFLOW_CALLBACK_AUTH_MISUSE` | warning | 绑定/缺 token/缺地址合计 > 0.1/s 持续 10m | 集成配置错误：复用 token、漏 header，按执行器定位修正 |
| 维护 Sweep | `AUTOFLOW_SWEEP_STALLED` | critical | 排除 `leader_skipped` 后 node 或 employee-thread sweep 30m 速率为 0 持续 30m | 没有任何实例在跑维护 sweep：查 leader 竞选、Redis 租约、cron 入口与 DB 可达性 |
| 维护 Sweep | `AUTOFLOW_SWEEP_ERROR` | warning | node 或 employee-thread sweep `outcome="error"` 15m 内 > 0 持续 5m | 扫描抛错被 guardedCron 吞掉：按 `CRON-GUARD:` 过滤日志查异常栈与 PG 条件 UPDATE |
| 维护 Sweep | `AUTOFLOW_NODE_SWEEP_OFFLINE_STORM` | warning | node sweep `outcome="offline"` 1h 内 ≥ 3 轮 持续 10m | 持续扫出掉线节点：对照执行器在线数、网络抖动与 `NODE_HEARTBEAT_TIMEOUT_MS` |
| 编排 | `AUTOFLOW_ORCHESTRATION_RUN_FAILURE_HIGH` | warning | `autoflow_orchestration_run_terminal_total{status="failed"}` 15m 内 > 0 持续 10m | 编排 run 失败收敛：按 runId 查编排轨迹，区分预算触顶、SLA 违约还是下游工具故障 |
| 编排 | `AUTOFLOW_ORCHESTRATION_SLA_BREACH` | warning | `autoflow_orchestration_node_sla_breach_total` 15m 内 > 0 持续 5m | 节点超时被升级为 escalated：查卡住的节点/工具调用，按需人工 takeover/cancel |
| 编排 | `AUTOFLOW_ORCHESTRATION_BUDGET_EXCEEDED_SPIKE` | warning | `autoflow_orchestration_node_budget_exceeded_total` 30m 内 > 5 持续 10m | 编排节点频繁因预算触顶失败：对照 Agent 预算 reason 排查循环空转或预算失配 |
| 编排 | `AUTOFLOW_ORCHESTRATION_INTERVENTION_SPIKE` | warning | 按 `action` 分组，`autoflow_orchestration_intervention_total` 15m 内 > 0 持续 10m | 人工干预频次升高：区分 takeover/reassign/cancel，复盘自动恢复链路 |
| 编排 | `AUTOFLOW_ORCHESTRATION_ESCALATION_DISPOSITION` | warning | 按 `action` 分组，`autoflow_orchestration_escalation_disposition_total` 15m 内 > 0 持续 10m | 升级处置结局集中出现：对照 escalation 记录与审计日志评估策略调优 |
| 健康与队列 | `AUTOFLOW_HEALTH_COMPONENT_UNHEALTHY` | critical | `autoflow_health_component_status == 2` 持续 5m | 核心健康组件不可用：查 `GET /api/health/detailed` 对应 component 详情与依赖水位 |
| 健康与队列 | `AUTOFLOW_HEALTH_COMPONENT_DEGRADED` | warning | `autoflow_health_component_status == 1` 持续 10m | 健康组件处于降级态：结合 `/api/health/detailed` 与水位曲线评估是否提前扩容或清理积压 |
| 健康与队列 | `AUTOFLOW_TASK_QUEUE_WORKERS_MISSING` | critical | `autoflow_queue_workers{queue="task-queue"} == 0` 持续 5m | 执行派发队列无消费者：核对执行器存活/心跳与 Redis 连通（排除 `autoflow_queue_up == 0`） |
| 健康与队列 | `AUTOFLOW_AGENT_QUEUE_WORKERS_MISSING` | warning | `autoflow_queue_workers{queue="agent-jobs"} == 0` 持续 10m | Agent 队列无消费者：核对 admin-api Agent worker 装配与共享 Redis 连接 |
| 健康与队列 | `AUTOFLOW_AGENT_QUEUE_BACKLOG` | warning | `autoflow_queue_depth{queue="agent-jobs",state="waiting"} > 20` 持续 10m | Agent 队列等待积压（并发上限固定 2）：排查等待审批/长 LLM 调用或上游批量触发 |

补充说明：

- **Redis 内存告警的前提**：compose 已把 Redis 固定为 `--maxmemory 256mb --maxmemory-policy noeviction`——内存触顶后写入被 OOM 拒绝（BullMQ 入队、leader 锁、心跳全受损），因此用 `redis_memory_used_bytes / redis_memory_max_bytes` 比值告警（>0.9 warning / >0.95 critical）促扩容而非丢数据；表达式带 `redis_memory_max_bytes > 0` 守卫（未设 maxmemory 时不误报）。`redis_*` 系列由 monitoring profile 的 `redis-exporter` 服务（`oliver006/redis_exporter`，`REDIS_ADDR=redis:6379`，复用 `REDIS_PASSWORD`）暴露，prometheus.yml 已按 job `redis` 抓取。
- **与 `docs/observability/alerting-rules.yml` 的关系**：那份是阅读版规则集（**24 条**启用规则）；本文件是 compose 接线版（**54 条**全量规则），同名规则由 `npm run test:alerts` 做语义级一致性对账。
- **runbook 链接**：54 条规则每条都带 `annotations.runbook_url`（**http(s) 绝对 URL**），锚点指向 `docs/observability/README.md` §3.6 的逐条 runbook 小节——告警经 Alertmanager → `POST /api/alerts/webhook` 转成通知后，正文末尾会出现可点击的 `Runbook: <url>` 段（映射层 `alert-webhook.mapping.ts` 同时兼容旧的相对路径 `annotations.runbook:`，按仓库文档地址补全）。改仓库地址/分支/小节标题时要同步这 54 处。
- **变更守卫**：规则文件改动跑 `npm run test:alerts`（= `scripts/check-alerts-rules.mjs --selftest && …` 实扫：零依赖 YAML 解析 + 每规则必有 expr/for/severity/annotations + `runbook_url` 必须是绝对 URL 且锚点真的存在（死链即红）+ expr 指标名必须存在于 `apps/admin-api/src/modules/metrics/` 声明清单或 exporter 白名单，防止臆造指标名；第 4 轮审计 T1 起再加一层 expr 静态体检——括号/引号配平与截断、恒真恒假、对 gauge 用 rate/increase、`histogram_quantile` 缺 `*_bucket`、全式无比较运算符均红并点名 `告警名:行号`，`for` < 2×抓取间隔只 warn）。看板/告警里的 **label 取值** 另有一道守卫：`apps/admin-api/src/modules/metrics/__tests__/dashboard-label-values.spec.ts`（取值必须落在 `RUNTIME_COUNTERS[...].labelValueSets` 里，防止 `status="SUCCESS"` 这类大小写漂移再次变成「面板永远无数据」）。
- **promtool**：本机未装 promtool，表达式语法守卫只到「结构 + 指标名 + 上面那层保守静态体检」层面（不是 PromQL 解析器，正则/字面量级别的微妙错误仍可能漏）；上真机后建议在部署前补跑 `promtool check rules config/monitoring/alerts.yml`（或 `docker run --rm -v $PWD/config/monitoring/alerts.yml:/etc/prometheus/alerts.yml prom/prometheus:v2.53.0 promtool check rules /etc/prometheus/alerts.yml`）。

### 执行器 Day-2 运维端点（Node / Python 双端对等）

Node 执行器（默认 `:8002`）与 Python 执行器（默认 `:8001`）已提供对等的 Day-2 运维、诊断与遥测接口（全部返回 `Cache-Control: no-store`；指标前缀为 `acf_executor_*`，详情见 [观测性指南 §7](observability/README.md#7-执行器观测与遥测node--python-双端对等)）：

| 端点 | 方法 | 鉴权 | 运维用途 |
|---|---|---|---|
| `/metrics` | `GET` | `EXECUTOR_METRICS_AUTH`（默认 `required`）/ `EXECUTOR_METRICS_TOKEN` | 导出 `acf_executor_*` Prometheus 指标（存活、排空、活跃任务、累计终态、内存/堆/事件循环或主备切换） |
| `/api/diagnostics` | `GET` | 执行器令牌 | 上线前与故障排查快照（版本、协议号 v9、PID、排空态、Admin API 拓扑、工作目录与沙箱状态） |
| `/api/telemetry/runtime` | `GET` | 执行器令牌 | 运行时遥测与磁盘可用余量（含 `EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES` 水位） |
| `/api/drain` | `POST` | 执行器令牌 | 滚动升级/维护前优雅排空：立即拒绝新单并按有界超时等待在途任务完成 |
| `/api/config/effective` | `GET` | 执行器令牌 | 输出脱敏后的生效配置及每项来源（`env` / `default`），排查配置漂移 |
| `/api/gc-workdir` | `POST` | 执行器令牌 | 有界工作目录清理（默认 `dryRun=true` 预览；保护基础目录、拒绝符号链接工作根目录且不跟随符号链接） |
| `/api/probe-egress` | `POST` | 执行器令牌 | 出站连通性与 `EXECUTOR_EGRESS_ALLOW_HOSTS`/代理策略验证（DNS Pinning 防重绑定，零回显凭据） |
| `/api/sandbox/self-test` | `POST` | 执行器令牌 | 非破坏性沙箱自检（校验 `bwrap`、工作目录根遮罩顺序与敏感 env 清理） |

```bash
# 示例：滚动升级前对 Node 执行器做沙箱自检、排空与工作目录 dry-run 预检
curl -fsS -H "Authorization: Bearer $EXECUTOR_SECRET" http://127.0.0.1:8002/api/diagnostics
curl -fsS -X POST -H "Authorization: Bearer $EXECUTOR_SECRET" http://127.0.0.1:8002/api/sandbox/self-test
curl -fsS -X POST -H "Authorization: Bearer $EXECUTOR_SECRET" -H "Content-Type: application/json" \
  -d '{"dryRun":true}' http://127.0.0.1:8002/api/gc-workdir
curl -fsS -X POST -H "Authorization: Bearer $EXECUTOR_SECRET" -H "Content-Type: application/json" \
  -d '{"timeoutMs":30000}' http://127.0.0.1:8002/api/drain
```

---

## 企业运维控制面 Runbook 速查

以下控制面企业运维接口均需 JWT 认证（写操作与集群管理面默认 ADMIN-only，全量落审计）：

| 运维场景 | 核心接口 | 典型值班动作 |
|---|---|---|
| **维护窗口与发布冻结** | `/api/maintenance-windows*`（含 `active`、`calendar`、`conflict-preview`、`:id/impact`） | 发版或高危变更前创建冻结窗口，先跑只读冲突预览与影响面评估再锁定窗口 |
| **跨环境配置晋升** | `/api/env-promotion/bundles*`、`/api/env-promotion/import/preview` | 将 dev/staging 的任务/策略/编排打包导出，经预检、审批后受控应用至生产并支持回滚 |
| **投递诊断与 Webhook 发件箱 SLO** | `/api/delivery-diagnostics/*`、`/api/webhook-outbox/*`（含 `/slo`、`/deliveries`、`/deliveries/:id/replay`、`/deliveries/bulk-replay`、`/circuits/:endpointKey/reset`） | 排查通知/事件/回调投递延迟与 24h/7d SLO，重置跳闸端点熔断器并单条或批量（上限 50）重放 DLQ |
| **依赖 DAG 与爆炸半径** | `GET /api/scheduler/dependency-dag/graph`、`POST /api/scheduler/dependency-dag/blast-radius` | 变更任务/执行器/凭据前只读检测 Tarjan SCC 环路、悬空触发器与级联爆炸半径 |
| **事故作战室与 Runbook Packs** | `/api/incident-war-room*`（含 `:id/events`、复盘生成）、`/api/runbook-packs*`（含预检与一键安装） | 重大故障时拉起作战室记录脱敏时间线并生成事后复盘，沉淀标准化 Runbook 包 |
| **执行器集群容量健康** | `GET /api/executors/capacity/health` | 巡检在线/离线/心跳老化节点、单播+广播并发槽位水位，识别 SPOF 绑定任务并获取再均衡目标建议 |
| **运行态运维（`runtime-ops`）** | `GET /api/runtime-ops/event-loop`、`POST /api/runtime-ops/event-loop/reset`、`GET /api/runtime-ops/storage-footprint`、`POST /api/runtime-ops/storage-cleanup`、`/api/runtime-ops/banners*`、`/api/runtime-ops/traffic-lanes*` | 诊断控制面事件循环卡顿（>250ms）、安全清理受控临时缓存（默认 dry-run）、发布工作区公告并观测三泳道流量准入 |
| **AI 配额护栏与定时简报** | `/api/quota-guardrails/*`、`/api/briefing-schedules*`、`/api/ops-briefing*`、`/api/employee-digests*` | 配置多作用域 AI 预算护栏与自动限流，编排周期运维简报与数字员工工作汇总推送 |
| **LLM 网关影子流量与凭据池** | `/api/admin/llm-gateway/shadow/*`、`/api/admin/llm-gateway/credential-pool/*` | 新模型上线前用影子规则按比例旁路对比输出；管理多 Key 加密凭据池的 RPM/TPM 水位、熔断与干跑路由模拟 |

---

## 安全加固

### 生产环境必做事项

1. **修改所有默认密码**
   ```bash
   # .env 中必须修改
   JWT_SECRET=<32位以上随机字符串>
   JWT_REFRESH_SECRET=<32位以上随机字符串>
   DB_PASSWORD=<强密码>
   REDIS_PASSWORD=<强密码>
   EXECUTOR_SECRET=<32位以上随机字符串>
   INITIAL_ADMIN_PASSWORD=<强密码>
   ```

2. **不对公网暴露数据库和 Redis 端口**
   ```yaml
   # docker-compose.yml 中去掉 postgres 和 redis 的 ports 配置
   # 或限制绑定地址
   ports:
     - "127.0.0.1:5432:5432"  # 仅本机访问
   ```

3. **配置 HTTPS**
   - 在 Nginx 前置反向代理中配置 SSL 证书
   - 推荐使用 Let's Encrypt + Certbot

4. **定期轮换密钥**
   - JWT_SECRET 轮换后所有用户需重新登录
   - EXECUTOR_SECRET 轮换后所有执行器需重新注册

5. **限制执行器 API 访问**
   - 执行器通信走内网，不对外暴露
   - 设置防火墙规则，只允许 admin-api 访问执行器端口
   - Compose 中两个执行器宿主端口仅回环绑定（`127.0.0.1:8001` / `127.0.0.1:8002`）且 `REQUIRE_TOKEN=true`：宿主机之外的访问被端口绑定挡住，绕过 admin-api 直连执行器接口还需携带与 `EXECUTOR_SECRET` 一致的共享 token；若用 override 改绑到非回环地址，务必确认 token 校验仍开启

6. **回调签名密钥（可选加固）**
   - 设置 `EXECUTION_CALLBACK_SECRET`（≥16 字符，admin-api 与两侧执行器同源）为执行回调启用独立 HMAC 密钥，替代缺省回落到 `EXECUTOR_SECRET` 的行为

7. **压测/巡检限流参数**
   - 使用 `scripts/load-test.mjs` 做压测前，建议临时调高 admin-api 的 `THROTTLE_LIMIT`（如 600）并重启服务，避免 429 退避主导吞吐数字；用法见 `scripts/load-test.README.md`

8. **Agent 审批策略以 DB 快照为准、env 兜底**：四个 `agent.policy.*` 开关（`writeRequiresApproval` / `dangerousRequiresApproval` / `allowDangerous` / `executableSourceGate`）由 R291 `AgentPolicySnapshotService` 收敛为进程内同步快照——DB `system_configs` 行优先，四键全部取齐时 `source="db"`；任一缺行/异常逐键回落 env/default，`source="env"`。判别当前实际生效口径请读 `GET /api/agent/policy/snapshot`，对照响应里的 `source`、`refreshedAt`、`fingerprint`（用法见[策略快照读面](#策略快照读面)小节）；`source="env"` 表示未能从 DB 取齐，**不可误判为策略已关闭**。危险类 fail-closed 默认仍为 `dangerousRequiresApproval=true` + `allowDangerous=false`（裁决见 [ADR-047](adr/adr-047-digital-employee-phase1-evaluation-and-grants.md)「R290」节）。

### 审计防篡改（SEC-10）

审计表 `audit_logs` 为 **append-only**：迁移 `1790000000006` 在 DB 层安装了行级触发器 `trg_audit_logs_append_only`（BEFORE UPDATE OR DELETE → RAISE EXCEPTION），**应用层与普通 SQL 的 UPDATE/DELETE 都会被拒绝**。

- **唯一放行点**：审计保留清理任务（Q7，每日 02:05，清理 180 天前数据）在事务内以 `SET LOCAL app.bypass_audit_guard = 'on'` 放行批量 DELETE，事务提交即失效。应用代码中不存在其他写/删审计行的路径。
- **⚠️ 这个触发器挡不住什么（实测，见 [ADR-025](adr/adr-025-audit-log-tamper-evidence.md)）**——别把"有触发器"读成"不可篡改"：

  | 操作 | 结果 | 原因 |
  |---|---|---|
  | `UPDATE` / `DELETE`（应用层、普通 SQL） | **拒绝** | 行级触发器（`ERRCODE P0001`） |
  | `TRUNCATE audit_logs` | **拒绝** | `BEFORE TRUNCATE` 语句级触发器，迁移 `1790000000057` |
  | `ALTER TABLE ... DISABLE TRIGGER` 后改删 | **放行** ⚠️ | 表属主本就能关触发器（PG 固有语义） |
  | `SET session_replication_role=replica` 后改删 | **放行** ⚠️ | 超级用户固有能力 |

  ⇒ **纯 DB 内机制无法对抗表属主与超级用户**。当前部署里应用账号**就是** `postgres`
  （`configuration.ts` 的 `DB_USERNAME || "postgres"`，且全仓从未建过最小权限角色），
  所以这层"权限兜底"实际并不存在——真正在挡的仅是"应用代码里没写 UPDATE/DELETE"。
  撤销 `TRUNCATE` 权限 + 把应用账号降为非属主，是比"上哈希链"更便宜也更强的改进；
  方案见 [`DB-LEAST-PRIVILEGE.md`](DB-LEAST-PRIVILEGE.md)（**待维护者拍板**，
  属部署契约变更）。
- **验证工具**：`node scripts/audit-verify.mjs`（在仓库根或 apps/admin-api 下运行）连库输出验证报告：触发器安装与启用检查、受控 UPDATE/DELETE 写试（ROLLBACK 事务内，不产生持久改动）、行序一致性（id 序 vs createdAt 序）与 7 天窗口行数密度。`--report-only` 跳过写试；退出码非 0 = 发现可篡改面或结构缺失。纯函数自检：`node scripts/audit-verify.selftest.mjs`。
  ⚠️ **它不是完整性校验器**：只试 `UPDATE`（不试 `DELETE`/`TRUNCATE`），且 id 空洞被当作合法（保留期清理本就会造成空洞）⇒ **它检测不出删除**。
- **限流分域（SEC-09）关联**：`THROTTLE_ENABLED=false` 可全局旁路限流（排障逃生门）；auth 敏写面（refresh/totp*）默认 10 次/分钟/IP、触发/部署干预写面默认 30 次/分钟/IP，SSE 长连接豁免——见 `apps/admin-api/.env.example` 与 `src/config/throttle-profiles.ts` 的分域矩阵。

---

## 数据库维护

### 审计时间口径（audit_logs.createdAt）

> **结论先行（R284-D，2026-12-09 真 PG 只读盘点）**：`audit_logs."createdAt"` 是
> `timestamp WITHOUT time zone`（naive）。**建议保持 naive、把写入口径统一为 UTC
> 墙钟**，本轮不做 `timestamptz` DDL。生产镜像默认 UTC，应用连接已由 R12 把 PG
> 会话时区钉成进程时区，因此生产默认是单一口径；本机 dev 库的 8h 差来自
> 「宿主 `npm run start:dev`（Asia/Shanghai）+ 容器/psql（UTC）」混写，**不能当成
> 生产必然**。历史 796 行中已同时存在 0 与 +8h 两类口径（append-only 不可回改），任何 DDL
> 都需先解决逐行判别，收益不足以覆盖不可逆风险。

**事实与证据（本机 `infra-postgres-1` 的 `autoflow` 库，快照 `2026-12-09 05:33Z`）**

| 项 | 值 |
|---|---|
| 列类型 | `timestamp without time zone`，default `now()`，append-only 触发器 `trg_audit_logs_append_only` |
| 总量 / 范围 | 796 行；`2026-12-02 16:29:33.956961` ~ `2026-12-09 12:38:58.103366`（naive 字面量） |
| 两类写入口径 | ORM：`AuditLog.createdAt` 为 `@CreateDateColumn()`，TypeORM 在 INSERT 前 `new Date()` 赋值 ⇒ **进程墙钟**；裸 SQL：`DEFAULT now()` ⇒ **会话 TimeZone 墙钟**（容器内 psql 默认 UTC） |
| 生产 | `apps/admin-api/Dockerfile` 基于 `node:24-alpine`，无 `ENV TZ`；根目录 `docker-compose*.yml` 与 `infra/docker-compose.yml` 均未设置 `TZ`；`main.ts` 不设 TZ ⇒ 进程 UTC；R12 的 `buildPgSessionTimezoneOption()` 把 PG 会话钉成进程时区（`configuration.ts:1106`、`data-source.ts:176`） |
| 宿主 | `date` = CST（China Standard Time，UTC+8），Node `Intl` = Asia/Shanghai，未设 `TZ` ⇒ 宿主 dev 进程写 naive = 本地墙钟 |

**偏移分布（`audit_naive::timestamptz - true_timestamptz`；桶：0 = ±1s，±8h = ±60s）**

| action | 可对齐行 | 0 | +8h | -8h | other | 说明 |
|---|---:|---:|---:|---:|---:|---|
| `sop.publish` | 3/3 | 3 | 0 | 0 | 0 | 对 `sop_versions.publishedAt`，diff +0.001~0.002s ⇒ UTC 墙钟 |
| `notification.channel.disable_offline_target` | 1/1 | 1 | 0 | 0 | 0 | 对 `notification_channel_configs.updatedAt`，diff 0.000s；该行是 R281 手工 psql 写（会话 UTC） |
| `employee.version.publish` | 0/29 | — | — | — | — | `employee_version` 表 0 行（资源已清理），无法逐行判定 |
| `employee.grant.create/revoke` | 0/0 | — | — | — | — | 本库无该 action 行；`employee_grant` 表 0 行 |
| `employee.run` | 0/96 | — | — | — | — | 96 行的 `detail.sessionId` 均 uuid 形，但 `agent_sessions` 对应行已清理；无可对齐真值 |
| `employee.create` | 13/29 | 0 | 13 | 0 | 0 | 名称内嵌 13 位 epoch 毫秒（E2E 命名），13 行全部 +8.000h；剩余 16 行与它们同一 id 批次（594–640），同一宿主进程 |
| `apikey.create` | 6/6 | 0 | 6 | 0 | 0 | 名称内嵌 base36 epoch（`mxfmyak4`→`2026-12-09T04:36:11.380Z`；`task-log-read-scope.e2e-spec.ts:61` 的 `Date.now().toString(36)`），6 行 +8.001h |

**其它可复核证据**

**逐行硬证据覆盖**：+8h 共 **48/796 行**（`employee.create` 13 行 epoch + `apikey.create` 6 行 base36 epoch + `apikey.used`/`auth.login`/`member.grant`/`project.create`/`task.create`/`user.create` 的 29 行仅 future-if-UTC 证据）；0h 共 **4/796 行**（`sop.publish` 3 + `notification.channel.disable_offline_target` 1）；其余 744 行无法逐行判别，只能按 writer 时段推断。

- **future-if-UTC 35 行**：按 UTC 读会落在采集时刻之后（`"createdAt" > now() AT TIME ZONE 'UTC' + 60s`）。action 分布：`apikey.create` 6、`apikey.used` 6、`auth.login` 9、`member.grant` 4、`project.create` 2、`task.create` 2、`user.create` 6。未来时刻不可能来自 UTC 墙钟 ⇒ 这些行必为 UTC+8 宿主墙钟。
- **同一进程的 naive/timestamptz 配对**：`task_executions."createdAt"`（naive）↔ `event_outbox."createdAt"`（timestamptz）按 `payload.executionId` 逐行 join，**23,801 行全部 -8.00h**（2026-12-04~08）；`agent_sessions."startedAt"` ↔ `"createdAt"` **7,343 行 -8.00h、2 行 0h**（0h 的两行是 2026-12-03 容器/UTC 进程，naive 与 `event_outbox` 同微秒）。`tasks."lastTriggerTime"` 与最新 `event_outbox` 也差 -8.00h。
- **同一 30 秒窗口的两种口径**：本地 2026-12-09 00:24 的 `employee.run`/`NOTIFICATION_FAILED`（宿主墙钟，真时刻 16:24Z）与 `notification.channel.disable_offline_target` 行 id=688（psql 手工写，`"createdAt"`=16:26:29.253277 与 `notification_channel_configs."updatedAt"`=16:26:29.253277Z **逐微秒相等**）相邻发生 ⇒ 同一库里确实两种口径并存。
- **不是证据的**：`migrations.timestamp` 是 bigint 合成值（1717473142678~1790000000211，按 epoch 解释成 2024~2026-09），不是迁移运行时刻；`pg_stat_user_tables` 只有计数（`n_tup_ins=802`、`n_tup_del=6`、live=796），没有时间。二者都不能用来判定 `createdAt` 口径。

**决策：保持 naive + 统一写入口径（UTC 墙钟）**

1. **生产默认单一口径**：镜像无 TZ（UTC）、应用会话时区钉进程、容器内 psql 默认 UTC；本机 dev 的 8h 是宿主 + 容器/psql 混写，不是生产必然。
2. **append-only 不可回改**：历史 796 行中已同时存在 0 与 +8h 两类口径，`employee.version.publish`/`employee.grant` 等关键对齐表已清空，无法逐行判别；`ALTER ... TYPE timestamptz USING "createdAt" AT TIME ZONE 'UTC'` 会把宿主墙钟行整体提前 8h，选 `Asia/Shanghai` 会把 UTC 行整体推后 8h——两种都会改写审计瞬间。
3. **DDL 代价**：需要 `DISABLE TRIGGER` 或迁移内绕过 append-only、全表重写/索引重建/锁，且 `down()` 无法恢复原始歧义；收益（类型更正确）不抵风险。

**可执行纪律**

1. **共享 dev 库一律 UTC**：宿主起 `npm run start:dev`、跑 E2E、或用 psql 写 `autoflow` 前先 `export TZ=UTC`；禁止在共享 dev 库上用宿主默认 `Asia/Shanghai` 进程写审计。
2. **生产容器不许设非 UTC 的 `TZ`**：`docker-compose*.yml` / K8s env 不要给 admin-api 注入 `TZ=Asia/Shanghai`；如必须改，所有写入方（admin-api、迁移、psql、备份恢复演练）必须同步同一 IANA 时区，并重新评估本小节。
3. **psql 手工写审计必须显式 UTC**：

   ```sql
   SET TimeZone = 'UTC';
   INSERT INTO audit_logs ("createdAt", action, result)
   VALUES (now() AT TIME ZONE 'UTC', 'ops.manual', 'success');
   ```

   默认 `now()` 只跟会话时区走；容器内 psql 恰好 UTC，换到其它客户端不保证。
4. **读取纪律**：naive 列按“写入方墙钟”理解，不要无条件 `"createdAt"::timestamptz` 再与真 timestamptz 比较。查历史时按上表分段：2026-12-03 的 `sop.*`/早期容器数据是 UTC 墙钟；2026-12-04 之后的宿主 dev 数据是 UTC+8 墙钟；行 id=688 是 psql UTC。
5. **诊断**：`npm run audit:timestamp-caliber`（只读；需先按脚本头注设置 `DATABASE_URL` 或 `PG*`，本机可 `node --env-file=apps/admin-api/.env scripts/audit-timestamp-caliber-report.mjs`；`--selftest` 零 DB）。输出按 action 的 0/+8h/-8h/other/unpaired 分桶与 `future_if_utc`；默认 `--limit=20000` 分析最近行，统计数字基于整表。无连接时 exit 2。**不接 CI**（依赖现场 DB 与运维时区语义，属运维诊断）。

**如果未来改选 DDL（本轮不执行）**

- 先在 staging 做只读分类：按 writer-era + 资源表真值把行分成 `utc_wall` / `local+08` / `unknown`，unknown 行不得猜。
- 迁移草案（示意，禁止直接用于生产）：

  ```sql
  BEGIN;
  ALTER TABLE audit_logs DISABLE TRIGGER trg_audit_logs_append_only;
  ALTER TABLE audit_logs ALTER COLUMN "createdAt" TYPE timestamptz
    USING CASE
      WHEN <classifier: utc_wall> THEN "createdAt" AT TIME ZONE 'UTC'
      WHEN <classifier: local+08> THEN "createdAt" AT TIME ZONE 'Asia/Shanghai'
      ELSE "createdAt" AT TIME ZONE 'UTC' -- 不应到达
    END;
  ALTER TABLE audit_logs ENABLE TRIGGER trg_audit_logs_append_only;
  COMMIT;
  ```

  不可逆点：① 分类判据错误即永久改错审计瞬间；② `DISABLE TRIGGER` 窗口破坏 append-only 承诺；③ `down()` 只能反向 `AT TIME ZONE`，不能恢复原始 naive 字面量；④ 全表重写/索引重建的锁与时长随生产数据量放大。**本轮只写草案，不执行，不改表结构、不 UPDATE 任何 audit_logs 行。**

### 手动执行迁移

> 以下均为**容器内**可跑的 `:prod` 形态（镜像无 ts-node，dev 版 npm script 会
> `ts-node: not found`，见「恢复步骤骨架」第 4 步）。宿主机上跑 dev 版
> `npm run migration:*` 的前提是 `apps/admin-api` 已 `npm install`（devDependencies
> 含 ts-node）。

```bash
# 查看迁移状态（容器内等价于 migration:show；typeorm CLI shim 是纯 JS）
docker compose exec admin-api node node_modules/typeorm/cli.js migration:show -d dist/data-source.js

# 执行待处理的迁移
docker compose exec admin-api npm run migration:run:prod

# 回滚最后一次迁移（谨慎操作）
docker compose exec admin-api npm run migration:revert:prod
```

### 清理历史执行记录（按需）

```sql
-- 连接到数据库
docker compose exec postgres psql -U autoflow autoflow

-- 删除 90 天前的执行记录（先确认数量）
SELECT COUNT(*) FROM task_executions
WHERE created_at < NOW() - INTERVAL '90 days';

-- 确认后删除
DELETE FROM task_executions
WHERE created_at < NOW() - INTERVAL '90 days';

-- 同步清理关联的日志行
DELETE FROM execution_log_lines
WHERE execution_id NOT IN (SELECT id FROM task_executions);
```

### 执行日志分区表运维（ARCH-22）

`execution_log_lines` 自迁移 `1789900000002-PartitionExecutionLogLines` 起为 **PARTITION BY RANGE (createdAt)** 的按日分区表（UTC 日历日切分，主键为联合主键 `(id, createdAt)`——PG 分区表要求唯一约束必须包含分区键）。保留期清理由每日 03:30 cron（`LogRetentionCleanupService`）执行：

- **分区库主路径**：超期分区（上界 ≤ 保留期截止时刻）整体 `DETACH PARTITION` 后立即 `DROP`——元数据级操作，替代逐行 DELETE，大表清理不再产生 VACUUM 压力（这是 10× 时长改善的来源）；同一 cron 内预建未来 7 天分区（`CREATE TABLE IF NOT EXISTS ... PARTITION OF`，幂等）。
- **fallback 路径**：`LOG_PARTITION_ENABLED=false` 或库仍为普通表（未跑迁移）时，回退为分批 DELETE（每批 5000 行）。开关只影响运行期清理路径，**不改 schema**——重新开启无需再跑迁移。
- **S3 驱动**：`LOG_STORAGE_DRIVER=s3` 上传成功时 DB 不写日志行，分区表常空；完整日志（S3 对象）的到期回收由上文「S3/RustFS 日志对象生命周期」的 admin 侧 WIKI-LOG-S3GC（每日 03:35，单轮上限、余量次轮续收）承担，bucket lifecycle 仅为可选兜底。

#### 确认分区状态

```sql
-- 父表是否分区化（relkind 应为 'p'）
SELECT c.relname, c.relkind FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema() AND c.relname = 'execution_log_lines';

-- 现有分区及行数估算
SELECT c.relname AS partition,
       pg_get_expr(c.relpartbound, c.oid) AS bound,
       c.reltuples::bigint AS approx_rows
FROM pg_class c
JOIN pg_inherits i ON i.inhrelid = c.oid
WHERE i.inhparent = 'execution_log_lines'::regclass
ORDER BY c.relname;
```

#### 存量库升级演练（迁移上线前的维护窗口执行）

1. **演练前**：对 `execution_log_lines` 行数与占用做基线（`SELECT COUNT(*), pg_size_pretty(pg_total_relation_size('execution_log_lines'))`；建议在行数 ≥ 100 万的真机库演练，充分暴露搬迁耗时）。
2. **执行**：`docker compose exec admin-api npm run migration:run:prod`。存量库在线搬迁流程（迁移内自动完成，无需人工干预）：rename 原表为 `execution_log_lines_legacy`（瞬时元数据操作）→ 建分区父表（同列 + 联合 PK + 三个读取路径索引）→ `INSERT SELECT` 一次性搬迁存量数据 → 预建 today-1 ~ today+7 分区。
3. **中断可续跑**：搬迁是守卫式分步推进（按 relkind 判定状态），中断后重新 `migration:run` 自动从断点续走，`ON CONFLICT DO NOTHING` 保证不重复插。
4. **验证**：`migration:show`（容器内 `node node_modules/typeorm/cli.js migration:show -d dist/data-source.js`）显示迁移已应用；上方「确认分区状态」查询可见分区表 + 日分区；抽查若干 executionId 的日志读取（管理台执行详情页日志 Tab）与搬迁前一致；新写入的执行产生新日志行且落入当日分区。
5. **验收（10× 时长）**：搬迁完成次日观察 03:30 cron 日志——分区库路径单次清理为 2 条 DDL（毫秒级），对比 legacy DELETE 清理同量级行数（数百万行/数十批）的分钟级时长，差值即为验收依据；如需精确计时可在演练库手动构造 30 天前分区对比两种路径。

#### legacy 表人工清理（迁移完成并观察 ≥ 1 个保留期后）

迁移**不删除** `execution_log_lines_legacy`（保留为人工回退源）。确认新表运行正常（日志读写无异常、清理 cron 正常 DETACH）后，人工清理：

```sql
-- 1. 确认 legacy 无新增依赖：新表数据完整后 legacy 只是只读冗余
SELECT COUNT(*) FROM execution_log_lines_legacy;

-- 2. 一次性释放空间（大表建议分批或 maintenance window）
DROP TABLE execution_log_lines_legacy;
```

如需回滚分区化（罕见：如降级 PG 版本），`migration:revert:prod` 会把分区数据回流 legacy 普通表后再 DROP 分区父表；大表回流耗时长，务必在维护窗口执行。

#### 分区异常兜底

- **预建 job 停摆**（连续多日 cron 失败）：跨过预建窗口的日期没有分区，当日写入会显式报错（无 DEFAULT 分区，故意设计——隐蔽堆积比显式报错危险）。人工补建：

```sql
CREATE TABLE execution_log_lines_20260910
  PARTITION OF execution_log_lines
  FOR VALUES FROM ('2026-09-10 00:00:00') TO ('2026-09-11 00:00:00');
```

- **人工分区命名**：清理 job 按 `pg_get_expr(relpartbound)` 解析分区边界，不依赖命名；人工建的分区即使不符合 `execution_log_lines_YYYYMMDD` 命名规范也会被正常 DETACH（除非边界是不可解析的非常规表达式——那类分区会被跳过并在日志点名，绝不误删）。

---

## 升级注意事项

升级前请确保：

1. 做好数据库备份
2. 阅读 CHANGELOG 中的破坏性变更说明
3. 测试环境先验证
4. 在业务低峰期操作
5. 准备好回滚方案（保留旧镜像或快照）

## Operator 升级 Runbook（DOC-07）

面向运维操作者的标准升级流程。按顺序执行，每步有明确通过判据；
失败即停在当前步，按下文「回滚」一节处理，不要带病继续。

### 前置检查（升级前 1 天）

| # | 检查项 | 通过判据 |
|---|--------|----------|
| 1 | 阅读本版 CHANGELOG（根 `CHANGELOG.md`，release-please 生成） | 破坏性变更（Breaking/⚠️ 标注）逐条列出并确认影响面 |
| 2 | 破坏性变更涉及 env → 对照 `.env.example` 增量 | 新增 env 已登记 configuration.ts + Joi + `.env.example`（PR 模板纪律），生产 `.env` 已补齐 |
| 3 | 破坏性变更涉及迁移 → 在测试环境走完整升级 + 回滚一遍 | 迁移全绿 + 回滚可达 |
| 4 | 数据库备份（上文「备份 PostgreSQL 数据库」） | 备份文件存在且 `pg_restore --list` 可读 |
| 5 | 记录当前版本 | `docker compose images` + `git rev-parse HEAD` 留档 |
| 6 | 容量水位 | 上文「容量水位指标清单」各指标处于正常区间（磁盘余量 ≥30%） |

### 升级步骤（低峰期执行，预计 10~30 分钟）

> **顺序硬约束**：迁移必须先于新服务代码上线（加列即写迁移如 0206/0207 的
> `reviewKey` / `convertKey`，新服务 INSERT 带新列，先起服务后跑迁移会撞 42703；
> 列可空不豁免）。`deploy.sh` 已按「备份 → 迁移 → 启动 → 健康门」实现，手工升级
> 对齐同一顺序。

```bash
# 0. 进入维护窗口前：暂停调度器入队（可选，长迁移时建议）
#    方式：管理台逐个暂停 cron 任务，或直接在低峰期硬切（BullMQ 在途任务重启后恢复）。

# 1. 确认备份与目标版本；子 shell 任一步失败即停止
(
set -e
read -rp '目标发布标签或提交：' target
test -n "$target"
git fetch --tags origin
git checkout --detach "$target"

# 2. 先构建目标镜像并迁移；任何一步失败都不要继续启动新服务
docker compose config --quiet
docker compose build admin-api
docker compose run --rm -T admin-api npm run migration:run:prod

# 3. 保持检出版本与构建配置不变，先启动 API 和 Web，再升级执行器
docker compose up -d --build admin-api admin-web --wait
docker compose up -d --build executor-node executor-python

# 4. 通过判据（逐条验证）
curl -fsS http://127.0.0.1:3105/api/health/ready  # 默认 API 端口，应返回 ready
docker compose ps                                     # 各服务 Up
docker compose logs admin-api --since 5m | grep -iE "error|warn" || true   # 无新错误刷屏
)
```

升级后验证（业务面抽样）：

1. 管理台登录 → 任务列表加载 → 手动触发一个 ping 类任务 → 执行成功有日志。
2. 执行器心跳：执行器列表全部「在线」，最后一跳时间在一个心跳间隔内。
3. 若本版含部署/审批流（DEP-02~04）：创建一个测试部署，观察 rollout/审批行为符合预期。

### 回滚

```bash
# 1. 回到旧版本代码/镜像
git checkout <previous-tag>
docker compose up -d --build

# 2. 数据库回滚（仅当本版迁移有破坏性变更且旧代码不兼容新列时才需要；
#    迁移默认只增不改，旧代码通常兼容新 schema，优先跳过此步）
docker compose exec admin-api npm run migration:revert:prod   # 单步回退，逐步执行

# 3. 最坏情况：从备份恢复（上文「恢复步骤骨架」）
```

回滚判据：健康检查 200 + 业务抽样（同升级后验证）通过。

### 已知升级坑（历轮沉淀）

- **迁移链断裂**：2026-09-05 真机曾抓到迁移链断档。防护=CI 月度演练
  （`migration:generate --check` 漂移检查 + revert/re-run 演练，QA-08），
  升级前若 `migration:run` 报「missing migration」先核对迁移目录完整性再操作。
- **迁移时间戳撞号**：多会话并行开发曾有两名并行任务同时抢一段号。防护=CI
  `check-migrations` job（ARCH-29）；升级遇到「重复迁移时间戳」报错说明部署的
  版本混入了撞号 commit，退回上一个 tag 并上报。
- **执行器与 admin-api 版本差**：回调 token/信封契约（第八/九轮）要求双端同批
  升级；旧执行器连新 API 会 401（token 机制不匹配），执行器会自动重新注册对齐
  （BUG-08/SEC-NEW-3 补注册链），但建议不要跨多个版本差升级。
- **`SEC_SECRETS_KEY` 首次配置**：配置后存量任务 secrets 在下次 update 时自然
  转密文（零破坏），无需停机迁移；但密钥一旦配置并加密落库，丢失即不可解密——
  升级前把该 key 纳入备份核对清单。
- **`.env` 增量**：升级后 `diff .env .env.example` 核对新增键；漏配会被 Joi
  启动校验拦截（启动失败报缺哪个键，按提示补齐重启即可）。


## 出站姿态：四面对照 · 两层防御 · IP 钉扎（R89 汇总）

本节把这批"姿态结论"集中记在一处，避免后来者从各处注释里拼。**所有结论都有实测依据**（见各端测试与 `check:cross-end-consistency` 的 74 格）。

### 1. 四面对照（开关开启时各放行什么）

出站闸门按**面**（posture）分四类，语义**不相同**，不能互相套用：

| 面 | 开关关闭 | 开关开启（允许私网） | 说明 |
|---|---|---|---|
| `webhook` | 仅公网 | 公网 + `private-lan` | 通知/事件回调目标 |
| `executor` | 仅公网 | 公网 + `private-lan` | 执行器下载/回调目标 |
| `gitRepo` | 公网 + `private-lan` | 同左（**恒放行私网**） | 内网自建 git 必须可拉；**契约无 git 面** ⇒ 属产品决定，不是放宽 |
| `registry` | 公网 + `private-lan` + **`loopback`** | 同左 | 私有 PyPI/npm 常见部署在 `localhost` 上 |

三个恒拒面（任何开关都不放行）：`loopback`（registry 除外）、`linkLocal`（含云元数据）、`cgnat`/`unspecified`/`multicast`/`reserved`。

**registry 面为什么允许 loopback**（三条依据，缺一不可一起看）：
1. **用户输入不参与 host 决策**：registry 基址只来自配置项 `registry.pypi.url` / `registry.npm.url`；用户提交的包名/路径经**白名单校验后只进 form body**，不参与 host/path 拼接 ⇒ 没有"让解析器去访问我给的地址"的入口。
2. **文档化默认值本身就是 loopback**：默认指向本机 `localhost:8003`（PyPI）/ `localhost:4873`（npm）⇒ 若拒 loopback，默认部署直接不可用。
3. **改它是破坏性变更**：收紧 registry 面的 loopback 会让所有默认部署的私有仓镜像失效 ⇒ 必须走发版公告与升级步骤。

**重新裁决条件**（满足任一即须重新评估，别沿用本节）：
· 默认值改为**非** loopback 地址；或
· 开放**用户可配置** registry 基址（那时 host 由用户输入决定，理由 1 失效）。

### 2. 两层防御：语法闸 ≠ DNS 闸

出站校验是**两层**，必须都做，**语法闸不能靠 DNS 闸兜底**：

- **语法闸（名字判定，DNS 无关）**：纯字符串/字面量判定 —— 主机名同义（`localhost` 家族）、IP 字面量类别（回环/私网/链路本地/CGNAT/组播/保留）、恒拒表命中。**不解析 DNS**，因此对"解析器被绕过"免疫，且可离线/在纯函数层测。
- **DNS 闸（解析判定）**：真正解析域名，逐个地址拒绝内网/环回/云元数据。

为什么不能只留 DNS 闸：解析结果取决于**当时**的 DNS（可能被投毒、可能失败、可能是 rebinding 的前半程），而语法闸对"名字本身就该拒"的形态给出**确定**结论。反之只留语法闸也不行 —— 域名解析出的 IP 才是建连目标。

**归一化坑（语法闸必须处理，且各端实现须一致）**：
- **尾点**：`localhost.` 与 `localhost..` 语义上仍是回环；`new URL()` **保留**尾点（不折）⇒ 各端须自行折叠。本仓约定：**折所有尾点**。
- **连续尾点**：`localhost..`、`localhost...` —— **按 fail-closed 拒绝**（非法主机名形态，宁可拒）。
- **百分号编码**：`local%68ost` —— `new URL()` 会归一成 `localhost` ⇒ 归一化发生在 **URL 解析层**，纯函数层不承担该职责（判据里显式列为"该层未覆盖"）。
- **IDN**：`ⓛocalhost`（U+24DB）等 —— 同上，`new URL()` 归一到 punycode/ASCII 后才是 `localhost`；纯函数层不负责 IDNA 转换。
- **后缀伪装**：`notlocalhost.com`、`localhost.evil.com` —— 必须是**放行**（公网），判据里作为反例钉住，防止"出现 localhost 就拒"的过度收紧。

### 3. rebinding 与 IP 钉扎：为什么"逐跳复检"不够

**问题**：判定时解析出的 IP ≠ 建连时解析出的 IP。攻击者让第一次解析返回公网 IP（通过校验），第二次（真正建连那次）返回内网 IP —— 这就是 DNS rebinding。**逐跳复检**（每次跳转再校验一次 URL）只能覆盖 HTTP 重定向，**覆盖不了**"校验与建连之间重新解析"这个窗口。

**做法**：把**校验时得到的地址钉死**，建连必须用它，且 TLS 证书校验仍按**原主机名**（否则钉 IP 后证书必然不匹配，或被诱导成"跳过校验"）。三端各自的手段：

| 端 | 手段 | 要点 |
|---|---|---|
| admin（控制面） | `pinnedAxiosConfig` | 把已校验的地址注入连接的 lookup，按原主机名做 SNI/证书校验 |
| node（执行器） | `createPinnedLookup` | 同上；解析一次、钉住、建连复用 |
| python（执行器） | `_pinned_download_target` + `sni_hostname` | 下载目标钉 IP；`sni_hostname` 保留原主机名，**保证书校验仍针对域名** |

**共同约束**：钉扎后的连接**不得**重新解析域名；证书校验**不得**因为钉了 IP 而放宽。任一端"先校验 URL、再交给普通 HTTP 客户端"（客户端自己重新解析）都会把钉扎作废。

> **建议的机读判据（供下轮立项，本轮不加守卫）**：对 `operations.md` 本节做"三张表 + 四个关键词"的存在性判据（`registry` 重启条件、`语法闸`、`fail-closed`、`sni_hostname`），缺失即红 —— 防止后来者删改本节时无声丢结论。

### 浮空 rejection 现在会让 test 红（R98 起）

`admin-web` 的测试环境会登记「未被消费的 promise 拒绝」并把**当前用例判红**：报错形如
`[ACF][unhandledRejection] 本用例期间出现 N 条浮空 rejection（未 await/catch）：…`。
归属规则是 `target === process`（只算落到当前进程的、且能归属到当前 test 的那些）。
处置一律是在**调用点消费**（`try/catch` 或 `.catch(() => {})`），**不要**加 retry 或放宽断言。

豁免面只有一类：已知 React+jsdom teardown 竞态（签名清单在
`apps/admin-web/src/test-support/unhandled-rejection.ts` 的 `KNOWN_TEARDOWN_SIGNATURES`，
目前 **3 条**：`prepareForCommit` / `Cannot read properties of null (reading 'document')` /
`document is not defined`）。`vite.config.ts` 的 `dangerouslyIgnoreUnhandledErrors` **仍保留** ——
它只兜「落在最后一个 `afterEach` 之后、无 test 可归属」的收尾窗口；**删掉它**会让 teardown 窗口
重新随机标红（正是 2026-09-18 的形态）。

**磨合期风险**：若环境出现**新签名**的 teardown 竞态，它会先表现为一次 test 红（看起来像回归）。
届时正确处置是「确认是环境竞态 ⇒ 把签名加进 `KNOWN_TEARDOWN_SIGNATURES` 并附复现证据」，
**不是**关开关、**也不是**加 retry。

#### 浮空 rejection 的覆盖边界（R98-B1 + R102-C1）

test 内的浮空由 `afterEach` 判红；「最后一个 `afterEach` → 文件 hook 结束」这一段由 `afterAll` 判红。
但**真正的 jsdom 环境 teardown 发生在所有 hook 之后**，那里的拒绝任何 test 级钩子都抓不到 ⇒ 该窗口仍由
`dangerouslyIgnoreUnhandledErrors` 兜住，**C1 是收窄窗口，不是让该开关退役**。已知 teardown 签名
（`KNOWN_TEARDOWN_SIGNATURES`，3 条）在**入列前**过滤 ⇒ 结构上不误伤。磨合期实测 **0 次**；
将来若出现**新签名**落在该窗口 ⇒ 偶发 1 个文件红，处置＝把签名加进清单并附复现证据，
**不是**关开关、**也不是**加 retry。

**实现前提（改动时必读）**：这个 `afterAll` 必须**最后注册**才能看到其它 hook 期间产生的拒绝；
当前在 `test-setup.ts` 末尾天然满足，**将来若有人在 setup 里再加 `afterAll`，新块不能插到它后面**。

### 执行器容量口径：单播 + 广播两列（ADR-038）

**执行器容量 = 单播占坑 + 广播占坑（ADR-038）**：`executors` 新增 `broadcastReservedCount`
（广播扇出时对每个接单执行器 +1，回调按上报地址逐台 −1；`GREATEST(...,0)` 防负）。
容量判定的真实口径是 **`runningTaskCount + COALESCE("broadcastReservedCount",0) < maxConcurrentTasks`**
—— 两个数分开记，因为广播只有一行执行记录（`executorAddress` 只落一个地址），若与单播共用一列，
心跳「不得把计数改小」的行数下限会把它抹掉。
**心跳不采纳该列**（它是服务端事实，不是执行器自述）。
运维提示：**漏释放 = 少派单（安全方向）**，不会超卖；若某机 `broadcastReservedCount > 0`
却长时间没有广播执行，按疑似漏释放排查（必要时可安全地手动置 0）。

> 来源：W3 于 R125 交付（ADR-038）；原文见 `artifacts/autonomy/R125-api/ops-paragraph.md`。

### 定向测试的 `--testPathPatterns` 必须包含被改动模块名（R128）

R125 用 `--testPathPatterns='executor|dispatch|heartbeat|scheduler|pull|callback'` 跑定向测试，**不含 `task`**
⇒ `task.service.spec.ts` **从那一轮起一直红着没人发现**（跑过的都绿，但该跑的没跑）。
纪律：**跑定向测试时，pattern 必须包含你改动涉及的模块名**（改了 `task.service.ts` 就必须含 `task`）；
拿不准就用 `codegraph affected <改动的文件>` 生成受影响测试列表，再据此写 pattern。
教训一句话：**跑过的都绿 ≠ 该跑的都跑了** —— 定向 pattern 是"选择器"，选窄了就变成自我安慰。
