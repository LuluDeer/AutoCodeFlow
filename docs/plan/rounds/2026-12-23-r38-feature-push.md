# R38 · 数字员工功能推进与分支收口

> 开始：2026-12-23 18:00（Asia/Shanghai）
> 基线：`develop@d25cc195e`（CI 绿）
> 目标（用户原话）：「自主推进项目开发，一切以功能先上为准，高效推，不要死磕测试……最好就是多维度多 agent 协作，调研参考库本项目缺少或者需要补充完善新增的点……数字员工 技能市场 agent 协作 应用授权 a2a 等等还有很多要做呢。另一个 agent muse 搞了几个分支但是 gh action 有问题，你接手它的内容……最后要回到 develop 分支上……阶段性搞可能快很多」
> 当前状态：**S1 分支收口进行中**（5 个 muse 功能分支已合并为单一集成分支，全量 typecheck/lint/adjacent test 20/20 绿）

## 1. 本轮目标与边界

1. **接手 muse 的 5 个功能分支**（PR #254~#258），修掉真实 CI 红灯，一次性合回 `develop`。
2. **阶段化验收**：不再「一个功能一次全量回归」，改为**一个阶段一次集成验证**。
3. **多维度功能推进**：技能市场、A2A / agent 协作、应用授权——先调研参考库与本仓现状，产出可实施清单，再按 P0 落地。
4. **约束**：不降守卫阈值/断言换绿；不改 `.env`；不提交 `artifacts/`；不新增依赖；不提交真实密钥；参考库一律写代号（R1~R6）。

## 2. 为什么要阶段化

原节奏：每个功能分支各自推 CI（63 个 job / 20+ 分钟），红了再修再推。5 个分支 = 5 轮全量 CI。
本轮改为：**5 个分支先本地合并成一个集成分支 → 一次 `make check` + 一次定向修 → 一次 push**。
实测 5 个分支互相**零代码冲突**（只有 `docs/AGENT_HANDOFF.md` 与 `docs/adr/README.md` 两个文档索引冲突，按并集解决），阶段化代价极低。

## 3. 分支收口实况（S1）

| PR | 分支 | 规模 | 内容 | 合入 |
|---|---|---|---|---|
| #254 | feat/client-employee-module | +4424/-151 | 客户端数字员工第三模式原生模块（ADR-054） | 已合入 |
| #255 | feat/employee-phase2-backend | +1185/-6 | desk 记忆只读面 + 会话产物列表（二期后端第一批） | 已合入 |
| #256 | feat/workbench-conversation-redesign | +1392/-441 | 工作台对话页信息层级重构第一批 | 已合入 |
| #257 | feat/cli-mcp-employee-surface | +1566/-67 | CLI employee 命令组 7 叶子 + MCP 4 工具 | 已合入 |
| #258 | feat/executor-local-capability | +529/-4 | dispatch_to_my_node 派活到 personal 执行器（ADR-055） | 已合入 |

集成验证（本机，单测/静态级，**未越级**）：
- `make check` **20/20 PASS**（admin-api / admin-web / executor-node / executor-desktop / acf-cli / mcp-server / node-sdk 全 typecheck + lint + 相邻测试），exit 0。
- 冲突仅 2 个索引类文档，代码零冲突。

## 4. CI 红灯归因

| job | 出现在 | 归因 | 处置 |
|---|---|---|---|
| `admin-api-test (3)` | #257 | Docker Hub 拉 postgres 被限流（`toomanyrequests: Data limit exceeded`），与代码无关 | 重跑即可 |
| `check-migrations` → `static-g-28` | #257 | `scripts/source-size-baseline.json` 多条 `review_by=2026-12-22` 于 2026-12-23 00:00Z 过期 → 时间型判据结构红，**全仓所有分支今天都红** | 续期（改数据不改判据） |
| `selftests-misc` | #258 | 新增 `dispatch_to_my_node` 后内部工具计数断言未同步（`✘ 内部工具 9 个`） | 同步计数 + 工具面 parity |
| `desktop-macos-bundle` / `desktop-uv-bundle-gate` | #254/#256/#257、#255/#256 | 桌面端源码改动后 bundle 清单/哈希未回填 | 回填或定位真因 |
| `e2e-full` / `admin-api-e2e-extra` / `desktop-e2e-smoke` | #254 | ADR-054 新 IA 改了工作台结构，选择器/归属断言需同步 | 随分支修 |

## 5. 进度登记

| 时间 | 动作 | 证据 |
|---|---|---|
| 18:00 | 建集成分支 `integration/r38`，合并 5 分支 | `git log`：5 个 merge commit |
| 18:03 | `make check` 集成验证 | `artifacts/cache/make-check2.log`：20/20 PASS，EXIT=0 |
| 18:05 | 派发 6 个 agent（3 修 + 3 调研） | fix-sizecaps / fix-toolcount / fix-desktop-bundle / gap-skills / gap-a2a / gap-authz |

## 6. 已知边界

- `make check` 只到「单测/静态」级，**不证明**真实进程集成与浏览器路径。
- 桌面端 bundle 与 e2e 类红灯未在本地复现（本机为 macOS，部分 job 在 Linux runner）。
- 调研清单尚在产出中，P0 项未经裁决前不进入 S2 实现。
