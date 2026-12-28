# 安全红线路径回归清单

> **受众**：做安全红线回归的测试者与评审 · **状态**：稳定 · **最后核对**：2026-12-28

> 目的：把十五轮安全审计（R1-R19 / S1-S16 / DR-01~07 / W1-W8 / SEC-01）修掉的每一条"红线路径"固化为**可执行的回归检查**——防止后续重构把同一类口子重新打开。
> 用法：① 触碰下列任一区域时，PR 必须附对应行的回归证据（测试名或真机断言）；② 每次安全专项复审以本清单为底册核对。
> 姿态基线：fail-closed 优先；错误响应不区分原因（防枚举）；凭据绝不落日志/透传子进程/进入 URL query（install.sh artifact 除外——该例外有显式标注）。
> e2e 标注（P0-1，2026-09-09）：`e2e: ✔` 表示该红线已有 legacy 套件 `apps/admin-web/e2e/legacy/e2e-full.spec.js` 的 Playwright 断言守卫（由 `apps/admin-web/playwright.e2e.config.js` 的 `testMatch` 精确圈定 `legacy/` 目录；describe 名随标注给出，CI e2e-full / e2e-full-windows job 首验）；无标注行仍以单测 spec（apps/*/src/**/__tests__ 或 *.spec.ts）或真机轮为回归锚点，人工专项标注保留。

## 一、认证与凭据

| # | 红线路径 | 回归锚点 |
|---|---|---|
| A-1 | 共享 token 不进任务子进程 env（SEC-01 白名单，node/py 双侧） | env-whitelist.spec（node）/ env 白名单测试（py） |
| A-2 | per-execution 回调 token 绑定单一 executionId + TTL，逐 item 校验 address 一致 | execution-callback.controller.spec + 三方 HMAC 测试向量 |
| A-3 | token 轮换三点采纳（register/token/heartbeat 回传 tokenHash）且幂等签发不轮换 | executor.service.spec（N4/R9/R11）；BUG-01 双文案与 retry 指标（dc82ac7） |
| A-4 | install-cmd / install.sh 不再暴露共享凭据（DR-01 修复面），参数注入校验（N15 六注入零落盘） | install 相关 spec + install.sh 漂移守卫 |
| A-5 | 登录枚举时序拉平（dummy bcrypt compare）+ 登录限流独立阈值 | auth spec；W-22 装饰器 env 死配置教训（main.ts 预载 .env） |
| A-6 | refresh token 消费原子化（DR-07）+ logout 吊销（SEC-02） | auth.service spec |
| A-7 | 客户端包凭据链：CLI 刷新自愈失败清凭据、MCP env 注入、双 SDK disabled 语义（SEC-01 复审） | acf-cli client.test / mcp-server api.test / sdk 测试；SEC-01 v2 对账收口（docs/archive/audits/sec-01-review-report.md §三.1~3，2026-09-10 实跑 CLI 84/MCP 100/node-sdk 63/py-sdk 111 全绿） |

## 二、授权（RBAC）

| # | 红线路径 | 回归锚点 |
|---|---|---|
| B-1 | 全局 RolesGuard + 机器端点（@Public）空 @Roles() 覆盖的语义不破 | roles-guard 相关 spec；e2e: ✔ security-redline-rbac（401/403 分界：无 token 401、普通用户 403） |
| B-2 | 执行器写面（update/reload-config/rotate-token/set-offline/delete）ADMIN-only（W2） | executor.controller.rbac.spec（401/403/2xx 矩阵）；e2e: ✔ security-redline-rbac（例 36 五端点全 403） |
| B-3 | config 写面 / notification+ai config / audit / executor-packages 收紧 ADMIN（N11/R 系） | 各 controller spec；config.controller.rbac.spec；e2e: ✔ security-redline-rbac（例 38 审计/配置/AI/用户面全 403） |
| B-4 | 应用/部署全链 @Roles(ADMIN) + env 读面全链脱敏（deployment.env/relations/snapshot.env 三处绕过闭合） | application 相关 spec；e2e: ✔ security-redline-rbac（例 37 应用与部署写面 7 端点全 403） |
| B-5 | /uploads 静态面强制鉴权（JWT 或共享 token），公开前缀白名单为空 | ARCH-002 spec |
| B-6 | SSE 建连走 30s 短效票据：常规 Authorization 头调 `POST /auth/sse-ticket` 换 `type=sse_ticket` 票据，`?ticket=` 仅在 SSE 路径后缀（`/logs/stream`、`/metrics/stream`、`/executions/stream`）与会话流模式 `/(agent\|workbench)/sessions/:id/stream` 上被读取；`?access_token=` 查询串通道整体撤销；票据仍过「用户存在 + 未禁用 + 会话未撤销」三重校验，数组形态 `?ticket=a&ticket=b` 拒绝 | `jwt.strategy.spec.ts`（30 例） |
| B-7 | 前端门控与后端收紧同批（ADR-006）：admin 视角与非 admin 视角 Playwright 均有断言 | e2e 角色例（RBAC/降级，`apps/admin-web/e2e/legacy/e2e-full.spec.js` 既有覆盖）+ e2e: ✔ security-redline-rbac（API 层 403 矩阵） |

