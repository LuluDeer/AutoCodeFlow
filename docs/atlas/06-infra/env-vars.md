# 环境变量总表（以 .env.example 为准）
> 所属: docs/atlas/06-infra · 最后核对: 2026-12-22 · 对应代码: .env.example（632 行）、apps/admin-api/src/config/configuration.ts（Joi 校验侧）、docker-compose.yml（注入侧）

## 怎么用

`cp .env.example .env` 后填机密；根 compose 读取同一份 `.env` 注入各服务。下表默认值均摘自 `.env.example` 原文；`（无默认）`= 必填或留空生效。共 **12 个分组、140 个变量**（键数与行数都以 `.env.example` 当场点数为准：`grep -cE '^[A-Z][A-Z0-9_]*=' .env.example` → 140，`wc -l < .env.example` → 805；本页按分组列全分组与关键项，不逐键复述）。

## 数据库（PostgreSQL）

| 变量 | 默认 | 说明 |
|---|---|---|
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `DB_DATABASE` | `autoflow` / change_me_strong_password / `autoflow` | 容器初始化；密码生产 ≥16 字符 |
| `DB_HOST` / `DB_PORT` / `DB_USERNAME` / `DB_PASSWORD` | `postgres` / `5432` / `autoflow` / 同上 | admin-api 连接（compose 内固定 host=postgres） |
| `DB_POOL_SIZE` | `20` | 连接池；压测实爆瓶颈位（waiting 280），扩容先调它 |
| `DB_READ_REPLICA_URL` | 空=关闭 | ARCH-24 读写分离；SELECT 走副本，写/事务/迁移恒走主库 |

## Redis / JWT / CORS

| 变量 | 默认 | 说明 |
|---|---|---|
| `REDIS_HOST` / `REDIS_PORT` | `redis` / `6379` | compose 注入（不在 .env.example 顶层，经 configuration.ts 默认） |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | change_me…32chars | 生产 ≥32 字符，`openssl rand -hex 32` |
| `JWT_EXPIRES_IN` | （配置默认 15m） | access token 有效期 |
| `CORS_ORIGINS` | `http://localhost,http://localhost:5176` | 生产替换真实域名，不能含 localhost |
| `ADMIN_WEB_ORIGIN` | `http://localhost` | admin-web 来源校验 |

## 执行器鉴权与安全

| 变量 | 默认 | 说明 |
|---|---|---|
| `EXECUTOR_SECRET` | change_me…16chars | 全部执行器共享密钥（注册/心跳/回调/拉包） |
| `EXECUTION_CALLBACK_SECRET` | 空=回落 `EXECUTOR_SECRET` | N23 per-execution token 的 HMAC 密钥（两侧必须同源） |
| `REQUIRE_TOKEN` | `true` | S9：执行器无 token 时拒绝 `/api/*`（503 fail-closed） |
| `EXECUTOR_ALLOW_PRIVATE_NETWORK` | `false` | SSRF 守卫（F-3/S7）：`true` 放行 RFC1918 出站/内网 gitRepo；同机部署必须 true |
| `EXECUTOR_PYTHON_PUBLIC_ADDRESS` / `EXECUTOR_NODE_PUBLIC_ADDRESS` | **必填（compose）**；裸机可为空 | 执行器**对外注册地址**。docker-compose 用 `${VAR:?}` 做必填校验（P1-1，生产报告 2026-10-22 §3.1）：旧缺省值让「没设变量」的每个副本都上报同一个字面地址（`executor-node:8002`），多副本时即「多份安装共享一个地址」——与 `install.sh` 取到 Clash 伪 IP `198.18.0.1` 同型的碰撞源。单副本 dev 栈填 compose 内服务名即可 |
| `ADMIN_API_URL_INTERNAL` / `ADMIN_API_URL_EXTERNAL` | `http://admin-api:3105` / 空 | 执行器回调目标 |

## 限流（admin-api）

| 变量 | 默认 | 说明 |
|---|---|---|
| `THROTTLE_LIMIT` / `THROTTLE_TTL` | `60` / `60000` | 全局 API 限流（次/毫秒）；压测建议 600 |
| `LOGIN_THROTTLE_LIMIT` | `20` | 登录限流（生产建议 5） |
| `THROTTLE_CALLBACK_LIMIT` / `_TTL` | 60（代码默认） | 回调端点限流（env 可配，BUG-19 修复产物；NAT 多执行器同出口 IP 时调大） |

## 调度 / 恢复

| 变量 | 默认 | 说明 |
|---|---|---|
| `STALE_RECOVERY_RETRY_ENABLED` | `true` | stale sweep 兑现重试预算；false=旧行为（只置 FAILED） |

