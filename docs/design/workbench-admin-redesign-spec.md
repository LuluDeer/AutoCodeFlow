# 中台 AI 工作台重设计 Spec（admin-web `/workbench`）

- 日期：2026-12-17
- 基线：`develop` @ `901aa9f28`，工作区初始干净
- 范围：**只覆盖中台** `apps/admin-web/src/pages/WorkbenchPage.tsx`、`apps/admin-web/src/pages/workbench/**`（`WorkbenchShell`、`WorkbenchCenter`、`cockpit/*`）、`apps/admin-web/src/components/workbench/**`（`WorkbenchSessionRail`、`WorkbenchInspector`、`WorkbenchComposer`、`WorkbenchTimeline`、`inspector/*`），以及 `apps/admin-web/src/theme/tokens.ts`、`apps/admin-web/src/styles/acf-tokens.css`、`console-v5.css`、`workbench-v5.css`。
- 不在范围：Electron 客户端本地工作台（另线）、admin-api / protocol / scripts、docs 三件套、其它页面。`cockpit/DecisionsPanel.tsx` / `WorkItemsPanel.tsx` 的共享 `useRaceGuard` 竞态（已拆为 employeesGuard/listGuard）与 `InboxPage.tsx` 移动端分组头计数按搜索过滤修正，均为 `l2-web-audit-2` **本轮已修**，不作为本 spec 的设计缺口或试点内容。
- 证据口径：所有 `[参考 R…]` 均来自 `/Users/zou/project/opensource` 的真实检索 + 逐字源码；所有 `[我方判断]` 是结合本仓现状做的设计裁决，不冒充参考库结论。R2 为强 copyleft，**只借思路不搬代码**。参考项目真名、归属方与地址不写进本报告，只用代号。

---

## 0. 三条最重要的设计决策（先看这里）

1. **把「工作台页标题 + 会话标题」压成一条层级链，主区不再堆小字**：页面 H1 从 26px 降到 20px/600，会话标题从 13.5px 升到 16px/600，rail 会话标题从 12.5px 升到 13–14px；顶部状态/计数合并进一个 `role="status"` 的 meta 区，三栏各自只保留一个「本栏主标题」。依据：R1 `[参考 R1 packages/desktop/src/renderer/src/components/ConversationList.tsx:812-842]` 的「栏标题 + count + 单一搜索开关 + 工具菜单」收口方式；`workbench-v5.css:28-33,1004-1021,1833-1835` 证实当前字号倒置。`[我方判断]` 这是最小成本、最高可见收益的改动。
2. **审批从「聊天流里的一大块橄榄色广告牌」改成「可扫读的决策卡」**：标题行只留 `工具名 · 等待时长 · 风险等级`，理由/影响/参数摘要分级展开；三个动作按主次排列（拒绝为次级 ghost、本会话免审为次级、仅本次为主操作且最右），拒绝理由就地输入；处置后卡片收敛成回执。依据：R1 `[参考 R1 ChatRequestCards.tsx:143-162,165-297]`（决策选项、长内容折叠、数字键+Enter、回执）、R1 `[参考 R1 approval-choice-text.ts:7-18,64-90]`（先说作用域再说内容）、R6 `[参考 R6 approval-reaction-runtime.ts:64-81,171-177]`（allowed decisions/allow-once|allow-always|deny）、R6 `[参考 R6 approval-decision-events.ts:23-38]`（decision + reviewer + resolvedAt 的回执语义）；R7/R8 补充校验见 §11，按 R8 调整动作主次。现状见 `apps/admin-web/src/components/workbench/WorkbenchTimeline.tsx:203-325`。
3. **右侧上下文栏从「事实/说明两段空列表」升级为常驻可扫读的上下文检查器**：宽屏三栏常驻 320–360px，显示状态/步骤计数/用量条/待审批/产物，逐项可直接跳到时间线对应节点；中屏降为抽屉；**用量条只表示 provider 总量 / 上下文窗口，按 65%/85% 分级变色，缓存/输入/输出/推理只作为明细文本、不给条形分段**（R7/R8 补充校验，§11）。依据：R4 `[参考 R4 webui/src/components/thread/ContextInspector.tsx:21-26,75-85,91-174]`（最新快照 + 进度条 + hover/focus 明细）、R4 `[参考 R4 webui/src/lib/composer-draft.ts:38-58,67-94]`（草稿作用域与刷新前落盘）、R1 `[参考 R1 packages/desktop/src/renderer/src/components/ConversationList.tsx:330-399]`（视图配置收口到单一菜单）。现状 `WorkbenchInspector.tsx:98-177` + `inspector/InspectorFacts.tsx:47-62,68-...`；`WorkbenchShell.tsx:106-110,267-275` 决定它只在 ≥1280px 常驻。

---

## 1. 现状盘点（只列中台）

| 区域 | 现状（文件:行） | 用户可感问题 | 证据性质 |
|---|---|---|---|
| 页面壳 | `pages/WorkbenchPage.tsx:336-369` 固定 `calc(100vh - 96px)`；`pages/workbench/WorkbenchShell.tsx:162-225` 顶栏 H1 26px + 会话计数 + 实时 chip + 2 个 toggle + 主按钮 | 顶栏与会话头两级标题叠加，按钮密集；H1 与全站 PageHeader 同级但更大 | 静态源码 + 既有截图 `artifacts/ux-audit-r5-2026-12-05/1440-base-workbench.png`（历史基线，非本次采集） |
| 三栏栅格 | `WorkbenchShell.tsx:106-137,254-276`：`wide=(min-width:1280)` 才 inline inspector；`v4-workspace--two` / `--one` 为降级；drawer 在 `279-333` | ≥1280 才三栏；1024 只有两栏且 inspector 入口只是按钮；无宽度令牌可调 | 静态源码 |
| 会话栏 | `components/workbench/WorkbenchSessionRail.tsx:114-138` 搜索/状态/类型过滤；`142-175` 行含标题、类型+状态+时间三段 meta、待审批 badge；`177-185` 仅「进行中/最近」两组 | 行内三段小字（CSS `workbench-v5.css:949-1005,1259-1300`：标题 12.5px、meta 11px、时间 11px）拥挤；无分组/排序/密度视图控制 | 静态源码 + CSS |
| 对话主区 | `WorkbenchCenter.tsx:243-283` 会话头 44–52px，含 session id / phase / pending chip；`285-332` 时间线滚动；`334` composer 固定 | 会话头重复页级信息；时间线与 composer 之间垂直空白大；空态 `160-231` 是 hero + 4 张起步卡 | 静态源码 |
| 时间线 | `WorkbenchTimeline.tsx:128-158` StepCard；`159-202` ToolCard（Collapse）；`203-325` ApprovalCard；`516-550` 过程折叠只显示「工具调用（N）」；`565+` ApprovalList | 消息、工具、审批混排，过程折叠无失败数/时长摘要；审批卡决策区无编号/回执 | 静态源码 |
| 检查面板 | `WorkbenchInspector.tsx:98-177` 两个 Tab（事实/说明）；`inspector/InspectorFacts.tsx:47-62` 无会话时只有三条说明；`68+` 有会话时 3 个统计块 + 分段列表 | 信息是「列表式事实」而非「状态+上下文」，与用户当前任务无关的内容也平铺 | 静态源码 |
| Composer | `WorkbenchComposer.tsx:190-302` 草稿/节奏/参数/附件/提交；`304-353` 浏览器附件读取；`WorkbenchCenter.tsx:135-155` 停靠 | 功能完整但视觉上是一块平铺输入区 + 一排小按钮，附件与提示语义层级弱 | 静态源码 |
| Cockpit 视图 | `workbench/cockpit/CockpitPage.tsx:20-54,56-108,158-191`：`?view=cockpit` 切换，四面板 + 左侧导航；`PanelFrame.tsx:21-65` 三态骨架 | 与聊天视图共用入口但视觉语言未统一；四个面板信息密度高 | 静态源码；`DecisionsPanel` / `WorkItemsPanel` 的共享 guard 竞态本轮已修，不列为缺口 |

