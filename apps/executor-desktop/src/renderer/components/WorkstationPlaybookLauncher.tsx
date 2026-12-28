// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 937 > 900、WorkstationPlaybookLauncher@L212 函数体 802 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileCheck2,
  Play,
  Plus,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Sun,
  Trash2,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  NativeSelect,
  SectionHeader,
  Separator,
  StatusDot,
  cn,
  type StatusTone,
} from '../ui';
import { prefersReducedMotion } from '../utils/scroll-reduced';
import {
  MAX_CUSTOM_PLAYBOOKS,
  MAX_PLAYBOOK_STEPS,
  PLAYBOOK_CATEGORY_LABELS,
  PLAYBOOK_TARGET_LABELS,
  createCustomPlaybook,
  createInitialPlaybookRunState,
  deleteCustomPlaybook,
  executePlaybookRun,
  listAllPlaybooks,
  loadCustomPlaybooks,
  saveCustomPlaybooks,
  type CustomPlaybookStepInput,
  type PlaybookCategory,
  type PlaybookRunOverallStatus,
  type PlaybookRunState,
  type PlaybookStepRunner,
  type PlaybookStepStatus,
  type PlaybookStepTarget,
  type StorageLike,
  type WorkstationPlaybook,
} from '../utils/workstation-playbooks';

export interface WorkstationPlaybookLauncherProps {
  /** 可选步进执行桥接回调：无缝对接桌面端本地 IPC 或中台 / 数字员工 API */
  onRunStep?: PlaybookStepRunner;
  /** 剧本运行结束（完成 / 失败 / 中止）时的可选回调 */
  onRunComplete?: (runState: PlaybookRunState, playbook: WorkstationPlaybook) => void;
  /** 可选自定义存储实现（默认使用受保护的 window.localStorage） */
  storage?: StorageLike | null;
  /** 初始默认展开的剧本 ID */
  defaultSelectedPlaybookId?: string;
  /** 区块标题与说明覆写 */
  title?: string;
  description?: string;
  /** 未提供 onRunStep 时的默认离线演示每步延迟（ms），reduced-motion 下自动降为 0 */
  defaultStepDelayMs?: number;
  className?: string;
}

interface DraftStepRow {
  uid: string;
  label: string;
  target: PlaybookStepTarget;
  actionKey: string;
}

const STEP_STATUS_LABEL: Readonly<Record<PlaybookStepStatus, string>> = {
  pending: '待执行',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  aborted: '已中止',
};

const STEP_STATUS_TONE: Readonly<Record<PlaybookStepStatus, StatusTone>> = {
  pending: 'neutral',
  running: 'info',
  succeeded: 'success',
  failed: 'danger',
  aborted: 'warning',
};

const RUN_STATUS_LABEL: Readonly<Record<PlaybookRunOverallStatus, string>> = {
  idle: '待启动',
  running: '执行中',
  succeeded: '全部完成',
  failed: '执行失败',
  aborted: '已中止',
};

const RUN_STATUS_TONE: Readonly<Record<PlaybookRunOverallStatus, StatusTone>> = {
  idle: 'neutral',
  running: 'info',
  succeeded: 'success',
  failed: 'danger',
  aborted: 'warning',
};

const CATEGORY_OPTIONS: readonly PlaybookCategory[] = [
  'custom',
  'oncall',
  'release',
  'incident',
  'handover',
];

const TARGET_OPTIONS: readonly PlaybookStepTarget[] = [
  'local-executor',
  'cloud-employee',
  'ops-briefing',
  'approval-queue',
  'sop-gate',
  'kill-switch',
  'handover-digest',
];

function CategoryIcon({ category, className }: { category: PlaybookCategory; className?: string }) {
  switch (category) {
    case 'oncall':
      return <Sun className={className} aria-hidden="true" />;
    case 'release':
      return <ShieldCheck className={className} aria-hidden="true" />;
    case 'incident':
      return <ShieldAlert className={className} aria-hidden="true" />;
    case 'handover':
      return <FileCheck2 className={className} aria-hidden="true" />;
    default:
      return <Wrench className={className} aria-hidden="true" />;
  }
}

