/**
 * 数字员工私人记忆中心 v1 · 工作台「私人记忆」抽屉（切片 B）。
 *
 * 受控组件：`employee` 为 null 时不渲染内容；`open` 由页面控制。
 * 数据全部走 `/employees/:id/memories`（JWT 当前用户），不显示 employeeId /
 * memoryId / ownerUserId 等内部标识——用户只需要看见「记住了什么」。
 *
 * 状态机：loading / ready / error；空态区分「没有记忆」与「搜索无结果」，
 * 两种空态都明确「只有你能看见这些记忆」。
 *
 * 结构：主组件只做状态/取数/搜索/删除编排；新增表单与列表/空态拆成同文件
 * 模块级子组件，避免单函数体超过 size-caps 的 300 行阈值。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOutlined,
  DeleteOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { Button, Drawer, Input, Select, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { EmployeeDeskItem } from '../../api/employee-desk';
import {
  createMemory,
  deleteMemory,
  listMemories,
  type CreateMemoryDto,
  type MemoryResponseDto,
} from '../../api/memories';
import StateError from '../StateError';
import { useIsMobile } from '../../hooks/useIsMobile';
import { message } from '../../utils/toast';
import { Modal } from '../../utils/modal';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';

const PAGE_SIZE = 20;
const MAX_CONTENT_LENGTH = 8000;

type LoadState = 'loading' | 'ready' | 'error';
type Sensitivity = NonNullable<CreateMemoryDto['sensitivity']>;

export interface EmployeeMemoryDrawerProps {
  employee: EmployeeDeskItem | null;
  open: boolean;
  onClose: () => void;
}

/** 敏感级 → 词条。逐分支字面量调用，避免动态 t(key) 触发 i18n 缺键守卫。 */
function sensitivityLabel(t: (key: string) => string, value: Sensitivity): string {
  switch (value) {
    case 'public':
      return t('workbench.memory.sensitivity.public');
    case 'sensitive':
      return t('workbench.memory.sensitivity.sensitive');
    default:
      return t('workbench.memory.sensitivity.internal');
  }
}

function sensitivityColor(value: Sensitivity): string {
  if (value === 'public') return 'green';
  if (value === 'sensitive') return 'red';
  return 'blue';
}

interface EmployeeMemoryFormProps {
  content: string;
  sensitivity: Sensitivity;
  submitting: boolean;
  onContentChange: (value: string) => void;
  onSensitivityChange: (value: Sensitivity) => void;
  onSubmit: () => void;
}

/** 新增记忆表单：TextArea maxLength 8000、敏感级默认 internal、trim 非空才可提交。 */
function EmployeeMemoryForm({
  content,
  sensitivity,
  submitting,
  onContentChange,
  onSensitivityChange,
  onSubmit,
}: EmployeeMemoryFormProps) {
  const { t } = useTranslation();
  return (
    <section style={{ marginBottom: 16 }} data-testid="employee-memory-form">
      <div className="cxwb-group-label" style={{ marginBottom: 8 }}>
        <span>{t('workbench.memory.addTitle')}</span>
      </div>
      <Input.TextArea
        aria-label={t('workbench.memory.contentLabel')}
        placeholder={t('workbench.memory.contentPlaceholder')}
        maxLength={MAX_CONTENT_LENGTH}
        showCount
        rows={4}
        value={content}
        onChange={(event) => onContentChange(event.target.value)}
        data-testid="employee-memory-content"
      />
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
        <Select<Sensitivity>
          aria-label={t('workbench.memory.sensitivityLabel')}
          value={sensitivity}
          onChange={onSensitivityChange}
          style={{ width: 120 }}
          data-testid="employee-memory-sensitivity"
          options={[
            { value: 'public', label: t('workbench.memory.sensitivity.public') },
            { value: 'internal', label: t('workbench.memory.sensitivity.internal') },
            { value: 'sensitive', label: t('workbench.memory.sensitivity.sensitive') },
          ]}
        />
        <Button
          type="primary"
          loading={submitting}
          disabled={!content.trim()}
          data-testid="employee-memory-submit"
          onClick={onSubmit}
        >
          {submitting ? t('workbench.memory.adding') : t('workbench.memory.add')}
        </Button>
      </div>
    </section>
  );
}

