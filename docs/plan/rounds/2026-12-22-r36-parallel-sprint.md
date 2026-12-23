# R36 安全深化与真后端扩测 · 工作计划与进度台账

> 开始：2026-12-22 20:12（Asia/Shanghai）  
> 基线：`develop@862c89d86`（R35 已收口，工作区干净；未 push）  
> 延续目标：用 MD 做计划/进度，agent 数量不限，**agent 编排深度上限为 8**（不凑层）；先并行大量落地，最后集中攻坚回归与潜在 bug，不逐功能 handoff；每轮真实验证、主题提交（不 push）并更新计划与 HANDOFF。  
> 当前状态：**第一波并行（3 个实现域 + 2 个只读审计 owner + lead 集成）**

## 1. 编排规则

1. L1 lead 拥有台账、跨域裁决、最终 diff / 统一门禁 / 主题提交与总交接；L2 及以下只写各自互斥写域，不 commit / push / reset / checkout / stash。
2. **深度上限 8**（从 L1 起算），不要求每支凑满；总 agent 数不限，全局并发 ≤30。
3. 先并行落地，再集中回归；发现跨切片契约冲突由 lead 裁决。审计 owner 只写 artifacts，不改源码；若发现 P1/P2，lead 再派 nextfix owner 同轮/下轮修。
4. 验收分级：静态 < 单测/内存替身 < 真进程/真 PG < 真浏览器/真机；不越级上报。
5. 不提交 `artifacts/`；不 push；不放宽守卫基线换绿；不改 `.env`；所有测试临时库/进程/端口用完即清。

## 2. 任务板

| ID | 目标（用户可感知结果） | 写域 / 边界 | 验收口径 | 状态 | 证据 |
|---|---|---|---|---|---|
| P0 | R36 MD 计划、进度、裁决、验收 | 本文件 + `rounds/README.md` + `AGENT_HANDOFF.md` 顶部 R36 段 | 可追溯、docs 守卫绿 | 已验收 | 本文件 |
| S1 | acf-cli 错误/消息文本裸 Bearer/JWT 脱敏 | `packages/acf-cli/src/{redact.ts,ui.ts}` + `__tests__/redaction.test.ts` | 非敏感键的 `Bearer <token>`/JWT 在 message/字符串叶子也打码；正常字段/URL userinfo 仍正确；循环/深度不退化；全包 vitest 绿 | 已验收 | R35 §5.4 残余 |
| S2 | runtime downloader 禁止 https→http 降级重定向 | `apps/executor-desktop/src/main/runtime-downloader.ts` + `.selftest.ts` | 初跳 https 后任一重定向到 http 一律拒绝且不请求下一跳；原 http 本地 stub/同源跳转仍过；37 例+新增全绿 | 已验收 | R35 §5.4 残余 |
| P1 | OTLP exporter TLS/mTLS 自定义 CA/客户端证书/密钥 | `apps/admin-api/src/common/tracing/**`、`configuration.ts`、Joi、`.env.example`、docs 相关 env、spec | 环境变量可选：CA 文件、cert/key 文件（成对校验、读失败 fail-safe/明确告警不泄内容）；用 Node https.Agent 选项传给 exporter；真实 HTTPS loopback + 自签证书验握手/失败拒绝；默认 R34/R35 行为不变 | 已验收 | R35 §6 |
| Q1 | 真后端 e2e 扩测：把 R35 深探沉淀为权威 `ux:real` 断言 | `apps/admin-web/e2e/ux-real-backend.spec.ts`（可加 helper；不改产品代码/脚本口径，若必要先 message lead） | 在真临时 PG + 真 admin-api dist + 真 Chromium 上：稳定页面等待真实内容/关键 API 2xx、0 console error、已知无种子任务 400 单独注明；测试独立可重复，环境自备（临时库/清理） | 已验收 | R35 REAL-BACKEND-E2E |
| Q2 | coverage floors 安全上调 | `scripts/coverage-floor-baseline.json`、`docs/health-baseline.json`（仅官方 coverage 脚本写回） | 真跑 coverage:api/node/python/web 后按实测留安全余量上调（未测/回退不动）；`check:coverage-floor` exit0；`why` 写证据 | 已验收 | R35 §6 / 8 处可上调 |
| A1 | admin-api 控制面只读深审计（第三轮） | 只写 `artifacts/verification/r36/AUDIT-CONTROL.md` | 覆盖 auth/RBAC、artifact 上传下载路径、callback 签名/重放、IDOR、SSRF 等；每条带基线行号/复现/级别/最小切片；无源码改动 | 已验收 | R35 AUDIT-DEEP §未覆盖 |
| A2 | executor-node execute/commands 与 mcp-server 工具只读深审计 | 只写 `artifacts/verification/r36/AUDIT-RUNTIME.md` | 覆盖 execute.ts 主体/命令分发、路径/参数/权限、mcp 63 工具参数/写面；带行号/复现/优先级；无源码改动 | 已验收 | R35 AUDIT-DEEP §未覆盖 |
| V1 | Lead 集成验收：最终 diff、统一门禁、集中回归、主题提交 | 全仓（lead 独占收口） | 最高可跑级别证据 + 边界 + 主题提交不含 artifacts；工作区干净 | 已验收 | — |