**截图说明**：上述截图是 2026-12-05 的历史基线，只能证明当时形态；本报告不把截图里的具体颜色当作当前代码事实（当前主按钮已走 `--color-cta: #15803d`，见 `acf-tokens.css:144-146`，`workbench-v2.css:7-13`）。

---

## 2. 目标信息架构：会话 | 对话 | 上下文

### 2.1 三栏语义（对齐现有 DOM 契约，不新增一级路由）

```
┌─ 全局顶栏（56px，MainLayout，不在本 spec 内）────────────────────────────┐
│ 项目选择 · 搜索 · 通知 · 用户                                             │
├─ WorkbenchShell 顶栏（目标 56px，唯一 H1=20/600 + 单一 meta 区）──────────┤
│ [≡ 会话]  工作台 · 4 会话 · 1 进行中 · ●实时   [检查] [+ 发起任务]          │
├──────────────┬───────────────────────────────┬──────────────────────────┤
│ 会话栏 272px │ 对话栏 flex（min 560px）       │ 上下文栏 336px           │
│ 栏标题/计数  │ 会话头 44px（标题 16px）       │ 栏标题「上下文」          │
│ 搜索开关     │ 消息流（用户/助手/过程分层）   │ 状态/用量/步骤/审批/产物  │
│ 单一视图菜单 │ 决策卡（审批就地处置）         │ 每项 → 时间线节点         │
│ 进行中 2     │ 过程折叠（摘要 + 明细）        │                          │
│ 最近 6       │                               │                          │
│ 新建会话     │ Composer 固定底部             │                          │
└──────────────┴───────────────────────────────┴──────────────────────────┘
```

- `[参考 R1 packages/desktop/src/renderer/src/conversation-list-items.ts:71-97]`：栏头计数按 awaiting / failed / unseen / running 四类活动分别统计；本 spec 只取「状态点 + 计数」的语义，不照搬其内部状态机。`[我方判断]` 中台只显示「进行中/待审批」两个计数，避免复刻复杂度。
- `[参考 R1 ConversationList.tsx:812-842]`：栏头 = 标题 + count + 搜索开关 + 工具菜单；搜索展开才出输入框。`[我方判断]` WorkbenchSessionRail 维持搜索常驻（业务用户习惯），但把状态/类型过滤收进一个工具菜单，见 §5.2。
- `[参考 R4 webui/src/lib/activity-timeline.ts:3-21,80-89]`：一轮对话投影成「消息单元 + 可折叠活动单元」，折叠只改呈现不改语义顺序。`[我方判断]` WorkbenchTimeline 保持现有 data-testid 与顺序，只调整折叠头摘要与消息密度。
- `[参考 R4 webui/src/components/thread/ContextInspector.tsx:91-174]`：上下文面板是「状态条 + 悬浮/聚焦明细」，不是静态列表。`[我方判断]` 中台 inspector 三栏常驻、中屏抽屉；`?view=cockpit` 保持独立视图，不合并进三栏（避免破坏 URL 状态与四面板测试）。

### 2.2 与客户端线的差异（只说明边界，不引用其组件实现）

- 中台已有全站左侧导航与 PageCanvas，工作台三栏是**页面内**三栏；目标宽度按 1280/819 断点收敛，不引入第二套全局壳。
- 中台审批数据来自 `/agent/approvals/pending` 等 admin-api 读面；本 spec 不改 API 与审批语义，只改呈现与焦点移动。

---

## 3. 视觉语言（全部落到现有 token）

| 维度 | 目标 | 参考 / 判断 |
|---|---|---|
| 主色 | `--cx-accent` / `--color-cta`（#15803d）只用于主按钮、选中行左侧 3px 条、焦点环；不再给状态 pill 上亮绿 | `[参考 R1 packages/desktop/src/renderer/src/components/DashboardPanel.tsx:92-171]` 把状态显示成图标+计数，颜色不抢眼；`[我方判断]` 对齐 `docs/design/console-redesign-2026-11.md` 既有原则 7 |
| 状态色 | 待审批=`--cx-warn{,-soft,-line}`；失败=`--cx-danger{,-soft,-line}`；运行中=`--cx-info{,-soft,-line}`；成功=`--cx-success{,-soft,-line}`；未知/降级=`--cx-ink-3` + 中性底，**不得伪装成健康** | `[参考 R1 DashboardPanel.tsx:126-131]` 读失败保留 unknown；`[参考 R4 webui/src/lib/composer-draft.ts:110-133]` 读不到就降级不编造 |
| 亮度层级 | 画布 `--cx-canvas` / 卡面 `--cx-surface` / 内嵌 `--cx-surface-2/3` / 边框 `--cx-border`；审批卡用 `--cx-warn-soft` 但**边框 1px + 圆角 12px + 无重投影** | `[我方判断]` 现有 `acf-tokens.css:400-481` 已给齐双主题，不需要新增 hex |
| 字阶 | H1 20/600；栏标题 14/600；会话标题 16/600；正文 13–14/400；meta 12/400；代码/命令 `--acf-font-family-mono` 12 | `[参考 R1 ConversationList.tsx:99-102,811-842]` 栏头标题与 count 分离；`[我方判断]` 修正当前 H1 26 / 会话标题 13.5 的倒置 |
| 行高/间距 | 消息行 `1.55`；会话行 padding `8px 12px`，两行内容；栏间距 `--acf-space-3/4`；卡内 `--acf-space-4` | `[参考 R4 webui/src/components/settings/usage-chart.tsx:13-31]` 只用 3 档轴刻度，避免噪声 |
| 圆角/阴影 | 控件 `--cx-radius-sm`(8)，卡 `--cx-radius`(12)，面板 `--cx-radius-lg`(14)；阴影仅 `--cx-shadow-card`；hover 用 `--cx-shadow-hover` | `[我方判断]` 与 `theme/tokens.ts:94-101` 的 CARD_RADIUS 与 SHADOW_TOKENS 同源 |

**明确不借**：R2 的组件皮肤、状态图标与文案结构（AGPL）；参考库的颜色数值、图标字形、任何组件代码。

---

## 4. 关键组件 before / after

### 4.1 `WorkbenchShell` 顶栏与三栏容器

Before（`WorkbenchShell.tsx:162-225,254-276`）：
```
[工作台 26px]  4会话 · 0进行中  ●实时 [≡会话] [👁检查] [+发起任务]
┌ 会话栏 ─────┬ 对话栏 ──────────────────┬ 上下文栏(仅≥1280) ┐
```
After：
```
[≡ 会话]  工作台              4 会话 · 1 进行中 · ●实时   [检查] [+ 发起任务]
H1 20/600                    └─ 单一 meta 区（内含唯一状态 chip）─┘
┌ 会话栏 272 ─┬ 对话栏 min560 ─────────────────┬ 上下文栏 336 ─┐
│ 单一栏标题   │ 会话头 16/600 + 1 个 pending chip│ 状态/用量/步骤 │
└─────────────┴──────────────────────────────┴───────────────┘
```
- `[参考 R1 ConversationList.tsx:812-842]` 栏头一标题一计数一搜索；`[参考 R4 ContextInspector.tsx:28-31]` 上下文栏用 `sidebar` 形态而非独立弹层。
- `[我方判断]` 保留 `data-testid="workbench-shell"` / `workbench-rail-column` / `workbench-inspector-column` / 两个 Drawer，测试锚点不动；`aria-expanded/aria-controls` 原样保留。
- 顶栏主按钮在 `sessionCount>0 && !singleColumn` 时隐藏的逻辑（`WorkbenchShell.tsx:111-114`）保留；空态单入口契约不改。

### 4.2 `WorkbenchSessionRail` 会话栏