/** 空态：区分「没有记忆」与「搜索无结果」，两者都必须声明仅本人可见。 */
function EmployeeMemoryEmpty({ searching }: { searching: boolean }) {
  const { t } = useTranslation();
  return (
    <div
      data-testid={searching ? 'employee-memory-empty-search' : 'employee-memory-empty'}
      style={{ padding: '32px 8px', textAlign: 'center', color: 'var(--text-secondary, #888)' }}
    >
      <BookOutlined style={{ fontSize: 28, display: 'block', marginBottom: 8 }} />
      <div style={{ fontSize: 14, marginBottom: 4 }}>
        {searching ? t('workbench.memory.emptySearch') : t('workbench.memory.empty')}
      </div>
      <div style={{ fontSize: 12 }}>{t('workbench.memory.onlyMine')}</div>
    </div>
  );
}

interface EmployeeMemoryListProps {
  items: MemoryResponseDto[];
  total: number;
  state: LoadState;
  error: unknown;
  loadingMore: boolean;
  activeQuery: string;
  onRetry: () => void;
  onLoadMore: () => void;
  onDelete: (memory: MemoryResponseDto) => void;
}

/** 记忆列表 + 加载更多 + loading/error/empty 三态。 */
function EmployeeMemoryList({
  items,
  total,
  state,
  error,
  loadingMore,
  activeQuery,
  onRetry,
  onLoadMore,
  onDelete,
}: EmployeeMemoryListProps) {
  const { t } = useTranslation();

  if (state === 'loading') {
    return (
      <div role="status" data-testid="employee-memory-loading" style={{ padding: 24 }}>
        {t('workbench.memory.loading')}
      </div>
    );
  }
  if (state === 'error') {
    return (
      <div data-testid="employee-memory-error">
        <StateError error={error} title={t('workbench.memory.error')} onRetry={onRetry} />
      </div>
    );
  }
  if (items.length === 0) {
    return <EmployeeMemoryEmpty searching={Boolean(activeQuery)} />;
  }
  return (
    <>
      <ul
        data-testid="employee-memory-list"
        style={{ listStyle: 'none', margin: 0, padding: 0 }}
      >
        {items.map((memory) => (
          <li
            key={memory.id}
            data-testid="employee-memory-item"
            style={{ padding: '10px 0', borderBottom: '1px solid var(--border-color, #f0f0f0)' }}
          >
            <div
              title={memory.content}
              style={{
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                display: '-webkit-box',
                WebkitLineClamp: 3,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
                marginBottom: 6,
              }}
            >
              {memory.content}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Tag color={sensitivityColor(memory.sensitivity)}>
                {sensitivityLabel(t, memory.sensitivity)}
              </Tag>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {formatDateTime(memory.createdAt)}
              </Typography.Text>
              <Button
                type="link"
                danger
                size="small"
                icon={<DeleteOutlined aria-hidden />}
                data-testid="employee-memory-delete"
                onClick={() => onDelete(memory)}
              >
                {t('workbench.memory.delete')}
              </Button>
            </div>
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
            data-testid="employee-memory-load-more"
            onClick={onLoadMore}
          >
            {t('workbench.memory.loadMore')}
          </Button>
        </div>
      ) : null}
    </>
  );
}

export default function EmployeeMemoryDrawer({
  employee,
  open,
  onClose,
}: EmployeeMemoryDrawerProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const employeeId = employee?.employeeId ?? null;

  const [items, setItems] = useState<MemoryResponseDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [state, setState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [content, setContent] = useState('');
  const [sensitivity, setSensitivity] = useState<Sensitivity>('internal');
  const [submitting, setSubmitting] = useState(false);
  const seqRef = useRef(0);

  const loadFirstPage = useCallback(
    (q: string) => {
      if (!employeeId) return;
      const seq = ++seqRef.current;
      setState('loading');
      setLoadError(null);
      void listMemories(employeeId, {
        ...(q ? { q } : {}),
        page: 1,
        pageSize: PAGE_SIZE,
      })
        .then((result) => {
          if (seq !== seqRef.current) return;
          setItems(result.data ?? []);
          setTotal(result.total ?? 0);
          setPage(result.page ?? 1);
          setState('ready');
        })
        .catch((error: unknown) => {
          if (seq !== seqRef.current) return;
          setLoadError(error);
          setState('error');
        });
    },
    [employeeId],
  );

  useEffect(() => {
    if (!open || !employeeId) return;
    seqRef.current += 1;
    setQueryInput('');
    setActiveQuery('');
    setContent('');
    setSensitivity('internal');
    loadFirstPage('');
    return () => {
      // 关闭 / 换员工时让在途响应失效，避免旧员工数据落进新抽屉。
      seqRef.current += 1;
    };
  }, [open, employeeId, loadFirstPage]);

  const applySearch = () => {
    const q = queryInput.trim();
    setActiveQuery(q);
    loadFirstPage(q);
  };

  const clearSearch = () => {
    setQueryInput('');
    setActiveQuery('');
    loadFirstPage('');
  };

  const handleQueryChange = (value: string) => {
    setQueryInput(value);
    // allowClear / 手动删空都恢复全量，不必再点一次搜索。
    if (!value && activeQuery) {
      setActiveQuery('');
      loadFirstPage('');
    }
  };

  const loadMore = () => {
    if (!employeeId || loadingMore || items.length >= total) return;
    const seq = seqRef.current;
    const nextPage = page + 1;
    setLoadingMore(true);
    void listMemories(employeeId, {
      ...(activeQuery ? { q: activeQuery } : {}),
      page: nextPage,
      pageSize: PAGE_SIZE,
    })
      .then((result) => {
        if (seq !== seqRef.current) return;
        setItems((prev) => [...prev, ...(result.data ?? [])]);
        setTotal(result.total ?? 0);
        setPage(result.page ?? nextPage);
      })
      .catch((error: unknown) => {
        if (seq !== seqRef.current) return;
        showApiError(error, t('workbench.memory.error'));
      })
      .finally(() => {
        // 即使这次加载已被新搜索/刷新取代，也要清掉 loading 态，避免按钮永久转圈。
        setLoadingMore(false);
      });
  };

  const submit = () => {
    const trimmed = content.trim();
    if (!employeeId || !trimmed || submitting) return;
    setSubmitting(true);
    void createMemory(employeeId, { content: trimmed, sensitivity })
      .then(() => {
        setContent('');
        setSensitivity('internal');
        message.success(t('workbench.memory.added'));
        loadFirstPage(activeQuery);
      })
      .catch((error: unknown) => {
        showApiError(error, t('workbench.memory.addFail'));
      })
      .finally(() => setSubmitting(false));
  };

  const confirmDelete = (memory: MemoryResponseDto) => {
    Modal.confirm({
      title: t('workbench.memory.deleteConfirmTitle'),
      content: t('workbench.memory.deleteConfirmDesc'),
      okText: t('workbench.memory.deleteOk'),
      cancelText: t('workbench.memory.deleteCancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteMemory(memory.id);
          message.success(t('workbench.memory.deleted'));
          loadFirstPage(activeQuery);
        } catch (error) {
          showApiError(error, t('workbench.memory.deleteFail'));
          // 失败时让确认框保持打开，用户可取消或重试；抽屉也不关闭。
          throw error;
        }
      },
    });
  };

  return (
    <Drawer
      rootClassName="cxwb-memory-drawer"
      open={open && employee !== null}
      onClose={onClose}
      title={t('workbench.memory.title')}
      size={isMobile ? '100%' : 520}
      destroyOnHidden
    >
      {employee === null ? null : (
        <div data-testid="employee-memory-drawer">
          <Typography.Paragraph type="secondary" style={{ marginBottom: 16 }}>
            {t('workbench.memory.desc')}
          </Typography.Paragraph>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
            <Input
              data-testid="employee-memory-search"
              aria-label={t('workbench.memory.searchPlaceholder')}
              placeholder={t('workbench.memory.searchPlaceholder')}
              value={queryInput}
              allowClear
              onChange={(event) => handleQueryChange(event.target.value)}
              onPressEnter={applySearch}
            />
            <Button
              icon={<SearchOutlined aria-hidden />}
              data-testid="employee-memory-search-submit"
              onClick={applySearch}
            >
              {t('workbench.memory.search')}
            </Button>
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              minHeight: 24,
              marginBottom: 8,
            }}
          >
            <Typography.Text type="secondary" data-testid="employee-memory-total">
              {t('workbench.memory.total', { count: total })}
            </Typography.Text>
            {activeQuery ? (
              <Button
                type="link"
                size="small"
                data-testid="employee-memory-clear"
                onClick={clearSearch}
              >
                {t('workbench.memory.clear')}
              </Button>
            ) : null}
          </div>

          <EmployeeMemoryForm
            content={content}
            sensitivity={sensitivity}
            submitting={submitting}
            onContentChange={setContent}
            onSensitivityChange={setSensitivity}
            onSubmit={submit}
          />

          <EmployeeMemoryList
            items={items}
            total={total}
            state={state}
            error={loadError}
            loadingMore={loadingMore}
            activeQuery={activeQuery}
            onRetry={() => loadFirstPage(activeQuery)}
            onLoadMore={loadMore}
            onDelete={confirmDelete}
          />
        </div>
      )}
    </Drawer>
  );
}
