# AutoCodeFlow 观测性指南

> **受众**：负责部署/调优监控与告警的运维与 SRE · **状态**：稳定 · **最后核对**：2026-12-28

admin-api 的 Prometheus 指标（`GET /api/metrics`）配套的 Grafana 面板、告警规则与抓取配置，以及双端执行器遥测与控制面运行态观测能力。

| 文件 | 内容 |
| --- | --- |
| `grafana-dashboard.json` | Grafana dashboard（schemaVersion 39，uid `autoflow-obs-v1`）：调度健康 / 回调认证 / 进程资源 / 容量水位（OBS-05）/ 调度延迟（CORE-06） 五组共 17 个数据面板；compose monitoring profile 已自动 provisioning（§2），面板 PromQL 受 `npm run test:alerts` 同源守卫 |
| `alerting-rules.yml` | 阅读版 Prometheus rule 文件（**24 条**启用告警 + 1 条注释预留 ExecutorOffline）：教学/调优思路载体，生效规则以 `config/monitoring/alerts.yml`（**54 条**规则）为准；受 `test:alerts` 三层对账（存在性 + 指标名 + 语义级：for/severity/expr 空白归一与接线版同名规则逐字一致） |
| `README.md` | 本文件：抓取配置、导入/挂载步骤、告警 Runbook 锚点、指标字典、执行器遥测与控制面运行态观测 |

指标事实来源（唯一注册处）：
`apps/admin-api/src/modules/metrics/prometheus-metrics.service.ts`（独立 Registry，
`collectDefaultMetrics` + 业务 series，逐字清单见第 4 节指标字典与附录 A）；
runtime counter/gauge 声明在同目录 `runtime-metrics.ts`（`RUNTIME_COUNTERS` / `RUNTIME_GAUGES`）。
端点定义在 `apps/admin-api/src/modules/metrics/metrics.controller.ts`（`@Public()` + 类级
`MetricsScraperAuthGuard`，全局前缀 `api` → 实际路径 `/api/metrics`，默认端口 `PORT=3105`）。

## 0. 同期文档索引

| 文档 | 内容 |
|---|---|
| [backlog-auto-reenqueue-criterion.md](backlog-auto-reenqueue-criterion.md) | **「自动补入队」判据** —— 本仓**唯一**一条「自动处置」的判据（其余五条都只告警），因为「积压」意味着会话**永远不会被执行**且**没有任何东西会自己修复它**。副作用封顶：CAS 单赢家（多副本只有 1 个补）+ 计数落库（上限 1）+ `jobId = session.id`（幂等且判据能查到）。**为什么计数必须落库**：「补了但队列里查不到」有「add 失败」与「add 成功但 job 已被消费」两种成因，队列**分不开**。R216 真机 7/7（10 并发 ⇒ 赢家=1）。 |
| [observation-timeout-criterion.md](observation-timeout-criterion.md) | **「观测调用超时」判据** —— **观测端点自己坏了，不能让观测面看起来像没数据**。R212 真机实测：Redis **卡住**（TCP 在、不应答）⇒ `queue-stall`/`queue-idle` **挂死 25s+ 无响应**（不报错、不降级）。根因是 BullMQ 要求的 `maxRetriesPerRequest:null` + `enableOfflineQueue:true`（**不能改**）⇒ 只能在**观测层**加超时（`withObservationTimeout` / `ObservationBudget`），且超时**必须**走与「读失败」完全相同的降级路径。R213 已落地 + 真机 11/11。 |
| [agent-queue-idle-criterion.md](agent-queue-idle-criterion.md) | **「队列空转」（queue idle-stuck）判定判据** —— **worker 还在、却不再消费新 job**（R205「停摆」的补充格）。信号 = **最老 waiting job 的年龄**（BullMQ `job.timestamp` + Redis ZSET ⇒ **单次请求内**可算，**不需要跨采样状态**）。**为什么不用固定阈值**：`AGENT_QUEUE_CONCURRENCY=2` ⇒ 批量触发时最后一个**合法地**等 45 分钟 ⇒ 阈值由「单 job 合理耗时上界」推导：**`wallClockMs × concurrency + heartbeat tick`**（R207 接线，见该文档 §6）。 |
| [agent-queue-stall-criterion.md](agent-queue-stall-criterion.md) | **「队列停摆」（queue stall）判定判据** —— **有 job 在排队但结构上没人能消费**（`workers === 0` 或队列被暂停）。这是「异常接管台」的**第四个**缺陷，与另三个**刻意不重叠**：待接管看会话状态 · 卡住看最近 step · 积压看 job 存在性 · **本条看队列的 worker 注册面**。**为什么不用时间阈值**：`waiting` 多、`active===0`、最老 job 年龄**全都会被「合法积压」打穿**（并发仅 2）⇒ 只有**结构性**信号不受影响。 |
| [agent-backlog-criterion.md](agent-backlog-criterion.md) | **「调度积压」（backlogged）判定判据** —— `pending` 却**查不到队列 job**（`queue.add` 失败 / job 已终结）⇒ 永远不会跑。**为什么不用时间阈值**：`createdAt` 被 resume 打穿、纯时间阈值被「合法排队」（并发仅 2）打穿 ⇒ **只能查队列**（`jobId === session.id`）。 |
| [agent-stalled-criterion.md](agent-stalled-criterion.md) | **「卡住」（stalled）判定判据** —— 运营视角「异常接管台」的另一半（Roadmap P1）。要点：`running` 且「最近一步 `AgentStep` 的 `createdAt`」超过 N 分钟（默认 15）；**不用** `agent_sessions.updatedAt`（它会被裸 `update()` 绕过而失真）。 |
| [agent-failed-session-criterion.md](agent-failed-session-criterion.md) | **「Agent 会话失败」判定判据** —— 六个既有判据**全看非终态**（`pending`/`running`/`waiting_input`），唯一的「失败」小节 `recentFailures` 查的是 `task_executions` 而**不是** `agent_sessions` ⇒ 一条失败会话在任何观测面上都不出现（R279 真机实测：3 条 failed 会话、收件箱七项计数全 0）。要点：状态 ∈ {`failed`,`budget_exceeded`}（**`aborted` 不计** —— 那是人主动停的），窗口默认 24h；**计数含两者、列出只列 `failed`** 的不对称是刻意的。**为什么它不是「谎报」而是「缺席」**：这些计数确实为 0，数字是对的 —— 真实的 0 掩盖了「有 N 条等你处理」。 |

---

## 1. Prometheus 抓取配置

### 1.1 抓取鉴权机制与相关开关

`MetricsController` 挂 `MetricsScraperAuthGuard`（`apps/admin-api/src/modules/metrics/metrics-scraper-auth.guard.ts`），支持两种认证路径：

1. **专用抓取令牌（推荐）**：配置环境变量 `METRICS_SCRAPER_TOKEN` 后，守卫对 `Authorization: Bearer <METRICS_SCRAPER_TOKEN>` 执行恒时比较（`crypto.timingSafeEqual`，长度不等先短路），命中即放行。**最小权限边界**：该令牌**仅授予 `GET /api/metrics` 文本抓取端点**，对其余 `/api/metrics/*` JSON 业务读面（`summary` / `trend` / `executors` / `failures` / `scheduler`）不授予权限，一律回落真实 JWT 校验。
2. **JWT 回落（未配置 `METRICS_SCRAPER_TOKEN` 时）**：端点退回普通 `JwtAuthGuard`。由于 access token 默认 TTL 仅 `JWT_EXPIRES_IN=15m`（且启动期硬上限 `24h`），**直接写死一个用户 JWT 的 scrape 配置会在令牌过期后开始 401**。

另有两个相关开关：

- `METRICS_PROMETHEUS_ENABLED=false` → 端点返回 404（多实例去重/安全收紧场景）；
- `METRICS_PROMETHEUS_DEFAULT_METRICS_ENABLED=false` → 关闭进程默认指标（裁剪抓取体积）。

### 1.2 解法 A（首选）：`METRICS_SCRAPER_TOKEN` + `credentials_file`

在根 `.env` 中配置高强度随机串 `METRICS_SCRAPER_TOKEN`（启用 Compose `monitoring` profile 时必填，Compose 会自动将该值写入 Prometheus 容器的 `/etc/prometheus/secrets/metrics-token` 与 `admin-api` 同源比对）：

```yaml
# config/monitoring/prometheus.yml（Compose monitoring profile 已内置同款配置）
scrape_configs:
  - job_name: admin-api
    metrics_path: /api/metrics
    scheme: http
    static_configs:
      - targets: ["admin-api:3105"]     # 默认 PORT=3105；多副本可用 dns_sd_configs
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/secrets/metrics-token
```

验证抓取：

```bash
curl -fsS -H "Authorization: Bearer $METRICS_SCRAPER_TOKEN" \
  http://127.0.0.1:3105/api/metrics | head -n 20
```

### 1.3 解法 B：反向代理注入静态 Bearer（未配抓取令牌时备用）

Prometheus 抓 nginx（免认证、仅限内网），nginx 注入长期有效的 metrics 专用
token 后转发 admin-api：

```nginx
# nginx 片段：仅监听内网；token 由专用 metrics 用户签发（见 1.4）
server {
  listen 9105;                      # 内网 Prometheus 抓这个端口
  location = /api/metrics {
    proxy_set_header Authorization "Bearer $AUTOFLOW_METRICS_TOKEN";
    proxy_pass http://admin-api:3105;
  }
  location / { return 404; }        # 只放行 metrics 路径
}
```

token 仍会过期（JWT 无永不过期配置），用 systemd timer / cron 每 10 分钟重新
登录并 `nginx -s reload` 注入新值即可。Prometheus 侧：

```yaml
scrape_configs:
  - job_name: autoflow-admin-api
    metrics_path: /api/metrics
    scheme: http
    static_configs:
      - targets: ["metrics-proxy.internal:9105"]   # 无鉴权，代理已注入
```

### 1.4 解法 C：独立 metrics 用户 + `credentials_file` 自动刷新（JWT 备用方案）

给抓取方建一个低权限专用账号（仅可读 metrics），Prometheus 用
`authorization.credentials_file` 读 token 文件，sidecar 定期刷新文件并触发
Prometheus 重载（`credentials_file` 只在 config reload 时重读）：

```yaml
scrape_configs:
  - job_name: autoflow-admin-api
    metrics_path: /api/metrics
    scheme: http
    static_configs:
      - targets: ["admin-api:3105"]     # 默认 PORT=3105
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/secrets/autoflow-metrics-token
```

```bash
# sidecar（cron 每 10 分钟）：登录取新 token → 原子写文件 → 触发 reload
tok=$(curl -fsS -X POST http://admin-api:3105/api/auth/login \
  -H 'Content-Type: application/json' \
  -d "{\"username\":\"$METRICS_USER\",\"password\":\"$METRICS_PASS\"}" \
  | jq -r .data.accessToken)
printf '%s' "$tok" > /etc/prometheus/secrets/autoflow-metrics-token.tmp
mv /etc/prometheus/secrets/autoflow-metrics-token.tmp /etc/prometheus/secrets/autoflow-metrics-token
curl -fsS -X POST http://prometheus:9090/-/reload     # 需 --web.enable-lifecycle
```

> 多实例部署：每个实例暴露自己的进程内计数（per-target 抓取天然区分），
> `instance` label 由 Prometheus 注入；`job` 固定为 `autoflow-admin-api`
> （告警规则按此 job 聚合，改名需同步 `alerting-rules.yml`）。

## 2. Grafana dashboard 加载（自动 provisioning，审计批次 A 起）

**自动 provisioning 已启用，仓库 dashboard 变更随部署生效**：compose
monitoring profile 的 grafana 服务把 provider 声明
（`config/monitoring/grafana/provisioning/dashboards/dashboards.yml`）与本
目录 `grafana-dashboard.json` 原件分别挂载到容器
`/etc/grafana/provisioning/dashboards/`（JSON 放其 `autoflow/` 子目录，
provider 的 `options.path` 指向该子目录）。`docker compose --profile
monitoring up -d` 启动即注册，无需手工导入；容器重建时确定生效（git pull
换 inode 的 bind-mount 场景以重建为准），原地同 inode 编辑另有
`updateIntervalSeconds: 30` 轮询兜底。看板在 UI 上只读
（`allowUiUpdates: false`，文件即真相，防止容器卷内改动与仓库漂移）。

要求 Grafana ≥ 11（schemaVersion 39；Grafana 10.x 加载会提示版本较新，多数
面板仍可用）。

- uid 固定为 `autoflow-obs-v1`：provisioning 按 uid 同步，此前人工导入过的
  同 uid 看板会在首轮同步被仓库版本接管（原「重复导入覆盖」约定的延续；
  如需并存请先改 uid）。
- 手工导入（备用路径，仅用于不跑本仓 compose 的自带 Grafana）：Dashboards
  → **Import** → Upload JSON / 粘贴文件内容 → 在「数据源」下拉选择
  Prometheus 数据源 → Import。
- 顶部变量：`datasource`（数据源选择器）、`instance`（多选 + All，取自
  `label_values(autoflow_queue_up, instance)`，所有面板按其过滤）。
- 面板分组：
  1. **调度健康**：ticks rate；tick 耗时（如实标注——源码无 histogram，
     **p95 不可推导**，面板为窗口均值 `rate(duration_total)/rate(ticks_total)`
     + last tick gauge）；skipped by reason 堆叠；queue depth by state 堆叠；
     queue_up stat（1=绿 UP / 0=红 DOWN）。
  2. **回调认证**：auth rate by result 表格（instant）；七分类占比饼图
     （`increase(...[$__range])`）；非 ok 分类累计绝对值时序。
  3. **进程资源**：CPU（单核 %）、内存（RSS / V8 heap）、event loop lag。
  4. **容量水位（OBS-05）**：PG 连接池水位四 series（max/active/idle/waiting
     + 利用率 ratio stat，告警阈值 0.8）；executor 磁盘水位 per-executor
     （阈值 90%）；SSE 流水位（active/limit + 占用率 stat，阈值 0.8）。
  5. **调度延迟（CORE-06）**：P99 / 窗口均值时序
     （`histogram_quantile(0.99, sum by (le, instance) (rate(bucket[5m])))`，
     阈值 250ms 黄 / 1000ms 红；avg = `rate(sum)/rate(count)`）+ P99 区间
     累计瞬时值 stat。数据源 = `autoflow_scheduler_trigger_latency_ms_bucket`
     （直方图桶 10/50/100/250/500/1000/2500/5000ms，+Inf 收口）；仅
     fixed_rate/cron 触发计入。lastTriggerLatencyMs 未导出 prom series
     （附录 A 纪律：不确定的 series 不做面板），故不设「最近一次延迟」stat。

## 3. 告警规则挂载

```yaml
# prometheus.yml
rule_files:
  - /etc/prometheus/rules/autoflow-alerting.yml   # 即本目录 alerting-rules.yml
```

规则清单（阈值调优思路见文件内注释）：

