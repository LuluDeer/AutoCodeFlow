# AutoCodeFlow Workbench UI — 设计系统规范（单一事实源）

`@autocodeflow/workbench-ui` 是 AutoCodeFlow 通用 Agent 工作台的共享视觉与交互底座，同时服务桌面端（Electron / 原生无边框窗口）与 Web 端工作台，零外部运行时硬依赖（遵守 ARCH-20）。

所有接入工作台底座的页面、面板与控件必须遵守本文件定义，**不得在业务组件中绕过语义令牌私自硬编码颜色、字号或无序圆角**。

---

## 1. 产品气质与反模式

### 1.1 目标气质
- **冷静（Calm）**：中性石墨灰为视觉骨架，强调色只用于焦点、选中态与明确的运行/语义信号，不抢夺用户对代码、对话和执行流的注意力。
- **高密度（High-density）**：单位视口内呈现更多可操作的上下文（会话树、执行步骤、工具输出、差异审阅），通过清晰的表面层级与对齐节奏降低视觉噪音，而非靠拉大留白稀释信息。
- **操作型桌面优先（Desktop-first, Web-compatible）**：支持无边框标题栏、可拖拽多栏分割、全键盘流与可预测的快捷键；在浏览器环境中自动退化为标准 Web 顶栏，保持同一套布局与交互语义。

### 1.2 明确禁止的反模式
- **禁止营销大留白**：工作台内不得出现 Landing Page 式大 hero、夸张的 `32px+` 区块空洞或低信息密度的占位装饰。
- **禁止廉价渐变与霓虹发光**：不使用装饰性背景渐变、玻璃拟态滥用或高饱和发光阴影。
- **禁止厚重后台卡片风**：不把所有内容套进多层「白底大圆角重阴影卡片」里；优先使用表面明度阶差与 `1px` hairline 分割线组织信息。
- **禁止无意义动效**：动效仅服务于状态反馈（hover / 拖拽轨道展开 / 面板显隐），时长严格控制在 `100ms–200ms`。

---

## 2. 强制 UI 字号阶梯

工作台采用单一基准变量 `--ui-font-size`（默认 `14px`，可在用户偏好中整体调节至 `13px` / `14px` / `15px`）驱动全部界面字号。所有字阶通过 `tokens.css` 中的 `.text-ui-*` 工具类或 `--ui-text-*` 变量消费。

| 工具类 | CSS 变量 | 计算公式 | 默认值（14px 基准） | 行高 | 典型用途 |
|---|---|---|---|---|---|
| `.text-ui-xl` | `--ui-text-xl` | `calc(var(--ui-font-size) + 4px)` | `18px` | `1.3` | 主视图/页头标题、关键空态标题 |
| `.text-ui-lg` | `--ui-text-lg` | `calc(var(--ui-font-size) + 2px)` | `16px` | `1.35` | 面板标题、分组小节标题 |
| `.text-ui-base` | `--ui-text-base` | `var(--ui-font-size)` | `14px` | `1.5` | 对话正文、富文本内容、主输入框正文 |
| `.text-ui-caption` | `--ui-text-caption` | `calc(var(--ui-font-size) - 1px)` | `13px` | `1.4` | 侧栏导航项、列表主文案、按钮与工具条控件 |
| `.text-ui-sm` | `--ui-text-sm` | `calc(var(--ui-font-size) - 2px)` | `12px` | `1.4` | 辅助说明、元信息、时间戳、常规状态徽章 |
| `.text-ui-xs` | `--ui-text-xs` | `calc(var(--ui-font-size) - 3px)` | `11px` | `1.35` | 紧凑状态胶囊、快捷键帽（`kbd`）、高密度计数 |

### 排版纪律
1. **数字等宽**：所有计数、耗时、行号、Token 统计、百分比必须启用 `font-variant-numeric: tabular-nums`，避免实时刷新时抖动。
2. **代码与路径**：命令、文件路径、标识符、日志与 JSON 片段统一使用 `--wb-font-mono`。
3. **禁止随意新增字号**：组件不得散落 `11.5px`、`15px`、`17px` 等非字阶数值。

---

## 3. 严格语义表面分层

