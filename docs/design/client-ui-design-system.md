# 客户端 UI 设计系统规范（executor-desktop）

> **受众**：修改 `apps/executor-desktop/src/renderer/**` 的开发者与 agent。
> **状态**：稳定 · **最后核对**：2026-12-18
> 本规范是 executor-desktop 渲染层 UI 的唯一事实源；不覆盖 admin-web 中台。实现以 `src/renderer/styles/globals.css` 与 `src/renderer/ui/` 为准，本文与代码不一致时以代码为准并回写本文。

## 1. 设计原则

1. **内容优先**：界面安静、克制、工具化；对话、任务、日志是第一视觉焦点，装饰不抢信号。
2. **中性优先**：框架以中性色为主；颜色只表达动作或含义，不做装饰。
3. **语义色**：只用 `--bg-*` / `--fg-*` / `--success` 这类语义角色，不用「蓝」「绿」色名命名。
4. **表面层级**：层级靠应用底 → 面板 → 浮层的色差建立，阴影只给浮层与交互反馈。
5. **共享行为**：优先使用 `renderer/ui` 原语与复合件，不在页面里重写按钮、输入框、徽章、对话框的外观。
6. **模式无关**：亮暗同一套语义名，主题差异只在 `globals.css` 一处翻转，不写组件级 dark 色分支。
7. **可访问交互**：focus-visible、disabled、selected、invalid、loading 都必须可感知，不只靠颜色区分。
8. **单一事实源**：精确值归令牌与组件实现所有；页面不定义跨页面共享组件的样式。

## 2. 分层架构

```text
令牌层   styles/globals.css   语义色、字阶、间距、圆角、阴影、动效、字体栈（唯一字面量层）
原语层   ui/primitives.tsx    Button / Badge / Input / Textarea / Switch / Kbd / Spinner / Field ...
浮层层   ui/overlays.tsx      Dialog / Sheet / Popover / Tooltip / DropdownMenu / Tabs
组合件   components/          PageHeader / EmptyState 等页面级复合件
页面层   pages/** local-agent/** acf-console/**  只做布局与组合，不写共享控件外观
```

依赖只能自上而下：页面不得 import `ui/` 内部实现以外的样式变量；`ui/` 不得 import 页面组件。

## 3. 色彩令牌

### 3.1 面层次

| 角色 | 令牌 | Light | Dark | 用途 |
| --- | --- | --- | --- | --- |
| 应用底 | `--bg-app` | `#eceef2` | `#0b0c0f` | 窗口画布、最底层背景 |
| 面板 | `--bg-surface` | `#ffffff` | `#16181d` | 卡片、表单控件、常驻面板 |
| 浮层 | `--bg-elevated` | `#ffffff` | `#1e2128` | 弹窗、下拉、气泡、悬浮卡片 |
| 辅助面 | `--bg-subtle` | `#f1f2f5` | `#232732` | 徽章底、悬停底、内嵌弱填充 |
| 强辅助面 | `--bg-muted` | `#e5e7eb` | `#2c313e` | 开关未选中、次级按压底 |

- 暗色相邻面明度差 ≥4%（实测 app→surface +95%、surface→elevated +79%、elevated→subtle +38%），卡片边界不靠边框硬撑也能分辨。
- Light 下 surface 与 elevated 同色，浮层靠 `shadow-xs/sm/md` 抬升；不要把 elevated 画成比 surface 更深的面。
- 嵌套卡片不超过两层；内层圆角必须 ≤ 外层。

### 3.2 边框

| 令牌 | Light | Dark | 用途 |
| --- | --- | --- | --- |
| `--border-subtle` | `rgba(15,23,42,0.07)` | `rgba(255,255,255,0.09)` | 发丝线、卡片默认边 |
| `--border-default` | `rgba(15,23,42,0.12)` | `rgba(255,255,255,0.15)` | 输入框、浮层、强调边 |
| `--border-strong` | `rgba(15,23,42,0.2)` | `rgba(255,255,255,0.24)` | 悬停边、可点区域边界 |

