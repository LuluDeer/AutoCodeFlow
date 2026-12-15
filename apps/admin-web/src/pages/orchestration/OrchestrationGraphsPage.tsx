/**
 * P4-C 编排图列表（ADMIN）：名称/版本/状态/去重键/更新时间；新建弹窗；点击进入详情。
 * 首屏加载、空、错误（含 403）三态严格区分；列表端点未就绪时按 ID 深链仍可用。
 * 刻意只用原生控件 + --acf-* 令牌：新路由引入 antd 会多 3 条首屏 preload。
 */
import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { CreateGraphPayload, GraphRow } from './api';
import { useT, displayTime, errText, getOrchestrationApi, isForbidden } from './view';
import EscalationPendingPanel from './components/EscalationPendingPanel';
import { EmptyHint, ErrorBlock, ModalDialog, Skeleton } from './components/Ui';
import './orchestration.css';

interface Draft {
  name: string;
  version: number;
  ownerEmployeeId: string;
  dedupeKey: string;
}

const EMPTY_DRAFT: Draft = { name: '', version: 1, ownerEmployeeId: '', dedupeKey: '' };

export default function OrchestrationGraphsPage() {
  const t = useT();
  const navigate = useNavigate();
  const [graphs, setGraphs] = useState<GraphRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [idInput, setIdInput] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const page = await (await getOrchestrationApi()).listGraphs({ page: 1, pageSize: 50 });
      setGraphs(page.data);
      setTotal(page.total);
    } catch (err: unknown) {
      setGraphs(null);
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openDetail = (id: string) => navigate(`/orchestration-graphs/${encodeURIComponent(id)}`);

  const closeForm = () => {
    setFormOpen(false);
    setDraft(EMPTY_DRAFT);
    setFormError('');
  };

  const submitForm = async () => {
    const required: Array<keyof Draft> = ['name', 'ownerEmployeeId', 'dedupeKey'];
    const missing = required.find((key) => !String(draft[key]).trim());
    if (missing) {
      const label = missing === 'name'
        ? t('orch.form.name')
        : missing === 'ownerEmployeeId'
          ? t('orch.form.ownerEmployeeId')
          : t('orch.form.dedupeKey');
      setFormError(t('orch.form.required', { name: label }));
      return;
    }
    const payload: CreateGraphPayload = {
      name: draft.name.trim(),
      // 后端 DTO 为 @IsInt() @Min(1)：number 输入框被清空/填 0/小数时，
      // 不能把 NaN（JSON 序列化为 null）或 0 直接发出去——那只会换来一条泛化 400。
      // 非法值回落默认 1，与表单初始值一致。
      version: Number.isInteger(draft.version) && draft.version >= 1 ? draft.version : 1,
      ownerEmployeeId: draft.ownerEmployeeId.trim(),
      dedupeKey: draft.dedupeKey.trim(),
    };
    setSubmitting(true);
    setFormError('');
    try {
      const graph = await (await getOrchestrationApi()).createGraph(payload);
      closeForm();
      await load();
      openDetail(graph.id);
    } catch (err: unknown) {
      setFormError(errText(err, t('orch.create.fail')));
    } finally {
      setSubmitting(false);
    }
  };

  const onFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitForm();
  };

  const isForbiddenError = error ? isForbidden(error) : false;

  return (
    <div className="acf-orch-page" data-testid="orch-list-page">
      <header className="acf-orch-header">
        <div>
          <h1>{t('orch.title')}</h1>
          <p>{t('orch.description')}</p>
        </div>
        <div className="acf-orch-actions">
          <input
            aria-label={t('orch.openById')}
            className="acf-input"
            placeholder={t('orch.openById.placeholder')}
            value={idInput}
            onChange={(event) => setIdInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && idInput.trim()) openDetail(idInput.trim());
            }}
          />
          <button
            type="button"
            className="acf-btn"
            data-testid="orch-open-by-id"
            disabled={!idInput.trim()}
            onClick={() => openDetail(idInput.trim())}
          >
            {t('orch.open')}
          </button>
          <button type="button" className="acf-btn" data-testid="orch-refresh" onClick={() => void load()}>
            {t('orch.refresh')}
          </button>
          <button
            type="button"
            className="acf-btn acf-btn--primary"
            data-testid="orch-create-open"
            onClick={() => setFormOpen(true)}
          >
            {t('orch.create')}
          </button>
        </div>
      </header>

      {/* P4-E：升级待处置（只读辅助视图，失败或后端无此路由时不渲染）。 */}
      <EscalationPendingPanel />

      {error ? (
        <ErrorBlock
          testId="orch-list-error"
          status={isForbiddenError ? '403' : 'error'}
          title={isForbiddenError ? t('orch.error.forbidden') : t('orch.error.load')}
          description={errText(error, t('orch.error.load'))}
          onRetry={() => void load()}
          retryLabel={t('orch.refresh')}
        />
      ) : loading && graphs === null ? (
        <Skeleton rows={5} />
      ) : (
        <div className="acf-orch-card" data-testid="orch-list-content">
          <table className="acf-orch-table">
            <thead>
              <tr>
                <th scope="col">{t('orch.col.name')}</th>
                <th scope="col">{t('orch.col.version')}</th>
                <th scope="col">{t('orch.col.status')}</th>
                <th scope="col">{t('orch.col.dedupeKey')}</th>
                <th scope="col">{t('orch.col.updatedAt')}</th>
              </tr>
            </thead>
            <tbody>
              {(graphs ?? []).map((row) => (
                <tr key={row.id} onClick={() => openDetail(row.id)}>
                  <td>
                    <button
                      type="button"
                      className="acf-btn acf-btn--link"
                      data-testid="orch-graph-open"
                      onClick={(event) => {
                        event.stopPropagation();
                        openDetail(row.id);
                      }}
                    >
                      {row.name}
                    </button>
                  </td>
                  <td>{row.version}</td>
                  <td>{row.status}</td>
                  <td>{row.dedupeKey}</td>
                  <td>{displayTime(row.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {(graphs ?? []).length === 0 ? (
            <div data-testid="orch-list-empty">
              <EmptyHint text={t('orch.empty.title')} />
              <p className="acf-orch-panel__hint">{t('orch.empty.desc')}</p>
            </div>
          ) : (
            <p className="acf-orch-total">{t('orch.total', { total })}</p>
          )}
        </div>
      )}

      <ModalDialog
        open={formOpen}
        title={t('orch.create')}
        confirmLabel={t('orch.form.submit')}
        cancelLabel={t('orch.form.cancel')}
        closeLabel={t('orch.dialog.close')}
        busy={submitting}
        onClose={closeForm}
        onConfirm={() => void submitForm()}
        testId="orch-create-dialog"
      >
        <form onSubmit={onFormSubmit} className="acf-orch-form">
          <label htmlFor="orch-form-name">{t('orch.form.name')}</label>
          <input
            id="orch-form-name"
            data-testid="orch-form-name"
            className="acf-input"
            value={draft.name}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
          <label htmlFor="orch-form-version">{t('orch.form.version')}</label>
          <input
            id="orch-form-version"
            type="number"
            min={1}
            data-testid="orch-form-version"
            className="acf-input"
            value={draft.version}
            onChange={(event) => setDraft({ ...draft, version: Number(event.target.value) })}
          />
          <label htmlFor="orch-form-owner">{t('orch.form.ownerEmployeeId')}</label>
          <input
            id="orch-form-owner"
            data-testid="orch-form-owner"
            className="acf-input"
            value={draft.ownerEmployeeId}
            onChange={(event) => setDraft({ ...draft, ownerEmployeeId: event.target.value })}
          />
          <label htmlFor="orch-form-dedupe">{t('orch.form.dedupeKey')}</label>
          <input
            id="orch-form-dedupe"
            data-testid="orch-form-dedupe"
            className="acf-input"
            value={draft.dedupeKey}
            onChange={(event) => setDraft({ ...draft, dedupeKey: event.target.value })}
          />
          {formError ? <p className="acf-orch-form__error" role="alert">{formError}</p> : null}
          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </form>
      </ModalDialog>
    </div>
  );
}
