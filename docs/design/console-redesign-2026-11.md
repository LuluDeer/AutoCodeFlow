# 中台「执行总览 / 工作台」全面重构设计稿（2026-11）

状态：**已落地**（2026-12-01 `a1ba8ca3` 执行总览按 cx 设计系统重写信息层级、`373a5a60` 工作台收敛单一流程；2026-12-02 `53a1f26d` 补路由级 i18n 装载与运行时取数优化）。设计裁决仍以本文为准；实现与本文冲突时改实现。
适用范围：`apps/admin-web` 的 `/dashboard`（执行总览）与 `/workbench`（工作台）两页及其子组件、样式。
> **口径提示（2026-12-04 补）**：本文写作时 i18n 还是 `src/locales/zh.ts` + `en.ts` 两个大文件，文中相关的文件路径、键数与「三处同改」说法均按当时布局。2026-12-01 的 F1 分包后，词条的事实源是 `src/locales/groups/<unit>.{zh,en}.ts`（33 组），`zh.ts`/`en.ts` 退化为 83 行 barrel，生产按路由动态装载（`RouteI18nGate`）。现行结构见 [admin-web i18n 分包](../atlas/01-apps/admin-web/README.md#i18n-分包f12026-12-01-起)。本文其余部分属设计时点记录，读时以「当时的判断」为准。

> **文档性质**：**活文档**——本文随代码更新维护；与实现冲突时以代码为准，并回头改本文（改完更新文首日期）。

不在范围：MainLayout 头部/侧栏 IA、其他页面。

---

## 1. 现状诊断（重构前取证）

取证脚本：`apps/admin-web/scripts/redesign-shots.mjs`（真实构建产物 + 路由夹具，无后端），
截图：`/tmp/acf-redesign/before/{dashboard,workbench}-{light,dark}.png`（1440×900）。

执行总览的硬伤：

1. **没有层级**。四块「KPI 大数字」挤在一条无边容器里，绿色下划线像是渲染残留；
   成功率数字旁再套一个 96.4% 圆环，同一信息重复两次。
2. **行动区是残骸**。「现在需要处理」+ 一个内嵌空卡「待我审批／卡点单数量待后端提供」+
   「运行中 7／详情」+ 右侧一列无标题任务名，像三套设计拼在一起。
3. **口径标签污染**。`随当前项目`、`全局口径` 徽章出现在 5 处，读者要先读标签才能读数字。
4. **图表坏掉**。左轴 260/195/130/65、右轴 100%/75%…，折线被压平；y 轴没有单位，
   图例与刻度争抢注意力。
5. **栅格不稳**。「北极星」整条横带只有一行字却占 90px；「执行器资源」卡片被裁成两行；
   最近执行表头与内容字号同级，扫读困难。
6. **文字过小过散**：正文 12–13px、字重 500 以下、行距 1.45，页面像监控截图而不是控制台。

工作台的硬伤：

1. **左栏是坏的**：顶部一条横向滚动条残影，白色胶囊「新建会话」压在边框上，
   列表空态给了两段重复文案和第二个「新建会话」按钮。
2. **主区没有主体**：`一句话开始协作` 28px 黑体独占一行，输入框是裸 textarea，
   下方四张起步卡各带一条绿色上边框，卡片间距 8px，像未完成的原型。
3. **三栏没有边界语义**：左/右栏都是灰色块 + 绿色上边框，中栏是白底，
   读者无法判断哪一栏是可交互的。
4. **右栏 inspector** 顶部 0/0/0 三个数字无标签层级，下面四段空态文案平铺，
   边缘出现多余滚动条。
5. **会话态**：时间线与 Composer 的分界靠一条绿色 hairline，消息没有角色锚点。

结论：不是「换皮」问题，是**布局词汇、信息层级、卡片语义、栅格节奏**整体缺失。
因此本轮新建一套页面级设计系统（`cx-*`），推翻重写两页的组合层与样式层。

---

## 2. 设计原则

1. **一个页面只有一个主标题**。h1 24–26px/600；上面只允许 11px 的 eyebrow（可选）。
2. **每块信息住进卡片**。卡片 = 白面 + 1px 边框 + 14px 圆角 + 极轻投影；
   禁止用灰色大块 + 绿色 hairline 充当分区（除非是表格分组头的内嵌面板）。
3. **卡片头部三件套**：标题（14px/600）＋ 副标题（12px/400 次要色）＋ 右侧操作；
   三者同一行，底边不画线（靠 16px 间距分隔）。
4. **数字优先**：KPI 数值 30px/600 等宽数字；标签 12px 次要色；脚注 12px。
   一个数字只出现一次，口径写在卡片脚注或页头，不在每张卡上贴徽章。
5. **动作有去处**：任何「计数」右侧必须有箭头或按钮；任何空态必须有下一步。
6. **节奏**：页面 padding 20/28；栅格 gap 16；卡片内边距 18–20；分区之间 20。
7. **颜色克制**：品牌绿只出现在主按钮、选中态、正向 delta、焦点环；
   状态色只出现在状态 pill 与图标；其余全是中性色。
8. **暗色同构**：所有颜色走 `--cx-*` 令牌，两套主题同一套结构。

---

## 3. 令牌（追加到 `src/styles/acf-tokens.css`）

| 令牌 | 亮色 | 暗色 | 用途 |
|---|---|---|---|
| `--cx-canvas` | `#f4f5f7` | `#07090c` | 页面画布 |
| `--cx-surface` | `#ffffff` | `#101318` | 卡片 |
| `--cx-surface-2` | `#f8f9fb` | `#151920` | 内嵌区/表头 |
| `--cx-surface-3` | `#eef1f5` | `#1b2029` | 图标底/输入框底 |
| `--cx-border` | `#e4e7ec` | `#242a34` | 1px 边框 |
| `--cx-border-strong` | `#cfd4dc` | `#333b47` | 输入框/hover |
| `--cx-ink` | `#0f172a` | `#f2f4f7` | 主文字 |
| `--cx-ink-2` | `#475467` | `#a9b2c0` | 次要文字 |
| `--cx-ink-3` | `#8b95a5` | `#737d8c` | 三级/占位 |
| `--cx-accent` | `#15803d` | `#15803d` | 主按钮底（与 `--color-cta` 同源） |
| `--cx-accent-ink` | `#15803d` | `#4ade80` | 绿色文字/图标 |
| `--cx-accent-soft` | `#edfdf3` | `rgba(74,222,128,.12)` | 选中/浅底 |
| `--cx-accent-line` | `#b7ecc9` | `rgba(74,222,128,.28)` | 浅边框 |
| `--cx-warn*` / `--cx-danger*` / `--cx-success*` / `--cx-info*` | 各 3 档（ink/soft/line） | 同 | 状态 |
| `--cx-shadow-card` | `0 1px 2px rgba(16,24,40,.05)` | 黑底 + 内描边 | 卡片 |
| `--cx-shadow-hover` | `0 8px 24px -12px rgba(16,24,40,.18)` | 同 | hover |
| `--cx-radius-sm` / `--cx-radius` / `--cx-radius-lg` | `8 / 12 / 14` | 同 | 形状 |

`--cx-accent` 必须恒等于 `--color-cta`（白字对比度 ≥4.5:1，见 `primary-button-contrast.ux.test.ts`）。

---

## 4. 基础组件契约（`src/styles/console-v5.css`）

> 只有类名与结构是契约；实现可用 antd 组件，但外观必须由这些类承载。
> 禁止在组件里写 hex/px 魔法数（用 `theme.useToken()` 或 CSS 类）。

### 4.1 页面骨架

```html
<div class="cx-page">                     <!-- max-width 1560, padding 20 28 40, flex column gap 20 -->
  <header class="cx-page-head">
    <div class="cx-page-head-main">
      <div class="cx-eyebrow">…</div>      <!-- 11px/600, letter-spacing .08em, ink-3 -->
      <h1 class="cx-title">…</h1>          <!-- 26px/1.2/600 -->
      <p class="cx-sub">…</p>              <!-- 13px/1.5, ink-2, max-width 760 -->
    </div>
    <div class="cx-actions">…</div>        <!-- flex gap 8, align center -->
  </header>
  …
</div>
```

### 4.2 栅格

```html
<div class="cx-grid">                      <!-- 12 列，gap 16 -->
  <section class="cx-col-3">…</section>    <!-- span 3/4/6/8/12 -->
</div>
```

- ≥1280：12 列；820–1279：KPI 2×2、主栅格 12 列（趋势 12、行动 12）；<820：单列。

### 4.3 卡片

```html
<section class="cx-card cx-col-8">
  <div class="cx-card-head">
    <div>
      <h2 class="cx-card-title">…</h2>
      <p class="cx-card-sub">…</p>
    </div>
    <div class="cx-card-tools">…</div>
  </div>
  <div class="cx-card-body">…</div>
</section>
```

### 4.4 KPI

```html
<div class="cx-kpi">
  <div class="cx-kpi-label"><span class="cx-kpi-icon">…</span>执行成功率</div>
  <div class="cx-kpi-value">96.4<span class="cx-kpi-unit">%</span></div>
  <div class="cx-kpi-foot"><span class="cx-delta cx-delta--up">+2.1%</span> 近 7 天</div>
  <div class="cx-kpi-spark">…</div>        <!-- 34px 高，无坐标轴 -->
</div>
```

### 4.5 行动行（可点击）

```html
<a class="cx-action-row" href="…">
  <span class="cx-action-icon cx-action-icon--warn">…</span>
  <span class="cx-action-main"><b>待我审批</b><small>3 单等待处置</small></span>
  <span class="cx-count cx-count--warn">3</span>
  <span class="cx-chevron">→</span>
</a>
```

### 4.6 密度表

```html
<table class="cx-table">
  <thead><tr><th>状态</th>…</tr></thead>
  <tbody><tr><td><span class="cx-pill cx-pill--danger">失败</span></td>…</tr></tbody>
</table>
```

- th：11px/600，`letter-spacing .06em`，ink-3，底 `--cx-surface-2`，上下 10px；
- td：13px，padding 12px，行高 1.45，底边 1px；hover 行底 `--cx-surface-2`；
- 数字列右对齐 + `font-variant-numeric: tabular-nums`。

### 4.7 状态/徽章

- `.cx-pill`：11.5px/600，padding 2px 8px，radius 999，soft 底 + ink 字；
- `.cx-chip`：28px 高，1px 边框，12px，可带 `.cx-dot`（7px）；
- `.cx-dot--live` 有 2s 呼吸动画（`prefers-reduced-motion` 下关闭）。

### 4.8 空态

```html
<div class="cx-empty">
  <span class="cx-empty-icon">…</span>
  <p class="cx-empty-title">暂无数据</p>
  <p class="cx-empty-desc">下一步可做的事</p>
</div>
```

### 4.9 工作台专用

- `.cxwb`：`height: calc(100vh - 头高 - 40px)`，grid rows `auto 1fr`，gap 16；
- `.cxwb-body`：`grid-template-columns: 264px minmax(0,1fr) 320px`；
  同时保留旧钩子类 `v4-workspace`、`wb-ux-shell`（测试钉子）；
- `.cxwb-panel`：卡片壳，`min-height:0; display:flex; flex-direction:column`；
- `.cxwb-rail` / `.cxwb-center` / `.cxwb-inspector`；
- `.cxwb-session`：grid `8px 1fr auto`，active 态 `background:accent-soft + inset 2px 0 accent`；
- `.cxwb-hero`：max-width 720，居中列，gap 18；
- `.cxwb-composer`：1px 边框 + radius 14 + focus-within 3px ring；
- `.cxwb-suggest`：2×2 卡片，无绿色 hairline；
- `.cxwb-msg`：grid `30px 1fr`，用户消息反向 + 气泡底 `--cx-surface-2`；
- `.cxwb-stat`：3 列，数值 20px/600；
- 移动端：<1280 隐藏 inspector（抽屉），<820 单列 + rail 抽屉。

---

## 5. 执行总览布局

```text
┌ cx-page ───────────────────────────────────────────────────────────────────┐
│ eyebrow 执行总览 · 数据实时           [项目范围] [7天|14天|30天] [刷新] [● 实时]│
│ h1 执行中心                                                                │
│ sub 写目标 → 确认计划 → 审批后执行 → 每步留痕…                              │
│ ───────────────────────────────────────────────────────────────────────── │
│ [KPI 成功率][KPI 今日执行][KPI 运行中][KPI 在线执行器]      （12 列 × 3）    │
│ ┌ 执行趋势 (8) ─────────────────────┐ ┌ 现在需要处理 (4) ────────────────┐ │
│ │ head: 趋势 + [7/14/30]            │ │ head: 需处理 + 去工作台发起      │ │
│ │ 260px area chart + 图例 + 脚注     │ │ 待审批 / 失败 / 卡住 / 运行中    │ │
│ └───────────────────────────────────┘ └─────────────────────────────────┘ │
│ ┌ 业务结果 (12，仅 ADMIN)：一行 4 个指标 + 分隔线 ────────────────────────┐ │
│ ┌ 失败 Top 任务 (4) ┐ ┌ 执行器资源 (4) ┐ ┌ 调度延迟 (4) ────────────────┐ │
│ ┌ 最近执行 (12)：密度表 ─────────────────────────────────────────────────┐ │
└────────────────────────────────────────────────────────────────────────────┘
```

口径呈现规则：

- 页面级「项目范围」只在全局顶栏项目选择器出现一次（可交互）；页头不再重复只读 chip，也不在 KPI 上贴徽章；
- 执行趋势图（R7 落地）用**单 Y 轴（次数）**，成功/失败同轴堆叠面积；成功率只在卡片脚注与 hover tooltip 以文字呈现，不再画第二条线或右轴；
- KPI 脚注写清口径（如「近 7 天 · 含超时」）；
- 全局口径的「执行器资源/调度延迟」在卡片副标题写「全局」并保留
  `scope-group-global` 测试锚点（sr-only 或副标题内联，不单独占一行）。

必须保留的行为/锚点（详见 `docs/design/dashboard-contract.md`）：`boss-cockpit`、
`kpi-success-rate`、`kpi-running`、`boss-approval-*`、`dashboard-attention-*`、
`north-star-card`、`failure-top-list`、`executor-heat-*`、`scheduler-latency-card`、
`recent-failures-*`、`dashboard-empty-guide*`、`scope-group-project/global`、
`metrics-stream-*`、趋势 7/14/30、深链 href（failed/timeout + windowDays）。

---

## 6. 工作台布局

```text
┌ cxwb ──────────────────────────────────────────────────────────────────────┐
│ 顶条：h1 工作台 + 「12 个会话 · 3 进行中」      [● 实时] [新建会话 primary] │
│ ┌ rail 264 ────┐ ┌ center ──────────────────────┐ ┌ inspector 320 ───────┐ │
│ │ [搜索会话]    │ │ 空态 hero：                  │ │ [事实 | 说明]         │ │
│ │ 进行中 (2)    │ │   AI Agent / 从一句话开始     │ │ 3 stat tiles          │ │
│ │  · 会话 A     │ │   描述目标 → 分步执行 → 留痕  │ │ 计划 / 审批 / 产物     │ │
│ │ 最近 (n)      │ │   [composer 大输入]           │ │ 文件上下文             │ │
│ │  · 会话 B     │ │   [起步卡 2×2]                │ │                       │ │
│ │ [+ 新建会话]  │ │ 会话态：头 + 时间线 + composer │ │                       │ │
│ └───────────────┘ └───────────────────────────────┘ └───────────────────────┘ │
└────────────────────────────────────────────────────────────────────────────┘
```

- 保留测试钩子：`workbench-page`、`workbench-rail-column`、`workbench-center`、
  `workbench-empty-composer`、`workbench-center-empty`、`workbench-empty-start`/`-quick-*`、
  `workbench-rail-session`、`workbench-start-task`、`workbench-rail-toggle`、
  `workbench-inspector-toggle`、`wb-ux-*`、`v4-workspace*`、`v4-col*`。
- 空态不再出现两个「新建会话」；rail 底部是唯一新建入口。
- 起始 prompt 仍走 `onSend({prompt, cadence:'once', params:{}, attachmentNames:[]})`。

---

## 7. 文案

不新增硬编码中文；新增文案必须同时落到 `src/locales/zh.ts` + `en.ts`。
优先复用既有 key（`dashboard.*`、`workbench.*`）。允许新增一组 key 前缀：
`console.*`（仅本两页），由 lead 统一写入两个 locale 文件，子 agent 不得直接改 locale。

---

## 8. 验收

1. `npm run build`（tsc + vite）通过；
2. `npx vitest run` 中 dashboard/workbench 相关套件全绿（行为契约不降级）；
3. `npm run lint:i18n` 通过（无新增硬编码、无缺键）；
4. 浏览器级截图（1440×900 / 1280×800 / 1024×768 / 390×844，亮暗）：
   - 无横向滚动条、无控件重叠、无文字截断；
   - 首屏层级：h1 唯一，卡片标题 14px，正文 13px，KPI 30px；
   - 空态不出现占位符文案（如「卡点单数量待后端提供」）；
5. 交互冒烟：趋势 7/14/30、刷新、待审批→/inbox、失败→/executions、去工作台、
   最近执行行→执行详情；工作台新建会话、起步卡、发送、rail 切换、inspector 抽屉。

---

## 9. 文件所有权

| 范围 | 文件 |
|---|---|
| lead | `styles/acf-tokens.css`、`styles/console-v5.css`、`docs/design/*`、locale 两个文件 |
| dashboard agent | `pages/DashboardPage.tsx`、`components/dashboard/*`、`components/PageHeader.tsx`（仅当必要）、`styles/dashboard-v5.css` |
| workbench agent | `pages/WorkbenchPage.tsx`、`pages/workbench/*`、`components/workbench/*`、`styles/workbench-v5.css` |
| verify agent | 只读 + `apps/admin-web/scripts/redesign-shots.mjs`、报告文件 |