| alert | severity | 一句话 |
| --- | --- | --- |
| `AUTOFLOW_SCHEDULER_DOWN` | critical | `queue_up==0` 或 ticks rate 5m 为 0：调度停摆 |
| `AUTOFLOW_METRICS_TARGET_DOWN` | critical | `absent(autoflow_scheduler_ticks_total)`：**全部** admin-api target 都无 series（全局兜底，含 token 过期 401） |
| `AUTOFLOW_METRICS_INSTANCE_DOWN` | critical | 单实例指标失联：`up{job="admin-api"}==0`，或 `up==1` 但该 instance 无 `autoflow_scheduler_ticks_total` series，持续 5m |
| `AUTOFLOW_QUEUE_BACKLOG` | warning | `queue_depth{state="waiting"} > 100` 持续 10m：积压 |
| `AUTOFLOW_CALLBACK_AUTH_EXPIRED_ELEVATED` | warning | `v1_expired` 速率 > 0.05/s 持续 15m（宽松：可能是超时后迟到的合法回调） |
| `AUTOFLOW_CALLBACK_AUTH_SIGNATURE_CRITICAL` | critical | `v1_bad_signature\|legacy_shared_invalid` 速率 > 0.01/s 持续 5m（严格：应≈0，secret 漂移/伪造信号） |
| `AUTOFLOW_CALLBACK_AUTH_MISUSE` | warning | `v1_binding_mismatch\|missing_token\|bad_address` 合计 > 0.1/s（配置错误类） |
| `AUTOFLOW_EXECUTOR_OFFLINE` | —（注释预留） | admin-api **无**执行器在线 Prometheus series（状态在 DB `Executor.status/lastHeartbeat`，仅 JSON 端点暴露）；建议走现有 notification 渠道（`apps/admin-api/src/modules/notification`），待未来补 gauge 后启用 |

> **接线版告警规则**：compose monitoring profile 实际挂载的规则文件是
> `config/monitoring/alerts.yml`（prometheus.yml `rule_files: /etc/prometheus/alerts.yml`，
> job 名 `admin-api`）——在阅读版 `docs/observability/alerting-rules.yml`（**24 条**规则）的基础上扩展为 **54 条**业务级规则集（覆盖基础可达性、调度活性、执行结果与僵尸收尾门禁、通知投递、AI 分析、SSE 槽位与票据安全、Agent 预算/边界/静默降级、HTTP RED 与 503 容量面、执行器在线与磁盘水位、PG 连接池、Redis 内存 noeviction 防线、配置推送与回调认证、维护 sweep、编排域与健康组件/队列 worker）。
> 语义差异点：接线版 `AUTOFLOW_SCHEDULER_DOWN` 用 `sum(rate(...)) == 0` 对全体实例求和
> （tick 仅 leader 递增——本文件的单实例 `rate(...) == 0` 写法在多实例下会把 follower
> 误报成停摆）；两处规则语义冲突时以接线版为准。运维侧速查表与 runbook 见
> `docs/operations.md`「告警规则与 Runbook」；规则文件结构守卫：`npm run test:alerts`
> （`scripts/check-alerts-rules.mjs`，指标名必须存在于 metrics 源码声明清单）。
> 审计批次 A 起，同一守卫也扫 dashboard 面板/模板变量的 PromQL 指标名，并对本
> 文件做存在性与指标名对账（语义仍以接线版 alerts.yml 为准）。
> 第 4 轮审计 T1 起，同一守卫另做一层**expr 静态体检**（不引 PromQL 解析器）：
> 括号/引号配平与截断、恒真恒假（`0 == 0`、`vector(1) > 2`）、对 gauge 用
> rate/increase、`histogram_quantile` 输入缺 `*_bucket`、全式没有比较运算符——
> 这几种「永远不会响」的写法都会红并点名 `告警名:行号`；`for` 小于 2×抓取间隔
> 只 warn（短 `for` 合法，但通常意味着抖动告警）。

## 3.5 Alertmanager → 平台通知渠道路由（OBS-02，第十六轮）

第十六轮起，Alertmanager 的告警可以直接接入平台既有通知渠道（企业微信 /
钉钉 / Slack / 邮件），打通「Grafana 规则已有、告警通知与平台通知渠道割裂」
的缺口。

### 3.5.1 端点与鉴权

- `POST /api/alerts/webhook`（`@Public`，无 JWT；机器对机器调用）。
- HMAC-SHA256 签名，与发版 webhook（`POST /api/applications/webhook`）同一
  约定：header `X-AutoCodeFlow-Timestamp`（毫秒时间戳，±5 分钟窗）+
  `X-Hub-Signature-256: sha256=<hex>`，其中
  `<hex> = HMAC_SHA256(secret, "${timestamp}.${rawBody}")`。
- secret 走环境变量 `ALERT_WEBHOOK_SECRET`；**未配置时端点返回 503（安全
  缺省——绝不退化为无鉴权接收）**。鉴权失败统一 401，不区分具体原因。

### 3.5.2 Alertmanager 侧配置（v2，**已接线**）

Alertmanager 原生 `webhook_configs` **不支持自定义签名头**，故链路里必须有一个
加签转发件。该件已在仓库内落地为 **`scripts/alertmanager-hmac-proxy.mjs`**
（零依赖，只用 `node:http` / `node:crypto`；compose 内以 `node:24-alpine`
只读挂载运行，不映射宿主端口），`config/monitoring/alertmanager.yml` 的默认
`route.receiver` 已指向它。

启用只需两步（`ALERT_WEBHOOK_SECRET` 是**同一个** secret：侧车签、admin-api 验）：

```bash
# 1) .env：ALERT_WEBHOOK_SECRET=<随机串>
# 2) 拉起 monitoring profile
docker compose --profile monitoring up -d
```

```yaml
# config/monitoring/alertmanager.yml（节选，实际文件即如此）
route:
  receiver: 'hmac-proxy'
  group_by: [alertname]
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 4h

receivers:
  - name: 'hmac-proxy'
    webhook_configs:
      - url: http://alertmanager-hmac-proxy:9099/
        send_resolved: true   # resolved 恢复通知也发（level=info）
        max_alerts: 0         # 不截断（侧车有 1 MiB 上限兜底）
  - name: 'noop'            # 兜底：只收集不推送时把 route.receiver 改成它
```

侧车的四条关键设计（改它之前先读 `scripts/alertmanager-hmac-proxy.mjs` 头部注释）：

1. **body 逐字节直通**，不做 `JSON.parse`→`JSON.stringify` 往返；
2. **时间戳用侧车本进程 `now()`**，接收侧窗口 ±5 分钟（跨机部署须 NTP 对齐）；
3. **上游状态码原样回传**——admin-api 在「一个渠道都没送到」时**刻意**返回 502，
   抹成 200 就等于让 Alertmanager 永不重试（告警被静默吞掉）；
4. **secret 缺失即拒绝启动**（exit 1），不降级为无鉴权转发。

> 自检：`npm run test:alert-proxy` —— 金向量（接收侧用 WebCrypto 独立复核）+
> 与 `webhook-hmac.util.ts` 的源码级契约对账 + 真实 HTTP 端到端（含上游 4xx/5xx
> 原样回传、不可达/超时 → 502、超限 → 413、secret 不外泄）+ fail-closed 退出码。
> 同一组金向量也钉在 `apps/admin-api/src/common/utils/__tests__/webhook-hmac.util.spec.ts`
> ——两侧各钉一次，单侧算法漂移必然让另一侧变红。

### 3.5.3 告警消息形态（含 runbook 链接）

映射为单条通知（多条告警合并，title = `[Alert] <alertname> <firing|resolved>`，
content = labels / annotations 摘要 + startsAt；任一 firing → level=error，
全部 resolved → level=info）：

- **annotations.runbook_url**：Grafana/Alertmanager 规则的 annotations 惯例
  字段，命中时消息追加 `Runbook: <url>` 段。接线版 `config/monitoring/alerts.yml`
  的 **54 条规则全部**写有绝对 URL 的 `runbook_url`（锚点见 §3.6）；本目录
  `alerting-rules.yml`（24 条规则）同时保留旧的相对路径 `runbook:` 与新的 `runbook_url:`
  ——映射层两个都认（`runbook_url` 优先，`runbook` 为回退）。
- **labels.taskId**：告警 labels 带平台任务 ID 时，端点会查 `tasks.runbook`
  （FEAT-11 字段）并把内容拼接为 `Runbook:` 段——任务级排障知识随告警直达
  值班渠道。查询失败降级为无该段，不阻断外发。

### 3.5.4 验收路径（真机轮）

PG 宕机告警 5 分钟内到企业微信：Prometheus 抓 admin-api `GET /api/metrics`
（`AUTOFLOW_METRICS_TARGET_DOWN` / `AUTOFLOW_SCHEDULER_DOWN` 即覆盖 PG 不可
读场景）→ Alertmanager 触发 → **`alertmanager-hmac-proxy` 加签转发** →
`POST /api/alerts/webhook` → `notificationService.sendAll` 全渠道扇出
（企业微信渠道需已配置 `WECOM_WEBHOOK` 或管理台渠道配置）。

## 3.6 Runbook：逐条告警的锚点

本节是**告警消息里 runbook 链接的落点**（OBS3-06 收口）：`config/monitoring/alerts.yml`
的每条规则都带

```text
annotations.runbook_url = https://github.com/LuluDeer/AutoCodeFlow/blob/develop/docs/observability/README.md#<锚点>
```

锚点在下面各小节里逐条给出（一条告警一个，取告警名小写），由
`npm run test:alerts`（`scripts/check-alerts-rules.mjs`）机械校验：**必须是
http(s) 绝对 URL，且 `#锚点` 必须在本文件里真的存在**——所以「通道建好、数据
没填」（31 条规则 0 条 `runbook_url`）和「链接指向不存在的锚点」两种形态都会
变红，不会再有说明书式的「建议你加一行」。

> **改仓库地址 / 分支名 / 小节标题时要同步两处**：`config/monitoring/alerts.yml`
> 的 54 处 `runbook_url` 与本节的小节标题（标题即锚点）。守卫只校验「绝对
> URL + 锚点存在」，域名/分支对不对它看不出来。

下面每条只列**首响**要做的两三步；完整判据与长文排查以规则文件的
`description`、`docs/operations.md`「告警规则与 Runbook」表为准。

前三小节是 2026-10-17 优化计划轮新增的四条告警的详细处置（`http-red` 覆盖
5xx 与 P99 两条，故这两条规则的 `runbook_url` 都指向 `#http-red`）。

### http-red

**触发**：`AUTOFLOW_HTTP_5XX_RATE_HIGH` / `AUTOFLOW_HTTP_LATENCY_P99_HIGH`。

数据源是本轮新增的 RED 指标（`autoflow_http_requests_total` /
`autoflow_http_request_duration_ms_{bucket,sum,count}`，标签 `method` /
`route` / `status_class`）。`route` 是 **Express 路由模板**（`/tasks/:id`），
未匹配固定 `unmatched`。

#### http-red · `status_class` 取值与「临时不可用」单独成档（R183）

| `status_class` | 来源 | 算不算「服务端故障」 |
| --- | --- | --- |
| `2xx` / `3xx` | 2xx、3xx | 否 |
| `4xx` | 400–499 | 否（调用方问题；扫描、鉴权失败、参数错） |
| `5xx` | 500 / 501 / 502 / 504 / 505–599 | **是**（500 = 真 bug、502/504 = 上游/网关） |
| `5xx-temporary` | **仅 503** | 否（「服务暂时不可用、稍后重试」：容量耗尽 / 候选机暂离线 / 维护） |
| `other` | 非标准状态码（响应未写 `statusCode` 的 0/undefined 等） | 否（不伪造 2xx/5xx） |

分档落在埋点侧（`prometheus-metrics.service.ts` 的 `classifyHttpStatus`），
所以 `AUTOFLOW_HTTP_5XX_RATE_HIGH` 与面板 602 的 expr **一个字都不用改**就
自动排除了 503——PromQL 的 `=` 是精确匹配，`"5xx-temporary"` 不会被
`status_class="5xx"` 命中。（本指标**没有** `status_code` label，查询侧无法按
具体状态码排除，这也是分档只能做在埋点侧的原因。）

**历史数据会不会断层？会不会「把故障藏起来」？**

- 不会藏：`5xx` 的判定 `500 <= code < 600` **逐字保留**（只在它前面插了一条
  503 分支），501/502/504/505–599 的归类与历史完全一致，真故障一条没少；
  503 只是**换了归属**，仍然被采集、被画、被查。
- 会有**一次性台阶**：部署那一刻起 5xx 曲线掉一截，掉的那截 = 改造前 503 的
  占比。**这不是故障减少**，是分母/分子口径变了。值班时若正好在部署窗口附近
  看到 5xx 下台阶，先对时间轴再怀疑系统。
- 想按**改造前口径**看（历史上「服务端没接住」的全部，含容量不足）：
  ```promql
  sum(rate(autoflow_http_requests_total{status_class=~"5xx|5xx-temporary"}[5m]))
    / clamp_min(sum(rate(autoflow_http_requests_total[5m])), 1e-9)
  ```
  新旧两档之和 = 改造前那条曲线（Prometheus 里 label 取值变化是安全的，
  历史 series 仍按当时的取值留存；`rate()` 跨取值变更处不会跳变）。
- 想只看**临时不可用率**（容量水位信号，不是故障信号）：
  ```promql
  sum(rate(autoflow_http_requests_total{status_class="5xx-temporary"}[5m]))
    / clamp_min(sum(rate(autoflow_http_requests_total[5m])), 1e-9)
  ```
  这条**有告警**：`AUTOFLOW_HTTP_TEMPORARY_UNAVAILABLE_RATE_HIGH`
  （`> 0.02` 持续 `15m`，阅读版与接线版同名同 expr）。阈值/窗口与故障率的
  `5% / 10m` **刻意分开**：503 的正常频度高于真故障（滚动升级、维护窗口、瞬时
  满载都要短暂 503），`for` 也更长——容量不足要**持续**才算问题。处置方向完全
  不同：这条看**容量**（执行器在线数/槽位），5xx 那条看**代码**。
- **P99/均值面已同步**：`AUTOFLOW_HTTP_LATENCY_P99_HIGH` 与面板 603 的
  `status_class!="5xx"`（精确取反）已改为 `status_class!~"5xx|5xx-temporary"`
  ——否则 503（派发前的毫秒级快速拒绝）会**进**样本集、把 P99 轻微拉低，正是
  该条规则注释里要防的方向。

排查顺序：

1. **先按 route 分组**看是单路由还是全局。Grafana「HTTP RED」行有分路由表格；
   单路由 → 查该 handler；多路由同时 5xx → 查存储层（伴生看
   `AUTOFLOW_DB_POOL_WAITING` / `AUTOFLOW_QUEUE_UNREADABLE`）。
2. `route="unmatched"` 的 5xx 来自**全局中间件/异常过滤器**而非具体处理器
   ——查 admin-api 日志的启动段与 `HttpExceptionFilter`。
3. **P99 被 SSE 带偏的情况不存在**：拦截器按 `isSsePath` + `text/event-stream`
   双判据跳过，长连接不入账。若 P99 突然飙到小时级，那是真异常，不是埋点问题。
4. 注意 `_bucket` 是**手写直方图**（三个 Counter + `doRender` 里 reset+inc
   重建），与 `autoflow_scheduler_trigger_latency_ms_*` 同一形态；桶上界见
   `HTTP_DURATION_BUCKETS_MS`。
5. **`5xx-temporary`（503）不走上面的异常栈路径**：先看执行器在线数与槽位
   （`autoflow_executors_online` / `autoflow_executors_total`、
   `runningTaskCount` vs `maxConcurrentTasks`），再看是否处在滚动升级/维护窗口、
   依赖是否 fail-closed（如病毒扫描不可用）。容量面告警是
   `AUTOFLOW_HTTP_TEMPORARY_UNAVAILABLE_RATE_HIGH`，与 5xx 那条**分开值班**。

### autoflow_all_executors_offline

**触发**：`sum(autoflow_executors_online) == 0 and sum(autoflow_executors_total) > 0`
持续 10 分钟。

