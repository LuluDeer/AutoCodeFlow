// ALLOW: Wave 44–58 功能与测试集中本文件（KeyboardHintsFloatingBar@L168 函数体 463 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * UX-WORKBENCH-POWERKEYS：工作台紧凑质感键帽速查 Popover / 悬浮按钮。
 *
 * ── 视觉与交互设计 ─────────────────────────────────────────────────────────────
 *   1. 数据源与 useWorkbenchPowerKeys 共享 WORKBENCH_POWER_KEYS（键位唯一事实源，永不漂移）；
 *   2. Mac 展示 ⌘ / ⇧ / ⌥，Win/Linux 展示 Ctrl / Shift / Alt，逐键独立磨砂 <kbd> 键帽；
 *   3. 全部色彩与阴影由 antd theme.useToken() + theme/store 明暗主题推导，完美适配明暗双主题；
 *   4. 零 `transition: all`（仅白名单 color/background-color/border-color/box-shadow/opacity/transform），
 *      并完整尊重系统 prefers-reduced-motion（开启减弱动效时零位移/零过渡时长）；
 *   5. 中英双语自适应（读取 i18n.language，零未注册全局 i18n key）；
 *   6. 支持 inline（嵌工具栏/底栏）与 floating（右下角悬浮胶囊）两种布局形态，支持 Esc 关闭。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
} from 'react';
import { Popover, theme } from 'antd';
import type { PopoverProps } from 'antd';
import { useTranslation } from 'react-i18next';
import { selectResolvedTheme, useThemeStore } from '../../theme/store';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import {
  WORKBENCH_POWER_KEYS,
  detectMacPlatform,
  getPowerKeyTokens,
  type WorkbenchPowerKeyDescriptor,
  type WorkbenchPowerKeyGroup,
  type WorkbenchPowerKeyId,
} from './useWorkbenchPowerKeys';

type LocaleKey = 'zh' | 'en';

interface HintsCopy {
  triggerLabel: string;
  triggerAria: string;
  panelTitle: string;
  panelAria: string;
  platformMac: string;
  platformWin: string;
  groups: Record<WorkbenchPowerKeyGroup, string>;
  footerTip: string;
}

const COPY: Record<LocaleKey, HintsCopy> = {
  zh: {
    triggerLabel: '快捷键',
    triggerAria: '查看工作台键盘快捷键',
    panelTitle: '工作台快捷键',
    panelAria: '工作台键盘快捷键速查表',
    platformMac: 'macOS · ⌘ ⇧ ⌥',
    platformWin: 'Win / Linux · Ctrl Shift Alt',
    groups: {
      navigation: '会话与标签',
      inspect: '调试与对比',
      composer: '输入框',
    },
    footerTip: '按 Esc 关闭 · 输入法组合态自动避让',
  },
  en: {
    triggerLabel: 'Shortcuts',
    triggerAria: 'View workbench keyboard shortcuts',
    panelTitle: 'Workbench Shortcuts',
    panelAria: 'Workbench keyboard shortcuts reference',
    platformMac: 'macOS · ⌘ ⇧ ⌥',
    platformWin: 'Win / Linux · Ctrl Shift Alt',
    groups: {
      navigation: 'Sessions & Tabs',
      inspect: 'Inspect & Compare',
      composer: 'Composer',
    },
    footerTip: 'Press Esc to close · IME-safe',
  },
};

const GROUP_ORDER: readonly WorkbenchPowerKeyGroup[] = [
  'navigation',
  'inspect',
  'composer',
];

const MOTION_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const INTERACTIVE_TRANSITION_PROPERTIES =
  'background-color, border-color, color, box-shadow, opacity, transform';

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mql.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setReduced(event.matches);
    };
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  return reduced;
}

function KeyboardGlyph({ color }: { color: string }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0, display: 'block' }}
    >
      <rect x="2" y="5" width="20" height="14" rx="2.5" />
      <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M14 13h.01M18 13h.01M8 16h8" />
    </svg>
  );
}