## 三、注入与输入面

| # | 红线路径 | 回归锚点 |
|---|---|---|
| C-1 | shell entrypoint 白名单+位置参数（python/node 双侧对齐，round-4 P0） | entrypoint 注入 spec |
| C-2 | heartbeat/register 白名单构造 payload（tokenHash/status/runningTaskCount 不可注入，F-7） | register 列注入 spec |
| C-3 | gitRepo URL 校验（scheme 白名单 + 受限地址拒绝，R5/R16）+ clone 分支语义（S12） | assertSafeGitRepoUrl spec |
| C-4 | Windows zip 条目校验 + 通用 zip-bomb 防护方向（S6） | windows 校验 spec |
| C-5 | 上传：diskStorage+流式哈希+500MB 上限+孤儿清理+Content-Disposition 消毒（R9/QA9/QA10/S10/S11） | 上传链 spec |
| C-6 | PyPI 上传 50MB 上限 + sidecar 哈希 + os.link 原子防重（N18/N30/N21） | registry-pypi 52 用例 |
| C-7 | 账号过期锁原子重置、PID @IsInt 等运行态校验 | R 系列 spec |

## 四、SSRF / 出站面

| # | 红线路径 | 回归锚点 |
|---|---|---|
| D-1 | 六出站点全部过 guard：dispatch/broadcast/reload-config/push + 三通知渠道 | assertSafeExecutorUrl spec；e2e: ✔ security-redline-ssrf（例 41/42 经 webhook 订阅面 assertSafeHttpUrl 14 恶意 URL 全 400——同一 SEC-04 deny 分类器入口） |
| D-2 | IPv4-mapped IPv6（::ffff:）归一（N25）；deny 段含 198.18/15、100.64/10（V3）；maxRedirects:0 | url-guard 矩阵；e2e: ✔ security-redline-ssrf（例 41 含 `::ffff:127.0.0.1`/0x7f000001/云元数据字面量） |
| D-3 | 包下载跨主机重定向剥离凭据（eadedca） | 下载器 spec |
| D-4 | webhook 渠道 config-first/显式参数优先级钉死 + URL query 脱敏 | webhook 优先级 spec |

## 五、可靠性地带（安全外溢面）

| # | 红线路径 | 回归锚点 |
|---|---|---|
| E-1 | KILLED 终态不被回调覆盖（R-P0-007 条件 UPDATE） | handleCallback spec |
| E-2 | 回调分片 ≤100 + .meta 重试 + dead-letter 终态（node/py 双侧） | callback 分片/死信 spec |
| E-3 | COVER_EARLY 条件 UPDATE + RETURNING 防双释放（R4-P1） | blockStrategy spec |
| E-4 | 停机链：树杀 → worker flush（BUG-09）→ 回调 drain；node 同 commit bundle（ADR-005） | lifespan 顺序测试 + bundle drift 守卫 |
| E-5 | S3 回退自洽：replace 指针收回 / append 全量并入（BUG-06，ADR-009） | task-service-s3 集成测试 |
| E-6 | 崩溃型 RUNNING：预算判定 → kill best-effort → re-enqueue（STALE_RECOVERY_RETRY_ENABLED） | scheduler.service.spec |

## 六、观测与取证

