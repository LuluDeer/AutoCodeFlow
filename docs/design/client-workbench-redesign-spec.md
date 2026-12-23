# 客户端 Electron AI 工作台重设计 Spec（v1）

> 后续形态：客户端 UI 的统一体系（语义令牌 / 共享原语 / 守卫）以 [client-ui-design-system.md](client-ui-design-system.md) 为总纲；本文保留早期设计提案原文。

- 状态：L2 设计提案，**不含生产代码改动**；一级审阅通过后才可派 L3 实现。
- 归属：tree=`tree-8003805b0af2a87a`，task=`l2-client-design`，父任务负责人=`lead`。
- 基线：分支 `develop`，HEAD `901aa9f28b2`；工作区存在其它 agent 的在途改动，本提案不触碰。
- 源码边界：`apps/executor-desktop/src/renderer/local-agent/**` 与 `apps/executor-desktop/src/renderer/styles/local-workbench.css`。不覆盖中台 admin-web，也不改全局 `base.css` / `components.css` / `tokens.css` 的真值；如需全局 shell 改动，另开任务。
- 参考库：只用 R1–R6 代号。参考路径格式为 `R<代号>:<库内相对路径>:<行号>`；真名/owner/地址只在参考库自己的 `REFS.md` / `refs.json`，不写入本仓。
- 验收级别：本次为**静态源码 + 既有真机截图 + 参考库逐字源码**设计证据；未声称浏览器实测新设计。试点实现后按第 9 节补真机截图与 selftest。

---

## 1. 结论摘要：最重要的 3 条设计决策

| 排序 | 决策 | 依据 | 不做什么 |
|---|---|---|---|
| D1 | **把工作台从“消息堆叠 + 末尾审批卡 + 折叠日志”改成按 turn 组织的语义时间线**：每轮用户意图与助手回答成组；推理/工具/文件/审批作为该轮的 activity；审批卡回到触发它的位置。 | 我方源码：`ConversationPane.tsx:755-791` 只渲染 user/assistant 三类消息，`ConversationPane.tsx:860-913` 把审批锚点放在全部消息之后，`ConversationPane.tsx:932-986` 再把全部步骤塞进一个 details。参考：`R4:webui/src/lib/activity-timeline.ts:3-35,224-347`、`R2:dashboard/src/components/chat/message_list_comps/ReasoningTimeline.vue:26-32,105-174`、`R6:src/gateway/chat-history-response-page.ts:28-104`。 | 不改 step/approval 的 IPC 载荷与 seq 语义；折叠只改展示，不改顺序。 |
| D2 | **审批卡改为“中性卡片 + 琥珀状态语义 + 蓝色动作主色”的干预面板，不再用整块高饱和琥珀底配亮绿主按钮**；必须看见动作摘要、影响对象、作用范围、风险等级、决策入口。 | 我方：`ConversationStep.tsx:212-327` 当前卡片只有 title/detail/scope/allow/deny；`local-workbench.css:533-556` 整卡 `var(--yellow-bg)`；`components.css:49-57` 主按钮 `var(--accent)`；暗色 `--accent:#4ade80`（`tokens.css:250-259,292-299`）；截图 `workbench-1440x900-en-dark.png` 与 `workbench-375x812-en-dark.png`。参考：`R6:src/infra/approval-view-model.ts:27-48,64-162`、`R6:src/infra/approval-presentation.ts:64-140`、`R1:packages/desktop/src/renderer/src/components/ChatRequestCards.tsx:143-161,207-293`。 | 不改 `onDecide(key, decision, {scope, reason})` 契约；不新增审批数据源；不在本轮做过期/撤销后端协议。 |
| D3 | **1440 用“会话栏 / 对话时间线 / 检查器”三栏常驻，1024 退回两栏 + 右侧抽屉，760/375 为单栏 + 抽屉/底部面板**；右键检查器不再以遮罩盖掉整个对话。 | 我方：`LocalWorkbench.tsx:480-621` 只有两栏网格，Inspector 是 `local-workbench.css:627-636` 的 absolute 抽屉；截图 `dialog-workbench-inspector-1440x900-en-dark.png` 显示主区被压暗。参考：`R1:packages/desktop/src/renderer/src/components/Inspector.tsx:115-183`、`R4:webui/src/components/thread/ContextInspector.tsx:28-90,175-183`、`R1:packages/desktop/src/renderer/src/components/settings-page.css:209-247`。 | 不重写路由或全局 shell；375 继续作为强制窄屏审计视口，不声称原生 minWidth 已支持。 |

次级但必须纳入的排序：D4 会话列表数据契约（pinned/activityAt/多字段搜索/facet）；D5 composer 状态机与附件草稿模型；D6 空/加载/错误/离线状态优先级；D7 键盘、暗色、减少动效与四断点一致性。

---

## 2. 现状盘点（组件树、状态、样式、i18n、selftest）

### 2.1 组件树

```text
App / renderer shell
└─ LocalWorkbench                       apps/executor-desktop/src/renderer/pages/LocalWorkbench.tsx:325-625
   ├─ WorkbenchHeader                   local-agent/components/WorkbenchHeader.tsx:60-214
   │  ├─ model select / usage / connection pill
   │  ├─ pending approvals badge
   │  └─ new session / settings / rail toggle
   ├─ ConnectionPanel popover           LocalWorkbench.tsx:452-478
   └─ .localwb-grid                     LocalWorkbench.tsx:480-622
      ├─ SessionRail                    components/SessionRail.tsx:644-960
      │  ├─ new / search / status chips (165-191, 864-894)
      │  ├─ rail error / empty (896-943)
      │  ├─ SessionRow ×N               (416-642)
      │  └─ advanced operations (947-957)
      ├─ .wb-main                       LocalWorkbench.tsx:527-596
      │  ├─ skeleton / MainLoadError / FilteredOutMain
      │  ├─ ConversationPane            components/ConversationPane.tsx:176-1146
      │  │  ├─ session head (617-643)
      │  │  ├─ notices / failure / stall / recovery (654-753)
      │  │  ├─ turns: Message / Ask / Receipt / Empty (755-791)
      │  │  ├─ result actions / change entry (793-858)
      │  │  ├─ approvals anchor: card / queue / decided (860-913)
      │  │  ├─ working row + execution details (915-986)
      │  │  ├─ jump-latest (990-998)
      │  │  └─ composer: chips / textarea / file picker / send+cancel (1000-1133)
      │  └─ WorkbenchLanding            components/WorkbenchLanding.tsx:63-338
      └─ SessionInspector                components/SessionInspector.tsx:425-647
         ├─ tablist: overview / execution / files / artifacts / approvals
         ├─ OverviewContent / ApprovalHistory / ApprovalsContent
         ├─ SessionInspectorExecution    components/SessionInspectorExecution.tsx:39-91
         ├─ FilesContent                 SessionInspector.tsx:200-307
         └─ SessionInspectorArtifacts
```

### 2.2 状态模型

控制器：`components/useLocalWorkbenchController.ts:402-691`。

- 原始状态：`sessions`、`everHadSessions`、`selectedId`、`detail`、`providers`、`goal`、`workspace`、`recentWorkspaces`、`model`、`message`、`listError`、`providerError`、`detailError`、`actionError`、`busy`、`actingKey`、`drawer`、`confirmDeleteId`、`expanded`、`query`、`showDeleted`、`bootstrapLoading`、`sessionsLoaded`、`execConfig`（403-455）。
- 并发/竞态 ref：`selectedRef`、`showDeletedRef`、`knownSessionIdsRef`、`autoSelectedIdRef`、`detailVersionRef`、`listRequestIdRef`、`createInFlightRef`、`eventSessionsRef`（457-475）。
- 视图态落 `sessionStorage`，键 `localwb.v1.*`（252-270）；写入于 687-691。
- 文件上下文由 `useWorkspaceFileContext` 提供，通过 `conversationFileBridge` 模块级桥接给 ConversationPane（485-495, 70-72）。
- 派生：`models`、`selectedProvider`、`activeSession`、`approvals`（pending 在前）、`steps`、`bridgeOk`、`relayHint`、`execOff`、`visibleSessions`、`guide`（496-518）。
- 页面自身状态：`statusFilter`（`LocalWorkbench.tsx:349`）、`connectionOpen`（338）、`inspectorTab`（331）、`configInvalid`（341）。
- ConversationPane 本地状态：`executionOpen/page`、`forkBusy/error/stepId`、`rewindTarget/busy/result`、`atBottom/newCount`、`approvalCursor`、`receipt`、`filePickerOpen`、`copyFeedback`、多个 ref（201-230）。

领域类型：`types.ts:9-16` 会话状态 7 档；`types.ts:95-110` step；`types.ts:112-121` approval；`types.ts:123-143` session；`types.ts:145-146` 列表摘要不含 steps/approvals。

纯函数：`view-model.ts:64-101` 摘要/排序/合并/审批顺序；`:108-115` 步骤排序；`:201-207` active/terminal 判据；`:328-355` 运行阶段；`:404+` 失败卡；`:1151-1166` 消息种类投影。`api.ts:77-126` 搜索/状态筛选/facet 计数；`conversation/scroll-anchors.ts:16-70` 滚动与审批可见性纯函数。

### 2.3 样式 token、断点与暗色

