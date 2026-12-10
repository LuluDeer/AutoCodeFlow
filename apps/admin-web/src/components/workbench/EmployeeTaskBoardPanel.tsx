/**
 * 工作事实看板 v1 · 工作台记忆抽屉「工作事实」Tab（R358 切片 B）。
 *
 * 契约 docs/plan/employee-task-board-v1.md §2.2：列表 entityType/entityId/version/
 * updatedAt；新建（entityType/entityId/state JSON）；点行打开编辑弹窗（预填
 * state + expectedVersion）；保存冲突时展示 currentVersion/currentState 并刷新
 * 为服务端最新内容，**不覆盖**；空/加载/错误三态；非法 JSON 前端提示。
 *
 * 与私人/团队记忆完全分开：走 `/employee-desk/:id/task-board`，不碰 memory 域。
 * HTTP 边界全部由 `api/employee-desk.ts` 收口；本组件不手写 DTO 镜像。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Modal as AntModal, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  listTaskBoard,
  upsertTaskBoard,
  type EmployeeTaskBoardItemDto,
  type EmployeeTaskBoardUpsertRequestDto,
} from '../../api/employee-desk';
import StateError from '../StateError';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';

const PAGE_SIZE = 20;

type LoadState = 'loading' | 'ready' | 'error';

interface ParsedState {
  ok: true;
  value: Record<string, unknown>;
}

interface InvalidState {
  ok: false;
}

/** 前端 JSON 守卫：必须是 JSON object（非数组/非 null），与后端 CHECK 口径一致。 */
function parseStateJson(text: string): ParsedState | InvalidState {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return '{}';
  }
}

/** 兼容两种 reject 形态：响应体对象（client 拦截器）与带 response.data 的 Error。 */
function readApiErrorBody(error: unknown): {
  errorCode?: string;
  params?: Record<string, unknown>;
} {
  if (error === null || typeof error !== 'object') return {};
  const direct = error as { errorCode?: unknown; params?: unknown };
  if (typeof direct.errorCode === 'string') {
    return {
      errorCode: direct.errorCode,
      params: (direct.params ?? {}) as Record<string, unknown>,
    };
  }
  const nested = (error as { response?: { data?: unknown } }).response?.data;
  if (nested !== null && typeof nested === 'object') {
    return readApiErrorBody(nested);
  }
  return {};
}

function isGrantMissingError(error: unknown): boolean {
  return readApiErrorBody(error).errorCode === 'EMPLOYEE_GRANT_MISSING';
}

/** 空态：区分「没有工作事实」与「无 grant 不可见」。 */
function TaskBoardEmpty({ noGrant }: { noGrant: boolean }) {
  const { t } = useTranslation();
  return (
    <div
      data-testid={noGrant ? 'employee-task-board-no-grant' : 'employee-task-board-empty'}
      style={{ padding: '32px 8px', textAlign: 'center', color: 'var(--text-secondary, #888)' }}
    >
      <div style={{ fontSize: 14, marginBottom: 4 }}>
        {noGrant ? t('workbench.taskBoard.noGrant') : t('workbench.taskBoard.empty')}
      </div>
      <div style={{ fontSize: 12 }}>
        {noGrant ? t('workbench.taskBoard.noGrantDesc') : t('workbench.taskBoard.desc')}
      </div>
    </div>
  );
}

interface TaskBoardListProps {
  items: EmployeeTaskBoardItemDto[];
  total: number;
  state: LoadState;
  error: unknown;
  noGrant: boolean;
  loadingMore: boolean;
  onRetry: () => void;
  onLoadMore: () => void;
  onEdit: (item: EmployeeTaskBoardItemDto) => void;
}