- 暗色三档边框比亮色各提亮一档（发丝线不套用文本 ≥4.5:1 门槛）；卡片在暗色下靠面色差 + 发丝线即可分辨，不靠重边框硬撑。

### 3.3 文本

| 角色 | 令牌 | Light | Dark | 用途 |
| --- | --- | --- | --- | --- |
| 主文本 | `--fg-primary` | `#111215` | `#f5f5f7` | 标题、正文、控件值 |
| 次文本 | `--fg-secondary` | `#3f4451` | `#c6c9d6` | 说明、列表次要行 |
| 弱文本 | `--fg-muted` | `#525866` | `#a8acbd` | 占位、辅助标签 |
| 最弱文本 | `--fg-subtle` | `#646b7a` | `#9095a8` | 行号、禁用线索、时间戳弱提示 |

对比度实测（WCAG，on surface / on elevated）：

| 文本 | Light surface | Dark surface | Dark elevated |
| --- | ---: | ---: | ---: |
| primary | 18.73 | 16.31 | 14.80 |
| secondary | 9.74 | 10.76 | 9.76 |
| muted | 7.13 | 7.87 | 7.14 |
| subtle | 5.35 | 5.96 | 5.41 |

全部 ≥4.5:1。新增次级文字不得低于此档；禁用态可例外，但须另有可感知线索。

### 3.4 强调色边界

| 角色 | 令牌 | Light / Dark | 只允许表达 |
| --- | --- | --- | --- |
| 主操作 | `--accent` | 黑曜石 `#18181b` / `#f4f4f6` | 主按钮、选中开关；不用于焦点环 |
| 焦点环 | `--focus-ring` | indigo `#4f46e5` / `#818cf8` | 焦点环、选中态、运行中/进度 |
| 成功 | `--success` | `#059669` / `#34d399` | 完成、在线、通过 |
| 警告/待办 | `--warning` | `#d97706` / `#fbbf24` | 「需要你注意」：待审批、警告 |
| 危险 | `--danger` | `#dc2626` / `#f87171` | 失败、错误、删除、停止 |
| 信息 | `--info` | `#2563eb` / `#60a5fa` | 中性提示、链接线索 |

- 状态色均带 `*-soft` 软底令牌（如 `--success-soft`），徽章/轻提示用软底 + 实色文字，不用实色块。
- 琥珀只表示「需要注意」，不与成功/危险串用；indigo 不承担语义状态以外的装饰。

### 3.5 日志/终端面

| 令牌 | Light | Dark |
| --- | --- | --- |
| `--log-bg` | `#15181e` | `#0e1014` |
| `--log-fg` | `#e6e8ee` | `#dde0e8` |
| `--log-dim` | `#a6adbe` | `#a2a8bc` |
| `--log-info` / `--log-warn` / `--log-error` | `#7dd3fc` / `#fbbf24` / `#f87171` | 同左 |

日志 dim 文字对比度：Light 7.91、Dark 8.04，提到与次级文字同对比档，均 ≥4.5:1。

## 4. 字体与字阶

### 4.1 字体栈

- 无衬线：`"Fira Sans", -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`（拉丁/数字用已打包的 Fira Sans，中文回退系统黑体）。
- 等宽：`"Fira Code", "SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace`，用于命令、路径、代码、日志、度量数字。
- `@font-face` 已声明 400 / 500 600 / 700 三档 Fira Sans 与 Fira Code，`font-display: swap`；600 档覆盖 500，避免 `font-medium` 回落到 400 抹平层级。

### 4.2 字阶（六档，组件只引用令牌，不写任意值）

