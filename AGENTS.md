# AGENTS.md — AutoCodeFlow 协作规则

本仓库是 monorepo（`apps/*` 控制面与执行器、`packages/*` 共享 SDK），已用 **CodeGraph 1.6.x** 建立代码知识图谱索引（`.codegraph/`，根目录）。所有在本仓库工作的 agent（主会话、子 agent、任何 CLI 编码工具）都必须遵守以下规则。

## 1. 探查代码：CodeGraph 优先（硬规则）

在需要**理解、定位、追踪或修改**任何代码之前，禁止先 grep / find / 逐个 Read 文件。先查 CodeGraph，按以下优先级：

### 1.0 中文自然语言需求：先语义检索拿候选文件

`codegraph explore` 是**词法**匹配，不是语义：实测 `codegraph explore "任务超时之后怎么重试和退避"` → 0 命中，而 `"retry backoff timeout"` → 55 个符号。需求以中文描述出现时，先跑本地语义检索：

```bash
make sem Q="任务超时之后怎么重试和退避" EN="retry backoff timeout jitter"
# 等价：python3 scripts/sem-search.py "..." --en "..." -k 8
```

- 本地 `Qwen3-Embedding-0.6b`（LM Studio，`http://127.0.0.1:1234`），实测 Recall@5 0.71 / Recall@10 0.86（带英文关键词最优）。
- 索引来自 `.codegraph/codegraph.db` 的符号表（含大文件分片）。**查询前自动增量刷新**：只重算 `modified_at` 变化的文件，通常 < 5s；文件删除也会同步清掉。
- **改完代码后先 `make sem-sync`**（`codegraph sync` + 增量重建，见第 2 条）。脚本发现源文件比库新时会打印 `⚠ ... 先跑 make sem-sync`，看到就照做。
- `make sem-index` 只重建语义索引（增量）；需要推倒重来用 `python3 scripts/sem-search.py build --full`。
- **语义检索只给候选文件，不做精确定位**：拿到路径后必须用 `codegraph node/explore` 或 Read 确认符号、调用方和测试。
- LM Studio 未启动时先 `lms server start`；不可用则退回下方 CodeGraph / grep 路径。


1. **MCP 工具（首选）**：`codegraph_explore`
   - 一次调用即可拿到相关符号的逐字源码 + 调用路径（含 grep 跟不到的动态分发）。
   - 1.6.x 默认**只向客户端暴露 `codegraph_explore` 一个工具**：`codegraph_node/search/callers/callees/impact/files/status` 仍然可用，但默认不列在工具表里（它们返回的内容已并入 explore）。确实需要单独工具时，用 `CODEGRAPH_MCP_TOOLS=explore,node,callers` 之类的环境变量按需放开，或直接用下面的 CLI 等价命令。
   - 若工具存在但处于 deferred 状态，先用工具搜索按名字 `codegraph` 找到它，再加载调用，不要因为没在默认工具列表里就跳过。
   - `projectPath` 通常**直接省略**：1.6.x 的 `codegraph_explore` 必填参数只有 `query`，省略即用本会话默认项目/当前索引，不必每次找根目录。仅当查询第二个代码库、或 MCP server 根目录本身没有索引时才传，此时用 `pwd` 现场取本仓库根目录绝对路径（本机 `/Users/zou/project/AutoCodeFlow`），不要写死旧机器路径。
   - 它返回的源码视为已 Read，不要重复打开同一文件。
2. **CLI 兜底（MCP 不可用时，始终可用）**：`codegraph` 已在 PATH 中（`$HOME/.local/bin/codegraph` 软链指向本机版本，并已加入 nvm bin），在任意子目录/新会话里**直接执行即可，不需要 find/which 找位置**。在仓库根目录执行
   - 先 `codegraph --version`（应输出 `1.6.7`）确认可用；若 `command not found` 才排查 PATH，不要每次探查都去找二进制路径
   - `codegraph explore "<符号名/文件名/自然语言问题>"` — 与 MCP 同输出，**默认第一选择**
   - `codegraph node <符号>` — 单符号源码 + caller/callee 链；`codegraph node <文件> --symbols-only` 看文件符号表，`--offset/--limit` 按行号读文件
   - `codegraph query <关键字>` — 只定位符号（比 explore 便宜，适合确认拼写/路径）
   - `codegraph callers <符号>` / `codegraph callees <符号>` — 调用关系
   - `codegraph impact <符号>` — 修改影响面（`-d` 调遍历深度，默认 2）
   - `codegraph affected <改动的文件...>`，或 `git diff --name-only | codegraph affected --stdin` — 受影响的测试
   - 需要机器可读结果时统一加 `-j`（JSON）