Before（`WorkbenchSessionRail.tsx:142-185`，CSS `workbench-v5.css:1259-1300`）：
```
● 对话 · 失败 · 3小时前        [待审批]
12.5px 标题 / 11px 三段 meta / 11px 时间
```
After：
```
● 待审批   复画：故障归因前缘与配置指引        3h
 13–14px 标题（单行省略）      12px meta（状态点+状态+相对时间）
```
- `[参考 R1 conversation-list-items.ts:99-121,160-181]`：先按 pinned 分组，再按 project/status 分组；`shownRows` 保证当前选中行始终可见。`[我方判断]` 中台保留「进行中/最近」两组（与现有 `isActiveStatus` 同口径），把 `status/kind` 过滤收进栏头单一菜单，避免再加一行控件。
- `[参考 R1 ConversationList.tsx:99-102,104-141]`：命中关键词高亮且旧查询不能覆盖新结果。`[我方判断]` 中台搜索输入沿用本地 `query`，**不引入正文全文搜索**（需要新 API，超本 spec 范围）。
- `[参考 R4 ContextInspector.tsx:131-133]` 用 `role=progressbar` / `aria-valuenow` 表达量化状态。`[我方判断]` 待审批 badge 保留文本，不改成纯色点。

### 4.3 `WorkbenchCenter` + `WorkbenchTimeline` 对话流

Before：空态 hero 26px 标题 + 4 张起步卡（`WorkbenchCenter.tsx:160-231`）；会话头 44–52px、session id/phase/pending 三个 chip（243-283）；时间线过程折叠仅「工具调用（N）」（`WorkbenchTimeline.tsx:516-550`）。
After（会话态）：
```
会话头：16/600 标题                       ●运行中  [检查]
────────────────────────────────────────────────
用户 · 10:41   │ 发布前端产物到预发环境（正文 14px）
助手 · 10:42   │ 结论摘要（正文优先）
┌ 决策卡 ───────────────────────────────────────┐
│ ⚠ 待确认 · 3 分钟      风险：写操作             │
│ 将执行 npm run deploy                          │
│ 影响：需要预发目录写权限  [技术细节 ▾]           │
│ 拒绝(次级·可填理由)  本会话免审(次级)  [仅本次]主   │
└──────────────────────────────────────────────┘
▸ 执行过程  工具 7 · 失败 1 · 2.4s   （默认收起）
────────────────────────────────────────────────
[Composer：目标输入 + 附件 chip + 发送；草稿自动保留]
```
- `[参考 R1 ChatRequestCards.tsx:143-162,219-236]`：决策选项有稳定顺序、拒绝项就地输入理由；数字键选择、Enter 提交、方向键切换；长命令折叠到 3 行内。`[参考 R1 approval-choice-text.ts:7-18]`：作用域写在选项文案里。`[参考 R6 approval-reaction-runtime.ts:171-177]`：`allow-once / allow-always / deny` 三决策是可辨识集合。`[参考 R6 approval-decision-events.ts:23-38]`：处置后给 decision + reviewer + 时间回执。`[参考 R8 packages/ui/src/components/react/…/elements/approval-card.tsx:9-15,144-215]`（R7/R8 补充校验）：`request/running/done/denied` 状态机、Deny/Always allow 为 ghost、Allow once 为 ink 主操作且最右、回执 `role=status` + 焦点管理。`[我方判断]` 动作顺序按 R8 主次收口，拒绝仍保留 R1 的就地理由；中台只做前端呈现改造，`onDecide` 仍调用既有 `grant/grant-session/deny` 语义，不新增后端动作；回执先复用已有 `decidedBy` + 状态文案。
- `[参考 R4 AgentActivityCluster.tsx:392-446,731-814]`：折叠头显示「耗时 + 命令/查询/文件/子任务计数」，细节按需展开。`[我方判断]` 中台只加「工具 N · 失败 M · 时长 T」三项；分支泳道、minimap 等高级可视化不进 v1。
- `[参考 R4 activity-timeline.ts:3-21,80-89]`：折叠不得改变语义顺序。`[我方判断]` 不改 `StepCard/ToolCard` 的 data-testid 与顺序。

### 4.4 `WorkbenchComposer`

Before（`WorkbenchComposer.tsx:190-302`）：textarea + 节奏 chip + 附件按钮 + 发送；提示/错误在下方独立行。
After：
```
┌───────────────────────────────────────────────┐
│ 继续描述目标…                                  │
│ [附件×2] [参数 1]                              │
│ ① 单次  ② 每小时  ③ 每天   [取消]  [发送 ⌘↵]    │
└───────────────────────────────────────────────┘
       └ 提示与错误挂在同一个 status 行（有 role=status）
```
- `[参考 R4 composer-draft.ts:38-58,67-94,110-133]`：草稿按会话 scope 持久化，页面隐藏/卸载前 flush，读取时校验字段。`[我方判断]` 中台已有 `seedToken` 切会话清草稿（`WorkbenchComposer.tsx:206-223`），v1 不改持久化策略，只把「草稿已恢复」提示可读化。
- `[参考 R4 ComposerAttachments.tsx:69-112]`：附件 chip 删除后焦点回到下一个 chip 或输入框，支持 Delete/Backspace/Enter/Space。`[参考 R2 ChatInput.vue:28-159]`：附件预览区分上传中/失败并给重试入口（AGPL，仅借交互思路）。`[我方判断]` 中台保持现有 1MB/4MB 限制与 `attachmentError` 语义；只统一 chip 的焦点与状态文案。

### 4.5 `WorkbenchInspector` / `InspectorFacts`

Before（`InspectorFacts.tsx:47-62`）：无会话时一段空态 + 三条「会显示什么」；有会话时 3 个统计块（计划 0/1、待审批、产物）+ 分段列表。
After：
```
上下文
┌ 用量  ▓▓▓░░ 68% (≈21.8k/32k) ─ 悬停/聚焦看缓存命中·耗时 ┐
│ 步骤 12 · 工具 7 · 失败 1 · 待审批 1 · 产物 2            │
│ [待审批 #3] → 跳到时间线卡片                             │
│ [产物 package.tgz] → 预览 / 下载                         │
│ [最近步骤 5] → 跳到时间线                                │
└────────────────────────────────────────────────────────┘
```
- `[参考 R4 ContextInspector.tsx:21-26,75-85,91-174]`：最新快照优先；进度条 + hover/focus 明细；每块都有可访问名与 `aria-valuenow`。`[参考 R4 AgentActivityCluster.tsx:271-284]`：错误/编辑步骤用显著标记。`[参考 R8 packages/ui/src/components/react/…/utils/context-usage.ts:1-15,17-43,46-68]`（R7/R8 补充校验）：百分比只用总量/窗口，65% warning、85% critical；不同 provider 对 cached/reasoning 是否计入 input/output 口径不同，**不给缓存分段条形份额**，只作为明细文本。`[我方判断]` 中台已有 `pendingApprovals/decidedApprovals/artifacts`（`WorkbenchInspector.tsx:110-151`），只需重排为「状态条 → 待办 → 产物 → 最近步骤」，不新增 API 字段；用量数值若后端暂无则显示「—」并显示 `title` 说明，不画假进度。

### 4.6 `cockpit/*` 与 `PanelFrame`

- Before：`CockpitPage.tsx:56-108` 四种导航形态（tabs/select/侧栏按钮）随 `tabs` 与 `isMobile` 切换；`PanelFrame.tsx:21-65` 已有三态（stale banner / StateError / skeleton）。
- After：`[我方判断]` 保持四面板与 URL 状态不变，只统一栏标题字阶、面板内表格密度与空态下一步；`cockpit-responsive.css` 消费同一断点令牌。**本轮不改面板业务代码**：`DecisionsPanel` / `WorkItemsPanel` 的共享 guard 竞态已由 `l2-web-audit-2` 本轮修复（拆 employeesGuard/listGuard），不列为设计缺口或试点。

---

## 5. 交互与状态