### 2.1 R36 深审计同轮急修（RT-01/02 + C1）

| ID | 来源 | 修复 | 验证 |
|---|---|---|---|
| RT-01 next36-artifacts-symlink | AUDIT-RUNTIME P2：`collectArtifacts` stat/read stream 跟随 symlink 读穿 | artifacts 根 lstat 拒 symlink、条目 lstat、O_NOFOLLOW 打开+fstat、哈希/上传 createReadStream 带 O_NOFOLLOW、根 dev/ino 复核；普通收集/排序/上限/abort 不变 | artifacts.spec 真实 tmp FS symlink 用例；47 passed；全量 node coverage 92.04 |
| RT-02 next36-traceparent | AUDIT-RUNTIME P2：traceparent 只判 truthy，换行进回调头致整批失败 | Node `traceparent.ts` + Python `traceparent.py` 同口径 W3C 小写正则、拒 ff/全零 id；accept/pull 非法视同缺省；回调头/载荷只取合法值、旧持久化非法值剥离 | Node 8 suites/168 passed（含 artifacts/traceparent 等）；Python 270 项 1 skipped；make check 333 tests |
| C1 next36-artifacts-key-idor | AUDIT-CONTROL P2：readonly API Key 因 viewer.id=undefined 可列全部 artifacts 索引 | `listArtifactRows` 入口 viewerUserId 归一（API Key→userId，JWT→id），缺 ID 非 ADMIN 403 且零查询；ADMIN/owner/mine 语义保持；补 e2e 用例 | 定向 5 suites/98 passed；make check 4 suites/83；真 PG e2e 本机因 JWT_EXPIRES_IN/.env 配置未跑（用例已补） |

**未修（明确转入下轮）**：C2 会话吊销后 access token 仍有效到过期；C3 capability-activation 可由 body 伪造 userId/projectId 归因；C4 TOTP verify/enable/disable 无审计且 auth.login 在 totpRequired 阶段写 success；RT-03 P3 executionId 大小写/尾点绕过。均保留在 `AUDIT-CONTROL.md` / `AUDIT-RUNTIME.md`，不在 R36 源码里偷改。

## 3. 进度登记（UTC+8）