3. 只有 CodeGraph 无法覆盖时（非代码文件、配置、全文检索）才用 Grep / Read。

## 2. 保持索引新鲜

- **不要假设 watcher 在跑**。先 `codegraph daemons` 确认：返回 `No CodeGraph daemons running` 时，文件改动不会自动进库，一律按手动模式处理。沙箱、只读文件系统、MCP 进程僵死都会导致这种状态。
- **改完代码后跑 `codegraph sync`**（增量，秒级）；要连语义索引一起刷新用 `make sem-sync`。
- `codegraph status` 看 pending 文件数；索引被锁住时 `codegraph unlock`。
- `codegraph index` — 全量重建（换 CLI 版本后若提示「built by an earlier version」就跑一次）。
- 升级 CLI：`codegraph upgrade`（`--check` 只检查不安装）。升级后重启 MCP 客户端，否则仍在跑旧版服务。
- `.codegraph/` 是本机索引，**不要提交**（已被 `.codegraph/.gitignore` 忽略）。

## 2.5 改完代码：跑 `make check`

不要凭感觉挑测试。`make check` 按改动文件收缩，通常 15~30 秒：

```bash
make check                                   # 用工作区未提交改动
make check FILES="apps/admin-api/src/x.ts"   # 指定文件（逗号分隔）
make check NO_SYNC=1                         # 跳过 codegraph sync
```

依次做四件事：`codegraph sync` → 受影响包 `tsc --noEmit`（跨 3 个以上包自动转全量，实测 18s）→ 改动文件 `eslint` → 同目录或 `__tests__` 下名字相邻的测试。

- **不要用 `codegraph affected` 决定测试范围**：它按传递依赖扩散，单文件改动也会返回 200+ 个测试（实测 admin-api 527 个），等于全量。
- 汇报时按 4.4 条标级别：`make check` 只到「单测」这一级，不证明真实进程集成和浏览器路径。

## 2.6 前端视觉与布局验收：先跑 `make ui-audit`，禁止纯肉眼看原图下结论

纯看截图无法稳定检出像素级错位、遮挡、文字截断、角标偏移和首屏以下溢出。凡涉及 `admin-web` 或 `executor-desktop` 的布局、样式、响应式或新页面验收，先构建并跑统一确定性几何探针（25 维检测 + 红/黄/青辅助线叠层图）：

```bash
make ui-audit-selftest                                  # 校验 25 类正样本 + 负样本 0 误报
make ui-audit                                           # 双端全量 186 例（离线读 dist，产 artifacts/verification/ui-audit/）
make ui-audit TARGET=web PAGES=workbench,shift-roster   # 定向页面快速复核
make ui-audit FAIL_ON=err                               # 门禁模式（存在 err 返回非零）
make ui-audit EXTENDED=1 INTERACTIONS=1                 # 扩面：+17 个 web 路由 + 桌面二级分区，并打开 Modal/Drawer/Tab/Dropdown 子状态
make ui-audit LOCALE=en DATA=stress NARROW=1            # 英文长文案 / 极端数据 / 320px 窄屏压力
make ui-audit SCROLL_SWEEP=1                            # 额外滚动到 50%/100% 检测吸顶碰撞（半透明 sticky 顶栏压字）
make ui-audit-diff BASE=artifacts/verification/ui-audit-baseline/audit-report.json   # 与基线按 target/page/kind 做差集（err 上升即非零）
```

- 拿到 `artifacts/verification/ui-audit/audit-summary.md` 与 `shots/*.png` 叠层标注图后，再逐项人工/视觉复核确认真缺陷与误报；不要跳过探针直接看裸截图宣称“布局正常”。
- **探针口径约定**：`tiny-target` 按 WCAG 2.5.8 的 24×24 CSS px 判；AntD 组合控件（`.ant-select/.ant-picker/.ant-input-affix-wrapper/...`）按**最外层可点控件**量测，内层隐藏/极窄 input 不计；密集可视化网格若满足间距例外，由产品侧在元素上标 `data-audit-target="compact"` 显式退出（必须写明依据，不能拿它糊普通按钮）。`near-misalign` 豁免「负 gutter 整宽条」与「左右间隙差 ≤1px 的对称内缩」。
- **不要为了让告警变绿而删规则或降阈值**：新检测器必须同时补正样本（坏布局必须命中）与负样本（正确布局 0 命中），并在 `probe.selftest.mjs` 里自检。