- 工作台自定义尺寸：`local-workbench.css:7-16` 中 `--wb-rail-w:280px`、`--wb-inspector-drawer-w:400px`、`--wb-rail-drawer-w:340px`、`--wb-content-max:780px`。
- 网格：`:151-158` 固定两列 `280px + 1fr`；Inspector 是 `:627-636` 绝对定位抽屉。
- 响应式：`:836-865` 1200/899；`:447-455` 高度 600；`:370-372` 720；`:941` 与 `:998-1019` 560；`:880-885` reduced motion。JS 侧 `LocalWorkbench.tsx:337` 用 `max-width:899px` 决定是否把 rail 变抽屉；CSS/JS 共用 899 断点，但题目要求的 1440/1024/760/375 需要在 spec 中显式映射。
- 亮色品牌/状态色：`tokens.css:63-145`，主色/强调色 `#15803d`，绿 `#16a34a`，黄 `#d97706`，红 `#dc2626`，蓝 `#2563eb`。
- 暗色：`tokens.css:247-329`，`--color-primary/--accent/--green` 均为 `#4ade80`，`--yellow:#fbbf24`，`--red:#f87171`，`--blue:#60a5fa`。高亮绿同时承担“品牌、主按钮、选中态、成功态、焦点”五种语义，是视觉噪声的根源。
- 主按钮：`components.css:49-72` `.btn-primary/.btn-success` 使用 `var(--accent)` 实底；工作台多个位置复用，导致亮绿按钮在 1440/375 截图中成为最强信号。

### 2.4 i18n 来源

- `texts.ts`：`lt()` 的 ZH/EN 表，涵盖 `localWb2.*` 与 `localWb4.*`（主区、审批、rail、Inspector、错误恢复等）。
- `texts-session.ts`：`tSession()` 会话留存/向导/操作（ZH/EN 双表）。
- 领域文案：`texts-connect.ts`、`texts-context.ts`、`texts-diag.ts`、`texts-revert.ts`、`texts-result.ts`、`texts-workspace.ts`、`connect-render.locale.ts`。
- 通用 `t()` 来自 renderer `i18n.createCfgTexts`，在 `shared.tsx:42` 附近封装。
- 缺键策略：缺键回退键名，`workbench-ux.selftest.mjs:38-92` 用真 `lt()` 校验 42 个键在 zh/en 两侧均解析且不同。
- 试点切片不新增文案键，复用现有 `localWb4.approval.*`、`localWb2.approval.*`、`localWb4.action.*`；完整改版若新增状态名需成对补 `texts.ts` 并跑 `check:i18n`。

### 2.5 现有 selftest 覆盖

| 文件 | 覆盖 | 备注 |
|---|---|---|
| `workbench-ux.selftest.mjs` | i18n 42 键、主区 filtered-out、加载错误、rail inert/aria-hidden、roving tabindex、滚动锚点、消息分段、LogViewer、Inspector 五 tab 键盘循环 | 头部注释明确真 DOM/焦点由 `e2e/workbench-ux.spec.js` 覆盖；本轮已实测通过 |
| `wb-ia.selftest.mjs` | 首屏启动、quick card、缺项动作、唯一审批卡与执行折叠、queue、失败根因、composer 文件弹层、chips、改动入口、结果动作、连接 aria | 11 cases；本轮已实测通过 |
| `local-agent.selftest.mjs` | view-model、preload 投影、DK-01/DK-06，并在 938 导入 `workbench-ux`、940 导入 `perf-progressive` | `test:renderer` 入口之一 |
| `renderer.selftest.mjs:2404` | 导入 `wb-ia.selftest.mjs` | `test:renderer` 入口之一 |
| 其它相邻 | `session-filter.selftest.mjs`、`pending-approvals.selftest.mjs`、`first-run-workbench.selftest.mjs`、`offline-diag.selftest.mjs`、`connection-state.selftest.mjs`、`perf-progressive.selftest.mjs`、`revert-ui.selftest.mjs`、`rewind-ui.selftest.mjs` | 试点只需跑与审批卡相关的两个 + renderer typecheck/build，见第 9 节 |

---

## 3. 当前设计的真实问题（截图/源码证据）

### 3.1 信息架构：主区宽屏浪费，Inspector 以遮罩盖掉上下文

- 1440 截图：左栏 280px、主内容 780px 居中，右侧约 300px 空白；检查器打开时整个主区被压暗，见 `dialog-workbench-inspector-1440x900-en-dark.png`。源码：`local-workbench.css:151-158,477-480,627-636`。
- 检查器 5 个 tab 挤在 400px 抽屉，`Approvals & events` 标签在截图中接近截断；文件 tab 每行都跟一个 `Open containing folder`，路径被压窄（`workbench-inspector-files-1440x900-en-dark.png`）。源码：`SessionInspector.tsx:559-577,221-235`。
- 1024/760 截图中全局 tab bar 折成两行、工作台 header 又占一行；375 是测试强制视口，产品 `minWidth=760`（既有审计 `client-ui-r20/english-dark-audit.md:165-171`）。工作台自身在 375 仍有 session header 与 composer 双行挤压。

### 3.2 对话流：没有按 turn 分组，审批与执行被推到末尾

- `ConversationPane.tsx:755-791` 只把 `user/assistant/ask/receipt` 平铺；没有把一次用户意图、助手回答、工具执行和审批归到同一轮。
- `ConversationPane.tsx:860-913` 的审批锚点固定放在全部消息后；`ConversationPane.tsx:932-986` 把所有 step 收进一个 `View activity (N items)`。1440 审批截图里对话只有 1 条用户消息，审批卡却与执行状态分离。
- 失败卡在 `ConversationPane.tsx:705-733` 插入消息之前，375 截图中“这一步没能完成”在用户消息上方，时间顺序被倒置；同时 `Off duty` 状态 chip 与 title 争抢同一行。
- 完成态 action row（793-828）与改动入口（830-858）是两个分离条，用户需要二次理解“产物”和“改动”的关系。

### 3.3 审批卡：语义过弱、颜色过响

- 当前卡：`ConversationStep.tsx:212-327` 只有“Needs your confirmation / Confirm below to continue / action title / impact / scope select / Allow once / Deny / technical details”。没有风险等级、过期时间、creator/resolver、终态 reason；终态仍复用同一类卡片（319-323）。
- 视觉：`local-workbench.css:533-556` 整块 `var(--yellow-bg)` + `--yellow-border`；主按钮 `.btn-primary` 在暗色是 `#4ade80`（`tokens.css:292-299`），琥珀底上叠亮绿主按钮。375 截图里卡高约 140px，标题、说明、范围、按钮、技术细节全部争抢注意力。
- 审批队列与回执已有实现（`ConversationPane.tsx:873-885`），但截图与当前 IA 没有把它们组织成“当前待办 1/N / 下一项 / 已处理历史”的清晰流。

### 3.4 Composer：状态未显式化，文件与禁用原因分散

- `ConversationPane.tsx:1025-1040` textarea 只按 `!activeSession || busy` 禁用；发送按钮按 `sendBlockedByApproval` 禁用（252-254,1115-1126）；等待审批时用户可以继续输入但不能发送，提示在 hint 与“Jump to approval”里（1041-1049）。
- 文件 chips（1001-1024）与 picker（1050-1113）可用，但 picker 用内联 `style` 定位，键盘闭环靠 hook；没有 drag/paste、没有 draft 对象、没有“移除 chip 后焦点落到相邻 chip/输入框”的明确模型。
- 快捷键只有 Ctrl/Cmd+Enter（1033-1039）；未见 IME composing/keyCode 229 防护，也未见 send/stop 单键切换。

### 3.5 空/加载/错误/离线：状态优先级与文案

- `error-workbench-1440x900-en-dark.png`：左栏两张错误卡都显示内部码 `local_agent_failed`，同时下面还出现 `No matching sessions`；主区 landing 正常。源码显示 rail 错误与空态分别来自 `SessionRail.tsx:896-943`，但截图证明二者在错误夹具下仍可能同屏出现。既有审计 `client-ui-r20/english-dark-audit.md:47` 已记录 EN-03。
- `loading-workbench-1440x900-en-dark.png` 只有 3 条通用骨架线（`LocalWorkbench.tsx:528-533`、`SessionRail.tsx:850-859`），没有模拟 rail 行/对话气泡/检查器区块形状。
- 连接 pill 在 1440/1024 显示 `Works offline · runs locally`，但这是“本地可用、中台未连”的正常态（`LocalWorkbench.tsx:416-419`），不应与错误用同一视觉重量；连接面板是 popover（`452-478`）。
- 错误卡技术上已有 action plan（660-694），但状态名/原因/下一步未形成统一状态机。

### 3.6 颜色、密度与可达性

- 亮绿承担太多语义：`Workbench` 全局 tab、rail `New task`、header `New task`、approve、export hint、status dot 等。参考 `tokens.css:68-77,119-145,250-259,292-321` 与 `components.css:49-72`。
- 正文 11–13px 过多：`--fs-xs:11px`、`--fs-sm:12px`、`--fs-base:13px`（`tokens.css:190-198`），Inspector 的 5 tab、文件列表、审批技术细节都依赖 11px。
- 已有优点必须保留：roving tabindex（`workbench-ux.selftest.mjs:286-420`）、focus-visible、`:focus-visible` 多处、reduced-motion（`local-workbench.css:880-885`）、aria-live 状态。重设计不能把这些回归掉。

---

## 4. 参考库逐字核对与迁移（7 个主题）

> 方法：先读 `/Users/zou/project/opensource/notes/速查.md` 与 10 份既有 notes 避重；再执行 `python3 tools/refsearch.py ... -k 10`（必要时 `--only`、`--kind doc`、`--per-repo 0`）；命中后用 codegraph/read 看逐字实现。下列证据均来自只读 L3 的逐字源码/文档核对，路径用代号化表示。

### 主题① 会话列表 / 分组 / 搜索

- 命令：`python3 tools/refsearch.py "会话列表怎么按最近活跃排序和显示状态" --en "session list recent active status sort" -k 10`
  - `R6:src/gateway/session-list-order.ts:27-80`：逐字 `sortBy === "activity" ? sessionActivityTimestamp(entry) : entry[sortBy]`、`if (aPinnedAt !== bPinnedAt) return bPinnedAt - aPinnedAt`、`sessionKey` 字典序兜底。模式：pinned → activityAt → stable key 三段排序。