| 时间 | 动作 | 下一步 / 证据 |
|---|---|---|
| 20:12 | R36 启动：基线 `862c89d86` 干净；新 tree `tree-99baca1ebf2230de`；计划落盘并挂 README | 派发 3 实现域 + 2 审计 owner |
| 20:39 | 安全残余完成：acf-cli 裸 Bearer/JWT（19→25 例，全包 569 passed）；downloader https→http 降级拒绝（selftest 37→43，含变异验证） | `SECURITY-R36.md` |
| 20:41 | runtime 深审计落盘：2 P2 + 1 P3（RT-01 artifacts 读穿、RT-02 traceparent、RT-03 P3）；无 P1 | `AUDIT-RUNTIME.md` → 同轮派 r36-nextfix |
| 20:54 | platform OTLP TLS/mTLS：3 个标准 env、真实 HTTPS loopback（无 CA 失败/带 CA 成功/mTLS 成功/无 client cert 失败/缺 key 告警）；定向 12 suites/133，TLS 专项 17；env-drift 254 键 | `platform-otlp-tls/REPORT.md` |
| 21:07 | admin-api 控制面深审计落盘：4 P2（C1 API Key IDOR 实测；C2 吊销、C3 归因、C4 TOTP 审计）；无 P1 | `AUDIT-CONTROL.md` → C1 同轮派 r36-nextfix-control |
| 21:15 | 真后端 e2e 扩测：8 稳定路径等待真实 h1/API/空态；run1 14.745s、run2 14.079s 各 1 passed；API 131/133、pageErrors=0、consoleWarnings=0、唯一 console error=窄豁免 t-1001 400；临时库/Redis/端口已清 | `REAL-E2E-R36.md` |
| 21:30 | C1 修复完成：5 suites/98 passed；make check 4 suites/83；真 PG e2e 本机未跑（配置门） | `NEXTFIX-C1.md` |
| 21:35 | RT-01/RT-02 完成：Node 8 suites/168；Python 270 项；make check 333；traceparent Node/Python 同判据；artifacts 根/文件/目录/上传全链 O_NOFOLLOW | `NEXTFIX-R36.md` |
| 21:50 | lead 补跑 Q2：coverage:node 92.04（31s）、api 92.92（153s）、web 88.05（155s）、python health-snapshot 89.73（171s）；floor 上调 web 84.87→86.5、python 87.31→88.5；node/api 保持 92.0/92.89；check:coverage-floor exit0 | `COVERAGE-R36.md` + 真跑日志 |
| 22:00 | 集成修正：artifacts.spec 901→900 非注释行（去掉 1 行重复 Buffer 声明）、STC-136 specLine 669→736、digest:regen 回填、全量 make check/coverage/测试绿；准备 guard chain 与主题提交 | — |

## 4. 裁决记录

- 2026-12-22：R36 主攻 R35 残余（acf-cli 裸 token、runtime downloader https→http 降级）与高价值深化（OTLP TLS/mTLS、真后端 e2e 断言、coverage 棘轮、第三轮深审计）；不为了凑层增设空域。
- 2026-12-22：审计只读；任何 P1/P2 由 lead 分拣，能同轮安全修复的再派 nextfix，不在审计任务里直接改产品代码。
- 2026-12-22：coverage 上调只在真跑实测后做并留余量；不得下调既有 floor。OTLP TLS 是可选配置，缺省必须保持 R35 行为，证书/密钥内容绝不打印。
- 2026-12-22：e2e 扩测必须保持权威 `test:e2e:ux:real` 单 spec 入口兼容（可用 helper/同文件扩测）；不能把真后端测试替换成 mock 或降低断言。
- 2026-12-22：RT-01 只护末级 + 根目录，不追求 openat 父目录原子性（已记残余）；RT-02 非法 traceparent 视同缺省（不 400/不中断任务），Node/Python 同一判据；C1 非 ADMIN 缺用户 ID fail-closed 403，不保留 viewer 缺席查全表。
- 2026-12-22：coverage 棘轮只做有真跑的两端大余量（web 86.5、python 88.5），node 92.04 vs floor 92.0 与 api 92.92 vs 92.89 余量薄不动；`docs/health-baseline.json` 的 measuredAt 全由官方脚本写回，health-baseline.md 临时变化已恢复原内容。
- 2026-12-22：e2e 的 `/tasks/t-1001` 400 经源码复核是 ParseUuidShapePipe 在 handler 前的格式拒绝（t-1001 非 UUID 形状），不是 R35 口述的「无种子」；只窄豁免恰好 1 次 GET 400 + 对应 1 条 Chrome resource console error，若变 200 会失败并提示收紧。
- 2026-12-22：R36 审计 C2–C4 与 RT-03 P3 不在本轮偷改（改动面/验收风险较大），连同 openat/Windows/DNS pinning 等一并进入 §6；R36 不新增依赖、不改根 lock。