## 3. 子 agent 派发要求

- 主 agent 派发涉及代码的子任务时，必须在任务指令中显式写明「先用 CodeGraph MCP 探查；MCP 不可用则用 `codegraph explore` CLI」。默认不传 `projectPath`（用会话默认项目）；仅查第二个代码库时才给出，且用 `pwd` 现场取绝对路径。不得假设子 agent 会自动发现本文件。
- 子 agent 同样遵守第 1 条的工具优先级。

## 4. 编排：主 agent 负责切分、串联与收口

这一条约束的是**怎么把活干完**，不是产品代码。适用于任何需要连续推进的开发、审计、验收任务；一次性小改动不必强行套用。

### 4.1 主 agent 不做「一个人干到底」

- **主 agent 承担**：目标拆解、写任务书、派发、跨 agent 传递信息、集成、最终验收与对外汇报。**亲自写代码是例外**，只用于串行强依赖、极小改动（如一行接线）或修复并行产出的集成问题。
- **上下文纪律**：主 agent 的上下文留给决策与证据，不拿去读大文件、不反复扫全量测试输出。大段实现与探查交给子 agent，子 agent 只回结论、改动点、验证命令与结果。
- **一个 slice 一个子 agent**：按**用户可验收的路径**切分（例如「提问 → 结果」「审批单定位」「队列去重」），不要按目录或按文件切，也不要让一个子 agent 从探查一路做到全量回归。
- **切片粒度**：一个子 agent 应能在一次返回里说清「做了什么、改了哪些文件、怎么验证、边界是什么」。做不到就是切大了。

### 4.2 子 agent 之间要能沟通

- 派发时给出**精确的文件边界**（拥有哪些文件、不得触碰哪些），写进任务书。
- 涉及跨切片契约的，**允许并把接口写清**：谁提供工具函数、谁消费、签名是什么、失败语义是什么。
- 子 agent 之间需要对齐时，用 `send_message` 直接传话；由主 agent 裁决冲突，不要让两个 agent 各自实现同一份契约。
- 同一 workspace 里并行改动会互相踩。任务书必须写明「只改你负责的文件」；主 agent 负责在集成时审阅最终 diff，不得以「各切片都自测通过」代替集成验证。

### 4.3 主 agent 也要和每个子 agent 对话

- **派发前**：用 CodeGraph 自行确认关键符号与边界，再写任务书；不把「去查一下」这种空任务丢给子 agent。
- **运行中**：主动接收子 agent 的中间反馈（发现的矛盾、跨切片契约、外部前提变化），据此调整其它子 agent 的任务书。
- **收口时**：逐个收集结果，区分**已实测**与「只读静态分析」「内存替身」「未覆盖」，再决定是否还需要验证。
- **发现子 agent 的结论与事实冲突**：先复核事实（源码/运行结果），再改任务书，不采信「自述通过」。

### 4.4 验收分级，不许越级上报

| 级别 | 含义 | 能证明什么 |
|---|---|---|
| 静态探查 | 只读源码/索引 | 只证明「代码看起来是这样」 |
| 单测/内存替身 | 假仓储、假队列、假模型 | 只证明该分支逻辑成立 |
| 真实进程内集成 | 真 PG/Redis + 真 Nest + 假传输层 | 证明持久化、约束、队列行为 |
| 浏览器/真机 | 真实构建产物 + 真实浏览器 | 证明用户路径可达 |

- 对外汇报时**注明最高一级**，不得用低一级结果代替高一级结论。
- 「接口返回成功」不是验收结论：**断言实际副作用**（新建了哪些行、步骤序号、队列 job 状态）。
- 低级别验证发现的高置信度缺陷，必须升到能复现它的最高级别再修。

### 4.5 流水线而不是串行长链

```text
举例3个子agent,实际可按情况启用具体数量的agent
主 agent：定位目标 → 切分 → 写任务书（文件边界/契约/验收级别）
   ├─ 子 agent A（切片 1）──┐
   ├─ 子 agent B（切片 2）──┼─ 运行中互相 send_message 对齐契约
   └─ 子 agent C（验收）────┘
主 agent：集成 diff → 定级验收 → 补齐缺口 → 汇报（注明覆盖边界）
```

