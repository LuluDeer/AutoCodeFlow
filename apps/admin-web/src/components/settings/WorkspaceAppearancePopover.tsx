// ALLOW: Wave 44–58 功能与测试集中本文件（WorkspaceAppearancePopover@L233 函数体 419 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 58 FE-10 — Workspace Appearance Ergonomics Popover (inspired by R7 + R14).
 *
 * Compact header icon trigger opening an accessible ergonomics popover for:
 *  - Density (`Compact` | `Comfortable` | `Spacious`) with visual mini-previews
 *  - High-Contrast (`role="switch"`) with light + dark parity
 *  - Motion (`Follow OS` | `Always Reduce`) with live OS reduced-motion hint
 *  - Code Font Size (`12px` | `13px` | `14px`) with live monospace preview
 *  - Reset Defaults action + cross-tab `localStorage` synchronization
 */

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { Button, Popover, Tooltip, theme } from 'antd';
import type { PopoverProps } from 'antd';
import { ControlOutlined, SlidersOutlined, UndoOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import {
  APPEARANCE_CODE_SCALES,
  APPEARANCE_DENSITIES,
  APPEARANCE_REDUCED_MOTIONS,
  CODE_FONT_SCALE_PX,
  applyAppearancePrefsToDocument,
  areAppearancePrefsEqual,
  countCustomizedAppearancePrefs,
  isDefaultAppearancePrefs,
  readAppearancePrefs,
  resetAppearancePrefs,
  setAppearancePrefs,
  subscribeAppearancePrefsSync,
  type AppearanceCodeFontScale,
  type AppearanceDensity,
  type AppearanceReducedMotion,
  type WorkspaceAppearancePrefs,
} from '../../utils/appearance-prefs';
import './appearance-wave58.css';
import { ThemePreviewCard } from './ThemePreviewCard';

type LocaleKey = 'zh' | 'en';

interface AppearanceCopy {
  triggerTooltip: string;
  triggerAria: string;
  panelTitle: string;
  panelSubtitle: string;
  customizedBadge: (count: number) => string;
  densityLabel: string;
  densityNames: Record<AppearanceDensity, string>;
  densityRowHint: Record<AppearanceDensity, string>;
  contrastLabel: string;
  contrastDesc: string;
  contrastSwitchAria: string;
  motionLabel: string;
  motionNames: Record<AppearanceReducedMotion, string>;
  motionMetaForced: string;
  motionMetaOsReduced: string;
  motionMetaStandard: string;
  codeScaleLabel: string;
  codePreviewLabel: string;
  statusDefault: string;
  statusCustomized: (count: number) => string;
  resetDefaults: string;
}

const COPY: Record<LocaleKey, AppearanceCopy> = {
  zh: {
    triggerTooltip: '工作区外观与无障碍偏好',
    triggerAria: '工作区外观偏好设置',
    panelTitle: '工作区外观',
    panelSubtitle: '密度、对比度、动效与代码字号',
    customizedBadge: (count) => `${count} 项已调`,
    densityLabel: '界面密度',
    densityNames: {
      compact: '紧凑',
      comfortable: '舒适',
      spacious: '宽松',
    },
    densityRowHint: {
      compact: '行高 34px',
      comfortable: '行高 44px',
      spacious: '行高 54px',
    },
    contrastLabel: '高对比度',
    contrastDesc: '强化边框、文字层级与键盘焦点环',
    contrastSwitchAria: '切换高对比度模式',
    motionLabel: '动效偏好',
    motionNames: {
      system: '跟随系统',
      reduce: '始终减弱',
    },
    motionMetaForced: '已强制减弱',
    motionMetaOsReduced: '系统已减弱',
    motionMetaStandard: '标准动效',
    codeScaleLabel: '代码字号',
    codePreviewLabel: '等宽代码字号实时预览',
    statusDefault: '当前为默认配置',
    statusCustomized: (count) => `已自定义 ${count} 项`,
    resetDefaults: '恢复默认',
  },
  en: {
    triggerTooltip: 'Workspace appearance and ergonomics',
    triggerAria: 'Workspace appearance preferences',
    panelTitle: 'Workspace Appearance',
    panelSubtitle: 'Density, contrast, motion, and code scale',
    customizedBadge: (count) => `${count} active`,
    densityLabel: 'Density',
    densityNames: {
      compact: 'Compact',
      comfortable: 'Comfortable',
      spacious: 'Spacious',
    },
    densityRowHint: {
      compact: '34px rows',
      comfortable: '44px rows',
      spacious: '54px rows',
    },
    contrastLabel: 'High-Contrast',
    contrastDesc: 'Sharper borders, stronger text, bolder focus ring',
    contrastSwitchAria: 'Toggle high-contrast mode',
    motionLabel: 'Motion',
    motionNames: {
      system: 'Follow OS',
      reduce: 'Always Reduce',
    },
    motionMetaForced: 'Reduced',
    motionMetaOsReduced: 'OS Reduced',
    motionMetaStandard: 'Standard',
    codeScaleLabel: 'Code Font Size',
    codePreviewLabel: 'Live monospace font size preview',
    statusDefault: 'Defaults active',
    statusCustomized: (count) => `${count} customized`,
    resetDefaults: 'Reset Defaults',
  },
};

export interface WorkspaceAppearancePopoverProps {
  /** Popover placement relative to the header icon trigger. Defaults to `'bottomRight'`. */
  placement?: PopoverProps['placement'];
  /** Header icon glyph variant. Defaults to `'sliders'`. */
  iconVariant?: 'sliders' | 'control';
  /** Optional explicit locale override; defaults to active `i18n.language`. */
  locale?: LocaleKey;
  /** Controlled open state. */
  open?: boolean;
  /** Uncontrolled initial open state. */
  defaultOpen?: boolean;
  /** Callback when open state changes. */
  onOpenChange?: (open: boolean) => void;
  /** Callback when preferences change via user interaction, reset, or cross-tab sync. */
  onPrefsChange?: (prefs: WorkspaceAppearancePrefs) => void;
  /** Extra className on trigger button. */
  className?: string;
  /** Extra inline style on trigger button. */
  style?: CSSProperties;
  /** Custom testId for the trigger button. Defaults to `'workspace-appearance-trigger'`. */
  testId?: string;
}

function resolveLocaleKey(explicit: LocaleKey | undefined, i18nLang: string | undefined): LocaleKey {
  if (explicit) return explicit;
  return (i18nLang || 'zh').toLowerCase().startsWith('en') ? 'en' : 'zh';
}

function useOsPrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mql.matches);
    const handleChange = (event: MediaQueryListEvent) => {
      setReduced(event.matches);
    };
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleChange);
      return () => mql.removeEventListener('change', handleChange);
    }
    const legacy = mql as unknown as {
      addListener?: (cb: (e: MediaQueryListEvent) => void) => void;
      removeListener?: (cb: (e: MediaQueryListEvent) => void) => void;
    };
    legacy.addListener?.(handleChange);
    return () => legacy.removeListener?.(handleChange);
  }, []);

  return reduced;
}