| 档位 | 令牌 | 字号 / 行高 | 用途 |
| --- | --- | --- | --- |
| xs | `text-xs` | 12px / 1.5 | 辅助文字、徽章、Kbd、表格次要行 |
| sm | `text-sm` | 13px / 1.5 | 控件、列表、界面 chrome（base 仍 13px） |
| base | `text-base` | 14px / 1.6 | 对话正文 `.acf-prose` |
| lg | `text-lg` | 16px / 1.3 | 小节标题、弹窗标题 |
| xl | `text-xl` | 20px / 1.3 | 页头标题 |
| 2xl | `text-2xl` | 24px / 1.25 | 指标数字、整页空态标题 |

- 行高随字号递减：13px→1.5，14px→1.6，≥16px→1.3。
- 度量数字（计数、token、时长、端口、金额、版本号）一律 `tabular-nums`：Badge、KPI 类组件与 `.acf-prose` 默认带上；通用工具类 `.tabular-nums` 保留供局部使用。

## 5. 间距与圆角

### 5.1 间距刻度

`4 / 8 / 12 / 16 / 24 / 32`（Tailwind `p-1`…`p-8` 刻度一一对应）。

- 卡片内边距 16；控件横向间距 8；分组纵向间距 16；页头–内容 24；列表行内间距 8。
- 同层组件间距一致；不写 `p-3.5`、`gap-1.5`、`py-2.5` 这类刻度外魔法值。

### 5.2 圆角

| 令牌 | 数值 | 用途 |
| --- | --- | --- |
| `--radius-card` | 12px | 卡片、弹窗、空态底板 |
| `--radius-control` | 8px | 按钮、输入框、下拉、分段控件 |
| `--radius-sm` | 6px | 小尺寸控件、内嵌标签、Kbd |
| `--radius-code` | 8px | 代码块、日志块 |
| `--radius-pill` | 9999px | 徽章、状态点、胶囊 |

内层圆角 ≤ 外层；浮层内嵌控件不反向放大圆角。

## 6. 动效

| 档位 | 令牌 | 时长 | 用途 |
| --- | --- | --- | --- |
| fast | `--motion-fast` | 120ms | hover、press、选中切换、工具行显隐 |
| base | `--motion-base` | 160ms | 入场、展开、折叠、卡片进入 |
| slow | `--motion-slow` | 200ms | 浮层、抽屉、弹层进出 |

- 缓动：`--ease-standard: cubic-bezier(0.4, 0, 0.2, 1)`；`--ease-out: cubic-bezier(0.16, 1, 0.3, 1)`。
- 可复用入场类：`.acf-fade-up`（消息淡入上移）、`.acf-card-in`（卡片入场强调）。
- `prefers-reduced-motion: reduce` 下全部动画/过渡退化为瞬时切换，不做位移动画。

## 7. 全局基座样式

- **滚动条**：宽高 8px，thumb 明暗各自有色阶，hover 加深；轨道透明。
- **选区**：`::selection` 用 indigo 淡底（Light `rgba(79,70,229,0.16)`，Dark `rgba(129,140,248,0.22)`）。
- **焦点环**：全局 `:focus-visible` 为 indigo 2px + 2px offset，覆盖全部交互控件；主按钮上也用 indigo 环，不用黑曜石描边充当焦点。
- **对话正文**：`.acf-prose` 14px/1.6；`pre` 代码块 12px 等宽、`--radius-code`、日志面；inline code 6px 圆角、subtle 底。
- **日志行**：`.log-line` 12px 等宽、6px 圆角；时间/级别固定列不换行，正文折行不横向滚动。

## 8. 共享原语清单

### 8.1 `ui/primitives.tsx`