`autoflow_executors_online` / `autoflow_executors_total` 是本轮新增的 Gauge，
数据源是 DB 的 `Executor.status` 计数。

**关键前提**：`renderExecutorFleetGauges` 在 **DB 查询失败时保留上一轮值**，
不会把 online 打成 0。因此若本条与 PG 告警同时出现，**先确认 DB 是否真的可查**
——PG 抖动本身不会触发本条。

`and sum(autoflow_executors_total) > 0` 是全新部署的守卫：一台执行器都没注册时
不告警。处置见 `docs/operations.md` 的执行器离线章节；速查：
`GET /api/metrics/executors` 看 `lastHeartbeat` 与 `offlineReason`
（`manual` = 被手动下线，`stale_timeout` = 心跳超时）。

### autoflow_sse_ticket_rejected

**触发**：`sum(increase(autoflow_sse_ticket_rejected_total{reason="wrong_path"}[15m])) > 0`。

**这是安全告警，正常恒为 0。** 合法前端只会在三条 `/stream` 路由的 `?ticket=`
上传票据（EventSource 无法设请求头），access 令牌走 `Authorization` 头、
不受影响。因此任何一次拒绝都意味着**票据已从 URL、浏览器历史或反代日志泄漏，
且有人正在尝试把它当全权令牌复用**。

处置：

1. 按 admin-api 日志定位该票据的 `sub`（用户）与来源 IP。
2. **立即 revoke 该用户全部会话并强制改密**
   （`POST /api/auth/sessions/revoke-others`）。
3. 检查反代 access log 是否记录了 `?ticket=`——应在 nginx 侧对该查询参数脱敏
   （票据 30 秒有效且路径受限，但日志里的票据在有效期内仍可用）。
4. 票据本身无 `jti` 黑名单（见 `issueSseTicket` 的残差注释），故**不能**
   单枚吊销，只能靠 30 秒 TTL 与用户级 revoke。

### 可达性与调度（`AUTOFLOW_*` 的 6 条）

#### instance_down

**触发**：`up == 0` 持续 5m（per-target）。

- `docker compose ps` 看目标容器是否存活；存活则查容器网络、端口与抓取配置
  （`prometheus.yml` 的 targets）。
- 容器在重启循环 → 直接看该服务日志的退出原因，别只盯告警。

#### autoflow_metrics_target_down

**触发**：`absent(autoflow_scheduler_ticks_total)` 持续 5m（整组 admin-api target 都没 series）。

- 进程挂死 → `docker compose ps` + admin-api 日志启动段。
- 端点被关 → 确认 `METRICS_PROMETHEUS_ENABLED` 未被设成 `false`。
- 抓取 401 → `/api/metrics` 需要 Bearer JWT，按 §1.1~§1.3 配反代注入或
  `credentials_file` 轮换。

#### autoflow_metrics_instance_down

**触发**：`(up{job="admin-api"} == 0) or (up{job="admin-api"} == 1 unless on(instance) autoflow_scheduler_ticks_total)` 持续 5m（per-instance，critical）。

- **与全局 `autoflow_metrics_target_down` 的分工**：全局 `absent(autoflow_scheduler_ticks_total)` 只在**所有** admin-api target 都没有 series 时响，是「全局无数据」的最后一道兜底；本条按 `instance` 判断**单个**副本。多副本下单副本失联时其它副本仍有 series ⇒ 全局 absent 不响；`up == 1` 但缺 series 时连 `InstanceDown`（warning）也不会响——本条补的正是这两个盲区。
- **两种触发形态**：① `up{job="admin-api"} == 0`：该 target 抓取失败（进程挂/网络/超时/401/404）；② `up == 1` 但没有该 instance 的 `autoflow_scheduler_ticks_total` series：抓到了 HTTP 响应但缺应用指标。`unless on(instance)` 只按 instance 匹配，不新增 label、不引入高基数（每个 admin-api target 至多一条）。
- **不是 tick 速率告警**：`autoflow_scheduler_ticks_total` 只用来判「这个实例有没有暴露指标」，**没有**对它做 `rate() == 0`——tick 只有 leader 递增（follower 的计数为 0，但 `doRender` 每次 reset+inc 出 0 值基线 series，follower 也有）。调度活性仍看 `autoflow_scheduler_down`（集群求和）。
- **滚动升级/启动期**：`for: 5m` 容忍启动、滚动升级换 IP（`dns_sd_configs` 30s 刷新）和短暂抓取失败；持续 5 分钟仍失联才触发。单副本重启超过 5 分钟仍会告警，这是预期。
- **全挂时可能和全局规则同时触发**：所有 target 都 `up == 0` 时，本条每副本一条 + 全局 absent 一条都响（两种视角，不是重复告警）。
- **缩容/从服务发现移除**：target 被移除后 `up` series 也会消失，本条无法（也不应）为它告警；此时若最后一个 target 也消失，由全局 absent 兜底。

首响：`docker compose ps` 看该副本是否存活；查该副本 admin-api 日志；核对 `/api/metrics` 的 Bearer 凭据 / `METRICS_PROMETHEUS_ENABLED`；确认 `config/monitoring/prometheus.yml` 的 `job_name: admin-api`（`dns_sd_configs` per-target）与 scrape 目标正常。接线版 job 名是 `admin-api`；§1 示例中的 `autoflow-admin-api` 只是示例名，若按示例自定义 job 名，请把本条规则里的 `job="admin-api"` 一并改成你的 job 名（改完 `npm run test:alerts` 要求阅读版同步）。

#### autoflow_scheduler_down

**触发**：`sum(rate(autoflow_scheduler_ticks_total[10m])) == 0` 持续 5m（集群级）。

- tick 只有 leader 递增：先确认**有没有实例赢得 leader**（日志
  「Scheduler leadership acquired」），再看 Redis（leader 锁 `lock:scheduler:leader`）。
- 全体无样本（series 消失）不是本条，是 `AUTOFLOW_METRICS_TARGET_DOWN`。

#### autoflow_scheduler_slot_missed

**触发**：`increase(autoflow_scheduler_cron_slots_missed_total[10m]) > 0` 持续 1m。

- 该计数来自 node-cron 的 `execution:missed`：进程当时没能在计划时刻跑 tick。
- 常见原因：事件循环长阻塞（看 `autoflow_metrics_render_error_total` 与
  admin-api 的 event-loop 日志）、容器 CPU 被节流（`docker stats` throttling）、
  系统时钟跳变。
- **丢拍不会自动补发**：确认受影响的 cron 任务后手工补跑；连续出现时优先排查
  阻塞源，而不是调大 `for`。

#### autoflow_queue_unreadable

**触发**：`autoflow_queue_up == 0` 持续 5m。

- 先看 `redis_up`（redis-exporter）区分「Redis 挂了」还是「admin-api 连不上」。
- admin-api 侧核 `REDIS_HOST` / `REDIS_PASSWORD` 与 compose 是否同源。

#### autoflow_queue_backlog

**触发**：`autoflow_queue_depth{state="waiting"} > 100` 持续 10m。

- 对比 `active` 曲线：waiting 高 + active 低 = 消费端停摆（重启执行器）；
  waiting 高 + active 满 = 容量不足（扩容或错峰 cron）。
- 执行器在线情况看 `GET /api/metrics/executors`。

#### autoflow_scheduler_trigger_failures

**触发**：`increase(autoflow_scheduler_triggers_total{result="failed"}[15m]) > 0`。

- 触发领取依赖 PG（db claim 窗口）：查 admin-api 触发异常栈、PG 连通与连接池
  （伴生 `AUTOFLOW_DB_POOL_WAITING`）。
- 失败会在下个 tick 重试，处置完确认最终入队。

### 执行结果（`autoflow_execution_result_total` 的 3 条）

#### autoflow_execution_failure_rate_high

**触发**：`sum(rate(autoflow_execution_result_total{status=~"failed|timeout"}[5m])) > 0.01`。

- 管理台按 `failureReason` 分组看最近失败执行；单类任务失败查脚本/依赖，
  普遍失败查执行器资源与网络出口（伴生磁盘水位告警）。

#### autoflow_execution_failure_storm

**触发**：同上但 `> 0.05`（critical）。

- 系统性故障口径：失败原因是否集中（集中 → 先熔断该下游依赖）、执行器是否
  批量离线、最近是否发版（回滚边界见 `docs/operations.md`「升级 runbook」）。

#### autoflow_execution_killed_spike

**触发**：`increase(autoflow_execution_result_total{status="killed"}[15m]) > 5`。

- `killed` 只来自人工 kill 路径：查审计/操作记录确认是哪个用户或哪段自动化
  在批量终止；误触 → 评估重跑，主动止损 → 确认根因故障已另行告警。

### 通知投递（`autoflow_notification_delivery_total` 的 3 条）

#### autoflow_notification_failure_rate_high

**触发**：`sum by (channel) (increase(...{result="failure"}[15m])) > 3`。

- 该渠道凭据/地址是否失效（企微/钉钉 webhook 过期、SMTP 口令轮换）；
- admin-api 出网是否受限；管理台「设置 → 通知配置」发测试通知复现。

#### autoflow_notification_failure_storm

**触发**：全渠道 `failure` 合计 `> 10` / 15m。

- 多渠道同时失败 = admin-api 出网故障（DNS/防火墙/代理）而非单渠道配置；
  恢复前告警外发链路不可用，需人工盯 Alertmanager UI。

#### autoflow_notification_blocked_spike

**触发**：`increase(...{result="blocked"}[15m]) > 0`（正常应恒为 0）。

- ① 配置错误：渠道 URL 被改成内网/回环/云元数据地址（检查
  `NOTIF_ALLOW_PRIVATE_NETWORK` 是否被误开）；
- ② 安全事件：查审计日志里最近改通知配置的操作人与来源 IP。

### 其余业务信号

#### autoflow_ai_analysis_continuous_fail

**触发**：30m 内 `fail ≥ 3` 且 `ok == 0`。

- fail-open 生效中：失败执行将以**无 AI 分析**的状态落库。查 provider 配置
  （key/额度/网络出口）与 `scripts/check-env-drift.mjs`；恢复后历史执行不会自动补分析。

#### autoflow_sse_streams_rejected

**触发**：`increase(autoflow_sse_streams_rejected_total[10m]) > 0` 持续 10m。

- 槽位已饱和（用户侧 503）：先查前端是否泄漏 EventSource（未关连接），
  确属并发增长 → 调大 `SSE_MAX_STREAMS_GLOBAL`（容量 = 实例数 × 上限）。
- 该计数覆盖**三条流**（日志流 / `/metrics/stream` / `/executions/stream`，
  共用同一槽位服务）：metrics 流被拒不再静默，但三条流的容量是同一个
  `SSE_MAX_STREAMS_GLOBAL`，不要只按日志流估算。

#### autoflow_sse_stream_capacity_high

**触发**：`sum(autoflow_sse_streams_active) / sum(autoflow_sse_streams_limit) > 0.8`。

- 拒绝发生前的先行水位：定位哪类页面/用户在长挂日志流、是否有重复订阅标签页；
  必要时提前扩容或引导关闭闲置流。

#### autoflow_agent_budget_exceeded_spike

**触发**：`sum by (reason) (increase(autoflow_agent_budget_exceeded_total[30m])) > 5`。

- 按 reason 分辨：`max_tokens`/`max_tool_calls` 频发 = 会话循环空转或工具结果
  膨胀（查会话轨迹）；`wall_clock` 频发 = 模型/网络变慢；确属大任务 → 调预算。

#### autoflow_agent_denied_spike

**触发**：`sum by (reason) (increase(autoflow_agent_denied_total[15m])) > 10`。

- 安全信号：`out_of_scope`/`needs_approval` 突增 → 会话可能被诱导越权（保留轨迹
  取证）；`rate_limited`/`circuit_open` → 下游过载；`not_in_toolset` → 工具集配置漂移。
- `executable_source_in_automation`（C1，第⑦道闸）**任何非 0 都应当追问**：自动化会话
  正在尝试经 `overrides`/`patch` 把 `glueSource` 等可执行代码源写进任务定义——要么是
  模型被注入后照做，要么是合法用法走错了会话类型（该走 `chat` + 人工点头）。本标签的
  价值在于「一直是 0」，故在 `runtime-metrics.ts` 里登记了 0 值基线。

#### autoflow_agent_context_unrecoverable_total

**触发**：`increase(autoflow_agent_context_unrecoverable_total[15m]) > 0`。

> **默认关**：该计数由 `agent.context.preemptUnrecoverable`（缺省 `false`）控制，
> 开关关闭时这条 series **恒为 0**（0 值基线仍登记，抓取侧 series 集合稳定）。
> 为什么默认关：判据把 `agent.context.maxTokens`（默认 24k，是我们自己的保守
> 折叠线）当作窗口边界，而它可能小于模型真实窗口（如 128k 模型配默认 24k）——
> 那种会话会被误杀，而「多付一次调用」远便宜于「杀掉一个本可跑完的会话」。
> 只有在确认 `agent.context.maxTokens ≤ 模型真实窗口`（S2-A3 的模型窗口推导）
> 之后才应打开。

- 含义：某轮 Agent 推理在**发出前**就被判定注定失败——上一轮 provider 实测
  `usage.prompt_tokens` 加输出预留已越过 `agent.context.maxTokens`，而折叠
  **一条都没折掉**（`foldedMessages === 0`）：本平台窗口预算内已无法靠折叠救回，
  继续发就是撞 `context length exceeded` 400。会话以 `failed` +
  `errorMessage=context_unrecoverable: …` 收敛，这次调用**没有发出去**（不计费）。
- 分诊：非 0 说明该会话的上下文已经无法靠折叠救回，**不是 provider 故障**。
  先读 `errorMessage` 里的 `measured / 预留 / 窗口` 三个数：
  · `measured` 逼近窗口 → 历史太长或某次工具结果超长（查 `agent_tool_calls`）：
    缩短会话/减少工具结果体积，或按需调大 `AGENT_CONTEXT_MAX_TOKENS`；
  · 大量会话都不长却频发 → 本地估算与 provider 真实分词漂移：跑
    `node scripts/agent-context-token-audit.mjs --report` 看同一轮
    估算/实测比值分布（p50/p90/p99，按 provider/model 分组）再决定是否调估算系数。
- 与 `autoflow_agent_budget_exceeded_total` 的区别：预算项回答「花超了」，本项回答
  「这一发必然被拒所以没发」——处置动作不同（调预算 vs 清历史/换窗口）。

#### autoflow_agent_llm_retry_sleep_ms_total

**这不是告警项**（本仓**故意**不为它配告警规则）：它是**容量规划与产品决策的输入**，
不是故障信号。**怎么看**：`rate(autoflow_agent_llm_retry_sleep_ms_total[5m]) / 1000`
（并按需对照 `MAX_CONCURRENT_TASKS`）。

> ⚠ 措辞校正（2026-11-02）：本小节原先写「**触发**：…」，与其它小节同形 ——
> 但那会让 `check-alerts-rules` 的「声明了触发 ⇒ 必须有告警」判据
> 要求给它配一条告警规则，而它**按设计不该告警**（重试睡眠是正常行为）。
> ⇒ 改成「**怎么看**」，把「指标」与「告警」两类文档明确分开。
> **这本身是一条教训：文档里「触发：」这个词是有判据含义的，不能当「怎么读」用。**

- 含义：Agent 的 LLM 重试**在 job 槽里睡着了多久**（**毫秒累加**，不是次数）。
  provider 限流/瞬断时 `withLlmRetry` 直接 `sleep`，而执行器**占着一个 job 槽**等。
