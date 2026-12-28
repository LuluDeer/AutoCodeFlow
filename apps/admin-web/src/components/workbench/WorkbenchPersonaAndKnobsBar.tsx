// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1253 > 900、WorkbenchPersonaAndKnobsBar@L289 函数体 1030 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Empty,
  Input,
  InputNumber,
  Popover,
  Segmented,
  Slider,
  Spin,
  Switch,
  Tag,
  Tooltip,
} from 'antd';
import {
  ControlOutlined,
  EyeInvisibleOutlined,
  LockOutlined,
  PlusOutlined,
  PushpinFilled,
  PushpinOutlined,
  ReloadOutlined,
  SaveOutlined,
  SlidersOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { listAvailableModelPresets } from '../../api/modelPresets';
import {
  fetchUserWorkbenchPrefs,
  resolveAiDefaults,
  updateUserWorkbenchPrefs,
} from '../../api/ephemeralAndPrefs';
import type { AvailableModelPresetView } from '../../pages/model-presets/types';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  AI_DEFAULTS_BOUNDS,
  AI_DEFAULTS_LOCKABLE_FIELDS,
  AI_DEFAULTS_REASONING_EFFORTS,
  SYSTEM_AI_DEFAULTS_FALLBACK,
  SYSTEM_PROMPT_MODES,
  createDefaultProvenanceMap,
  inferSystemPromptMode,
  type AiDefaultsCascadeField,
  type AiDefaultsFieldProvenance,
  type AiDefaultsLayerInput,
  type AiDefaultsProvenanceMap,
  type AiDefaultsProvenanceSource,
  type AiDefaultsReasoningEffort,
  type AiSamplingParams,
  type RejectedAiDefaultOverride,
  type ResolveAiDefaultsResponse,
  type ResolvedAiDefaultsEffective,
  type SystemPromptMode,
  type UserWorkbenchPrefView,
  type WorkbenchPersonaAndKnobsBarProps,
} from './ephemeralAndPrefsTypes';
import './workbench-persona-ephemeral.css';

interface KnobsDraft {
  temperature: number;
  topP: number;
  maxTokens: number;
  reasoningEffort: AiDefaultsReasoningEffort;
  systemPromptMode: SystemPromptMode;
  systemPromptText: string;
}

const CUSTOM_PROMPT_PREFIX = '[CUSTOM] ';

const COPY = {
  zh: {
    barAria: '工作台模型预设与采样参数治理栏',
    presetsLabel: '预设',
    noPresets: '暂无可用模型预设',
    managePinsBtn: '管理置顶',
    managePinsTitle: '置顶常用模型预设',
    managePinsHint: (count: number, max: number) =>
      `已置顶 ${count}/${max} 个常用预设，支持工作台一键切换`,
    pinAria: (name: string) => `置顶预设 ${name}`,
    unpinAria: (name: string) => `取消置顶预设 ${name}`,
    pinMaxReached: (max: number) => `最多可置顶 ${max} 个模型预设`,
    pinSaveSuccess: '已更新常用预设置顶',
    pinSaveFail: '更新预设置顶失败',
    presetSwitchSuccess: (name: string) => `已切换预设：${name}`,
    presetSwitchFail: '切换模型预设失败',
    lockedByProjectTooltip: '已由项目策略锁定',
    lockedCountBadge: (n: number) => `${n} 项锁定`,
    knobsBtnLabel: '参数治理',
    knobsAria: '打开采样参数与治理溯源设置',
    knobsTitle: '采样参数与策略溯源',
    knobsSubtitle: '优先级：项目锁定 > 会话覆盖 > 目录策略 > 项目默认 > 组织默认',
    resetBtn: '重置覆盖',
    resetSuccess: '已重置会话参数覆盖，恢复上级治理策略',
    resetFail: '重置参数覆盖失败',
    applyBtn: '应用到会话',
    applySuccess: '已应用采样参数到当前会话',
    applyFail: '应用采样参数失败',
    saveDefaultsBtn: '存为个人默认',
    saveDefaultsSuccess: '已保存为个人工作台默认采样参数',
    saveDefaultsFail: '保存个人默认参数失败',
    ephemeralDefaultLabel: '默认开启无痕隐私会话',
    ephemeralDefaultSaved: (enabled: boolean) =>
      enabled ? '已设为默认开启无痕会话' : '已关闭默认无痕会话',
    ephemeralDefaultFail: '更新默认无痕偏好失败',
    loadFail: '加载模型预设与参数治理策略失败',
    retryBtn: '重试',
    fieldTemperature: '温度 (Temperature)',
    fieldTopP: '核采样 (Top-P)',
    fieldMaxTokens: '最大输出 Tokens',
    fieldReasoningEffort: '推理深度 (Reasoning Effort)',
    fieldSystemPromptMode: '系统提示词模式',
    effortLow: '低',
    effortMedium: '中',
    effortHigh: '高',
    promptModeInherit: '继承策略',
    promptModeAppend: '追加指令',
    promptModeCustom: '专注覆写',
    promptAddendumPlaceholder: '输入附加系统提示词指令（最多 4000 字符）...',
    provOrg: '组织默认',
    provProject: '项目策略',
    provProjectLocked: '项目策略 · 已锁定',
    provFolder: '目录策略',
    provUser: '个人覆盖',
    rejectedTitle: '部分覆盖已被项目锁定策略拦截',
    updatedAtLabel: (ts: string) => `偏好同步于 ${ts}`,
  },
  en: {
    barAria: 'Workbench model presets and sampling governance bar',
    presetsLabel: 'Presets',
    noPresets: 'No model presets available',
    managePinsBtn: 'Pin Presets',
    managePinsTitle: 'Pin Favorite Model Presets',
    managePinsHint: (count: number, max: number) =>
      `${count}/${max} pinned for 1-click switching in workbench`,
    pinAria: (name: string) => `Pin preset ${name}`,
    unpinAria: (name: string) => `Unpin preset ${name}`,
    pinMaxReached: (max: number) => `You can pin up to ${max} model presets`,
    pinSaveSuccess: 'Pinned presets updated',
    pinSaveFail: 'Failed to update pinned presets',
    presetSwitchSuccess: (name: string) => `Switched to preset: ${name}`,
    presetSwitchFail: 'Failed to switch model preset',
    lockedByProjectTooltip: 'Locked by project policy',
    lockedCountBadge: (n: number) => `${n} locked`,
    knobsBtnLabel: 'Knobs',
    knobsAria: 'Open sampling knobs and governance provenance popover',
    knobsTitle: 'Sampling Knobs & Policy Provenance',
    knobsSubtitle: 'Precedence: Project Lock > Session > Folder > Project > Org Default',
    resetBtn: 'Reset Overrides',
    resetSuccess: 'Session overrides cleared; restored inherited policy',
    resetFail: 'Failed to reset session overrides',
    applyBtn: 'Apply to Session',
    applySuccess: 'Sampling knobs applied to session',
    applyFail: 'Failed to apply sampling knobs',
    saveDefaultsBtn: 'Save as My Defaults',
    saveDefaultsSuccess: 'Saved as your personal workbench defaults',
    saveDefaultsFail: 'Failed to save personal defaults',
    ephemeralDefaultLabel: 'Default to Incognito Session',
    ephemeralDefaultSaved: (enabled: boolean) =>
      enabled ? 'Incognito mode enabled by default' : 'Default incognito mode disabled',
    ephemeralDefaultFail: 'Failed to update default incognito preference',
    loadFail: 'Failed to load model presets and governance cascade',
    retryBtn: 'Retry',
    fieldTemperature: 'Temperature',
    fieldTopP: 'Top-P',
    fieldMaxTokens: 'Max Tokens',
    fieldReasoningEffort: 'Reasoning Effort',
    fieldSystemPromptMode: 'System Prompt Mode',
    effortLow: 'Low',
    effortMedium: 'Medium',
    effortHigh: 'High',
    promptModeInherit: 'Inherit',
    promptModeAppend: 'Append',
    promptModeCustom: 'Custom',
    promptAddendumPlaceholder: 'Enter session system prompt instructions (max 4000 chars)...',
    provOrg: 'Org Default',
    provProject: 'Project Policy',
    provProjectLocked: 'Project Policy · Locked',
    provFolder: 'Folder Policy',
    provUser: 'User Override',
    rejectedTitle: 'Some overrides were rejected by project lock policy',
    updatedAtLabel: (ts: string) => `Prefs synced ${ts}`,
  },
} as const;