- 命令：`python3 tools/refsearch.py "会话按主题分组置顶活跃标签筛选" --en "conversation group by topic pin active filter tag" -k 10`
  - `R1:packages/desktop/src/renderer/src/conversation-list-items.ts:56-125,160-203`：逐字 `type ListItem = conversation | discussion | task`、`groupActivity(...){ awaiting, failed, unseen, running }`、`const pinned = sorted.filter(itemPinned)`。模式：统一行模型 + 派生状态 + 分组/置顶。
  - `R4:webui/src/components/session/active-panel-model.ts:9-149`：逐字注释 `Union within the same dimension, intersection across dimensions`；模式：同维度并集、跨维度交集、facet 计数。
- 命令：`python3 tools/refsearch.py "会话搜索按标题关键词和消息内容过滤" --en "session search title keyword message filter" -k 10`
  - `R6:src/gateway/session-list-filters.ts:199-469`、`R6:src/shared/session-search-text.ts:4-16`：逐字 `normalize("NFC").replace(/[\p{P}\s]+/gu, " ")`、`searchTitlesOnly`、status 词参与匹配。模式：多字段归一化搜索 + 仅标题模式。
- 迁移：rail 定义 `ListRow`/`activityAt/pinnedAt`；搜索覆盖 title/goal/workspace/model/status，保留“仅标题”开关；facet chips 显示动态计数；pinned 区折叠但搜索时强制展开。**依据=R6/R1/R4；具体取舍=我方判断：本仓不引入新 IPC 字段，pinned 先用 renderer 本地视图态。**

### 主题② 对话流 / 消息分组 / 时间线

- 命令：`python3 tools/refsearch.py "对话消息按时间线分组与流式输出" --en "chat message grouping timeline streaming output" -k 10`
  - `R4:webui/src/lib/activity-timeline.ts:3-35,224-347`：逐字注释 `A turn is projected into ordered answer messages and collapsible activity runs. Folding changes presentation only; it never changes semantic order.`；`TurnUnit` 为 `activity | message`，带 `sourceMessageCount`。
- 命令：`python3 tools/refsearch.py "流式输出逐字渲染 思考过程步骤折叠" --en "streaming text chunk thinking collapse accordion tool call fold" -k 10`
  - `R4:webui/src/lib/streaming-reveal.ts:30-51,82-192`：`Intl.Segmenter` + CJK 单字揭示 + `complete:false` 尾片段。
  - `R2:dashboard/src/components/chat/message_list_comps/ReasoningTimeline.vue:26-32,60-79,105-174`：`think` 与 `tool_call` 交织，think 默认只显第一行，工具三态 running/done/interrupted。
  - `R6:src/gateway/chat-history-response-page.ts:28-104`：同 seq 相邻行成组，`omission.omittedCount`。
- 命令：`python3 tools/refsearch.py "消息错误重放重试 自动滚动到底部锚点" --en "error retry replay message scroll anchor autoscroll sticky bottom" -k 10`
  - `R4:webui/src/components/thread/ThreadViewport.tsx:94-114,172-183,293-303`：`NEAR_BOTTOM_PX=48`、`HistoryScrollAnchor { identity, offsetTop, scrollTop }`、scroll-to-bottom 对齐内容末端。
  - `R4:tui/src/rendering/transcript.ts:381-399,427-469`：`failedTurnIds` 幂等、`deliveryFailure` 中途追加错误行、`finishStream` 原地定稿保住锚点。
- 迁移：新增 `ConversationTurnUnit` 纯投影；activity 折叠计数；错误按 turnId 去重；流式错误不拆正在运行的答案；滚动锚点按 activity 单元边界；减少动效时整段直出。**依据=R4/R2/R6；我方判断：客户端已有 `LocalStep.seq`，不新增协议字段。**

### 主题③ 审批 / intervention 卡片

- 命令：`python3 tools/refsearch.py "风险提示 授权范围展示 用户确认" --en "risk warning authorization scope confirm" -k 10`
  - `R6:src/infra/approval-view-model.ts:27-162`：逐字 `ApprovalPhase = pending | resolved | expired`、`metadata: Scope/Agent/CWD/Host`、`allowedDecisions`、`expiresAtMs`。
  - `R6:src/infra/approval-presentation.ts:64-140`：severity 归一 `info|warning|critical`，默认 warning；`deny` 强制保留。
  - `R6:ui/src/pages/approvals/approval-history-row.tsx:19-68,115-143`：终态 tone 与 reason label 映射。
- 命令：`python3 tools/refsearch.py "聊天审批卡 允许一次 本次会话 拒绝原因 命令折叠" --en "chat approval card allow once session deny reason command block" -k 10 --only R1,R4`
  - `R1:packages/desktop/src/renderer/src/components/ChatRequestCards.tsx:143-161,207-293`：`DECISION_ORDER = [allow, allowForSession, deny]`，deny 固定最后并聚焦理由输入，`role="radiogroup"`，Enter 提交。
  - `R1:packages/mobile/src/components/command-block.tsx:8-39` 注释逐字：`Nobody allows a command they could not read in full.` 长命令折叠但可展开全文。
- 命令：`python3 tools/refsearch.py "危险确认弹窗 默认取消 勾选选项" --en "danger confirm dialog default cancel checkbox" -k 10 --only R1`
  - `R1:packages/desktop/src/renderer/src/components/ConfirmDialog.tsx:7-43`：问题作标题/后果作正文；danger 默认安全焦点，Esc 一律取消。
- 迁移：卡片 view-model 增加 phase/terminal/reason/allowedDecisions/scopeSummary/warningText/severity；风险分级用形状+文字+颜色；deny 恒可用；长命令可展开；撤销后旧卡失效。**依据=R6/R1；我方判断：本轮仅做展示与状态映射，不承诺过期/撤销后端语义。**

### 主题④ Composer / 附件 / 发送 / 禁用态

- 命令：`python3 tools/refsearch.py "聊天输入框 草稿 状态 清空 附件列表" --en "chat composer draft state clear attachments shortcut send" -k 10 --only R1,R2,R4,R6`
  - `R1:packages/desktop/src/renderer/src/components/ChatComposer.tsx:329-351`：每会话 draft，包含 text/images/quotes，`saveComposerDraft(...)`。
  - `R4:webui/src/lib/composer-draft.ts:38-45`：`ComposerDraft { text, attachments, anchors?, sessionMentions, quotedContext }`。
- 命令：`python3 tools/refsearch.py "输入框附件 chips 发送按钮 禁用态" --en "composer input attachment chips send button disabled state" -k 10`
  - `R4:webui/src/components/thread/ComposerAttachments.tsx:76-163`：chip 是 button，Delete/Backspace/Enter/Space 删除，同步移除正文锚点，焦点移到相邻 chip 或 textarea。
- 命令：`python3 tools/refsearch.py "快捷键发送 回车换行 Cmd Enter 中断生成 停止输出" --en "keyboard shortcut send enter shift enter stop generation abort streaming" -k 10`
  - `R1:packages/desktop/src/renderer/src/components/ChatComposer.tsx:476-477,699-705,866-873`：`canSend` 是派生状态，`sendRow` 含 send/interrupt/queue/steer，按钮 send⇄stop 切换。
  - `R4:webui/src/components/thread/ThreadComposer.tsx:939-977`：IME `isComposing/keyCode===229` 防护，Shift+Enter 换行，粗指针键盘保守处理。
- 迁移：定义 `composerState = idle | blocked | preparing | working | stopping | awaiting`；发送按钮按状态变 Send/Sending/Stop/Blocked 并显示原因；草稿含附件 ref 和 anchor；chip 键盘删除并还原焦点。**依据=R1/R4；我方判断：不复制 R6 的上传/媒体管线，客户端仍用现有 workspace file context。**

### 主题⑤ 右侧上下文检查器

- 命令：`python3 tools/refsearch.py "右侧上下文检查器 文件上下文 审批详情 执行轨迹 工件 会话元数据 inspector tab 信息架构" --en "inspector right sidebar context panel file context approval details execution trace artifacts session metadata tabs" -k 10`
  - `R1:packages/desktop/src/renderer/src/components/Inspector.tsx:115-183`：显式 `InspectorTab` 联合类型，`TAB_LABEL/TAB_ICON`，tab 上 `count` 与 attention dot。
  - `R1:packages/desktop/src/renderer/src/inspector-file.ts:4-12,48-55`：`InspectorFile { kind,id,project,file,revision,edit }`，最长项目目录匹配。
  - `R4:webui/src/components/thread/ContextInspector.tsx:28-90,175-183`：snapshots/replay 与当前 usage 解耦，侧栏与大面板复用内容。
- 命令：`python3 tools/refsearch.py "文件上下文 工件产物 输出文件 预览" --en "file context artifacts outputs preview workspace files" -k 10`
  - `R4:webui/src/components/FilePreviewPanelView.tsx:16-57,128-149`：`loading | error | ready` 显式状态、preview/source 切换、截断提示。
- 命令：`python3 tools/refsearch.py "审批详情 工具调用执行轨迹 时间线 日志" --en "approval details tool call execution trace timeline logs" -k 10`
  - `R6:src/infra/approval-view-model.ts:27-142`：审批元数据/命令预览/动作描述符；R4/R6 上下文与工件校验。
- 迁移：统一 `inspectorTarget` 对象，tab 由配置表生成；文件行只显示文件名+状态，操作收进 hover/溢出；预览三态；执行 tab 显示汇总而非重复 StepRow 墙；审批详情与轨迹共用 approvalId。**依据=R1/R4/R6；我方判断：1440 停靠、1024 以下抽屉，是我方为 Electron 窗口做的布局决策。**

