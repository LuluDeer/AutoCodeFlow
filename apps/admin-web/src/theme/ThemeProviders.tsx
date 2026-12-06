/* eslint-disable react-refresh/only-export-components --
 * 理由：本文件默认导出 ThemedProviders 组件，同时导出 2 个非组件成员
 * （buildAntdTheme / wireThemeSync）。
 * 它们是全局主题接线的稳定导入面：main.tsx（渲染入口）消费 wireThemeSync，
 * theme.store.test.tsx 消费 buildAntdTheme（tokens.ts 亦在注释中引用其名）。挪独立文件
 * 会把「token 映射 / store 接线」与 ThemedProviders 割裂成三处；本文件非
 * 热更迭代热点，disable 换最小改动面。（eslint warning 收敛第三弹决策：
 * 高消费面 + 入口文件连锁 → disable 优先，同 MainLayout 先例） */
import React, { useEffect, useMemo } from 'react';
import { ConfigProvider, App, theme as antdTheme } from 'antd';
import type { ThemeConfig } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import enUS from 'antd/locale/en_US';
import { useTranslation } from 'react-i18next';
import '../i18n';
import {
  DESIGN_TOKENS,
  DARK_TOKENS,
  LIGHT_TOKENS,
  FONT_STACKS,
  CARD_RADIUS,
  PRIMARY_BUTTON,
  SEMANTIC_TEXT,
} from './tokens';
import {
  useThemeStore,
  selectResolvedTheme,
  applyThemeAttribute,
  subscribeSystemTheme,
} from './store';
// TOAST-01：把 App 上下文的 message 实例注册给 utils/toast（静态 message
// 不吃主题的收口，见 toast.ts 头注释）
import { registerMessageApi, unregisterMessageApi } from '../utils/toast';
// MODAL-01：同理把 App 上下文的 modal 实例注册给 utils/modal（静态
// Modal.confirm 不吃主题/locale，见 modal.ts 头注释）
import { registerModalApi, unregisterModalApi } from '../utils/modal';
import ModalFocusTrap from '../components/ui/ModalFocusTrap';

/**
 * UI-01：设计系统 antd token 映射。
 * 亮/暗两面共用同一份常量源（src/theme/tokens.ts），强调色 #22C55E
 * （MASTER.md Accent/CTA）双主题同源；背景/边框/文字随 algorithm 切换。
 * 独立于 main.tsx（渲染入口）导出，便于测试直接消费。
 */