type CopyDict = (typeof COPY)['zh'] | (typeof COPY)['en'];

function stripCustomPrefix(text: string | null | undefined): string {
  if (!text) return '';
  if (text.startsWith(CUSTOM_PROMPT_PREFIX)) {
    return text.slice(CUSTOM_PROMPT_PREFIX.length);
  }
  if (text.startsWith('[CUSTOM]')) {
    return text.slice('[CUSTOM]'.length).trimStart();
  }
  return text;
}

function encodePromptAddendum(mode: SystemPromptMode, text: string): string | null {
  const trimmed = text.trim();
  if (mode === 'inherit' || !trimmed) return null;
  if (mode === 'custom') return `${CUSTOM_PROMPT_PREFIX}${trimmed}`;
  return trimmed;
}

function buildDraftFromEffective(
  effective: ResolvedAiDefaultsEffective,
  provenance: AiDefaultsProvenanceMap,
): KnobsDraft {
  const mode = inferSystemPromptMode(
    effective.systemPromptAddendum,
    provenance.systemPromptAddendum.source,
  );
  return {
    temperature: effective.temperature ?? SYSTEM_AI_DEFAULTS_FALLBACK.temperature ?? 0.7,
    topP: effective.topP ?? SYSTEM_AI_DEFAULTS_FALLBACK.topP ?? 1,
    maxTokens: effective.maxTokens ?? SYSTEM_AI_DEFAULTS_FALLBACK.maxTokens ?? 4096,
    reasoningEffort:
      effective.reasoningEffort ??
      SYSTEM_AI_DEFAULTS_FALLBACK.reasoningEffort ??
      'medium',
    systemPromptMode: mode,
    systemPromptText: stripCustomPrefix(effective.systemPromptAddendum),
  };
}

function provenanceLabel(
  entry: AiDefaultsFieldProvenance,
  copy: CopyDict,
): { text: string; sourceClass: AiDefaultsProvenanceSource } {
  if (entry.locked || entry.source === 'project_locked') {
    return { text: copy.provProjectLocked, sourceClass: 'project_locked' };
  }
  switch (entry.source) {
    case 'project':
      return { text: copy.provProject, sourceClass: 'project' };
    case 'folder':
      return { text: copy.provFolder, sourceClass: 'folder' };
    case 'session':
      return { text: copy.provUser, sourceClass: 'session' };
    case 'system':
    default:
      return { text: copy.provOrg, sourceClass: 'system' };
  }
}

function ProvenanceBadge({
  field,
  entry,
  copy,
}: {
  field: AiDefaultsCascadeField;
  entry: AiDefaultsFieldProvenance;
  copy: CopyDict;
}) {
  const { text, sourceClass } = provenanceLabel(entry, copy);
  const badge = (
    <span
      className={`wb-prov-badge wb-prov-badge--${sourceClass}`}
      data-testid={`provenance-badge-${field}`}
      data-provenance-source={entry.source}
      data-provenance-locked={entry.locked ? 'true' : 'false'}
    >
      {entry.locked ? <LockOutlined aria-hidden="true" /> : null}
      <span>{text}</span>
    </span>
  );

  if (entry.locked) {
    return <Tooltip title={copy.lockedByProjectTooltip}>{badge}</Tooltip>;
  }
  return badge;
}