### 主题⑥ 空 / 加载 / 错误 / 离线

- 命令：`python3 tools/refsearch.py "空状态 加载中 错误提示 离线 重连" --en "empty loading error offline reconnect" -k 10 --per-repo 0`
  - `R4:webui/src/hooks/useGatewayOfflineState.ts:5-77`、`R4:webui/src/components/GatewayOfflineBanner.tsx:8-69`：`GATEWAY_OFFLINE_BANNER_DELAY_MS=2_000`，重连中 info，持续离线 error + retry。
  - `R1:packages/desktop/src/renderer/src/components/SettingsEmptyState.tsx:3-13`：icon/title/children/actions 四件套。
  - `R2:dashboard/src/components/chat/ChatLoadError.vue:1-26`：`role="alert"`、retry 按钮自带 loading。
  - `R1:packages/mobile/src/session.ts:79-114,278-295,512-533`、`R1:packages/mobile/src/offline-alerts.ts:4-165`：`LinkStatus`、退避 `[1s,2s,5s,10s,30s]`、断网提示与恢复提示成对、generation 防旧提示。
  - `R4:tui/src/client/connection.ts:4-9,21-26,60-144`：错误 `retryable` 与安全原因枚举。
  - `R2:dashboard/src/composables/useChatVoice.ts:68-93,141-158`：toast 错误带 configure action，epoch 防旧响应。
- 迁移：状态优先级 = bootstrap loading → load error → filtered empty → session empty/error；loading 骨架与真实面板同构；错误带“重试/配置/关闭”且 loading 中禁重复；离线 2s 宽限、reason 枚举、重连/日志动作；恢复提示成对。**依据=R4/R1/R2；我方判断：本仓连接语义是“本地可用、中台未连”，不应把 offline pill 当故障。**

### 主题⑦ 暗色 / 响应式 / 键盘可达

- 命令：`python3 tools/refsearch.py "暗色主题 高对比 状态色 css 变量" --en "dark theme high contrast status color css variables" -k 10 --only R1,R2,R4,R6 --per-repo 0`
  - `R1:packages/desktop/src/renderer/src/styles.css:274-277`：`prefers-color-scheme` 默认 + `[data-theme='dark']` 显式覆盖。
  - `R1:packages/desktop/src/renderer/src/plugin-page-theme.ts:4-7,40-45`：token 名清单 + `getComputedStyle(probe).color` 解析实色。
- 命令：`python3 tools/refsearch.py "响应式断点 窄屏 布局 媒体查询" --en "responsive breakpoints media query narrow screen layout" -k 10 --only R1,R2,R4,R6 --per-repo 0`
  - `R1:packages/desktop/src/renderer/src/components/settings-page.css:209-247`：容器查询 `settings-content (max-width:680px)` + 1280/760/540 窗口断点。
  - `R4:webui/src/hooks/useMediaQuery.ts:3-29`：`matchMedia + change` 统一 hook。
- 命令：`python3 tools/refsearch.py "键盘焦点可见样式 outline" --en "focus-visible CSS outline keyboard focus" -k 10 --only R1,R2,R4,R6 --per-repo 0 --kind code`
  - `R4:webui/src/lib/focus-modality.ts:1-109`、`R4:webui/src/globals.css:53-56,150-181`：2px `:focus-visible`，指针模态才隐藏非文本控件轮廓。
  - `R6:apps/linux/ui/theme.css:196-208`、`R1:.../settings-page.css:69-70`：统一焦点环。
- 命令：`python3 tools/refsearch.py "减少动效偏好 CSS 媒体查询" --en "prefers-reduced-motion CSS media query animate" -k 10 --only R1,R2,R4,R6 --per-repo 0 --kind code`
  - `R1:packages/desktop/src/renderer/src/reduced-motion.ts:3-12`、`R4:webui/src/components/ui/motion-primitives.tsx:21-25,53-61`：CSS 全局关动画 + JS 组件静态降级。
- 命令：`python3 tools/refsearch.py "实时区域播报 无障碍" --en "aria-live region announce screen reader" -k 10 --only R1,R2,R4,R6 --per-repo 0 --kind code`
  - `R1:.../file-search-panel.ts:89`、`R1:.../ChatDelegationCard.tsx:40,71`：结果数 `role=status aria-live=polite`，每秒计时 `aria-live=off`。
- 迁移：布局用容器查询优先、窗口断点兜底；focus ring/aria-live/reduced-motion 四断点一致；状态不只靠颜色，必须配文字/图标/形状。**依据=R1/R4/R6；我方判断：把 R1 的 1280/760/540 映射到本仓 1440/1024/760/375 审计矩阵。**

---

## 5. 目标 IA 与断点

### 5.1 断点矩阵

| 视口 | 布局 | 会话栏 | 对话区 | Inspector | 关键约束 |
|---|---|---|---|---|---|
| 1440×900 | **三栏常驻**：`264px / 1fr / 340px`；Inspector 打开时才占第三栏 | 常驻，宽度 264；可折叠到图标栏 | `minmax(0,1fr)`，内容最大 760，居中 | 停靠右栏，无 backdrop、不 inert 主区；tab/内容独立滚动 | 保留 header 56px；审批卡在对话中可见，不因 Inspector 打开被遮挡 |
| 1024×700 | **两栏**：`248px / 1fr` | 常驻 | 内容最大 760，实际约 740 | 右侧 overlay drawer 380px，带 backdrop 与焦点闭环 | header 隐藏 model/usage 标签；rail 分组标题与 chips 不换行溢出 |
| 760×700 | **单栏 + drawer** | 抽屉 320px（90vw 上限） | 全宽，composer 固定底部 | 抽屉优先；同时只允许一个 drawer | header 单行；session head 标题与状态分行；审批卡顶对齐留 24px |
| 375×812 | **单栏 + 全屏面板** | rail 变全宽抽屉/底部 sheet | 全宽；composer 两行但 actions 常驻 | Inspector 全宽 sheet | 375 为强制审计视口；全局 shell tab bar 折行属 shell 边界，需另任务；本任务保证工作台内部无横向溢出、标题可两行、按钮可点 |

CSS 建议：`--wb-rail-w:264px`、`--wb-inspector-w:340px`、`--wb-content-max:760px`；`@media (min-width:1280px)` 三栏；`(max-width:1279px)` 两栏；`(max-width:899px)` 单栏 drawer；`(max-width:560px)` 全宽 sheet。JS `useMediaQuery` 与 CSS 断点必须共用常量，避免 `899` 与 `900` 边界漂移。

### 5.2 三栏文字线框

Before（现状 1440）：

```text
┌ global tabs ───────────────────────────────────────────────┐
│ header: brand | model | usage | green conn | green New | ⚙ │
├──────────────┬──────────────────────────────────────────────┤
│ green New    │ session head: [Failed][Off duty] title  [Details]
│ search       │ ┌ user bubble ─────────────────────────────┐ │
│ chips        │ │ Publish the front-end bundle             │ │
│ In progress  │ └──────────────────────────────────────────┘ │
│ Recent       │ [amber approval card + green Allow + red Deny]│
│ ...          │ [View activity (0 items)]                    │
│              │ ── huge blank ──                             │
│              │ composer: textarea / hint / files / Send     │
└──────────────┴──────────────────────────────────────────────┘
Inspector opens as shaded overlay on the right, covering main.
```

After（目标 1440，三栏）：

```text
┌ header: brand · model · conn (neutral) · [New task] · pending badge · ⋯ ─┐
├───────────────┬──────────────────────────────────┬──────────────────────┤
│ Sessions      │ Publish the front-end bundle     │ Session details      │
│ [search.....] │ [Needs decision] 04:51            │ [Overview][Files][App][Run]
│ All6 Rev1 ... │ ─ Run npm run deploy ─            │ ─ Context ─────────── │
│ PINNED        │ Scope: staging write · once       │ workspace acf-work   │
│ ● Publish...  │ Warning: write access...          │ model qwen...        │
│ ACTIVE        │ [Allow once] [Allow session] [Deny]│ ─ Approvals ──────── │
│ ● Quarterly...│ ▾ Command / technical details     │ pending 1 · history 2│
│ RECENT        │ ─ activity: 2 steps ─              │ ─ Files ──────────── │
│ ...           │ [composer] [Send] [Stop/Cancel]   │ README.md  [⋯]       │
└───────────────┴──────────────────────────────────┴──────────────────────┘
```

### 5.3 关键组件 before/after 线框

**会话行**

```text
Before: [●] Publish the front-end... [Needs review] 3m ago [⋯]
After:  [shield-badge] Publish the front-end bundle         3m
                       waiting · 1 approval · acf-work     [⋯]
```

- 状态用颜色 + 图标 + 文本；分组标题带计数；hover 才露出 pin/export/delete，键盘 Shift+F10 仍可打开菜单（保持现有行为）。

**对话 turn**

```text
Before:
[user] Publish the front-end bundle
[amber approval card, after all turns]
[View activity (2 items)]

After:
┌ Turn 04:51 ─────────────────────────────────────────────┐
│ You  Publish the front-end bundle                       │
│ Agent  I will run the staging deploy after your approval│
│ ┌ intervention · needs decision · once ──────────────┐  │
│ │ Run npm run deploy                                 │  │
│ │ Scope   once   Target   staging   Risk   write     │  │
│ │ [Allow once] [Allow session] [Deny]                │  │
│ └────────────────────────────────────────────────────┘  │
│ ▸ 2 activity steps · 4s                                 │
└─────────────────────────────────────────────────────────┘
```

**审批卡**

