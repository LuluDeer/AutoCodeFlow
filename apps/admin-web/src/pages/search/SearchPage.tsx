/**
 * W6-5 全局搜索页面（路由 `/search?q=`，由 Lead 收口时注册）。
 *
 * URL 是**唯一事实源**：`q` / `types` 从 query string 读取，提交搜索或改筛选
 * 时写回 URL。这样顶栏入口、外部深链、浏览器前进后退共用同一条路径，不需要
 * 组件内再维护一份查询状态（只保留输入框草稿）。
 *
 * 取数只走 `GET /api/search`；越权收窄由后端按当前 JWT 用户完成，前端不做
 * 二次过滤——前端过滤会给人「看不见就是没有」的错觉，而后端才是权限边界。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Card, Empty, Listy, Segmented, Select, Space, Spin, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';

import { searchAll } from '../../api/search';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { formatDateTime } from '../../utils/timeFormat';
import GlobalSearchInput from './GlobalSearchInput';
import {
  applySearchQuickFilter,
  quickFilterFromTypes,
  typesForQuickFilter,
  type SearchQuickFilter,
} from './searchQuickFilter';
import {
  SEARCH_DEFAULT_LIMIT,
  SEARCH_MIN_QUERY_LENGTH,
  SEARCH_TYPES,
  type SearchItem,
  type SearchResponse,
  type SearchType,
} from './types';

type Translate = ReturnType<typeof useTranslation>['t'];

/** `?types=` 解析：缺失 / 全不合法 ⇒ 全部类型（与后端 parseSearchTypes 同口径）。 */
function parseTypes(raw: string | null): SearchType[] {
  if (!raw) return [...SEARCH_TYPES];
  const wanted = new Set(raw.split(',').map((token) => token.trim()));
  const picked = SEARCH_TYPES.filter((type) => wanted.has(type));
  return picked.length > 0 ? picked : [...SEARCH_TYPES];
}

/**
 * 类型标签用 **switch 里的静态键**，不用 `t(\`globalSearch.type.${type}\`)`：
 * i18n-key-check 对动态键只能按文件登记豁免，静态键可被缺键守卫直接核对。
 */
function typeLabel(type: SearchType, t: Translate): string {
  switch (type) {
    case 'tasks':
      return t('globalSearch.type.tasks');
    case 'sops':
      return t('globalSearch.type.sops');
    case 'employees':
      return t('globalSearch.type.employees');
    case 'kbDocs':
      return t('globalSearch.type.kbDocs');
    case 'sessions':
      return t('globalSearch.type.sessions');
    case 'skills':
      return t('globalSearch.type.skills');
    case 'projects':
      return t('globalSearch.type.projects');
  }
}

/**
 * 单条结果行：antd 6.6 起 List 已废弃（Listy 取代，且无 List.Item 子形态），
 * 行布局在这里显式复刻——左侧标题 + 副标题，右侧更新时间（与迁移前视觉一致）。
 */
function ResultRow({ item }: { item: SearchItem }) {
  const { t } = useTranslation();
  return (
    <div
      data-testid={`search-item-${item.id}`}
      style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, padding: '4px 0' }}
    >
      <div style={{ minWidth: 0 }}>
        <Link to={item.href}>{item.title}</Link>
        {item.subtitle ? (
          <Typography.Text
            type="secondary"
            style={{ display: 'block', fontSize: 12, wordBreak: 'break-all' }}
          >
            {item.subtitle}
          </Typography.Text>
        ) : null}
      </div>
      <Typography.Text type="secondary" style={{ whiteSpace: 'nowrap', fontSize: 12 }}>
        {t('globalSearch.updatedAt', { time: formatDateTime(item.updatedAt) })}
      </Typography.Text>
    </div>
  );
}

