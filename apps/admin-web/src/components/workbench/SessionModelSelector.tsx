// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1142 > 900、SessionModelSelector@L274 函数体 919 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Alert,
  Button,
  Divider,
  Empty,
  Input,
  Popover,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { TooltipPlacement } from 'antd/es/tooltip';
import {
  BulbOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  ControlOutlined,
  DownOutlined,
  EyeOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyOutlined,
  SearchOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  UndoOutlined,
  WarningFilled,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  clearSessionModelPreference,
  formatContextWindow,
  formatModelFallbackReason,
  getSessionModelPreference,
  listAvailableModels,
  setSessionModelPreference,
  type AvailableModelItem,
  type AvailableModelsResponse,
  type ModelAliasOption,
  type SessionModelAlias,
  type SessionModelPreference,
  type SetSessionModelPreferencePayload,
} from '../../api/sessionModelPref';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import './session-model-selector.css';

const { Text } = Typography;

interface TierPresentation {
  title: string;
  description: string;
}

interface ModelSelectorCopy {
  panelTitle: string;
  triggerAria: string;
  defaultLabel: string;
  defaultBadge: string;
  pinnedBadge: string;
  quickTiersHeading: string;
  specificModelsHeading: string;
  searchPlaceholder: string;
  noMatchingModels: string;
  noModelsConfigured: string;
  notConfigured: string;
  resetToDefault: string;
  refresh: string;
  retry: string;
  loadFailed: string;
  saveFailed: string;
  resetFailed: string;
  savedAliasToast: (label: string) => string;
  savedModelToast: (model: string) => string;
  resetToast: string;
  policyTag: string;
  policyTooltip: string;
  fallbackBadge: string;
  fallbackTitle: string;
  fallbackRawLabel: string;
  visionBadge: string;
  toolsBadge: string;
  contextTooltip: (ctx: string) => string;
  healthyBadge: string;
  cooldownBadge: string;
  unhealthyBadge: string;
  noSessionFooter: string;
  defaultFooter: string;
  pinnedFooter: (updatedAt: string | null) => string;
  tiers: Record<SessionModelAlias, TierPresentation>;
}

const ZH_COPY: ModelSelectorCopy = {
  panelTitle: '会话模型选择',
  triggerAria: '选择当前会话的 AI 模型',
  defaultLabel: '默认',
  defaultBadge: '默认',
  pinnedBadge: '已指定',
  quickTiersHeading: '快捷档位',
  specificModelsHeading: '可用具体模型',
  searchPlaceholder: '筛选提供商或模型名称...',
  noMatchingModels: '未找到匹配的模型',
  noModelsConfigured: '暂无可用模型，请先在设置中配置 AI 提供商',
  notConfigured: '未配置可用落点',
  resetToDefault: '恢复默认',
  refresh: '刷新状态',
  retry: '重试',
  loadFailed: '加载可用模型清单失败',
  saveFailed: '保存会话模型偏好失败',
  resetFailed: '恢复默认模型失败',
  savedAliasToast: (label) => `会话模型已切换为「${label}」档位`,
  savedModelToast: (model) => `会话模型已切换为 ${model}`,
  resetToast: '已恢复系统默认模型',
  policyTag: '策略受控',
  policyTooltip:
    '受企业模型策略或员工权限约束：当前仅展示授权范围内的档位与模型',
  fallbackBadge: '已回落',
  fallbackTitle: '上次执行已自动回落至默认模型',
  fallbackRawLabel: '原因码',
  visionBadge: '视觉',
  toolsBadge: '工具',
  contextTooltip: (ctx) => `上下文窗口上限：${ctx} tokens`,
  healthyBadge: '健康',
  cooldownBadge: '冷却中',
  unhealthyBadge: '异常',
  noSessionFooter: '开始或选中会话后可保存会话级模型偏好',
  defaultFooter: '当前跟随系统默认模型路由',
  pinnedFooter: (updatedAt) =>
    updatedAt ? `本会话已锁定 · 更新于 ${updatedAt}` : '本会话已锁定模型偏好',
  tiers: {
    fast: {
      title: '快速省成本',
      description: '低延迟、经济高效，适合日常问答与轻量任务',
    },
    balanced: {
      title: '均衡',
      description: '兼顾质量、速度与成本，推荐通用对话使用',
    },
    reasoning: {
      title: '深度推理',
      description: '更强复杂分析与规划能力，适合多步推理任务',
    },
  },
};

