/**
 * W4-2 「我的待办」聚合中心：跨审批 / 委派 / 工作项 / 临期凭据 / 订阅死信 / 移交
 * 确认统一汇总；分类 Tab 过滤、严重度排序、分页翻页，部分数据源降级时温和提示。
 *
 * 数据只来自 GET /api/me/todo；不合成他人待办、不伪造归属。
 */
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Pagination, Space } from 'antd';
import { AppstoreOutlined, CheckCircleOutlined, InboxOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import PageHeader from '../../components/PageHeader';
import PageSkeleton from '../../components/PageSkeleton';
import StateError from '../../components/StateError';
import StateBlock from '../../components/feedback/StateBlock';
import { listMyTodo } from './api';
import TodoItemCard from './TodoItemCard';
import TodoKindTabs, { type TodoTabKey } from './TodoKindTabs';
import type { MyTodoItem, MyTodoKind, MyTodoPartialError } from './types';
import '../../styles/ux-approval-urgency.css';
import './my-todo.css';

const PAGE_SIZE = 20;

type LoadState = 'loading' | 'ready' | 'error';

export default function MyTodoPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const [active, setActive] = useState<TodoTabKey>('all');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<MyTodoItem[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<Partial<Record<MyTodoKind, number>>>({});
  const [degradedSources, setDegradedSources] = useState<string[]>([]);
  const [partialErrors, setPartialErrors] = useState<MyTodoPartialError[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setState('loading');
      setLoadError(null);
      try {
        const data = await listMyTodo(
          {
            kind: active === 'all' ? undefined : active,
            limit: PAGE_SIZE,
            offset: (page - 1) * PAGE_SIZE,
          },
          signal,
        );
        setRows(data.items);
        setTotal(data.total);
        setCounts(data.counts);
        setDegradedSources(data.degradedSources);
        setPartialErrors(data.partialErrors);
        setState('ready');
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
        setState('error');
      }
    },
    [active, page],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const handleTabChange = useCallback((key: TodoTabKey) => {
    setActive(key);
    setPage(1);
  }, []);

  const showDegraded = state === 'ready' && degradedSources.length > 0;

  return (
    <div className="my-todo-page">
      <PageHeader title={t('myTodo.title')} description={t('myTodo.description')} />

      {showDegraded ? (
        <Alert
          type="warning"
          showIcon
          className="my-todo-degraded"
          title={t('myTodo.degradedTitle')}
          description={
            partialErrors.length > 0
              ? partialErrors.map((err) => err.source).join(t('common.listSep.comma'))
              : t('myTodo.degradedDesc')
          }
        />
      ) : null}

      <TodoKindTabs counts={counts} active={active} onChange={handleTabChange} />

      {state === 'error' ? (
        <StateError error={loadError} onRetry={() => void load()} />
      ) : state === 'loading' ? (
        <div className="my-todo-skeleton-wrap" data-testid="my-todo-loading">
          <PageSkeleton variant="cards" rows={4} />
        </div>
      ) : rows.length === 0 ? (
        <div className="my-todo-empty-surface" data-testid="my-todo-empty">
          <StateBlock
            tone="success"
            size="md"
            dataKind="zero"
            icon={<CheckCircleOutlined style={{ fontSize: 32 }} />}
            title={t('myTodo.empty')}
            description={t('myTodo.emptyDesc')}
            actions={
              <Space wrap size="small">
                <Button
                  type="primary"
                  icon={<AppstoreOutlined aria-hidden />}
                  data-testid="my-todo-empty-workbench"
                  onClick={() => navigate('/workbench')}
                >
                  {t('myTodo.emptyActionWorkbench')}
                </Button>
                <Button
                  icon={<InboxOutlined aria-hidden />}
                  data-testid="my-todo-empty-inbox"
                  onClick={() => navigate('/inbox')}
                >
                  {t('myTodo.emptyActionInbox')}
                </Button>
              </Space>
            }
          />
        </div>
      ) : (
        <>
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            {rows.map((item) => (
              <TodoItemCard key={item.id} item={item} />
            ))}
          </Space>
          {total > PAGE_SIZE ? (
            <div className="my-todo-pagination">
              <Pagination
                current={page}
                pageSize={PAGE_SIZE}
                total={total}
                onChange={setPage}
              />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
