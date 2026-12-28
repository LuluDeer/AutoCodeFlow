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
  DANGER_BUTTON,
  SEMANTIC_TEXT,
} from './tokens';
import {
  useThemeStore,
  selectResolvedTheme,
  applyThemeAttribute,
  subscribeSystemTheme,
  systemPrefersDark,
  type ThemeMode,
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
 * 亮/暗两面共用实心控件填充；前景、焦点和选中面随主题切换。
 * 独立于 main.tsx（渲染入口）导出，便于测试直接消费。
 */
export function buildAntdTheme(resolved: 'light' | 'dark'): ThemeConfig {
  const isDark = resolved === 'dark';
  const face = isDark ? DARK_TOKENS : LIGHT_TOKENS;
  const linkColor = SEMANTIC_TEXT.link[resolved];
  const linkHover = SEMANTIC_TEXT.linkHover[resolved];
  const linkActive = SEMANTIC_TEXT.linkActive[resolved];
  const selectedBg = isDark ? '#192e4c' : '#eaf2ff';
  const infoColor = SEMANTIC_TEXT.info[resolved];
  const solidControl = {
    colorPrimary: PRIMARY_BUTTON.bg,
    colorPrimaryHover: PRIMARY_BUTTON.hoverBg,
    colorPrimaryActive: PRIMARY_BUTTON.activeBg,
  };
  return {
    algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: linkColor,
      colorPrimaryHover: linkHover,
      colorPrimaryActive: linkActive,
      colorPrimaryBg: selectedBg,
      // antd 的键盘 outline 读 colorPrimaryBorder，默认派生的浅描边不够醒目。
      colorPrimaryBorder: linkColor,
      colorPrimaryText: linkColor,
      colorPrimaryTextHover: linkHover,
      colorPrimaryTextActive: linkActive,
      colorLink: linkColor,
      colorLinkHover: linkHover,
      colorLinkActive: linkActive,
      // 运行、成功、警告、失败不能随主操作变色。
      colorInfo: infoColor,
      colorInfoText: infoColor,
      colorSuccess: SEMANTIC_TEXT.success[resolved],
      colorSuccessText: SEMANTIC_TEXT.success[resolved],
      colorWarning: SEMANTIC_TEXT.warning[resolved],
      colorWarningText: SEMANTIC_TEXT.warning[resolved],
      colorError: DESIGN_TOKENS.destructive,
      colorErrorText: SEMANTIC_TEXT.danger[resolved],
      colorBgLayout: face.background,
      colorBgContainer: face.container,
      colorBgElevated: isDark ? DARK_TOKENS.elevated : '#FFFFFF',
      colorBorder: isDark ? DESIGN_TOKENS.borderDark : '#CBD5E1',
      colorBorderSecondary: face.border,
      colorText: face.text,
      colorTextSecondary: face.textSecondary,
      colorTextTertiary: face.textSecondary,
      // A4（对比度收口）：亮面占位符 #64748b on #f5f5f5 = 4.36:1（差 0.14）。
      // 提到 #5b6879 同底色 5.20:1；暗面 #94a3b8 在 #0f172a 上已 >7:1，不动。
      colorTextPlaceholder: isDark ? '#94a3b8' : '#5b6879',
      controlHeight: 32,
      controlHeightSM: 26,
      borderRadius: 8,
      borderRadiusLG: CARD_RADIUS,
      fontFamily: FONT_STACKS.body,
      // MASTER §Typography：代码/日志/等宽场景（Typography.Text code 等）跟随
      fontFamilyCode: FONT_STACKS.mono,
    },
    components: {
      // 卡片圆角统一走组件令牌（容器档 12px），与常规控件 8px 区分：antd v6 Card
      // 读取 borderRadiusLG，同时保留 borderRadius 兼容引用处。
      Card: { borderRadiusLG: CARD_RADIUS, borderRadius: CARD_RADIUS },
      Menu: {
        itemSelectedColor: linkColor,
        subMenuItemSelectedColor: linkColor,
        itemSelectedBg: selectedBg,
      },
      Table: { rowSelectedBg: selectedBg, rowSelectedHoverBg: selectedBg },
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
        itemSelectedBg: isDark ? DESIGN_TOKENS.borderDark : LIGHT_TOKENS.container,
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
      // 开关、复选框的白色滑块/勾选标记需要实心底，不能继承暗主题文字蓝。
      Switch: solidControl,
      Checkbox: solidControl,
      Badge: {
        colorSuccess: SEMANTIC_TEXT.success[resolved],
        // 计数徽标默认取 colorError：#EF4444 上白字仅 3.76:1（低于 AA 4.5:1），
        // 统一改用与 DANGER_BUTTON 同源的 #dc2626（白字 4.83:1）/ hover #b91c1c（6.47:1）。
        colorError: DANGER_BUTTON.bg,
        colorErrorHover: DANGER_BUTTON.hoverBg,
      },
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
        //   上/下一页禁用按钮的文字色钉到 --acf-color-text-tertiary。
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
  let lastMode: ThemeMode | null = null;

  const rewireSystemSubscription = (mode: ThemeMode) => {
    if (mode === lastMode) return;
    lastMode = mode;
    unsubscribeSystem?.();
    unsubscribeSystem = null;
    if (mode === 'system') {
      store.getState().setSystemDark(systemPrefersDark());
      unsubscribeSystem = subscribeSystemTheme(
        () => store.getState().mode,
        (resolved) => {
          store.getState().setSystemDark(resolved === 'dark');
          applyThemeAttribute(resolved);
        },
      );
    }
  };

  const sync = (mode: ThemeMode) => {
    rewireSystemSubscription(mode);
    applyThemeAttribute(selectResolvedTheme(store.getState()));
  };

  // 初次同步（含 system 初值），此后随每次 setMode/cycleMode/setSystemDark 派发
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