function handleRadioGroupKeyDown<T extends string>(
  event: KeyboardEvent<HTMLButtonElement>,
  options: readonly T[],
  currentIndex: number,
  onSelect: (value: T) => void,
  focusItem: (index: number) => void,
): void {
  let nextIndex = -1;
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    nextIndex = (currentIndex + 1) % options.length;
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    nextIndex = (currentIndex - 1 + options.length) % options.length;
  } else if (event.key === 'Home') {
    nextIndex = 0;
  } else if (event.key === 'End') {
    nextIndex = options.length - 1;
  }
  if (nextIndex < 0) return;
  event.preventDefault();
  onSelect(options[nextIndex]);
  focusItem(nextIndex);
}

export function WorkspaceAppearancePopover({
  placement = 'bottomRight',
  iconVariant = 'sliders',
  locale,
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  onPrefsChange,
  className,
  style,
  testId = 'workspace-appearance-trigger',
}: WorkspaceAppearancePopoverProps) {
  const { token } = theme.useToken();
  const { i18n } = useTranslation();
  const lang = resolveLocaleKey(locale, i18n.language);
  const copy = COPY[lang];

  const [uncontrolledOpen, setUncontrolledOpen] = useState<boolean>(defaultOpen);
  const isOpen = controlledOpen ?? uncontrolledOpen;

  const [prefs, setPrefs] = useState<WorkspaceAppearancePrefs>(() => readAppearancePrefs());
  const osReducedMotion = useOsPrefersReducedMotion();

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const densityRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const motionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const codeRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const onPrefsChangeRef = useRef(onPrefsChange);
  onPrefsChangeRef.current = onPrefsChange;

  const panelId = useId();
  const densityLabelId = useId();
  const contrastLabelId = useId();
  const contrastDescId = useId();
  const motionLabelId = useId();
  const codeLabelId = useId();

  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );

  // Ensure document attributes reflect persisted preferences on mount and stay
  // synced across browser tabs and intra-tab updates.
  useEffect(() => {
    const initial = readAppearancePrefs();
    applyAppearancePrefsToDocument(initial);
    setPrefs((prev) => (areAppearancePrefsEqual(prev, initial) ? prev : initial));

    return subscribeAppearancePrefsSync((synced) => {
      setPrefs((prev) => {
        if (areAppearancePrefsEqual(prev, synced)) return prev;
        onPrefsChangeRef.current?.(synced);
        return synced;
      });
    });
  }, []);

  const commitPrefs = useCallback((updater: (prev: WorkspaceAppearancePrefs) => WorkspaceAppearancePrefs) => {
    setPrefs((prev) => {
      const candidate = updater(prev);
      const applied = setAppearancePrefs(candidate);
      if (!areAppearancePrefsEqual(prev, applied)) {
        onPrefsChangeRef.current?.(applied);
      }
      return applied;
    });
  }, []);

  const handleDensitySelect = useCallback(
    (density: AppearanceDensity) => {
      commitPrefs((prev) => ({ ...prev, density }));
    },
    [commitPrefs],
  );

  const handleContrastToggle = useCallback(() => {
    commitPrefs((prev) => ({
      ...prev,
      contrast: prev.contrast === 'high' ? 'standard' : 'high',
    }));
  }, [commitPrefs]);

  const handleMotionSelect = useCallback(
    (reducedMotion: AppearanceReducedMotion) => {
      commitPrefs((prev) => ({ ...prev, reducedMotion }));
    },
    [commitPrefs],
  );

  const handleCodeScaleSelect = useCallback(
    (codeFontScale: AppearanceCodeFontScale) => {
      commitPrefs((prev) => ({ ...prev, codeFontScale }));
    },
    [commitPrefs],
  );

  const handleReset = useCallback(() => {
    const restored = resetAppearancePrefs();
    setPrefs((prev) => {
      if (!areAppearancePrefsEqual(prev, restored)) {
        onPrefsChangeRef.current?.(restored);
      }
      return restored;
    });
  }, []);

  const handlePanelKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    },
    [setOpen],
  );

  const customizedCount = useMemo(() => countCustomizedAppearancePrefs(prefs), [prefs]);
  const isDefault = useMemo(() => isDefaultAppearancePrefs(prefs), [prefs]);

  const motionMetaText =
    prefs.reducedMotion === 'reduce'
      ? copy.motionMetaForced
      : osReducedMotion
        ? copy.motionMetaOsReduced
        : copy.motionMetaStandard;

  const activeCodePx = CODE_FONT_SCALE_PX[prefs.codeFontScale];

  const popoverContent = (
    <div
      id={panelId}
      role="dialog"
      aria-label={copy.panelTitle}
      data-testid="workspace-appearance-panel"
      className="acf-appearance-panel"
      onKeyDown={handlePanelKeyDown}
    >
      {/* Header */}
      <div className="acf-appearance-panel__header">
        <div>
          <div className="acf-appearance-panel__title">{copy.panelTitle}</div>
          <div className="acf-appearance-panel__subtitle">{copy.panelSubtitle}</div>
        </div>
        {customizedCount > 0 && (
          <span
            className="acf-appearance-panel__badge"
            data-testid="appearance-customized-badge"
          >
            {copy.customizedBadge(customizedCount)}
          </span>
        )}
      </div>

      {/* R90-D4: 主题 / 密度预览卡（参考 R12 ThemePreviewCard） */}
      <div className="acf-appearance-section" data-testid="appearance-theme-preview-section">
        <ThemePreviewCard density={prefs.density} contrast={prefs.contrast} />
      </div>

      {/* Section 1: Density Visual Mini-Previews */}
      <div className="acf-appearance-section">
        <div className="acf-appearance-section__head">
          <span id={densityLabelId} className="acf-appearance-section__label">
            {copy.densityLabel}
          </span>
          <span className="acf-appearance-section__meta">
            {copy.densityRowHint[prefs.density]}
          </span>
        </div>
        <div
          role="radiogroup"
          aria-labelledby={densityLabelId}
          data-testid="appearance-density-group"
          className="acf-appearance-density-grid"
        >
          {APPEARANCE_DENSITIES.map((option, index) => {
            const selected = prefs.density === option;
            return (
              <button
                key={option}
                ref={(node) => {
                  densityRefs.current[index] = node;
                }}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={selected ? 0 : -1}
                data-testid={`appearance-density-${option}`}
                className="acf-appearance-density-card"
                onClick={() => handleDensitySelect(option)}
                onKeyDown={(e) =>
                  handleRadioGroupKeyDown(
                    e,
                    APPEARANCE_DENSITIES,
                    index,
                    handleDensitySelect,
                    (nextIdx) => densityRefs.current[nextIdx]?.focus(),
                  )
                }
              >
                <span
                  aria-hidden="true"
                  className={`acf-appearance-density-preview acf-appearance-density-preview--${option}`}
                >
                  <span className="acf-appearance-density-bar acf-appearance-density-bar--primary" />
                  <span className="acf-appearance-density-bar acf-appearance-density-bar--secondary" />
                  <span className="acf-appearance-density-bar acf-appearance-density-bar--tertiary" />
                </span>
                <span className="acf-appearance-density-name">
                  {copy.densityNames[option]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Section 2: High-Contrast Switch */}
      <div className="acf-appearance-section">
        <div className="acf-appearance-switch-row">
          <div className="acf-appearance-switch-copy">
            <div id={contrastLabelId} className="acf-appearance-section__label">
              {copy.contrastLabel}
            </div>
            <div id={contrastDescId} className="acf-appearance-switch-desc">
              {copy.contrastDesc}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.contrast === 'high'}
            aria-label={copy.contrastSwitchAria}
            aria-labelledby={contrastLabelId}
            aria-describedby={contrastDescId}
            data-testid="appearance-contrast-switch"
            className="acf-appearance-switch"
            onClick={handleContrastToggle}
          >
            <span className="acf-appearance-switch__thumb" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Section 3: Reduced Motion RadioGroup */}
      <div className="acf-appearance-section">
        <div className="acf-appearance-section__head">
          <span id={motionLabelId} className="acf-appearance-section__label">
            {copy.motionLabel}
          </span>
          <span
            className="acf-appearance-section__meta"
            data-testid="appearance-motion-meta"
          >
            {motionMetaText}
          </span>
        </div>
        <div
          role="radiogroup"
          aria-labelledby={motionLabelId}
          data-testid="appearance-motion-group"
          className="acf-appearance-segmented acf-appearance-segmented--2"
        >
          {APPEARANCE_REDUCED_MOTIONS.map((option, index) => {
            const selected = prefs.reducedMotion === option;
            return (
              <button
                key={option}
                ref={(node) => {
                  motionRefs.current[index] = node;
                }}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={selected ? 0 : -1}
                data-testid={`appearance-motion-${option}`}
                className="acf-appearance-seg-option"
                onClick={() => handleMotionSelect(option)}
                onKeyDown={(e) =>
                  handleRadioGroupKeyDown(
                    e,
                    APPEARANCE_REDUCED_MOTIONS,
                    index,
                    handleMotionSelect,
                    (nextIdx) => motionRefs.current[nextIdx]?.focus(),
                  )
                }
              >
                {copy.motionNames[option]}
              </button>
            );
          })}
        </div>
      </div>

      {/* Section 4: Code Font Size RadioGroup + Live Preview */}
      <div className="acf-appearance-section">
        <div className="acf-appearance-section__head">
          <span id={codeLabelId} className="acf-appearance-section__label">
            {copy.codeScaleLabel}
          </span>
          <span className="acf-appearance-section__meta">{`${activeCodePx}px`}</span>
        </div>
        <div
          role="radiogroup"
          aria-labelledby={codeLabelId}
          data-testid="appearance-code-scale-group"
          className="acf-appearance-segmented acf-appearance-segmented--3"
        >
          {APPEARANCE_CODE_SCALES.map((option, index) => {
            const selected = prefs.codeFontScale === option;
            const px = CODE_FONT_SCALE_PX[option];
            return (
              <button
                key={option}
                ref={(node) => {
                  codeRefs.current[index] = node;
                }}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={selected ? 0 : -1}
                data-testid={`appearance-code-scale-${option}`}
                className="acf-appearance-seg-option"
                onClick={() => handleCodeScaleSelect(option)}
                onKeyDown={(e) =>
                  handleRadioGroupKeyDown(
                    e,
                    APPEARANCE_CODE_SCALES,
                    index,
                    handleCodeScaleSelect,
                    (nextIdx) => codeRefs.current[nextIdx]?.focus(),
                  )
                }
              >
                {`${px}px`}
              </button>
            );
          })}
        </div>
        <div
          className="acf-appearance-code-preview"
          data-testid="appearance-code-preview"
          aria-label={copy.codePreviewLabel}
          style={{ fontSize: activeCodePx }}
        >
          <span className="acf-appearance-code-preview__kw">const</span>{' '}
          {'scale = '}
          <span className="acf-appearance-code-preview__val">{`'${activeCodePx}px'`}</span>
          {';'}
        </div>
      </div>

      {/* Footer: Status & Reset Defaults */}
      <div className="acf-appearance-footer">
        <span
          className="acf-appearance-footer__status"
          data-testid="appearance-footer-status"
        >
          {isDefault ? copy.statusDefault : copy.statusCustomized(customizedCount)}
        </span>
        <button
          type="button"
          data-testid="appearance-reset-btn"
          className="acf-appearance-reset-btn"
          disabled={isDefault}
          onClick={handleReset}
        >
          <UndoOutlined aria-hidden="true" />
          <span>{copy.resetDefaults}</span>
        </button>
      </div>
    </div>
  );

  const triggerIcon = (
    <span className="acf-appearance-trigger__icon-wrap">
      {iconVariant === 'control' ? <ControlOutlined /> : <SlidersOutlined />}
      {customizedCount > 0 && (
        <span
          className="acf-appearance-trigger__dot"
          data-testid="workspace-appearance-customized-dot"
          aria-hidden="true"
        />
      )}
    </span>
  );

  return (
    <Popover
      trigger="click"
      placement={placement}
      open={isOpen}
      onOpenChange={setOpen}
      content={popoverContent}
      destroyOnHidden
      arrow={false}
      classNames={{
        root: 'acf-appearance-popover-root',
        container: 'acf-appearance-popover-container',
      }}
      styles={{
        container: {
          padding: 0,
        },
      }}
    >
      <Tooltip title={isOpen ? undefined : copy.triggerTooltip}>
        <Button
          ref={triggerRef}
          type="text"
          icon={triggerIcon}
          aria-label={copy.triggerAria}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-controls={isOpen ? panelId : undefined}
          data-testid={testId}
          data-customized={customizedCount > 0 ? 'true' : 'false'}
          className={['acf-appearance-trigger', 'acf-header-icon-btn', className].filter(Boolean).join(' ')}
          style={{
            width: 32,
            height: 32,
            minWidth: 32,
            padding: 0,
            borderRadius: 8,
            fontSize: 16,
            color: isOpen ? token.colorPrimary : 'var(--acf-color-text-secondary)',
            ...style,
          }}
        />
      </Tooltip>
    </Popover>
  );
}

export default WorkspaceAppearancePopover;