| # | 红线路径 | 回归锚点 |
|---|---|---|
| F-1 | 401 七分类 + 回调业务结果 + 投递结果 + SSE 拒绝计数（观测即验证产物，ADR-008） | metrics render spec |
| F-2 | 触发延迟直方图（CORE-06）：bucket/sum/count series | scheduler-metrics-latency.spec |
| F-3 | 审计 CSV 注入消毒（S8）+ 400 化（S9 族）+ ParseIntPipe（S13） | audit spec |
| F-4 | 通知日志脱敏摘要（NOTIF-002）+ silences 上限（NOTIF-003/FEAT-01 持久化后仍限 1000） | notification spec |

## 六之续、部署审批红线（DEP-04，H2 增补域）

| # | 红线路径 | 回归锚点 |
|---|---|---|
| G-1 | approvalRequired 应用 deploy 冻结 pending_approval 零派发；in-flight 槽位仍被持有（重复 deploy 409） | app-deployment.service.spec；e2e: ✔ security-redline-approval（例 30） |
| G-2 | 第二人规则：approve/reject 者 ≠ approvalMeta.requestedBy，违反 403 | app-deployment.service.spec（assertSecondPerson）；e2e: ✔ security-redline-approval（例 31） |
| G-3 | 并发双审批原子认领：UPDATE WHERE approvalStatus='pending_approval'，恰一者生效、后者 409 | app-deployment.service.spec；e2e: ✔ security-redline-approval（例 32，Promise.all 双 approve 断言恰一 200 一 409） |
| G-4 | reject/cancel 落 FAILED 终态离开 in-flight；cancel 仅限提交者本人（他人 403） | app-deployment.service.spec；e2e: ✔ security-redline-approval（例 33/34） |
| G-5 | 审批端点 ADMIN-only（approve/reject/cancel/approvals-pending） | controller @Roles(ADMIN)；e2e: ✔ security-redline-approval（例 35：普通用户 403 + 无 token 401） |

## 七、待办缺口（复审中识别、尚未闭环）

- ~~SEC-NEW-1：desktop executorToken 明文落盘 → safeStorage 加密~~（已闭环：对账见 `docs/archive/audits/sec-01-review-report.md` §三.5）。
- ~~API JWT 60d 有效期缩短评估~~（**已闭环**：`JWT_EXPIRES_IN` 默认已缩短至 **`15m`**，并在启动期通过 `parseJwtExpiresIn` 施加硬上限 **`24h`（`1d`）**，超限配置如 `7d`/`60d` 启动即拒绝，见 `apps/admin-api/src/config/configuration.ts`）。
- registry-npm `someProp` 死键清理（死键防漂移已由 `scripts/registry-npm-config.selftest.mjs` 静态断言守卫，但断言未覆盖死键本身）。
- minio 链 3 moderate（上游未发版）——豁免归档，复查每轮 npm-audit job。
- ~~N-SEC01-v2-1：acf-cli 双 token 明文落盘（P3，与 A-7 凭据链相关）~~（已闭环：`config.ts` 落盘文件 `chmod 0600` + 存量 `0644` 自动收紧 + 环境变量注入面文档化，见 `packages/acf-cli/src/__tests__/config-security.test.ts`；明文现状为纯 Node 无 keyring 的平台固有下限，加密落盘留 keytar 依赖评估）。
- desktop Linux 更新链无签名校验（Info，平台固有姿态；以按平台拆分的 `SHA256SUMS-*.txt` 清单核验完整性）。

## 八、e2e 覆盖与人工专项分界（2026-09-09 基线）

- 已 e2e 套件化：legacy `apps/admin-web/e2e/legacy/e2e-full.spec.js`（`playwright.e2e.config.js` `testMatch` 圈定 `legacy/`）内 security-redline-ssrf / security-redline-rbac / security-redline-approval 三组 describe，随 CI `e2e-full`（ubuntu，develop push 即跑）与 `e2e-full-windows`（PR/手动/月度）首验；用例数以 spec 内 `test()` 声明为准。断言均为响应码级红线（400/401/403/409），不依赖 UI 渲染。
- e2e 未覆盖、仍以单测 spec 为锚点的行：A-1~A-7（凭据/回调 token/轮换/登录枚举——需要进程内向量与真密钥，HTTP 黑盒不可达）、B-5/B-6（uploads 静态面/SSE 票据路径白名单——需静态资源与 SSE 客户端语义）、C-1~C-7（注入面——需要构造恶意载荷文件与执行器沙箱观测）、D-3/D-4（下载重定向/渠道优先级——需要假 upstream）、E-1~E-6（可靠性——需要进程内条件 UPDATE 断言与故障注入）、F-1~F-4（观测——需要 prom series 解析）。
- 人工专项（真机）保留项：G 域 approve 后的真机派发闭环；A-4 install.sh 真机下载链；C-5 clamd 容器联通 + EICAR 实测。