export function buildAntdTheme(resolved: 'light' | 'dark'): ThemeConfig {
  const isDark = resolved === 'dark';
  const face = isDark ? DARK_TOKENS : LIGHT_TOKENS;
  const linkColor = SEMANTIC_TEXT.link[resolved];
  const linkHover = isDark ? '#86efac' : '#166534';
  const infoColor = SEMANTIC_TEXT.info[resolved];
  // T3（P2，WCAG 1.4.11）：亮色品牌绿 #22C55E 在白底 2.28:1 / 布局底 2.18:1，
  // Switch 开轨、Checkbox 勾选、Badge 纯色状态点都低于非文本 3:1。主 token
  // 不动（品牌色相保留），只在组件级 alias 覆盖为既有 PRIMARY_BUTTON 深绿档；
  // hover/active 一并替换（默认派生的 #45D174 白底仅 ~1.9:1）。
  // 暗色面 #20AA53/#4ADE80 已达标，不覆盖。
  const controlColorOverride = isDark
    ? {}
    : {
        colorPrimary: PRIMARY_BUTTON.bg,
        colorPrimaryHover: PRIMARY_BUTTON.hoverBg,
        colorPrimaryActive: PRIMARY_BUTTON.activeBg,
      };
  return {
    algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      // MASTER.md Accent/CTA——antd 主色与强调色共源（保持 #22C55E 品牌色相）
      colorPrimary: DESIGN_TOKENS.accent,
      colorPrimaryText: linkColor,
      colorLink: linkColor,
      colorLinkHover: linkHover,
      colorLinkActive: isDark ? '#22c55e' : '#14532d',
      // 信息语义色回归语义蓝（亮 #2563EB 5.17:1 / 暗 #60A5FA >7:1），
      // 避免全站 <Alert type="info"> 与 processing 状态点被品牌绿染绿
      colorInfo: infoColor,
      colorInfoText: infoColor,
      // 语义 success 的**文本**色不能是品牌亮绿 #22C55E（白底 2.28:1）：
      // 全站 12 处 `token.colorSuccess` 都用于文字/数字（成功率、心跳时效、
      // 建议 Cron），实测 executor-detail 的成功率 62.5 / 55.0 只有 1.9–2.28:1。
      // colorSuccess 保留给图形（进度条/点/图标描边在 3:1 档下可接受），
      // 文字侧统一走 colorSuccessText（亮 #15803d 5.02:1 / 暗 #86efac）。
      // 语义 success 不取品牌亮绿 #22C55E（白底 2.28:1）：全站 12 处
      // `token.colorSuccess` 都落在**文字/数字**上（成功率、心跳时效、建议
      // Cron），24px 数字按大文本档也要 ≥3:1，实测 executor-detail 的
      // 62.5 / 55.0 只有 1.9–2.28:1。亮面收敛到 CTA 深绿 #15803d（5.02:1，
      // 同时满足图形 3:1），暗面保留品牌绿（深底 7.25:1）。
      colorSuccess: isDark ? DESIGN_TOKENS.accent : PRIMARY_BUTTON.bg,
      colorSuccessText: SEMANTIC_TEXT.success[resolved],
      // 图形用 warning 在亮面 #F59E0B 白底 2.15:1，作为 24px 数字不可读；
      // antd 的 colorWarning 又是 #faad14（1.9:1）。24px 半粗数字属大文本档
      // （≥3:1），这里提到 --acf-color-warning（亮 #b45309 → 5.0:1）。
      colorWarning: isDark ? DESIGN_TOKENS.accent : SEMANTIC_TEXT.warning[resolved],
      colorWarningText: SEMANTIC_TEXT.warning[resolved],
      colorError: DESIGN_TOKENS.destructive,
      colorErrorText: SEMANTIC_TEXT.danger[resolved],
      colorBgLayout: face.background,
      colorBgContainer: face.container,
      colorBgElevated: isDark ? DESIGN_TOKENS.muted : '#FFFFFF',
      colorBorder: face.border,
      colorBorderSecondary: face.border,
      colorText: face.text,
      colorTextSecondary: face.textSecondary,
      colorTextTertiary: face.textSecondary,
      // A4（对比度收口）：亮面占位符 #64748b on #f5f5f5 = 4.36:1（差 0.14）。
      // 提到 #5b6879 同底色 5.20:1；暗面 #94a3b8 在 #0f172a 上已 >7:1，不动。
      colorTextPlaceholder: isDark ? '#94a3b8' : '#5b6879',
      borderRadius: 8,
      fontFamily: FONT_STACKS.body,
      // MASTER §Typography：代码/日志/等宽场景（Typography.Text code 等）跟随
      fontFamilyCode: FONT_STACKS.mono,
    },
    components: {
      // 卡片圆角统一走组件令牌：历史上约 20 处调用点各写 `style={{ borderRadius: 10 }}`
      // （DashboardPage 内就有 11 处、其中多份是逐字相同的字符串），改圆角要全仓搜索
      // 替换且极易漏改。此处一次声明，调用点覆写随之删除（视觉不变：仍是 10）。
      // 注意与全局 token.borderRadius=8 的差异是**有意的**——卡片视觉上比
      // 按钮/输入框更圆，故不并入全局值。
      Card: { borderRadius: CARD_RADIUS },
      // 侧边栏选中项 AA 对比度（替代 #22C55E 在白底 2.28:1 低对比）
      Menu: {
        itemSelectedColor: linkColor,
        subMenuItemSelectedColor: linkColor,
        itemSelectedBg: isDark ? 'rgba(74, 222, 128, 0.14)' : '#f0fdf4',
      },
      // 实心单选按钮 AA 对比度（修 TaskForm 运行时等选中态白字 2.28:1）
      Radio: {
        buttonSolidCheckedBg: PRIMARY_BUTTON.bg,
        buttonSolidCheckedHoverBg: PRIMARY_BUTTON.hoverBg,
        buttonSolidCheckedActiveBg: PRIMARY_BUTTON.activeBg,
        buttonSolidCheckedColor: PRIMARY_BUTTON.text,
      },
      Tabs: {
        itemSelectedColor: linkColor,
        itemHoverColor: linkHover,
        inkBarColor: linkColor,
      },
      Segmented: {
        trackBg: face.muted,
        itemColor: face.textSecondary,
        itemHoverColor: face.text,
        itemSelectedBg: isDark ? DARK_TOKENS.border : LIGHT_TOKENS.container,
        itemSelectedColor: face.text,
      },
      Tag: {
        defaultBg: isDark ? DESIGN_TOKENS.secondary : LIGHT_TOKENS.muted,
        defaultColor: face.text,
        // A2（预设色文字色）：antd v6 的 Tag ComponentToken 只有 defaultBg /
        // defaultColor / solidTextColor 三个字段（见 node_modules/antd/es/tag/
        // style/index.d.ts），**没有** colorSuccessText / colorWarningText /
        // colorErrorText ⇒ 无法在此绑定 --acf-color-*-text。
        // 预设色（cyan/magenta/pink/lime）的文字色改由
        // styles/acf-components.css 的 `.ant-tag-*` 段逐色覆盖（含实测值注释）。
      },
      // T3：组件级 alias 覆盖（仅控件，不改全局 colorPrimary/colorSuccess）
      Switch: { ...controlColorOverride },
      Checkbox: { ...controlColorOverride },
      Badge: isDark ? {} : { colorSuccess: PRIMARY_BUTTON.bg },
      Pagination: {
        itemActiveColor: linkColor,
        itemActiveColorHover: linkHover,
        colorPrimary: linkColor,
        colorPrimaryHover: linkHover,
        // A3（禁用项可读性）：antd v6 的 PaginationToken **没有** `itemDisabledColor`
        // （见 node_modules/antd/es/pagination/style/index.d.ts 的 ComponentToken 全集：
        // 只有 itemActiveColorDisabled，管的是「当前页恰好被禁用」那一种），
        // 常规禁用项的 `rgba(0,0,0,0.25)` 无法从 token 层改。
        // ⇒ 落到 CSS：styles/acf-components.css 的 `.ant-pagination-*` 段把
        //   上/下一页禁用按钮的文字色钉到 --acf-color-text-tertiary（亮 #64748b
        //   on #f5f5f5 = 4.54:1，暗 #94a3b8 更高）。此处只留注释作为证据锚点。
      },
    },
  };
}