## 5. 集成验收记录

### 5.1 提交与变更面

- 基线 `develop@862c89d86`；R36 改动按主题提交到 `develop`（未 push），不提交 `artifacts/`，不改 `.env`，无新增依赖/无 lock 改动。工作区最终干净。
- 变更面：admin-api OTLP TLS + artifacts API Key 隔离；executor-node artifacts symlink/traceparent；executor-python traceparent；desktop downloader downgrade；acf-cli 裸 token；admin-web e2e；coverage 基线与健康快照；docs/plan/HANDOFF。

### 5.2 最终门禁（最终工作区）

| 命令 / 范围 | 结果 |
|---|---|
| `make check` | **18/18 PASS**（全部改动文件；最终 spec 微调后 artifacts.spec 47 passed 复验） |
| `coverage:node` / `coverage:api` / `coverage:web` | exit0：**92.04%**（31s）/ **92.92%**（153s）/ **88.05%**（155s） |
| `node scripts/health-snapshot.mjs --only="executor-python"` | exit0，171s，**89.73%**（官方写回 measuredAt；md 还原） |
| `npm run check:coverage-floor` | exit0，33/33 selftest；4 端；floor node 92.0 / api 92.89 / web 86.5 / python 88.5（web、python 真跑后上调） |
| executor-python 全量 pytest | exit0；**89.73% ≥ 86%**；TOTAL 7352 语句 |
| acf-cli vitest | 21 files / **569 passed**（+6） |
| desktop main / renderer | `test:main` exit0；`test:renderer` exit0；downloader selftest **43/43** |
| admin-api 定向 | OTLP 12 suites/133（含 TLS 17）；C1 5 suites/98；make check 5/5 等 |
| executor-node | coverage 全量 exit0 92.04；RT 相关 8 suites/168；artifacts.spec 47 passed |
| 真后端 e2e | `test:e2e:ux:real` 两次各 **1 passed**：14.745s / 14.079s；真 Chromium + 真 admin-api dist + 临时 PG `autoflow_ux_e2e_r36`（96 表/203 migrations）+ Redis DB13；API 131/133、pageErrors=0、consoleWarnings=0、唯一 console error=窄豁免的 t-1001 400；两次都清理临时库/Redis/端口 <!-- metric-docs:ignore-unknown 临时 e2e 数据库名，非指标 --> |
| OTLP TLS 真环境 | OpenSSL 4.1.0 + Node 26 真 HTTPS loopback：无 CA 失败 0 请求、带 CA 收到 POST、mTLS socket.authorized、无 client cert 失败、缺 key 告警仍拒；默认无 TLS env 行为不变 |
| 最终 `npm run test:guards:repo` | **157/157 段 / 20 批 / 434.2s exit0** |

### 5.3 集中攻坚（本轮暴露并修掉）

1. **size-caps**：RT-01 新测试把 `artifacts.spec.ts` 推到 901 非注释行 > 900；合并重复 Buffer 声明后 900，未改基线/未加 ALLOW；size-caps exit0。
2. **source-text-contracts**：新增测试插行使 STC-136 specLine 669 漂移 → 736；同步登记 note，selftest 61/61 exit0。
3. **bundle digest**：executor-node 源改动使 source-digest 需回填 → `npm run digest:regen` exit0，bundle-drift exit0。
4. **coverage**：R36 新代码后真跑 node 92.04 / api 92.92 仍过既有 floors；lead 补跑 web/python 后安全上调 floors，未凭旧值上调；check exit0。
5. **e2e 假绿/窄豁免**：R35 的 t-1001「无种子」判断被 R36 源码复核修正为 UUID 形状 400（ParseUuidShapePipe）；仅窄豁免 1 次 GET 400 和 1 条对应 resource console error，并保留失败诊断。
6. **审计急修**：RT-01/RT-02/C1 同轮修；未修 C2–C4、RT-03 如实列残余，不掩盖。