| 状态 | 目标呈现 | 参考 / 判断 |
|---|---|---|
| 流式 | 顶部单一 `role=status` chip：`实时/轮询/连接中`，降级时说明原因；不闪烁重排 | 现状 `WorkbenchShell.tsx:139-158` 已实现；`[我方判断]` 保留 |
| 待审批 | 会话头 1 个计数 chip + 时间线决策卡 + 上下文栏跳转；处置后原地变回执，焦点不丢 | `[参考 R1 ChatRequestCards.tsx:74-91]` 回答后留记录；`[参考 R6 approval-decision-events.ts:77-105]` reviewer/resolvedAt |
| 空态 | 一句话目标输入 + ≤3 张起步卡（现有 4 张，去掉最弱的一张需产品确认文案） | `[参考 R1 grouped-checklist.ts:6-20]` 超过 12 组才折叠；`[我方判断]` 4→3 属文案裁决，先不强制 |
| 加载 | 骨架带 `role=status` / `aria-label` / `aria-busy=true`，`prefers-reduced-motion` 下停动画 | `[参考 R4 SkeletonStatus.tsx:5-18]`；现状 `PageSkeleton.tsx:27-49` 缺 role/label |
| 错误 | 页内 `StateError`（重试 + 复制原文）；有旧数据时降为 banner | 现状 `StateError.tsx:106-148`、`PanelFrame.tsx:21-65` 已实现；`[我方判断]` 保留 |
| 读不到/未知 | 显示「—」或「未知（读取失败）」，不得显示 0 或绿色健康 | `[参考 R1 DashboardPanel.tsx:126-138]`；现状 `KpiRow.tsx:49-50` 同口径 |
| 键盘 | 工具命令面板/快捷键沿用 admin-web 既有 `⌘K`、`g d/t/e/x/a`、`?`；决策卡内数字键与 Enter 仅在卡片有焦点时生效，输入框内不抢 | `[参考 R1 docs/KEYBOARD-SHORTCUTS-PLAN.md]`（设计提案，非已交付实现）：作用域、Esc 逐层消费、1–9 + Enter；`[我方判断]` 中台先做「卡片聚焦后生效」最小版 |

---

## 6. 响应式断点（沿用现有 `WorkbenchShell` 判定）

| 宽度 | 布局 | 目标 |
|---|---|---|
| ≥1280 | `inlineInspector=true`，三栏 272 / min560 / 336，gap 12–16 | `[参考 R2 dashboard/src/stores/customizer.ts:8-22]` 侧栏宽度有 min/max 且为对话区预留最小宽度；`[我方判断]` 用 CSS `clamp()` 落到 `--cx-*` 令牌 |
| 900–1279 | 两栏：会话栏 248–280 + 对话；inspector 抽屉 400 | 现状 `v4-workspace--two`（`WorkbenchShell.tsx:136`）；保留 |
| 820–899 | 两栏但 rail 可折叠为抽屉 | 现状 `narrow=(max-width:819)` 之前的一档；`[我方判断]` 用 900 作为三→二断点更贴近实际内容宽度 |
| ≤819 | 单栏，rail / inspector 均为 Drawer；触控目标 ≥44px | 现状 `WorkbenchShell.tsx:108-123,279-333`；`[参考 R4 webui/src/components/shell/useShellShortcuts.ts:37-54]` 弹层打开时不叠加全局快捷键；`[我方判断]` 保留此护栏 |

暗色：`[参考 R2 customizer.ts:41-69]` 主题模式与 UI 主题分离；中台已有 `data-theme` + `--cx-*` 双主题（`acf-tokens.css:446-481`），本 spec 不新增颜色字面量。

---

## 7. i18n / 可访问性约束

1. 新增文案必须同时写 `apps/admin-web/src/locales/groups/workbench.zh.ts` 与 `.en.ts`，并跑 `npm run lint:i18n`、`npm run check:i18n:units`；动态 `t(key)` 缺键守卫会红。
2. 保留既有 `data-testid`：至少 `workbench-shell`、`workbench-rail-column`、`workbench-inspector-column`、`workbench-rail`、`workbench-center-timeline`、`workbench-composer-dock`、`workbench-approval-card`、`workbench-tool-calls-truncated`、`workbench-inspector-facts`。
3. 状态 chip 必须同时有可见文字与 `role=status`/`aria-live=polite`；纯色点一律 `aria-hidden`。
4. 决策动作的按钮可读名保持逐字「批准 / 拒绝 / 仅本次 / 本会话免审」，避免 e2e 按名字定位退化。
5. 折叠/抽屉必须维持 `aria-expanded` / `aria-controls` 与关闭后焦点归还（`WorkbenchShell.tsx:186-212,279-333` 已有）。
6. 决策卡数字键必须避开 `INPUT/TEXTAREA/contentEditable` 与 antd 弹层；与全局 `g` 序列、`⌘K` 不冲突。

---

## 8. 试点切片提案（**仅提案，等一级确认后才派 L3**）

### 8.1 推荐切片：WorkbenchShell 顶栏 + 三栏框架「单一层级」收敛

- **范围**：`apps/admin-web/src/pages/workbench/WorkbenchShell.tsx` + `apps/admin-web/src/styles/workbench-v5.css`（仅 `.cxwb-top` / `.cxwb-title` / `.cxwb-meta` / 三栏容器宽度相关规则）+ 新增 1 个 UI 测试文件。
- **不碰**：`WorkbenchPage.tsx`、`WorkbenchCenter.tsx`、`WorkbenchSessionRail.tsx`、`WorkbenchInspector.tsx`、`WorkbenchComposer.tsx`、`WorkbenchTimeline.tsx`、`cockpit/**`、i18n 词条、admin-api / protocol / scripts、docs 三件套。
- **改什么**：
  1. 顶栏 H1 26→20px/600，会话计数与实时 chip 收进一个 `role="status"` meta 区（只改 DOM 包裹与类名，不改文案键值与行为）。
  2. 三栏宽度改成 CSS 令牌：宽屏 rail `clamp(248px, 20vw, 288px)`、inspector `clamp(312px, 24vw, 360px)`、center `min-width:0`；两栏/单栏分支与 Drawer 逻辑保持原样。
  3. 给 grid 加只读 `data-layout="three|two|one"`（由既有 `inlineInspector/singleColumn` 派生），供 UI 测试断言布局分支，不改变可访问树。
- **为什么低风险**：纯展示 + CSS；无新 i18n、无新 API、无权限/审批语义变更；现有 `data-testid`、按钮可读名、`aria-expanded/controls` 全保留；`WorkbenchShell` 函数体约 240 行，改动可控制在大小上限内。
- **TDD 验收（先写失败测试）**：
  - 新测试挂 `WorkbenchShell`，传 `isMobile=false` + 宽屏 media mock：断言唯一 `h1` 文案为 `workbench.page.title`、meta 区 `data-testid` 恰 1 个且**自身无 role/aria**、传 `streamStatus` 时整棵 shell 里 `role=status` 恰 1 个且就是 stream chip、`data-layout=three`、rail/inspector 两个 column 都存在。
  - 传 `isMobile=true`：断言 `data-layout=one`、两个 Drawer 仍挂载、`aria-controls` 指向正确 id。
  - 断言既有 `workbench-start-task` / `workbench-rail-toggle` / `workbench-inspector-toggle` 三个按钮的 testid 与可读名不变。
- **验证命令**：`cd apps/admin-web && npx vitest run src/__tests__/workbench-shell-layout.ux.test.tsx`；`cd apps/admin-web && npm run build`；`cd apps/admin-web && npm run lint:i18n`；`npm run check:size-caps`；`make check FILES="apps/admin-web/src/pages/workbench/WorkbenchShell.tsx,apps/admin-web/src/styles/workbench-v5.css,apps/admin-web/src/__tests__/workbench-shell-layout.ux.test.tsx"`（或等价 scoped 检查）。截图对比为**补充、非阻塞**证据：脚本确认为 `apps/admin-web/scripts/redesign-shots.mjs`，用法 `cd apps/admin-web && node scripts/redesign-shots.mjs --dir before --pages workbench --width 1440 --height 900` 与 `--dir after`（默认 `WALKTHROUGH_BASE_URL=http://127.0.0.1:5177`，Playwright route 夹具，输出 `/tmp/acf-redesign/<dir>/workbench-{light,dark}.png` 与 h1/h2/h3 指标 JSON）。仅在能复用现有 dev/preview 或短起服务时执行；环境不满足则明确记录「未做截图对比 + 原因」，不得假报。
- **验收级别**：单测 + 真实构建产物截图（浏览器截图由脚本产出，非人工目测结论）；不宣称真后端集成。