| 原语 | 变体 / 尺寸 | 约束 |
| --- | --- | --- |
| `Button` | `variant`: primary · secondary · subtle · ghost · danger · danger-subtle · success · link；`size`: xs · sm · md · lg；`asChild`、`loading` | 根节点 `data-slot="button"`；高度/圆角/字重由共享基座拥有，明暗两主题一致；disabled / focus-visible / active 由原语拥有；焦点环 indigo。primary = `--accent` 令牌（暗色为浅灰底深字），secondary = 描边控件；页面不得绕开 Button 自写反白/白色 pill |
| `IconButton` | `variant`: default · ghost · danger；`size`: sm · md；`label`（必填）、`tooltipSide`、`tooltipDelay`（默认 300ms） | **纯图标按钮唯一接入点**；触控区 ≥28px（md 32px），图标 md 16px / sm 14px；`label` 同时落到 `aria-label` 与内置 Tooltip；`danger` 用于停止/删除；新代码不得用裸 `<button>` 包图标自写样式。Button 的 `icon` 尺寸仅保留兼容 |
| `Badge` | `tone`: neutral · accent · success · warning · danger · info；`size`: sm · md | 只读文本；胶囊圆角；默认 `tabular-nums`；KPI / 指标数字同样带 `tabular-nums` |
| `StatusDot` | `tone`: success · warning · danger · info · neutral · accent；`pulse` | 状态点；脉冲用同色软底 |
| `Card` | `elevated` · `interactive` | 卡片面 + 发丝边；悬停态由 `interactive` 开启 |
| `Input` / `Textarea` / `NativeSelect` | `invalid`；`inputSize`/`selectSize`: sm · md | 统一控件圆角、边框、焦点 halo；invalid 用 danger 边 + 软环 |
| `Switch` | Radix 开关 | 选中 `--accent`；焦点环 indigo |
| `Separator` | `orientation`: horizontal · vertical | 发丝分隔线 |
| `Kbd` | — | 等宽快捷键标签，6px 圆角 |
| `Spinner` | `size`: xs · sm · md · lg；`label` | 加载指示；`role="status"` |
| `Field` | `label` · `htmlFor` · `hint` · `error` · `required` | 标签 + 控件 + 说明/错误；必填在标签后红色 `*`，不做占位文字 |
| `SectionHeader` | `title` · `description` · `actions` | 小节标题 16px + 次级说明 + 右侧动作 |

### 8.2 `ui/overlays.tsx`

| 原语 | 说明 |
| --- | --- |
| `Dialog` / `DialogTrigger` / `DialogClose` / `DialogContent` / `DialogHeader` / `DialogTitle` / `DialogDescription` / `DialogFooter` | 居中模态；卡片 12px 圆角、浮层阴影；标题 16px |
| `SheetContent` | 右侧/左侧抽屉，全高滑出 |
| `Popover` / `PopoverTrigger` / `PopoverClose` / `PopoverContent` | 轻量气泡浮层 |
| `TooltipProvider` / `Tooltip` / `TooltipTrigger` / `TooltipContent` | 图标按钮提示接入点；悬停出现，文案次级色 |
| `DropdownMenu` / `DropdownMenuTrigger` / `DropdownMenuContent` / `DropdownMenuItem` / `DropdownMenuSeparator` | 右键/下拉菜单；`danger` 项用 danger 软底 |
| `Tabs` / `TabsList` / `TabsTrigger` / `TabsContent` | 分段 pill 控件；选中态浮起 + 极轻阴影 |

**实现约束**：变体用 `cva` 表达并导出类型；可访问行为用 `radix-ui` 无头原语；根节点写 `data-slot`；`disabled`、`focus-visible`、`aria-invalid` 的视觉状态写在变体里。图标按钮必须带 `aria-label`，并通过 Tooltip 暴露可读名称（接入由各页面切片完成）。

## 9. 页面布局约定

