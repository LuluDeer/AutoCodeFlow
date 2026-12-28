// ALLOW: Wave 44–58 功能与测试集中本文件（OrchestrationGraphsPage@L38 函数体 340 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * P4-C 编排图列表（ADMIN）：名称/版本/状态/去重键/更新时间；新建弹窗；点击进入详情。
 * 首屏加载、空、错误（含 403）三态严格区分；列表端点未就绪时按 ID 深链仍可用。
 * 刻意只用原生控件 + --acf-* 令牌：新路由引入 antd 会多 3 条首屏 preload。
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { CreateGraphPayload, GraphRow } from './api';
import type { CrewEmployeeOption } from './orchestrationBlueprintsTypes';
import { useT, displayTime, errText, getOrchestrationApi, isForbidden } from './view';
import EscalationPendingPanel from './components/EscalationPendingPanel';
import { GraphStatusLabel } from './components/Labels';
import PageNav from './components/PageNav';
import { EmptyHint, ErrorBlock, ModalDialog, Skeleton } from './components/Ui';
import './orchestration.css';

interface Draft {
  name: string;
  version: number;
  ownerEmployeeId: string;
  dedupeKey: string;
}

const EMPTY_DRAFT: Draft = { name: '', version: 1, ownerEmployeeId: '', dedupeKey: '' };
const PAGE_SIZE = 50;
const CrewBlueprintWizardModal = lazy(
  () => import('./components/CrewBlueprintWizardModal'),
);

interface GraphListResult {
  query: { page: number; refreshKey: number };
  total: number;
  graphs: GraphRow[] | null;
  error?: unknown;
}