工作台通过 11 个语义表面令牌表达空间纵深，而不是依赖边框粗细或重阴影。**相邻区域必须使用不同层级的表面令牌**，保证即使撤去辅助线也能一眼分辨结构边界。

| 语义令牌 | 浅色默认值（`:root`） | 暗色默认值（`[data-theme="dark"]`） | 语义角色 |
|---|---|---|---|
| `--surface-app` | `#eceef2` | `#0b0c0f` | 最底层应用画布与窗口外框底面 |
| `--surface-sidebar` | `#f3f4f7` | `#111216` | 左侧导航栏、工作区与会话树底面 |
| `--surface-header` | `#f6f7f9` | `#13151a` | 顶部标题栏、窗口拖拽区与主工具条底面 |
| `--surface-panel` | `#fafbfc` | `#16181e` | 主工作区面板、右侧检视器与代码/日志容器面 |
| `--surface-card` | `#ffffff` | `#1c1f27` | 面板内的独立信息块、任务项、审批项卡片面 |
| `--surface-card-selected` | `#eef2ff` | `#232838` | 卡片或列表项的选中/激活态表面 |
| `--surface-popover` | `#ffffff` | `#22252f` | 气泡提示、命令面板、浮动检视层表面 |
| `--surface-menu` | `#ffffff` | `#1f222b` | 上下文菜单、下拉选择器容器表面 |
| `--surface-menu-hover` | `#eef0f4` | `#2a2e3b` | 菜单项与可选项的悬停 / 键盘聚焦高亮面 |
| `--surface-input` | `#ffffff` | `#12141a` | 输入框、搜索框、消息编辑区常态底面 |
| `--surface-input-focused` | `#ffffff` | `#161922` | 输入框聚焦态底面（配合 `--focus-ring` 外环） |

### 表面使用规则
- **侧栏 vs 主面板**：左侧栏用 `--surface-sidebar`，主内容区用 `--surface-panel`，中间用 `1px` `--divider-handle`（或 `ResizableHandle`）分隔。
- **卡片嵌套收敛**：卡片（`--surface-card`）只放置在 `--surface-panel` 或 `--surface-sidebar` 之上，严禁卡片内再套同色卡片。
- **输入凹陷感**：暗色模式下 `--surface-input` 明度刻意低于 `--surface-panel` / `--surface-card`，形成自然的输入槽区分；浅色模式下以白底配合 `--border-default` 界定。
- **浮层抬升**：`--surface-popover` 与 `--surface-menu` 在暗色模式下明度高于 `--surface-card`，并配合 `--shadow-md` 与 `--border-default` 与底层拉开层次。

---

## 4. 明暗双主题对比度规则

主题切换统一通过根节点属性 `[data-theme="dark"]` 控制，并同步 `color-scheme: light | dark` 以确保原生滚动条与表单控件一致。

1. **正文对比度硬底线（WCAG AA）**：
   - `--text-primary` 相对 `--surface-panel` / `--surface-card` 对比度 ≥ `7:1`（AAA 级，长时间阅读不疲劳）。
   - `--text-secondary` 对比度 ≥ `4.5:1`。
   - `--text-muted` / `--text-subtle` 仅用于辅助标签与占位符，对比度仍需 ≥ `3:1`（关键辅助信息 ≥ `4.5:1`）。
2. **暗色主题层次感**：
   - 严禁使用纯黑（`#000000`）作为面板底色或纯白（`#ffffff`）作为大段正文，避免眩光与光晕。
   - 从 `--surface-app` → `--surface-sidebar` → `--surface-panel` → `--surface-card` → `--surface-popover` 逐级抬升明度，确保相邻层级肉眼可辨。
3. **语义状态色三元组**：
   - `neutral` / `info` / `success` / `warning` / `danger` 均由 `--status-*-fg`、`--status-*-bg`、`--status-*-border` 组成。
   - 徽章与状态条默认采用 `subtle` 低饱和底面 + 高对比前景 + 细边框，避免高饱和纯色块刺眼。

---

## 5. 间距与圆角纪律

