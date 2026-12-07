# config 模块 — 系统配置与配置历史

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-07 · 对应代码: apps/admin-api/src/modules/config

## 职责

运行期**数据库态**键值配置（区别于 `.env` 静态配置）：键值 CRUD、批量写入、值类型校验、密文掩码、变更历史（config_history）、审计留痕（audit_logs）与回滚。典型键如 `executor.sharedToken`（执行器共享 token）。模块导出名是 `SystemConfigModule`。

## 目录结构与关键文件

```text
modules/config/
├── config.module.ts          装配；export SystemConfigService
├── config.controller.ts      @Controller("config")（类级 @ApiTags("System Config")）
├── config.service.ts         SystemConfigService：findAll/findOne/upsert/remove/
│                             batchUpsert/getHistory/rollback/validateConfig/getByPrefix/getByTag
├── entities/system-config.entity.ts  system_configs 表（key 唯一，value 为 text）
├── entities/config-history.entity.ts config_history 表（action: create/update/delete/rollback）
└── dto/                      upsert-config.dto.ts、config-history-query.dto.ts
```

## 路由（controller 前缀 `config`）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/config` | JWT | 全部条目；支持 `?prefix=`、`?tag=` 过滤；`isSecret` 条目 value 掩码为 `***` |
| GET | `/config/history` | JWT | 变更历史（分页；新旧值掩码：行级 `isSecret` 与 secret 键推断取并集，WIKI-OPT-2） |
| GET | `/config/history/:key` | JWT | 单键历史（同上行级掩码） |
| POST | `/config/history/:id/rollback` | `@Roles(ADMIN)` | 回滚到历史版本（`ParseIntPipe` 校验 id） |
| POST | `/config/executor-shared-token/generate` | `@Roles(ADMIN)` | 生成/轮换 64 hex 执行器共享 token（落库 `executor.sharedToken`，isSecret） |
| GET | `/config/executor-shared-token` | `@Roles(ADMIN)` | 明文返回当前共享 token（唯一明文出口） |
| GET | `/config/:key` | JWT | 单条（secret 掩码） |
| PUT | `/config` | `@Roles(ADMIN)` | upsert 单条 |
| POST | `/config/batch` | `@Roles(ADMIN)` | 批量 upsert |
| DELETE | `/config/:key` | `@Roles(ADMIN)` | 删除（先记历史再删） |

注意 controller 内**静态路由（history 系）必须声明在动态 `:key` 之前**，否则 `history` 会被当成 key（文件内 NOTE 注释）。

## 关键机制

### upsert 与历史（config.service）

```text
upsert(dto, {userId, username, ipAddress})
  → isSecret 且 value === "***" 且已存在 → 保留库中原值
    （S3：admin-web 回显掩码后保存不能把真值覆盖成 "***"）
  → validateConfig：按 valueType（string/number/boolean/json）校验值合法
  → repo.upsert（conflictPaths: ["key"]，值未变则跳过更新）
  → recordHistory：写 config_history（action=create|update，新旧值 +
    valueType/isSecret 元数据快照 + 操作人 + IP，WIKI-OPT-2）
  → safeAudit：写 audit_logs（config.create|config.update；detail 只元数据，
    不含值/secret 明文；失败只 logger.error、不阻断配置生效）
remove → safeAudit(config.delete) → 记 action=delete 历史（含被删行
  valueType/isSecret）→ repo.remove
rollback(historyId) → 按 action 分派：update/create 恢复旧值；delete 恢复被删条目
  （行已删除时 valueType/isSecret 优先取历史行持久化的元数据，存量 NULL 行
  回退默认 "string"/false，WIKI-OPT-2）；回滚本身再写一条 action=rollback 的
  历史（FEAT-08），并复用 config.update / config.delete 写审计（detail 带
  historyId / viaRollback）
batchUpsert(items) → **单数据库事务**承载整批（每条的配置写入 + 历史写入，
  事务内一律走事务级 manager 仓储），任一项失败整体回滚不留部分写入
  （WIKI-OPT-2；单条 upsert 保持原语义不强制事务）
```

### advisory lock 与连接池容量（`DB_POOL_SIZE` 最小值 2）

`SystemConfigService.withAdvisoryLock(key, run)` 的执行模型是**两条池连接**：