/** 列表：行显示实体键 + 版本 + 更新时间；点行进入编辑（含预览）。 */
function TaskBoardList({
  items,
  total,
  state,
  error,
  noGrant,
  loadingMore,
  onRetry,
  onLoadMore,
  onEdit,
}: TaskBoardListProps) {
  const { t } = useTranslation();

  if (state === 'loading') {
    return (
      <div role="status" data-testid="employee-task-board-loading" style={{ padding: 24 }}>
        {t('workbench.taskBoard.loading')}
      </div>
    );
  }
  if (state === 'error') {
    return (
      <div data-testid="employee-task-board-error">
        <StateError error={error} title={t('workbench.taskBoard.error')} onRetry={onRetry} />
        <div style={{ textAlign: 'center', marginTop: 8 }}>
          <Button size="small" data-testid="employee-task-board-retry" onClick={onRetry}>
            {t('workbench.taskBoard.retry')}
          </Button>
        </div>
      </div>
    );
  }
  if (noGrant) return <TaskBoardEmpty noGrant />;
  if (items.length === 0) return <TaskBoardEmpty noGrant={false} />;
  return (
    <>
      <ul data-testid="employee-task-board-list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {items.map((item) => (
          <li
            key={item.id}
            data-testid="employee-task-board-row"
            data-entity-type={item.entityType}
            data-entity-id={item.entityId}
            data-version={item.version}
            role="button"
            tabIndex={0}
            onClick={() => onEdit(item)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') onEdit(item);
            }}
            style={{
              padding: '10px 0',
              borderBottom: '1px solid var(--border-color, #f0f0f0)',
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span data-testid="employee-task-board-row-entity-type">{item.entityType}</span>
              <span aria-hidden>/</span>
              <span data-testid="employee-task-board-row-entity-id">{item.entityId}</span>
              <Tag color="blue">
                <span data-testid="employee-task-board-row-version">
                  {t('workbench.taskBoard.versionShort', { version: item.version })}
                </span>
              </Tag>
            </div>
            <Typography.Text
              type="secondary"
              style={{ fontSize: 12 }}
              data-testid="employee-task-board-row-updated-at"
            >
              {t('workbench.taskBoard.updatedAtColon')}{formatDateTime(item.updatedAt)}
            </Typography.Text>
          </li>
        ))}
      </ul>
      {items.length < total ? (
        <div style={{ textAlign: 'center', marginTop: 12 }}>
          <Button
            size="small"
            type="text"
            block
            loading={loadingMore}
            data-testid="employee-task-board-load-more"
            onClick={onLoadMore}
          >
            {t('workbench.taskBoard.loadMore')}
          </Button>
        </div>
      ) : null}
    </>
  );
}

interface CreateFormProps {
  open: boolean;
  entityType: string;
  entityId: string;
  stateText: string;
  invalid: boolean;
  submitting: boolean;
  onEntityTypeChange: (value: string) => void;
  onEntityIdChange: (value: string) => void;
  onStateChange: (value: string) => void;
  onSubmit: () => void;
}

/** 新建表单：entityType/entityId/state JSON；非法 JSON 就地提示且禁用提交。 */
function TaskBoardCreateForm({
  open,
  entityType,
  entityId,
  stateText,
  invalid,
  submitting,
  onEntityTypeChange,
  onEntityIdChange,
  onStateChange,
  onSubmit,
}: CreateFormProps) {
  const { t } = useTranslation();
  if (!open) return null;
  return (
    <section data-testid="employee-task-board-create-form" style={{ marginBottom: 16 }}>
      <div className="cxwb-group-label" style={{ marginBottom: 8 }}>
        {t('workbench.taskBoard.createTitle')}
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
        <Input
          aria-label={t('workbench.taskBoard.entityType')}
          placeholder={t('workbench.taskBoard.entityTypePlaceholder')}
          value={entityType}
          data-testid="employee-task-board-create-entity-type"
          onChange={(event) => onEntityTypeChange(event.target.value)}
        />
        <Input
          aria-label={t('workbench.taskBoard.entityId')}
          placeholder={t('workbench.taskBoard.entityIdPlaceholder')}
          value={entityId}
          data-testid="employee-task-board-create-entity-id"
          onChange={(event) => onEntityIdChange(event.target.value)}
        />
      </div>
      <Input.TextArea
        aria-label={t('workbench.taskBoard.stateLabel')}
        placeholder={t('workbench.taskBoard.statePlaceholder')}
        rows={4}
        value={stateText}
        data-testid="employee-task-board-create-state"
        onChange={(event) => onStateChange(event.target.value)}
      />
      {invalid ? (
        <div
          role="alert"
          data-testid="employee-task-board-create-invalid-json"
          style={{ color: 'var(--color-error, #ff4d4f)', fontSize: 12, marginTop: 4 }}
        >
          {t('workbench.taskBoard.invalidJson')}
        </div>
      ) : null}
      <div style={{ marginTop: 8 }}>
        <Button
          type="primary"
          loading={submitting}
          disabled={invalid || !entityType.trim() || !entityId.trim()}
          data-testid="employee-task-board-create-submit"
          onClick={onSubmit}
        >
          {t('workbench.taskBoard.create')}
        </Button>
      </div>
    </section>
  );
}

interface EditDialogProps {
  target: EmployeeTaskBoardItemDto | null;
  stateText: string;
  version: number;
  invalid: boolean;
  saving: boolean;
  conflict: { version: number; state: unknown } | null;
  onStateChange: (value: string) => void;
  onCancel: () => void;
  onSave: () => void;
}