## 九、执行器安全红线（Node / Python 双端）

| # | 红线路径 | 源码与回归锚点 |
|---|---|---|
| H-1 | 双端 `SecretStreamRedactor` 流式日志脱敏：跨 stdout/stderr 分块边界保持重叠窗口，阻断秘密值被分块截断后漏网落盘或透传回调 | `apps/executor-node/src/secret-stream-redactor.ts`、`apps/executor-python/secret_stream_redactor.py` |
| H-2 | `bwrap` 工作根目录遮蔽不变量：`--ro-bind / /` → `--tmpfs /tmp` → `--tmpfs <workDirRoot>` → `--bind <wd> <wd>` 严格先后次序（防兄弟任务目录互窥与 `/tmp` 覆盖），配套 `POST /api/sandbox/self-test` 非破坏性自检（含符号链接工作目录拒绝与环境清理校验） | `apps/executor-node/src/routes/execute-process-run.ts`、`apps/executor-node/src/routes/egress-sandbox-probe.ts`、`apps/executor-python/routers/egress_sandbox_probe.py` |
| H-3 | `POST /api/probe-egress` DNS Pinning SSRF 防重绑定 + 凭据零回显：拒绝目标 URL 嵌入凭据、支持企业代理认证而不回显 `userinfo` 或 Basic Auth、实测连接按已校验 IP 钉扎且超时有界 | `apps/executor-node/src/routes/egress-sandbox-probe.ts`、`apps/executor-python/routers/egress_sandbox_probe.py` |
| H-4 | `POST /api/gc-workdir` 防路径穿越与符号链接不跟随：默认 `dryRun=true`、保护基础设施目录、拒绝符号链接化工作根目录并跳过符号链接化 venvs 根，不跟随符号链接误删宿主机文件 | `apps/executor-node/src/routes/maintenance-ops.ts`、`apps/executor-python/routers/maintenance_ops.py` |
| H-5 | `GET /metrics` 默认 fail-closed：`EXECUTOR_METRICS_AUTH` 缺省与非法值均按 `required` 强鉴权；专用抓取令牌 `EXECUTOR_METRICS_TOKEN` 严格限定仅放行 `GET /metrics`，绝不授予 `/api/diagnostics` 或 `/api/drain` | `apps/executor-node/src/routes/diagnostics-metrics.ts`、`apps/executor-python/routers/diagnostics_metrics.py` |

## 十、桌面端安全红线（`executor-desktop` v1.12.5）

| # | 红线路径 | 源码与回归锚点 |
|---|---|---|
| I-1 | IPC 发送方校验 fail-closed：`ipc-sender-guard`（`createGuardedIpcMain` / `isTrustedSenderUrl`）与 `quick-ask-ipc` 对所有主进程 IPC 通道强制校验发送方来源，阻断非受信页面/iframe 调用 | `apps/executor-desktop/src/main/ipc-sender-guard.ts`、`apps/executor-desktop/src/main/quick-ask-ipc.ts` |
| I-2 | `git-worktree` 路径包含性与符号链接/junction 逃逸拦截：统一经 `realpathSync.native`（含 Win32 长短路径真实解析）验证工作树严格落在基目录内，阻断符号链接与 Windows junction 越界 | `apps/executor-desktop/src/main/local-agent/git-worktree.ts` |
| I-3 | 加密备份库（`backup-vault`）：本地配置与状态备份加密落盘并剥离明文密钥，防止备份目录成为凭据旁路 | `apps/executor-desktop/src/main/backup-vault.ts` |
| I-4 | `QuitGuard` 与 `CrashGuard` 停机收口：退出与未捕获异常时先优雅停止执行器子进程树（带硬超时兜底）且日志路径脱敏，避免孤儿任务进程与路径信息泄露 | `apps/executor-desktop/src/main/quit-guard.ts`、`apps/executor-desktop/src/main/crash-guard.ts` |
| I-5 | Shell AST 策略引擎与受限 Plan 模式退出：对本地 Agent 命令先做 AST 解析再判定，阻断复合操作符/命令注入绕过；Plan 退出受显式策略闸约束 | `apps/executor-desktop/src/main/local-agent/shell-ast-policy.ts`、`apps/executor-desktop/src/main/local-agent/local-plan-exit.ts` |
| I-6 | 配置写入白名单策略（`config-write-policy`）：收口渲染层可写配置键边界，阻止越权修改敏感运行参数 | `apps/executor-desktop/src/main/config-write-policy.ts` |