function categoryIconSurface(category: PlaybookCategory): string {
  switch (category) {
    case 'oncall':
      return 'bg-info-soft text-info';
    case 'release':
      return 'bg-success-soft text-success';
    case 'incident':
      return 'bg-danger-soft text-danger';
    case 'handover':
      return 'bg-warning-soft text-warning';
    default:
      return 'bg-accent-soft text-accent';
  }
}

function formatDurationMs(durationMs: number | undefined): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs)) return null;
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  return `${(durationMs / 1000).toFixed(1)}s`;
}

function useReducedMotionPreference(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(mq.matches);
    sync();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', sync);
      return () => mq.removeEventListener('change', sync);
    }
    return undefined;
  }, []);

  return reduced;
}

function createInitialDraftSteps(): DraftStepRow[] {
  return [
    {
      uid: 'draft-step-1',
      label: '',
      target: 'local-executor',
      actionKey: '',
    },
    {
      uid: 'draft-step-2',
      label: '',
      target: 'cloud-employee',
      actionKey: '',
    },
  ];
}

export function WorkstationPlaybookLauncher({
  onRunStep,
  onRunComplete,
  storage,
  defaultSelectedPlaybookId,
  title = '工作站情景自动化剧本',
  description = '将本机执行器体检、云端数字员工与运维简报/门禁巡检编排为一键情景模式',
  defaultStepDelayMs = 160,
  className,
}: WorkstationPlaybookLauncherProps) {
  const reducedMotion = useReducedMotionPreference();
  const [customPlaybooks, setCustomPlaybooks] = useState<WorkstationPlaybook[]>(() =>
    loadCustomPlaybooks(storage),
  );
  const allPlaybooks = useMemo(() => listAllPlaybooks(customPlaybooks), [customPlaybooks]);

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (!defaultSelectedPlaybookId) return null;
    return allPlaybooks.some((p) => p.id === defaultSelectedPlaybookId)
      ? defaultSelectedPlaybookId
      : null;
  });

  const [runStates, setRunStates] = useState<Record<string, PlaybookRunState>>({});
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftCategory, setDraftCategory] = useState<PlaybookCategory>('custom');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftSteps, setDraftSteps] = useState<DraftStepRow[]>(() => createInitialDraftSteps());
  const [formError, setFormError] = useState<string | null>(null);
  const [noticeText, setNoticeText] = useState<string | null>(null);

  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const runSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const controllers = abortControllersRef.current;
    return () => {
      mountedRef.current = false;
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
    };
  }, []);

  const selectedPlaybook = useMemo(
    () => (selectedId ? allPlaybooks.find((p) => p.id === selectedId) ?? null : null),
    [allPlaybooks, selectedId],
  );

  const getRunStateFor = useCallback(
    (playbook: WorkstationPlaybook): PlaybookRunState =>
      runStates[playbook.id] ?? createInitialPlaybookRunState(playbook),
    [runStates],
  );

  const startOrResumePlaybook = useCallback(
    async (
      playbook: WorkstationPlaybook,
      options?: { initialState?: PlaybookRunState; startFromStepId?: string },
    ) => {
      const existingController = abortControllersRef.current.get(playbook.id);
      if (existingController) {
        existingController.abort();
      }

      const controller = new AbortController();
      abortControllersRef.current.set(playbook.id, controller);
      runSeqRef.current += 1;
      const mySeq = runSeqRef.current;

      setSelectedId(playbook.id);
      setNoticeText(null);

      const finalState = await executePlaybookRun({
        playbook,
        initialState: options?.initialState,
        startFromStepId: options?.startFromStepId,
        runStep: onRunStep,
        signal: controller.signal,
        defaultStepDelayMs: reducedMotion ? 0 : defaultStepDelayMs,
        onStateChange: (nextState) => {
          if (!mountedRef.current) return;
          setRunStates((prev) => ({ ...prev, [playbook.id]: nextState }));
        },
      });

      if (abortControllersRef.current.get(playbook.id) === controller) {
        abortControllersRef.current.delete(playbook.id);
      }

      if (mountedRef.current && mySeq > 0) {
        setRunStates((prev) => ({ ...prev, [playbook.id]: finalState }));
        onRunComplete?.(finalState, playbook);
      }
    },
    [defaultStepDelayMs, onRunComplete, onRunStep, reducedMotion],
  );

  const handleAbortPlaybook = useCallback((playbookId: string) => {
    const controller = abortControllersRef.current.get(playbookId);
    if (controller) {
      controller.abort();
    }
  }, []);

  const handleRetryFailedStep = useCallback(
    (playbook: WorkstationPlaybook, stepId?: string) => {
      const current = runStates[playbook.id];
      if (!current || current.status === 'running') return;
      const targetStepId =
        stepId ?? current.steps.find((s) => s.status === 'failed' || s.status === 'aborted')?.stepId;
      if (!targetStepId) {
        void startOrResumePlaybook(playbook);
        return;
      }
      void startOrResumePlaybook(playbook, {
        initialState: current,
        startFromStepId: targetStepId,
      });
    },
    [runStates, startOrResumePlaybook],
  );

  const handleToggleCard = useCallback((playbookId: string) => {
    setSelectedId((prev) => (prev === playbookId ? null : playbookId));
  }, []);

  const handleDeleteCustom = useCallback(
    (playbook: WorkstationPlaybook) => {
      if (playbook.builtin) return;
      const activeController = abortControllersRef.current.get(playbook.id);
      if (activeController) {
        activeController.abort();
        abortControllersRef.current.delete(playbook.id);
      }
      const res = deleteCustomPlaybook(customPlaybooks, playbook.id);
      if (!res.deleted) return;
      const persisted = saveCustomPlaybooks(res.playbooks, storage);
      setCustomPlaybooks(persisted);
      setRunStates((prev) => {
        if (!(playbook.id in prev)) return prev;
        const copy = { ...prev };
        delete copy[playbook.id];
        return copy;
      });
      setSelectedId((prev) => (prev === playbook.id ? null : prev));
      setNoticeText(`已删除自定义剧本「${playbook.title}」`);
    },
    [customPlaybooks, storage],
  );

  const resetCreatorForm = useCallback(() => {
    setDraftTitle('');
    setDraftCategory('custom');
    setDraftDesc('');
    setDraftSteps(createInitialDraftSteps());
    setFormError(null);
  }, []);

  const handleAddDraftStep = useCallback(() => {
    setDraftSteps((prev) => {
      if (prev.length >= MAX_PLAYBOOK_STEPS) return prev;
      return [
        ...prev,
        {
          uid: `draft-step-${Date.now().toString(36)}-${prev.length + 1}`,
          label: '',
          target: 'ops-briefing',
          actionKey: '',
        },
      ];
    });
  }, []);

  const handleRemoveDraftStep = useCallback((uid: string) => {
    setDraftSteps((prev) => (prev.length <= 1 ? prev : prev.filter((row) => row.uid !== uid)));
  }, []);

  const handleUpdateDraftStep = useCallback(
    (uid: string, patch: Partial<Omit<DraftStepRow, 'uid'>>) => {
      setDraftSteps((prev) =>
        prev.map((row) => (row.uid === uid ? { ...row, ...patch } : row)),
      );
    },
    [],
  );

  const handleCreateCustomPlaybook = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const stepInputs: CustomPlaybookStepInput[] = draftSteps
        .map((row) => ({
          label: row.label.trim(),
          target: row.target,
          ...(row.actionKey.trim() ? { actionKey: row.actionKey.trim() } : {}),
        }))
        .filter((step) => step.label.length > 0);

      const res = createCustomPlaybook(
        customPlaybooks,
        {
          title: draftTitle,
          description: draftDesc,
          category: draftCategory,
          steps: stepInputs,
        },
        Date.now(),
      );

      if (!res.created) {
        if (res.error === 'empty-title') {
          setFormError('请输入剧本名称（例如：每日回归巡检）');
        } else if (res.error === 'empty-steps') {
          setFormError('请至少填写 1 个有效的执行步骤名称');
        } else {
          setFormError('剧本 ID 与内置剧本冲突，请调整名称后重试');
        }
        return;
      }

      const persisted = saveCustomPlaybooks(res.playbooks, storage);
      setCustomPlaybooks(persisted);
      setSelectedId(res.created.id);
      setCreatorOpen(false);
      resetCreatorForm();
      setNoticeText(
        res.evictedId
          ? `已保存「${res.created.title}」（已达 ${MAX_CUSTOM_PLAYBOOKS} 条上限，自动清理最旧自定义剧本）`
          : `已保存自定义剧本「${res.created.title}」`,
      );
    },
    [customPlaybooks, draftCategory, draftDesc, draftSteps, draftTitle, resetCreatorForm, storage],
  );

  const selectedRunState = selectedPlaybook ? getRunStateFor(selectedPlaybook) : null;
  const completedStepCount = selectedRunState
    ? selectedRunState.steps.filter((s) => s.status === 'succeeded').length
    : 0;
  const totalStepCount = selectedRunState ? selectedRunState.steps.length : 0;
  const progressPercent =
    totalStepCount > 0 ? Math.round((completedStepCount / totalStepCount) * 100) : 0;
  const firstRetryableStep = selectedRunState
    ? selectedRunState.steps.find((s) => s.status === 'failed' || s.status === 'aborted') ?? null
    : null;

  const progressBarToneClass =
    selectedRunState?.status === 'failed'
      ? 'bg-danger'
      : selectedRunState?.status === 'aborted'
        ? 'bg-warning'
        : selectedRunState?.status === 'succeeded'
          ? 'bg-success'
          : 'bg-accent';

  return (
    <section
      data-slot="workstation-playbook-launcher"
      aria-label={title}
      className={cn('flex flex-col gap-3 text-fg-primary', className)}
    >
      <SectionHeader
        title={
          <span className="inline-flex items-center gap-2">
            <span>{title}</span>
            <Badge tone="neutral" size="sm" className="tabular-nums">
              {allPlaybooks.length - customPlaybooks.length} 内置
              {customPlaybooks.length > 0 ? ` · ${customPlaybooks.length} 自定义` : ''}
            </Badge>
          </span>
        }
        description={description}
        actions={
          <Button
            variant={creatorOpen ? 'subtle' : 'secondary'}
            size="sm"
            onClick={() => {
              setCreatorOpen((open) => !open);
              setFormError(null);
            }}
            aria-expanded={creatorOpen}
          >
            {creatorOpen ? <X className="size-3.5" aria-hidden="true" /> : <Plus className="size-3.5" aria-hidden="true" />}
            <span>{creatorOpen ? '关闭编辑' : '新建剧本'}</span>
          </Button>
        }
      />

      {noticeText && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-2 rounded-control border border-border-subtle bg-subtle px-3 py-1.5 text-xs text-fg-secondary"
        >
          <span className="truncate">{noticeText}</span>
          <button
            type="button"
            onClick={() => setNoticeText(null)}
            aria-label="关闭提示"
            className="rounded-sm p-0.5 text-fg-muted transition-colors duration-fast ease-standard hover:bg-muted hover:text-fg-primary motion-reduce:transition-none"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {creatorOpen && (
        <Card className="bg-card p-3.5">
          <form onSubmit={handleCreateCustomPlaybook} className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-semibold text-fg-primary">新建本地工程情景剧本</div>
              <span className="text-xs text-fg-muted tabular-nums">
                自定义配额 {customPlaybooks.length} / {MAX_CUSTOM_PLAYBOOKS}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <Field label="剧本名称" htmlFor="wp-draft-title" required className="sm:col-span-2">
                <Input
                  id="wp-draft-title"
                  inputSize="sm"
                  maxLength={48}
                  placeholder="例如：灰度发布前巡检"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                />
              </Field>
              <Field label="情景分类" htmlFor="wp-draft-category">
                <NativeSelect
                  id="wp-draft-category"
                  selectSize="sm"
                  value={draftCategory}
                  onChange={(e) => setDraftCategory(e.target.value as PlaybookCategory)}
                >
                  {CATEGORY_OPTIONS.map((cat) => (
                    <option key={cat} value={cat}>
                      {PLAYBOOK_CATEGORY_LABELS[cat]}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            </div>

            <Field label="场景说明（可选）" htmlFor="wp-draft-desc">
              <Input
                id="wp-draft-desc"
                inputSize="sm"
                maxLength={180}
                placeholder="描述该情景模式串联的检查目标与产出"
                value={draftDesc}
                onChange={(e) => setDraftDesc(e.target.value)}
              />
            </Field>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-fg-primary">
                  编排步骤（1–{MAX_PLAYBOOK_STEPS} 步）
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={handleAddDraftStep}
                  disabled={draftSteps.length >= MAX_PLAYBOOK_STEPS}
                >
                  <Plus className="size-3" aria-hidden="true" />
                  <span>添加步骤</span>
                </Button>
              </div>

              <div className="flex flex-col gap-1.5">
                {draftSteps.map((row, idx) => (
                  <div
                    key={row.uid}
                    className="grid grid-cols-1 gap-1.5 rounded-control border border-border-subtle bg-surface p-2 sm:grid-cols-12 sm:items-center"
                  >
                    <span className="font-mono text-xs text-fg-muted tabular-nums sm:col-span-1">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <Input
                      inputSize="sm"
                      maxLength={48}
                      aria-label={`步骤 ${idx + 1} 名称`}
                      placeholder="步骤名称，如：检查本地节点端口"
                      value={row.label}
                      onChange={(e) => handleUpdateDraftStep(row.uid, { label: e.target.value })}
                      className="sm:col-span-4"
                    />
                    <NativeSelect
                      selectSize="sm"
                      aria-label={`步骤 ${idx + 1} 执行域`}
                      value={row.target}
                      onChange={(e) =>
                        handleUpdateDraftStep(row.uid, {
                          target: e.target.value as PlaybookStepTarget,
                        })
                      }
                      className="sm:col-span-3"
                    >
                      {TARGET_OPTIONS.map((t) => (
                        <option key={t} value={t}>
                          {PLAYBOOK_TARGET_LABELS[t]}
                        </option>
                      ))}
                    </NativeSelect>
                    <Input
                      inputSize="sm"
                      maxLength={80}
                      aria-label={`步骤 ${idx + 1} 动作键`}
                      placeholder="可选 actionKey"
                      value={row.actionKey}
                      onChange={(e) => handleUpdateDraftStep(row.uid, { actionKey: e.target.value })}
                      className="font-mono sm:col-span-3"
                    />
                    <div className="flex justify-end sm:col-span-1">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`移除步骤 ${idx + 1}`}
                        disabled={draftSteps.length <= 1}
                        onClick={() => handleRemoveDraftStep(row.uid)}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {formError && (
              <p role="alert" className="rounded-sm bg-danger-soft px-2.5 py-1.5 text-xs text-danger">
                {formError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setCreatorOpen(false);
                  resetCreatorForm();
                }}
              >
                取消
              </Button>
              <Button type="submit" variant="primary" size="sm">
                保存剧本
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* 紧凑情景卡片网格 */}
      <div
        data-slot="playbook-card-grid"
        className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
      >
        {allPlaybooks.map((playbook) => {
          const runState = getRunStateFor(playbook);
          const isSelected = selectedId === playbook.id;
          const isRunning = runState.status === 'running';
          const succeededCount = runState.steps.filter((s) => s.status === 'succeeded').length;
          const panelId = `wp-trace-${playbook.id}`;

          return (
            <Card
              key={playbook.id}
              data-slot="playbook-card"
              data-playbook-id={playbook.id}
              data-selected={isSelected ? 'true' : 'false'}
              className={cn(
                'flex flex-col justify-between gap-2.5 p-3 transition-[border-color,background-color] duration-fast ease-standard motion-reduce:transition-none',
                isSelected
                  ? 'border-border-strong bg-card-selected shadow-xs'
                  : 'border-border-subtle bg-card hover:border-border-default',
              )}
            >
              {/* 语义 button 承载点击展开，避免嵌套 button */}
              <button
                type="button"
                aria-expanded={isSelected}
                aria-controls={panelId}
                onClick={() => handleToggleCard(playbook.id)}
                className="flex w-full flex-col gap-2 text-left rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface cursor-pointer"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={cn(
                        'flex size-8 shrink-0 items-center justify-center rounded-control',
                        categoryIconSurface(playbook.category),
                      )}
                    >
                      <CategoryIcon category={playbook.category} className="size-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-fg-primary">
                          {playbook.title}
                        </span>
                        {!playbook.builtin && (
                          <Badge tone="accent" size="sm">
                            自定义
                          </Badge>
                        )}
                      </div>
                      <p className="truncate text-xs text-fg-muted">{playbook.subtitle}</p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {runState.status !== 'idle' ? (
                      <Badge
                        tone={RUN_STATUS_TONE[runState.status]}
                        size="sm"
                        className="gap-1.5"
                      >
                        <StatusDot
                          tone={RUN_STATUS_TONE[runState.status]}
                          pulse={isRunning && !reducedMotion}
                        />
                        <span>{RUN_STATUS_LABEL[runState.status]}</span>
                      </Badge>
                    ) : (
                      <Badge tone="neutral" size="sm" className="tabular-nums">
                        {playbook.steps.length} 步
                      </Badge>
                    )}
                    {isSelected ? (
                      <ChevronUp className="size-3.5 text-fg-muted" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="size-3.5 text-fg-muted" aria-hidden="true" />
                    )}
                  </div>
                </div>

                <p className="text-xs leading-relaxed text-fg-secondary line-clamp-2">
                  {playbook.description}
                </p>

                <div className="flex flex-wrap items-center gap-1.5">
                  {playbook.tags.map((tag) => (
                    <Badge key={tag} tone="neutral" size="sm">
                      {tag}
                    </Badge>
                  ))}
                  <span className="ml-auto inline-flex items-center gap-1 text-xs text-fg-subtle tabular-nums">
                    <Clock className="size-3" aria-hidden="true" />
                    <span>{playbook.estimatedDuration}</span>
                  </span>
                </div>
              </button>

              <Separator />

              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-fg-muted tabular-nums">
                  {runState.status === 'idle'
                    ? '点击展开步进轨迹'
                    : `进度 ${succeededCount}/${runState.steps.length}`}
                </span>

                <div className="flex items-center gap-1.5">
                  {!playbook.builtin && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`删除剧本 ${playbook.title}`}
                      onClick={() => handleDeleteCustom(playbook)}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </Button>
                  )}

                  {isRunning ? (
                    <Button
                      variant="danger-subtle"
                      size="xs"
                      onClick={() => handleAbortPlaybook(playbook.id)}
                    >
                      <Square className="size-3" aria-hidden="true" />
                      <span>中止</span>
                    </Button>
                  ) : (
                    <Button
                      variant="primary"
                      size="xs"
                      onClick={() => void startOrResumePlaybook(playbook)}
                    >
                      <Play className="size-3" aria-hidden="true" />
                      <span>{runState.status === 'idle' ? '一键启动' : '重新启动'}</span>
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      {/* 点击卡片即时展开的步进执行轨迹面板 */}
      {selectedPlaybook && selectedRunState && (
        <Card
          id={`wp-trace-${selectedPlaybook.id}`}
          data-slot="playbook-trace-panel"
          data-run-status={selectedRunState.status}
          elevated
          className="flex flex-col gap-3 bg-surface p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <StatusDot
                tone={RUN_STATUS_TONE[selectedRunState.status]}
                pulse={selectedRunState.status === 'running' && !reducedMotion}
                className="h-2.5 w-2.5"
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="truncate text-sm font-semibold text-fg-primary">
                    {selectedPlaybook.title} · 执行轨迹
                  </h3>
                  <Badge tone={RUN_STATUS_TONE[selectedRunState.status]} size="sm">
                    {RUN_STATUS_LABEL[selectedRunState.status]}
                  </Badge>
                  <span className="text-xs text-fg-muted tabular-nums">
                    已完成 {completedStepCount} / {totalStepCount} 步
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-fg-muted">{selectedPlaybook.description}</p>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {selectedRunState.status === 'running' ? (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => handleAbortPlaybook(selectedPlaybook.id)}
                >
                  <Square className="size-3.5" aria-hidden="true" />
                  <span>一键中止</span>
                </Button>
              ) : (
                <>
                  {firstRetryableStep && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() =>
                        handleRetryFailedStep(selectedPlaybook, firstRetryableStep.stepId)
                      }
                    >
                      <RotateCw className="size-3.5" aria-hidden="true" />
                      <span>重试失败步</span>
                    </Button>
                  )}
                  <Button
                    variant={firstRetryableStep ? 'secondary' : 'primary'}
                    size="sm"
                    onClick={() => void startOrResumePlaybook(selectedPlaybook)}
                  >
                    <Play className="size-3.5" aria-hidden="true" />
                    <span>{selectedRunState.status === 'idle' ? '启动剧本' : '全部重跑'}</span>
                  </Button>
                </>
              )}

              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="收起执行轨迹"
                onClick={() => setSelectedId(null)}
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>

          {/* 进度条（仅过渡 width 属性 + reduced-motion 退化） */}
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent}
            aria-label={`${selectedPlaybook.title} 执行进度`}
            className="h-1.5 w-full overflow-hidden rounded-full bg-subtle"
          >
            <div
              className={cn(
                'h-full rounded-full transition-[width] duration-base ease-standard motion-reduce:transition-none',
                progressBarToneClass,
              )}
              style={{ width: `${progressPercent}%` }}
            />
          </div>

          <ol
            aria-live="polite"
            className="flex flex-col gap-2"
          >
            {selectedRunState.steps.map((stepRun, idx) => {
              const stepDef = selectedPlaybook.steps[idx];
              const tone = STEP_STATUS_TONE[stepRun.status];
              const durationText = formatDurationMs(stepRun.durationMs);
              const isStepRunning = stepRun.status === 'running';
              const isStepFailed = stepRun.status === 'failed';
              const isStepAborted = stepRun.status === 'aborted';
              const isStepSucceeded = stepRun.status === 'succeeded';

              return (
                <li
                  key={stepRun.stepId}
                  data-slot="playbook-step-row"
                  data-step-id={stepRun.stepId}
                  data-step-status={stepRun.status}
                  className={cn(
                    'flex flex-col gap-1.5 rounded-control border px-3 py-2.5 transition-colors duration-fast ease-standard motion-reduce:transition-none',
                    isStepRunning
                      ? 'border-info bg-surface'
                      : isStepFailed
                        ? 'border-danger bg-surface'
                        : 'border-border-subtle bg-card',
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <StatusDot tone={tone} pulse={isStepRunning && !reducedMotion} />
                      <span className="font-mono text-xs text-fg-subtle tabular-nums">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span className="truncate text-sm font-medium text-fg-primary">
                        {stepRun.label}
                      </span>
                      <Badge tone="neutral" size="sm">
                        {PLAYBOOK_TARGET_LABELS[stepRun.target]}
                      </Badge>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {stepRun.attempt > 1 && (
                        <Badge tone="neutral" size="sm" className="tabular-nums">
                          第 {stepRun.attempt} 次
                        </Badge>
                      )}
                      {durationText && (
                        <span className="font-mono text-xs text-fg-subtle tabular-nums">
                          {durationText}
                        </span>
                      )}
                      <Badge tone={tone} size="sm" className="gap-1">
                        {isStepSucceeded && <CheckCircle2 className="size-3" aria-hidden="true" />}
                        {isStepFailed && <XCircle className="size-3" aria-hidden="true" />}
                        {isStepAborted && <Ban className="size-3" aria-hidden="true" />}
                        <span>{STEP_STATUS_LABEL[stepRun.status]}</span>
                      </Badge>

                      {(isStepFailed || isStepAborted) && selectedRunState.status !== 'running' && (
                        <Button
                          variant="secondary"
                          size="xs"
                          onClick={() => handleRetryFailedStep(selectedPlaybook, stepRun.stepId)}
                        >
                          <RotateCw className="size-3" aria-hidden="true" />
                          <span>重试此步</span>
                        </Button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pl-4 text-xs text-fg-muted">
                    <span className="min-w-0 break-words">
                      {stepDef?.description ?? stepRun.label}
                    </span>
                    <code className="shrink-0 rounded-sm bg-subtle px-1.5 py-0.5 font-mono text-xs text-fg-subtle">
                      {stepRun.actionKey}
                    </code>
                  </div>

                  {stepRun.summary && (
                    <div
                      data-slot="playbook-step-summary"
                      className="ml-4 rounded-sm border border-border-subtle bg-surface px-2.5 py-1.5 text-xs text-fg-secondary"
                    >
                      {stepRun.summary}
                    </div>
                  )}

                  {stepRun.error && (
                    <div
                      role="alert"
                      data-slot="playbook-step-error"
                      className="ml-4 rounded-sm bg-danger-soft px-2.5 py-1.5 text-xs text-danger"
                    >
                      {stepRun.error}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </Card>
      )}
    </section>
  );
}

export default WorkstationPlaybookLauncher;