/** 编辑弹窗：预填 state + 当前 version；冲突后就地展示服务端 currentVersion/state。 */
function TaskBoardEditDialog({
  target,
  stateText,
  version,
  invalid,
  saving,
  conflict,
  onStateChange,
  onCancel,
  onSave,
}: EditDialogProps) {
  const { t } = useTranslation();
  return (
    <AntModal
      open={target !== null}
      onCancel={onCancel}
      footer={[
        <Button key="cancel" data-testid="employee-task-board-edit-cancel" disabled={saving} onClick={onCancel}>
          {t('workbench.taskBoard.cancel')}
        </Button>,
        <Button
          key="save"
          type="primary"
          loading={saving}
          disabled={invalid}
          data-testid="employee-task-board-edit-save"
          onClick={onSave}
        >
          {t('workbench.taskBoard.save')}
        </Button>,
      ]}
      destroyOnHidden
    >
      <div data-testid="employee-task-board-edit-dialog">
        <div className="cxwb-group-label" style={{ fontSize: 16, fontWeight: 600, marginBottom: 12 }}>
          {t('workbench.taskBoard.edit')}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <span data-testid="employee-task-board-edit-entity-type">{target?.entityType ?? ''}</span>
          <span aria-hidden>/</span>
          <span data-testid="employee-task-board-edit-entity-id">{target?.entityId ?? ''}</span>
          <Tag color="blue">
            <span data-testid="employee-task-board-edit-version">
              {t('workbench.taskBoard.currentVersion', { version })}
            </span>
          </Tag>
        </div>
        {conflict ? (
          <Alert
            type="error"
            showIcon
            data-testid="employee-task-board-conflict"
            title={t('workbench.taskBoard.conflict')}
            description={
              <div>
                <div>{t('workbench.taskBoard.conflictDesc', { version: `v${conflict.version}` })}</div>
                <div style={{ marginTop: 8, fontSize: 12 }}>
                  {t('workbench.taskBoard.versionColon')}
                  <span data-testid="employee-task-board-conflict-version">
                    {t('workbench.taskBoard.versionShort', { version: conflict.version })}
                  </span>
                </div>
                <pre
                  data-testid="employee-task-board-conflict-state"
                  style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }}
                >
                  {prettyJson(conflict.state)}
                </pre>
              </div>
            }
            style={{ marginBottom: 8 }}
          />
        ) : null}
        <Input.TextArea
          aria-label={t('workbench.taskBoard.stateLabel')}
          placeholder={t('workbench.taskBoard.statePlaceholder')}
          rows={8}
          value={stateText}
          data-testid="employee-task-board-edit-state"
          onChange={(event) => onStateChange(event.target.value)}
        />
        {invalid ? (
          <div
            role="alert"
            data-testid="employee-task-board-edit-invalid-json"
            style={{ color: 'var(--color-error, #ff4d4f)', fontSize: 12, marginTop: 4 }}
          >
            {t('workbench.taskBoard.invalidJson')}
          </div>
        ) : null}
      </div>
    </AntModal>
  );
}

/**
 * 工作事实 Tab：列表 + 新建 + 编辑（乐观锁）。
 *
 * 冲突语义（契约 §2.2）：409 时**不关闭弹窗、不重发**，把 currentVersion/
 * currentState 展示出来并把 TextArea 刷新为服务端最新内容，由用户确认后再存。
 */
