/**
 * antd 主题令牌。实心动作、交互文字、状态与品牌各自独立；CSS 镜像在
 * styles/acf-tokens.css，由颜色契约校验两边的一致性。
 */

/** MASTER.md §Color Palette 原值（暗色面） */
export const DESIGN_TOKENS = {
  /** 品牌标识，不作为交互或正文色。 */
  accent: '#22C55E',
  /** Primary #0F172A（MASTER 语义=深色结构色；亮色主题用作正文文字色） */
  primaryDark: '#0F172A',
  /** Secondary #1E293B */
  secondary: '#1E293B',
  /** Background #020617（暗色面画布） */
  backgroundDark: '#020617',
  /** Foreground #F8FAFC（暗色面正文） */
  foregroundOnDark: '#F8FAFC',
  /** Muted #1A1E2F（暗色面次级容器） */
  muted: '#1A1E2F',
  /** Border #334155（暗色面边框） */
  borderDark: '#334155',
  /** Destructive #EF4444 */
  destructive: '#EF4444',
} as const;

/** 亮色面（antd 默认算法的贴地调整；强调色与暗色面同源） */
export const LIGHT_TOKENS = {
  background: '#F8FAFC',
  container: '#FFFFFF',
  border: '#E2E8F0',
  text: '#0F172A',
  textSecondary: '#475569',
  muted: '#F1F5F9',
  /**
   * Wave 59 · R16 净室借鉴：唯一活态蓝（运行中/实时流/活跃进度/焦点描边）。
   * 亮面与主操作蓝同源；只作 ink/描边，实心填充仍走 PRIMARY_BUTTON。
   */
  live: '#175CD3',
  /** 单档浮层 lift（与 --acf-shadow-lift / 亮面 --acf-shadow-3 同源）。 */
  shadowLift: '0 12px 32px -12px rgba(15, 23, 42, 0.22)',
  /** 极轻釉色窗底；渐变表达式单源在 styles/acf-tokens.css 的 --acf-shell-glaze。 */
  shellGlaze: 'var(--acf-shell-glaze)',
  /** 键盘 2px 焦点环颜色（与 --acf-focus-live 同源）。 */
  focusLive: '#175CD3',
} as const;

/** 暗色面（统一四级抬升阶梯：画布 #020617 → 主面 #0F172A → 浮层/次级面 #1A1E2F → 细边框 #283548） */
export const DARK_TOKENS = {
  background: DESIGN_TOKENS.backgroundDark, // #020617 OLED 画布（Tier 0）
  container: DESIGN_TOKENS.primaryDark, // #0F172A 主卡片容器（Tier 1，与 --acf-color-surface / --cx-surface 同源）
  elevated: DESIGN_TOKENS.muted, // #1A1E2F 浮层/抬升容器（Tier 2，与 --acf-color-surface-raised / --cx-surface-3 同源）
  border: '#283548', // Tier 3 柔和结构边框（与 --acf-color-border / --cx-border 同源）
  text: DESIGN_TOKENS.foregroundOnDark, // #F8FAFC
  textSecondary: '#94A3B8',
  muted: DESIGN_TOKENS.muted, // #1A1E2F 次级/嵌套容器（Tier 2，消除旧版 container/muted 倒置）
  /** 暗面 live 蓝切到现有交互浅蓝 #93C5FD（#0F172A 上 9.9:1）。 */
  live: '#93C5FD',
  /** 暗面单档 lift（与 --acf-shadow-lift / 暗面 --acf-shadow-3 同源）。 */
  shadowLift: '0 12px 36px -8px rgba(0, 0, 0, 0.78), 0 0 0 1px rgba(148, 163, 184, 0.14)',
  /** 极轻釉色窗底；渐变表达式单源在 styles/acf-tokens.css 的 --acf-shell-glaze。 */
  shellGlaze: 'var(--acf-shell-glaze)',
  /** 键盘 2px 焦点环颜色（与 --acf-focus-live 同源）。 */
  focusLive: '#93C5FD',
} as const;

