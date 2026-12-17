# AUTONOMY-STATE — 状态卡（2026-12-17 常驻编排第 5 轮 · ≤50 行）

**基线**：`bda8c9ce`～`bbd3e0ae` · 本轮 **4 个提交**（R289）· **守卫链 123 段，123/123 = exit 0**
**轮次特征**：PM 编排 4 Agent（`be-sop` / `fe-sop` / `sec-cli` / `qa-auditor`）四阶段看板流水线，跨角色拦截 5 处高危缺陷并达 **级别 4b 真机浏览器终验**。

**2026-12-17 编排复核**：本状态卡原「下轮第一步」三条经两级 agent 独立核实**全部已过期，勿重复**——① 23 条 runtime-optional query 由 R292（`36743dbf`/`a7e82a950`）收口，守卫 exit 0；② e2e 4 条 mock 路由已在 HEAD，真 Chrome 实跑 10/10（离线夹具）；③ running 态审批竞态由 `bad8ebeb3` 修复并有 3 例真栈 e2e。playbook §7.0 主表 3 条均需 CI/长窗/运维，前端与守卫候选池逐条核实已收口或需外部环境 ⇒ **无纯本地可自治的前端项，该线零改动关闭**。本轮唯一产出为契约线 `contract-switch-semantics-count`（详见 `docs/AGENT_HANDOFF.md` 顶部本次交接），验收最高到级别 1–2。

**常驻编排第 2 轮（同日）**：3×L2 并行审计/裁定 → 12×L3，共收口 **13 条真缺陷**（运行时 6、前端 6、历史池 1），分三笔提交 `2a3e5bf8e` / `c2ec218f3` / `b95ac8119`。L1 独立复核 `make check` 8/8、`check:size-caps` 0、心跳 selftest 0、`check-script-main-guard` 0、前端 134 tests + lint:i18n 0。验收最高级别 1–2（单测/静态守卫），未做真 PG/Redis/Nest 或浏览器真机。§7-A 历史池 70+ 条逐条裁决：绝大多数已过期/设计取舍/需外部环境，唯一立项 `heartbeat-latency-budget` 已修。详见 `docs/AGENT_HANDOFF.md` 顶部本次交接。

**常驻编排第 3 轮（同日）**：状态卡第 1/2 条经 L2 以当前源码核实仍成立并修复——`1d12bd0d9` 批量撤销 stale 授权改有界 keyset 分页（100/页 × 10 页 + lookahead + truncated 契约，消除第 101 条漏撤）；`60cd0303c` ClonesPanel 拆双 guard 消除深链冷启动互消。L1 独立复核 `make check` 8/8、size-caps 0、lint:i18n 0、目标 16/16。验收最高级别 2（单测/内存替身），未做真栈集成/真浏览器。残留：`truncated` 未同步到 admin-web 与生成 schema。

**常驻编排第 4 轮（同日）**：`0ade4f288` 补堵 4 处工具失败/拒绝文案落库明文泄漏（5 处行中性 sanitize 替换、生产净增 0 行）；`63fe623ce` 同步 truncated 到生成物与前端告警（重导 openapi/api-types + zh/en warning + 1 条经批准的英文映射例外，消除 CI 双 diff 必红）。L1 独立复核 `make check` 8/8、check:api-i18n 0、lint:i18n 0、size-caps 0、guards-wired 0，且亲跑二次生成 sha256 逐字节一致（双 diff 闸可复现）。验收最高级别 2，CI job 未实跑。写域冲突由 L2 上报、L1 裁决单条映射例外。

**常驻编排第 5 轮（同日）**：`0716f1699` 密钥作 args 键名明文落库 → sanitizeValue 键名脱敏（双向用例）；`de68a0cfd` 审批边界三条（TTL sweep 误杀 granted 未消费会话、phrase 指纹读 env 非 DB 快照 100% 误报、策略快照在途刷新吞失效事件）。L1 独立复核 `make check` 5/5（160 tests）、size-caps 0（4175 文件）、mutation-residue 0。验收最高级别 2；两条 P1 经 L1 扩权（agent-session.service.ts / agent.controller.ts）后修复。

## 已交付（用户可见面，R289）