1. `createQueryRunner()` 从 TypeORM 连接池取一条独立连接执行 `pg_advisory_lock`（会话级锁），并在整个回调期间**独占**这条连接；回调收到的 `read` 走同一条持锁连接（绕过缓存与只读副本）。
2. 回调内的**写**（如 AI provider 注册表锁内 `upsert`）走 `SystemConfigService` 自身仓储 ⇒ 需要**再借一条**池连接。

因此 `DB_POOL_SIZE=1` 时 runner 占满唯一连接，锁内写等第二条连接 ⇒ **客户端连接池自锁**：未配置 acquire timeout 时永久挂起；本仓库默认 `extra.connectionTimeoutMillis=5000` 下约 5s 后报 `timeout exceeded when trying to connect`（错误信息指不到根因）。这就是 `DB_POOL_SIZE` 最小值定为 **2** 的理由：`app.module.ts` 的 Joi `DB_POOL_SIZE_SCHEMA`（`.min(2)`）与 `configuration.ts` 的 `resolveDbPoolSize` 在启动期 fail-fast——宁可启动失败并给出可操作错误，也不在运行期挂起。

**并发边界**：每个执行中的 `withAdvisoryLock`（包括在 PG 上等待同一把锁的请求）各占用 1 条持锁连接；锁内写再占 1 条。并发 N 个不同配置键时最坏 ≈ 2N 条连接（同键并发时等待者也各占 1 条，约 N+1 条），池容量应按实际并发留余量——默认 20 是生产余量，**2 只是「单次锁操作」的下限**。当前唯一调用方是 AI provider 注册表（固定键 `ai.providers`），并发保存/删除按同一把锁串行。

### 掩码规则

读面（findAll/findOne）对 `isSecret` 条目统一 `***`；写面靠上面的 sentinel 语义保留真值。历史读面（history 两路由）自 WIKI-OPT-2 起**按行级保密掩码**：历史行持久化的 `isSecret=true`（迁移 `1790000000016`）逐行掩码，与 `getSecretKeys()` 的键级推断取并集——防配置被删除或取消 secret 标记后历史暴露旧机密值；存量旧行（isSecret 为 NULL=元数据不可知）沿用键级推断，行为不回归。

## 与其他模块的关系

- **被广泛依赖（被依赖方）**：`SystemConfigService` 消费方（代码 grep 核实）：
  - `main.ts` + `common/middleware/upload-auth.middleware.ts`：`/uploads` 静态面鉴权（执行器共享 token 校验）
  - `common/utils/verify-executor-token.util.ts`：执行器 token 校验回退
  - [executor.md](executor.md)：executor.controller/service
  - [ai.md](ai.md)（规划中）、artifacts（产物）、executor-package、task/execution-callback.controller
- **与 [audit.md](audit.md) 的关系（R83 起，2026-12-06 核对）**：配置写路径**同时**落两条记录线，二者语义不同、并存：
  - `config_history`：**值级**变更史（新旧值 + valueType/isSecret + 操作人 + IP；每键 50 条、受保留期清理），回答「值从什么变成什么」；
  - `audit_logs`：append-only 操作留痕（`config.create` / `config.update` / `config.delete`；回滚复用 update/delete 并以 `detail.viaRollback` / `historyId` 标记），回答「谁在什么时候动了哪个键」，不可改删。
  - 审计经 `@Optional() AuditService` 注入（`config.service.ts` 的 `safeAudit`）：写失败只 `logger.error` 记录、**不阻断配置生效**（fail-open）；`detail` 只含元数据（`valueType` / `isSecret` / `valueLength` / `previousValueLength` / `maskSentinelResolved`，回滚另带 `historyId` / `viaRollback`），**不含配置值、不含 secret 明文**。审计行 `userId` 为 null（R83 既有口径），操作者身份以 `config_history` 为准。
  - `scripts/check-audit-actions-doc.mjs` 依赖本文件 `action: "<域>.<动作>"` 字面量收集 action 清单；新增写路径必须写字面量、不能三元拼串（否则守卫与 audit.md 清单同时漏记）。
- **与 `.env`/configuration.ts 的分工**：进程引导必需项（DB/JWT/Redis 等）在 `src/config/configuration.ts` + Joi，改它们要重启；本模块是业务运行期可热改的键值。env 变量清单见 [../../06-infra/README.md](../../../06-infra/README.md)（规划中）。其中 `DB_POOL_SIZE` 最小值 2 的理由见「关键机制 · advisory lock 与连接池容量」。