/** MASTER.md §Typography——Fira Code=代码/日志/等宽，Fira Sans=正文 */
export const FONT_STACKS = {
  /** 正文（Fira Sans + 中文/系统回退） */
  body: "'Fira Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans', sans-serif",
  /** 代码/日志/等宽场景（Fira Code + 等宽回退） */
  mono: "'Fira Code', 'Consolas', 'Monaco', 'Courier New', monospace",
} as const;

/** MASTER.md §Spacing Variables */
export const SPACE_TOKENS = {
  xs: '4px',
  sm: '8px',
  md: '16px',
  lg: '24px',
  xl: '32px',
  '2xl': '48px',
  '3xl': '64px',
} as const;

/**
 * 布局尺寸令牌：头部高度与由它派生的滚动留白。
 *
 * 为什么单独收口：`88` 此前以字面量散落在 6 处（TaskFormPage 三段分区的
 * `scrollMarginTop`、两个已拆出区块组件，外加锚点条的 `top`）。它并非随手取的
 * 数——= 头部高度 56 + 上下留白，两者必须同步改，否则锚点跳转会被吸顶头部
 * 盖住一截。MainLayout 里 56 还有 3 处耦合使用（logo 按钮、Header、
 * Content 的 minHeight 计算），改头部高度时这几处要一起动。
 */
export const LAYOUT_TOKENS = {
  /** MainLayout 头部高度（px） */
  headerHeight: 56,
  /** 锚点区块的滚动留白（px）：headerHeight + 呼吸空间，防吸顶头部遮挡标题 */
  anchorScrollOffset: 88,
  /** MainLayout 侧栏展开宽度（px） */
  siderWidth: 220,
} as const;

/**
 * 卡片圆角（px）。
 *
 * 卡片圆角统一走容器档 `--acf-radius-lg`(12px)，与桌面端 `--radius-card` 及
 * `--cx-radius` 同源，避免组件令牌与样式层各写一套。按钮/输入框/选择器等常规
 * 控件走 `--acf-radius-md`(8px)，紧凑控件与标签走 `--acf-radius-sm`(6px)。
 */
export const CARD_RADIUS = 12;

/** MASTER.md §Shadow Depths */
export const SHADOW_TOKENS = {  sm: '0 1px 2px rgba(0, 0, 0, 0.05)',
  md: '0 4px 6px rgba(0, 0, 0, 0.1)',
  lg: '0 10px 15px rgba(0, 0, 0, 0.1)',
  xl: '0 20px 25px rgba(0, 0, 0, 0.15)',
} as const;

/** 高频语义色（图表/状态在双主题下共用；亮暗面均可读） */
export const SEMANTIC_COLORS = {
  success: '#22C55E',
  error: '#EF4444',
  warning: '#F59E0B',
  info: '#3B82F6',
  purple: '#8B5CF6',
  /** 中性/未连接态（SSE connecting、DAG 等状态点的灰面），亮暗面均可读 */
  neutral: '#94A3B8',
  /** 图表网格线：亮面浅灰 / 暗面 MASTER border 色 */
  gridLight: '#E2E8F0',
  gridDark: '#334155',
} as const;

/** 图表配色集合（Dashboard 趋势图 / ExecutorDetail 资源趋势共用） */
export const CHART_COLORS = {
  // SVG 描边/渐变走主题成功色；品牌亮绿在白色图表底上只有 2.28:1。
  success: 'var(--chart-success-color)',
  failed: SEMANTIC_COLORS.error,
  cpu: SEMANTIC_COLORS.info,
  memory: SEMANTIC_COLORS.purple,
  concurrent: SEMANTIC_COLORS.warning,
  grid: (isDark: boolean) => (isDark ? SEMANTIC_COLORS.gridDark : SEMANTIC_COLORS.gridLight),
  axisText: (isDark: boolean) => (isDark ? '#94A3B8' : '#475569'),
  /**
   * T3（P2）：Recharts Tooltip 内容样式工厂——暗色面不再是白底黑字（recharts
   * 默认 `#fff` / `#ccc`），亮色面也不刺眼。三色全部取自本文件的主题面令牌：
   * 容器背景 / 边框 / 文字（文字与 axisText 同源 = 两个主题面的 textSecondary），
   * 不新造 hex，跟随 MASTER.md 色板单点演进。
   */
  tooltip: (isDark: boolean) => ({
    backgroundColor: isDark ? DARK_TOKENS.container : LIGHT_TOKENS.container,
    borderColor: isDark ? DARK_TOKENS.border : LIGHT_TOKENS.border,
    color: isDark ? DARK_TOKENS.textSecondary : LIGHT_TOKENS.textSecondary,
  }),
} as const;