## 十一、控制面与客户端集成安全红线

| # | 红线路径 | 源码与回归锚点 |
|---|---|---|
| J-1 | 职责分离自批阻断（`SOD_SELF_APPROVAL`）：默认 `enforce`，禁止申请者审批本人提交的高危审批单 | `apps/admin-api/src/config/configuration.ts` |
| J-2 | 审批自动放行策略硬不变量：`assertAutoApproveSafetyInvariant` 禁止对高危（dangerous）操作配置自动放行，并配备速率与异常熔断护栏 | `apps/admin-api/src/modules/approval-auto-policy/approval-auto-policy.service.ts` |
| J-3 | 声明式权限规则高危强制 DENY：系统破坏性命令硬防线先于自定义规则执行、不可被 `allow` 规则覆盖；`POST /api/permission-rules/test` 零副作用只读模拟 | `apps/admin-api/src/modules/permission-rules/permission-rules.service.ts` |
| J-4 | 出站防火墙与 LLM 网关可逆脱敏：统一拦截违规出站主机/敏感载荷，并对发往公有模型的敏感实体出域前掩码、回包流式还原 | `apps/admin-api/src/modules/guardrails/egress-firewall/egress-firewall.controller.ts`、`apps/admin-api/src/modules/llm-gateway/masking/llm-masking.service.ts` |
| J-5 | SCIM 2.0 令牌恒时校验：仅接受 `scim_` 前缀，按 SHA-256 摘要查表（`tokenHash` 列 `select: false`）并经 `timingSafeEqual` 比对，软禁用即时失效 | `apps/admin-api/src/modules/scim/guards/scim-token.guard.ts` |
| J-6 | API Key 执行日志读面与主体隔离：`readonly`/`trigger` Key 必须携带 `task:logs` scope，叠加 `TASK_LOG_READ_SCOPE`（`compat` / `owner`）归属判定与 `SUNSET` 过期监测 | `apps/admin-api/src/modules/task/task.controller.ts`、`apps/admin-api/src/modules/metrics/runtime-metrics.ts` |
| J-7 | 会话分享脱敏与吊销 410：高熵 `acfsh_` 访问码创建时仅返回一次、SHA-256 存库、读取时校验快照完整性并附 `Cache-Control: no-store`，已吊销或过期统一返回 HTTP `410 Gone` | `apps/admin-api/src/modules/agent/session-shares/agent-session-shares.controller.ts` |
| J-8 | 全量稳定错误码登记：各域错误码分片统一归口于 `apps/admin-api/src/common/errors/catalog/` 并经 `apps/admin-api/src/common/errors/error-codes.ts` 导出，避免原始异常文本或内部堆栈直接暴露，由 `scripts/check-api-error-format.mjs` 静态守卫 | `apps/admin-api/src/common/errors/error-codes.ts`、`apps/admin-api/src/common/errors/catalog/`、`scripts/check-api-error-format.mjs` |
| J-9 | CLI 跨源凭据防泄漏与 MCP 路径安全/只读闸：CLI 目标 `--api-url` / `ACF_API_URL` 与已存凭据来源（origin）不一致时拒发已存凭据；MCP 服务端按 `readonly` / `mutating` / `destructive` 三档分级（`AUTOCODEFLOW_MCP_READONLY=1` 强制只读、破坏性工具默认禁用需 `AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE` 白名单），并校验参数/资源标识防路径穿越与 `encodeURIComponent` 编码 | `packages/acf-cli/src/client.ts`、`packages/mcp-server/src/access-policy.ts`、`packages/mcp-server/src/resources.ts` |