### 8.2 备选试点（不推荐先做）

- 决策卡编号/回执改造：价值更高，但涉及 `WorkbenchTimeline.tsx` 与键盘焦点，回归面更大，且文件被既有 27 个契约钉住；建议二级切片。
- 上下文检查器状态条：涉及 `WorkbenchInspector.tsx` / `InspectorFacts.tsx`，同样被测试钉住，且用量数据可能缺失，降级文案需产品裁决。

### 8.3 试点执行结果（L3 `l3-admin-wb-pilot`，2026-12-17）

- 已实现：上述 8.1 切片，改动仅 `WorkbenchShell.tsx`（+11/-4）、`workbench-v5.css`（+8/-4）、新增 `src/__tests__/workbench-shell-layout.ux.test.tsx`（9 个 jsdom 用例）；未改其它文件，未提交。
- L2 复核的真实结果：新测试 9/9 通过（`exit 0`）；既有 4 个工作台测试 26/26 通过（`exit 0`）；`make check FILES=...` 4/4 PASS（`exit 0`）；`npm run build`（`exit 0`，仅既有 chunk>500kB 警告）；`npm run lint:i18n`（`exit 0`）；`npm run check:size-caps`（`exit 0`）；`git diff --check`（`exit 0`）。
- 实际 DOM 断言：唯一 `h1` 且文案等于 `workbench.page.title` 的 i18n 结果；`workbench-shell-meta` 恰 1 个、无 `role`/`aria-live`；传 `streamStatus='live'` 时 `role=status` 恰 1 个且为既有 `workbench-stream-chip`；`data-layout` 在 1440/1024/390 分别为 `three/two/one`，栏目存在性一致；单栏两列不渲染、两个 Drawer 的 `aria-controls` 正确；三个按钮的 testid / 可读名 / `aria-expanded` 不变。**该 `role=status` 计数断言只适用于当前 WorkbenchShell 挂载且无回执卡的场景**；后续时间线按 R8 加回执卡时可自带 `role=status`，不视为本试点回归。
- 截图对比：**未做**，原因：无现成 5177 dev/preview 服务，且改动已在工作区，无法在不干扰其它在途写域的前提下取得可信的 before 基线；本轮未启动长期服务，也未运行 `redesign-shots.mjs`。没有 PNG / h1 指标 JSON，不假报。
- 验收级别：**级别 2（jsdom 单测 / 内存替身）+ 构建与守卫通过**，不宣称真实进程集成或浏览器/L4 验证。

---

## 9. 本轮已修、不作为设计缺口 / 试点

- `apps/admin-web/src/pages/workbench/cockpit/DecisionsPanel.tsx`、`WorkItemsPanel.tsx`：共享 `useRaceGuard` 同型竞态已修（拆分为 employeesGuard / listGuard），本 spec 按修复后现状描述。
- `apps/admin-web/src/pages/InboxPage.tsx`：移动端分组头计数已按搜索过滤修正；本 spec 只把 Inbox 作为设计语言邻域，不提改动建议。

---

## 10. 证据附录（可复跑）

所有检索命令在 `/Users/zou/project/opensource` 执行；`codegraph node` 需先进入代号库目录（目录映射见该库 `REFS.md` / `refs.json`，本报告不复述真名）。命令模板：

```
python3 tools/refsearch.py "中文主题" --en "english keywords" -k 14
python3 tools/refsearch.py code R1 "<symbol>"
codegraph node <命中路径> --offset <行> --limit <行数>
```

| 主题 | 检索命令（中文 / EN） | 命中路径 | 逐字依据（已用 `codegraph node` 读） |
|---|---|---|---|
| 会话列表/分组/搜索 | `值守工作台 dashboard 会话列表 分组 搜索` / `conversation list sidebar search sessions groups recent status` | `R1 packages/desktop/src/renderer/src/conversation-list-items.ts`、`R1 packages/desktop/src/renderer/src/components/ConversationList.tsx` | `conversation-list-items.ts:71-97` 四类活动计数；`:99-121` sort/group；`:160-194` pinned 优先 + shownRows 保选中；`ConversationList.tsx:330-399` 组/排序/密度菜单；`:811-842` 栏头与搜索开关 |
| 对话流与消息分组 | `对话消息流 分组 工具调用 折叠 时间线` / `chat message grouping tool call collapse timeline` | `R4 webui/src/lib/activity-timeline.ts`、`R4 webui/src/components/thread/AgentActivityCluster.tsx`、`R2 dashboard/src/components/chat/message_list_comps/ReasoningTimeline.vue` | `activity-timeline.ts:3-21` TurnUnit；`:80-89` 折叠不改语义；`AgentActivityCluster.tsx:392-446,731-814` 时长与计数摘要；`ReasoningTimeline.vue:9-79,130-186` think 首行预览 + tool 状态（R2 仅借思路） |
| 审批/干预卡片 | `审批卡片 干预 决策选项 理由 范围 快捷键` / `approval card intervention decision options reason scope keyboard` | `R1 packages/desktop/src/renderer/src/components/ChatRequestCards.tsx`、`R1 packages/desktop/src/renderer/src/approval-choice-text.ts`、`R6 src/plugin-sdk/approval-reaction-runtime.ts`、`R6 src/infra/approval-decision-events.ts` | `ChatRequestCards.tsx:143-162,165-297` 决策顺序/长内容折叠/键盘/回执；`approval-choice-text.ts:7-18,64-90` scope 文案；`approval-reaction-runtime.ts:64-81,171-177` 决策集合；`approval-decision-events.ts:23-38,77-105` resolved 事件 |
| Composer / 附件 / 发送 | `输入框 附件 发送 节奏 草稿 中断` / `composer attachment send cadence draft cancel` | `R4 webui/src/lib/composer-draft.ts`、`R4 webui/src/components/thread/ComposerAttachments.tsx`、`R2 dashboard/src/components/chat/ChatInput.vue` | `composer-draft.ts:38-58,67-94,110-133` 草稿 scope/flush/校验；`ComposerAttachments.tsx:69-112` 删除焦点与键盘；`ChatInput.vue:28-159` 上传中/失败/重试预览（R2 仅借思路） |
| 右侧上下文检查器 | `右侧上下文面板 检查器 会话详情 文件 审批 工具轨迹` / `right context inspector panel session details files tool trace` | `R4 webui/src/components/thread/ContextInspector.tsx` | `:21-26` 最新快照；`:75-85` token/缓存/耗时明细；`:91-174` 进度条 + hover/focus popover；`:175-183` replay |
| 空/加载/错误态 | `空态 错误态 加载态 骨架屏 重试 引导 下一步` / `empty state error loading skeleton retry next step` | `R4 webui/src/components/settings/shared/SkeletonStatus.tsx`、`R4 webui/src/components/thread/ThreadLoadingSkeleton.tsx` | `SkeletonStatus.tsx:5-18` role/aria-busy/motion-reduce；`ThreadLoadingSkeleton.tsx:8-15` 复用 |
| 响应式 / 暗色 | `响应式 窄屏 抽屉 断点 暗色主题 令牌` / `responsive breakpoint drawer dark theme tokens` | `R2 dashboard/src/stores/customizer.ts`、`R4 webui/src/components/shell/useShellShortcuts.ts` | `customizer.ts:8-22` 宽度 min/max + 视口预留；`:41-69` 主题模式分离；`useShellShortcuts.ts:37-54` 弹层护栏 |