export default function OrchestrationGraphsPage() {
  const t = useT();
  const navigate = useNavigate();
  const [query, setQuery] = useState({ page: 1, refreshKey: 0 });
  const [result, setResult] = useState<GraphListResult | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const creating = useRef(false);
  const [formError, setFormError] = useState('');
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [idInput, setIdInput] = useState('');
  const [blueprintOpen, setBlueprintOpen] = useState(false);
  const [blueprintEmployees, setBlueprintEmployees] = useState<CrewEmployeeOption[]>([]);
  const isEn = Boolean(
    (globalThis as unknown as { __ACF_I18N__?: { language?: string } }).__ACF_I18N__
      ?.language?.toLowerCase()
      .startsWith('en'),
  );

  // 每次请求（包括原页重试）都换一个 query。同页刷新可保留原行，切页不能把旧行挂在新页码下。
  const { page, refreshKey } = query;
  const setPage = (page: number) => setQuery((current) => ({ ...current, page }));
  const refresh = () => setQuery((current) => ({ ...current, refreshKey: current.refreshKey + 1 }));
  const loading = result?.query !== query;
  const graphs = result?.query.page === page ? result.graphs : null;
  const total = result?.total ?? 0;
  const error = result?.error;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const api = await getOrchestrationApi();
        if (signal.aborted) return;
        const response = await api.listGraphs({ page: query.page, pageSize: PAGE_SIZE }, signal);
        if (signal.aborted) return;
        // 刷新时末页可能已消失，重新请求有效页，不把越界空页当成整库为空。
        const lastPage = Math.max(1, Math.ceil(response.total / PAGE_SIZE));
        if (query.page > lastPage) {
          setResult({ query, graphs: null, total: response.total });
          setQuery((current) => current === query ? { ...current, page: lastPage } : current);
          return;
        }
        setResult({ query, graphs: response.data, total: response.total });
      } catch (error: unknown) {
        if (signal.aborted) return;
        // 保留分页范围，失败后既能重试当前页，也能返回上一页。
        setResult((previous) => ({ query, graphs: null, total: previous?.total ?? 0, error }));
      }
    };
    void load();
    return () => controller.abort();
  }, [query]);

  // 用户在创建请求完成前离开列表时，不再抢回其当前路由。
  useEffect(() => () => {
    creating.current = false;
  }, []);

  // 打开蓝图向导时按需拉取在职数字员工列表（失败降级为空数组，允许手动 UUID 绑定）。
  useEffect(() => {
    if (!blueprintOpen) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const { employeesApi } = await import('../../api/employees');
        if (controller.signal.aborted) return;
        const pageData = await employeesApi.list(
          { page: 1, pageSize: 100 },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const active: CrewEmployeeOption[] = (pageData.items ?? [])
          .filter((emp) => emp.status !== 'archived')
          .map((emp) => ({
            id: emp.id,
            name: emp.name,
            title: emp.title ?? null,
            status: emp.status ?? null,
          }));
        setBlueprintEmployees(active);
      } catch {
        if (!controller.signal.aborted) {
          setBlueprintEmployees([]);
        }
      }
    })();
    return () => controller.abort();
  }, [blueprintOpen]);

  const openDetail = (id: string) => navigate(`/orchestration-graphs/${encodeURIComponent(id)}`);

  const closeForm = () => {
    setFormOpen(false);
    setDraft(EMPTY_DRAFT);
    setFormError('');
  };

  const submitForm = async () => {
    if (creating.current) return;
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
    // 原生表单回车和弹窗确认可能在同一轮渲染内触发，不能只依赖按钮 disabled。
    creating.current = true;
    setSubmitting(true);
    setFormError('');
    try {
      const graph = await (await getOrchestrationApi()).createGraph(payload);
      if (!creating.current) return;
      closeForm();
      openDetail(graph.id);
    } catch (err: unknown) {
      if (creating.current) setFormError(errText(err, t('orch.create.fail')));
    } finally {
      if (creating.current) {
        creating.current = false;
        setSubmitting(false);
      }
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
          <button type="button" className="acf-btn" data-testid="orch-refresh" onClick={refresh}>
            {t('orch.refresh')}
          </button>
          <button
            type="button"
            className="acf-btn"
            data-testid="orch-blueprint-open"
            onClick={() => setBlueprintOpen(true)}
          >
            {isEn ? 'From Blueprint' : '从蓝图创建'}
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

      <EscalationPendingPanel refreshKey={refreshKey} />

      {!loading && graphs === null ? (
        <ErrorBlock
          testId="orch-list-error"
          status={isForbiddenError ? '403' : 'error'}
          title={isForbiddenError ? t('orch.error.forbidden') : t('orch.error.load')}
          description={errText(error, t('orch.error.load'))}
          onRetry={() => setPage(page)}
          retryLabel={t('orch.refresh')}
        />
      ) : graphs === null ? (
        <Skeleton rows={5} />
      ) : (
        <div className="acf-orch-card" data-testid="orch-list-content" aria-busy={loading}>
          <div className="acf-orch-table-scroll" role="region" aria-label={t('orch.title')} tabIndex={0}>
            <table className="acf-orch-table" aria-label={t('orch.title')}>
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
                {graphs.map((row) => (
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
                    <td><GraphStatusLabel status={row.status} /></td>
                    <td>{row.dedupeKey}</td>
                    <td>{displayTime(row.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {graphs.length === 0 ? (
            <div data-testid="orch-list-empty">
              <EmptyHint text={t('orch.empty.title')} />
              <p className="acf-orch-panel__hint">{t('orch.empty.desc')}</p>
            </div>
          ) : (
            <p className="acf-orch-total">{t('orch.total', { total })}</p>
          )}
        </div>
      )}
      <PageNav
        page={page}
        pageSize={PAGE_SIZE}
        total={total}
        busy={loading}
        onChange={setPage}
        label={t('orch.title')}
      />

      <ModalDialog
        open={formOpen}
        title={t('orch.create')}
        confirmLabel={t('orch.form.submit')}
        cancelLabel={t('orch.form.cancel')}
        closeLabel={t('orch.dialog.close')}
        busy={submitting}
        onClose={() => {
          if (!creating.current) closeForm();
        }}
        onConfirm={() => void submitForm()}
        testId="orch-create-dialog"
      >
        <form onSubmit={onFormSubmit} className="acf-orch-form">
          <label htmlFor="orch-form-name">{t('orch.form.name')}</label>
          <input
            id="orch-form-name"
            data-testid="orch-form-name"
            className="acf-input"
            disabled={submitting}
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
            disabled={submitting}
            value={draft.version}
            onChange={(event) => setDraft({ ...draft, version: Number(event.target.value) })}
          />
          <label htmlFor="orch-form-owner">{t('orch.form.ownerEmployeeId')}</label>
          <input
            id="orch-form-owner"
            data-testid="orch-form-owner"
            className="acf-input"
            disabled={submitting}
            value={draft.ownerEmployeeId}
            onChange={(event) => setDraft({ ...draft, ownerEmployeeId: event.target.value })}
          />
          <label htmlFor="orch-form-dedupe">{t('orch.form.dedupeKey')}</label>
          <input
            id="orch-form-dedupe"
            data-testid="orch-form-dedupe"
            className="acf-input"
            disabled={submitting}
            value={draft.dedupeKey}
            onChange={(event) => setDraft({ ...draft, dedupeKey: event.target.value })}
          />
          {formError ? <p className="acf-orch-form__error" role="alert">{formError}</p> : null}
          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </form>
      </ModalDialog>

      {blueprintOpen ? (
        <Suspense fallback={null}>
          <CrewBlueprintWizardModal
            open={blueprintOpen}
            employees={blueprintEmployees}
            onClose={() => setBlueprintOpen(false)}
            onCreated={(graphId) => {
              setBlueprintOpen(false);
              refresh();
              openDetail(graphId);
            }}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