## SSE 流

| 变量 | 默认 | 说明 |
|---|---|---|
| `METRICS_STREAM_*`（槽位/idlePing） | 全局 32 / 15s（代码默认） | `/metrics/stream` 并发槽与保活间隔 |
| `EXECUTIONS_STREAM_IDLE_PING_MS` | `30000` | `/executions/stream` 空闲 ping（nginx-sse 自测 hold 必须大于它） |

## admin-web / 前端

| 变量 | 默认 | 说明 |
|---|---|---|
| `VITE_API_URL_INTERNAL` | `/api` | 前端 bundle 的同源 API 入口（Vite dev proxy / nginx 反代均保留 `/api` 前缀，后端 `setGlobalPrefix('api')` 恒开）。不要填裸 `http://host:3105`（会绕过代理并 404）或 Docker 服务名（浏览器不可解析）；留空时前端 fallback 也是 `/api` |
| `VITE_API_URL_EXTERNAL` | 空 | 外部直连地址（可选） |
| `REACT_APP_API_URL` | `http://localhost:3105` | 旧变量名，compose 注入 admin-web 容器 |

## 私有包仓库

| 变量 | 默认 | 说明 |
|---|---|---|
| `NPM_REGISTRY_URL` / `PYPI_REGISTRY_URL` | 空=官方源 | 私服地址（compose 内默认注入 `http://registry-npm:4873`、`http://registry-pypi:8003/simple/`） |
| `NPM_REGISTRY_TOKEN` / `NPM_REGISTRY_USER` / `NPM_REGISTRY_PASS` | 空 | S5 私服服务账号；token 优先于 user/pass（`_authToken` 行 vs `_auth` Basic 行，二者配一即可）。compose 已把 USER/PASS 注入 admin-api 与 executor-node——executor-node 侧缺省回落 `REGISTRY_USER`/`REGISTRY_PASS`（同源凭据）；独立部署执行器需显式传入 |
| `REGISTRY_UPLOAD_TIMEOUT_MS` | `60000` | registry 上传代理超时 |
| `REGISTRY_USER` / `REGISTRY_PASS` | 空（**必须自行设置强口令**） | registry-pypi 服务自身凭证（仅 Basic Auth；E-34 起无 `PYPI_API_KEY`）；`REGISTRY_PASS` 留空时 compose 的 `${REGISTRY_PASS:?}` 直接报错，`admin/change_me`、`changeme`、`password` 等已公开/占位弱口令会被拒绝启动 |

## AI 集成

| 变量 | 默认 | 说明 |
|---|---|---|
| `AI_PROVIDER` | `disabled` | `disabled \| openai \| ollama` |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | 空 / `gpt-4o-mini` | OpenAI 侧 |
| `OLLAMA_HOST` / `OLLAMA_MODEL` | `http://localhost:11434` / `llama3` | Ollama 侧 |

## 通知（五通道）

| 变量 | 默认 | 说明 |
|---|---|---|
| `WECOM_WEBHOOK` / `DINGTALK_WEBHOOK` / `SLACK_WEBHOOK` | 空 | 企业微信 / 钉钉 / Slack webhook |
| `FEISHU_WEBHOOK` / `FEISHU_SECRET` | 空 / 空 | 飞书机器人（NF-05）；SECRET 为可选加签密钥 |
| `EMAIL_HOST/PORT/SECURE/USER/PASS/FROM/TO` | 空 / `465` / `true` / … / `autocodeflow@noreply.com` / 空 | SMTP 邮件 |

## 日志与对象存储

| 变量 | 默认 | 说明 |
|---|---|---|
| `LOG_LEVEL` | `info` | 各服务日志级别 |
| `LOG_RETENTION_DAYS` | `7` | 执行器工作目录/日志 TTL 回收天数；node 侧 `envInt` 解析后**钳到 `[1, 30]`**（上限 30 = admin 死信对账窗口 `DEAD_LETTER_TTL_MAX_DAYS`，`>30` 钳到 30 并 warn；旧表述「取 max(1, 值)」漏了上限，会让 31d/999d 被误认为生效） |
| `LOG_STORAGE_DRIVER` | `db` | LOG-02：`db`=execution_log_lines；`s3`=RustFS（S3 兼容）gzip 对象（需 rustfs profile） |
| `LOG_STORAGE_BUCKET/ENDPOINT/ACCESS_KEY/SECRET_KEY/USE_SSL` | `autoflow-logs` / `rustfs:9000` / 空（跟随 `RUSTFS_ACCESS_KEY`）/ 空（跟随 `RUSTFS_SECRET_KEY`）/ `false` | S3 驱动参数（客户端仍是 npm `minio`） |
| `RUSTFS_ACCESS_KEY` / `RUSTFS_SECRET_KEY` | `autoflow` / **无默认（必填）** | rustfs profile 启动凭证（2026-10 起替代 `MINIO_ROOT_USER/PASSWORD`） |
| `DISK_CLEANUP_TTL_DAYS` / `_INTERVAL_SECONDS` / `_INITIAL_DELAY_SECONDS` | `7` / `21600` / `600` | executor-python 磁盘回收（E8） |