export interface KeyboardHintsFloatingBarProps {
  /** 布局形态：inline 适配工具栏/底栏，floating 固定悬浮于视口右下角（默认 inline）。 */
  mode?: 'inline' | 'floating';
  /** 紧凑图标胶囊模式（隐藏文字标签，仅显示键盘图标与修饰键帽）。 */
  compact?: boolean;
  /** Popover 弹出方位（默认 topRight）。 */
  placement?: PopoverProps['placement'];
  /** 受控打开状态。 */
  open?: boolean;
  /** 非受控初始打开状态。 */
  defaultOpen?: boolean;
  /** 开关状态变更回调。 */
  onOpenChange?: (open: boolean) => void;
  /** 可选：显式覆写平台（用于测试或嵌入场景，默认按 navigator 自动识别）。 */
  isMac?: boolean;
  /** 可选：附加自定义工作台快捷键条目。 */
  extraShortcuts?: readonly WorkbenchPowerKeyDescriptor[];
  /** 可选：点击快捷键行时立即执行对应动作并收起弹层。 */
  onActionClick?: (id: WorkbenchPowerKeyId) => void;
  /** floating 形态下的 zIndex（默认 1030）。 */
  zIndex?: number;
  className?: string;
  style?: CSSProperties;
}

export function KeyboardHintsFloatingBar({
  mode = 'inline',
  compact = false,
  placement = 'topRight',
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  isMac: isMacOverride,
  extraShortcuts,
  onActionClick,
  zIndex = 1030,
  className,
  style,
}: KeyboardHintsFloatingBarProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const resolvedTheme = useThemeStore(selectResolvedTheme);
  const isDark = resolvedTheme === 'dark';
  const reducedMotion = usePrefersReducedMotion();

  const lang: LocaleKey = (i18n.language || 'zh').toLowerCase().startsWith('en') ? 'en' : 'zh';
  const copy = COPY[lang];
  const isMac = isMacOverride ?? detectMacPlatform();

  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;

  const [triggerHovered, setTriggerHovered] = useState(false);
  const [hoveredRowId, setHoveredRowId] = useState<string | null>(null);
  const [panelEntered, setPanelEntered] = useState(() => reducedMotion || defaultOpen);

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  // 打开时触发一次轻量微动效（减弱动效时零帧直显）
  useEffect(() => {
    if (!isOpen) {
      setPanelEntered(reducedMotion);
      return;
    }
    if (reducedMotion || typeof requestAnimationFrame !== 'function') {
      setPanelEntered(true);
      return;
    }
    setPanelEntered(false);
    const frameId = requestAnimationFrame(() => {
      setPanelEntered(true);
    });
    return () => cancelAnimationFrame(frameId);
  }, [isOpen, reducedMotion]);

  // Esc 关闭已打开的速查弹层
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, setOpen]);

  const groupedShortcuts = useMemo(() => {
    const all = extraShortcuts?.length
      ? [...WORKBENCH_POWER_KEYS, ...extraShortcuts]
      : WORKBENCH_POWER_KEYS;
    return GROUP_ORDER.map((group) => ({
      group,
      title: copy.groups[group],
      items: all.filter((item) => item.group === group),
    })).filter((section) => section.items.length > 0);
  }, [copy.groups, extraShortcuts]);

  const frostedKbdStyle = useMemo<CSSProperties>(
    () => ({
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      minWidth: 22,
      height: 22,
      padding: '0 6px',
      borderRadius: 6,
      fontFamily: token.fontFamilyCode,
      fontSize: 11,
      fontWeight: 600,
      lineHeight: 1,
      letterSpacing: '0.01em',
      color: token.colorText,
      background: isDark ? token.colorFillSecondary : token.colorBgContainer,
      border: `1px solid ${isDark ? token.colorBorder : token.colorBorderSecondary}`,
      borderBottomWidth: 2,
      borderBottomColor: token.colorBorder,
      backdropFilter: 'blur(8px)',
      WebkitBackdropFilter: 'blur(8px)',
      boxShadow: isDark
        ? 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 1px 2px rgba(0, 0, 0, 0.36)'
        : 'inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 1px 1px rgba(15, 23, 42, 0.06)',
      userSelect: 'none',
      whiteSpace: 'nowrap',
    }),
    [
      isDark,
      token.colorBgContainer,
      token.colorBorder,
      token.colorBorderSecondary,
      token.colorFillSecondary,
      token.colorText,
      token.fontFamilyCode,
    ],
  );

  const miniKbdStyle = useMemo<CSSProperties>(
    () => ({
      ...frostedKbdStyle,
      minWidth: 20,
      height: 20,
      padding: '0 5px',
      fontSize: 11.5,
      borderRadius: 5,
      borderBottomWidth: 1.5,
      color: isOpen ? token.colorPrimary : token.colorTextSecondary,
      borderColor: isOpen ? token.colorPrimaryBorder : token.colorBorderSecondary,
      borderBottomColor: isOpen ? token.colorPrimaryBorder : token.colorBorder,
    }),
    [
      frostedKbdStyle,
      isOpen,
      token.colorBorder,
      token.colorBorderSecondary,
      token.colorPrimary,
      token.colorPrimaryBorder,
      token.colorTextSecondary,
    ],
  );

  const triggerStyle = useMemo<CSSProperties>(() => {
    const highlighted = isOpen || triggerHovered;
    return {
      display: 'inline-flex',
      alignItems: 'center',
      gap: compact ? 5 : 6,
      height: 28,
      padding: compact ? '0 8px' : '0 10px',
      borderRadius: 999,
      border: `1px solid ${highlighted ? token.colorPrimaryBorder : token.colorBorderSecondary}`,
      background: isOpen
        ? token.colorPrimaryBg
        : triggerHovered
          ? token.colorFillTertiary
          : isDark
            ? token.colorBgElevated
            : token.colorBgContainer,
      color: isOpen ? token.colorPrimary : token.colorTextSecondary,
      fontSize: 12,
      fontWeight: 500,
      lineHeight: 1,
      cursor: 'pointer',
      outline: 'none',
      backdropFilter: 'blur(10px)',
      WebkitBackdropFilter: 'blur(10px)',
      boxShadow:
        mode === 'floating'
          ? token.boxShadowSecondary
          : highlighted
            ? `0 2px 8px ${isDark ? 'rgba(0, 0, 0, 0.32)' : 'rgba(15, 23, 42, 0.08)'}`
            : 'none',
      transform: !reducedMotion && triggerHovered ? 'translateY(-0.5px)' : 'none',
      transitionProperty: reducedMotion ? 'none' : INTERACTIVE_TRANSITION_PROPERTIES,
      transitionDuration: reducedMotion ? '0ms' : '160ms',
      transitionTimingFunction: MOTION_EASING,
    };
  }, [
    compact,
    isDark,
    isOpen,
    mode,
    reducedMotion,
    token.boxShadowSecondary,
    token.colorBgContainer,
    token.colorBgElevated,
    token.colorBorderSecondary,
    token.colorFillTertiary,
    token.colorPrimary,
    token.colorPrimaryBg,
    token.colorPrimaryBorder,
    token.colorTextSecondary,
    triggerHovered,
  ]);

  const panelStyle = useMemo<CSSProperties>(
    () => ({
      width: 316,
      maxWidth: 'calc(100vw - 32px)',
      opacity: reducedMotion || panelEntered ? 1 : 0,
      transform: reducedMotion || panelEntered ? 'translateY(0)' : 'translateY(4px)',
      transitionProperty: reducedMotion ? 'none' : 'opacity, transform',
      transitionDuration: reducedMotion ? '0ms' : '160ms',
      transitionTimingFunction: MOTION_EASING,
    }),
    [panelEntered, reducedMotion],
  );

  const handleRowActivate = useCallback(
    (id: WorkbenchPowerKeyId) => {
      if (!onActionClick) return;
      onActionClick(id);
      setOpen(false);
    },
    [onActionClick, setOpen],
  );

  const popoverContent = (
    <div
      data-testid="workbench-keyboard-hints-panel"
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      data-theme={resolvedTheme}
      role="dialog"
      aria-label={copy.panelAria}
      style={panelStyle}
    >
      {/* 头部标题 + 平台修饰键标识 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          paddingBottom: 8,
          marginBottom: 8,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 13,
            fontWeight: 600,
            color: token.colorText,
          }}
        >
          <KeyboardGlyph color={token.colorPrimary} />
          <span>{copy.panelTitle}</span>
        </span>
        <span
          data-testid="workbench-keyboard-hints-platform"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: '2px 7px',
            borderRadius: 999,
            fontSize: 11,
            fontFamily: token.fontFamilyCode,
            color: token.colorTextSecondary,
            background: token.colorFillTertiary,
            border: `1px solid ${token.colorBorderSecondary}`,
            whiteSpace: 'nowrap',
          }}
        >
          {isMac ? copy.platformMac : copy.platformWin}
        </span>
      </div>

      {/* 分组键帽列表 */}
      <div
        role="list"
        aria-label={copy.panelAria}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        {groupedShortcuts.map((section) => (
          <div key={section.group} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div
              style={{
                fontSize: 11,
                fontWeight: 600,
                letterSpacing: '0.02em',
                color: token.colorTextTertiary,
                padding: '0 4px 2px',
              }}
            >
              {section.title}
            </div>
            {section.items.map((item) => {
              const tokens = getPowerKeyTokens(item, isMac);
              const interactive = Boolean(onActionClick);
              const isRowHovered = hoveredRowId === item.id;
              const rowCommonStyle: CSSProperties = {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                width: '100%',
                padding: '6px 6px',
                borderRadius: 8,
                border: 'none',
                textAlign: 'left',
                background: isRowHovered ? token.colorFillTertiary : 'transparent',
                cursor: interactive ? 'pointer' : 'default',
                transitionProperty: reducedMotion ? 'none' : 'background-color, color',
                transitionDuration: reducedMotion ? '0ms' : '140ms',
                transitionTimingFunction: MOTION_EASING,
              };

              const rowInner = (
                <>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 500,
                        color: token.colorText,
                        lineHeight: '18px',
                      }}
                    >
                      {item.label[lang]}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: token.colorTextTertiary,
                        lineHeight: '15px',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.description[lang]}
                    </div>
                  </div>
                  <div
                    data-testid={`workbench-hotkey-keys-${item.id}`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      flexShrink: 0,
                    }}
                  >
                    {tokens.map((keyCap, index) => (
                      <kbd
                        key={`${item.id}-${index}-${keyCap}`}
                        data-slot="wb-power-kbd"
                        style={frostedKbdStyle}
                      >
                        {keyCap}
                      </kbd>
                    ))}
                  </div>
                </>
              );

              if (interactive) {
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="listitem"
                    data-testid={`workbench-hotkey-row-${item.id}`}
                    style={rowCommonStyle}
                    onMouseEnter={() => setHoveredRowId(item.id)}
                    onMouseLeave={() => setHoveredRowId((prev) => (prev === item.id ? null : prev))}
                    onClick={() => handleRowActivate(item.id)}
                  >
                    {rowInner}
                  </button>
                );
              }

              return (
                <div
                  key={item.id}
                  role="listitem"
                  data-testid={`workbench-hotkey-row-${item.id}`}
                  style={rowCommonStyle}
                  onMouseEnter={() => setHoveredRowId(item.id)}
                  onMouseLeave={() => setHoveredRowId((prev) => (prev === item.id ? null : prev))}
                >
                  {rowInner}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {/* 底部交互提示 */}
      <div
        style={{
          marginTop: 10,
          paddingTop: 8,
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          fontSize: 11,
          color: token.colorTextTertiary,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <span>{copy.footerTip}</span>
      </div>
    </div>
  );

  const wrapperStyle: CSSProperties =
    mode === 'floating'
      ? {
          position: 'fixed',
          right: 20,
          bottom: 20,
          zIndex,
          ...style,
        }
      : {
          display: 'inline-flex',
          alignItems: 'center',
          ...style,
        };

  return (
    <div
      data-testid="workbench-keyboard-hints-bar"
      data-mode={mode}
      className={className}
      style={wrapperStyle}
    >
      <Popover
        trigger="click"
        placement={placement}
        open={isOpen}
        onOpenChange={setOpen}
        content={popoverContent}
        destroyOnHidden
        styles={{
          container: {
            borderRadius: 12,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorBgElevated,
            boxShadow: token.boxShadowSecondary,
          },
        }}
      >
        <button
          type="button"
          data-testid="workbench-keyboard-hints-trigger"
          aria-label={copy.triggerAria}
          aria-expanded={isOpen}
          aria-haspopup="dialog"
          style={triggerStyle}
          onMouseEnter={() => setTriggerHovered(true)}
          onMouseLeave={() => setTriggerHovered(false)}
        >
          <KeyboardGlyph color={isOpen ? token.colorPrimary : token.colorTextSecondary} />
          {!compact && <span>{copy.triggerLabel}</span>}
          <kbd data-slot="wb-power-kbd-mini" style={miniKbdStyle}>
            {isMac ? '⌘⇧' : 'Ctrl'}
          </kbd>
        </button>
      </Popover>
    </div>
  );
}

export default KeyboardHintsFloatingBar;