- **怎么读**（这是本条的唯一用途）：
  `rate(autoflow_agent_llm_retry_sleep_ms_total[5m]) / 1000` = **平均有多少个执行槽被 sleep 占着**。
  · 相对 `MAX_CONCURRENT_TASKS` 很小（例如 <5%）⇒ 「占槽损失」可以忽略，
    **不值得**为 `RetryAfter`（任务自报下次重试时刻）做一次协议变更；
  · 占比可观 ⇒ 有实测数据支撑去做（那是跨 6 个 workspace 的协议 bump，见
    `agent_talk/03_recommendations/04-decision-items.md` 的决策 B）。
- ⚠ **不要把它当「重试次数」读**：次数看 `autoflow_agent_llm_retry_total{result="scheduled"}`。
  两者一个数「几次」一个数「多久」，混读会得出相反的结论（一次 30s 睡眠 vs 三十次 1s 睡眠，
  次数差 30 倍但占槽时间相同）。
- 分诊：本项**不需要**值班处置——它是**容量规划与产品决策的输入**，不是故障信号。
  真正要看的是 `autoflow_agent_llm_retry_total{result="exhausted"}`（重试耗尽）。

#### autoflow_agent_event_append_failed_total

**触发**：`increase(autoflow_agent_event_append_failed_total[10m]) > 0`。

- 含义：**取证事件日志写入失败**的次数（`autoflow_agent_event_append_failed_total{kind}`）。
  事件日志（`agent_events`）是 S7-G1 的**取证面**——它回答「第 N 轮模型看到什么」。
  写入走**旁路**（fail-open）：失败**不影响**主链（会话照常成功、工具照常执行），
  但**那一段事件就没了**。
- ⚠ **为什么非 0 要当真**：一个**被信任但已经不完整**的日志，比没有日志更危险——
  因为它**看起来是全的**。本项非 0 ⇒ 那段时间的取证链**有缺口**，
  「用事件流复原模型当时看到什么」的结论**只在那段时间之外成立**。
  （注意这**不是**「模型少看到了什么」——模型看的是**上下文**，
  事件日志是**事后取证**面；缺口影响的是**可审计性**，不是运行正确性。）
- 分诊：按 `kind` 看是哪类事件在丢，再看 `admin-api` 日志里的
  `agent_events append failed (bypass — main flow unaffected): session=… kind=…`：
  · `kind=step_appended` / `tool_call_recorded` 高频 ⇒ 事件表写入面本身有问题
    （DB 抖动 / 批量上限 / `agent_events` 表缺失）⇒ 先看 `agent-event-causation` 守卫与迁移状态；
  · 零星 1-2 次 ⇒ 多半是 DB 瞬抖，**旁路语义正确**（主链没受影响）；
  · 持续非 0 ⇒ 取证面已**长期不完整** ⇒ 排查后再谈「用事件流复原上下文」类结论。
- 与 `autoflow_agent_context_unrecoverable_total` / `_context_not_converging_total` 的区别：
  那两项回答「**这一轮模型没能正常跑**」（影响运行结果）；本项回答「**这一轮的取证记录没写成**」
  （只影响可审计性）。⇒ **本项非 0 不代表会话坏了**，但代表「别拿这段时间的事件流当完整证据」。

#### autoflow_agent_context_not_converging_total

**触发**：`increase(autoflow_agent_context_not_converging_total[15m]) > 0`。

- 含义：Agent 的上下文折叠**折了但没收敛**——连续 ≥2 轮「确实折掉了消息
  （`foldedMessages > 0`）但折完 `tokensAfter` 仍超过 `agent.context.maxTokens`」，
  会话被收敛为 `failed` + `errorMessage=context_not_converging: …`，判定当轮
  **没有再调 provider**。无开关（判据量的是折叠的**实际效果**，不是「估算略超窗口」）。
- 分诊：非 0 说明折叠本身失效，而不是 provider 故障，也不是「历史太长」——
  读 `errorMessage` 里的 `folded / tokensAfter / 窗口` 三个数，再看账本
  `agent_sessions.contextFoldLedger` 的最近几行（`foldedMessages`、`tokensAfter`、
  `maxTokens`、`foldedToolCallIds`、`digestHash`）：连续几行 `tokensAfter` 不降
  ⇒ 保留段自己就超预算。两条常见成因：
  · `minRecentMessages` 下限过大（保留的最近几条本身就是大工具结果）→ 调小
    `AGENT_CONTEXT_MIN_RECENT_MESSAGES`，或让工具结果更短；
  · 摘要行太多导致预留（`digestMaxChars` 上限 2000）不够 → 这类会话要么缩小
    保留段（调小 `AGENT_CONTEXT_MIN_RECENT_MESSAGES`），要么换更大窗口的模型
    （`digestMaxChars` 是 `agent-context.ts` 的常量，改动走代码评审，不是值班旋钮）。
- 与 `autoflow_agent_context_unrecoverable_total` 的区别（**R18：两件事，判据互补**）：
  那一项是折叠**折不动**（`foldedMessages === 0`，默认关，`context_unrecoverable`）；
  本项是折叠**折了没用**（`foldedMessages > 0`，无开关，`context_not_converging`）。
  前者看窗口/历史总量，后者看「保留段为什么这么胖」。两者不会互相掩盖：一个要求
  `foldedMessages === 0`、一个要求 `> 0`。
- 与 `autoflow_agent_budget_exceeded_total` 的区别：预算项是「花超了」，本项是
  「折叠已经救不回来」——后者即使把预算调大也还是会失败（窗口是模型的硬约束）。

#### autoflow_agent_approval_status_read_failed_total

**触发**：`increase(autoflow_agent_approval_status_read_failed_total[15m]) > 0`。

- 含义：恢复/续跑一个**挂起等审批**的会话时，重建上下文要读审批单状态
  （`loadApprovalStatuses` → `listForSession`），**读失败了**（DB 抖动 / 超时 /
  审批服务异常）。fail-open 的方向是刻意的：读不到就**不**放过那次调用（绝不
  按「已批准」处理），会话继续恢复。
- ⚠ **为什么非 0 要当真**：这条降级会改变**模型看到的文案**。读不到时重放文案
  只能说「审批状态读不到」，而真相可能是 granted / denied / consumed / 真 pending
  之一。最坏的组合是「真相已批准 + 模型读到还在等」：模型不会重提，那个已批准的
  动作永不执行，会话卡在等待态，**而会话终态与指标面上一切正常**。本计数器是
  这件事唯一的可查询信号（此前那个 catch 是空的，连 warn 都没有）。
- 分诊：非 0 时看 `admin-api` 日志里同一 catch 的
  `Agent approval status read failed — replay text downgrades to "status unknown": session=… pending=… cause=…`：
  · 零星一两条、`cause` 是超时/连接重置 ⇒ 审批读取面短抖，会话在下次恢复时会重新读；
  · 持续非 0 ⇒ 审批读取面（DB / `agent_approvals` 查询）已长期不可用，先修读数面，
    再处理那些「模型被告知状态未知」的会话：核对审批单真实状态后人工恢复，
    **不要**假定它们还在等审批。
- **不计数的形态**：审批服务**未装配**（单测环境 / 裁剪部署，`approvals === null`）
  是部署形态而不是故障，那条分支直接返回、不计数——否则单测环境会永久制造一条
  假告警。没有待审批行的会话也零查询、零计数。

#### autoflow_agent_watch_breaker_check_failed_total

**触发**：`increase(autoflow_agent_watch_breaker_check_failed_total[1h]) > 0`
（巡检默认每小时一轮，故 1h 窗口 = 「至少有一轮判定是瞎的」）。

- 含义：定时巡检（`scheduledWatch`）每轮先问熔断器「最近 10 条 `ops_watch` 会话里
  连续失败了几条」（`watchBreakerVerdict` → `sessions.list`）。**这次读取失败了**
  （DB 抖动 / 超时 / 池耗尽 / 表被锁），于是熔断器返回 `blocked=false` 放行。
  fail-open 的方向是刻意的**且本轮不改**：熔断器自己坏了不该让巡检彻底停摆。
- ⚠ **为什么非 0 要当真（「安全闸门自己失明」）**：熔断器是**唯一**能在 LLM
  provider 挂掉时叫停巡检的闸门。它失明时的 `blocked=false` **不是判定结果，而是
  默认值**——它不证明 provider 健康，只证明「我们不知道」。代价是每轮 cron 继续
  派发注定失败的 `ops_watch` 会话：每轮一次真实 provider 调用（**烧 LLM 额度**）
  + 会话页一条 failure 行。而在业务指标上，这与「provider 真的病了一小时」长得
  完全一样（都是 `autoflow_agent_sessions_total{status="failed"}` 在涨），无法区分
  「该停没停」与「闸门瞎了还照跑」。本计数器就是这条分界线。
- 分诊：
  · 先看这条 **increase**，再看日志里同一 catch 的
    `watch breaker check failed (fail-open, will still schedule): <cause>`
    （计数与 warn 同源，先计数后 warn）；
  · 零星一两次 + `cause` 是超时/连接重置 ⇒ 巡检会话读取面短抖，下一轮多半自愈；
  · 持续非 0 ⇒ 自动熔断**已经不存在**了（它读不到就是放行）。处置顺序：
    ① 确认 `agent_sessions` 可查（DB 连通/慢查询/锁）；
    ② 若此时 provider 确实在失败（会话页成片红、`LLM call failed`），**手工**
    设 `agent.trigger.cronEnabled=false` 止损，恢复后再打开——不要等熔断器；
    ③ 不要用「`blocked=false` 说明 provider 还好」来推理，那正是本条要防的误读。
- **不计数的形态**：熔断器**读得到**会话（含「读到且放行」的健康态）时恒 0；
  非 leader 副本、`agent.trigger.cronEnabled=false`、总开关关闭都在**判定之前**
  直接返回，根本不查库 ⇒ 不计数（部署形态与多副本门禁不是故障）。

#### autoflow_agent_event_trigger_failed_total

**触发**：`increase(autoflow_agent_event_trigger_failed_total[15m]) > 0`（按
`stage` 拆；建议两条规则或一条按 `stage` 分组的告警）。

- 含义：领域事件（`execution.failed` / `execution.killed` / `executor.offline`）
  已经过聚合阈值——聚合器判定「这件事值得处置」——之后**没能起成 Agent 会话**。
  fail-open 是硬纪律（Agent 起不来绝不能影响执行主链），所以这条降级只有一行 warn。
- ⚠ **为什么非 0 要当真**：与巡检那条**方向相反**。巡检是「多跑了一次」，这条是
  「**该跑的那轮根本没跑**」：执行/部署主链一切正常、没有失败态可看、也没有会话行，
  「事件被观测到、然后被静默丢弃」只在 warn 里活到日志轮转。运维若只盯业务指标，
  看到的是一片绿——而事件处置实际上**没发生**。
- 标签（**闭集 2 值**，代码字面量，不取错误文本）：`stage`
  · `session_create` — `sessions.create` 抛错（或触发在建会话之前就失败）⇒ 会话行
    根本没建出来，这一轮**不存在**。查写入面：DB 连通、`agent_sessions` 的唯一
    约束 / FK、`createdBy`/`context` 序列化。
  · `enqueue` — 行建出来了、`queue.add` 失败 ⇒ 会话**永远不会跑**，而它在列表上
    只是「刚建好」（没有终态、没有错误）——比前者更隐蔽。查队列面：Redis 连接、
    BullMQ 队列可用性、jobId 冲突。
  两者的分诊方向相反，故**不能混计**：看到「建会话失败」去挖 DB，而真相是 Redis。
- 分诊：先按 `stage` 定面，再看日志同一 catch 的
  `Agent event trigger failed (fail-open): <cause>`（计数与 warn 同源；`cause`
  给出真实错误文本——这正是它**不进标签**的原因：无界维度会炸基数）；
  然后核对「该事件窗口内是否真的没有 incident 会话」（按 `triggerSource=event:<type>`
  查 `agent_sessions`）。零星一次且 cause 是瞬断 ⇒ 聚合桶**未** drain（成功才 drain），
  下一条同类事件会重新触发；持续非 0 ⇒ 那条路径已经长期失效，事件处置静默停摆。
- **不计数的形态**：事件**未达阈值**（`ignored` / `accumulate`）是聚合节流、
  `agent.trigger.enabled=false`（裁剪部署 / 单测）是部署形态——两者都在 try
  **之前**返回，不计数。否则聚合器正常的「攒着」会变成一条永久告警。

#### autoflow_executor_disk_usage_high

**触发**：`autoflow_executor_disk_usage_percent > 85` 持续 10m（per-executor）。

- 登录该执行器 `du` 逐层定位（任务产物/日志/解释器缓存池），清理策略见
  `docs/operations.md`「磁盘空间告警」与「解释器缓存池运维」。

#### autoflow_executor_disk_usage_critical

**触发**：`> 95` 持续 5m。

- 立即清理，必要时摘除该节点（写满会把执行打成 FAILED，伴生失败风暴）；
  摘除步骤见 `docs/operations.md`「注销执行器」。

#### autoflow_db_pool_waiting

**触发**：`autoflow_db_pool_waiting_requests > 0` 持续 5m。

- 看利用率 `active/max`（`max==0` = 池句柄不可读，不代表容量为 0）、
  `pg_stat_activity` 找长事务、查连接泄漏；确属并发增长 → 调 `DB_POOL_SIZE`。

#### autoflow_redis_memory_high

**触发**：`used/maxmemory > 0.9` 持续 10m（noeviction 防线）。

- `redis-cli --bigkeys` 定位大 key、查未设 TTL 的集合；评估扩容 `--maxmemory`
  （同步确认宿主内存余量）。触顶前处置，避免写入被 OOM 拒绝。

#### autoflow_redis_memory_critical

**触发**：`used/maxmemory > 0.95` 持续 5m。

- 写入拒绝临界（BullMQ 入队 / leader 锁 / 心跳都会开始失败）：立即清理可丢数据
  （已完成任务的 job 数据）并扩容 `--maxmemory`；确认 `AUTOFLOW_QUEUE_UNREADABLE`
  是否伴生。

#### autoflow_redis_unreachable

**触发**：`redis_up == 0` 持续 2m（exporter 活着但连不上 Redis）。

- 典型是密码轮换后 `REDIS_PASSWORD` 不同源，或 Redis 容器假死；
  查 `docker compose ps redis` 与容器网络（同在 `autoflow-internal`）。

#### autoflow_push_auth_still_unauthorized

**触发**：`increase(autoflow_push_auth_retry_total{result="still_unauthorized"}[15m]) > 0`。

- 执行器与控制面 token 顽固失配、自愈失效：管理台执行器详情 **rotate-token**
  重新下发，并查执行器侧 token 文件权限。
- 用 `reissued_success` 与 `still_unauthorized` 的比值判断是个别执行器还是全 fleet。

#### autoflow_callback_auth_expired_elevated

**触发**：`sum by (job) (rate(autoflow_execution_callback_auth_total{result="v1_expired"}[5m])) > 0.05`。

- 多为任务超时后执行端迟到的合法回调；若伴生执行超时告警，核对 token TTL 与
  任务最长运行时间配置是否匹配。

#### autoflow_callback_auth_signature_critical

**触发**：`result=~"v1_bad_signature|legacy_shared_invalid"` 速率 `> 0.01/s`（应≈0）。

- 立即核对：fleet / per-executor secret 是否轮换不同步（rotate 后未全量下发）；
  回调来源 IP 是否异常（安全事件口径，保留日志取证）；legacy 共享 token 客户端
  是否未迁移完。