```text
Before (amber fill):
[Needs your confirmation]                         04:51
Confirm below to continue.
Run npm run deploy
Affects: Write access...
Scope [once▾]  [green Allow once] [red Deny]
▸ Technical details

After (neutral surface, amber rail):
║ NEEDS DECISION · write                           04:51
  Run npm run deploy
  Scope: this time only · Target: staging dir · Risk: write access
  [Allow once] [Allow this session] [Deny]
  ▸ Command & technical details        expires: — (if available)
```

**Composer**

```text
Before:
Continue the conversation...
hint: Ctrl/⌘+Enter · Shift+Enter     [Add files] [disabled Send] [Cancel]

After:
[file chip README.md ×] [file chip out/report.csv ×]
Type a follow-up…                         ⌘⏎ send · ⇧⏎ newline
[Attach ▾]                         [Send ▾] [Stop] / [Blocked: approve pending]
```

- 主按钮按 `composerState` 变形；禁用时 `title`/`aria-describedby` 说明原因；附件 chip 可键盘删除；文件来源仍走现有 workspace bridge。

**Inspector**

```text
Before: 5 equal tabs in 400px; Files shows checkbox + long path + button per row.
After:  [Overview][Files 3][Approvals 1][Run 2][Artifacts]
        Files: [✓] README.md                         [⋯]
               [ ] out/report.csv                   [⋯]
               [ ] out/summary.md                   [⋯]
               Prev 4,000 chars · 3 files · injected 1.2k chars
        Preview: markdown | source, truncated notice, open folder from ⋯
```

---

## 6. 交互与状态契约

### 6.1 审批卡

- 展示 view-model（renderer 本地派生）：`phase: pending|resolved|expired`、`terminalStatus: allowed|denied|expired|cancelled`、`terminalReason`、`allowedDecisions`、`scopeSummary`、`warningText`、`severity: info|warning|critical`、`expiresAtMs?`、`resolvedBy?`、`requestId/key`。
- 交互：
  - pending 时 `Allow once` 为唯一主按钮；`Allow session` / `Allow workspace` 为次级；`Deny` 永远可用，选中后内联理由输入，再点一次确认；Esc 取消确认并聚焦 Deny（保持现有 `ConversationStep.tsx:228-238,291-308`）。
  - 动作前检查 `phase===pending` 与 `actingKey`，重复点击禁用；提交参数保持 `{scope}` / `{reason}`。
  - 长命令/技术细节默认折叠，但截断必须明示并可展开全文；危险级动作默认焦点在安全项。
  - 终态卡用中性底 + 状态点/标签，不再复用待审批主操作；历史卡显示 decision/reason/time。
- 本轮不做：后端过期/撤销、`expiresAtMs` 协议、新 approval 数据源。若 payload 无这些字段，UI 不渲染假值。

### 6.2 会话时间线

- `ConversationTurnUnit = message | activity`，activity 带 `sourceMessageCount`、`startedAtMs/latencyMs`；由 `LocalStep.seq` 与 kind 纯函数派生，折叠只改 presentation。
- 错误按 `turnId`（可退化到 `stepId`/`key`）去重；流式中途错误内联，不拆掉正在生成的答案；完成态原地定稿保住滚动锚点。
- 滚动：近底 48px 自动跟随；离底显示“回到最新 · N 条”；向上加载历史/分页前记录 `(identity, offsetTop, scrollTop)`；展开 activity 用最小位移保首行可见。
- 状态 chip 放 header，但失败根因卡放在该 turn 内，不再倒置到用户消息上方。

### 6.3 Composer

- `composerState` 派生规则：
  - `blocked`: 缺 workspace/model/approval pending；说明具体原因并给“去审批/去配置”动作。
  - `preparing`: 正在读取附件/预算；发送禁用并 `aria-busy`。
  - `working`: 会话运行；主按钮变 Stop（当前 IPC 只有 cancel，则显示“取消”并调用现有 `onCancel`）。
  - `stopping`: 停止请求在途；禁止重复提交。
  - `idle`: 可发送；空输入/无附件时 Send disabled。
- 快捷键：`Cmd/Ctrl+Enter` 发送，`Shift+Enter` 换行；`isComposing`/keyCode 229 直接返回；`Escape` 只取消当前内联确认/关闭 picker，不误发。
- 草稿：按 sessionId 存 text + selectedPaths + inline anchor；发送成功后清草稿失败时保留；附件 chip 删除后焦点移到相邻 chip 或 textarea。

### 6.4 Inspector

- 单一 `inspectorTarget`：`{kind, sessionId, tab, path?, stepSeq?, approvalKey?, revision}`，所有跳转只改该对象与 tab；同一 target 不重复挂载。
- tab 由配置表生成，badge 来自真实派生数据：files 数量、pending approvals、activity steps、artifacts；为 0 不显示 badge。
- 文件预览 `loading|error|ready`；markdown 默认预览、可切 source；二进制显示大小与“无法预览”；截断显示总数与“打开源文件”；长路径只显 basename，hover/aria-label 给完整相对路径。
- 1440 停靠态不得 inert 主区；1024 以下抽屉态保持现有 `role=dialog`、`aria-modal`、Esc、Tab trap 与焦点归还。

### 6.5 空/加载/错误/离线

- 优先级：`bootstrapLoading` → `list/provider load error` → `filtered out` → `activeSession detail error` → `empty/no match` → normal。错误态禁止再叠“没有匹配会话”。
- 骨架至少模拟真实形状：rail 3 行 + separator，main 1 条用户气泡 + 1 条助手卡 + composer 占位。
- 错误条必须有：人话标题、安全原因、动作（retry/config/dismiss）、`role=alert`；重试中按钮 loading 且禁用。
- 连接：默认 `Works offline · runs locally` 用中性蓝点；真正不可达用 warn/error；2s 宽限防闪；重连中显示进度；持续失败给“立即重连 / 查看配置 / 日志”。文案只展示枚举原因，不回显 token/path/stack。

---

## 7. 视觉语言：具体 token 与状态色方案

### 7.1 原则

1. 绿色只表示“已成功/已完成”，不再做通用品牌动作色；工作台动作主色改为蓝色，审批语义用琥珀，阻断用红，运行中/信息用蓝。
2. 卡片默认中性表面；状态色只出现在 3px 左边轨、图标、chip、描边，不再整块铺高饱和底色。
3. 颜色不是唯一信号：状态同时有图标/形状/文字；焦点环统一 2px + 2px offset；减少动效时关闭 spin/blink/shimmer。

### 7.2 建议 token（写入 `.localwb` 作用域，避免改全局真值）

| token | Light | Dark | 用途 |
|---|---|---|---|
| `--wb-action-bg` | `#1d4ed8` | `#60a5fa` | primary 按钮背景；dark 配深色前景 |
| `--wb-action-fg` | `#ffffff` | `#07111f` | primary 按钮文字 |
| `--wb-action-bg-hover` | `#1e40af` | `#93c5fd` | hover |
| `--wb-action-border` | `#1d4ed8` | `#60a5fa` | focus/outline |
| `--wb-state-waiting` | `#b45309` | `#fbbf24` | 审批/等待语义前景 |
| `--wb-state-waiting-bg` | `#fff7ed` | `rgb(251 191 36 / .12)` | 状态 chip 背景 |
| `--wb-state-running` | `#1d4ed8` | `#93c5fd` | 运行中/信息 |
| `--wb-state-error` | `#b91c1c` | `#fca5a5` | 失败/阻断 |
| `--wb-state-success` | `#166534` | `#86efac` | 仅成功终态 |
| `--wb-card` | `#ffffff` | `#1e293b` | 卡片中性底 |
| `--wb-card-subtle` | `#f8fafc` | `#16202e` | 技术细节/内衬 |
| `--wb-rail-active` | `#e8f0fe` | `rgb(96 165 250 / .14)` | 选中会话行 |

- 保留现有 `--text/--text2/--text3` 层级；正文最小从 11px 提到 12px，仅元数据允许 11px。
- 对比：亮色按钮 `#1d4ed8` + 白字、暗色 `#60a5fa` + 深字均需由 UI audit 实测 ≥4.5:1；状态 chip 文本与背景同理；非文本描边 ≥3:1。若 audit 不达标，优先压暗亮色/压低暗色纯度，不用透明度叠加猜值。

### 7.3 审批卡 CSS 约束

```css
.localwb .wb-approval-card {
  background: var(--wb-card);
  border: 1px solid var(--border);
  border-left: 3px solid var(--wb-state-waiting);
}
.localwb .wb-approval-card .wb-approval-chip { color: var(--wb-state-waiting); background: var(--wb-state-waiting-bg); }
.localwb .wb-approval-card .btn-primary { background: var(--wb-action-bg); color: var(--wb-action-fg); border-color: var(--wb-action-border); }
.localwb .wb-approval-card.is-critical { border-left-color: var(--wb-state-error); }
```

试点只在本文件作用域覆盖；不改 `.btn-primary` 全局定义，避免波及其它页面。

---

## 8. i18n 与桌面特有约束

### 8.1 i18n

- 所有新增可见文案成对进 `texts.ts` ZH/EN；通用旧键走 `t()`，工作台新键走 `lt()`，会话旧键走 `tSession()`，诊断走 `tDiag()`，文件/上下文走 `tCtx()`。
- 文案键命名沿用 `localWb4.*`；审批状态键新增时需更新 `workbench-ux.selftest.mjs` 的 keys 数组并跑 `npm run check:i18n`。
- 禁止把 raw IPC code（如 `local_agent_failed`）直接上屏；用 `error-copy.ts`/`texts-diag.ts` 映射到安全原因。
- 语义文案要诚实：离线本地可用 ≠ 连接失败；二进制/截断要说明“未注入正文/仅显示前 N 字符”；只读权限要说明“不会运行代码，任务无法验证完成”。

### 8.2 Electron 桌面特有

