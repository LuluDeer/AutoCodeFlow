/* ALLOW: Wave 42 DESK-3 设置页本地文件夹同步到知识库面板：目录选择/同步状态/操作集中在 KbSyncSection，函数 350 行；拆分属独立重构任务。 */
/**
 * Wave 42 DESK-3 — 设置页「本地文件夹同步到知识库」面板。
 *
 * 能力：
 *  - 选择知识库目录名 + 可见范围（仅自己可见 private / 团队可见 authenticated）
 *    → 调 `pickAndAddKbSyncFolder` 弹系统目录选择器并新增监听规则；
 *  - 规则列表展示：本地文件夹路径、知识库目录、可见范围、暂停状态、
 *    已同步 / 待同步 / 异常计数与最近同步时间、最近错误；
 *  - 每条规则支持：暂停 / 恢复、立即同步、移除（两步确认）。
 *
 * 独立可编译：仅依赖 renderer/kb-sync-api.ts 的类型化 IPC 包装与 ui 设计系统原语，
 * 不依赖 electron-api.d.ts / preload 是否已接线；桥缺失时显示升级提示，不炸树。
 * 文案 zh / en 成对内置（不新增独立 texts 文件，保持切片文件边界）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  FolderOpen,
  Pause,
  Play,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Badge, Button, Input, NativeSelect, Spinner, StatusDot } from '../../ui';
import { resolveRendererLocale, type RendererLocale } from '../../i18n';
import {
  KbSyncBridgeError,
  hasKbSyncBridge,
  listKbSyncRules,
  pickAndAddKbSyncFolder,
  removeKbSyncRule,
  subscribeKbSyncStatusChanged,
  syncKbRuleNow,
  toggleKbSyncPause,
  type KbSyncRuleStatus,
  type KbSyncStatusSnapshot,
  type KbSyncVisibility,
} from '../../kb-sync-api';
import { SettingsGroup } from './SettingsPrimitives';

const ZH = {
  groupTitle: '本地文件夹同步到知识库',
  groupDescription:
    '监听本机文本文件夹，变更自动同步到企业知识库（需已登录中台；支持 .md .txt .json .yaml .yml .csv .rst）',
  bridgeMissing: '当前客户端版本不支持本地文件夹同步，请更新客户端后重试',
  loading: '正在读取同步规则…',
  loadFailed: '读取同步规则失败：{0}',
  actionFailed: '操作失败：{0}',
  retry: '重试',
  addFolderLabel: '知识库目录',
  addFolderPlaceholder: '本地同步（留空按文件夹名自动生成）',
  visibilityLabel: '可见范围',
  visibilityPrivate: '仅自己可见',
  visibilityTeam: '团队可见',
  pickAndAdd: '选择本地文件夹并添加',
  picking: '选择中…',
  empty: '还没有同步的文件夹。选择一个本地文件夹，即可把其中的文本文件自动同步到知识库。',
  pausedBadge: '已暂停',
  visibilityPrivateBadge: '私有',
  visibilityTeamBadge: '团队可见',
  syncedLabel: '已同步',
  pendingLabel: '待同步',
  errorLabel: '异常',
  lastSyncLabel: '最近同步：{0}',
  neverSynced: '尚未同步',
  lastErrorLabel: '最近错误：{0}',
  pause: '暂停',
  resume: '恢复',
  syncNow: '立即同步',
  syncing: '同步中…',
  remove: '移除',
  confirmRemove: '确认移除',
  cancelRemove: '取消',
  hint: '自动跳过符号链接、.git / node_modules / .venv、.env* / *secret* / *credential*、*.pem / *.key、二进制与超过 512KB 的文件；单条规则最多 200 个文件。移除规则不会删除知识库中已同步的文档。',
} as const;

type KbSyncTextKey = keyof typeof ZH;

const EN: Record<KbSyncTextKey, string> = {
  groupTitle: 'Sync local folders to knowledge base',
  groupDescription:
    'Watch a local text folder and auto-sync changes to the enterprise knowledge base (requires control-plane sign-in; supports .md .txt .json .yaml .yml .csv .rst)',
  bridgeMissing: 'This client version does not support local folder sync. Update the client and try again',
  loading: 'Loading sync rules…',
  loadFailed: 'Failed to load sync rules: {0}',
  actionFailed: 'Action failed: {0}',
  retry: 'Retry',
  addFolderLabel: 'Knowledge base folder',
  addFolderPlaceholder: 'Local sync (auto-named from the folder when empty)',
  visibilityLabel: 'Visibility',
  visibilityPrivate: 'Private (only me)',
  visibilityTeam: 'Team',
  pickAndAdd: 'Choose local folder and add',
  picking: 'Choosing…',
  empty: 'No folders are being synced yet. Choose a local folder to start syncing its text files to the knowledge base.',
  pausedBadge: 'Paused',
  visibilityPrivateBadge: 'Private',
  visibilityTeamBadge: 'Team',
  syncedLabel: 'Synced',
  pendingLabel: 'Pending',
  errorLabel: 'Errors',
  lastSyncLabel: 'Last sync: {0}',
  neverSynced: 'Never synced',
  lastErrorLabel: 'Last error: {0}',
  pause: 'Pause',
  resume: 'Resume',
  syncNow: 'Sync now',
  syncing: 'Syncing…',
  remove: 'Remove',
  confirmRemove: 'Confirm remove',
  cancelRemove: 'Cancel',
  hint: 'Symlinks, .git / node_modules / .venv, .env* / *secret* / *credential*, *.pem / *.key, binaries, and files over 512KB are skipped automatically; up to 200 files per rule. Removing a rule does not delete documents already synced to the knowledge base.',
};

function makeT(
  locale: RendererLocale,
): (key: KbSyncTextKey, ...args: Array<string | number>) => string {
  const table = locale === 'zh' ? ZH : EN;
  return (key, ...args) =>
    String(table[key]).replace(/\{(\d+)\}/g, (match, rawIndex: string) => {
      const index = Number(rawIndex);
      return Number.isInteger(index) && index >= 0 && index < args.length
        ? String(args[index])
        : match;
    });
}

function formatSyncTime(iso: string, locale: RendererLocale): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return iso;
  }
}

export default function KbSyncSection({ locale }: { locale?: RendererLocale } = {}) {
  const resolvedLocale =
    locale ??
    resolveRendererLocale(() =>
      typeof navigator !== 'undefined' ? navigator.language : 'en',
    );
  const t = useMemo(() => makeT(resolvedLocale), [resolvedLocale]);
  const bridgeReady = useMemo(() => hasKbSyncBridge(), []);

  const [snapshot, setSnapshot] = useState<KbSyncStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(bridgeReady);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [kbFolder, setKbFolder] = useState('');
  const [visibility, setVisibility] = useState<KbSyncVisibility>('private');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const aliveRef = useRef(true);

  const describeError = useCallback(
    (err: unknown): string => {
      if (err instanceof KbSyncBridgeError) {
        if (err.code === 'bridge_missing') return t('bridgeMissing');
        return err.message || 'error';
      }
      if (err instanceof Error && err.message.trim()) return err.message.trim();
      return 'error';
    },
    [t],
  );

  const refresh = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const next = await listKbSyncRules();
      if (aliveRef.current) setSnapshot(next);
    } catch (err) {
      if (aliveRef.current) setLoadError(t('loadFailed', describeError(err)));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, [describeError, t]);

  useEffect(() => {
    aliveRef.current = true;
    if (!bridgeReady) {
      setLoading(false);
      return () => {
        aliveRef.current = false;
      };
    }
    void refresh();
    const unsubscribe = subscribeKbSyncStatusChanged((next) => {
      if (!aliveRef.current) return;
      setSnapshot(next);
      setLoadError(null);
    });
    return () => {
      aliveRef.current = false;
      unsubscribe();
    };
  }, [bridgeReady, refresh]);

  const runAction = useCallback(
    async (key: string, action: () => Promise<KbSyncStatusSnapshot>): Promise<void> => {
      setActionError(null);
      setBusyKey(key);
      try {
        const next = await action();
        if (aliveRef.current) setSnapshot(next);
      } catch (err) {
        if (aliveRef.current) setActionError(t('actionFailed', describeError(err)));
      } finally {
        if (aliveRef.current) setBusyKey(null);
      }
    },
    [describeError, t],
  );

  const onAdd = useCallback(() => {
    if (busyKey) return;
    void runAction('add', () => pickAndAddKbSyncFolder({ kbFolder, visibility }));
  }, [busyKey, kbFolder, runAction, visibility]);

  const onTogglePause = useCallback(
    (rule: KbSyncRuleStatus) => {
      if (busyKey) return;
      void runAction(`pause:${rule.id}`, () => toggleKbSyncPause(rule.id, !rule.paused));
    },
    [busyKey, runAction],
  );

  const onSyncNow = useCallback(
    (rule: KbSyncRuleStatus) => {
      if (busyKey) return;
      void runAction(`sync:${rule.id}`, () => syncKbRuleNow(rule.id));
    },
    [busyKey, runAction],
  );

  const onRemove = useCallback(
    (rule: KbSyncRuleStatus) => {
      if (busyKey) return;
      if (confirmRemoveId !== rule.id) {
        setConfirmRemoveId(rule.id);
        return;
      }
      setConfirmRemoveId(null);
      void runAction(`remove:${rule.id}`, () => removeKbSyncRule(rule.id));
    },
    [busyKey, confirmRemoveId, runAction],
  );

  return (
    <SettingsGroup
      title={t('groupTitle')}
      description={t('groupDescription')}
      testId="settings-kb-sync"
    >
      {!bridgeReady && (
        <div role="alert" className="flex items-start gap-2 px-4 py-3.5 text-ui-sm text-fg-muted">
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          <span>{t('bridgeMissing')}</span>
        </div>
      )}

      <div className="flex flex-col gap-3 px-4 py-3.5">
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 basis-52">
            <span className="mb-1 block text-ui-xs font-medium text-fg-muted">
              {t('addFolderLabel')}
            </span>
            <Input
              value={kbFolder}
              onChange={(event) => setKbFolder(event.target.value)}
              placeholder={t('addFolderPlaceholder')}
              maxLength={500}
              disabled={!bridgeReady || busyKey !== null}
              aria-label={t('addFolderLabel')}
            />
          </label>
          <label className="shrink-0">
            <span className="mb-1 block text-ui-xs font-medium text-fg-muted">
              {t('visibilityLabel')}
            </span>
            <NativeSelect
              value={visibility}
              onChange={(event) =>
                setVisibility(event.target.value === 'authenticated' ? 'authenticated' : 'private')
              }
              disabled={!bridgeReady || busyKey !== null}
              aria-label={t('visibilityLabel')}
            >
              <option value="private">{t('visibilityPrivate')}</option>
              <option value="authenticated">{t('visibilityTeam')}</option>
            </NativeSelect>
          </label>
          <Button
            variant="primary"
            size="md"
            onClick={onAdd}
            disabled={!bridgeReady || busyKey !== null}
            loading={busyKey === 'add'}
          >
            {busyKey !== 'add' && <FolderOpen aria-hidden="true" />}
            <span>{busyKey === 'add' ? t('picking') : t('pickAndAdd')}</span>
          </Button>
        </div>
        <p className="text-ui-xs leading-relaxed text-fg-subtle">{t('hint')}</p>
      </div>

      {bridgeReady && loading && (
        <div role="status" className="flex items-center gap-2 px-4 py-3.5 text-ui-sm text-fg-muted">
          <Spinner size="sm" />
          <span>{t('loading')}</span>
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 px-4 py-3.5 text-ui-sm text-danger"
        >
          <span className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{loadError}</span>
          </span>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => {
              setLoading(true);
              void refresh();
            }}
          >
            {t('retry')}
          </Button>
        </div>
      )}

      {actionError && (
        <div role="alert" className="flex items-start gap-2 px-4 py-3.5 text-ui-sm text-danger">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="break-all">{actionError}</span>
        </div>
      )}

      {bridgeReady && snapshot && snapshot.rules.length === 0 && !loading && !loadError && (
        <div className="px-4 py-6 text-center text-ui-sm text-fg-muted">{t('empty')}</div>
      )}

      {snapshot?.rules.map((rule) => {
        const pausedBusy = busyKey === `pause:${rule.id}`;
        const syncBusy = busyKey === `sync:${rule.id}`;
        const removeBusy = busyKey === `remove:${rule.id}`;
        const confirming = confirmRemoveId === rule.id;
        const lastSync = rule.lastSyncAt
          ? formatSyncTime(rule.lastSyncAt, resolvedLocale)
          : '';
        return (
          <div
            key={rule.id}
            className="px-4 py-3.5"
            data-testid={`kb-sync-rule-${rule.id}`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <FolderOpen className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
                  <span
                    className="truncate text-ui-sm font-medium text-fg-primary"
                    title={rule.folderPath}
                  >
                    {rule.folderPath}
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <Badge tone="neutral" size="sm">
                    {rule.kbFolder || '—'}
                  </Badge>
                  <Badge
                    tone={rule.visibility === 'authenticated' ? 'info' : 'neutral'}
                    size="sm"
                  >
                    {rule.visibility === 'authenticated'
                      ? t('visibilityTeamBadge')
                      : t('visibilityPrivateBadge')}
                  </Badge>
                  {rule.paused && (
                    <Badge tone="warning" size="sm">
                      <Pause className="size-3" aria-hidden="true" />
                      <span>{t('pausedBadge')}</span>
                    </Badge>
                  )}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-ui-xs text-fg-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <StatusDot tone="success" />
                    <span>
                      {t('syncedLabel')} {rule.syncedCount}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <StatusDot tone={rule.pendingCount > 0 ? 'info' : 'neutral'} />
                    <span>
                      {t('pendingLabel')} {rule.pendingCount}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <StatusDot tone={rule.errorCount > 0 ? 'danger' : 'neutral'} />
                    <span>
                      {t('errorLabel')} {rule.errorCount}
                    </span>
                  </span>
                  <span>
                    {rule.lastSyncAt ? t('lastSyncLabel', lastSync) : t('neverSynced')}
                  </span>
                </div>
                {rule.lastError && (
                  <div className="mt-2 flex items-start gap-1.5 text-ui-xs text-danger" role="alert">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span className="break-all">{t('lastErrorLabel', rule.lastError)}</span>
                  </div>
                )}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onTogglePause(rule)}
                  loading={pausedBusy}
                  disabled={busyKey !== null && !pausedBusy}
                >
                  {pausedBusy ? null : rule.paused ? (
                    <Play aria-hidden="true" />
                  ) : (
                    <Pause aria-hidden="true" />
                  )}
                  <span>{rule.paused ? t('resume') : t('pause')}</span>
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onSyncNow(rule)}
                  loading={syncBusy}
                  disabled={busyKey !== null && !syncBusy}
                >
                  {syncBusy ? null : <RefreshCw aria-hidden="true" />}
                  <span>{syncBusy ? t('syncing') : t('syncNow')}</span>
                </Button>
                {confirming ? (
                  <>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => onRemove(rule)}
                      loading={removeBusy}
                      disabled={busyKey !== null && !removeBusy}
                    >
                      {removeBusy ? null : <Trash2 aria-hidden="true" />}
                      <span>{t('confirmRemove')}</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmRemoveId(null)}
                      disabled={removeBusy}
                    >
                      {t('cancelRemove')}
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onRemove(rule)}
                    disabled={busyKey !== null}
                  >
                    <Trash2 aria-hidden="true" />
                    <span>{t('remove')}</span>
                  </Button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </SettingsGroup>
  );
}