export default function EmployeeTaskBoardPanel({ employeeId }: { employeeId: string }) {
  const { t } = useTranslation();
  const [items, setItems] = useState<EmployeeTaskBoardItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [state, setState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [noGrant, setNoGrant] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const seqRef = useRef(0);

  const [createOpen, setCreateOpen] = useState(false);
  const [createEntityType, setCreateEntityType] = useState('');
  const [createEntityId, setCreateEntityId] = useState('');
  const [createStateText, setCreateStateText] = useState('{}');
  const [createSubmitting, setCreateSubmitting] = useState(false);

  const [editTarget, setEditTarget] = useState<EmployeeTaskBoardItemDto | null>(null);
  const [editStateText, setEditStateText] = useState('');
  const [editVersion, setEditVersion] = useState(0);
  const [editSaving, setEditSaving] = useState(false);
  const [conflict, setConflict] = useState<{ version: number; state: unknown } | null>(null);

  const load = useCallback(
    (targetPage: number, append: boolean): Promise<void> => {
      const seq = ++seqRef.current;
      if (!append) {
        setState('loading');
        setLoadError(null);
        setNoGrant(false);
      }
      return listTaskBoard(employeeId, { page: targetPage, pageSize: PAGE_SIZE })
        .then((result) => {
          if (seq !== seqRef.current) return;
          const rows = result.data ?? [];
          setItems((prev) => (append ? [...prev, ...rows] : rows));
          setTotal(result.total ?? 0);
          setPage(result.page ?? targetPage);
          setState('ready');
        })
        .catch((error: unknown) => {
          if (seq !== seqRef.current) return;
          if (!append && isGrantMissingError(error)) {
            setItems([]);
            setTotal(0);
            setNoGrant(true);
            setState('ready');
            return;
          }
          setLoadError(error);
          setState('error');
        });
    },
    [employeeId],
  );

  useEffect(() => {
    load(1, false);
    return () => {
      seqRef.current += 1;
    };
  }, [load]);

  const loadMore = () => {
    if (loadingMore || items.length >= total) return;
    setLoadingMore(true);
    void load(page + 1, true).finally(() => setLoadingMore(false));
  };

  const createParsed = parseStateJson(createStateText);
  const createInvalid = !createParsed.ok;

  const submitCreate = () => {
    const entityType = createEntityType.trim();
    const entityId = createEntityId.trim();
    if (!entityType || !entityId || !createParsed.ok || createSubmitting) return;
    const body: EmployeeTaskBoardUpsertRequestDto = { state: createParsed.value };
    setCreateSubmitting(true);
    void upsertTaskBoard(employeeId, entityType, entityId, body)
      .then(() => {
        message.success(t('workbench.taskBoard.created'));
        setCreateOpen(false);
        setCreateEntityType('');
        setCreateEntityId('');
        setCreateStateText('{}');
        load(1, false);
      })
      .catch((error: unknown) => {
        showApiError(error, t('workbench.taskBoard.createFail'));
      })
      .finally(() => setCreateSubmitting(false));
  };

  const openEdit = (item: EmployeeTaskBoardItemDto) => {
    setEditTarget(item);
    setEditVersion(item.version);
    setEditStateText(prettyJson(item.state));
    setConflict(null);
  };

  const closeEdit = () => {
    if (editSaving) return;
    setEditTarget(null);
    setConflict(null);
  };

  const editInvalid = !parseStateJson(editStateText).ok;

  const saveEdit = () => {
    if (editTarget === null || editSaving) return;
    const parsed = parseStateJson(editStateText);
    if (!parsed.ok) return;
    const target = editTarget;
    const body: EmployeeTaskBoardUpsertRequestDto = {
      state: parsed.value,
      expectedVersion: editVersion,
    };
    setEditSaving(true);
    void upsertTaskBoard(employeeId, target.entityType, target.entityId, body)
      .then(() => {
        message.success(t('workbench.taskBoard.saved'));
        setEditTarget(null);
        setConflict(null);
        load(1, false);
      })
      .catch((error: unknown) => {
        const errBody = readApiErrorBody(error);
        if (errBody.errorCode === 'TASK_BOARD_VERSION_CONFLICT') {
          const currentVersion =
            typeof errBody.params?.['currentVersion'] === 'number'
              ? (errBody.params['currentVersion'] as number)
              : editVersion;
          const currentState = errBody.params?.['currentState'] ?? {};
          setConflict({ version: currentVersion, state: currentState });
          setEditVersion(currentVersion);
          setEditStateText(prettyJson(currentState));
          // 刷新列表让行上的版本也对齐服务端；弹窗保持打开，等用户确认后再存。
          load(1, false);
          return;
        }
        showApiError(error, t('workbench.taskBoard.saveFail'));
      })
      .finally(() => setEditSaving(false));
  };

  return (
    <div data-testid="employee-task-board-panel">
      <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
        {t('workbench.taskBoard.desc')}
      </Typography.Paragraph>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          minHeight: 24,
          marginBottom: 8,
        }}
      >
        <Typography.Text type="secondary" data-testid="employee-task-board-total">
          {t('workbench.taskBoard.total', { count: total })}
        </Typography.Text>
        <Button
          type="primary"
          size="small"
          data-testid="employee-task-board-create"
          onClick={() => setCreateOpen((prev) => !prev)}
        >
          {t('workbench.taskBoard.create')}
        </Button>
      </div>
      <TaskBoardCreateForm
        open={createOpen}
        entityType={createEntityType}
        entityId={createEntityId}
        stateText={createStateText}
        invalid={createInvalid}
        submitting={createSubmitting}
        onEntityTypeChange={setCreateEntityType}
        onEntityIdChange={setCreateEntityId}
        onStateChange={setCreateStateText}
        onSubmit={submitCreate}
      />
      <TaskBoardList
        items={items}
        total={total}
        state={state}
        error={loadError}
        noGrant={noGrant}
        loadingMore={loadingMore}
        onRetry={() => load(1, false)}
        onLoadMore={loadMore}
        onEdit={openEdit}
      />
      {/* 关闭即卸载：jsdom 不推进 antd 退场动画，destroyOnHidden 不会摘 DOM；
          条件挂载让「保存成功 / 取消 → 弹窗消失」在单测与真栈都成为确定行为。 */}
      {editTarget === null ? null : (
        <TaskBoardEditDialog
          target={editTarget}
          stateText={editStateText}
          version={editVersion}
          invalid={editInvalid}
          saving={editSaving}
          conflict={conflict}
          onStateChange={setEditStateText}
          onCancel={closeEdit}
          onSave={saveEdit}
        />
      )}
    </div>
  );
}
