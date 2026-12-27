# OSS 对照调研批次（2026-10-31 起 · 历史归档）

> 归档自 `docs/PLAN-CLAIMS.md`（原文逐字保留，仅供历史证据链追溯，不改写）。

## OSS 对照调研批次（2026-10-31 起 · 10 个开源项目对照）

> 出处：本仓对 `/home/yongsheng/project/open_sourse/` 下 10 个开源项目（codex / opencode /
> openclaw / hermes-agent / paperclip / claude-mem / cc-switch / claude-code / claw-code /
> awesome-llm-apps）做了五段流水线：**单项目调研 → 对抗式复核（逐条打开被引用代码）→
> 横切切片 → 反方论证 → 优先级收敛**。全部产物（含每条候选的来源 `file:line`、我方现状、
> 明确不做、可机械验证的验收）在 **`open_sourse/agent_talk/`**：
> `01_projects/`（10 份调研 + 10 份复核）· `02_cross_analysis/`（基线、Agent 运行时地图、
> 文档事实核查、6 个切片）· `03_recommendations/`（采纳判据、反方论证、实施顺序、优先级登记册）。
>
> **本批的意义不在「学到了什么」，而在「推翻了什么」**：对抗式复核排掉了 6 条假缺口
> （Node 无沙箱 / 缺执行期 claim / 无 token 预算 / 缺 `X-Accel-Buffering` / 无批内并发 /
> 无能力收窄——这些我们**本来就有**），反方论证另否决 2 条（命令前缀 DSL 在我方**没有
> argv 载体**；审计「入队 vs 落盘」我们本就无队列）。照单全收会造成 8 处重复造轮子。

| 项 | 状态 | 落点 / 证据 |
|---|---|---|
| S1-C1 可执行代码源准入门（**最高危真实缺陷**：自动化会话零审批把 `glueSource` 送到执行器） | **done** `db125558` | 第⑦道闸 + `DenyReason.executable_source_in_automation` + `effectBound` 必填 |
| S4-C1 沙箱内存上限次序守卫（**上工即抓出 4 处真实反转**：容器 1G vs 任务 2048MB） | **done** `db125558` | `scripts/check-sandbox-limit-order.mjs`（16 自检）+ compose 768/512 |
| S6-6-1 SOP 正文供应链扫描（安装诱饵 / 远程脚本直入 shell / 凭据×外发） | **done** `db125558` | `modules/sop/sop-body-scan.ts` + `SOP_BODY_SCAN_MODE`（默认 warn） |
| S2-A1 折叠摘要带 `toolCallId` + 「截断不切半截 id」硬化 | **done** `db125558` | `agent-context.ts`（回读通道从「存在但不可调用」变为可用） |
| S4-C3 环境类失败不烧重试预算（**规格前提被实施证据修正**） | **done** `db125558` | `task.processor.ts`；修正已回写 S4 切片 |
| S1-C4 provider apiKey 走 SEC-02 信封（收窄 ADR-028） | 进行中 | 见 `agent_talk/02_cross_analysis/S1-*.md §C4` |
| S6-6-2 部署验证失败自动回滚（同一次运行的 MODE） | 进行中 | 见 `S6-*.md §6-2` |
| S3-C2 `agent_tool_calls` 状态迁移时间戳 + `appendStep` 终态谓词 | 进行中 | 迁移 **1790000000083**（本表已登记） |
| S3-C3 admin-web 手写类型「只减不增」棘轮 | 进行中 | 见 `S3-*.md §C3` + 判据 R11（**不迁存量**） |
| S3-C5 运行级收尾协调 + `recoverStaleExecutions`「不得覆盖更新工作」护栏（**P0，数据丢失档**） | 待做（依赖 S3-C2 的终态语义） | 见 `S3-*.md §C.5` |
| 依赖发布冷却 `min-release-age`（供应链） | 待做 | 生效面＝**锁文件写入时**（主会话已核 npm 源码） |
| 渐进披露缩范围（只做按会话类型静态裁剪，不上检索桥） | 待做 | 裁定 R4；桥会打穿审批键/在途台账/配额/指标四套以工具名为键的机制 |
| 记忆域 / 子 agent | **推迟**（写明前置条件） | 裁定 R12；记忆需先解决多租户分桶与跨会话注入的不可撤销性 |