补充参考（用于视觉语言与状态诚实性，非 UI 组件）：`R1 packages/desktop/src/renderer/src/components/DashboardPanel.tsx:92-171`、`R1 packages/desktop/src/renderer/src/components/UsageDays.tsx:10-51`、`R1 docs/USAGE-ANALYTICS.md:1`、`R1 docs/KEYBOARD-SHORTCUTS-PLAN.md`（设计提案，非已交付）、`R4 webui/src/components/settings/usage-chart.tsx:13-63`。

**许可说明**：R1=Apache-2.0、R4=MIT、R6=MIT；本报告只记录结构/交互思路，未复制任何源码片段、样式数值或文案。R2=AGPL-3.0，仅作 idea-level 对照，不采用其实现。提交前须跑 `python3 /Users/zou/project/opensource/tools/ref-leak-check.py --target <本报告路径>`。

---

## 11. R7/R8 补充校验（2026-12-17）

新登记 R7=主流 AI 对话工作台 Web 壳（MIT）、R8=AI Chat UI 组件原语（MIT）。本节只做校验：检索命令均为 `python3 tools/refsearch.py "<中文主题>" --en "<english>" --only R7,R8 -k 12`，命中后逐字读源码。为满足代号规则，参考库路径中属于真名的目录段一律写成 `…`，但保留足以定位的文件名与行号。

| 主题 | 命中路径（代号 + 路径） | 逐字依据 |
|---|---|---|
| 会话栏分组/搜索 | `R8 apps/docs/components/pages/home/demo/thread-list-groups.ts`、`R8 examples/…/elements/thread-list.aui.tsx`、`R7 app/components/sidebar.tsx`、`R7 app/components/search-chat.tsx` | R8 pinned 优先 + Today/Yesterday/Earlier 分组、搜索框仅在有会话时出现、加载骨架；R7 侧栏宽度可拖拽/窄屏 100vw、标题+副标题同一头、全文搜索按消息正文命中 |
| 消息流/工具轨迹 | `R8 packages/react/src/primitives/message/MessagePartsGrouped.tsx`、`R8 apps/docs/lib/tool-trace.tsx` | 按 parentId 分组且保持首次出现顺序；工具轨迹是 `signature(mono)+description+可折叠 args/result`，展开时锁滚动、reduced-motion 禁用动画 |
| 审批卡 | `R8 packages/ui/src/components/react/…/elements/approval-card.tsx` | `request/running/done/denied` 状态机；Deny 与 Always allow 为 ghost、Allow once 为 ink 主操作且排最右；命令/明细分级；回执 `role=status` + `useReceiptFocus` |
| Composer | `R8 packages/core/src/runtime/base/base-composer-runtime-core.ts` | 草稿 = text + attachments + quote + runConfig；`isEmpty` 同时看文本与可发送附件；在途提交与本地清理分离 |
| 上下文检查器 | `R8 packages/ui/src/components/react/…/utils/context-usage.ts`、`R8 apps/docs/lib/tool-trace.tsx` | 百分比=总量/窗口；65% warning、85% critical；缓存/推理口径因 provider 而异，明细列出但**不占条形份额** |
| 响应式/暗色 | `R8 apps/docs/components/pages/examples/clone-thread-shell.tsx`、`R8 packages/generative-frame/src/theme.ts`、`R7 app/components/home.tsx` | 侧栏 controlled collapse + 移动 Sheet；`md` 断点；token 分组 surface/text/border/accent/status/chart/type/shape；明暗切换写 body class |

### 11.1 三条核心决策判定

1. **标题层级重排（§0-1 / §4.1）**：**支持，无修正**。R7 `sidebar.tsx:172-199` 是一个标题+副标题+logo 的头；R8 `clone-thread-shell.tsx:104-131` 是 48px 栏头、14px 标题，移动端用 Sheet 标题（`:179-207`）。与「每个栏只有一个主标题、H1 不重复」一致。
2. **审批决策卡（§0-2 / §4.3）**：**需要小幅修正，已采纳到上文**。R1 把「拒绝」放最后是为了就地填理由；R8 `approval-card.tsx:144-188` 把 Deny / Always allow 做成次级 ghost、Allow once 主操作置最右，并用 `request/running/done/denied` 状态 + 回执 `role=status`。修正：`§0-2`、`§4.3` ASCII 与说明已改为「拒绝（次级，保留就地理由）→ 本会话免审（次级）→ 仅本次（主操作最右）」；回执仍只复用现有 `decidedBy` + 状态文案，不改后端语义。
3. **上下文检查器（§0-3 / §4.5）**：**需要小幅修正，已采纳到上文**。R8 `context-usage.ts:9-15,17-43,46-68` 明确百分比只用 provider total/context window、65/85 分级、缓存/推理因 provider 口径不同而不能分段。修正：`§0-3` 与 `§4.5` 已写明「条只表示总量/窗口，缓存只作为明细文本」。

### 11.2 已落地试点是否站得住

- **H1 20px**：**站得住**。R8 栏头 48px/14px、R7 头为标题+副标题，均不支持页面上再叠一个更大的 H1；无需回滚。
- **单一 meta 区 + 唯一 status chip**：**站得住，但断言范围需澄清**。R8 回执卡自带 `role=status`（`approval-card.tsx:189-214`），说明「同一页面永远只有一个 role=status」并不成立；试点断言 `role=status` 恰 1 个只在 `WorkbenchShell` 单独挂载、无详情/回执时为真。已在 `§8.3` 注明，后续做回执卡时不得把这条断言当回归红线。
- **`data-layout=three|two|one`**：**站得住**。R8 `clone-thread-shell.tsx:59-87,104-112,179-207` 用 controlled collapse + 移动 Sheet 表达同样三态，只是驱动源是受控状态而非 media query；中台沿用 media + `isMobile` 派生更贴合现有 `WorkbenchShell`，不改。

**结论**：R7/R8 对小标题层级与试点实现是纯支持；对审批动作主次和上下文用量条给出两处可落地的小修正，已在本节指出并同步改入 §0 / §4.3 / §4.5 / §8.3。无需回滚试点，也无需追加实现切片。

---

## 12. R9/R10 补充校验（2026-12-17）

- 范围：只校验 §0 三条决策与 §4.2 / §4.3 / §4.4 / §5 / §6 / §7 / §8.3；**不改本节之前的正文**，需要修正的写在 12.1 对应行，格式是「改哪一节 + 怎么改」。不改代码。
- 基线：`develop` @ `9844ce308`（工作台阶段 3「活动折叠摘要」已落地）。本节 R9/R10 **只指参考库代号**，与部分提交信息里表示「第 9 轮」的缩写无关，引用时一律写「R9（参考库）」语境。
- 方法：在 `/Users/zou/project/opensource` 执行 `python3 tools/refsearch.py "<中文>" --en "<english>" -k 10 --only R9,R10`，命中后用 `codegraph node` / Read 逐字读源码。R9 为 AGPL-3.0、R10 为 BSD-3 风格 + branding 条款：本节只留结构与交互结论，不复制代码、样式数值、文案与品牌资产；R10 路径中属于其产品名的目录段写成 `…`。
- 验收级别：参考库静态源码 + 本节引用的本仓已落地代码（**静态**），不含浏览器实测。