- **非工作台页**统一「页头 + 内容」：`PageHeader` = 图标底板 + 20px 标题 + 一句摘要 + 右侧动作；内容区紧随其后，页头与内容间距 24。
- **内容少的页面**：限宽容器 720–760px、内容上对齐；下半屏用低密度辅助信息卡（统计、近期记录、帮助入口）填充，不留「孤立卡片 + 整屏纯灰」。空态统一 `EmptyState` = 图标 + 一句话 + 一个主 CTA；整页空态 `size="large"`，面板内默认密度。图标底板走卡片体系（`--radius-card` + 发丝实线边）。
- **列表/详情**：详情信息行统一「标签 12px 次级 + 值 13px」，字段间距 12；长值折行时保持标签列对齐。
- **窄窗（≤1100px）**：会话栏收为抽屉、侧栏收为图标轨；呼出入口用 `IconButton` + 待办角标；抽屉/图标轨的响应式折叠由工作台/外壳切片落地。
- **双模式侧栏**：工作台会话栏与执行器侧栏共用 `SIDEBAR_WIDTH`（256，可拖 220–340，持久化键 `acf-wb-rail-width`）与同一 grid 列模板（侧栏 + 4px `ResizableHandle` + 主区），切模式不换宽度、不换起点；底栏共用同一 dock（border-t + `px-2 py-2` + `gap-1.5`，metrics→主题行间距一致），底部主题/设置/折叠控件同尺寸同字阶。执行器 nav tab 文字与工作台会话标题同字阶：`text-sm leading-snug`（13px / 17.875px，active 500、其余 400）；分组标题同为 `text-ui-xs font-semibold`（11px / 600）。
- **窗口拖动区**：只用 `app-drag` 标可拖区域，不要用整块容器 `app-no-drag` 吞掉空白；可交互元素由全局 `.app-drag :is(button, …)` 自动 no-drag；`p-1.5` 外框留白要有对应 `app-drag` 边条。
- **工作台会话行**：按工作区分组后不再重复 workspaceName 副行；单行 flex = 状态符号 / 标题组 1fr / 时间 auto。标题默认 `text-overflow: ellipsis`，悬浮时 `wb-session-title-scroll` 水平滚动看全文（prefers-reduced-motion 禁用），右侧 `wb-session-time` 显示 `relativeTime(updatedAt)`。
- **工作区组新建会话**：组头右侧 `wb-workspace-new-session` 必须把该组 `bucket.key` 写入 workspace，`createFromPrompt` 的 `workspaceRoot` 取「当前表单值 → 最近工作区」的优先级，不得被 recent[0] 覆盖。
- **全局新建会话**：顶部大按钮/右上角新任务不预挂工作区（`startNewSession` 先清空 workspace）；landing 的工作文件夹下拉提供「未选择（默认工作区）」/已有 recent/「添加工作区」。未选就提交 → `workspaceRoot='__default_workspace__'`，左侧 `projectBucketsInline` 以 `rail.defaultWorkspace` 显示「默认工作区」分组。
- **会话行悬浮**：默认显示 `wb-session-time`、三点隐藏；`.wb-session-row:hover` 隐藏时间（opacity）并显示 summary 三点；同一 hover 对 `.wb-session-title-text` 应用 `wb-session-title-scroll`（整行触发，shift 由 row onMouseEnter 量 scrollWidth-clientWidth；prefers-reduced-motion 禁用）。
- **会话行时间**：`wb-session-time` 为 10px / leading-none、`self-center text-right -mr-2`，贴 row 右缘（约 6px 留白）；中文相对时间用「N 分钟 / N 小时 / N 天」不带「前」；`wb-row-menu` 用 absolute 定位不再占 flex 位。
- **新会话工作区悬浮下拉**：只在 `WorkbenchLanding` 显示，位于 composer 容器**外**的左上角上方（`absolute bottom-full left-0 mb-0.5`，同 left 缘）；trigger 透明、只显示 `FolderOpen` +「默认」/当前工作区 basename + ChevronDown；点击开 `Popover` 自定义搜索选择器（`Input` 搜索 + 默认/工作区 listbox + 添加工作区 + 空态），不是原生 select；对话开始后 landing 卸载即不显示。
- **Composer 设计（单层壳 + 单行工具条）**：`rounded-2xl` 单层壳（border-subtle、p-3、shadow-sm、focus-within 仅浅边框/阴影，无粗 ring）；editor → 单条 `wb-composer-actions` toolbar（border-t /70）：左 leading actions（文件/斜杠），右 model pill + permission + context usage + 圆形发送（h-8 w-8 rounded-full ArrowUp，aria-label）；不再用双层横线与常驻 hint 文字，权限 pill 只显短词。
- **新会话模型/权限**：模型用 Popover 自绘列表（`wb-model-picker-trigger`，选项含 label+model+Check）不是裸 select；权限复用 `PermissionMenu` 三态菜单（按需审批/计划只读/全部允许），草稿 `draftPermissionMode` 创建成功后 `setSessionPermissionMode` 落盘，点击不得直接跳设置。
- **新会话草稿页**：中央分时问候按本地小时 6 档（5–9 早上好 / 9–12 上午好 / 12–14 中午好 / 14–18 下午好 / 18–23 晚上好 / 其余夜深；`text-ui-xl font-medium`）+ 淡色品牌水印（`acf-fox.png` 240px、opacity 0.07、`pointer-events-none`、`aria-hidden`）；composer 下方 `wb-draft-suggestions` 4 条 pill（plan/risk/explain/test），点击只把 `localWb4.quick.*Prompt` 预填进 `wb-start-input` 并聚焦，**不自动发送**，busy 全 disabled。
- **对话问题导航**：≥2 轮且非 idle 的会话在 `wb-conversation-wrap` 左侧（`absolute inset-y-0 left-3 w-6`，`hidden lg:flex`）显示 `wb-turn-navigator` 刻度条；每轮 `wb-turn-nav-item-{index}` 一条横线（active `bg-fg-primary w-4`），hover/focus 显示 `wb-turn-nav-tooltip-{index}`（用户问题 line-clamp-2 + 助手预览 line-clamp-3）；点击用 `getBoundingClientRect + scrollTop − 12` 平滑滚到 `[data-testid="wb-turn"][data-turn-index=index]`；滚动高亮取「首个完整可见轮，否则最大可见重叠轮」；`aria-current="location"`、`aria-label="跳转到第 N 条问题"`。
- **工作区顶栏上下文**：会话态顶栏在工作区标题后渲染 `wb-header-workspace`（工作区 basename，`text-ui-xs text-fg-subtle`，truncate）与 `wb-header-branch`（Git 分支胶囊：`GitBranch` 图标 + `text-ui-xs`，`border-border-subtle bg-subtle/60`），缺少对应数据时整块不渲染；分支只由 `getWorkspaceGitStatus(workspaceRoot, sessionId)` 的 `isGitRepo && branch` 派生，fetch 只在 session id/workspaceRoot 变化时触发，取消旧响应。
- **侧栏时间线视图**：会话栏「分组」筛选提供 按项目 / 按时间 / **时间线** 三态（`acf-wb-rail-grouping` 持久化）；时间线在 pinned 段之后渲染 `wb-rail-timeline` + `wb-rail-timeline-group[data-timeline-bucket]`，按 今天 / 昨天 / 2 天前 / 3 天前 / 本周 / 上周 / 本月 / 上月 / 更早 分组；本地日历日差用 UTC 日计数避免 DST；自然周起点按 UI 语言（zh 周一、en 周日）；`sort=created` 用 createdAt，其余用 updatedAt；无内容的档不渲染。
- **侧栏筛选入口（用户口径）**：视图（按项目/按时间/时间线）、排序、按未读等筛选类控件**只放 `wb-filter-panel` 浮层内**（`wb-rail-group-toggle` / `wb-rail-sort` / 未读开关），**不得在侧栏头部放常驻 quickbar**——256 宽放不下，用户明确要求放筛选按钮（2026-12-19 已回退 `wb-rail-quickbar`）。
- **顶栏更多菜单**：会话态 `wb-header-more` 打开 `wb-header-more-menu`（role=menu），四项：`wb-header-more-copy-session`、`wb-header-more-copy-workspace`、`wb-header-more-reveal`、`wb-header-more-settings`；Esc/外点关闭；字段缺失项不渲染（不编造）。复制优先 window.electronAPI.writeClipboardText，降级 navigator.clipboard；显示目录走 window.electronAPI.openWorkspaceFolder。
- **全局快捷键**：`shortcuts/workbench-shortcuts.ts` 的 `resolveGlobalShortcut` 真值表：Ctrl/Cmd+K 原命令中心、1..7 切页签不变；新增 B 侧栏（workbench 点 `wb-sidebar-toggle`、其余页 setManualOverride）、J 底终端（仅 workbench）、`,` 设置、N 新建会话（同 onNewWorkbenchSession：切 workbench + rAF click wb-new-session）；alt/shift/IME 不触发，editable 只阻挡新增四键。
- **命令中心分组**：空搜索首页先「当前任务最近变更」（`cc.group.recentChanges`，最多 3 条从 session.changedFiles / getSession steps 派生），再最近任务/最近变更文件；动作分组为 Suggested → Panels（切换底部终端/切换详情面板/侧栏）→ Configure（主题/打开系统设置）；groupOrder 固定 change→task→file→suggested→nav→panels→configure→transcript。
- **输入约定**：消息/命令输入框 Enter 发送、Shift+Enter 换行；输入法组合态（IME composing）期间不触发发送。
- 页面文件的 `className` 只允许布局类、状态类与 `ui/` 导出的结构类；不得出现共享控件的样式定义。
- **执行器模式统一骨架**：每页只保留一个可见 h1（20px `text-ui-xl font-semibold`，PageHeader）+ 一句摘要；ShellTitleBar 不重复 activeLabel/在线胶囊/工作台待看数。内容居中 PageFrame `mx-auto w-full px-6 py-5 gap-4`，常规 1200、中台 1120、设置独立工作区 960。同层卡片 `rounded-card border-border-subtle bg-panel p-4`。
- **设置页独立工作区**：`config` 页签不叠全局执行器侧栏，只用单一设置导航（默认 256px，与外壳共享 220–340 拖拽，≤820px 收成 56px 图标轨）；侧栏顶部放「返回工作台」与搜索，导航按用户任务分组；内容列按分区内容自适应（常规/外观/运行时阅读列、模型/资源页全宽），只保留一个一级页头（当前分区名），分区内部用 `text-ui-sm font-medium text-fg-muted` 小分组标题，不重复 `PageHeader`。作用域选择器只在扩展页显示；轻量分区用真实生效摘要/引导块收尾，不留半屏空白。
- **设置字段归属**：界面语言/外观主题/系统通知只归「外观」，日志级别/启动/诊断维护只归「数据与统计」；搜索与脏点按 `VIEW_FIELD_KEYS` 的视图维度归属，字段不得在两个视图重复出现。扩展资源双列网格，空态为透明底 `border-dashed border-border-subtle`，不与真实资源卡混淆。