### 5.1 间距刻度（4px 基准栅格）
- `--wb-space-1`: `4px`（图标与文字间距、紧凑徽章内边距）
- `--wb-space-2`: `8px`（控件组内间距、列表项纵向节奏）
- `--wb-space-3`: `12px`（卡片/面板标准内边距、工具栏间距）
- `--wb-space-4`: `16px`（主区域内边距、表单分组间距）
- `--wb-space-5`: `20px`（弹窗/浮层内边距）
- `--wb-space-6`: `24px`（章节分隔）

### 5.2 圆角层级与收敛规则
遵循 **内层圆角 ≤ 外层圆角** 的视觉收敛原则：
- 浮层/命令面板/模态框：`--wb-radius-lg`（`10px`）
- 卡片/代码块容器：`--wb-radius-md`（`8px`）
- 按钮/输入框/菜单项：`--wb-radius-sm`（`6px`）
- 微型徽章/快捷键帽：`--wb-radius-xs`（`4px`）
- 计数胶囊/状态点：`--wb-radius-pill`（`9999px`）

---

## 6. 三栏工作台布局与快捷键流规范

### 6.1 三栏拓扑结构

```text
+-----------------------------------------------------------------------+
| Header (38px–44px, --surface-header, 桌面端可拖拽 + WindowControls)     |
+----------------+----------------------------------+-------------------+
| Left Sidebar   | Main Workspace                   | Right Inspector   |
| --surface-     | --surface-panel                  | --surface-panel   |
|   sidebar      |                                  |                   |
| 默认 240px     | 弹性 minmax(400px, 1fr)           | 默认 320px        |
| 范围 180–360px | 对话流 / 任务执行 / 编辑器        | 范围 240–520px    |
| 可折叠         |                                  | 按需展开 / 折叠   |
+----------------+----------------------------------+-------------------+
                 ^                                  ^
          ResizableHandle                    ResizableHandle
       (1px → 2px hover/drag,             (1px → 2px hover/drag,
        双击重置 + 键盘微调)                双击重置 + 键盘微调)
```

- **窗口控制适配**：
  - `darwin`：支持 macOS 左侧交通灯顺序（关闭 / 最小化 / 缩放），或在宿主使用原生 `hiddenInset` 标题栏时通过 `hideOnDarwin` 留出安全区。
  - `win32` / `linux`：右侧平铺最小化 / 最大化还原 / 关闭三键，关闭键悬停呈现危险红高亮。
  - `web`：自动隐藏窗口控制，顶栏直接承载全局导航、命令搜索与状态指标。

### 6.2 键盘优先与快捷键流
所有高频操作必须可脱离鼠标完成：
- **全局命令面板**：`Cmd/Ctrl + K`（直达会话切换、主题切换、面板开关、常用动作）
- **左栏折叠/展开**：`Cmd/Ctrl + B`
- **右栏检视器切换**：`Cmd/Ctrl + I`（或 `Cmd/Ctrl + Shift + I`）
- **分割线键盘微调（`ResizableHandle`）**：
  - 聚焦分割线后，`ArrowLeft` / `ArrowRight`（垂直分割线）或 `ArrowUp` / `ArrowDown`（水平分割线）按 `step`（默认 `12px`）微调。
  - 按住 `Shift` + 方向键按 `largeStep`（默认 `48px`）快速调整。
  - `Home` 键或双击分割线触发 `onReset` 恢复默认尺寸。
- **焦点与退出层级**：
  - 所有可交互元素必须保留 `:focus-visible` 的 `2px` `--focus-ring` 焦点环（不得 `outline: none` 吞掉键盘焦点）。
  - `Escape` 按「菜单/浮层 → 命令面板 → 检视器/输入框失焦」逐层收敛。

---

## 7. 底座导出契约

- 令牌样式：`@autocodeflow/workbench-ui/styles/tokens.css`（别名 `@autocodeflow/workbench-ui/tokens.css`）
- 核心原语：`@autocodeflow/workbench-ui`
  - `ResizableHandle`：水平/垂直可拖拽分割线，含双击重置、1px→2px 高亮轨道、键盘微调与完整 ARIA 语义。
  - `WindowControls`：跨平台无边框窗口控制按钮组（`darwin` / `win32` / `linux` / `web`）。
  - `WorkspaceBadge`：高密度语义状态徽章与计数胶囊（`neutral` / `info` / `success` / `warning` / `danger`，内置 `tabular-nums`）。