| 主题 | 检索命令（中文 / EN） | 命中路径 | 逐字依据 |
|---|---|---|---|
| 会话栏 / 搜索 / 分组 | `会话列表怎么按最近活跃排序和分组显示状态` / `conversation list sidebar sort by recent activity group pinned status search filter` | `R9 src/shared/data/types/conversationList.ts`、`R9 src/renderer/utils/chat/conversationListSort.ts`、`R9 src/renderer/components/chat/resourceList/base/ConversationListOptionsMenu.tsx`、`R9 src/renderer/components/chat/messages/list/messageSearch.ts`、`R10 src/lib/stores/chatList.ts` | 排序的 `by` 取 lastActivityAt / createdAt / name / orderKey 四档 + 方向，`orderKey` 表示手动顺序、固定 asc（`conversationListSort.ts:19-31`）；单个 `⋯` 菜单同时承载视图模式、排序子菜单、分组、全收 / 全展与管理动作（`ConversationListOptionsMenu.tsx:59-67`）；搜索在数据层按 part 建文档，命中带 0-based occurrence 与 message-group 级命中，明确用于「虚拟列表 DOM 外的已加载消息」（`messageSearch.ts:17-46`）；R10 把 status + sortBy 视图落 localStorage 并在刷新时回放，行上带 `pending_approval`（`chatList.ts:10,76-97`） |
| turn 时间线与 activity 折叠 | `对话消息按轮次分组 语义时间线 工具调用折叠` / `chat turn timeline message grouping tool call collapse activity fold` | `R9 src/renderer/components/chat/messages/utils/messageGroupKey.ts`、`R9 …/messages/blocks/toolGroupDigest.ts`、`R9 …/blocks/MessageProcessGroup.tsx`、`R9 …/messages/hooks/useMessageDisclosureState.ts`、`R10 src/lib/components/chat/Messages/Markdown/ConsecutiveDetailsGroup.svelte` | assistant 行按 `assistant${parentId}` 归组，即「回答归属它所答的那条用户消息」（`messageGroupKey.ts:6-9`）；折叠摘要按语义桶（写 / 命令 / 读 / 搜索 / 联网 / 子任务）聚合、**读与写按路径去重**、`waitingCount` 单独计数（`toolGroupDigest.ts:25-50,339-355,491-497`）；折叠分 single / intent / explore 三态且只合并**相邻**项，单条可见调用保留具体标题、不折叠成摘要（`toolGroupDigest.ts:510-530,641-700`）；折叠头耗时 = 墙钟 − 审批等待 span（`MessageProcessGroup.tsx:49,158-162`）；展开时锁滚动锚点并留 220ms 静置（`:181-190`）；折叠开合状态按 `(messageId, disclosureId)` 存 window-local UI cache，切会话回来仍在（`useMessageDisclosureState.ts:19-60`） |
| composer 与附件 / 禁用态 | `输入框 附件 发送按钮 禁用态 草稿` / `composer input attachment chips send button disabled state draft` | `R9 src/renderer/components/composer/ComposerContext.ts`、`R9 …/composer/variants/PermissionRequestComposer.tsx`、`R9 …/composer/variants/AskUserQuestionComposer.tsx`、`R10 src/lib/components/chat/MessageInput.svelte` | 输入区是**可被占位的 stage**：override 按 `priority` 取最高者渲染（`ComposerContext.ts:10,43`），审批 / 提问各自 `priority: 100` 直接替换输入区，而不是叠加禁用态（`AskUserQuestionComposer.tsx:36-45`）；禁用时整个输入容器 `inert` 并降透明度，另有原因面（`MessageInput.svelte:2307`）；发送可用 = 文本非空**或**附件非空（`MessageInput.svelte:3267`）；提问面板有 per-approvalId 草稿缓存 + schema 校验，重挂载不丢已答未交（`AskUserQuestionComposer.tsx:52-60,106`） |
| 审批 / intervention 呈现 | `审批确认卡片 允许拒绝 作用范围 风险 待处理` / `approval confirmation card allow deny scope risk pending intervention` | `R9 docs/dev/references/ai/tool-approval.md`、`R9 packages/agent-behavior/src/core/approval/approval.ts`、`R9 …/composer/variants/PermissionRequestComposer.tsx`、`R10 backend/…/utils/tool_approval.py`、`R10 src/lib/utils/toolPermissions.ts` | **请求消失的卡不得仍可回答**：流或连接结束时把 pending 卡退休成终态，停止提供没人能接收的问题（`tool-approval.md:64-69`）；终态分 `withdrawn`（轮次被停）/`unavailable`（无人可审）/`denied` 三类，`blockedByApproval()` 只把用户否决判成 denied（`approval.ts:24,26,41-46`）；命令**全文可滚动可复制**，只有「拒绝理由」按需展开，且展开理由 / 细节的 Enter 不提交决定（`tool-approval.md:93-95`）；一次只有一个 ask 处于 pending、其余排队，由完成事务推进下一项，且只有最后一个调用完成的那次事务能重启模型（`tool_approval.py:23-35,58-63`）；审批模式 full / ask / auto 在能力不可用时**降级为 ask**而不是保留已存偏好（`toolPermissions.ts:1-8`） |
| 右侧上下文 / 设置 / 模型选择 | `右侧设置面板 模型选择 上下文用量 会话详情` / `settings panel model selector context usage session details right sidebar inspector` | `R9 src/renderer/components/chat/shell/paneLayout.ts`、`R9 …/shell/paneWidthPolicy.ts`、`R9 src/renderer/pages/settings/ModelSettings/ModelSettings.tsx`、`R10 src/lib/utils/contextUsage.ts`、`R10 src/lib/components/chat/ModelSelector.svelte` | 右栏宽度按**内容类型**给预设（`inspector` / `navigation-list` / `profile`），各自 min/max 与独立持久化 key，「拖一个不影响另一个」（`paneLayout.ts:68-110`）；上下文分项是 `{system, tools, summary}`，且**用测得总量 × 各分项估算占比**缩放、余量归会话，避免用估算值去减测得总量（`contextUsage.ts:3,191-200`）；`chars/4` 估算显式排除元数据字段、base64 数据与推理密文（`:22-50`）；模型选择贴输入区、常用置顶，「设为默认」是独立动作且成功 / 失败都有反馈（`ModelSelector.svelte:1-50`） |
| 空态与响应式 | `空状态 加载骨架 断线 响应式窄屏抽屉` / `empty state loading skeleton offline responsive narrow screen drawer breakpoint` | `R9 packages/ui/src/components/composites/empty-state/index.tsx`、`R9 …/shell/paneWidthPolicy.ts`、`R9 …/AgentRightPane/workbenchDockLayout.ts`、`R10 src/lib/components/common/Drawer.svelte`、`R10 src/lib/components/chat/Activity.svelte`、`R10 backend/…/routers/activity.py` | 停靠让位有**顺序**：侧栏先让（存值 → 下限，中心保持 360 可用），再中心让（360 → 200 地板，栏钉在下限），再两者按比例缩，谁都不会塌到 0（`paneWidthPolicy.ts:14-32`）；自动收起带 4px 迟滞防抖动（`:62-70`）；窄屏收起按主区宽高的算术判定而非视口断点（`workbenchDockLayout.ts:164-190`）；抽屉支持 `onRequestClose`（有未保存内容可拦截关闭）、`isTopModal` 只关最上层、`isComposing` / `keyCode 229` 守卫（`Drawer.svelte:16-42`）；落地页「等你处理」列表有 `more` 截断标记且提示占一行预算（`Activity.svelte:84`；`activity.py:52-80`） |

### 12.1 逐条判定