## 初始管理员（首次部署）

| 变量 | 默认 | 说明 |
|---|---|---|
| `INITIAL_ADMIN_PASSWORD` | `change_me_immediately` | 首启 seed admin 用户（compose 另有默认 `INITIAL_ADMIN_EMAIL=admin@autoflow.local`） |

## 可观测性（OpenTelemetry）

| 变量 | 默认 | 说明 |
|---|---|---|
| `OTEL_ENABLED` | `false` | 分布式追踪总开关。默认关闭 = 零开销零行为变化（不生成 traceId、不加载 SDK） |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | 空 | OTLP/HTTP collector 基址（自动补 `/v1/traces`）或完整 URL；只有 enabled 且非空才外发 |
| `OTEL_TRACES_SAMPLER` | `parentbased_always_on` | `always_on` / `always_off` / `traceidratio` / `parentbased_always_on` / `parentbased_always_off` / `parentbased_traceidratio`；未知值告警后回落默认，不阻断启动 |
| `OTEL_TRACES_SAMPLER_ARG` | 空（比例默认 1） | `traceidratio` 系采样比例 0~1 |
| `OTEL_EXPORTER_OTLP_HEADERS` | 空 | OTLP/HTTP header（W3C `key=value,key2=value2`，值可 percent-encode）。**值是秘密**：只透传 exporter，绝不打印；默认空 = R34 行为 |
| `OTEL_EXPORTER_OTLP_COMPRESSION` | 空（=none） | `none` / `gzip`；未知值告警后按 none 处理，不阻断启动 |
| `OTEL_EXPORTER_OTLP_TIMEOUT_MS` | 空（SDK 默认 10000） | 单次 OTLP 导出超时（毫秒）；非法/≤0 忽略 |
| `OTEL_SHUTDOWN_TIMEOUT_MS` | `5000` | forceFlush / shutdown 各自上限（毫秒），collector 不可达时停机有界 |
| `OTEL_EXPORTER_OTLP_CERTIFICATE` | 空 | R36：OTLP/HTTPS 自定义 CA 文件路径（PEM）；不设 = Node 默认 CA 校验。读失败/非法告警（不含内容）并忽略；无跳过验证开关 |
| `OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE` / `OTEL_EXPORTER_OTLP_CLIENT_KEY` | 空 | R36：mTLS 客户端证书/私钥文件路径（PEM）；**必须成对**，只配其一告警并忽略（不启用半套 mTLS） |

默认关闭；默认无新增配置时与 R35 行为一致。header 值绝不进日志/错误/健康输出；TLS 材料只在 https endpoint 生效，告警不含任何 PEM/私钥内容。

## 常见坑

1. `EXECUTION_CALLBACK_SECRET`/`THROTTLE_CALLBACK_LIMIT`/`NPM_REGISTRY_TOKEN` compose **默认未注入**——需要时自行加进 compose `environment` 或独立部署传参（`NPM_REGISTRY_USER/PASS` 已默认注入：admin-api 与 executor-node 均消费，executor-node 侧回落 `REGISTRY_USER/PASS`；仅 token 通道仍需手动加）。
2. `LOG_STORAGE_DRIVER=s3` 但没启用 rustfs profile → 日志写入失败（回调路径 warn 后回退 DB）。
3. `POSTGRES_PASSWORD` 改了但卷已初始化 → 容器仍用旧密码；换密码须 `down -v`。
4. admin-api 侧 env 经 Joi 校验（configuration.ts），格式非法直接拒绝启动——报错信息里会指出变量名。

## 相关文档

- [docker-compose.md](docker-compose.md)（注入关系）· [deployment-and-ci.md](deployment-and-ci.md)（CI env）
- 各应用专属 env：[../01-apps/executor-node/README.md](../01-apps/executor-node/README.md)、[../01-apps/executor-python/README.md](../01-apps/executor-python/README.md)、[../01-apps/admin-api/README.md](../01-apps/admin-api/README.md)