- **图标+文字光学居中**：有直接 `svg.lucide` 图标的容器，其直接子 `span` 统一 `line-height:1`（globals.css 全局规则）——Fira Sans 的 line box 上留白会让 11–13px 字形中心比 flex 中心高约 0.9px；StatusDot 内层 `h-full w-full`、`data-slot="status-dot"` 且含它的容器 line-height:1，确保「执行器状态」圆点与文字中心一致（dotCenter=textCenter）。
- **组件文案**：主题按钮可见文字只用主题状态词（跟随系统/浅色/深色），不得加「主题：」前缀（与工作台一致；aria/title 可带）；执行器状态三粒读数胶囊只显示数字，不加「成功/失败/运行中」可见文字（aria/title 可说明）。
- **执行器侧栏折叠态**：56px 图标轨内的 `ModeSwitch compact` 只渲染一个目标模式图标按钮（工作台方向用 `Sparkles`，点击直接切换），`aria-label`/`title`/Tooltip 为「切换到工作台」，不得把双段轨道/滑动指示器压进去；`ExecutorMetrics collapsed` 只显示居中的 `StatusDot` 状态颜色点（`size-2`），文字与三粒读数全隐，完整详情留给 aria/title。展开态保持原样。
- **执行器状态监控**：首屏按三问排 Hero——运行状态(在线大字) → 接活能力(并发·端口) → 需要处理(待处理)；今日次数/成功率放进唯一的「今日执行」明细条（KpiRow），Hero 不再重复同一文案。只显示当前可用主操作（在线→停止 danger-subtle 内联确认，停→启动 primary；缺桥 disabled），刷新放 PageHeader 右侧「更新于 HH:mm」。
- **执行器日志中心**：日志面只用 `--log-bg/--log-fg/--log-warn/--log-error`（不得在 `bg-panel` 上放 `LOG_LINE_LIST_CLASS` 的浅色字）；级别用 Tabs，跟随最新为 toggle，换行/复制/导出/完整查看器收 ⋯；文件栏日期主、文件名次。
- **执行器其他页**：History 首屏自动选最新（无 selected 才显示 EmptyState），清空历史入 ⋯ Dialog；Apps 单态主按钮＋⋯ 危险项，日志卡 flex-1 撑满；Console 无卡片页头、审批 reason 主标题/ID 次行；Settings PageHeader 唯一 h1，作用域与正文同 780 对齐、节标题 h2。执行器导航分组：值守/资源/平台（旧「工作空间」组名不再用于执行器）。