#### autoflow_callback_auth_misuse

**触发**：`result=~"v1_binding_mismatch|missing_token|bad_address"` 合计 `> 0.1/s`。

- 集成配置错误：执行端复用其他 execution 的 token、未带 `Authorization` 头、
  legacy 回调缺 `executorAddress`。按 `result` 拆开定位到具体执行器。

### autoflow_stale_finalization_deferred

**触发**：`sum by (reason) (increase(autoflow_stale_finalization_deferred_total[1h])) > 0`
持续 5m（S3-C5：数据丢失档护栏的**自身代价**告警）。

护栏的正确行为是**拒绝**一条僵尸执行的收尾：同任务已有更新的执行
（`newer_execution_exists`）、任务被别的在跑执行占用
（`task_occupied_by_another_run`）、或另一个收尾者持有活跃租约（`lease_held`）。
因为拒绝，旧行**保持 RUNNING**，于是**继续占着执行器槽位**（槽位只随终态释放）
——`runningTaskCount` 虚高、影响并发与派发。本告警是这条容量泄漏的唯一监控信号
（warn 日志会随轮转消失）。

为什么是 `increase > 0` 而不是看绝对值：计数器只在**新写入**一条 deferral 证据时
+1（同一 `reason`+`successor` 的重复拒绝被 `recoveryHistory @> …` 去重），所以
增长 = 这一小时**新出现**了被挡住的僵尸行；稳定的存量积压不会持续触发。

处置：

1. 查证据：`SELECT "executionId","attempt","recoveryHistory" FROM
   execution_finalizations WHERE "recoveryHistory" @> '[{"kind":"finalization_deferred"}]'::jsonb;`
   —— 每条 `finalization_deferred` 条目给出 `reason` 与 `successorExecutionId`。
2. 按 `reason` 分流：
   - `newer_execution_exists` / `task_occupied_by_another_run`：先确认那条**更新的
     执行**是否真的成功（`GET /api/tasks/:id/executions`）。新工作已成功、旧行确实
     无望推进 → 走第 3 步；新工作还在跑 → 等它收敛（旧行会被后续 tick 重新收尾）。
   - `lease_held`：等 30 秒租约自然过期（`STALE_FINALIZATION_LEASE_MS`）后下一 tick
     会重试收尾；若持续 10 分钟以上，查是否有实例僵死在收尾窗口里。
3. **人工收尾**（首选逃生门）：`POST /api/tasks/executions/:id/kill`（或管理台
   「终止」）——它走 `transitionToTerminal` 的另一条调用路径，**不经**本门禁，可立即
   把该行置终态并释放槽位。
4. **临时关闸**（确认是误挡时）：置 `STALE_FINALIZATION_GUARD_ENABLED=false` 重启
   admin-api ——回到「只记录、不门禁」形态。代价是**失去数据丢失保护**：旧快照可能
   重跑并覆盖新成果，仅在确认门禁误伤且已人工核对全部在途执行时使用。
5. 存量巡检（不看告警）：`SELECT count(*) FROM task_executions e JOIN
   execution_finalizations f ON f."executionId" = e."id" WHERE e."status" = 'running'
   AND f."recoveryHistory" @> '[{"kind":"finalization_deferred"}]'::jsonb;`
   —— 周期核对这个数是否在涨（涨 = 有新的容量泄漏）。

### autoflow_sweep_stalled

**触发**：`sum(rate(autoflow_node_heartbeat_sweep_total{outcome!="leader_skipped"}[30m])) == 0 or sum(rate(autoflow_employee_thread_sweep_total{outcome!="leader_skipped"}[30m])) == 0` 持续 30m。

两个 sweep counter 都是「每 tick 每实例恒 +1」的结局计数（R288）：非 leader 实例记 `leader_skipped`，leader 记 `no_candidate` / `offline`（thread 为 `closed`）/ `error` 之一。因此裸 `sum(rate(...)) == 0` 会被 follower 的 +1 顶住，**必须**先排除 `leader_skipped`——排除后求和为 0 才等价于「没有任何实例真的在扫描」。抓取全失联时表达式无样本而非 0，由 `AUTOFLOW_METRICS_TARGET_DOWN` 兜底。

首响：① 看 leader 竞选与 Redis 租约（leader 锁依赖 Redis，伴生 `AUTOFLOW_SCHEDULER_DOWN`）；② 确认两条 sweep 的 cron 入口没被关；③ 查 DB 可达性（扫描要读 online 节点 / active thread）。完整判据见 `config/monitoring/alerts.yml` 同名规则与 `docs/operations.md`「维护 sweep 告警建议」。

### autoflow_sweep_error

**触发**：`sum(increase(autoflow_node_heartbeat_sweep_total{outcome="error"}[15m])) > 0 or sum(increase(autoflow_employee_thread_sweep_total{outcome="error"}[15m])) > 0` 持续 5m。

`error` 是 guardedCron 吞掉的扫描异常：执行/部署主链照常，只是那一轮扫描没做成（日志里原有的 `CRON-GUARD:` warn 同源）。首响：按 `CRON-GUARD:` 过滤 admin-api 日志拿异常栈 → 查 PG 连接与条件 UPDATE 面 → 按 `instance` 定位是哪个实例的 leader 在报错。恢复后该 tick 不补跑，下一 tick 正常即自愈；持续增长按真故障处置。

### autoflow_node_sweep_offline_storm

**触发**：`sum(increase(autoflow_node_heartbeat_sweep_total{outcome="offline"}[1h])) >= 3` 持续 10m。

⚠️ `docs/operations.md` 早期建议的 `rate(...{outcome="offline"}[15m]) > 0.05` 在「每 tick 恒 +1、不是每命中行 +1」口径下**不可达**：node sweep 每 5m 一 tick，理论上限 1/300 ≈ 0.0033/s。因此接线规则改用 1h 窗口的 `increase >= 3`（约 12 轮里 ≥3 轮扫出掉线）——它数的是「有多少轮出现掉线」，与本轮命中多少台节点无关，才是该计数器的正确风暴口径。

首响：① 对照 `autoflow_executors_online` 与 `GET /api/metrics/executors` 的 `lastHeartbeat` / `offlineReason`，判断是真批量离线还是网络抖动；② `NODE_HEARTBEAT_TIMEOUT_MS` 是否被调得过小（默认 180000ms，显式配置下限 30000ms）；③ 若只有单个 `instance` 报 offline，核对实例时钟与 DB 时间源。

### autoflow_orchestration_run_failure_high

**触发**：`sum(increase(autoflow_orchestration_run_terminal_total{status="failed"}[15m])) > 0` 持续 10m。

`autoflow_orchestration_run_terminal_total` 在编排 run 收束判定（`writeGraphEndIfComplete`）处计数，`status` 归一为 `succeeded` / `failed` / `cancelled`：全节点 succeeded → succeeded；含 cancelled → cancelled；其余（failed/blocked/escalated/taken_over 等）→ failed。

首响：① 按 runId 查编排轨迹（`orchestration_trace_span` / `agent_run`）定位失败节点与 error_code；② 区分预算触顶（伴 `autoflow_orchestration_node_budget_exceeded_total`）、SLA 超时被升级（伴 `autoflow_orchestration_node_sla_breach_total`）还是工具/下游故障；③ 人工取消应归 cancelled 而非 failed。

### autoflow_orchestration_sla_breach

**触发**：`increase(autoflow_orchestration_node_sla_breach_total[15m]) > 0` 持续 5m。

`autoflow_orchestration_node_sla_breach_total` 只在条件写 escalated 赢方 +1（并发输家、已不在 running 走 skipped，不计）；此前 SLA 违约只落 span + warn，告警面无序列。

首响：① 按 nodeRunId 查轨迹看卡在哪个节点/工具调用；② 对照调度与下游 LLM/工具可用性；③ 持续违约说明 SLA 阈值或下游响应时长与负载失配，需人工 takeover/cancel 后复盘。

### autoflow_orchestration_budget_exceeded_spike

**触发**：`increase(autoflow_orchestration_node_budget_exceeded_total[30m]) > 5` 持续 10m。

`autoflow_orchestration_node_budget_exceeded_total` 在会话 `budget_exceeded` 归一映射为节点 failed 的写点（`mapSessionTerminal`）计数；与 agent 级 `autoflow_agent_budget_exceeded_total` 互补，不重复记账。

首响：① 对照 agent 级计数器的 reason（max_steps/max_tokens/wall_clock/max_tool_calls）定位闸门类型；② 查对应会话轨迹是否在重复调用同一工具；③ 确属正常大任务应调预算而非放任触顶（每次触顶都会终止会话）。

### autoflow_orchestration_intervention_spike

**触发**：`sum by (action) (increase(autoflow_orchestration_intervention_total[15m])) > 0` 持续 10m。

`autoflow_orchestration_intervention_total` 记一次人工干预动作，`action` ∈ `pause` / `resume` / `retry` / `reassign` / `takeover` / `cancel`（闭集）。写点在 intervention 服务/控制器（与 S3-2 切片对齐）；本切片只在注册表登记名字与闭集。

首响：① 按 action 看是 takeover（人接管卡住节点）、reassign（重派）还是 cancel（取消）；② 对照同期 SLA 违约/预算触顶/执行器离线告警；③ 干预频次持续偏高说明自动链路与实际负载失配，需要复盘编排策略而非持续人工兜底。

### autoflow_orchestration_escalation_disposition

**触发**：`sum by (action) (increase(autoflow_orchestration_escalation_disposition_total[15m])) > 0` 持续 10m。

`autoflow_orchestration_escalation_disposition_total` 记一条升级被如何处置，`action` 闭集同上；与 intervention_total 互补：后者记一次干预动作，本项记一条升级的结局。写点同样在 intervention 服务/控制器。

首响：① takeover/reassign 集中出现说明自动恢复链路不够用；② cancel 集中出现说明任务/会话应被及时终止而非挂起；③ 对照 escalation 记录与审计日志确认处置留痕完整。

### autoflow_health_component_unhealthy

**触发**：`autoflow_health_component_status == 2` 持续 5m。

`autoflow_health_component_status{component}` 把 8 个健康组件状态序数编码：0=healthy、1=degraded、2=unhealthy；`component` ∈ `database` / `redis` / `queue` / `executors` / `tasks` / `scheduler` / `disk` / `memory`，与 `GET /api/health/detailed` 的 components 数组同源。

首响：① database/redis 看 PG/Redis 连通性与连接池；② queue/executors/scheduler 看执行器在线与 worker 在位；③ tasks/disk/memory 看任务积压、磁盘水位与 V8 堆水位；组件详情见 `/api/health/detailed`。

### autoflow_health_component_degraded

**触发**：`autoflow_health_component_status == 1` 持续 10m。

组件 degraded（序数 1）：尚未不可用，但水位/在线比例/积压已偏离健康区间。首响：对照 `/api/health/detailed` 该组件 details；degraded 可能是暂时抖动，持续不下滑到 unhealthy 前先观察，结合水位曲线判断是否需要扩容或清理积压。

### autoflow_task_queue_workers_missing

**触发**：`autoflow_queue_workers{queue="task-queue"} == 0` 持续 5m。

`autoflow_queue_workers{queue}` 为每条 BullMQ 队列当前注册的 worker 数；`task-queue` 是执行派发主链。worker 为 0 时入队的执行只在 Redis 积压、没有执行器接单。注意 `autoflow_queue_up == 0` 时本序列置 0，不要把 Redis 不可读误判成 worker 掉线。

首响：① 执行器进程/桌面端托盘是否存活并回连 admin-api；② 心跳与 token 是否有效；③ Redis 连通性与 workers 集合（对照 AUTOFLOW_QUEUE_UNREADABLE）。

### autoflow_agent_queue_workers_missing

**触发**：`autoflow_queue_workers{queue="agent-jobs"} == 0` 持续 10m。

`agent-jobs` 是 Agent 会话工作负载队列（独立队列避免长会话拖住主链）。worker 为 0 时触发的 Agent 会话入队后无人消费。首响：① Agent processor/worker 进程是否随 admin-api 装配启动；② 该队列共享 Redis 连接是否可读；③ 近期是否改过 Agent 并发上限或处理器注册。

### autoflow_agent_queue_backlog

**触发**：`autoflow_queue_depth{queue="agent-jobs",state="waiting"} > 20` 持续 10m。

`autoflow_queue_depth{queue,state}` 覆盖两条队列；Agent 并发上限固定为 2，积压阈值低于 task-queue。首响：① 对照 worker 数是否为 0（伴 AUTOFLOW_AGENT_QUEUE_WORKERS_MISSING）；② 会话是否卡在等待审批/长 LLM 调用；③ 触发侧是否在批量派发会话。task-queue 积压走 AUTOFLOW_QUEUE_BACKLOG，两条队列分开看。

## 4. 指标字典

业务 series（注册于 `prometheus-metrics.service.ts`；均为 per-process 计数，
进程重启归零；`job`/`instance` label 由 Prometheus 抓取注入，代码不设置）：