export function WorkbenchPersonaAndKnobsBar({
  projectId = null,
  folderId = null,
  sessionId = null,
  initialSessionOverrides = null,
  disabled = false,
  onEffectiveChange,
  onEphemeralByDefaultChange,
  className,
}: WorkbenchPersonaAndKnobsBarProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const loadRaceGuard = useRaceGuard();
  const resolveRaceGuard = useRaceGuard();
  const resolveAbortRef = useRef<AbortController | null>(null);
  const onEffectiveChangeRef = useRef(onEffectiveChange);
  onEffectiveChangeRef.current = onEffectiveChange;

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [presets, setPresets] = useState<AvailableModelPresetView[]>([]);
  const [prefs, setPrefs] = useState<UserWorkbenchPrefView | null>(null);
  const [effective, setEffective] = useState<ResolvedAiDefaultsEffective>({
    ...SYSTEM_AI_DEFAULTS_FALLBACK,
  });
  const [provenance, setProvenance] = useState<AiDefaultsProvenanceMap>(() =>
    createDefaultProvenanceMap(),
  );
  const [rejectedOverrides, setRejectedOverrides] = useState<
    RejectedAiDefaultOverride[]
  >([]);
  const [sessionOverrides, setSessionOverrides] = useState<AiDefaultsLayerInput>(
    () => ({ ...(initialSessionOverrides ?? {}) }),
  );
  const [draft, setDraft] = useState<KnobsDraft>(() =>
    buildDraftFromEffective(SYSTEM_AI_DEFAULTS_FALLBACK, createDefaultProvenanceMap()),
  );

  const [knobsOpen, setKnobsOpen] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [pinningId, setPinningId] = useState<string | null>(null);

  const presetsById = useMemo(() => {
    const map = new Map<string, AvailableModelPresetView>();
    for (const preset of presets) {
      map.set(preset.id.toLowerCase(), preset);
    }
    return map;
  }, [presets]);

  const emitEffective = useCallback(
    (
      nextEffective: ResolvedAiDefaultsEffective,
      nextProvenance: AiDefaultsProvenanceMap,
      nextRejected: RejectedAiDefaultOverride[],
      allPresets: AvailableModelPresetView[],
      explicitMode?: SystemPromptMode,
    ) => {
      const activeId = nextEffective.modelPresetId?.toLowerCase() ?? null;
      const activePreset = activeId
        ? (allPresets.find((p) => p.id.toLowerCase() === activeId) ?? null)
        : null;
      const mode =
        explicitMode ??
        inferSystemPromptMode(
          nextEffective.systemPromptAddendum,
          nextProvenance.systemPromptAddendum.source,
        );
      onEffectiveChangeRef.current?.({
        effective: nextEffective,
        provenance: nextProvenance,
        rejectedOverrides: nextRejected,
        activePreset,
        systemPromptMode: mode,
      });
    },
    [],
  );

  // Abort in-flight interactive resolves & advance guard whenever scope changes or on unmount.
  useEffect(() => {
    resolveAbortRef.current?.abort();
    resolveAbortRef.current = null;
    resolveRaceGuard.next();
    setApplying(false);
    return () => {
      resolveAbortRef.current?.abort();
      resolveAbortRef.current = null;
      resolveRaceGuard.next();
    };
  }, [projectId, folderId, sessionId, resolveRaceGuard]);

  // Initial load & scope reload (projectId / folderId / sessionId).
  useEffect(() => {
    resolveAbortRef.current?.abort();
    resolveAbortRef.current = null;
    resolveRaceGuard.next();
    const seq = loadRaceGuard.next();
    const controller = new AbortController();
    const baseOverrides: AiDefaultsLayerInput = { ...(initialSessionOverrides ?? {}) };

    setLoading(true);
    setLoadError(null);
    setApplying(false);
    setSessionOverrides(baseOverrides);

    Promise.all([
      listAvailableModelPresets({}, controller.signal).catch(() => ({
        items: [] as AvailableModelPresetView[],
        total: 0,
      })),
      fetchUserWorkbenchPrefs(controller.signal).catch(() => null),
    ])
      .then(async ([presetsRes, prefsRes]) => {
        if (!loadRaceGuard.isLatest(seq) || controller.signal.aborted) return;
        const availableList = Array.isArray(presetsRes?.items) ? presetsRes.items : [];
        setPresets(availableList);
        setPrefs(prefsRes);

        // Merge personal default sampling params as base session overrides when not explicitly set.
        const mergedOverrides: AiDefaultsLayerInput = {
          ...(prefsRes?.defaultSamplingParams ?? {}),
          ...baseOverrides,
        };
        const hasOverrides = Object.values(mergedOverrides).some(
          (v) => v !== undefined && v !== null,
        );

        const resolved = await resolveAiDefaults(
          {
            ...(projectId ? { projectId } : {}),
            ...(folderId ? { folderId } : {}),
            ...(hasOverrides ? { sessionOverrides: mergedOverrides } : {}),
          },
          controller.signal,
        );

        if (!loadRaceGuard.isLatest(seq) || controller.signal.aborted) return;
        setSessionOverrides(mergedOverrides);
        setEffective(resolved.effective);
        setProvenance(resolved.provenance);
        setRejectedOverrides(resolved.rejectedOverrides);
        const nextDraft = buildDraftFromEffective(
          resolved.effective,
          resolved.provenance,
        );
        setDraft(nextDraft);
        emitEffective(
          resolved.effective,
          resolved.provenance,
          resolved.rejectedOverrides,
          availableList,
          nextDraft.systemPromptMode,
        );
      })
      .catch((err: unknown) => {
        if (!loadRaceGuard.isLatest(seq) || controller.signal.aborted) return;
        setLoadError(getErrMsg(err, copy.loadFail));
      })
      .finally(() => {
        if (loadRaceGuard.isLatest(seq)) setLoading(false);
      });

    return () => controller.abort();
  }, [
    projectId,
    folderId,
    sessionId,
    initialSessionOverrides,
    reloadTick,
    loadRaceGuard,
    resolveRaceGuard,
    emitEffective,
    copy.loadFail,
  ]);

  const runResolve = useCallback(
    async (
      nextOverrides: AiDefaultsLayerInput,
      explicitMode?: SystemPromptMode,
    ): Promise<ResolveAiDefaultsResponse | null> => {
      resolveAbortRef.current?.abort();
      const controller = new AbortController();
      resolveAbortRef.current = controller;
      const seq = resolveRaceGuard.next();
      setApplying(true);
      try {
        const hasOverrides = Object.values(nextOverrides).some(
          (v) => v !== undefined && v !== null,
        );
        const resolved = await resolveAiDefaults(
          {
            ...(projectId ? { projectId } : {}),
            ...(folderId ? { folderId } : {}),
            ...(hasOverrides ? { sessionOverrides: nextOverrides } : {}),
          },
          controller.signal,
        );
        if (controller.signal.aborted || !resolveRaceGuard.isLatest(seq)) {
          return null;
        }
        setSessionOverrides(nextOverrides);
        setEffective(resolved.effective);
        setProvenance(resolved.provenance);
        setRejectedOverrides(resolved.rejectedOverrides);
        const nextDraft = buildDraftFromEffective(
          resolved.effective,
          resolved.provenance,
        );
        setDraft({
          ...nextDraft,
          ...(explicitMode ? { systemPromptMode: explicitMode } : {}),
        });
        emitEffective(
          resolved.effective,
          resolved.provenance,
          resolved.rejectedOverrides,
          presets,
          explicitMode ?? nextDraft.systemPromptMode,
        );
        return resolved;
      } catch (err) {
        if (controller.signal.aborted || !resolveRaceGuard.isLatest(seq)) {
          return null;
        }
        throw err;
      } finally {
        if (resolveAbortRef.current === controller) {
          resolveAbortRef.current = null;
        }
        if (resolveRaceGuard.isLatest(seq)) setApplying(false);
      }
    },
    [projectId, folderId, presets, resolveRaceGuard, emitEffective],
  );

  const pinnedIdSet = useMemo(
    () => new Set((prefs?.pinnedPresetIds ?? []).map((id) => id.toLowerCase())),
    [prefs?.pinnedPresetIds],
  );

  const visibleChips = useMemo<AvailableModelPresetView[]>(() => {
    const pinnedOrdered: AvailableModelPresetView[] = [];
    for (const rawId of prefs?.pinnedPresetIds ?? []) {
      const found = presetsById.get(rawId.toLowerCase());
      if (found) pinnedOrdered.push(found);
    }
    if (pinnedOrdered.length > 0) {
      return pinnedOrdered;
    }
    // When user has not pinned favorites yet, surface up to 3 available presets for quick access.
    return presets.slice(0, 3);
  }, [prefs?.pinnedPresetIds, presetsById, presets]);

  const lockedFieldsCount = useMemo(() => {
    let count = 0;
    for (const field of AI_DEFAULTS_LOCKABLE_FIELDS) {
      if (provenance[field]?.locked) count += 1;
    }
    return count;
  }, [provenance]);

  const handleSelectPreset = useCallback(
    async (preset: AvailableModelPresetView) => {
      if (disabled || applying || provenance.modelPresetId.locked) return;
      const nextOverrides: AiDefaultsLayerInput = {
        ...sessionOverrides,
        modelPresetId: preset.id,
        ...(!provenance.modelRef.locked ? { modelRef: preset.baseModelRef } : {}),
        ...(!provenance.temperature.locked && preset.params.temperature !== undefined
          ? { temperature: preset.params.temperature }
          : {}),
        ...(!provenance.maxTokens.locked && preset.params.maxTokens !== undefined
          ? { maxTokens: preset.params.maxTokens }
          : {}),
        ...(!provenance.reasoningEffort.locked &&
        preset.params.reasoningEffort !== undefined
          ? { reasoningEffort: preset.params.reasoningEffort }
          : {}),
      };
      try {
        const resolved = await runResolve(nextOverrides, draft.systemPromptMode);
        if (!resolved) return;
        message.success(copy.presetSwitchSuccess(preset.displayName));
      } catch (err) {
        message.error(getErrMsg(err, copy.presetSwitchFail));
      }
    },
    [
      disabled,
      applying,
      provenance,
      sessionOverrides,
      runResolve,
      draft.systemPromptMode,
      copy,
    ],
  );

  const handleTogglePin = useCallback(
    async (preset: AvailableModelPresetView) => {
      if (pinningId) return;
      const currentPinned = prefs?.pinnedPresetIds ?? [];
      const key = preset.id.toLowerCase();
      const isPinned = currentPinned.some((id) => id.toLowerCase() === key);

      if (!isPinned && currentPinned.length >= AI_DEFAULTS_BOUNDS.maxPinnedPresets) {
        message.warning(copy.pinMaxReached(AI_DEFAULTS_BOUNDS.maxPinnedPresets));
        return;
      }

      const nextPinned = isPinned
        ? currentPinned.filter((id) => id.toLowerCase() !== key)
        : [...currentPinned, preset.id];

      const prevPrefs = prefs;
      setPinningId(preset.id);
      setPrefs((prev) => ({
        userId: prev?.userId ?? 0,
        ephemeralByDefault: prev?.ephemeralByDefault ?? false,
        defaultSamplingParams: prev?.defaultSamplingParams ?? {},
        updatedAt: prev?.updatedAt ?? null,
        pinnedPresetIds: nextPinned,
      }));

      try {
        const updated = await updateUserWorkbenchPrefs({ pinnedPresetIds: nextPinned });
        setPrefs(updated);
        message.success(copy.pinSaveSuccess);
      } catch (err) {
        setPrefs(prevPrefs);
        message.error(getErrMsg(err, copy.pinSaveFail));
      } finally {
        setPinningId(null);
      }
    },
    [pinningId, prefs, copy],
  );

  const handleApplyKnobs = useCallback(async () => {
    if (disabled || applying) return;
    const nextOverrides: AiDefaultsLayerInput = {
      ...sessionOverrides,
      ...(!provenance.temperature.locked ? { temperature: draft.temperature } : {}),
      ...(!provenance.topP.locked ? { topP: draft.topP } : {}),
      ...(!provenance.maxTokens.locked
        ? { maxTokens: Math.trunc(draft.maxTokens) }
        : {}),
      ...(!provenance.reasoningEffort.locked
        ? { reasoningEffort: draft.reasoningEffort }
        : {}),
      ...(!provenance.systemPromptAddendum.locked
        ? {
            systemPromptAddendum: encodePromptAddendum(
              draft.systemPromptMode,
              draft.systemPromptText,
            ),
          }
        : {}),
    };
    try {
      const resolved = await runResolve(nextOverrides, draft.systemPromptMode);
      if (!resolved) return;
      message.success(copy.applySuccess);
    } catch (err) {
      message.error(getErrMsg(err, copy.applyFail));
    }
  }, [disabled, applying, sessionOverrides, provenance, draft, runResolve, copy]);

  const handleResetOverrides = useCallback(async () => {
    if (disabled || applying) return;
    try {
      const resolved = await runResolve({}, 'inherit');
      if (!resolved) return;
      message.success(copy.resetSuccess);
    } catch (err) {
      message.error(getErrMsg(err, copy.resetFail));
    }
  }, [disabled, applying, runResolve, copy]);

  const handleSaveUserDefaults = useCallback(async () => {
    if (disabled || savingPrefs) return;
    setSavingPrefs(true);
    try {
      const nextParams: AiSamplingParams = {
        ...(!provenance.temperature.locked ? { temperature: draft.temperature } : {}),
        ...(!provenance.topP.locked ? { topP: draft.topP } : {}),
        ...(!provenance.maxTokens.locked
          ? { maxTokens: Math.trunc(draft.maxTokens) }
          : {}),
        ...(!provenance.reasoningEffort.locked
          ? { reasoningEffort: draft.reasoningEffort }
          : {}),
      };
      const updated = await updateUserWorkbenchPrefs({
        defaultSamplingParams: nextParams,
      });
      setPrefs(updated);
      message.success(copy.saveDefaultsSuccess);
    } catch (err) {
      message.error(getErrMsg(err, copy.saveDefaultsFail));
    } finally {
      setSavingPrefs(false);
    }
  }, [disabled, savingPrefs, provenance, draft, copy]);

  const handleToggleEphemeralDefault = useCallback(
    async (checked: boolean) => {
      if (disabled || savingPrefs) return;
      const prevPrefs = prefs;
      setSavingPrefs(true);
      setPrefs((prev) => ({
        userId: prev?.userId ?? 0,
        pinnedPresetIds: prev?.pinnedPresetIds ?? [],
        defaultSamplingParams: prev?.defaultSamplingParams ?? {},
        updatedAt: prev?.updatedAt ?? null,
        ephemeralByDefault: checked,
      }));
      try {
        const updated = await updateUserWorkbenchPrefs({
          ephemeralByDefault: checked,
        });
        setPrefs(updated);
        message.success(copy.ephemeralDefaultSaved(checked));
        onEphemeralByDefaultChange?.(checked);
      } catch (err) {
        setPrefs(prevPrefs);
        message.error(getErrMsg(err, copy.ephemeralDefaultFail));
      } finally {
        setSavingPrefs(false);
      }
    },
    [disabled, savingPrefs, prefs, copy, onEphemeralByDefaultChange],
  );

  const effortOptions = useMemo(
    () =>
      AI_DEFAULTS_REASONING_EFFORTS.map((value) => ({
        value,
        label:
          value === 'low'
            ? copy.effortLow
            : value === 'high'
              ? copy.effortHigh
              : copy.effortMedium,
      })),
    [copy],
  );

  const promptModeOptions = useMemo(
    () =>
      SYSTEM_PROMPT_MODES.map((value) => ({
        value,
        label:
          value === 'inherit'
            ? copy.promptModeInherit
            : value === 'append'
              ? copy.promptModeAppend
              : copy.promptModeCustom,
      })),
    [copy],
  );

  const pinManagerContent = (
    <div style={{ width: 296, maxWidth: '86vw' }} data-testid="preset-pin-popover">
      <div className="wb-knobs-popover__header">
        <div>
          <div className="wb-knobs-popover__title">{copy.managePinsTitle}</div>
          <div className="wb-knobs-popover__subtitle">
            {copy.managePinsHint(
              prefs?.pinnedPresetIds.length ?? 0,
              AI_DEFAULTS_BOUNDS.maxPinnedPresets,
            )}
          </div>
        </div>
      </div>
      {presets.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.noPresets} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
          {presets.map((preset) => {
            const isPinned = pinnedIdSet.has(preset.id.toLowerCase());
            return (
              <div
                key={preset.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '4px 6px',
                  borderRadius: 'var(--acf-radius-sm)',
                  border: '1px solid var(--acf-color-border)',
                  background: 'var(--acf-color-surface)',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontWeight: 500,
                      fontSize: 'var(--acf-font-xs)',
                      color: 'var(--acf-color-text)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {preset.displayName}
                  </div>
                  <div
                    style={{
                      fontSize: 'var(--acf-font-xs)',
                      color: 'var(--acf-color-text-secondary)',
                      fontFamily: 'var(--acf-font-family-mono)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {preset.baseModelRef}
                  </div>
                </div>
                <Button
                  size="small"
                  type={isPinned ? 'primary' : 'default'}
                  icon={isPinned ? <PushpinFilled /> : <PushpinOutlined />}
                  loading={pinningId === preset.id}
                  aria-label={
                    isPinned
                      ? copy.unpinAria(preset.displayName)
                      : copy.pinAria(preset.displayName)
                  }
                  data-testid={`preset-manager-pin-${preset.id}`}
                  onClick={() => void handleTogglePin(preset)}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  const knobsPopoverContent = (
    <div className="wb-knobs-popover" data-testid="knobs-popover-panel">
      <div className="wb-knobs-popover__header">
        <div>
          <div className="wb-knobs-popover__title">{copy.knobsTitle}</div>
          <div className="wb-knobs-popover__subtitle">{copy.knobsSubtitle}</div>
        </div>
        <Button
          size="small"
          type="text"
          icon={<UndoOutlined />}
          disabled={disabled || applying}
          data-testid="knobs-reset-btn"
          onClick={() => void handleResetOverrides()}
        >
          {copy.resetBtn}
        </Button>
      </div>

      {rejectedOverrides.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          banner
          style={{ marginBottom: 10, borderRadius: 'var(--acf-radius-sm)' }}
          title={copy.rejectedTitle}
          description={rejectedOverrides.map((r) => `${r.field}: ${r.reason}`).join('; ')}
          data-testid="knobs-rejected-alert"
        />
      ) : null}

      <div className="wb-knobs-list">
        {/* Temperature */}
        <div
          className={`wb-knob-row${provenance.temperature.locked ? ' wb-knob-row--locked' : ''}`}
          data-testid="knob-row-temperature"
        >
          <div className="wb-knob-row__head">
            <span className="wb-knob-row__label">{copy.fieldTemperature}</span>
            <div className="wb-knob-row__badges">
              <ProvenanceBadge
                field="temperature"
                entry={provenance.temperature}
                copy={copy}
              />
            </div>
          </div>
          <Tooltip
            title={
              provenance.temperature.locked ? copy.lockedByProjectTooltip : undefined
            }
          >
            <div className="wb-knob-row__slider-wrap">
              <Slider
                className="wb-knob-row__slider"
                min={AI_DEFAULTS_BOUNDS.temperatureMin}
                max={AI_DEFAULTS_BOUNDS.temperatureMax}
                step={AI_DEFAULTS_BOUNDS.temperatureStep}
                value={draft.temperature}
                disabled={disabled || provenance.temperature.locked}
                onChange={(val) =>
                  setDraft((prev) => ({ ...prev, temperature: Number(val) }))
                }
              />
              <InputNumber
                size="small"
                className="wb-knob-row__number"
                min={AI_DEFAULTS_BOUNDS.temperatureMin}
                max={AI_DEFAULTS_BOUNDS.temperatureMax}
                step={AI_DEFAULTS_BOUNDS.temperatureStep}
                value={draft.temperature}
                disabled={disabled || provenance.temperature.locked}
                aria-label={copy.fieldTemperature}
                data-testid="knob-input-temperature"
                onChange={(val) => {
                  if (typeof val === 'number' && Number.isFinite(val)) {
                    setDraft((prev) => ({ ...prev, temperature: val }));
                  }
                }}
              />
            </div>
          </Tooltip>
        </div>

        {/* Top-P */}
        <div
          className={`wb-knob-row${provenance.topP.locked ? ' wb-knob-row--locked' : ''}`}
          data-testid="knob-row-topP"
        >
          <div className="wb-knob-row__head">
            <span className="wb-knob-row__label">{copy.fieldTopP}</span>
            <div className="wb-knob-row__badges">
              <ProvenanceBadge field="topP" entry={provenance.topP} copy={copy} />
            </div>
          </div>
          <Tooltip
            title={provenance.topP.locked ? copy.lockedByProjectTooltip : undefined}
          >
            <div className="wb-knob-row__slider-wrap">
              <Slider
                className="wb-knob-row__slider"
                min={AI_DEFAULTS_BOUNDS.topPMin}
                max={AI_DEFAULTS_BOUNDS.topPMax}
                step={AI_DEFAULTS_BOUNDS.topPStep}
                value={draft.topP}
                disabled={disabled || provenance.topP.locked}
                onChange={(val) => setDraft((prev) => ({ ...prev, topP: Number(val) }))}
              />
              <InputNumber
                size="small"
                className="wb-knob-row__number"
                min={AI_DEFAULTS_BOUNDS.topPMin}
                max={AI_DEFAULTS_BOUNDS.topPMax}
                step={AI_DEFAULTS_BOUNDS.topPStep}
                value={draft.topP}
                disabled={disabled || provenance.topP.locked}
                aria-label={copy.fieldTopP}
                data-testid="knob-input-topP"
                onChange={(val) => {
                  if (typeof val === 'number' && Number.isFinite(val)) {
                    setDraft((prev) => ({ ...prev, topP: val }));
                  }
                }}
              />
            </div>
          </Tooltip>
        </div>

        {/* Max Tokens */}
        <div
          className={`wb-knob-row${provenance.maxTokens.locked ? ' wb-knob-row--locked' : ''}`}
          data-testid="knob-row-maxTokens"
        >
          <div className="wb-knob-row__head">
            <span className="wb-knob-row__label">{copy.fieldMaxTokens}</span>
            <div className="wb-knob-row__badges">
              <ProvenanceBadge
                field="maxTokens"
                entry={provenance.maxTokens}
                copy={copy}
              />
            </div>
          </div>
          <Tooltip
            title={provenance.maxTokens.locked ? copy.lockedByProjectTooltip : undefined}
          >
            <div className="wb-knob-row__slider-wrap">
              <Slider
                className="wb-knob-row__slider"
                min={AI_DEFAULTS_BOUNDS.maxTokensMin}
                max={AI_DEFAULTS_BOUNDS.maxTokensMax}
                step={AI_DEFAULTS_BOUNDS.maxTokensStep}
                value={draft.maxTokens}
                disabled={disabled || provenance.maxTokens.locked}
                onChange={(val) =>
                  setDraft((prev) => ({ ...prev, maxTokens: Math.trunc(Number(val)) }))
                }
              />
              <InputNumber
                size="small"
                className="wb-knob-row__number"
                min={AI_DEFAULTS_BOUNDS.maxTokensMin}
                max={AI_DEFAULTS_BOUNDS.maxTokensMax}
                step={AI_DEFAULTS_BOUNDS.maxTokensStep}
                precision={0}
                value={draft.maxTokens}
                disabled={disabled || provenance.maxTokens.locked}
                aria-label={copy.fieldMaxTokens}
                data-testid="knob-input-maxTokens"
                onChange={(val) => {
                  if (typeof val === 'number' && Number.isFinite(val)) {
                    setDraft((prev) => ({ ...prev, maxTokens: Math.trunc(val) }));
                  }
                }}
              />
            </div>
          </Tooltip>
        </div>

        {/* Reasoning Effort */}
        <div
          className={`wb-knob-row${provenance.reasoningEffort.locked ? ' wb-knob-row--locked' : ''}`}
          data-testid="knob-row-reasoningEffort"
        >
          <div className="wb-knob-row__head">
            <span className="wb-knob-row__label">{copy.fieldReasoningEffort}</span>
            <div className="wb-knob-row__badges">
              <ProvenanceBadge
                field="reasoningEffort"
                entry={provenance.reasoningEffort}
                copy={copy}
              />
            </div>
          </div>
          <Tooltip
            title={
              provenance.reasoningEffort.locked ? copy.lockedByProjectTooltip : undefined
            }
          >
            <div>
              <Segmented
                size="small"
                block
                options={effortOptions}
                value={draft.reasoningEffort}
                disabled={disabled || provenance.reasoningEffort.locked}
                data-testid="knob-input-reasoningEffort"
                onChange={(val) =>
                  setDraft((prev) => ({
                    ...prev,
                    reasoningEffort: val as AiDefaultsReasoningEffort,
                  }))
                }
              />
            </div>
          </Tooltip>
        </div>

        {/* System Prompt Mode */}
        <div
          className={`wb-knob-row${provenance.systemPromptAddendum.locked ? ' wb-knob-row--locked' : ''}`}
          data-testid="knob-row-systemPromptMode"
        >
          <div className="wb-knob-row__head">
            <span className="wb-knob-row__label">{copy.fieldSystemPromptMode}</span>
            <div className="wb-knob-row__badges">
              <ProvenanceBadge
                field="systemPromptAddendum"
                entry={provenance.systemPromptAddendum}
                copy={copy}
              />
            </div>
          </div>
          <Segmented
            size="small"
            block
            options={promptModeOptions}
            value={draft.systemPromptMode}
            disabled={disabled || provenance.systemPromptAddendum.locked}
            data-testid="knob-input-systemPromptMode"
            onChange={(val) =>
              setDraft((prev) => ({
                ...prev,
                systemPromptMode: val as SystemPromptMode,
              }))
            }
          />
          {draft.systemPromptMode !== 'inherit' ? (
            <Input.TextArea
              rows={2}
              maxLength={AI_DEFAULTS_BOUNDS.systemPromptMaxLength}
              value={draft.systemPromptText}
              disabled={disabled || provenance.systemPromptAddendum.locked}
              placeholder={copy.promptAddendumPlaceholder}
              data-testid="knob-input-systemPromptText"
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, systemPromptText: e.target.value }))
              }
            />
          ) : null}
        </div>
      </div>

      {/* Personal default incognito preference */}
      <div className="wb-knobs-popover__pref-row">
        <span className="wb-knob-row__label">
          <EyeInvisibleOutlined aria-hidden="true" />
          <span>{copy.ephemeralDefaultLabel}</span>
        </span>
        <Switch
          size="small"
          checked={Boolean(prefs?.ephemeralByDefault)}
          loading={savingPrefs}
          disabled={disabled}
          aria-label={copy.ephemeralDefaultLabel}
          data-testid="pref-ephemeral-default-switch"
          onChange={(checked) => void handleToggleEphemeralDefault(checked)}
        />
      </div>

      <div className="wb-knobs-popover__footer">
        <Button
          size="small"
          icon={<SaveOutlined />}
          loading={savingPrefs}
          disabled={disabled}
          data-testid="knobs-save-user-defaults-btn"
          onClick={() => void handleSaveUserDefaults()}
        >
          {copy.saveDefaultsBtn}
        </Button>
        <Button
          size="small"
          type="primary"
          icon={<ControlOutlined />}
          loading={applying}
          disabled={disabled}
          data-testid="knobs-apply-session-btn"
          onClick={() => void handleApplyKnobs()}
        >
          {copy.applyBtn}
        </Button>
      </div>

      {prefs?.updatedAt ? (
        <div
          style={{
            marginTop: 6,
            fontSize: 'var(--acf-font-xs)',
            color: 'var(--acf-color-text-secondary)',
            textAlign: 'end',
          }}
        >
          {copy.updatedAtLabel(formatDateTime(prefs.updatedAt))}
        </div>
      ) : null}
    </div>
  );

  const summaryTemp =
    effective.temperature !== null ? effective.temperature.toFixed(2).replace(/\.?0+$/, '') : '—';
  const summaryTopP =
    effective.topP !== null ? effective.topP.toFixed(2).replace(/\.?0+$/, '') : '—';
  const summaryTokens =
    effective.maxTokens !== null ? groupDigits(effective.maxTokens) : '—';
  const summaryEffort = effective.reasoningEffort ?? '—';

  return (
    <div
      className={`wb-persona-bar${className ? ` ${className}` : ''}`}
      role="region"
      aria-label={copy.barAria}
      data-testid="workbench-persona-knobs-bar"
    >
      <div className="wb-persona-bar__left">
        <span className="wb-persona-bar__label">
          <PushpinOutlined aria-hidden="true" />
          <span>{copy.presetsLabel}</span>
        </span>

        {loading && presets.length === 0 ? (
          <Spin size="small" />
        ) : loadError ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Tag color="error" style={{ marginInlineEnd: 0 }}>
              {loadError}
            </Tag>
            <Button
              size="small"
              type="link"
              icon={<ReloadOutlined />}
              onClick={() => setReloadTick((v) => v + 1)}
            >
              {copy.retryBtn}
            </Button>
          </span>
        ) : (
          <div className="wb-persona-chips" data-testid="persona-chips-list">
            {visibleChips.map((preset) => {
              const isActive =
                effective.modelPresetId?.toLowerCase() === preset.id.toLowerCase();
              const isPinned = pinnedIdSet.has(preset.id.toLowerCase());
              const isPresetLocked = provenance.modelPresetId.locked;
              const chipClass = `wb-preset-chip${isActive ? ' wb-preset-chip--active' : ''}${isActive && isPresetLocked ? ' wb-preset-chip--locked' : ''}`;

              const selectButton = (
                <button
                  type="button"
                  className="wb-preset-chip__select"
                  disabled={disabled || applying || isPresetLocked}
                  aria-pressed={isActive}
                  data-testid={`preset-chip-select-${preset.id}`}
                  onClick={() => void handleSelectPreset(preset)}
                >
                  {isActive && isPresetLocked ? (
                    <LockOutlined aria-hidden="true" />
                  ) : null}
                  <span className="wb-preset-chip__name">{preset.displayName}</span>
                </button>
              );

              return (
                <span
                  key={preset.id}
                  className={chipClass}
                  data-testid={`preset-chip-${preset.id}`}
                  data-active={isActive ? 'true' : 'false'}
                >
                  {isPresetLocked ? (
                    <Tooltip title={copy.lockedByProjectTooltip}>{selectButton}</Tooltip>
                  ) : (
                    selectButton
                  )}
                  <button
                    type="button"
                    className={`wb-preset-chip__pin-btn${isPinned ? ' wb-preset-chip__pin-btn--pinned' : ''}`}
                    disabled={disabled || pinningId === preset.id}
                    aria-label={
                      isPinned
                        ? copy.unpinAria(preset.displayName)
                        : copy.pinAria(preset.displayName)
                    }
                    aria-pressed={isPinned}
                    data-testid={`preset-pin-toggle-${preset.id}`}
                    onClick={() => void handleTogglePin(preset)}
                  >
                    {isPinned ? (
                      <PushpinFilled aria-hidden="true" />
                    ) : (
                      <PushpinOutlined aria-hidden="true" />
                    )}
                  </button>
                </span>
              );
            })}

            {presets.length === 0 ? (
              <span style={{ color: 'var(--acf-color-text-secondary)' }}>
                {copy.noPresets}
              </span>
            ) : (
              <Popover
                content={pinManagerContent}
                trigger="click"
                placement="bottomLeft"
                open={pinsOpen}
                onOpenChange={setPinsOpen}
              >
                <Button
                  size="small"
                  type="text"
                  icon={<PlusOutlined />}
                  disabled={disabled}
                  data-testid="preset-pin-menu-btn"
                >
                  {copy.managePinsBtn}
                </Button>
              </Popover>
            )}

            <ProvenanceBadge
              field="modelPresetId"
              entry={provenance.modelPresetId}
              copy={copy}
            />
          </div>
        )}
      </div>

      <div className="wb-persona-bar__right">
        <span className="wb-knobs-summary-code" data-testid="knobs-summary-code">
          {`T ${summaryTemp} · P ${summaryTopP} · ${summaryTokens} · ${summaryEffort}`}
        </span>

        {lockedFieldsCount > 0 ? (
          <Tooltip title={copy.lockedByProjectTooltip}>
            <span
              className="wb-prov-badge wb-prov-badge--project_locked"
              data-testid="knobs-locked-count-badge"
            >
              <LockOutlined aria-hidden="true" />
              <span>{copy.lockedCountBadge(lockedFieldsCount)}</span>
            </span>
          </Tooltip>
        ) : null}

        <Popover
          content={knobsPopoverContent}
          trigger="click"
          placement="bottomRight"
          open={knobsOpen}
          onOpenChange={setKnobsOpen}
        >
          <Button
            size="small"
            icon={<SlidersOutlined />}
            loading={applying}
            disabled={disabled}
            aria-label={copy.knobsAria}
            data-testid="knobs-popover-trigger"
          >
            {copy.knobsBtnLabel}
          </Button>
        </Popover>
      </div>
    </div>
  );
}

export default WorkbenchPersonaAndKnobsBar;