## 10. 可访问性要求

- 所有可交互控件键盘可达；`focus-visible` 环统一 indigo 2px + 2px offset，不允许用主色描边替代焦点环。
- 文本对比度 ≥4.5:1（见 §3.3 实测表）；状态不只靠颜色：失败/错误须配图标或文字线索。
- 纯图标按钮必须用 `IconButton`：`aria-label` 与内置 Tooltip 一体接入，Tooltip 作为可读名称补充，不替代 `aria-label`；不得在页面用裸 `<button>` 包图标自写样式。
- `prefers-reduced-motion` 下无位移动画；加载态有 `role="status"` 与可读标签。
- 表单错误通过 `aria-invalid` + `role="alert"` 暴露；必填标记在标签旁，不写进占位符。

## 11. 开发流程

1. **定性**：先翻译成语义角色（背景/表面/主操作/危险/成功……），不是色号。
2. **找原语**：查 `ui/index.ts`；已有 → 用变体，不改 className。
3. **缺口提案**：原语不够用时在原语公开 API 加 variant/prop（带默认值，只增不改），补自检；不在页面 fork 同名控件。
4. **改令牌**：只有真正的语义缺口才改 `globals.css`；只给真实消费方加，并核对对比度与动效档位。
5. **过门**：

```bash
cd apps/executor-desktop
npm run typecheck:renderer
npm run check:ui-design-system
npm run test:renderer
```

## 12. 守卫边界

- `apps/executor-desktop/scripts/ui-design-system-guard.mjs`：globals.css 必需令牌齐全；零 antd / `@ant-design/x` / `@ant-design/icons` 导入；零旧层 CSS 文件回流；`ui/` 分层边界（相对导入不出 `ui/`，外部依赖仅白名单）。
- 基线棘轮：`apps/executor-desktop/scripts/ui-design-system-baseline.json` 计数只减不增，不得上调；新文件不得新增裸色字面量。
- 尺寸棘轮：`scripts/check-size-caps.mjs` 守护单文件/函数行数；超限须登记基线或行内 `ALLOW:` 说明。