| series | 类型 | labels | 语义 |
| --- | --- | --- | --- |
| `autoflow_http_requests_total` | counter | `method\|route\|status_class` | 控制面 HTTP 请求总量（`route` 为 Express 路由模板，未匹配折为 `unmatched`；`status_class` 为 `2xx` / `3xx` / `4xx` / `5xx` / `5xx-temporary` / `other`，503 独立归 `5xx-temporary`；SSE 长连接不入账） |
| `autoflow_http_request_duration_ms_{bucket,sum,count}` | counter/hist | `method\|route\|status_class`（`_bucket` 另含 `le`） | 控制面 HTTP 请求耗时手写累积直方图三序列（`_bucket` / `_sum` / `_count`，桶上界 5/10/25/50/100/250/500/1000/2500/5000/+Inf ms）；SSE 长流排除，P99 告警见 §3.6 `http-red` |
| `autoflow_executors_online` / `autoflow_executors_total` | gauge | — | DB `executors` 表中当前在线数与已注册总数；DB 查询失败时保留上一轮值不置 0 |
| `autoflow_agent_tokens_total` | counter | `provider\|model\|direction` | Agent 的 **LLM 令牌消耗**（按 provider/model/方向）。**成本对账的唯一数据源**——告警文案里凡涉及成本，都指向本项（不要用别的计数器推算成本，会差 2~3 个数量级）。`direction` 区分入/出。读法：按 provider+model 求和得总量，乘单价得成本。|
| `autoflow_agent_tool_calls_total` | counter | `tool\|tier\|status` | Agent 的**工具调用**分类。`status` 里 `denied`/`circuit_open` 是**安全信号**（被边界拦下 / 熔断打开）——非 0 说明有会话在被诱导越权或下游过载；`tool` 维度**未知工具名会被钳成 `unknown`**（防止模型自由造工具名撑爆标签基数）。|
| `autoflow_ai_cache_lookup_total` | counter | `result=hit\|miss` | AI 调用的 **prompt cache 命中率**：`hit/miss` 之比即命中率。命中率长期偏低 ⇒ prompt 前缀没复用好（system 段每次变动或未稳定），成本会偏高。|
| `autoflow_ai_analysis_total` | counter | `result=ok\|fail\|skipped` | **失败分析的 AI 产出结局**（ARCH-30）：`ok` = provider 出了分析文本；`fail` = 耗尽重试仍失败（**fail-open**：返回空串原样落库，**主链不受影响**）；`skipped` = provider 未配置（**确定性跳过**，不烧重试预算）。告警 `AUTOFLOW_AI_ANALYSIS_CONTINUOUS_FAIL` = 30 分钟内 `fail ≥ 3` **且** `ok == 0` ⇒ AI 分析**持续失败**（不是偶发）：查 provider 配置/密钥与配额。⚠ 与 `autoflow_agent_budget_exceeded_total` 区分：那是**会话预算**触顶（会话终止），本项是**失败分析**这一条旁路 AI 能力坏了（会话照常收敛，只是分析文本为空）。|
| `autoflow_scheduler_ticks_total` | counter | — | 本进程执行的调度扫描 tick（reload）次数；停增 = 调度停摆 |
| `autoflow_scheduler_tick_duration_ms_total` | counter | — | tick 累计耗时（毫秒）；与 ticks 相除得窗口均值 |
| `autoflow_scheduler_last_tick_duration_ms` | gauge | — | 最近一次 tick 耗时（毫秒），毛刺观测 |
| `autoflow_scheduler_triggers_total` | counter | `result=claimed\|failed` | cron 触发入队结果分类 |
| `autoflow_scheduler_triggers_skipped_total` | counter | `reason=lock_held\|db_claim\|inactive\|block_strategy` | 触发被跳过原因（多实例去重锁 / DB claim 窗口 / 任务非 ACTIVE / 阻塞策略） |
| `autoflow_scheduler_dependency_triggers_total` | counter | `result=claimed\|skipped` | 依赖扇出触发：claim 赢家 / 短窗去重跳过 |
| `autoflow_scheduler_cron_slots_missed_total` | counter | — | node-cron 报 `execution:missed` 的次数；**任何增长都代表一个计划落点被丢弃**（第 6 轮审计补导出） |
| `autoflow_scheduler_misfires_skipped_dependencies_total` | counter | — | misfire 补偿因依赖未满足而跳过的次数 |
| `autoflow_sweep_timeout_action_total` | counter | `action=notify_only\|kill\|kill_retry\|default\|unknown` | stale sweep **超时桶**按 `tasks.timeoutAction` 分流的行数（correctness #4，2026-12-02）。`notify_only` = 刻意不 kill 不重排；`unknown` = 任务上写了脏值，**kill 但不重排**（需修配置）；`kill`/`kill_retry`/`default` 为常态档（kill + 预算重排）。告警建议：`increase(autoflow_sweep_timeout_action_total{action="unknown"}[1h]) > 0` ⇒ 有任务配置了非法 timeoutAction；`notify_only` 持续增长属预期（策略选择），配 `sum by (action)` 看分布即可。⚠ 与 `autoflow_execution_callback_auth_total` 无关：本项是**超时回收策略**分布，不是鉴权结果。|
| `autoflow_queue_depth` | gauge | `queue=task-queue\|agent-jobs` × `state=waiting\|active\|delayed\|failed\|completed` | BullMQ 各队列各状态 job 数；Redis 不可读时对应序列置 0 |
| `autoflow_queue_workers` | gauge | `queue=task-queue\|agent-jobs` | 每条队列当前注册的 BullMQ worker 数；0 = 该队列没有消费者，积压不会被拾取 |
| `autoflow_queue_up` | gauge | — | 1=BullMQ 计数可从 Redis 读取；0=Redis 不可读 |
| `autoflow_execution_callback_auth_total` | counter | `result=ok\|v1_expired\|v1_binding_mismatch\|v1_bad_signature\|legacy_shared_invalid\|missing_token\|bad_address` | `POST /executions/callback` 认证结果七分类（第九轮 N32）；七个 series 恒在、未计数时为 0 |

### 4.1 运行时计数器与 gauge（可观测性补齐轮 + BUG-05 补录）

> 本节补录字典缺口的 4 个 runtime counter（埋点在 TaskService /
> NotificationService，经 runtime-metrics-entry 模块级注册表交接）与 BUG-05
> 新增的 2 个 runtime gauge。声明处：`runtime-metrics.ts`（RUNTIME_COUNTERS /
> RUNTIME_GAUGES），渲染处：`prometheus-metrics.service.ts`。

| series | 类型 | labels | 语义 |
| --- | --- | --- | --- |
| `autoflow_execution_result_total` | counter | `status=success\|failed\|timeout\|killed\|cancelled` | 回调终态唯一赢家 UPDATE 命中后的执行结果分类。**取值是小写枚举**（`ExecutionStatus`，登记在 `RUNTIME_EXECUTION_RESULT_LABELS`）：看板/告警的 label filter 必须逐字小写，写 `status="SUCCESS"` 会匹配空集（OBS3-01） |
| `autoflow_sse_streams_rejected_total` | counter | — | SSE 日志流因 per-execution / global 并发上限被拒次数（TASK-008） |
| `autoflow_notification_delivery_total` | counter | `channel=email\|slack\|dingtalk\|wecom\|webhook` × `result=success\|failure\|blocked\|skipped` | 通知扇出投递结果（R33-A1 起四值：`success` = 真的投出；`failure` = 传输/API 故障，含渠道自报 `failed` 与 promise rejected；`blocked` = 被 SSRF 策略拦截；`skipped` = 渠道未配置、零次尝试。四值均在 `RUNTIME_NOTIFICATION_RESULTS` 登记并铺 0 值基线，否则新值在首次命中前是「无数据」而非 0，告警会漏） |
| `autoflow_notification_silenced_total` | counter | `level=error\|warning\|info` | 告警**被静默规则吞掉**的次数（R284）。⚠️ 这是**扇出之前**的事件：零渠道、零次尝试 ⇒ 不能并入 `delivery_total` 的 `skipped`（渠道未配置）或 `failure`（传输故障），否则会伪造事实。该计数器**刻意不登记 `critical`**——7 个静默写点都没有以 CRITICAL 调用，登记它只会造出一条永远为 0 的假序列。配套审计 `notification.silenced` 记录命中的规则（含 `endTime:null` = 无 `durationMinutes`、永久生效）。 |
| `autoflow_callback_business_total` | counter | `result=accepted\|duplicate\|not_found\|address_mismatch\|address_mismatch_missing_address\|error` | 回调业务结果分类（终态重复/地址不符等） |
| `autoflow_scheduler_trigger_latency_ms_{bucket,sum,count}` | counter/hist | `_bucket` 含 `le=10\|50\|100\|250\|500\|1000\|2500\|5000\|+Inf` | 定时触发（fixed_rate/cron）fire→入队延迟手写直方图三序列（`_bucket` / `_sum` / `_count`）；与 `scheduler-metrics.service.ts` 的 `TRIGGER_LATENCY_BUCKETS_MS` 逐字对齐 |
| `autoflow_sse_streams_active` | gauge | — | 本进程当前持有的 SSE 日志流连接数（占用/释放两点同步写）；多实例容量 = Σ(instance) |
| `autoflow_sse_streams_limit` | gauge | — | 本实例全局 SSE 日志流并发上限（`SSE_MAX_STREAMS_GLOBAL`，默认 64）；占用率 = active/limit |
| `autoflow_metrics_streams_active` | gauge | — | 本进程当前持有的 Dashboard 汇总流（`GET /api/metrics/stream`）活跃连接数，与日志流分开计数 |
| `autoflow_metrics_streams_limit` | gauge | — | 本实例汇总流全局并发上限（`METRICS_STREAM_MAX_GLOBAL`）；占用率 = active/limit |
| `autoflow_task_log_cross_subject_read_total` | counter | `outcome=compat_allowed\|owner_denied` | 跨主体读取任务执行日志计数：`compat_allowed` = `TASK_LOG_READ_SCOPE=compat` 放行的跨主体读取（用于切 `owner` 前评估影响面）；`owner_denied` = `owner` 档 403 拒绝（DB 查角色失败 503 不计入） |
| `autoflow_task_log_read_scope_sunset_expired` | gauge | — | `1` = `TASK_LOG_READ_SCOPE=compat` 且已超过 `TASK_LOG_READ_SCOPE_SUNSET` 截止时间（启动日志同步打 `logger.error`）；`0` = 未配/未到期/已切 `owner` |
| `autoflow_metrics_render_error_total` | counter | `query=executor_disk\|executor_fleet` | 指标**渲染期取数失败**次数（OBS3-05）：`/api/metrics` 每次抓取时 `renderExecutorDiskWaterLevel` 的 `find()` / `renderExecutorFleetGauges` 的 `count()` 抛错就 +1，该轮对应 gauge 保留上一轮值（`autoflow_executor_disk_usage_percent` / `autoflow_executors_online\|_total`）。`query` 取值是固定枚举（`RUNTIME_METRICS_RENDER_QUERIES`），每条渲染路径一个值、均铺 0 值基线——**恒为 0 才是健康态**；`increase(autoflow_metrics_render_error_total[10m]) > 0` 表示这段时间内抓取面上有陈旧水位，配合日志 `Metrics render-time query failed: query=<…>`（同一 query 每分钟最多 1 条 warn，逐次事实只在这里的计数里）判断是「DB 短抖」还是「DB 长时间不可查」。池水位不在此列：池句柄不可读由 `autoflow_db_pool_max_connections == 0` 表达，取数路径不抛错（见 §4.2）。 |
| `autoflow_agent_approval_status_read_failed_total` | counter | — | 重建重放上下文时**审批单状态读失败**的次数（静默降级轮）：`loadApprovalStatuses` 的 `listForSession` 抛错就 +1，同一个 catch 里同时落一条 warn（`session=… pending=… cause=…`）。fail-open 方向不变（读不到绝不放行未批准的调用），但重放文案从「仍在等待审批（批准后会恢复）」改成「审批状态读不到」（**不**承诺恢复）；本计数器就是「这次会话被展示了猜测而非事实」的唯一可查询信号。**无标签**（唯一写点一个 catch，可拆维度只有无界错误文本）。**服务未装配不计数**（部署形态，不是故障）。语义与处置见 §3.6 `autoflow_agent_approval_status_read_failed_total`。 |
| `autoflow_agent_watch_breaker_check_failed_total` | counter | — | 巡检熔断器**判定读失败**的次数（静默降级轮）：`watchBreakerVerdict` 里 `sessions.list` 抛错就 +1（先计数后 warn，同一 catch ⇒ 计数与 `watch breaker check failed (fail-open, will still schedule)` 同源）。fail-open 方向不变（熔断器坏了不该让巡检停摆）⇒ 返回 `blocked=false`，但那**不是判定结果而是默认值**：闸门失明时每个 cron 周期继续派发注定失败的 `ops_watch` 会话（烧 LLM 额度 + 刷错误会话），而业务指标上与「provider 真病了一小时」同形。**恒 0 = 闸门看得见**；`increase(...[1h]) > 0` = 至少一轮判定是瞎的，此时自动熔断等于不存在，需人工确认 `agent_sessions` 可查并考虑**手工** `agent.trigger.cronEnabled=false` 止损。**无标签**（唯一写点一个 catch，可拆维度只有无界错误文本）；非 leader / cron 关闭 / 总开关关闭在判定前直接返回，不计数。语义与处置见 §3.6 同名小节。 |
| `autoflow_agent_event_trigger_failed_total` | counter | `stage=session_create\|enqueue` | 聚合事件**过阈值后没能起成 Agent 会话**的次数（静默降级轮）：`handleEvent` 的 catch 里 +1（先计数后 warn，同源 `Agent event trigger failed (fail-open)`）。与熔断器那条方向相反——不是「多跑一次」而是「**该跑的那轮根本没跑**」，而执行/部署主链与指标面全部正常。`stage` 是**闭集 2 值**（`RUNTIME_AGENT_EVENT_TRIGGER_STAGES`，代码字面量、不取错误文本）：`session_create` = 会话行没建出来（该轮不存在，查写入面 DB/约束）；`enqueue` = 行在、`queue.add` 失败（**永远不会跑**却在列表上像「刚建好」，查队列面 Redis/BullMQ）。两者分诊方向相反，**不得混计**。**未达阈值（ignored/accumulate）与 `agent.trigger.enabled=false` 不计数**（聚合节流与部署形态不是故障）。语义与处置见 §3.6 同名小节。 |
| `autoflow_node_heartbeat_sweep_total` | counter | `outcome=leader_skipped\|no_candidate\|offline\|error`（5 档基线另含 `closed`，该指标不用） | node 心跳维护 sweep（R288，5m leader cron）：**每 tick 每实例恒 +1**（非每命中节点行 +1）。非 leader 记 `leader_skipped`，leader 记 `no_candidate`（0 行）/ `offline`（≥1 台 online 节点被置 offline）/ `error`（guardedCron 吞掉异常）之一。告警见 §3.6 `autoflow_sweep_stalled` / `autoflow_sweep_error` / `autoflow_node_sweep_offline_storm`；**裸 `sum(rate(...)) == 0` 会把 follower 的 +1 算进去**，停摆判据必须先排除 `leader_skipped`。 |
| `autoflow_employee_thread_sweep_total` | counter | `outcome=leader_skipped\|no_candidate\|closed\|error`（5 档基线另含 `offline`，该指标不用） | employee thread 维护 sweep（R288，10m leader cron）：同款「每 tick 每实例恒 +1」口径；leader 的真实结局为 `closed`（≥1 个 active thread 置 closed）/ `no_candidate` / `error`。两指标均铺 `SWEEP_OUTCOME_LABELS` 全部 5 档 0 值基线，首次命中前 series 即稳定。告警见 §3.6 `autoflow_sweep_stalled` / `autoflow_sweep_error`。 |
| `autoflow_stale_finalization_deferred_total` | counter | `reason=newer_execution_exists\|task_occupied_by_another_run\|lease_held\|unknown_guard` | stale sweep 的「不得覆盖更新工作」门禁**拒绝收尾**的次数（S3-C5；`RUNTIME_STALE_FINALIZATION_DEFERRED_REASONS` 登记、四条均铺 0 值基线）：护栏拒绝是正确的（否则会用旧快照重跑覆盖新成果），代价是被拒行**保持 RUNNING 并继续占着执行器槽位**（槽位只随终态释放 ⇒ `runningTaskCount` 虚高）。**只在真的新写入一条 deferral 证据时 +1**（同一 `reason`+`successor` 的重复拒绝被 `recoveryHistory @> …` 去重），因此 `increase(...[1h]) > 0` = 新出现被挡住的僵尸行（容量泄漏起点），稳定存量积压不会持续增长；**恒 0 = 门禁没造成积压**。语义与处置见 §3.6 `autoflow_stale_finalization_deferred` 与 `docs/operations.md`「僵尸执行被门禁挡住」。 |

> 调度延迟消费注记：P99 = `histogram_quantile(0.99, sum by (le, instance) (rate(autoflow_scheduler_trigger_latency_ms_bucket[5m])))`（区间线性插值，落在空桶时取桶上界）；avg = `rate(sum[5m])/clamp_min(rate(count[5m]), 1e-9)`。Grafana row 5（面板 501/502）已按此查询渲染；无样本时 P99 曲线缺席（rate 无增量），属正常态而非断线。

### 4.2 容量水位 Gauge 四件套（OBS-05）

> 目标：把四个容量关键信号统一为"水位"语义（当前用量 / 上限，一眼可读），
> help 文案均内嵌告警建议阈值。运维侧的水位清单 / 告警阈值 / 横向扩容要点见
> `docs/operations.md`「容量规划」一节。落点矩阵：