const EN_COPY: ModelSelectorCopy = {
  panelTitle: 'Session Model',
  triggerAria: 'Select AI model for this session',
  defaultLabel: 'Default',
  defaultBadge: 'Default',
  pinnedBadge: 'Pinned',
  quickTiersHeading: 'Quick Tiers',
  specificModelsHeading: 'Available Models',
  searchPlaceholder: 'Filter by provider or model...',
  noMatchingModels: 'No matching models',
  noModelsConfigured: 'No models available. Configure an AI provider in Settings.',
  notConfigured: 'Not configured',
  resetToDefault: 'Reset to default',
  refresh: 'Refresh',
  retry: 'Retry',
  loadFailed: 'Failed to load available models',
  saveFailed: 'Failed to save session model preference',
  resetFailed: 'Failed to reset to default model',
  savedAliasToast: (label) => `Session model set to "${label}" tier`,
  savedModelToast: (model) => `Session model set to ${model}`,
  resetToast: 'Restored system default model',
  policyTag: 'Policy restricted',
  policyTooltip:
    'Filtered by enterprise or digital employee model policy: only approved tiers and models are shown.',
  fallbackBadge: 'Fallback',
  fallbackTitle: 'Auto-fallback triggered on last run',
  fallbackRawLabel: 'Code',
  visionBadge: 'Vision',
  toolsBadge: 'Tools',
  contextTooltip: (ctx) => `Context window: ${ctx} tokens`,
  healthyBadge: 'Healthy',
  cooldownBadge: 'Cooldown',
  unhealthyBadge: 'Unhealthy',
  noSessionFooter: 'Start or select a session to persist a model preference',
  defaultFooter: 'Following system default model routing',
  pinnedFooter: (updatedAt) =>
    updatedAt
      ? `Pinned for this session · Updated ${updatedAt}`
      : 'Pinned for this session',
  tiers: {
    fast: {
      title: 'Fast & Economical',
      description: 'Low latency and cost-efficient for routine queries',
    },
    balanced: {
      title: 'Balanced',
      description: 'Balanced speed, cost, and quality for general work',
    },
    reasoning: {
      title: 'Deep Reasoning',
      description: 'Stronger analytical and multi-step planning capability',
    },
  },
};

export interface SessionModelSelectorProps {
  /** 当前会话 UUID；为空时仍展示可用模型与默认落点，但不落库。 */
  sessionId?: string | null;
  /** 可选数字员工 ID，透传给 `GET /api/agent/models/available?employeeId=...`。 */
  employeeId?: string | null;
  /** 禁用修改模型偏好（如执行中或只读态）。 */
  disabled?: boolean;
  /** 触发按钮尺寸：`'small'`（24px 适配 Composer 底栏）或 `'middle'`（28px 适配会话顶栏）。 */
  size?: 'small' | 'middle';
  /** 弹层方向（默认 `'topLeft'` 适配底部停靠栏，会话头可传 `'bottomRight'`）。 */
  placement?: TooltipPlacement;
  /** 外部递增此值可主动刷新模型状态与 `lastFallbackReason`。 */
  refreshToken?: number;
  /** 模型偏好加载、切换或恢复默认后的回调。 */
  onChange?: (preference: SessionModelPreference) => void;
  /** 自定义外层类名。 */
  className?: string;
}

function isCanceledErr(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; name?: unknown };
  return e.code === 'ERR_CANCELED' || e.name === 'AbortError';
}