| 项 | 一句话 |
|---|---|
| `blocked` 工单单条可处置 | 新增 `POST /api/sop/assignments/:assignmentId/cancel`（可选 `reason<=500`）+ `/inbox` 阻塞/澄清深链直达 `/sops?sop=<id>&assignment=<aid>` 高亮目标行与澄清 → 二次确认单条取消 → 衔接重派（**不误杀同 SOP 兄弟工单**） |
| 取消后防复活 CAS + 拒答 | 内联修 `sop.service.ts:714`（`pollPending`）与 `:1046`（`ingestClarification`）缺 `status` 谓词的并发复活漏洞；`humanReply` 拦 `cancelled\|completed`、放行 `failed` |
| 审批预览值级脱敏（C1） | `sanitize-secrets.util.ts` 单点补 PEM（多行/转义 `\n`/未闭合保尾）、裸 JWT、供应商前缀、`redis://:pass@host` 空用户名、`Authorization: Basic` 先行序与词元级高熵通道 A/B（扫 168 份 spec 零误伤） |
| CLI `deploy stop` 确认门（A3） | `acf deploy stop` 补 `-y/--yes` + `confirmDestructive`（非 TTY 缺 `--yes` 返码 2 且 0 请求），收口 `OPEN-DECISIONS.md` A3 |
| 529 弱等待清扫（#2） | `settings.ai-providers-load-error.test.tsx` 改等终态文案 `findByText('按用途选用模型')` + deferred Promise 钉死在途骨架帧，连跑 5 轮 20/20 零偶发 |

## 验证（真实 exit · 按 AGENTS.md §4.4 定级）

- **级别 4b（真浏览器+真后端+真 PG/Redis）**：`level4b-sop-cancel-e2e.mjs` **7/7 Steps = 0**（A 取消、兄弟单 B 保持 `blocked`、`audit_logs` 三类凭据全脱敏、`/inbox` 双节 `2→1`）。
- **级别 3（真 PG/Redis+真 Nest）**：`sop-assignment-cancel.integration.spec.ts` **4/4 = 0**（含 `Promise.all` 行锁并发双取消 1 胜 200 / 1 败 400）。
- **级别 2 & 守卫**：SOP 后端 **24 套 415 例** · C1 **51/51** · CLI **16 套 466 例** · 前端相关 **13 套 149 例** · `openapi-response-schema` 上探 **251→252** · 守卫链 **123/123 = 0** · 11 组反证 `matched/total = 1.0` 且 `check:mutation-residue = 0`。

## 未结项（如实，勿当缺陷）

- **23 条 `runtime-optional` query 欠账**（`scripts/query-param-required-allowlist.json`，跨 7 个 controller，`reviewBy 2027-03-31`）：本轮为保写域聚焦未并入。
- `apps/admin-web/e2e/agent-session-journey.spec.ts:145` 离线夹具未登记 R278/R280/R286 新增的 4 条顶栏/收件箱轮询路由（存量夹具漂移，非本轮引入）。
- 在途 `sop_review` Agent 直调 `SopService.replyClarification` 与取消含 `resolution IS NULL` 澄清单的 `sweepStuckClarifications` 通知属已知残余（不动 `sop.service.ts` 1708 顶格逻辑）。

## 下轮第一步（按价值排序，取 1 条）

1. **真栈/真机复验积压项**：前五轮多条 P1/P2 修复最高仅到单测级（keyset 撤销、BullMQ 同 id no-op、扫描截断 fail-safe、ClonesPanel 深链、工具脱敏、truncated 告警、审批边界三条）；具备 docker + 真 PG/Redis + Chromium 时按 AGENTS §4.4 升到级别 3/4 复验。
2. **新审计面**：executor-node 工具边界/审批消费、admin-web 其它页面或 packages/*；按 S2 四判据筛真缺陷，不凑低价值改动。
3. **小项候选**：phrase 路径 `getSnapshot()` 自身抛错目前 500（fail-closed，未包装 503）；多实例 Redis 失效广播未做真进程验证。
4. **（原三条已收口，勿重复）** playbook §7.0 主表剩余 3 条分别为 `ci-pg-race-unverified`（需 CI 真 PG）、`web-flake-not-reproduced`（需长窗采样，无复现不猜改）、`release-notice-ops`（运维发版）。

## 方法学（本轮 534–536，承 533）

- **534** 前端分支禁止硬编码猜测的 HTTP 状态码（如误猜 409），必须查后端错误目录或按 `errorCode` 判定（`SOP_ASSIGNMENT_TERMINAL` 实为 400）。
- **535** 新增「取消/终态」写路径时，必须反向审计同表所有非终态 CAS `UPDATE` 是否带了 `status NOT IN (terminal)`，否则在途 `poll`/`ingest` 会把已取消行原地复活。
- **536** 正则字符类 `[...]` 内的 `-` 必须置尾或转义为 `\-`；中置 `=-\\` 会静默变成 ASCII 区间 `61..92`（吞入 `> ? @ [`），只能靠边界字符对抗探针抓出。
