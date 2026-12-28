/**
 * 指令片段不可变版本历史 / 行级 Diff / 一键回滚抽屉。
 *
 * - 展示后端 `GET /api/prompt-snippets/:id/versions` 的不可变快照列表（版本号倒序）；
 * - 选中版本后调用 `GET /api/prompt-snippets/:id/versions/:version/diff` 展示带行号与颜色标记的逐行 Diff；
 * - 支持切换对比基线（上一版本 / 当前生效版 / 指定历史版本）；
 * - 属主或管理员可带可选说明执行一键 `POST /restore` 回滚（带 Popconfirm 二次确认）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Popconfirm,
  Select,
  Spin,
  Tag,
  Tooltip,
} from 'antd';
import {
  HistoryOutlined,
  ReloadOutlined,
  RollbackOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  promptSnippetsApi,
  type PromptSnippet,
  type PromptSnippetVersion,
  type PromptSnippetVersionDiffResponse,
  type RestorePromptSnippetVersionResponse,
} from '../../../api/promptSnippets';
import { getErrMsg } from '../../../utils/error';
import { formatDateTime } from '../../../utils/timeFormat';
import { message } from '../../../utils/toast';
import {
  getPromptLibraryTexts,
  type PromptLibraryTexts,
} from './prompt-library-texts';
import { SNIPPET_COMMIT_MESSAGE_MAX } from './snippet-template';

export interface SnippetVersionHistoryDrawerProps {
  snippet: PromptSnippet | null;
  open: boolean;
  canRestore: boolean;
  onClose: () => void;
  onRestored: (restored: RestorePromptSnippetVersionResponse) => void;
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; name?: unknown };
  return (
    rec.code === 'ERR_CANCELED' ||
    rec.name === 'CanceledError' ||
    rec.name === 'AbortError'
  );
}

function formatVersionTime(iso: string): string {
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso;
    return formatDateTime(dt);
  } catch {
    return iso;
  }
}

interface VersionDiffPanelProps {
  versions: readonly PromptSnippetVersion[];
  latestVersion: number | null;
  selectedVersion: number | null;
  compareTo: string;
  diff: PromptSnippetVersionDiffResponse | null;
  diffLoading: boolean;
  diffError: string | null;
  canRestore: boolean;
  restoring: boolean;
  restoreNote: string;
  texts: PromptLibraryTexts;
  cancelLabel: string;
  onCompareChange: (nextCompare: string) => void;
  onRetryDiff: () => void;
  onRestoreNoteChange: (val: string) => void;
  onConfirmRestore: () => void;
}

function VersionDiffPanel({
  versions,
  latestVersion,
  selectedVersion,
  compareTo,
  diff,
  diffLoading,
  diffError,
  canRestore,
  restoring,
  restoreNote,
  texts,
  cancelLabel,
  onCompareChange,
  onRetryDiff,
  onRestoreNoteChange,
  onConfirmRestore,
}: VersionDiffPanelProps) {
  const compareOptions = useMemo(() => {
    const base = [
      { value: 'previous', label: texts.versionComparePrevious },
      { value: 'current', label: texts.versionCompareCurrent },
    ];
    for (const item of versions) {
      if (item.version === selectedVersion) continue;
      base.push({
        value: String(item.version),
        label: texts.versionCompareSpecific(item.version),
      });
    }
    return base;
  }, [versions, selectedVersion, texts]);

  if (selectedVersion === null) return null;

  const isLatest = latestVersion !== null && selectedVersion === latestVersion;
  const restoreDisabled = !canRestore || isLatest || restoring;
  const restoreDisabledTip = !canRestore
    ? texts.versionRestoreReadOnlyHint
    : isLatest
      ? texts.versionRestoreCurrentHint
      : '';

  return (
    <div
      className="cxwb-version-diff-panel"
      data-testid="prompt-version-diff"
    >
      <div className="cxwb-version-diff-toolbar">
        <div className="cxwb-version-diff-heading">
          <span className="cxwb-version-diff-range">
            {diff ? `${diff.from.label} → ${diff.to.label}` : `v${selectedVersion}`}
          </span>
          {diff ? (
            <span className="cxwb-version-diff-stats">
              <span className="cxwb-diff-stat cxwb-diff-stat--add">
                +{diff.stats.added}
              </span>
              <span className="cxwb-diff-stat cxwb-diff-stat--remove">
                -{diff.stats.removed}
              </span>
            </span>
          ) : null}
        </div>
        <div className="cxwb-version-diff-controls">
          <span className="cxwb-snippet-hint">{texts.versionCompareLabel}</span>
          <Select
            size="small"
            value={compareTo}
            options={compareOptions}
            onChange={onCompareChange}
            aria-label={texts.versionCompareLabel}
            style={{ minWidth: 140 }}
            data-testid="prompt-version-compare-select"
          />
        </div>
      </div>

      {diff && (diff.titleChanged || diff.slashCommandChanged || diff.variablesChanged) ? (
        <div className="cxwb-version-meta-badges">
          {diff.titleChanged ? (
            <Tag color="gold" className="cxwb-snippet-compact-tag">
              {texts.versionMetaTitleChanged}
            </Tag>
          ) : null}
          {diff.slashCommandChanged ? (
            <Tag color="purple" className="cxwb-snippet-compact-tag">
              {texts.versionMetaSlashChanged}
            </Tag>
          ) : null}
          {diff.variablesChanged ? (
            <Tag color="blue" className="cxwb-snippet-compact-tag">
              {texts.versionMetaVarsChanged}
            </Tag>
          ) : null}
        </div>
      ) : null}

      {diffLoading ? (
        <div className="cxwb-prompt-loading">
          <Spin size="small" />
          <span>{texts.versionDiffLoading}</span>
        </div>
      ) : diffError ? (
        <Alert
          type="error"
          showIcon
          title={diffError}
          action={
            <Button size="small" onClick={onRetryDiff}>
              {texts.retry}
            </Button>
          }
        />
      ) : diff ? (
        diff.lines.length === 0 || !diff.hasChanges ? (
          <div className="cxwb-version-diff-empty">
            {texts.versionDiffEmpty}
          </div>
        ) : (
          <div
            className="cxwb-diff-lines"
            role="region"
            aria-label={texts.versionHistoryTitle}
            data-testid="prompt-version-diff-lines"
          >
            {diff.lines.map((line, index) => (
              <div
                key={`dl-${index}`}
                className={`cxwb-diff-line cxwb-diff-line--${line.kind}`}
                data-diff-kind={line.kind}
              >
                <span className="cxwb-diff-ln" aria-hidden>
                  {line.oldLineNumber ?? ''}
                </span>
                <span className="cxwb-diff-ln" aria-hidden>
                  {line.newLineNumber ?? ''}
                </span>
                <span className="cxwb-diff-marker" aria-hidden>
                  {line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '}
                </span>
                <span className="cxwb-diff-content">{line.content || ' '}</span>
              </div>
            ))}
          </div>
        )
      ) : null}

      <div className="cxwb-version-restore-bar">
        {canRestore && !isLatest ? (
          <Input
            size="small"
            placeholder={texts.versionRestoreNotePlaceholder}
            aria-label={texts.versionRestoreNotePlaceholder}
            maxLength={SNIPPET_COMMIT_MESSAGE_MAX}
            value={restoreNote}
            onChange={(event) => onRestoreNoteChange(event.target.value)}
            disabled={restoring}
            data-testid="prompt-version-restore-note"
          />
        ) : (
          <span className="cxwb-snippet-hint">{restoreDisabledTip}</span>
        )}

        {restoreDisabled ? (
          <Tooltip title={restoreDisabledTip}>
            <Button
              size="small"
              icon={<RollbackOutlined aria-hidden />}
              disabled
              data-testid="prompt-version-restore-btn"
            >
              {texts.versionRestoreButton}
            </Button>
          </Tooltip>
        ) : (
          <Popconfirm
            title={texts.versionRestoreConfirmTitle(selectedVersion)}
            description={texts.versionRestoreConfirmDesc}
            okText={texts.versionRestoreConfirmOk}
            cancelText={cancelLabel}
            onConfirm={onConfirmRestore}
          >
            <Button
              size="small"
              type="primary"
              icon={<RollbackOutlined aria-hidden />}
              loading={restoring}
              data-testid="prompt-version-restore-btn"
            >
              {texts.versionRestoreButton}
            </Button>
          </Popconfirm>
        )}
      </div>
    </div>
  );
}

export default function SnippetVersionHistoryDrawer({
  snippet,
  open,
  canRestore,
  onClose,
  onRestored,
}: SnippetVersionHistoryDrawerProps) {
  const { t, i18n } = useTranslation();
  const texts = getPromptLibraryTexts(i18n.language);

  const [versions, setVersions] = useState<PromptSnippetVersion[]>([]);
  const [latestVersion, setLatestVersion] = useState<number | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [compareTo, setCompareTo] = useState<string>('previous');
  const [diff, setDiff] = useState<PromptSnippetVersionDiffResponse | null>(
    null,
  );
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  const [restoreNote, setRestoreNote] = useState('');
  const [restoring, setRestoring] = useState(false);

  const listAbortRef = useRef<AbortController | null>(null);
  const diffAbortRef = useRef<AbortController | null>(null);

  const fetchVersions = useCallback(
    async (snippetId: string, preferVersion?: number) => {
      listAbortRef.current?.abort();
      const controller = new AbortController();
      listAbortRef.current = controller;

      setListLoading(true);
      setListError(null);
      try {
        const res = await promptSnippetsApi.listVersions(
          snippetId,
          { page: 1, pageSize: 50 },
          { signal: controller.signal, skipGlobalToast: true },
        );
        if (controller.signal.aborted) return;
        setVersions(res.items);
        setLatestVersion(res.latestVersion);
        if (res.items.length > 0) {
          const picked =
            preferVersion && res.items.some((v) => v.version === preferVersion)
              ? preferVersion
              : res.items[0].version;
          setSelectedVersion(picked);
        } else {
          setSelectedVersion(null);
        }
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortError(err)) return;
        setListError(getErrMsg(err, texts.versionLoadFailed));
      } finally {
        if (!controller.signal.aborted) setListLoading(false);
      }
    },
    [texts.versionLoadFailed],
  );

  const fetchDiff = useCallback(
    async (snippetId: string, version: number, baseline: string) => {
      diffAbortRef.current?.abort();
      const controller = new AbortController();
      diffAbortRef.current = controller;

      setDiffLoading(true);
      setDiffError(null);
      try {
        const res = await promptSnippetsApi.diffVersion(
          snippetId,
          version,
          baseline,
          { signal: controller.signal, skipGlobalToast: true },
        );
        if (controller.signal.aborted) return;
        setDiff(res);
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortError(err)) return;
        setDiff(null);
        setDiffError(getErrMsg(err, texts.versionDiffFailed));
      } finally {
        if (!controller.signal.aborted) setDiffLoading(false);
      }
    },
    [texts.versionDiffFailed],
  );

  useEffect(() => {
    if (!open || !snippet) {
      listAbortRef.current?.abort();
      diffAbortRef.current?.abort();
      return;
    }
    setCompareTo('previous');
    setRestoreNote('');
    setDiff(null);
    void fetchVersions(snippet.id);
  }, [open, snippet, fetchVersions]);

  useEffect(() => {
    if (!open || !snippet || selectedVersion === null) return;
    void fetchDiff(snippet.id, selectedVersion, compareTo);
  }, [open, snippet, selectedVersion, compareTo, fetchDiff]);

  useEffect(
    () => () => {
      listAbortRef.current?.abort();
      diffAbortRef.current?.abort();
    },
    [],
  );

  const handleConfirmRestore = async () => {
    if (!snippet || selectedVersion === null || restoring) return;
    setRestoring(true);
    try {
      const res = await promptSnippetsApi.restoreVersion(
        snippet.id,
        selectedVersion,
        restoreNote.trim() || undefined,
        { skipGlobalToast: true },
      );
      message.success(
        texts.versionRestoreSuccess(res.restoredFromVersion, res.newVersion),
      );
      setRestoreNote('');
      setCompareTo('previous');
      onRestored(res);
      await fetchVersions(snippet.id, res.newVersion);
    } catch (err: unknown) {
      setDiffError(getErrMsg(err, texts.versionLoadFailed));
    } finally {
      setRestoring(false);
    }
  };

  return (
    <Drawer
      open={open && Boolean(snippet)}
      onClose={onClose}
      size={720}
      destroyOnHidden
      rootClassName="cxwb-version-drawer"
      title={
        <div className="cxwb-var-modal-title">
          <HistoryOutlined aria-hidden />
          <span>{texts.versionHistoryTitle}</span>
          {snippet ? (
            <span className="cxwb-snippet-hint">{snippet.title}</span>
          ) : null}
        </div>
      }
      extra={
        snippet ? (
          <Button
            size="small"
            icon={<ReloadOutlined aria-hidden />}
            loading={listLoading}
            onClick={() => void fetchVersions(snippet.id, selectedVersion ?? undefined)}
            data-testid="prompt-version-refresh"
          >
            {texts.retry}
          </Button>
        ) : null
      }
    >
      <div
        className="cxwb-version-drawer-body"
        data-testid="prompt-version-drawer"
      >
        {listError ? (
          <Alert
            type="error"
            showIcon
            title={listError}
            className="cxwb-snippet-form-alert"
          />
        ) : null}

        {listLoading && versions.length === 0 ? (
          <div className="cxwb-prompt-loading">
            <Spin size="small" />
            <span>{texts.versionLoading}</span>
          </div>
        ) : versions.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={texts.versionEmpty}
          />
        ) : (
          <div className="cxwb-version-layout">
            <div
              className="cxwb-version-list"
              role="listbox"
              aria-label={texts.versionHistoryTitle}
              data-testid="prompt-version-list"
            >
              {versions.map((item) => {
                const isSelected = item.version === selectedVersion;
                const isLatest = item.version === latestVersion;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={
                      isSelected
                        ? 'cxwb-version-item cxwb-version-item--active'
                        : 'cxwb-version-item'
                    }
                    onClick={() => {
                      setSelectedVersion(item.version);
                      if (compareTo === String(item.version)) {
                        setCompareTo('previous');
                      }
                    }}
                    data-testid={`prompt-version-item-${item.version}`}
                  >
                    <div className="cxwb-version-item-head">
                      <code className="cxwb-version-tag">v{item.version}</code>
                      {isLatest ? (
                        <Tag color="blue" className="cxwb-snippet-compact-tag">
                          {texts.versionLatestTag}
                        </Tag>
                      ) : null}
                      <span className="cxwb-version-time">
                        {formatVersionTime(item.createdAt)}
                      </span>
                    </div>
                    <div className="cxwb-version-item-msg">
                      {item.commitMessage || texts.versionNoCommitMessage}
                    </div>
                  </button>
                );
              })}
            </div>

            <VersionDiffPanel
              versions={versions}
              latestVersion={latestVersion}
              selectedVersion={selectedVersion}
              compareTo={compareTo}
              diff={diff}
              diffLoading={diffLoading}
              diffError={diffError}
              canRestore={canRestore}
              restoring={restoring}
              restoreNote={restoreNote}
              texts={texts}
              cancelLabel={t('workbenchPrefs.library.cancel')}
              onCompareChange={setCompareTo}
              onRetryDiff={() => {
                if (snippet && selectedVersion !== null) {
                  void fetchDiff(snippet.id, selectedVersion, compareTo);
                }
              }}
              onRestoreNoteChange={setRestoreNote}
              onConfirmRestore={() => void handleConfirmRestore()}
            />
          </div>
        )}
      </div>
    </Drawer>
  );
}