export default function SearchPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();

  const query = (searchParams.get('q') ?? '').trim();
  const typesParam = searchParams.get('types') ?? '';
  const types = useMemo(() => parseTypes(typesParam), [typesParam]);
  const quickFilter = useMemo(() => quickFilterFromTypes(types), [types]);

  const [draft, setDraft] = useState(query);
  const [data, setData] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [retryToken, setRetryToken] = useState(0);

  // URL → 输入框（外部深链 / 后退时草稿跟随；输入过程中不反向写 URL）。
  useEffect(() => {
    setDraft(query);
  }, [query]);

  const pushQuery = useCallback(
    (nextQuery: string, nextTypes: SearchType[]) => {
      const params = new URLSearchParams();
      const trimmed = nextQuery.trim();
      if (trimmed) params.set('q', trimmed);
      // 全选 = 缺省，不写进 URL（链接更短，且与后端缺省语义一致）。
      if (nextTypes.length > 0 && nextTypes.length < SEARCH_TYPES.length) {
        params.set('types', nextTypes.join(','));
      }
      setSearchParams(params);
    },
    [setSearchParams],
  );

  const handleSubmit = useCallback(
    (value: string) => {
      pushQuery(value, types);
    },
    [pushQuery, types],
  );

  const handleTypesChange = useCallback(
    (next: string[]) => {
      const picked = SEARCH_TYPES.filter((type) => next.includes(type));
      pushQuery(query, picked);
    },
    [pushQuery, query],
  );

  useEffect(() => {
    if (query.length < SEARCH_MIN_QUERY_LENGTH) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    searchAll(
      {
        q: query,
        types: types.length < SEARCH_TYPES.length ? types.join(',') : undefined,
        limit: SEARCH_DEFAULT_LIMIT,
      },
      controller.signal,
    )
      .then((response) => {
        if (controller.signal.aborted) return;
        setData(response);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err);
        setLoading(false);
      });
    return () => controller.abort();
  }, [query, types, retryToken]);

  const visibleGroups = useMemo(
    () => applySearchQuickFilter(data?.groups ?? [], quickFilter ?? 'all'),
    [data, quickFilter],
  );

  const showMinHint = query.length < SEARCH_MIN_QUERY_LENGTH;
  const showGroups = !loading && !error && data !== null;

  return (
    <div data-testid="search-page">
      <PageHeader
        title={t('globalSearch.title')}
        description={t('globalSearch.description')}
      />
      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        <Space wrap align="start">
          <GlobalSearchInput
            value={draft}
            onChange={setDraft}
            onSubmit={handleSubmit}
            size="large"
            testId="search-page-input"
            className="acf-global-search-input"
          />
          <Button size="large" type="primary" onClick={() => handleSubmit(draft)}>
            {t('globalSearch.searchLabel')}
          </Button>
          <Select
            mode="multiple"
            allowClear
            value={types}
            onChange={handleTypesChange}
            options={SEARCH_TYPES.map((type) => ({
              value: type,
              label: typeLabel(type, t),
            }))}
            aria-label={t('globalSearch.typesLabel')}
            data-testid="search-type-filter"
            style={{ minWidth: 260 }}
          />
        </Space>

        <div data-testid="search-quick-filter">
            <Segmented
              aria-label={t('globalSearch.quickFilterLabel')}
              value={quickFilter ?? undefined}
              options={[
                { value: 'all', label: t('globalSearch.quickFilter.all') },
                ...SEARCH_TYPES.map((type) => ({ value: type, label: typeLabel(type, t) })),
              ]}
              onChange={(value) => handleTypesChange(typesForQuickFilter(value as SearchQuickFilter))}
            />
        </div>

        {showMinHint && (
          <Alert
            type="info"
            showIcon
            data-testid="search-min-hint"
            title={t('globalSearch.minLengthHint', {
              min: SEARCH_MIN_QUERY_LENGTH,
            })}
          />
        )}

        {error !== null && (
          <StateError
            error={error}
            title={t('globalSearch.loadFailed')}
            onRetry={() => setRetryToken((token) => token + 1)}
          />
        )}

        {loading && <Spin data-testid="search-loading" />}

        {showGroups &&
          (visibleGroups.length === 0 ? (
            <Empty
              data-testid="search-empty"
              description={
                <Space orientation="vertical" size={4}>
                  <span>{t('globalSearch.empty')}</span>
                  <Typography.Text type="secondary">
                    {t('globalSearch.emptyHint')}
                  </Typography.Text>
                </Space>
              }
            />
          ) : (
            <Space orientation="vertical" size={16} style={{ width: '100%' }}>
              {data.truncated && (
                <Alert
                  type="warning"
                  showIcon
                  title={t('globalSearch.truncatedHint', {
                    limit: SEARCH_DEFAULT_LIMIT,
                  })}
                />
              )}
              {visibleGroups.map((group) => (
                <Card
                  key={group.type}
                  size="small"
                  title={typeLabel(group.type, t)}
                  extra={<Tag>{group.items.length}</Tag>}
                  data-testid={`search-group-${group.type}`}
                >
                  <Listy
                    rowKey="id"
                    items={group.items}
                    itemRender={(item) => <ResultRow item={item} />}
                  />
                </Card>
              ))}
            </Space>
          ))}
      </Space>
    </div>
  );
}
