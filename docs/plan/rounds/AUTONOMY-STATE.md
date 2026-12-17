# AUTONOMY-STATE — 状态卡（2026-12-17 常驻编排第 10 轮 · ≤50 行）

**基线**：`bda8c9ce`～`bbd3e0ae` · 本轮 **4 个提交**（R289）· **守卫链 123 段，123/123 = exit 0** · 轮次特征：PM 编排 4 Agent 四阶段看板流水线，跨角色拦截 5 处高危缺陷并达 **级别 4b 真机浏览器终验**。

**第 1–2 轮**：原「下轮第一步」三条经核实全部过期（R292 query / e2e 4 路由 / 审批竞态均已修）。第 1 轮修契约「五/六类」事实源；第 2 轮 3×L2 → 12×L3 收口 13 条真缺陷（运行时 6 / 前端 6 / 历史池 1），历史池 70+ 条逐条裁决仅 1 条立项。

**第 3–5 轮**：批量撤销 stale 授权改有界 keyset 分页、ClonesPanel 拆双 guard；工具失败文案与 args 键名脱敏、truncated 契约同步生成物与前端告警；审批边界三条（TTL sweep scope、phrase DB 指纹、快照在途刷新）。全程 L1 独立复核，最高级别 2。

**第 6–7 轮**：审批恢复窗口 F1/F2 + 三类真 PG e2e（首个级别 3，并抓到 revoke-stale e2e 白名单 CI 必红回归）；BullMQ jobId 命名空间与策略快照并发再升两条级别 3；预算回收 sweep 的 release 夹取与非法金额回滚认领。

**常驻编排第 8 轮（同日）**：两端工作台重设计落地——新增 R7/R8 参考库登记+索引，中台 spec（309 行）与客户端 spec（638 行），中台 H1/meta/data-layout 试点、客户端审批卡 presentation-only 试点；修 admin-web cockpit 双面板同型竞态与 Inbox 移动计数；`settle` 夹取 + fork 切片 claim-at-source 防重复扣款（高危账目）；新增 ClonesPanel 深链真浏览器 L4 与审批 F1/F2 真栈 L3 e2e（均修前红/修后绿）。提交 `10ea961af` / `40585fa1e` / `7d49255a0` / `f59985304` / `a176164c5`。L1 独立复核 `make check` 16/16、size-caps 0（4186 文件）、api-e2e-collected 0（130 spec）、mutation-residue 0、docs/ref-leak 0。最高级别 4（真浏览器），其余 1–3 如实标注。R7/R8 校验要求后续实现：客户端条件停靠第三栏、中台决策卡主操作最右+用量条语义。

**常驻编排第 9 轮（同日）**：两端工作台阶段 2 落地——客户端条件停靠第三栏（264/1fr，target+≥1280 才 340px）+ docked 非 modal 焦点闭环；中台审批顺序改拒绝→本会话免审→仅本次主操作最右、回执 role=status、用量条仅 provider total/window；拒绝理由假输入经契约核实后移除。预算真栈复验抓到并修复 TypeORM `[[],0]` 零行误判（修复前 4/6 双扣 5→3，修复后 6/6 稳定 4.0000），新增 race/join-cancel 真 PG e2e。提交 `5b0d46103` / `dd09f3d1c` / `9e278e47d` / `ab5cc31b1`。L1 独立复核 make check 17/17、size-caps 0（4190 文件）、api-e2e-collected 0（131 spec）、mutation-residue 0、docs 9/9、两端构建 0、ref-leak 0。最高级别 3（预算真 PG）；UI 级别 2/静态；真机 e2e 未跑（Electron binary 缺失）。

**常驻编排第 10 轮（同日）**：参考 R9/R10 已登记+索引（R9 12,466 块 AGPL 只借思路 / R10 2,094 块 BSD-3 风格+branding）；客户端 turn 分组落地并真 Electron 21/21 L4（缓存 45.3.2 边界）；中台活动折叠「失败 M·耗时 T」+真 Chrome L4 抓到 usage 丢失/条压扁并修复（3 passed，preview 5 passed）。R9/R10 设计校验新增 3 条增量：耗时需扣审批等待、等待人类应审批∪提问共用占位 composer、停靠应算术化。提交 `74a7d1d06` / `9844ce308`；L1 复核 make check 8/8、size-caps 0（4195 文件）、i18n 0（5390 键）、api-e2e 131 spec、mutation-residue 0、docs 9/9、两端构建 0、ref-leak 0。**用户要求本轮完成后暂停常驻编排**（目标可恢复，不开 R11）。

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

1. **（暂停中，恢复后第一优先）时光口径修正**：`turn-units.ts` 的 latency 现为末−首 timestamp，把审批等待算进 agent 耗时；按参考 R9 口径改为墙钟 − approval-wait span，只改纯投影 + 失败用例。
2. **（暂停中）设计阶段 4**：等待人类 composer 合并（审批∪提问、resolve 载荷）、停靠/让位算术化（center≥360 / 200 地板 / 4px 迟滞 / 拖动>80 关闭 / 右栏预设宽度持久化）；均需先补 spec/契约再实现。
3. **（暂停中）剩余真栈/真机复验**：扫描截断 fail-safe、工具/键名脱敏、策略快照在途刷新、预算回收 sweep 两条（级别 2）；另需真后端 usage 字段打通（当前生产默认 —）。
4. **（暂停中，勿重复）** playbook §7.0 主表剩余 3 条需 CI 真 PG / 长窗采样 / 运维发版；参考库代号与轮次编号后续统一写「参考 R9/R10」避免撞名。

## 方法学（本轮 534–536，承 533）

- **534** 前端分支禁止硬编码猜测的 HTTP 状态码（如误猜 409），必须查后端错误目录或按 `errorCode` 判定（`SOP_ASSIGNMENT_TERMINAL` 实为 400）。
- **535** 新增「取消/终态」写路径时，必须反向审计同表所有非终态 CAS `UPDATE` 是否带了 `status NOT IN (terminal)`，否则在途 `poll`/`ingest` 会把已取消行原地复活。
- **536** 正则字符类 `[...]` 内的 `-` 必须置尾或转义为 `\-`；中置 `=-\\` 会静默变成 ASCII 区间 `61..92`（吞入 `> ? @ [`），只能靠边界字符对抗探针抓出。