/**
 * D-P2-16（设计审计）：品牌渐变唯一事实源。
 * MASTER §Accent/CTA #22C55E → #16A34A，供 Logo 方块 / 用户头像 / 登录主按钮
 * 共用——改品牌色只改此处，不再五处内联。
 */
export const BRAND_GRADIENT = 'linear-gradient(135deg, #22c55e 0%, #16a34a 100%)';

/**
 * 沿用工作台操作蓝。实心控件双主题同色，三态白字分别为 5.99 / 6.52 / 7.98:1。
 * 深底上的链接、描边与焦点另用浅蓝，不能把这组深色填充当文字使用。
 */
export const PRIMARY_BUTTON = {
  bg: '#175cd3',
  hoverBg: '#155eab',
  activeBg: '#0f4f9e',
  /** 主按钮文字色（antd colorTextLightSolid，亮/暗面均为白） */
  text: '#FFFFFF',
} as const;

/**
 * 危险确认实心按钮填充（WCAG AA ≥4.5:1）：
 * red-600 `#dc2626` 上白字 4.83:1、hover `#b91c1c` 6.47:1、active `#991b1b` 8.70:1。
 * index.css 的 `.ant-btn-primary.ant-btn-dangerous` 覆盖块与本处镜像，由
 * `__tests__/primary-button-contrast.ux.test.ts` 双向钉住。
 */
export const DANGER_BUTTON = {
  /** 危险实心按钮填充（白字 4.83:1） */
  bg: '#dc2626',
  /** hover 填充（白字 6.47:1） */
  hoverBg: '#b91c1c',
  /** active 填充（白字 8.70:1） */
  activeBg: '#991b1b',
  /** 按钮文字色 */
  text: '#FFFFFF',
} as const;

/**
 * 双主题语义文字色（亮面在 #FFFFFF/#F8FAFC、暗面在 #1A1E2F/#020617 均 ≥4.5:1）。
 * 供 ThemeProviders.tsx token 映射及业务详情页（如 ExecutorDetailPage 轮换 Token）共源消费。
 */
export const SEMANTIC_TEXT = {
  warning: { light: '#b45309', dark: '#fbbf24' },
  danger: { light: '#b42318', dark: '#fca5a5' },
  info: { light: '#2563EB', dark: '#60A5FA' },
  link: { light: PRIMARY_BUTTON.bg, dark: '#93c5fd' },
  linkHover: { light: PRIMARY_BUTTON.hoverBg, dark: '#bfdbfe' },
  linkActive: { light: PRIMARY_BUTTON.activeBg, dark: '#7aa7ff' },
  success: { light: '#15803d', dark: '#4ade80' },
} as const;

/** SSE 日志区双主题面（亮面白底深字 / 暗面 MASTER 画布 + foreground） */
export const LOG_PANEL_COLORS = {
  light: { bg: '#FFFFFF', text: '#0F172A' },
  dark: { bg: DESIGN_TOKENS.backgroundDark, text: DESIGN_TOKENS.foregroundOnDark },
} as const;

/**
 * F-30（DEEP_REVIEW 0ef3bbe）：首帧主题脚本的**唯一**来源——DOM 解析前注入
 * data-theme，防首帧闪白（FOUC）。index.html 不再内联手写副本，由
 * vite.config.ts 的 themeInitPlugin（transformIndexHtml）在构建/开发期把本
 * 常量注入 <head> 末尾，避免两处手写漂移。持久化键名与 theme/store.ts 一致。
 */
export const THEME_INIT_SCRIPT = `(function(){try{var t=JSON.parse(localStorage.getItem('autoflow-theme')||'{}').state&&JSON.parse(localStorage.getItem('autoflow-theme')||'{}').state.mode;var m=t||'system';var d=m==='dark'||(m==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);var e=document.documentElement;e.setAttribute('data-theme',d?'dark':'light');e.style.colorScheme=d?'dark':'light';}catch(e){}})();`;