- IPC 只读桥：`LocalStep` 不含完整 `toolArgs`；workspace root 在 session 里是 basename，绝对路径只在 pick 回传中出现；不得在 UI 伪造完整路径。
- 文件上下文：现有 `useWorkspaceFileContext` 提供 workspaceFiles/selectedPaths/preview；重设计只允许 renderer 使用主进程验证过的相对路径；不新增直接 `fs` 访问。
- 连接面板：本地执行与中台连接是两条状态；`relayReady`、`bridgeOk`、`execConfig` 分别决定 relay 模型、桥可用性、代码执行权限；UI 不得合并成一个布尔值。
- 窗口：375 是强制审计视口，原生 `minWidth=760`；三栏停靠只在 ≥1280 生效，避免 1024 下三栏挤压。
- 焦点：drawer 打开时主区 inert；关闭归还焦点；审批跳转必须关闭 drawer 后 `requestAnimationFrame` 聚焦审批卡；取消/拒绝聚焦回 composer/会话区（已有 DK-01 断言）。

---

## 9. 低风险试点切片提案（待一级确认，不派实现 L3）

### 9.1 切片范围

**审批卡呈现切片**（presentation-only）：

1. `apps/executor-desktop/src/renderer/local-agent/components/ConversationStep.tsx`：只改 `ConversationApprovalCard` 的 JSX 结构与 class/data props；**不改** `onDecide` 签名、scope 选项值、deny 两段确认、Esc 行为、现有 `data-testid`/关键 class（保持 selftest 定位）。
2. `apps/executor-desktop/src/renderer/styles/local-workbench.css`：只改 `.wb-approval-card*`、`.wb-approval-fields`、`.btn-danger-subtle` 的作用域样式，并新增 `.localwb` 作用域 token；不改全局 `tokens.css` / `components.css`。
3. 新增/复用：全部复用现有 i18n keys；不改 `texts.ts`、不改 `view-model.ts`、不改 IPC、不改 `types.ts`、不改 `ConversationPane.tsx`。

目标效果：把 1440/375 截图里的整块琥珀卡变为中性卡 + 琥珀左边轨/状态 chip + 蓝色主按钮；把动作摘要、影响对象、范围、风险提示分成 3 行；长技术细节仍折叠。

### 9.2 验证命令

```bash
cd /Users/zou/project/AutoCodeFlow

# 1) 现有行为回归（不新增测试即可跑）
node apps/executor-desktop/src/renderer/local-agent/wb-ia.selftest.mjs
node apps/executor-desktop/src/renderer/local-agent/workbench-ux.selftest.mjs

# 2) 类型与渲染产物
pnpm --filter executor-desktop typecheck:renderer
pnpm --filter executor-desktop build:renderer

# 3) 真机截图矩阵（前后各跑一次，复用既有夹具）
cd artifacts/verification/client-ui-r20/audit-en-dark
env -u ELECTRON_RUN_AS_NODE node probe-matrix.cjs
```

- 前图：`artifacts/verification/client-ui-r20/audit-en-dark/screens/workbench-1440x900-en-dark.png`、`workbench-375x812-en-dark.png`。
- 后图：同一命令输出到新目录/新 tag（实现时约定 `screens/workbench-*-approval-pilot-*.png`，不覆盖基线）；对比卡高、按钮色、文字裁切、`contrastCount.below45`、横向溢出。
- 若一级批准的是“只改 CSS 不动 JSX”的更窄版本，也可只跑 CSS + 截图；但信息层级收益较小，建议仍采用上述两文件切片。

### 9.3 风险与边界

| 风险 | 缓解 |
|---|---|
| 修改 `ConversationStep.tsx` 影响 `wb-ia` 对 `.btn-primary`/`.btn-danger-subtle` 的定位 | 保留 class 与 data-testid；selftest 必跑；不把按钮换成自定义标签 |
| CSS 作用域遗漏导致审批卡样式被全局 `.btn-primary` 覆盖 | 所有覆盖加 `.localwb` 祖先；截图矩阵检查 1440/375 暗色 |
| 视觉变好但语义未增强 | 本切片只承诺 presentation；view-model/phase/过期语义留后续任务，不谎称完成 |
| 真机截图依赖既有 `dist` | 先 `build:renderer`；截图是浏览器/真机级证据，命令输出保留 |
| 其它 agent 在途改动 | 实现前只取本任务两文件；集成前由一级统一审 diff |

### 9.4 后续切片顺序（非本轮授权）

1. P1：会话列表数据契约与 facet（D4）。
2. P2：对话 turn 投影 + activity 折叠（D1），需新增纯函数 selftest。
3. P3：Inspector 1440 三栏停靠 + tab 配置化（D3）。
4. P4：composer 状态机/草稿/附件（D5）。
5. P5：状态优先级与离线语义（D6）。

---

## 10. 复核清单

- 本次只读调研命令、命中路径、逐字证据：第 4 节。
- 现状文件:行号证据：第 2、3 节。
- 设计决策排序：第 1 节与第 5–8 节。
- 参考依据 vs 我方判断：第 4 节每条“依据/我方判断”标注。
- 试点：第 9 节，尚未实现。
- 真名泄漏检查：完成文档后运行 `python3 /Users/zou/project/opensource/tools/ref-leak-check.py`，结果写入完成回报。

---

## 11. R7/R8 补充校验（2026-12-17）

- 范围：只对三条核心决策 D1（turn 语义时间线）、D2（审批卡视觉）、D3（1440 三栏）做增量校验；不改试点代码。
- 方法：在 `/Users/zou/project/opensource` 真实执行 `python3 tools/refsearch.py ... -k 10`（均使用 R7/R8 代号过滤），命中后用 CodeGraph 在对应参考项目根目录逐字读源码；只用 R7/R8 代号，不写真名/owner/地址。
- 验收级别：参考库静态源码逐字核对，不是 AutoCodeFlow 真机/浏览器实测。

### 11.1 D1：支持，不需核心修正

检索命令：

```bash
python3 tools/refsearch.py "对话消息按轮次分组 语义时间线 message activity 折叠不改顺序" --en "chat turn timeline message activity collapse fold seq order" -k 10 --only R7,R8
python3 tools/refsearch.py "审批确认卡片内联在触发它的对话轮次位置 不作为末尾独立块" --en "approval confirmation card inline in triggering chat turn position not at end" -k 10 --only R7,R8
python3 tools/refsearch.py "错误按轮次 id 去重 幂等 失败重试 自动滚动到底部锚点 回到最新" --en "error dedup by turn id idempotent retry autoscroll bottom anchor jump latest" -k 10 --only R7,R8
```

逐字证据：

- `R8:packages/react-devtools/src/views/message/MessageTimeline.tsx:7-8,15-24,44-45`：`isThoughtPart = part.type === "reasoning" || part.type === "tool-call"`；按首个 `text` 把 parts 切成 `prefix/body`，并以 `ChainOfThought` 承载前缀 activity；`messageToolCount` 单独派生活动计数。直接支持“message + activity 展示单元”。
- `R8:packages/react-ag-ui/src/runtime/adapter/snapshot-turns.ts:53-58,77-80,104-109,168-174`：`opensTurn()` 由 text/tool-call 决定轮次边界；interrupts/pendingToolCallIds 折进同一 turn 的 metadata；`content` 用顺序拼接而非重排。支持“审批回到触发轮、折叠不改语义顺序”。
- `R8:packages/react-devtools/src/views/message/ChainOfThought.tsx:26-33,40-45`：`hasAwaitingTool()` 识别 `requires-action`、`approval.approved === undefined`、`interrupt`，并令 `defaultOpen = hasAwaitingTool(parts)`。建议在后续实现中补一条细化：**轮内含待审批/interrupt 时 activity 默认展开**；卡内技术细节仍可折叠。
- `R8:packages/react/src/primitives/thread/topAnchor/topAnchorTurn.ts:8-35`（CodeGraph 调用点 `ThreadViewport.tsx:104-146`）：锚点按 `(anchorId,targetId)` 保存，且仅当 target 仍是末尾轮时有效，否则清空。建议在 §6.2 的滚动锚点处补一条细化：**目标轮不再是末尾轮（被新轮取代/外部同步）时必须丢弃锚点 reserve**。
- `R8:packages/ui/src/components/react/…/elements/scroll-anchor.tsx:89,124-135`：`newCount = pinned ? 0 : count - seenCount` 与 “N new messages” 回到最新按钮，支持“回到最新 · N 条”。
- `R7:app/store/chat.ts:57-66`：工具数据挂在消息对象上，不是顶层平铺日志；与 turn 内 activity 相容。
- 缺口：`R7/R8` 未找到显式 `Set<turnId>` 去重集合；现有“错误按 turnId 幂等”的直接依据仍是 R4，R7/R8 属于相容但非新增见证。

判定：**支持**。D1 核心不改；只增加上述两条实施细化。

### 11.2 D2：支持；试点方向正确，不需追加修正切片

检索命令：

```bash
python3 tools/refsearch.py "审批确认卡片 允许拒绝 权限范围 风险" --en "approval confirmation card allow deny permission scope risk" -k 10 --only R7,R8
python3 tools/refsearch.py "主按钮颜色 状态色 chip 危险按钮 中性卡片 琥珀" --en "primary action button color status chip danger button neutral card amber warning" -k 10 --only R7,R8
python3 tools/refsearch.py "审批卡 中性底 状态轨 文字标签 风险分级 拒绝原因" --en "approval card neutral surface status rail chip severity label deny reason" -k 10 --only R7,R8 --per-repo 0 --kind doc
```

逐字证据：