| 信号 | 状态 | series | 水位读法 |
| --- | --- | --- | --- |
| BullMQ 队列深度 | 已有（本轮 help 升级为水位语义） | `autoflow_queue_depth{state}` | 积压水位 = `waiting`；告警 `waiting > 100` 持续 10m（AUTOFLOW_QUEUE_BACKLOG 已启用） |
| SSE 流槽位 | 已有（BUG-05 落地，本轮 help 升级） | `autoflow_sse_streams_active` / `autoflow_sse_streams_limit` | 占用率 = Σ(active)/Σ(limit)（per-instance 线性叠加）；建议 > 0.8 持续 10m 关注 |
| PG 连接池水位 | **本轮新增** | `autoflow_db_pool_max_connections` / `autoflow_db_pool_active_connections` / `autoflow_db_pool_idle_connections` / `autoflow_db_pool_waiting_requests` | 利用率 = active/max；**建议 active/max > 0.8 持续 5m 告警**；waiting > 0 持续 5m = 饱和（有人在排队等连接），建议告警 |
| executor 磁盘水位 | **本轮新增**（数据源已有：心跳字段） | `autoflow_executor_disk_usage_percent{executor="<address>"}` | 每执行器磁盘百分数（0-100）；**建议 > 90 持续 10m 告警** |

PG 连接池取数路径（已在依赖源码逐层核实，无新增 DI token）：
`Repository<Executor>`（MetricsModule 既有 `forFeature` 注入，与 MetricsService
同模式）→ `manager.connection`（typeorm 0.3.31 `EntityManager.connection`，
即 app.module `TypeOrmModule.forRootAsync` 建立的默认 DataSource）→
`driver.master`（PostgresDriver `connect()` 后挂载的 node-pg Pool）→
`totalCount / idleCount / waitingCount / options.max`（pg Pool 实时字段，
`options.max` 即 PERF-04 `extra.max` = `DB_POOL_SIZE`，默认 20）。
语义：`active = totalCount - idleCount`（已借出连接数）。

PG 池 series 的可读性约定：**`max_connections == 0` 表示池句柄不可读**
（未完成连接 / 非 PG 驱动 / 进程启动早期），此时其余三项一并置 0——
与 `autoflow_queue_up == 0` 同一姿态，利用率告警须以 `max > 0` 为前提。

executor 磁盘 series 的呈现约定（如实，不强造数据）：

- 仅产出**在线**（`Executor.status=online`）且心跳上报了 `diskUsage`
  的执行器（`executor.controller.ts` heartbeat 白名单字段，落
  `executors.diskUsage` 列）；旧版执行器未上报 → **series 缺席而非 0**；
- 每次抓取 reset+set 重建：执行器下线/换址后其 series 随抓取消失
  （Prometheus staleness 收口）；DB 查询失败时保留上一轮值（略陈旧
  好过整组消失），不会让 `/api/metrics` 因该可选项失败而 500；
- 该 series 为 per-executor label（label 值 = 唯一 `address`），执行器
  数量级为个位~十位，cardinality 可控。

### 4.3 编排域可观测（S3-1 / OBS-04 / OBS-02）

> 本节补齐编排域此前为零的业务指标：run 终态、节点 SLA 违约、预算触顶、人工干预/升级处置计数，以及健康组件状态 gauge。声明处 `runtime-metrics.ts`（RUNTIME_COUNTERS / RUNTIME_GAUGES），渲染处 `prometheus-metrics.service.ts`。

| series | 类型 | labels | 语义 |
| --- | --- | --- | --- |
| `autoflow_orchestration_run_terminal_total` | counter | `status=succeeded\|failed\|cancelled` | 编排 run 收束终态计数（归一：全 succeeded → succeeded；含 cancelled → cancelled；其余非成功 → failed）。埋点在 `writeGraphEndIfComplete` 收束判定 |
| `autoflow_orchestration_node_sla_breach_total` | counter | — | 节点 SLA 超时被条件写 escalated 赢方 +1；无标签（唯一写点一个赢方分支，可拆维度只有节点类型，首版不铺标签防无界基数） |
| `autoflow_orchestration_node_budget_exceeded_total` | counter | — | 会话 `budget_exceeded` 归一映射为节点 failed 的次数；与 agent 级 `autoflow_agent_budget_exceeded_total` 互补，不重复记账 |
| `autoflow_orchestration_intervention_total` | counter | `action=pause\|resume\|retry\|reassign\|takeover\|cancel` | 一次人工干预动作计数；写点在 intervention 服务/控制器（与 S3-2 切片对齐），注册表先登记名字与闭集 |
| `autoflow_orchestration_escalation_disposition_total` | counter | `action=pause\|resume\|retry\|reassign\|takeover\|cancel` | 一条升级被人工处置的结局计数；与 intervention_total 互补。写点同上 |
| `autoflow_health_component_status` | gauge | `component=database\|redis\|queue\|executors\|tasks\|scheduler\|disk\|memory` | 健康组件状态序数：0=healthy、1=degraded、2=unhealthy；取数于 `HealthService.computeFullHealth`，与 `/api/health/detailed` components 数组同源 |

进程默认指标（`collectDefaultMetrics`，prom-client ^15.1.3；面板用到以下
名称，已在 `node_modules/prom-client/lib/metrics/` 核对）：

| series | 类型 | 语义 |
| --- | --- | --- |
| `process_cpu_seconds_total` | counter | user+system CPU 累计秒（面板 ×rate×100 得单核 %） |
| `process_cpu_user_seconds_total` / `process_cpu_system_seconds_total` | counter | user / system 分量 |
| `process_resident_memory_bytes` | gauge | RSS |
| `process_virtual_memory_bytes` / `process_heap_bytes` | gauge | 虚拟内存 / 进程堆 |
| `nodejs_heap_size_total_bytes` / `nodejs_heap_size_used_bytes` | gauge | V8 堆容量 / 已用 |
| `nodejs_external_memory_bytes` | gauge | V8 外部内存 |
| `nodejs_eventloop_lag_seconds` | gauge | 事件循环延迟（最近采样）；另有 `_p50/_p90/_p99/_mean/_min/_max/_stddev` 窗口统计 |
| `nodejs_gc_duration_seconds` | histogram | GC 耗时（可按 kind 聚合） |
| `nodejs_active_handles_total` / `nodejs_active_requests_total` | gauge | libuv handles / requests |
| `process_open_fds` / `process_max_fds` | gauge | 文件描述符（Linux） |
| `process_start_time_seconds` / `nodejs_version_info` | gauge/info | 启动时间 / 版本 |

## 5. 验证记录（2026-09-03）

```bash
python3 -c "import json; json.load(open('docs/observability/grafana-dashboard.json'))"   # OK
python3 -c "import yaml; yaml.safe_load(open('docs/observability/alerting-rules.yml'))"  # OK
# promtool：本机未安装，未跑 `promtool check rules`（yml 按官方 rule 语法编写）
```

### 5.1 OBS-05 容量水位轮验证（2026-09-06）

```bash
# dashboard JSON 追加 row 4 + 面板 401~404 后语法校验
node -e "JSON.parse(require('fs').readFileSync('docs/observability/grafana-dashboard.json','utf8'))"  # OK
cd apps/admin-api && npx tsc --noEmit -p tsconfig.json   # exit 0
cd apps/admin-api && npx jest --silent
#   Test Suites: 66 passed, 66 total
#   Tests:       1258 passed, 1258 total（含 OBS-05 新增 7 例：池水位取数/
#   句柄不可读置 0/active 钳 0/磁盘 per-executor 与 stale 收口/查询失败保留
#   旧值/未上报不造 0/where 查询契约）
cd apps/admin-api && npm run lint   # 0 问题
```

新增 series 取数路径已在依赖源码/运行时核实：pg.Pool 的
`totalCount/idleCount/waitingCount` 为实时 number（node 运行时验证），
`options.max` 反映 PERF-04 `extra.max`；typeorm 0.3.31
`EntityManager.connection: DataSource`；PostgresDriver `connect()` 后
`driver.master` 挂载 pg.Pool。

面板 PromQL 中出现的全部 series 名与 label 值均已与附录 A 清单逐一比对，
无对不上的项；不确定的 series 一律未做成面板（见附录 A 备注）。

### 5.2 OBS3-01 / OBS3-06 收口验证（2026-10-29，第三轮审计）

OBS3-01（看板 label 取值大小写）与 OBS3-06（31 条告警 0 条 `runbook_url`）
的落地验证——两处都是「守卫看不见的维度」，所以修完必须同时把守卫补上：

```bash
npm run test:alerts
#   ✓ selftest 全绿（13 个 alerts fixture + 11 个阅读版 fixture …）
#   ✓ config/monitoring/alerts.yml：31 条规则全部通过结构、指标名与
#     runbook_url 守卫（绝对 URL + 锚点存在）
cd apps/admin-api && npx --node-options=--experimental-vm-modules jest src/modules/metrics --silent
#   Test Suites: 9 passed / Tests: 122 passed（含新增 dashboard-label-values.spec.ts 12 例）
cd apps/admin-api && npx --node-options=--experimental-vm-modules jest src/modules/notification --silent
#   Test Suites: 15 passed / Tests: 370 passed（含 extractRunbookUrl 兼容面 7 例）
cd apps/admin-api && npm run typecheck:specs   # exit 0
```

反证（两条都实测过、随后还原）：

- 把面板 702 的 `status="success"` 改回 `status="SUCCESS"` →
  `dashboard-label-values.spec.ts` 红，报错逐字给出
  `docs/observability/grafana-dashboard.json:702: … 合法取值只有 [success, failed, timeout, killed, cancelled]`；
- 把一条 `runbook_url` 改成相对路径 → `npm run test:alerts` 红（「必须是
  http(s) 绝对 URL」）；把锚点写错 → 红（「锚点 … 不存在（死链 = 值班人点进去
  看不到处置口径）」）。

---

## 6. 日志与追踪（R34 F3 / F4 / F8）

### 6.1 请求 traceId 进 JSON 日志（F4）

`TraceIdMiddleware` 仍按原语义取入站 `X-Trace-Id`（没有则生成 UUID）写 `req.traceId`
并回显响应头；R34 起同时把它放进请求级 AsyncLocalStorage。请求异步链内由
`TracingConsoleLogger` 输出的 Nest JSON 日志顶层会多一个 `traceId` 字段；
**没有请求上下文时不出现该键**，其余字段（`level` / `pid` / `timestamp` / `message`
/ `context` / `stack` / `params`）与 Nest 默认 JSON logger 一致。`TraceIdMiddleware`
的生成/回显行为不变，OTEL 关闭时这套请求关联照常生效。

> 该 `traceId` 是**请求关联 id**（`X-Trace-Id`，UUID 或入站值），不是 W3C
> traceparent 的 32-hex traceId；W3C 标识仍只在 `[trace] start/end` span 日志的
> `trace=` 字段与 OTel 导出里。两者不要混用。

### 6.2 进程内 span 父子与可选 OTLP 外发（F3a / F3b）

- `OTEL_ENABLED=false`（默认）：`TracingService` 全方法短路——不产 span、不写
  AsyncLocalStorage、不生成 traceparent、不加载 OTel SDK（零行为变化）。
- `OTEL_ENABLED=true` 且**未配** `OTEL_EXPORTER_OTLP_ENDPOINT`：保持原有进程内
  `[trace] start/end` 日志，不加载 SDK、不发起任何出站。
- `OTEL_ENABLED=true` 且配了 `OTEL_EXPORTER_OTLP_ENDPOINT`（collector 基址，如
  `http://collector:4318`，自动补 `/v1/traces`；也可给完整 URL）：首次 `startSpan`
  懒加载 OTel SDK，span 经 OTLP/HTTP（BatchSpanProcessor）异步外发；Nest
  `OnModuleDestroy` 先 forceFlush 再 shutdown。初始化/映射失败只 warn 并降级为仅日志。
- 父子关系：`startSpan` 用每实例 `AsyncLocalStorage` 栈取当前 span；**同 traceId**
  的嵌套 span `parentSpanId === 外层 spanId`，独立/顶层 span 为 `null`，不同
  traceId 不会错挂。`end` 幂等且只在仍是栈顶时恢复上一层。`enterWith` 作用于
  当前异步执行上下文——同一同步上下文里连续 start 会成父子链，并发兄弟应在各自
  异步分支里 start。
- 采样：`OTEL_TRACES_SAMPLER` 支持 `always_on` / `always_off` / `traceidratio` /
  `parentbased_always_on`（默认）/ `parentbased_always_off` /
  `parentbased_traceidratio`，比例由 `OTEL_TRACES_SAMPLER_ARG`（0~1）给出。
  根 span 沿用任务 traceId（不是 SDK 随机 traceId），嵌套用外层 spanId 作
  parentSpanContext。`traceidratio` 系按 traceId 确定性决策（同一 traceId 在
  不同进程/重启后结论一致）；未知 sampler 名**不阻断启动**——告警一次（文案
  不含原值）后回落 `parentbased_always_on`。
- OTLP 生产化（R35 platform-otlp-options，默认不配 = 与 R34 一致）：
  - `OTEL_EXPORTER_OTLP_HEADERS`：W3C 形态 `key=value,key2=value2`，值可
    percent-encode（空格写 `%20`），用于 collector 认证/租户标识。**值是
    秘密**：只透传给 exporter，绝不进日志/错误/健康输出；本服务的 OTel
    告警统一经 `redactSensitiveValues` 抹掉 header 值。非法 header name
    （会让 Node 抛 `ERR_INVALID_HTTP_TOKEN`）与解码失败条目会被丢弃。
  - `OTEL_EXPORTER_OTLP_COMPRESSION`：`none` / `gzip`（默认 none）。未知值
    不阻断启动：告警一句（不含原值）后不传，由 exporter 按 none 处理。
  - `OTEL_EXPORTER_OTLP_TIMEOUT_MS`：单次导出超时（毫秒；缺省用 SDK 默认
    10000，非法/≤0 忽略）。
  - `OTEL_SHUTDOWN_TIMEOUT_MS`：`OnModuleDestroy` 的 forceFlush / shutdown
    **各自**上限（默认 5000ms）。sdk 的 `forceFlush` 自带 timer；`shutdown`
    由本进程 `Promise.race` 加超时，超时 reject 被 catch + warn，停机有界。
    超时后底层导出请求可能仍在后台直到 exporter 自身 timeout。
  - TLS/mTLS（R36 platform-otlp-tls，仅 `https://` endpoint 生效；三项全不设 =
    与 R35 一致，不传 `httpAgentOptions`，走 Node 默认 CA）：
    - `OTEL_EXPORTER_OTLP_CERTIFICATE`：自定义 CA 文件（PEM，UTF-8）→
      https.Agent `ca`；不设 = 系统默认 CA。
    - `OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE` / `OTEL_EXPORTER_OTLP_CLIENT_KEY`：
      mTLS 客户端证书/私钥文件（PEM，UTF-8）→ `cert`/`key`，**必须成对**；
      只配其一 → 告警并忽略两者，不启用半套 mTLS。
    - 只在配置了对应路径时读文件；文件不存在/读失败/为空/不是有效 PEM 或
      证书私钥不匹配 → 明确告警（只含 env 名/路径/errno，**绝不含文件内容/
      私钥**）并**不把坏材料传给 agent**，继续默认 TLS 校验（fail-safe，不阻断
      启动）。**无 `rejectUnauthorized=false` 跳过开关**。
    - 只支持这三个 OTel 标准通用变量（无别名）；`OTEL_EXPORTER_OTLP_TRACES_*`
      signal-specific 变量不在本服务契约内。配了证书但 endpoint 是 `http://`
      会告警且不生效。
  - 边界：仅 OTLP/HTTP（无 gRPC）；TLS 仅用于 `https://` endpoint；
    异常退出（SIGKILL）可能丢失 BatchSpanProcessor 队列中未 flush 的 span。