## 常见改动场景

- **新增一个业务配置键**：直接 `PUT /config`（无需改代码）；若代码要消费，注入 `SystemConfigService.findOne("your.key")`；敏感值记得 `isSecret: true`。
- **加值类型**：改 `validateConfig` 的类型分支 + `UpsertConfigDto.valueType` 校验。
- **排查"secret 被改成 \*\*\*"**：新版已防（sentinel 语义），老数据被污染时用 `rollback` 或重新生成（如 `executor.sharedToken` 有专用 generate 端点）。
- **新增静态路由**：必须放在 `@Get(":key")` 之前（NestJS 路由匹配顺序）。

## 近期新增文件（2026-11 ~ 12，本次核对补记）

| 文件 | 行数 | 职责 |
|---|---|---|
| `config-cache-sync.service.ts` | 200 | SystemConfig 读缓存的跨实例失效广播（多副本一致性） |

## 相关文档

- 执行器共享 token 的消费方：[executor.md](executor.md)、[api-keys.md](api-keys.md)
- 配置写路径的 append-only 审计（与 `config_history` 并存的另一条记录线）：[audit.md](audit.md)
- env 配置面：[../../06-infra/README.md](../../../06-infra/README.md)（规划中）

## 已知架构约束与待决事项（2026-12-07 复核）

> **定性先行**：以下 4 项**不是当前代码的缺陷，而是部署拓扑/权限模型的约束**。代码在既定前提下行为正确且已有相应守卫；要改变结论必须改部署形态（UID / 命名空间 / cgroup / 沙箱开关）或由产品裁决取舍，**不是修 bug**。多轮审计反复把它们当「新缺陷」重报，本节是一次性收口：仅报告事实与可执行证据，不改产品代码。

### A1. 共享 executor 的权限边界（同 OS UID + 默认直跑）

- **现状证据**：`docker-compose.yml:454-462` 基础 compose 为 `TASK_SANDBOX: ${TASK_SANDBOX:-}`（默认空 = 容器内直跑），`docker-compose.secure.yml:21` 才显式置 `'bwrap'`；`scripts/check-compose-sandbox.mjs:13-34` 把这两个值钉成守卫，防止基础 compose 被硬编码回 bwrap。`apps/executor-node/src/config.ts:631-693` 的 `ensureWorkDirSafe()` 做 lstat、拒绝符号链接、非 win32 校验 `stats.uid === euid`、组/其他位非零则 chmod 0700（结果在 `validatedWorkDirs` 中缓存）。`apps/executor-python/sandbox.py:49-50` 明确「RLIMIT_NPROC 默认 0 不设，因按真实 UID 计，任务与执行器同 UID 时会连带约束执行器」——同 UID 是既有事实，非推测。
- **可达路径（触发前提）**：未叠加 secure overlay 的默认部署；任务进程由执行器以自身 OS UID spawn（compose 无 `user:` 覆盖），任务代码因此可读 `/proc/<executor>/environ`、写该 UID 名下的 `~/.ssh`、`.venvs`、`.node_modules` 与解释器池。`WORK_DIR` 的 owner/mode 校验只约束工作目录本身，**不约束进程身份**。应用/任务的启动来源经共享 token 鉴权（见上文 `executor.sharedToken` 的生成与明文出口），无 per-task UID 绑定。
- **现有缓解**：容器层 non-root + `cap_drop: ALL` + `no-new-privileges:true` + `mem_limit`/cgroup；`ensureWorkDirSafe` 的 owner/mode 校验；opt-in bwrap（`--unshare-all --share-net --ro-bind / / --bind <cwd> <cwd>`，user ns 隔离使跨 ns 读宿主 `/proc/<pid>/environ` 被 ptrace 拒绝、根 FS 只读使解释器池不可写，配置启用但二进制缺失/平台不符时 fail-closed，见 `apps/executor-python/sandbox.py:15-31` 与 `apps/executor-node/src/routes/execute-process-run.ts:161-171,234-250`）；心跳三态上报 `taskSandbox`，控制面可区分「未上报 / 直跑 / 沙箱」（见 [executor 实体页](../../../03-data/entities/executor.md)）。
- **选项与代价**：**A** 默认开启 bwrap（secure overlay 升为基线）——需宿主允许非特权 user namespaces；2026-09 实测镜像缺 bwrap + seccomp 拒绝会让每个任务 fail-closed，这正是历史上回退到默认关的原因。**B** per-task UID / 独立 cgroup 或 per-tenant executor——需要 root 或 setuid 辅助程序，与 `cap_drop: ALL`/no-new-privileges 冲突，并改变调度与容量模型。**C** 显式接受现状（当前选择）——同 UID 可见执行器环境与用户文件，靠部署侧 opt-in 沙箱 + 「只跑可信任务」的信任边界兜底。
- **决策状态 = 待产品决策**。