| 现有决策（节） | 判定 | 依据与改法 |
|---|---|---|
| §0-1 / §4.1 标题层级（H1 20/600 + 单一 meta 区） | **无新增信息** | R9 栏头是「一个标题 + 一个 `⋯` 菜单」，R10 落地页也没有页内第二级大标题；与 §11.2 结论同向，不构成修正，无需改动。 |
| §0-2 / §4.3 / §5 审批决策卡 | **需修正（局部，3 处）** | ① **命令先给全文**：R9 明确「命令在可滚动、可复制区里给全文，只有拒绝理由按需展开」（`tool-approval.md:93-95`），而 §4.3 线框把 `npm run deploy` 放在 `[技术细节 ▾]` 之后 —— 改为命令块常显（单行滚动 + 复制），折叠对象只剩「其余技术细节」。② **卡片要能说明谁在问**：R9 的请求头带「发起者 / 子 agent + 任务链接 + 后台标记」（`tool-approval.md:90-92`；`PermissionRequestComposer.tsx:785-838`）—— §4.3 决策卡标题行加一个「发起者」位，§5「待审批」行补同一条。③ **终态三分**：把「轮次被停 / 无人可审」与「用户拒绝」分开（`approval.ts:24,26,41-46`），§4.3 回执与 §5 状态色各自加一档，取消不得显示成「已拒绝」。动作主次（拒绝次级 → 本会话免审次级 → 仅本次最右）**不变**，R9/R10 与 R8 同向。 |
| §0-3 / §4.5 上下文用量条 | **需修正（局部，可选切片）** | 现口径（只给 provider 总量 / 窗口，缺失显示 `—`）**保留**；R10 补的是「有总量之后分项怎么算」：分项 `{system, tools, summary, conversation}` 用测得总量按估算占比缩放、余量归会话，估算显式排除元数据与 base64（`contextUsage.ts:3,22-50,191-200`）。改法：§4.5 加一句「若后端日后补 `usage`，分项之和必须等于总量，且估算分项标注『估算』」；**不要**把本地估算当 provider 上报值。 |
| §4.2 会话栏视图控制 | **需修正（局部）** | R9 把「视图模式 + 排序（最近更新 / 创建时间 / 名称 / 手动）+ 分组 + 全收 / 全展」收进**同一个** `⋯` 菜单（`ConversationListOptionsMenu.tsx:59-67`；排序定义见 `conversationListSort.ts:19-31`），R10 还把视图持久化到 per-browser 存储（`chatList.ts:76-97`）。改法：§4.2「把 `status/kind` 过滤收进栏头单一菜单」扩为「过滤 + 排序 + 全收 / 全展 同菜单，视图选择持久化」；「手动排序」需要后端 `orderKey`，本轮不做、不写进 §4.2 目标态。搜索仍维持本地 `query`：R9 的「虚拟列表外也能命中」是数据层搜索，需新接口，**不采纳**（与 §4.2 现有判断一致）。 |
| §4.3 折叠摘要口径 | **需修正（局部）** | 已落地 `工具 N · 失败 M · 耗时 T`（`WorkbenchTimeline.tsx:130-142`），但 T 的口径 spec 一直没写死：现实现是**逐个调用 `stateChangedAt − createdAt` 求和**（只计有完整时间戳的调用），而 R9 的 T 是**墙钟 − 审批等待 span**（`MessageProcessGroup.tsx:49,158-162`）。改法：§4.3 明写「T = 工具执行时长之和（非墙钟），因此不再扣审批等待」——两种口径都对，混用会重复扣减。另加两条 R9 增量：折叠头**必须能报「N 待审批」**（`toolGroupDigest.ts:351-355`），避免折叠把决策藏起来；摘要按语义桶而非仅条数（`toolGroupDigest.ts:510-613`），单条不折叠。 |
| §4.4 Composer 禁用与「等待人类」 | **需修正（局部）** | ① 禁用态应让整个输入区 `inert` + 单独原因面（`MessageInput.svelte:2307`），不要只靠 `title`；② 发送可用 = 文本非空**或**附件非空（`MessageInput.svelte:3267`，与 R8 同口径）；③ 更成熟的做法是把「等待审批 / 提问」做成**原位占位替换**（composer override 栈按 priority 取最高者，`ComposerContext.ts:10,43`；`AskUserQuestionComposer.tsx:36-45`），而不是 composer 的又一种禁用态 —— 中台 §4.4 记为 v2 候选，本轮不改。 |
| §5 键盘契约 | **需修正（局部）** | R9 的 Enter=允许 / Esc=拒绝带五道护栏：用户偏好开关（`keyboardShortcuts`）、`ignoreEventWhen`（已处理事件 / IME / 目标是 button 的 Enter）、提交中禁用、`Kbd` 提示只画在真实按钮上、`aria-hidden`（`PermissionRequestComposer.tsx:55-66,730-762,959-995`）。改法：§5 键盘行补「开关 + IME / 按钮目标护栏 + 提交中护栏 + 提示画在按钮内」；**不采纳**全局 Enter=批准，中台保留「卡片有焦点才生效」的更保守作用域。 |
| §6 响应式断点 | **需修正（局部）** | R9 的停靠与否是**主区可用宽度算术**，不是 `@media (min-width:1280px)`：中心 360 可用 / 200 地板，栏先让位，自动收起带 4px 迟滞（`paneLayout.ts:4-6`；`paneWidthPolicy.ts:14-32,62-70`）。改法：§6 表加一列「判据」，把三栏条件写成「center 剩余 ≥ 360px 且已让位到栏下限」，把 `≥1280` 降级为**当前观测到的等价点**而非原因；迟滞数值可后定，但机制要留。右栏宽度按内容类型预设、独立持久化（`paneLayout.ts:68-110`），中台只有一种 inspector，保持单预设即可。 |
| §7 i18n | **需修正（局部）** | ① 行文案用「整句 + 占位槽」而不是 `状态 · 时间 · 计数` 硬拼，译文才能调整语序（`Activity.svelte:116` 起的槽位做法）；② 按钮换行按**视觉列宽**判定（CJK 记 2 列）并落 `data-layout` 的 stacked / inline 两值供测试断言（`PermissionRequestComposer.tsx:96-118,916-925`），这对 `本会话免审 / 仅本次` 这种中英宽度差大的动作行尤其必要。改法：§7 补这两条约束。 |
| §8.3 已落地试点的断言 | **无新增信息（但补一条理由）** | `H1 20px` 与 `data-layout` 三态仍站得住。R9 的 live region 是**空闲时也常驻**、只为让后续注入可被朗读（`PermissionRequestComposer.tsx:788-799`），这再次说明「全页 `role=status` 恰 1 个」不能当长期红线；§8.3 已有同结论，只需把这条也列为理由之一。 |

### 12.2 三条最重要的增量结论

1. **审批卡的三件必需品：看得到全文、认得清是谁在问、分得清为什么没了。** 中台现在的决策卡有 scope / risk / 动作，缺「命令全文常显」「发起者」「`withdrawn` / `unavailable` 与 `denied` 的区分」；后者尤其重要：把「轮次被停」显示成「已拒绝」会让用户以为自己否决过。这三项都是**纯呈现 + 本地派生**，不需要新 API。
2. **折叠摘要必须写死口径，并且不许藏决策。** `耗时 T` 在「工具执行时长之和」与「墙钟 − 审批等待」两种口径下相差一整个审批停顿；折叠头还必须能报「N 待审批」，否则待审批会随折叠一起消失。这两条应作为后续折叠类切片的验收项，而不是留给实现者即兴决定。
3. **三栏停靠要变成可测的算术规则，而不是断点魔法数字。** R9 给了完整模型：中心可用宽度 / 地板、让位顺序、迟滞、拖动超阈关闭、按内容类型预设宽度与独立持久化。把 §6 从「≥1280」改写成「center 剩余 ≥ 360px」之后，布局分支可以用单测断言，也天然摆脱「1024 到底算几栏」的争论。

### 12.3 边界与未完成

- 本节只做**静态**校验：未跑浏览器 / 真机，未验证 R9/R10 的这些模式在中台数据形状下是否同样成立。
- 未逐字核对（只到命中路径级）：R9 的会话行虚拟化与性能路径、R10 的附件上传状态机（`uploadMachine` 一类）、R10 管理端模型设置面板。若要据此改 §4.4 附件 / §8 设置页，需要另起一轮补读。
- 未专门检索的主题：暗色 token 与 `prefers-reduced-motion`（两库都复用各自主题系统，本轮未逐字读其 token 文件），故 §3 视觉语言**不等于**已被 R9/R10 校验。
- 本节的「需修正」均**未动实现**；涉及审批卡语义、折叠口径、断点判据的改动建议按 12.2 顺序另开切片，由一级裁决。