/**
 * UI-02：主题接线（模块加载期一次，非组件层）——
 * ① data-theme 属性随 store 派发同步（CSS 变量消费方）；
 * ② system 态订阅 matchMedia 变化实时重算；
 * ③ React.StrictMode 双渲染安全（store 订阅只注册一次）。
 */
export function wireThemeSync(): void {
  const store = useThemeStore;
  let unsubscribeSystem: (() => void) | null = null;

  const rewireSystemSubscription = (mode: 'light' | 'dark' | 'system') => {
    unsubscribeSystem?.();
    unsubscribeSystem = null;
    if (mode === 'system') {
      unsubscribeSystem = subscribeSystemTheme(
        () => store.getState().mode,
        (resolved) => applyThemeAttribute(resolved),
      );
    }
  };

  const sync = (mode: 'light' | 'dark' | 'system') => {
    applyThemeAttribute(selectResolvedTheme(store.getState()));
    rewireSystemSubscription(mode);
  };

  // 初次同步（含 system 初值），此后随每次 setMode/cycleMode 派发
  sync(store.getState().mode);
  store.subscribe((state) => sync(state.mode));
}

/** TOAST-01：App 上下文 message 实例 → utils/toast 注册桥（渲染零输出） */
function MessageApiBridge(): null {
  const { message } = App.useApp();
  useEffect(() => {
    registerMessageApi(message);
    // 卸载即撤销：否则根级 ErrorBoundary 接住渲染错误、<App> 整树卸载后，
    // appApi 仍指向已失效的 hook 实例（holderRef=null → antd no-op），
    // ErrorFallback 的复制失败提示与迟到的请求错误 toast 会全部静默。
    return () => unregisterMessageApi(message);
  }, [message]);
  return null;
}

/** MODAL-01：App 上下文 modal 实例 → utils/modal 注册桥（渲染零输出）。
 *  与 MessageApiBridge 同址挂载：静态 Modal.confirm 的确认框因此能吃到
 *  暗色主题与 i18n locale（此前是亮面 + 中文按钮混排）。 */
function ModalApiBridge(): null {
  const { modal } = App.useApp();
  useEffect(() => {
    registerModalApi(modal);
    // 卸载即撤销：否则根级 ErrorBoundary 接住渲染错误、<App> 整树卸载后，
    // appApi 仍指向已失效的 hook 实例（holderRef=null → antd no-op），
    // ErrorFallback 的重试确认与迟到的二次确认框会全部静默。
    return () => unregisterModalApi(modal);
  }, [modal]);
  return null;
}

/** 主题 Provider 树（main.tsx 与测试共用） */
export function ThemedProviders({ children }: { children: React.ReactNode }) {
  const resolved = useThemeStore(selectResolvedTheme);
  // F-14（DEEP_REVIEW 0ef3bbe）：antd 内建文案（Pagination 空态 / DatePicker /
  // Modal 默认 okText 等）跟随 i18n 语言切换——此前恒 zhCN，英文界面下中外混杂。
  const { i18n } = useTranslation();
  const antdLocale = (i18n.language || 'zh').startsWith('en') ? enUS : zhCN;
  // O-18：buildAntdTheme 每次渲染都新建一个全新 ThemeConfig 对象（含 algorithm
  // 函数引用 + 全部 token），ConfigProvider 收到新引用即触发 antd 全量 token 重算。
  // 仅在 resolved 变化时重建主题对象，其余渲染周期复用同一引用，避免无谓重算。
  const antdTheme = useMemo(() => buildAntdTheme(resolved), [resolved]);
  // TOAST-DEDUPE（2026-10-13 生产报障）：并发扇出失败时 toast 会叠成一面墙
  // （现场 26 条同文案）。内容去重在 api/client.ts 的拦截器里做（同文案 1.5s
  // 只弹一条）；这里再兜一道**总量**上限——拦截器管不到的调用点（页面本地
  // 异常、非 client 请求）也不会把屏幕堆满。maxCount=3 是 antd 的语义上限：
  // 超出时挤掉最旧的一条，而不是继续往下堆。
  const messageConfig = useMemo(() => ({ maxCount: 3 }), []);
  return (
    <ConfigProvider locale={antdLocale} theme={antdTheme}>
      <App message={messageConfig}>
        <MessageApiBridge />
        <ModalApiBridge />
        <ModalFocusTrap />
        {children}
      </App>
    </ConfigProvider>
  );
}