### 5.4 验收级别与边界

- 最高：**真 Chromium + 真 admin-api dist + 真 PG 临时库 + 隔离 Redis 的 ux:real**（两次，真实内容/API/0 console warning）；**真 HTTPS loopback + OpenSSL 自签 CA/mTLS**（OTLP TLS 17 例）；真 vitest coverage json-summary；真 Jest/pytest。
- 未做/未绿：C2 会话吊销后 access token 仍可用到过期；C3 capability-activation 归因可由 body 伪造；C4 TOTP 审计盲区与 auth.login 假成功；RT-03 P3 大小写/尾点 executionId。C1 真 PG e2e 用例已写但本机因 `JWT_EXPIRES_IN`/DB_HOST 配置未跑（仅 Jest 内存级）；RT-01/02 是单测/真实 tmp FS/mocked fetch，未起真 executor 进程。
- 安全残余：父目录 realpath→open/openat 原子路径仍无；Windows 无 O_NOFOLLOW 是 lstat+fstat best-effort（未真 Windows）；hardlink 不拦；upload 不重比 collect size/sha（依赖 admin sha 校验）；downloader 初始 URL SSRF、DNS rebinding/TOCTOU、同源私网不查未做；acf-cli 仅覆盖 Bearer 与 eyJ…eyJ… 三段 JWT，Basic/其他 API key 赋值/跨行不覆盖，Bearer 后普通英文词可能保守打码。
- OTLP TLS：仅 OTLP/HTTP、仅 https endpoint；只支持 3 个标准通用 env（无 signal-specific 别名）；证书首次建 exporter 时读一次，换证书需重启；不支持 passphrase 私钥；无 insecure/rejectUnauthorized 跳过开关；未接外部 collector。
- e2e 仅 1 个 spec/8 稳定路径 + 404/t-1001 错误态，非全站；admin-api dist 为 20:55 工作树快照（不含后续其它域改动）；coverage web/python 真跑后 floor 余量分别 1.55/1.23pt；未跑完整 `test:guards:selftests`（仅 repo guard chain 见下）。
- 最终 guard chain：**157/157 段 / 20 批 / 434.2s exit0**（本轮未改守卫阈值）。

## 6. 下轮候选

- **最高优先（R36 未修 P2）**：C2 会话吊销与 access token 校验（JwtStrategy 按 sid 查 refresh_tokens 未吊销）；C3 capability-activation 从 req.user 派生 userId/projectId 并验归属；C4 TOTP verify/enable/disable 审计与 login stage 修正；RT-03 executionId 大小写/尾点归一键（与 zip-safety 口径一致）。
- **安全深化**：openat/dirfd 父目录原子路径、Windows O_NOFOLLOW 替补；runtime downloader DNS pinning/初始 URL SSRF/同源私网策略；acf-cli 其他凭据形态；artifacts upload 重比 size/sha。
- **可观测性**：OTLP gRPC/资源属性/队列可观测；F7 DNS SD removed target、F8 非 JSON 行；docs/health-baseline.md 与 JSON 同步。
- **质量**：e2e 继续扩页面/流程（批量治理、审批附言真 audit_logs、真实 API 创建数据替代 t-1001 豁免）；Electron 其余 specs 与 `--no-sandbox` 长期策略；Linux runner 全量 `test:guards:selftests`；coverage 可再上调（余量仍大）。
- **管理端**：批量治理原子/大数据量后端端点（idempotency/partial failure/权限）。