### A2. 进程组逃逸（setsid / 双 fork）

- **现状证据**：`apps/executor-node/src/run-command.ts:72,84,166` 以 `detached: process.platform !== 'win32'` 启动，POSIX 用 `process.kill(-child.pid, signal)`、win32 用 `taskkill /T /F /PID`；`apps/executor-desktop/src/main/agent/kill-tree.ts:17-20,96-114,192-203,209-215` 同口径（detached 新会话/进程组组长，`process.kill(-pgid,'SIGKILL')`，失败退化单 pid；win32 `taskkill /pid /T /F`）；`apps/executor-python/interpreters.py:568,572-593` 用 `start_new_session=True` + `killpg(SIGKILL)`，并带「killpg 前比对执行器自身 pgid」的防自杀底线。
- **可达路径（触发前提）**：任务代码在子进程内 `setsid()` 或双 fork 主动脱离已登记的进程组/会话；此后 `process.kill(-pgid)` / `killpg` / `taskkill /T` 只作用于**原组/原树**，逃逸进程不再被命中，超时/kill/停机树杀后仍驻留。Windows 的 `taskkill /T` 只枚举调用时刻的父子关系，之后新建的孙进程同样不在树内。
- **现有缓解**：bwrap `--die-with-parent`（`apps/executor-python/sandbox.py:25-26`、`execute-process-run.ts:237`）提供父死子死语义，但**仅 `TASK_SANDBOX=bwrap` 时生效（默认关）**；`spawnWithTreeTimeout` 在飞注册表 + `killInFlightTreesSync()` 覆盖 worker 主动退出路径；`sweepStaleTrialTrees()` 按落盘 journal 清扫孤儿（Linux only，用 `/proc/<pgid>/cmdline` 比对解释器名防 pid 复用误杀，Windows 的 Job Object 路径明确未实现，见 `kill-tree.ts:22-32,126-190`）；击杀真实失败返回 false 并写进 errorMessage，不静默报「已终止」（`kill-tree.ts:205-208`）。
- **选项与代价**：**A** 用 cgroup v2 `cgroup.kill` 做任务级整树回收——需特权或容器 cgroup 委托，Windows 无对应。**B** 默认开启 bwrap 借 `--die-with-parent`——代价同 A1 的 A（userns 前提 + fail-closed 可用性），且不覆盖 win32。**C** 显式接受现状（当前选择）——恶意/失控任务可主动脱离超时与停机管控，需外部监控/容器生命周期兜底。
- **决策状态 = 待产品决策**。

### A3. MCP 错误通道值级清洗边界