- 独立切片**并行**派发；有依赖的切片等前置结果，不盲目排队。
- 验收类任务（真实环境、浏览器）可以和实现并行启动，提前暴露环境问题。
- 每轮结束前更新 `docs/AGENT_HANDOFF.md` 的「本次交接」段：可用路径、验收口径、发布前置、明确的后续项。

## 5. 其他 agent 工具链

- Claude Code：MCP 已在 `~/.claude.json` 注册（`codegraph serve --mcp`，带 `alwaysLoad: true`，否则工具会被 deferred 到工具搜索之后）。
- Hermes Agent：MCP 在 `~/.hermes/config.yaml` 的 `mcp_servers.codegraph`，`command` 用绝对路径（本机 `~/.local/bin/codegraph`，即 `$HOME/.local/bin/codegraph`，`readlink -f` 指向当前版本），避免 PATH 命中 `/www/server/nodejs/*/bin` 下的旧版；换机器时用 `readlink -f ~/.local/bin/codegraph` 现场取，不要写死别人的家目录。
- 其他编码 CLI（Codex / Cursor / Gemini CLI / opencode / Kiro / Copilot 等）：如未配置 MCP，执行 `codegraph install -y` 自动注册；只想看配置片段用 `codegraph install --print-config <id>`。注意 `install` 会往 agent 指令文件里写一段 `<!-- CODEGRAPH_START -->` 标记块，本文件已自带等价规则，重复写入只会冗余。

## 6. 参考库：代号制（硬规则）

`/Users/zou/project/opensource` 下放了一批带 codegraph 索引的参考项目，用于对照与启发。**本仓库任何文件（代码/注释/文档/提交信息）都不得出现这些项目的真名、owner 或仓库地址**，一律用代号：

| 代号 | 参照定位 |
|---|---|
| R1 | 值守型 Agent 运行时（常驻会话、职责/记忆/权限、桌面端拆分） |
| R2 | 聊天机器人平台（插件体系、多渠道、Provider 抽象） |
| R3 | 模型/账号路由（订阅池化、配额、本地代理） |
| R4 | Agent 框架（消息总线、上下文图、通道、cron） |
| R5 | 多智能体协作（角色分工、任务编排） |
| R6 | 助手网关（可信网关/不可信执行、渠道、插件、cron、凭据隔离） |
| R7 | 主流 AI 对话工作台（Web 单页壳，信息架构与视觉对照） |
| R8 | AI Chat UI 组件原语（thread/composer/tool-call/streaming） |
| R9 | 桌面 AI 助手工作台（Electron，侧栏/对话/设置/多模型） |
| R10 | 自托管 AI 对话工作台（会话管理、模型管理、文件/RAG 界面） |
| R11 | AI 员工/进化工作流平台（岗位/值班/审批、Plan/Goal、治理、沙箱） |
| R12 | AI 编程工作台（桌面/CLI/运行时拆分、Plan 模式与权限边界） |
| R13 | Harness（一切皆插件内核、会话压缩、凭据隔离、沙箱、MCP） |
| R14 | 桌面端 Agent 工作台（Chat/Agent/Plan 模式、子会话、内嵌终端/浏览器） |

- 代号 ↔ 真名的映射只存在于该目录的 `REFS.md` / `refs.json`，不要复制进本仓库。
- 已有的 ADR/归档引用是历史证据链，保留原样、不追溯改写；只约束**新增**内容。
- 找参考：`make ref Q="中文需求" EN="english keywords"`；命中后用 `python3 /Users/zou/project/opensource/tools/refsearch.py code R1 "<符号>"` 看逐字实现。
- 跨项目对照：`python3 /Users/zou/project/opensource/tools/refsearch.py analog R6 src/gateway/xxx.ts`，找其他库的同类实现。
- 只借结构与思路，不复制代码（R2、R9、R14 为 AGPL-3.0，R11 为 PolyForm Noncommercial，搬运会传染整仓许可；R10 带 branding 条款）；借鉴记录写在该目录 `notes/`。
- 提交前跑 `python3 /Users/zou/project/opensource/tools/ref-leak-check.py`，有命中就改成代号。