- `R8:packages/ui/src/components/react/…/elements/approval-card.tsx:9,74-88,115-142,144-188,189-214`：`ApprovalState = "request" | "running" | "done" | "denied"`；根节点 `role="group"`、`data-variant`、`aria-labelledby/aria-describedby` 与中性 `paper` 表面；`command` 单独 mono 字段；`details` 用 `<dl>` 的 label/value 分层；pending 动作按 Deny → Always allow → Allow once 排列，终态换成 `role="status"` + 图标/文案。没有“整块高饱和底 + 亮绿主按钮”。
- `R8:packages/ui/src/components/react/…/elements/surfaces.tsx:8,21-25`：`paper = "bg-background border border-border/60 dark:bg-popover"`；主按钮来自主题 token `inkButton`，危险 variant 才转红。
- `R7:app/components/button.tsx:7,25-35` 与 `R7:app/components/ui-lib.tsx:48-52,324-372`：`ButtonType = "primary" | "danger" | null` 是按钮级 variant；`Card` 是中性容器；确认场景主/危是按钮属性，不铺色到卡片。
- 非阻塞差异：R8 主按钮不是“必须蓝”，蓝色仍是 §7.2 我方判断；R8 高危 variant 会把主按钮转红，而试点一律蓝主按钮 + 琥珀轨；R8 命令常显，试点沿用既有 `<details>` 折叠；R8 卡片有 `role/aria-*`，试点未补（只动 presentation，不改语义）。试点 `data-wb-approval-row="risk"` 行实际展示的是 `item.tool`，标签为“工具”，**不可对外称为 severity/risk level**；当前 LocalApproval 无 severity，不能伪造。
- 契约核对：`onDecide(key, decision, extras?)`、`{scope}`、`{reason}`、两段 deny、Esc 与关键 class/testid 未变。

判定：**支持**。R7/R8 不证明已批准的审批卡试点方向错误；试点保持 presentation-only。上述差异只作为后续可选增强，不构成本轮追加修正授权：若补语义 phase/severity/卡片 aria，应另开切片。

### 11.3 D3：需修正（局部）——从“常驻三栏”改为“条件停靠三栏”

检索命令：

```bash
python3 tools/refsearch.py "Web 单页工作台壳布局 侧边栏 主区 设置面板 响应式断点" --en "web app shell layout sidebar main settings panel responsive breakpoints" -k 10 --only R7,R8
python3 tools/refsearch.py "多栏常驻布局 窄屏抽屉 底部面板 遮罩 焦点陷阱" --en "three column layout responsive drawer sheet backdrop focus trap" -k 10 --only R7,R8
python3 tools/refsearch.py "检查器 tab 配置化 badge 计数 文件预览 loading error ready 三态" --en "inspector tabs config badge count file preview loading error ready states" -k 10 --only R7,R8
```

逐字证据：

- `R7:app/components/home.tsx:177-207`：`Artifacts`/`Settings` 是 `dynamic()` 路由页；壳层为 SideBar + WindowContent/Routes，没有第三停靠栏。
- `R7:app/components/home.module.scss:1-18,24-38,97-134`：`min-width:600px; max-width:1200px`；`--window-content-width: calc(100% - var(--sidebar-width))`；窄屏 `.sidebar { position:absolute; left:-100%; }`。R7 实测是两栏壳 + 窄屏抽屉。
- `R7:app/utils.ts:145-150`：`MOBILE_MAX_WIDTH = 600`，`width <= MOBILE_MAX_WIDTH`。
- `R8:packages/ui/src/hooks/use-mobile.ts:3-16`：`MOBILE_BREAKPOINT = 768`、`matchMedia("(max-width: 767px)")`；`R8:packages/ui/src/components/react/ui/base/sidebar.tsx:69-90,145-242` 桌面 open / 移动 openMobile 双状态、移动 Sheet、桌面 `hidden md:block` 与可折叠宽度。R8 提供的是“桌面侧栏 + 移动 sheet”，不是三栏先例。
- `R8:packages/docs-theme/src/site/sidebar.tsx:16-22,51-76`：`inert={!open && isMobile}`；桌面固定宽度。支持“仅抽屉未打开时 inert”。
- `R8:packages/ui/src/components/react/…/elements/tool-call-inspector.tsx:7-41`：`flex h-full flex-col` + `min-h-0 flex-1 overflow-y-auto`，支持 Inspector 内容独立滚动。
- `R8:packages/docs-theme/src/mdx/tabs.tsx:21-34,67-75,150-163`：tab 由配置数组生成，受控 value，`ArrowRight/ArrowLeft/Home/End` 与 `role=tab/aria-selected/aria-controls` 完整。支持配置化 tab，但 badge 需我方在配置中显式加 `count?/attention?`。
- `R7:app/components/artifacts.tsx:205-263` 只有 loading→ready，失败走 toast；`R8:packages/generative-frame/src/preview.ts:35-46,52-120` 显式结果对象含 `ok/errors/blank`，只支持“结果显式建模”，不是现成三态预览组件。

修正内容（本节优先于 §1 的 D3 表述与 §5.1 的 1440 行）：

1. 默认 IA 改为 **两栏** `264px / 1fr`（内容 max 760 居中）。
2. 仅当存在明确 `inspectorTarget` 且 `min-width:1280px` 时，才占第三栏 `340px`；关闭后主区回满宽。Settings/Artifacts 继续是路由/overlay，不塞进第三栏。
3. 断点统一：`dock=1280`（≥1280 条件停靠；900–1279 两栏 + Inspector 抽屉）；`<900` 单栏 + rail drawer（覆盖 760）；`≤560` 全宽 sheet（覆盖 375）。R8 的 `<768` 仅作 phone-like 语义补充，不替换现有 899 rail 抽屉阈值。
4. InspectorTab 配置加 `count?/attention?`，来自真实派生数据，为 0 不显示；保留 Arrow/Home/End 与现有 roving tabindex selftest。
5. 文件预览仍按 §6.4 自建 `loading|error|ready`；R7/R8 不是该三态组件的直接来源，不可写成“参考库已提供”。

判定：**需修正（局部）**。D3 的“1024 两栏、760/375 drawer/sheet、Inspector 不遮主区、焦点闭环”得到支持；“1440 常驻第三栏”改为“条件停靠”。

### 11.4 汇总

| 决策 | R7/R8 判定 | 对已批准试点的影响 |
|---|---|---|
| D1 turn 语义时间线 | 支持 | 无核心修正；后续实现补锚点失效与 awaiting auto-open 两条细化 |
| D2 审批卡视觉 | 支持 | 方向正确，试点不改；severity/phase/卡片 aria 属后续可选切片 |
| D3 1440 三栏 | 需修正（局部） | 后续布局切片改为条件停靠；不影响已批准的审批卡试点 |

R7/R8 未证明审批卡试点方向错误，因此**不建议因本轮校验追加试点修正切片**；D3 修正进入后续布局切片。

---

## 12. R9/R10 补充校验（2026-12-17）

- 范围：只校验 §1 的 D1–D3 与 §4 主题①④⑤⑥⑦、§5.1、§6、§7、§8.2；**不改本节之前的正文**，需修正的写在 12.1 对应行（「改哪一节 + 怎么改」）。不改代码、不改试点切片授权。
- 基线：`develop` @ `9844ce308`（D1 的 turn 投影与轮内 activity 折叠**已落地**：`conversation/turn-units.ts` + `ConversationPane.tsx`）。本节 R9/R10 **只指参考库代号**，与部分提交信息里表示「第 9 轮」的缩写无关。
- 方法：`python3 tools/refsearch.py "<中文>" --en "<english>" -k 10 --only R9,R10`，命中后逐字读源码。R9 为 AGPL-3.0、R10 为 BSD-3 风格 + branding 条款：只留结构与交互结论，不复制代码 / 样式 / 文案 / 品牌资产；R10 路径中属于其产品名的目录段写成 `…`。
- 验收级别：参考库静态源码 + 本仓已落地实现（**静态**），不含真机 / 浏览器实测。

| 主题 | 命中路径 | 逐字依据（摘要） |
|---|---|---|
| 会话栏 / 搜索 / 分组 | `R9 src/renderer/utils/chat/conversationListSort.ts`、`R9 …/resourceList/base/ConversationListOptionsMenu.tsx`、`R9 …/messages/list/messageSearch.ts`、`R10 src/lib/stores/chatList.ts` | 排序 4 档含「手动」（`orderKey` 固定 asc）；一个 `⋯` 菜单承载视图 / 排序 / 分组 / 全收全展；搜索在数据层按 part 建文档、带 0-based occurrence 与组级命中，覆盖虚拟列表外的已加载消息；R10 视图持久化 + 行上 `pending_approval` |
| turn 时间线与 activity 折叠 | `R9 …/utils/messageGroupKey.ts`、`R9 …/blocks/toolGroupDigest.ts`、`R9 …/blocks/MessageProcessGroup.tsx`、`R9 …/hooks/useMessageDisclosureState.ts`、`R10 …/Messages/Markdown/ConsecutiveDetailsGroup.svelte` | assistant 按 `assistant${parentId}` 归组（回答归属它所答的用户消息）；摘要按语义桶 + 路径去重 + `waitingCount`；折叠分 single / intent / explore 且只并相邻项、单条不折叠；耗时 = 墙钟 − 审批等待；展开锁滚动锚点 + 220ms 静置；开合状态按 (message, disclosure) 缓存在 window-local UI cache |
| composer / 附件 / 禁用态 | `R9 src/renderer/components/composer/ComposerContext.ts`、`R9 …/variants/PermissionRequestComposer.tsx`、`R9 …/variants/AskUserQuestionComposer.tsx`、`R10 src/lib/components/chat/MessageInput.svelte` | 输入区是可被**占位替换**的 stage（override 按 priority，`priority: 100`），不是禁用态；禁用时容器 `inert`；发送可用 = 文本非空**或**附件非空；提问面板 per-approvalId 草稿缓存 + schema 校验 |
| 审批 / intervention | `R9 docs/dev/references/ai/tool-approval.md`、`R9 packages/agent-behavior/src/core/approval/approval.ts`、`R9 …/PermissionRequestComposer.tsx`、`R10 backend/…/utils/tool_approval.py`、`R10 src/lib/utils/toolPermissions.ts` | 请求消失的卡不得仍可回答；`withdrawn` / `unavailable` / `denied` 三分；命令全文可滚动可复制、理由按需展开、展开的 Enter 不提交；一次只有一个 ask 处于 pending，其余排队由完成事务推进；审批模式能力不足时降级为 ask |
| 右侧上下文 / 设置 / 模型选择 | `R9 …/chat/shell/paneLayout.ts`、`R9 …/shell/paneWidthPolicy.ts`、`R10 src/lib/utils/contextUsage.ts`、`R10 …/chat/ModelSelector.svelte` | 右栏宽度按内容类型预设 + 独立持久化；上下文分项 `{system,tools,summary}` 用测得总量 × 估算占比缩放、余量归会话；`chars/4` 估算排除元数据 / base64 / 推理密文；模型选择贴输入区、pin 置顶、「设为默认」独立动作 |
| 空态与响应式 | `R9 …/composites/empty-state/index.tsx`、`R9 …/shell/paneWidthPolicy.ts`、`R9 …/AgentRightPane/workbenchDockLayout.ts`、`R10 src/lib/components/common/Drawer.svelte`、`R10 …/chat/Activity.svelte`、`R10 backend/…/routers/activity.py` | 让位顺序（栏先让 → 中心让 → 按比例缩，谁都不塌到 0）+ 4px 迟滞；窄屏收起按主区宽高算术；抽屉 `onRequestClose` / `isTopModal` / IME 守卫；「等你处理」列表带 `more` 标记且截断提示占行预算；行文案用整句 + 占位槽 |