- **现状证据**：`packages/mcp-server/src/redact.ts:316-359` 的 R147 值级清洗**只做 URL userinfo**（`scheme://userinfo@` → `[redacted]`），并在 `:350-358` 明确写「裸写的 token / password（没有 `scheme://` 形态）不打码——无法与普通词元区分，整段熵判会误伤正常排障文本，不在本层做」；`packages/mcp-server/src/tools/shared.ts:196-205,212-220,238-280` 中 `structuredContent.params` 走键级 `redactSensitive` + 值级 `redactUrlUserInfoDeep`，而 `content[0].text` 只走 `redactUrlUserInfo(rawMessage)`，无码错误文案未变时原样抛出。仓库另有更强的 `sanitizeSecrets`（`apps/admin-api/src/common/utils/sanitize-secrets.util.ts:20-47,223-248`：Bearer / Basic / 连接串 userinfo / 凭据词赋值 / 裸 JWT / 已知前缀 / 32+ hex / 40+ b64 / 词元级熵），但它只挂在通知、AI、Agent、SOP、审批 detail 等**特定出站/落库面**；`apps/admin-api/src/common/filters/http-exception.filter.ts:60-96,239-247` 对 HTTP 错误 `message` **没有**统一脱敏。
- **可达路径（触发前提）**：后端错误 `message` 若回显自由文本里的裸 token、`Authorization: Bearer …` 或无 `scheme://` 形态的密钥，会经 `err.message` → `content[0].text` 逐字节进入 LLM 上下文；MCP 层键级判据只认「键名像凭据」，值级判据只认 URL userinfo，两者都不覆盖自由文本裸值。
- **现有缓解**：键级 `redactSensitive`（归一化词干 + 位置敏感元信息例外 + 深度/环 fail-closed，`redact.ts:42-253,276-314`）；值级 `redactUrlUserInfo`（无 `@` 快路径、无嵌套量词，`redact.ts:360-373`）；上游部分面已有 `sanitizeSecrets`；写面统一拒绝 `[redacted]` 哨兵回传（`tools/shared.ts:90,130-146`）。更多细节见 [mcp-server 包页](../../../02-packages/mcp-server.md)。
- **选项与代价**：**A** 在 MCP 错误 text 上复用 `sanitizeSecrets` 全套规则——误伤风险（长 ID / 中文排障文案被剥），且 mcp-server → admin-api 的跨包依赖需先重构为共享包。**B** 只扩值级形态判据（Bearer / 已知前缀 / JWT / 高熵词元）——需为误伤设白名单，等于推翻 `redact.ts:350` 的「不做整段熵判」取舍，要补夹具与跨端 parity 守卫。**C** 显式接受现状（当前选择）——上游错误文案一旦回显裸凭据即进 LLM 上下文，靠「上游不回显」的约定兜底。
- **决策状态 = 待产品决策**。

### A4. 应用硬删时部署事件历史随 CASCADE 消失

- **现状证据**：`apps/admin-api/src/migrations/1790000000062-AddAppDeploymentEvents.ts:35-36` 定义 `FK_app_deployment_events_applicationId` → `applications(id) ON DELETE CASCADE`；实体 `apps/admin-api/src/modules/application/entities/app-deployment-event.entity.ts:61` 的 `@ManyToOne(() => Application, { onDelete: "CASCADE" })` 与迁移一致；[app-deployment-event 实体页](../../../03-data/entities/app-deployment-event.md) 记录 2026-12-06 真库 `pg_constraint.confdeltype='c'`。**真 PG 已有历史证据**：`docs/AGENT_HANDOFF.md` 的 `audit-db-schema-drift` 条目记录在回滚事务中用同一 `repo.remove` 实测事件 `before=1 → after=0`。
- **可达路径（触发前提）**：`Application` 无 `@DeleteDateColumn`，`ApplicationService.remove()` 走 `repo.remove(app)` 硬删 ⇒ `DELETE /api/applications/:id` 真实触发级联，该应用全部 `app_deployment_events` 与 `app_deployments` / `application_versions` / `executor_app_versions` 一起消失；`tasks.applicationId` 与 `execution_artifacts.applicationId` 为 SET NULL（任务/产物行保留），但 `getEventsByApp` 以 `applicationId` 为唯一入口，孤儿事件即使保留也没有读面。
- **现有缓解**：`deploymentId` 刻意**不建 FK**（`1790000000062` 迁移头注 `:9-12`），部署行删除后事件仍存活；`audit_logs` 留 `application.delete` 一条；存量应用读面回落「无事件 → findAllByApp」。完整 A/B/C 代价表已写在 [application 模块页 · 决策待定节](application.md)，本节**只交叉引用，不重复展开**。
- **选项与代价**：**A** `applicationId` 改可空 + `ON DELETE SET NULL`——事件存活但失去应用身份，需在 `detail` 冗余应用名并新增「按已删应用查历史」读面，NOT NULL 假设的查询/索引/实体同步改。**B** 改 `ON DELETE RESTRICT`——有事件的应用不可硬删，需先实现归档或应用软删，否则删除直接 409/500。**C** 显式接受现状（当前选择）——硬删即丢事件历史。
- **决策状态 = 待产品决策**。

> **复核口径**：以上为静态源码/索引 + 既有真 PG 实测记录的复核（未重新连接数据库、未起真实进程）；验收级别不高于「静态源码 + 真实 PG 已有历史证据的复核」。四项均不指向当前代码缺陷，勿在下轮审计中当作新缺陷重报。