function tierIcon(alias: SessionModelAlias | null, color?: string): ReactNode {
  const style = color ? { color } : undefined;
  switch (alias) {
    case 'fast':
      return <ThunderboltOutlined style={style} aria-hidden />;
    case 'balanced':
      return <ControlOutlined style={style} aria-hidden />;
    case 'reasoning':
      return <BulbOutlined style={style} aria-hidden />;
    default:
      return <RobotOutlined style={style} aria-hidden />;
  }
}

function buildDefaultPreference(sessionId: string): SessionModelPreference {
  return {
    sessionId,
    alias: null,
    provider: null,
    model: null,
    isDefault: true,
    updatedBy: null,
    updatedAt: null,
    lastFallbackReason: null,
  };
}

export function SessionModelSelector(props: SessionModelSelectorProps) {
  // Scope pending reads, open popovers and the last known policy to this session only.
  const scope = JSON.stringify([props.sessionId, props.employeeId]);
  return <ModelPicker key={scope} {...props} />;
}

function ModelPicker({
  sessionId,
  employeeId,
  disabled = false,
  size = 'small',
  placement = 'topLeft',
  refreshToken = 0,
  onChange,
  className,
}: SessionModelSelectorProps) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const { token } = theme.useToken();

  const activeSessionId = sessionId?.trim() || null;
  const activeEmployeeId = employeeId?.trim() || null;

  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<AvailableModelsResponse | null>(null);
  const [preference, setPreference] = useState<SessionModelPreference | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [failedRead, setFailedRead] = useState<'catalog' | 'preference' | 'both' | null>(null);
  const loadError = failedRead === 'catalog' ? copy.loadFailed
    : failedRead === 'preference' ? t('workbench.model.preferenceFailed')
      : failedRead === 'both' ? t('workbench.model.bothFailed') : null;
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');

  const pendingRead = useRef<AbortController | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const refreshRef = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const loadData = useCallback(
    async () => {
      pendingRead.current?.abort();
      const controller = new AbortController();
      pendingRead.current = controller;
      const { signal } = controller;
      setLoading(true);
      const local = { skipGlobalToast: true };
      const [avail, pref] = await Promise.allSettled([
        listAvailableModels(activeEmployeeId, signal, local),
        activeSessionId ? getSessionModelPreference(activeSessionId, signal, local) : null,
      ]);
      if (signal.aborted) return;
      pendingRead.current = null;
      setLoading(false);
      if (avail.status === 'rejected' || pref.status === 'rejected') {
        if ((avail.status === 'rejected' && isCanceledErr(avail.reason)) ||
            (pref.status === 'rejected' && isCanceledErr(pref.reason))) return;
        setFailedRead(avail.status === 'fulfilled' ? 'preference' : pref.status === 'fulfilled' ? 'catalog' : 'both');
        return;
      }
      if (retryRef.current && retryRef.current === document.activeElement) {
        requestAnimationFrame(() => refreshRef.current?.focus({ preventScroll: true }));
      }
      setFailedRead(null);
      setCatalog(avail.value);
      setPreference(pref.value);
      if (pref.value) onChangeRef.current?.(pref.value);
    },
    [activeEmployeeId, activeSessionId],
  );

  useEffect(() => {
    mounted.current = true;
    void loadData();
    return () => {
      mounted.current = false;
      pendingRead.current?.abort();
    };
  }, [loadData, refreshToken]);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) setSearch('');
  };

  const handleSelectPreference = useCallback(
    async (
      payload: SetSessionModelPreferencePayload,
      successLabel: string,
      isAlias: boolean,
    ) => {
      if (!activeSessionId || disabled || saving) return;
      setSaving(true);
      try {
        const updated = await setSessionModelPreference(
          activeSessionId,
          payload,
        );
        if (!mounted.current) return;
        setPreference(updated);
        onChangeRef.current?.(updated);
        message.success(
          isAlias
            ? copy.savedAliasToast(successLabel)
            : copy.savedModelToast(successLabel),
        );
        setOpen(false);
      } catch (err) {
        showApiError(err, copy.saveFailed);
      } finally {
        setSaving(false);
      }
    },
    [activeSessionId, disabled, saving, copy],
  );

  const handleResetDefault = useCallback(async () => {
    if (!activeSessionId || disabled || saving) return;
    setSaving(true);
    try {
      await clearSessionModelPreference(activeSessionId);
      if (!mounted.current) return;
      const nextPref = buildDefaultPreference(activeSessionId);
      setPreference(nextPref);
      onChangeRef.current?.(nextPref);
      message.success(copy.resetToast);
      setOpen(false);
    } catch (err) {
      showApiError(err, copy.resetFailed);
    } finally {
      setSaving(false);
    }
  }, [activeSessionId, disabled, saving, copy]);

  const filteredModels = useMemo(() => {
    const models = catalog?.models ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (item) =>
        item.model.toLowerCase().includes(q) ||
        item.provider.toLowerCase().includes(q) ||
        item.providerLabel.toLowerCase().includes(q) ||
        item.label.toLowerCase().includes(q),
    );
  }, [catalog?.models, search]);

  // 计算触发按钮展示摘要
  const isPinned = Boolean(activeSessionId && preference && !preference.isDefault);
  const pinnedAlias = isPinned ? preference?.alias ?? null : null;
  const pinnedProvider = isPinned ? preference?.provider ?? null : null;
  const pinnedModel = isPinned ? preference?.model ?? null : null;

  const matchedAliasOption: ModelAliasOption | undefined = useMemo(() => {
    const targetAlias = pinnedAlias ?? catalog?.defaultSelection?.alias ?? null;
    if (!targetAlias || !catalog) return undefined;
    return catalog.aliases.find((opt) => opt.alias === targetAlias);
  }, [pinnedAlias, catalog]);

  const triggerText = useMemo(() => {
    if (pinnedAlias) {
      const tierTitle = copy.tiers[pinnedAlias].title;
      const targetModel = matchedAliasOption?.target?.model;
      return targetModel ? `${tierTitle} · ${targetModel}` : tierTitle;
    }
    if (pinnedModel) {
      return pinnedModel;
    }
    const defModel = catalog?.defaultSelection?.model;
    const defAlias = catalog?.defaultSelection?.alias;
    if (defModel) {
      return `${copy.defaultLabel} · ${defModel}`;
    }
    if (defAlias) {
      return `${copy.defaultLabel} (${copy.tiers[defAlias].title})`;
    }
    return copy.defaultLabel;
  }, [pinnedAlias, pinnedModel, matchedAliasOption, catalog, copy]);

  const triggerIcon = useMemo(() => {
    if (pinnedAlias) return tierIcon(pinnedAlias, token.colorPrimary);
    if (pinnedModel) {
      return <RobotOutlined style={{ color: token.colorPrimary }} aria-hidden />;
    }
    const defAlias = catalog?.defaultSelection?.alias ?? null;
    return tierIcon(defAlias, token.colorTextSecondary);
  }, [
    pinnedAlias,
    pinnedModel,
    catalog?.defaultSelection?.alias,
    token.colorPrimary,
    token.colorTextSecondary,
  ]);

  const fallbackReason = preference?.lastFallbackReason?.trim() || null;
  const fallbackExplanation = fallbackReason
    ? formatModelFallbackReason(fallbackReason, isEn)
    : null;
  const restrictedByPolicy = catalog?.restrictedByPolicy === true;
  const canPersist = Boolean(activeSessionId && !disabled && !loading && !loadError);
  const buttonHeight = size === 'small' ? 24 : 28;

  const renderCapabilityBadges = (
    caps: {
      vision: boolean;
      tools: boolean;
      contextWindow: number | null;
    },
    health: { healthy: boolean; inCooldown?: boolean },
  ) => {
    const ctx = formatContextWindow(caps.contextWindow);
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 4,
          marginTop: 4,
        }}
      >
        {caps.vision ? (
          <Tag
            color="blue"
            icon={<EyeOutlined aria-hidden />}
            style={{
              marginInlineEnd: 0,
              paddingInline: 5,
              fontSize: 10,
              lineHeight: '16px',
              height: 18,
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            {copy.visionBadge}
          </Tag>
        ) : null}
        {caps.tools ? (
          <Tag
            color="cyan"
            icon={<ToolOutlined aria-hidden />}
            style={{
              marginInlineEnd: 0,
              paddingInline: 5,
              fontSize: 10,
              lineHeight: '16px',
              height: 18,
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            {copy.toolsBadge}
          </Tag>
        ) : null}
        {ctx ? (
          <Tooltip title={copy.contextTooltip(ctx)}>
            <Tag
              style={{
                marginInlineEnd: 0,
                paddingInline: 5,
                fontSize: 10,
                lineHeight: '16px',
                height: 18,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {ctx}
            </Tag>
          </Tooltip>
        ) : null}
        {health.inCooldown ? (
          <Tag
            color="warning"
            icon={<ClockCircleOutlined aria-hidden />}
            style={{
              marginInlineEnd: 0,
              paddingInline: 5,
              fontSize: 10,
              lineHeight: '16px',
              height: 18,
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            {copy.cooldownBadge}
          </Tag>
        ) : !health.healthy ? (
          <Tag
            color="error"
            icon={<WarningOutlined aria-hidden />}
            style={{
              marginInlineEnd: 0,
              paddingInline: 5,
              fontSize: 10,
              lineHeight: '16px',
              height: 18,
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            {copy.unhealthyBadge}
          </Tag>
        ) : (
          <Tag
            color="success"
            icon={<CheckCircleOutlined aria-hidden />}
            style={{
              marginInlineEnd: 0,
              paddingInline: 5,
              fontSize: 10,
              lineHeight: '16px',
              height: 18,
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            {copy.healthyBadge}
          </Tag>
        )}
      </div>
    );
  };

  const renderAliasCard = (opt: ModelAliasOption) => {
    const selected = isPinned && pinnedAlias === opt.alias;
    const isSystemDefault =
      !isPinned && catalog?.defaultSelection?.alias === opt.alias;
    const selectable =
      canPersist && opt.configured && opt.target !== null && !saving;
    const tierCopy = copy.tiers[opt.alias];

    return (
      <button
        key={opt.alias}
        type="button"
        disabled={!selectable}
        data-testid={`session-model-alias-${opt.alias}`}
        aria-pressed={selected}
        onClick={() =>
          void handleSelectPreference(
            { alias: opt.alias },
            tierCopy.title,
            true,
          )
        }
        style={{
          width: '100%',
          textAlign: 'left',
          padding: '8px 10px',
          borderRadius: token.borderRadiusSM,
          border: `1px solid ${
            selected ? token.colorPrimaryBorder : token.colorBorderSecondary
          }`,
          background: selected ? token.colorPrimaryBg : token.colorBgContainer,
          cursor: selectable ? 'pointer' : 'not-allowed',
          opacity: opt.configured ? (canPersist ? 1 : 0.72) : 0.55,
          transitionProperty: 'background-color, border-color, opacity',
          transitionDuration: '120ms',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0 }}>
            <span
              style={{
                width: 24,
                height: 24,
                borderRadius: token.borderRadiusSM,
                background: selected
                  ? token.colorPrimaryBgHover
                  : token.colorFillAlter,
                color: selected ? token.colorPrimary : token.colorTextSecondary,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                marginTop: 1,
              }}
            >
              {tierIcon(opt.alias)}
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    color: token.colorText,
                  }}
                >
                  {tierCopy.title}
                </span>
                {isSystemDefault ? (
                  <Tag
                    style={{
                      marginInlineEnd: 0,
                      fontSize: 10,
                      lineHeight: '16px',
                      height: 18,
                      paddingInline: 5,
                    }}
                  >
                    {copy.defaultBadge}
                  </Tag>
                ) : null}
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: token.colorTextSecondary,
                  marginTop: 2,
                  lineHeight: 1.4,
                }}
              >
                {tierCopy.description}
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: opt.target
                    ? token.colorTextTertiary
                    : token.colorWarningText,
                  marginTop: 2,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {opt.target
                  ? `${opt.target.providerLabel} / ${opt.target.model}`
                  : copy.notConfigured}
              </div>
            </div>
          </div>
          {selected ? (
            <CheckOutlined
              style={{ color: token.colorPrimary, fontSize: 13, flexShrink: 0, marginTop: 2 }}
              aria-hidden
            />
          ) : null}
        </div>
        {opt.configured && opt.target
          ? renderCapabilityBadges(opt.capabilities, {
              healthy: opt.healthy,
              inCooldown: !opt.healthy,
            })
          : null}
      </button>
    );
  };

  const renderModelRow = (item: AvailableModelItem) => {
    const selected =
      isPinned &&
      !pinnedAlias &&
      pinnedProvider === item.provider &&
      pinnedModel === item.model;
    const selectable = canPersist && !saving;

    return (
      <button
        key={`${item.provider}/${item.model}`}
        type="button"
        disabled={!selectable}
        data-testid={`session-model-item-${item.provider}-${item.model}`}
        aria-pressed={selected}
        onClick={() =>
          void handleSelectPreference(
            { provider: item.provider, model: item.model },
            `${item.providerLabel} / ${item.model}`,
            false,
          )
        }
        style={{
          width: '100%',
          textAlign: 'left',
          padding: '7px 10px',
          borderRadius: token.borderRadiusSM,
          border: `1px solid ${
            selected ? token.colorPrimaryBorder : 'transparent'
          }`,
          background: selected ? token.colorPrimaryBg : token.colorFillAlter,
          cursor: selectable ? 'pointer' : 'not-allowed',
          opacity: canPersist ? 1 : 0.72,
          transitionProperty: 'background-color, border-color, opacity',
          transitionDuration: '120ms',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                minWidth: 0,
              }}
            >
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: token.colorText,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={item.model}
              >
                {item.model}
              </span>
              {item.isDefault ? (
                <Tag
                  style={{
                    marginInlineEnd: 0,
                    fontSize: 10,
                    lineHeight: '16px',
                    height: 18,
                    paddingInline: 5,
                    flexShrink: 0,
                  }}
                >
                  {copy.defaultBadge}
                </Tag>
              ) : null}
            </div>
            <div
              style={{
                fontSize: 11,
                color: token.colorTextTertiary,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                marginTop: 1,
              }}
              title={item.providerLabel}
            >
              {item.providerLabel}
            </div>
          </div>
          {selected ? (
            <CheckOutlined
              style={{ color: token.colorPrimary, fontSize: 13, flexShrink: 0 }}
              aria-hidden
            />
          ) : null}
        </div>
        {renderCapabilityBadges(item.capabilities, {
          healthy: item.healthy,
          inCooldown: item.inCooldown,
        })}
      </button>
    );
  };

  const popoverContent = (
    <div
      data-testid="session-model-selector-panel"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          setOpen(false);
          triggerRef.current?.focus({ preventScroll: true });
        }
      }}
      style={{
        width: 352,
        maxWidth: 'calc(100vw - 52px)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      {/* 头部：标题 + 策略标识 + 刷新 / 恢复默认 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <Text strong style={{ fontSize: 13 }}>
            {copy.panelTitle}
          </Text>
          {restrictedByPolicy ? (
            <Tooltip title={copy.policyTooltip}>
              <Tag
                color="processing"
                icon={<SafetyOutlined aria-hidden />}
                data-testid="session-model-panel-policy-tag"
                style={{
                  marginInlineEnd: 0,
                  fontSize: 10,
                  lineHeight: '16px',
                  height: 18,
                  paddingInline: 5,
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                {copy.policyTag}
              </Tag>
            </Tooltip>
          ) : null}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {isPinned && canPersist ? (
            <Button
              size="small"
              type="link"
              icon={<UndoOutlined aria-hidden />}
              loading={saving}
              onClick={() => void handleResetDefault()}
              data-testid="session-model-reset-btn"
              style={{ paddingInline: 4, height: 22, fontSize: 12 }}
            >
              {copy.resetToDefault}
            </Button>
          ) : null}
          {!loadError && <Tooltip title={copy.refresh}>
            <Button
              ref={refreshRef}
              size="small"
              type="text"
              icon={<ReloadOutlined aria-hidden />}
              loading={loading}
              disabled={saving}
              className="wb-model-refresh"
              aria-label={copy.refresh}
              onClick={() => void loadData()}
              style={{ width: 32, height: 32, minWidth: 32, padding: 0 }}
            />
          </Tooltip>}
        </div>
      </div>

      {/* 回落留痕醒目提示 */}
      {!loadError && fallbackReason && fallbackExplanation ? (
        <Alert
          type="warning"
          showIcon
          data-testid="session-model-fallback-alert"
          title={copy.fallbackTitle}
          description={
            <div style={{ fontSize: 12 }}>
              <div>{fallbackExplanation}</div>
              <div
                style={{
                  marginTop: 2,
                  fontSize: 11,
                  color: token.colorTextTertiary,
                  fontFamily: 'monospace',
                }}
              >
                {copy.fallbackRawLabel}: {fallbackReason}
              </div>
            </div>
          }
        />
      ) : null}

      {loadError ? (
        <Alert
          type="warning"
          showIcon
          data-testid="session-model-load-error"
          title={loadError}
          description={
            <div style={{ display: 'grid', gap: 10, justifyItems: 'start' }}>
              {t('workbench.model.keepSettings')}
              <Button
                ref={retryRef}
                icon={<ReloadOutlined aria-hidden />}
                loading={loading}
                data-testid="session-model-retry"
                onClick={() => void loadData()}
              >
                {copy.retry}
              </Button>
            </div>
          }
        />
      ) : loading && !catalog ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            paddingBlock: 28,
          }}
        >
          <Spin size="small" />
        </div>
      ) : (
        <>
          {/* 上部：标准档位快捷选项 */}
          {catalog && catalog.aliases.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <Text
                type="secondary"
                style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.02em' }}
              >
                {copy.quickTiersHeading}
              </Text>
              {catalog.aliases.map(renderAliasCard)}
              <Divider style={{ margin: '2px 0' }} />
            </div>
          ) : null}

          {/* 下部：可用具体 Provider / Model */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
              }}
            >
              <Text
                type="secondary"
                style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.02em' }}
              >
                {copy.specificModelsHeading}
              </Text>
              <span
                style={{
                  fontSize: 11,
                  color: token.colorTextTertiary,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {catalog?.models.length ?? 0}
              </span>
            </div>

            {(catalog?.models.length ?? 0) > 4 ? (
              <Input
                size="small"
                allowClear
                prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} aria-hidden />}
                placeholder={copy.searchPlaceholder}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                data-testid="session-model-search"
              />
            ) : null}

            {(catalog?.models.length ?? 0) === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={copy.noModelsConfigured}
                style={{ marginBlock: 10 }}
              />
            ) : filteredModels.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={copy.noMatchingModels}
                style={{ marginBlock: 10 }}
              />
            ) : (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  maxHeight: 224,
                  overflowY: 'auto',
                  paddingRight: 2,
                }}
              >
                {filteredModels.map(renderModelRow)}
              </div>
            )}
          </div>
        </>
      )}

      {/* 底部状态说明 */}
      {!loadError && catalog && <div
        style={{
          paddingTop: 6,
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          fontSize: 11,
          color: token.colorTextTertiary,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <span>
          {!activeSessionId
            ? copy.noSessionFooter
            : isPinned
              ? copy.pinnedFooter(
                  preference?.updatedAt
                    ? formatDateTime(preference.updatedAt)
                    : null,
                )
              : copy.defaultFooter}
        </span>
      </div>}
    </div>
  );

  return (
    <div
      className={className}
      data-testid="session-model-selector"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        minWidth: 0,
      }}
    >
      <Popover
        open={open}
        onOpenChange={handleOpenChange}
        afterOpenChange={(visible) => {
          if (visible) (retryRef.current ?? refreshRef.current)?.focus({ preventScroll: true });
        }}
        trigger="click"
        placement={placement}
        destroyOnHidden
        content={popoverContent}
      >
        <Button
          ref={triggerRef}
          size="small"
          type="default"
          loading={saving || (loading && !catalog && !loadError)}
          aria-label={loadError ? `${copy.panelTitle} · ${loadError}` : copy.triggerAria}
          aria-expanded={open}
          title={loadError ?? triggerText}
          data-testid="session-model-selector-trigger"
          style={{
            height: buttonHeight,
            minHeight: buttonHeight,
            paddingInline: 8,
            fontSize: 12,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            maxWidth: 220,
            minWidth: 0,
            borderColor: loadError ? token.colorWarningBorder : isPinned
              ? token.colorPrimaryBorder
              : token.colorBorderSecondary,
            background: loadError ? token.colorWarningBg : isPinned
              ? token.colorPrimaryBg
              : token.colorBgContainer,
          }}
        >
          {loadError ? (
            <WarningOutlined aria-hidden data-testid="session-model-load-indicator" style={{ color: token.colorWarningText }} />
          ) : triggerIcon}
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              maxWidth: 156,
              color: loadError ? token.colorWarningText : isPinned ? token.colorPrimaryText : token.colorText,
            }}
          >
            {loadError ? t('workbench.model.loadIssue') : triggerText}
          </span>
          <DownOutlined
            style={{ fontSize: 10, color: token.colorTextTertiary }}
            aria-hidden
          />
        </Button>
      </Popover>

      {!loadError && restrictedByPolicy ? (
        <Tooltip title={copy.policyTooltip}>
          <span
            role="img"
            aria-label={copy.policyTag}
            data-testid="session-model-policy-icon"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 20,
              height: 20,
              borderRadius: token.borderRadiusXS,
              color: token.colorInfoText,
              background: token.colorInfoBg,
              border: `1px solid ${token.colorInfoBorder}`,
              fontSize: 11,
              cursor: 'help',
              flexShrink: 0,
            }}
          >
            <SafetyOutlined aria-hidden />
          </span>
        </Tooltip>
      ) : null}

      {!loadError && fallbackReason && fallbackExplanation ? (
        <Tooltip
          title={
            <div>
              <div style={{ fontWeight: 600, marginBottom: 2 }}>
                {copy.fallbackTitle}
              </div>
              <div>{fallbackExplanation}</div>
              <div style={{ fontSize: 11, opacity: 0.8, marginTop: 2 }}>
                {copy.fallbackRawLabel}: {fallbackReason}
              </div>
            </div>
          }
        >
          <button
            type="button"
            onClick={() => setOpen(true)}
            data-testid="session-model-fallback-badge"
            aria-label={copy.fallbackTitle}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              height: buttonHeight,
              padding: '0 6px',
              borderRadius: token.borderRadiusSM,
              border: `1px solid ${token.colorWarningBorder}`,
              background: token.colorWarningBg,
              color: token.colorWarningText,
              fontSize: 11,
              fontWeight: 500,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <WarningFilled style={{ fontSize: 11 }} aria-hidden />
            <span className="wb-model-fallback-label">{copy.fallbackBadge}</span>
          </button>
        </Tooltip>
      ) : null}
    </div>
  );
}

export default SessionModelSelector;