```dotenv
OTEL_ENABLED=true
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
OTEL_TRACES_SAMPLER=parentbased_traceidratio
OTEL_TRACES_SAMPLER_ARG=0.1
# 认证/租户 header（占位；真实 token 绝不提交，也绝不打印）
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20<token>,X-Tenant-Id=<tenant>
OTEL_EXPORTER_OTLP_COMPRESSION=gzip
OTEL_EXPORTER_OTLP_TIMEOUT_MS=10000
OTEL_SHUTDOWN_TIMEOUT_MS=5000
# 可选 TLS/mTLS（仅 https:// endpoint；示例路径，证书绝不提交/打印）
# OTEL_EXPORTER_OTLP_CERTIFICATE=/etc/ssl/otel/ca.crt
# OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE=/etc/ssl/otel/client.crt
# OTEL_EXPORTER_OTLP_CLIENT_KEY=/etc/ssl/otel/client.key
```

### 6.3 执行器结构化日志与 Promtail（F8）

compose 的 executor-node / executor-python 两个服务默认注入
`LOG_FORMAT: ${LOG_FORMAT:-json}`；裸机/桌面端未设置时仍保持原文本默认：

- **executor-node**：winston 单行 JSON，字段 `timestamp` / `level` / `message`；
  执行链内（AsyncLocalStorage 有 trace）带 `traceId`，错误带 `stack`。
- **executor-python**：单行 JSON，字段 `timestamp` / `level`（大写，如 `INFO`、
  `WARNING`）/ `logger` / `message`；异常附 `exc_info`。
- 需要旧文本格式时显式设 `LOG_FORMAT=text`。

`config/monitoring/promtail.yml` 的 docker scrape job 只对容器名匹配
`.*executor-(node|python).*` 的日志启用 JSON pipeline（promtail 3.0.0 的 json stage
需显式 `expressions`，不能写 `json: {}`）：`level` 经 template 小写归一
（`WARNING` 折成 `warn`）后提为低基数 Loki label；**`traceId` 不进 label**（高基数），
查询时从原始 JSON 行提取：

```logql
{container=~".*executor-node.*"} | json | traceId="<traceId>"
```

非 JSON 行原样保留（`drop_malformed` 默认 false），其 `level` 不作为可靠过滤条件。
离线配置断言：`node scripts/platform-logs-config.selftest.mjs`。

---

## 7. 执行器观测与遥测（Node / Python 双端对等）

`executor-node`（`apps/executor-node/src/routes/diagnostics-metrics.ts`、`apps/executor-node/src/routes/runtime-telemetry.ts`、`apps/executor-node/src/routes/maintenance-ops.ts`、`apps/executor-node/src/routes/egress-sandbox-probe.ts`）与 `executor-python`（`apps/executor-python/routers/diagnostics_metrics.py`、`apps/executor-python/routers/runtime_telemetry.py`、`apps/executor-python/routers/maintenance_ops.py`、`apps/executor-python/routers/egress_sandbox_probe.py`）提供对等的 Prometheus 指标与 Day-2 诊断端点。

### 7.1 `GET /metrics` 鉴权与 `acf_executor_*` 指标清单

执行器指标前缀固定为 **`acf_executor_*`**（与控制面 `autoflow_*` 分离，Prometheus text exposition 0.0.4，`Cache-Control: no-store`）。

- **鉴权姿态（默认 fail-closed）**：`EXECUTOR_METRICS_AUTH` 默认 `required`（Node 端仅把 `none` / `off` / `false` / `0` / `disabled` 识别为放开，其余任意值一律按 `required` 强鉴权）：
  - `required`（默认）：双端共有；命中 `EXECUTOR_METRICS_TOKEN`（恒时比较）或执行器常规认证令牌放行；
  - `token`：仅 Python 端支持，仅接受 `EXECUTOR_METRICS_TOKEN`（未配时返回 503）；
  - `executor_token`：仅 Python 端支持，仅接受执行器常规认证令牌；
  - `none`（仅限隔离集群内网显式放开免认证抓取）。
- **最小权限边界**：`EXECUTOR_METRICS_TOKEN` **严格限定仅授予 `GET /metrics`**，不可访问 `/api/diagnostics`、`/api/drain` 等任意运维端点。

| 指标名 | 类型 | 标签 | 适用端 | 语义 |
| --- | --- | --- | --- | --- |
| `acf_executor_up` | gauge | `runtime="node"\|"python"` | 双端共有 | 执行器进程存活标志（`1` = up） |
| `acf_executor_draining` | gauge | `runtime` | 双端共有 | 是否处于排空状态（`1` = 拒绝新单、等待在途完成；`0` = 正常接单） |
| `acf_executor_active_jobs` | gauge | `runtime` | 双端共有 | 当前正在执行的任务数 |
| `acf_executor_jobs_total` | counter | `runtime`, `status="succeeded"\|"failed"\|"cancelled"`（Node；Python 另含 `timeout`） | 双端共有 | 本进程累计完成任务数（按终态分桶） |
| `acf_executor_process_uptime_seconds` | gauge | `runtime` | 双端共有 | 进程运行时长（秒） |
| `acf_executor_memory_rss_bytes` | gauge | `runtime` | 双端共有 | 进程常驻集内存 RSS（字节） |
| `acf_executor_heap_used_bytes` | gauge | `runtime="node"` | Node 独有 | V8 堆已用内存（字节） |
| `acf_executor_event_loop_lag_ms` | gauge | `runtime="node"` | Node 独有 | Node.js 事件循环瞬时延迟（毫秒） |
| `acf_executor_cpu_user_seconds_total` | counter | `runtime="node"` | Node 独有 | 进程累计用户态 CPU 时间（秒） |
| `acf_executor_cpu_system_seconds_total` | counter | `runtime="node"` | Node 独有 | 进程累计内核态 CPU 时间（秒） |
| `acf_executor_admin_failovers_total` | counter | `runtime="python"` | Python 独有 | 控制面主备 URL 自动切换累计次数 |

### 7.2 执行器 Day-2 诊断、遥测与运维端点

下列端点双端路由与返回包结构对等，全部要求执行器认证令牌并返回 `Cache-Control: no-store`：

| 端点 | 方法 | 用途 |
| --- | --- | --- |
| `/api/diagnostics` | `GET` | 运行态预检快照：版本、协议号（最新 v9）、PID、运行时长、排空状态、活跃任务数、当前 Admin API 来源、工作目录可写性与沙箱/内存状态 |
| `/api/telemetry/runtime` | `GET` | 运行时遥测（内存、事件循环/负载、工作目录磁盘余量及 `EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES` 保护水位） |
| `/api/drain` | `POST` | 进入优雅排空模式，拒绝新任务并按有界超时等待在途任务收尾（配合滚动升级） |
| `/api/config/effective` | `GET` | 输出脱敏后的生效配置清单及每项来源（`env` / `default`），不含明文密钥 |
| `/api/gc-workdir` | `POST` | 有界工作目录垃圾回收：默认 `dryRun=true` 仅预览待清理项；保护基础设施目录、拒绝符号链接化工作根目录且不跟随符号链接 |
| `/api/probe-egress` | `POST` | 出站连通性与策略探针：验证目标 URL、`EXECUTOR_EGRESS_ALLOW_HOSTS` 与企业代理配置，内置 DNS Pinning 防重绑定且零回显凭据 |
| `/api/sandbox/self-test` | `POST` | 非破坏性沙箱自检：验证 `bwrap` 二进制、`--tmpfs /tmp` → `--tmpfs <workDirRoot>` → `--bind` 顺序不变量、工作目录非符号链接与敏感环境变量清理 |

---

## 8. 控制面运行态观测与 GenAI OTel

除 Prometheus 指标与 Loki 日志外，控制面内置以下运行态观测与自诊断接口（除标明外均为 ADMIN-only JWT）：

| 能力域 | 端点 | 核心说明 |
| --- | --- | --- |
| **GenAI 语义追踪** | `GET /api/metrics/genai-traces`、`GET /api/metrics/genai-traces/:traceId`、`GET /api/metrics/genai-traces/config`、`POST /api/metrics/genai-traces/export-otlp` | 按 OpenTelemetry `gen_ai.*` 语义约定记录并查询模型调用瀑布图，支持导出脱敏 OTLP/JSON 追踪包 |
| **会话火焰图剖析（Session Profiler）** | `/api/agent/session-profiler/*` | 分析单条 Agent 会话在 LLM 推理、工具执行、审批等待等阶段的耗时分布并支持导出火焰图数据 |
| **配置漂移检查（Config Drift）** | `/api/health/config-drift*` | 对比声明配置、运行期生效配置与安全基线，识别未对齐项与潜在风险 |
| **脱敏诊断包（Diagnostic Bundle）** | `/api/health/diagnostic-bundle*` | 一键打包控制面 doctor 报告、配置形状、队列/执行器快照与 Provider/MCP 健康度；经 `DiagnosticAliasRedactor` 别名脱敏、附带 `bundleSha256` 校验并写 `health.diagnostic_bundle.export` 审计 |
| **三泳道流量隔离（Traffic Lanes）** | `/api/runtime-ops/traffic-lanes*` | 将请求划分为 `control` / `interactive` / `background_data` 三条隔离泳道，提供各泳道并发配额、在途请求观测与过载准入控制 |
| **运行态运维（Runtime Ops）** | `GET /api/runtime-ops/event-loop`、`POST /api/runtime-ops/event-loop/reset`、`GET /api/runtime-ops/storage-footprint`、`POST /api/runtime-ops/storage-cleanup` | 基于 `perf_hooks.monitorEventLoopDelay` 实时监控事件循环 P50/P95/P99/Max 与 >250ms 卡顿次数；只读有界扫描临时/缓存目录占用并支持默认 dry-run 选择性清理 |
| **执行器集群容量健康** | `GET /api/executors/capacity/health` | 只读聚合在线/离线/心跳老化节点、单播+广播并发槽位水位（`runningTaskCount + broadcastReservedCount`），识别 SPOF 高危绑定任务并推荐低负载再均衡目标节点 |

---

## 附录 A：series 核对清单（dashboard/告警 ↔ 源码）

核对方法：

```bash
grep -rn 'name: "autoflow' apps/admin-api/src/modules/metrics/prometheus-metrics.service.ts
grep -rn 'EXECUTION_CALLBACK_AUTH_RESULTS' apps/admin-api/src/modules/task/execution-callback-metrics.service.ts
grep -rn 'QUEUE_STATES' apps/admin-api/src/modules/metrics/prometheus-metrics.service.ts
```

| # | series（逐字） | label 取值（逐字） | 源码位置 | 面板/规则引用 | 结论 |
| --- | --- | --- | --- | --- | --- |
| 1 | `autoflow_scheduler_ticks_total` | — | prometheus-metrics.service.ts L72 | 101、102、SCHEDULER_DOWN | ✅ |
| 2 | `autoflow_scheduler_tick_duration_ms_total` | — | 同上 L77 | 102 | ✅ |
| 3 | `autoflow_scheduler_last_tick_duration_ms` | — | 同上 L82 | 102 | ✅ |
| 4 | `autoflow_scheduler_triggers_total` | `claimed`/`failed`（L162-163） | 同上 L87 | 未单独成板（信息量低，见备注①） | ✅ |
| 5 | `autoflow_scheduler_triggers_skipped_total` | `lock_held`/`db_claim`/`inactive`/`block_strategy`（L166-175） | 同上 L93 | 103 | ✅ |
| 6 | `autoflow_scheduler_dependency_triggers_total` | `claimed`/`skipped`（L181-185） | 同上 L99 | 未单独成板（备注①） | ✅ |
| 7 | `autoflow_queue_depth` | `waiting`/`active`/`delayed`/`failed`/`completed`（L12-18 QUEUE_STATES） | 同上 L110 | 104、QUEUE_BACKLOG | ✅ |
| 8 | `autoflow_queue_up` | — | 同上 L105 | 105、SCHEDULER_DOWN、TARGET_DOWN、$instance 变量 | ✅ |
| 9 | `autoflow_execution_callback_auth_total` | `ok`/`v1_expired`/`v1_binding_mismatch`/`v1_bad_signature`/`legacy_shared_invalid`/`missing_token`/`bad_address`（execution-callback-metrics.service.ts L25-40） | prometheus-metrics.service.ts L118 | 201、202、203、三条 AUTH 告警 | ✅ |
| 10 | `process_cpu_seconds_total` 等默认指标 | — | prom-client ^15.1.3 `lib/metrics/`（processCpuTotal.js 等） | 301、302、303 | ✅ |
| 11 | `autoflow_sse_streams_active` / `autoflow_sse_streams_limit` | — | runtime-metrics.ts `RUNTIME_GAUGES`（渲染于 prometheus-metrics.service.ts） | 404 | ✅ |
| 12 | `autoflow_db_pool_max_connections` / `autoflow_db_pool_active_connections` / `autoflow_db_pool_idle_connections` / `autoflow_db_pool_waiting_requests` | — | prometheus-metrics.service.ts（OBS-05，取数路径见 4.2） | 401、402 | ✅ |
| 14 | `autoflow_scheduler_cron_slots_missed_total` | — | prometheus-metrics.service.ts（第 6 轮审计补导出） | SCHEDULER_SLOT_MISSED | ✅ |
| 15 | `autoflow_scheduler_misfires_skipped_dependencies_total` | — | prometheus-metrics.service.ts（同批） | 未单独成板（备注①） | ✅ |
| 13 | `autoflow_executor_disk_usage_percent` | `executor=<address>`（动态集合：在线且上报 diskUsage 的执行器，见 4.2 呈现约定） | prometheus-metrics.service.ts（OBS-05） | 403 | ✅ |
| 14 | `autoflow_scheduler_trigger_latency_ms_bucket` | `le=10/50/100/250/500/1000/2500/5000/+Inf`（prometheus-metrics.service.ts L219-224 与 TRIGGER_LATENCY_BUCKETS_MS 逐字对齐） | 同上 L219-360（渲染）← scheduler-metrics.service.ts L48-50（桶定义） | 501、502（CORE-06 row 5） | ✅ |
| 15 | `autoflow_scheduler_trigger_latency_ms_sum` / `_count` | — | 同上 L225-233 / L357-360 | 501（avg = rate(sum)/rate(count)） | ✅ |
| — | 执行器在线 series | — | 全库 grep `autoflow_` 仍无在线状态 series（OBS-05 的 disk series 是心跳上报的磁盘水位数值，**不是**在线状态） | EXECUTOR_OFFLINE 注释预留 | ✅（按任务要求注释说明） |

备注：

- ① `triggers_total` / `dependency_triggers_total` 与 skipped 面板信息重叠且
  无独立排障价值，本轮未做面板（series 本身核对无误，随时可加）。
- ② tick 耗时 p95：源码只有 counter（累计）+ gauge（最近一次），**无
  histogram bucket**，任何 p95 表达式都不可实现；面板 102 以「窗口均值 +
  last tick」如实替代并标注。
- ③ `docs/api-reference.md` L302 的 series 清单与第十轮源码一致；**OBS-05
  新增的 5 个 series（4.2 节）尚未回补该文件**（本轮改动范围限定
  docs/observability/，回补待办）。
- ④ CORE-06 lastTriggerLatencyMs：scheduler-metrics snapshot 里有，但未导出 prom series（prometheus-metrics.service.ts 无对应 Gauge 声明）——遵守「不确定的 series 不做面板」纪律，row 5 未设「最近一次延迟」stat，P99 瞬时值（区间累计）代替。
- ⑤ 端点路径：`main.ts` `setGlobalPrefix("api")` + `@Controller("metrics")`
  → `/api/metrics`；默认端口 3105（`main.ts` L319）。