### 12.1 逐条判定

| 决策 | 判定 | 依据与改法 |
|---|---|---|
| D1 turn 语义时间线 | **支持；需补 4 条口径，不改核心** | 已落地实现与 R9 同构（user 开新 turn、连续非消息 step 合成 activity、审批按时间归组、轮内有待审批默认展开）。需补：① 折叠头加**失败 / 取消计数**与**语义桶摘要 + 路径去重**，单条 activity 不折叠（`toolGroupDigest.ts:510-613,641-700`）——现只有 `View activity (N) · 4s`；② `latencyMs` 现在是「末 − 首 timestamp」（`turn-units.ts:66`），**把审批停顿算成 agent 慢**，应按 R9 口径扣审批等待（`MessageProcessGroup.tsx:49,158-162`）；③ 开合状态跨会话保留（`useMessageDisclosureState.ts:19-60`），现为组件内 state，切会话即丢；④ 无论展开与否，折叠头都要能报「N 待审批」，防止用户手收后看不见决策。改 §6.2。 |
| D2 审批卡视觉 | **支持（中性卡 + 状态轨方向不变）；需修正两处语义** | ① 「不能伪造 severity」的死结有解：R9 不从 payload 取等级，而是**从命令文本派生三个独立 effect**（destructive / network / irreversible），且明确「可回退 ≠ 不可逆」（`permissionRisk.ts:3,23-80`）—— §6.1 的 `severity` 保留给 payload，另加本地派生的 `effects`，逐条列标签；② 终态三分 `withdrawn` / `unavailable` / `denied`（`approval.ts:24,26,41-46`）+「请求已失效的卡不得仍可回答」（`tool-approval.md:64-69`）：流结束 / 取消轮次时必须把 pending 卡就地置终态（**本地派生，不是新后端协议**），§6.1 的 `terminalStatus` 补两档。拒绝理由「两段确认 + Esc 聚焦 Deny」保持现有契约（R9 是 Esc 直接拒绝，与本仓既有 selftest 冲突，**不采纳**）。 |
| D3 条件停靠三栏 | **支持，且判据可以更硬** | §11.3 已把「1440 常驻」改成「条件停靠」，R9 给出可测规则：中心 360 可用 / 200 地板、让位顺序、4px 迟滞、拖动超 80px 视为关闭、右栏按内容类型给 min/max 与独立持久化 key（`paneLayout.ts:4-6,68-110`；`paneWidthPolicy.ts:14-32,62-70`；`workbenchDockLayout.ts:164-190`）。改 §5.1 + §11.3 的 `dock=1280`：写成「center 剩余 ≥ 360px 才停靠，且需迟滞防抖」，1280 仅作为当前观测等价点。 |
| D4 会话栏数据契约 | **支持 + 增量** | R9：排序四档（含手动 `orderKey`）、分组用可插拔 resolver（置顶 → 时间 → 自定义，分组本身可拖排序）、菜单含「全收 / 全展」；R10：视图 `{status,sortBy}` 持久化、行带 `pending_approval`。改 §4 主题①：「pinned 先行 + 本地视图态」保留，补「排序与全收全展进同一菜单 + 视图持久化」；`orderKey` 需新字段，**不进本轮**。 |
| D5 composer 状态机 | **需修正（局部）** | ① 「等待人类」不是 `awaiting` 这一种禁用态，而是**原位替换输入区**（R9 override `priority: 100`），且草稿按 approvalId 缓存、切会话回来不丢（`AskUserQuestionComposer.tsx:36-45,52-60`）—— §6.3 加一行「`awaiting` 时输入区被决策面占位，草稿保留」；② 禁用时容器 `inert`（`MessageInput.svelte:2307`）而非只 disable 按钮；③ 发送可用 = 文本非空**或**附件非空（`:3267`）；④ 模型选择贴输入区、锚定当前会话值，「设为默认」是独立动作（`ModelSelector.svelte:1-50`）—— §8.2 的 header 模型标签相应降为「显示当前值」。 |
| D6 空 / 加载 / 错误 / 离线 | **支持 + 增量** | R10 的「等你处理」清单**从既有消息输出派生**，不需要新表：`has_pending_tool_approval(output)` + 截断时给 `more`（`activity.py:52-80`）；落地页把它排在建议之前，且截断提示占行预算（`Activity.svelte:84`）。改 §6.5：状态优先级里加「waiting-on-you 优先于建议 / 空态」，并明确「必须给『还有更多』而不是静默截断」。离线语义（本地可用 ≠ 连接失败）R9/R10 **无新增信息**，保持原判断。 |
| D7 键盘 / 暗色 / 响应式 | **需修正（局部）** | 抽屉 / 弹层的关闭语义：`onRequestClose` 允许拦截（未保存草稿 / 待答问题）、`isTopModal` 只关最上层、`isComposing` / `keyCode 229` 守卫、快捷键受用户偏好开关门控（`Drawer.svelte:16-42`）。改 §8.2「焦点」条目：Esc 逐层消费改成「只关最上层 + 可被拦截」，补 IME 守卫。暗色 token 与 reduced-motion 本轮**未逐字核对**，§7.2 不算被 R9/R10 校验。 |

### 12.2 三条最重要的增量结论

1. **折叠头的「耗时」现在会误导人。** 已落地的 `latencyMs = 末 − 首 timestamp`（`turn-units.ts:66`）把审批等待算进 agent 耗时；一次等 3 分钟审批的活动区会显示「3 分」，用户会以为 agent 卡住。R9 的处理是扣 `approval-wait` span（`MessageProcessGroup.tsx:49,158-162`）。这是本轮找到的**最值得先修**的一条，且只改投影、不碰协议。
2. **「等待人类」应当共用一个占位输入区与一份 resolve 载荷，而不是散成多种禁用态。** R9 的审批 / 提问都以 `priority: 100` 的 composer override 占住输入区（草稿按 approvalId 缓存）；R10 把「批准 / 拒绝 / 回答」收进同一个表单，还带 `timed_out` 字段。本仓 `ask`（`types.ts:76` 的 `displayKind: 'ask'`）目前**没有**等价契约：§6 只写了审批卡，提问卡的状态、提交、超时都是空白。建议把「intervention = 审批 ∪ 提问」写进 §6，作为下一个交互切片的骨架。
3. **停靠 / 让位要写成算术，而不是视口数字。** `center ≥ 360px 才停靠 + 200px 地板 + 4px 迟滞 + 拖动超 80px 关闭 + 右栏按内容类型预设宽度并各自持久化`，这套规则可以用纯函数单测钉住；比「1440 三栏、1024 两栏」更耐窗口化 / 缩放 / 多屏。

### 12.3 边界与未完成

- 只做**静态**校验：未跑真机截图矩阵，未验证 R9/R10 模式在本仓 `LocalStep` / `LocalApproval` 数据形状下同样成立。
- 未逐字核对（只到命中路径级）：R9 的 `AskUserQuestionComposer` 完整表单渲染分支、R10 的内容区 `ConsecutiveDetailsGroup` 详情分组细节、R10 附件上传状态机。若要据此改 §6.3 附件与 §6.2 折叠内详情，需另起一轮补读。
- **不采纳**（与既有契约冲突，需点名）：① R9 的 Esc 直接拒绝（本仓是「Esc 取消确认并聚焦 Deny」两段式，且被 `wb-ia` / DK-01 钉住）；② R9 的全局 Enter=批准（本仓保留卡片作用域）；③ R9 的「允许 / 永久拒绝到 target / host」细粒度作用域（需后端策略字段）。
- 本节所有「需修正」**均未动实现**；按 12.2 顺序建议下一轮切片：P-next-1 折叠耗时口径 + 折叠头待审批计数（纯投影 + 单测）→ P-next-2 intervention 契约（审批 ∪ 提问，只做呈现与状态机）→ P-next-3 停靠算术化。前两项不新增路由 / 依赖，第三项属既有 D3 修正线。
