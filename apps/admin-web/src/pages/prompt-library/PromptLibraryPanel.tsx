/**
 * W6-6 团队提示词库面板。
 *
 * 数据只来自 /api/prompt-templates；归属与可见性由后端按当前用户隔离，前端
 * 不接收 / 传入用户标识。支持卡片 / 表格切换、关键字与分类筛选、我的 / 收藏
 * 过滤、创建 / 编辑抽屉、渲染预览与复制、收藏与克隆。
 *
 * 变量展示一律以服务端返回的 `variables` 为准（编辑抽屉里的即时提取只用于
 * 交互反馈，见 variables.ts 头注）。
 *
 * ALLOW: 卡片/表格双视图 + 筛选 + 收藏 + 克隆 + 渲染预览与编辑抽屉集中在同一面板，拆分属独立重构任务。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Card,
  Checkbox,
  Empty,
  Input,
  Pagination,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, ReloadOutlined, StarFilled, StarOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import {
  archivePromptTemplate,
  clonePromptTemplate,
  favoritePromptTemplate,
  listPromptTemplates,
  unfavoritePromptTemplate,
} from '../../api/prompt-library';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { Modal } from '../../utils/modal';
import { formatDateTime } from '../../utils/timeFormat';
import { visibilityLabel, VISIBILITY_OPTIONS } from './labels';
import PromptTemplateFormDrawer from './PromptTemplateFormDrawer';
import RenderPreviewModal from './RenderPreviewModal';
import type { PromptTemplateView, PromptVisibility } from './types';

const PAGE_SIZE = 12;

type ViewMode = 'cards' | 'table';

export default function PromptLibraryPanel() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const admin = isAdminUser(user);

  const [items, setItems] = useState<PromptTemplateView[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [view, setView] = useState<ViewMode>('cards');
  const [keyword, setKeyword] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [category, setCategory] = useState<string | undefined>();
  const [visibility, setVisibility] = useState<PromptVisibility | undefined>();
  const [mine, setMine] = useState(false);
  const [favorites, setFavorites] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<PromptTemplateView | null>(null);
  const [renderTarget, setRenderTarget] = useState<PromptTemplateView | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await listPromptTemplates(
          {
            q: appliedKeyword || undefined,
            category,
            visibility,
            mine: mine || undefined,
            favorites: favorites || undefined,
            page,
            pageSize: PAGE_SIZE,
          },
          signal,
        );
        if (signal?.aborted) return;
        setItems(data.items);
        setTotal(data.total);
      } catch (err) {
        if (signal?.aborted) return;
        setLoadError(err);
        showApiError(err, t('promptLibrary.loadFailed'));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [appliedKeyword, category, visibility, mine, favorites, page, t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  /** 分类选项：从「当前页可见集合」推导（后端无分类字典端点）。 */
  const categoryOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const item of items) if (item.category) seen.add(item.category);
    return [
      { value: '', label: t('promptLibrary.filter.allCategories') },
      ...[...seen].sort().map((value) => ({ value, label: value })),
    ];
  }, [items, t]);

  const visibilityOptions = useMemo(
    () => [
      { value: '', label: t('promptLibrary.filter.allVisibilities') },
      ...VISIBILITY_OPTIONS.map((value) => ({
        value,
        label: visibilityLabel(t, value),
      })),
    ],
    [t],
  );

  const canManage = useCallback(
    (item: PromptTemplateView) => item.isMine || admin,
    [admin],
  );

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (item: PromptTemplateView) => {
    setEditing(item);
    setFormOpen(true);
  };

  const handleSaved = () => {
    setFormOpen(false);
    setEditing(null);
    void load();
  };

  const handleClone = async (item: PromptTemplateView) => {
    try {
      await clonePromptTemplate(item.id);
      message.success(t('promptLibrary.cloneSuccess'));
      void load();
    } catch (err) {
      showApiError(err);
    }
  };

  const handleArchive = (item: PromptTemplateView) => {
    Modal.confirm({
      title: t('promptLibrary.archiveConfirm.title'),
      content: t('promptLibrary.archiveConfirm.description'),
      okText: t('promptLibrary.archiveConfirm.ok'),
      cancelText: t('promptLibrary.archiveConfirm.cancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await archivePromptTemplate(item.id);
          message.success(t('promptLibrary.archiveSuccess'));
          void load();
        } catch (err) {
          showApiError(err);
        }
      },
    });
  };

  const handleToggleFavorite = async (item: PromptTemplateView) => {
    try {
      const result = item.favorited
        ? await unfavoritePromptTemplate(item.id)
        : await favoritePromptTemplate(item.id);
      setItems((prev) =>
        prev.map((row) =>
          row.id === item.id ? { ...row, favorited: result.favorited } : row,
        ),
      );
      message.success(
        result.favorited
          ? t('promptLibrary.favoriteSuccess')
          : t('promptLibrary.unfavoriteSuccess'),
      );
      // 「只看收藏」下取消收藏后该行应从列表消失，直接重拉。
      if (!result.favorited && favorites) void load();
    } catch (err) {
      showApiError(err);
    }
  };

  /** 渲染成功后把自增后的计数写回当前行（不整表重拉）。 */
  const handleUsed = (id: string) => (usageCount: number) => {
    setItems((prev) =>
      prev.map((row) => (row.id === id ? { ...row, usageCount } : row)),
    );
  };

  const renderActions = (item: PromptTemplateView) => (
    <Space size="small" wrap>
      <Button size="small" onClick={() => setRenderTarget(item)}>
        {t('promptLibrary.action.render')}
      </Button>
      <Button size="small" onClick={() => void handleClone(item)}>
        {t('promptLibrary.action.clone')}
      </Button>
      <Tooltip
        title={
          item.favorited
            ? t('promptLibrary.action.unfavorite')
            : t('promptLibrary.action.favorite')
        }
      >
        <Button
          size="small"
          type="text"
          aria-label={
            item.favorited
              ? t('promptLibrary.action.unfavorite')
              : t('promptLibrary.action.favorite')
          }
          icon={item.favorited ? <StarFilled /> : <StarOutlined />}
          onClick={() => void handleToggleFavorite(item)}
        />
      </Tooltip>
      {canManage(item) ? (
        <>
          <Button size="small" onClick={() => openEdit(item)}>
            {t('promptLibrary.action.edit')}
          </Button>
          <Button size="small" danger onClick={() => handleArchive(item)}>
            {t('promptLibrary.action.archive')}
          </Button>
        </>
      ) : null}
    </Space>
  );

  const metaLine = (item: PromptTemplateView) => (
    <Space size="small" wrap>
      <Tag color={item.visibility === 'private' ? 'default' : 'blue'}>
        {visibilityLabel(t, item.visibility)}
      </Tag>
      {item.category ? <Tag>{item.category}</Tag> : null}
      {item.isMine ? <Tag color="green">{t('promptLibrary.tag.mine')}</Tag> : null}
      <Typography.Text type="secondary">
        {t('promptLibrary.usageCount', { count: item.usageCount })}
      </Typography.Text>
    </Space>
  );

  const columns: ColumnsType<PromptTemplateView> = [
    {
      title: t('promptLibrary.column.title'),
      dataIndex: 'title',
      key: 'title',
      render: (_: unknown, item: PromptTemplateView) => (
        <Space orientation="vertical" size={0}>
          <Typography.Text strong>{item.title}</Typography.Text>
          {metaLine(item)}
        </Space>
      ),
    },
    {
      title: t('promptLibrary.column.category'),
      dataIndex: 'category',
      key: 'category',
      render: (value: string | null) => value ?? '—',
    },
    {
      title: t('promptLibrary.column.visibility'),
      dataIndex: 'visibility',
      key: 'visibility',
      render: (value: PromptVisibility) => visibilityLabel(t, value),
    },
    {
      title: t('promptLibrary.column.usage'),
      dataIndex: 'usageCount',
      key: 'usageCount',
    },
    {
      title: t('promptLibrary.column.updatedAt'),
      dataIndex: 'updatedAt',
      key: 'updatedAt',
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('promptLibrary.column.actions'),
      key: 'actions',
      render: (_: unknown, item: PromptTemplateView) => renderActions(item),
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Card size="small">
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Space wrap>
            <Input.Search
              value={keyword}
              allowClear
              style={{ width: 260 }}
              placeholder={t('promptLibrary.search.placeholder')}
              onChange={(e) => setKeyword(e.target.value)}
              onSearch={(value) => {
                setAppliedKeyword(value.trim());
                setPage(1);
              }}
            />
            <Select
              value={category ?? ''}
              style={{ width: 160 }}
              options={categoryOptions}
              placeholder={t('promptLibrary.filter.category')}
              onChange={(value) => {
                setCategory(value || undefined);
                setPage(1);
              }}
            />
            <Select
              value={visibility ?? ''}
              style={{ width: 150 }}
              options={visibilityOptions}
              placeholder={t('promptLibrary.filter.visibility')}
              onChange={(value) => {
                setVisibility((value || undefined) as PromptVisibility | undefined);
                setPage(1);
              }}
            />
            <Checkbox
              checked={mine}
              onChange={(e) => {
                setMine(e.target.checked);
                setPage(1);
              }}
            >
              {t('promptLibrary.filter.mine')}
            </Checkbox>
            <Checkbox
              checked={favorites}
              onChange={(e) => {
                setFavorites(e.target.checked);
                setPage(1);
              }}
            >
              {t('promptLibrary.filter.favorites')}
            </Checkbox>
          </Space>

          <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
            <Space wrap>
              <Segmented
                aria-label={t('promptLibrary.view.label')}
                value={view}
                onChange={(value) => setView(value as ViewMode)}
                options={[
                  { value: 'cards', label: t('promptLibrary.view.cards') },
                  { value: 'table', label: t('promptLibrary.view.table') },
                ]}
              />
              <Button
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => void load()}
              >
                {t('promptLibrary.filter.refresh')}
              </Button>
              <Typography.Text type="secondary">
                {t('promptLibrary.total', { total })}
              </Typography.Text>
            </Space>
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
              {t('promptLibrary.action.create')}
            </Button>
          </Space>
        </Space>
      </Card>

      {loadError ? (
        <StateError error={loadError} onRetry={() => void load()} />
      ) : loading && items.length === 0 ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
          <Spin />
        </div>
      ) : items.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('promptLibrary.empty')}
        />
      ) : view === 'table' ? (
        <Table<PromptTemplateView>
          rowKey="id"
          size="small"
          columns={columns}
          dataSource={items}
          pagination={false}
          scroll={{ x: 'max-content' }}
        />
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
            gap: 16,
          }}
        >
          {items.map((item) => (
            <Card
              key={item.id}
              size="small"
              title={
                <Space size="small">
                  <span>{item.title}</span>
                  {item.favorited ? <StarFilled style={{ color: '#fadb14' }} /> : null}
                </Space>
              }
              extra={
                <Tooltip
                  title={
                    item.favorited
                      ? t('promptLibrary.action.unfavorite')
                      : t('promptLibrary.action.favorite')
                  }
                >
                  <Button
                    type="text"
                    size="small"
                    aria-label={
                      item.favorited
                        ? t('promptLibrary.action.unfavorite')
                        : t('promptLibrary.action.favorite')
                    }
                    icon={item.favorited ? <StarFilled /> : <StarOutlined />}
                    onClick={() => void handleToggleFavorite(item)}
                  />
                </Tooltip>
              }
            >
              <Space orientation="vertical" size="small" style={{ width: '100%' }}>
                {item.description ? (
                  <Typography.Text type="secondary" ellipsis>
                    {item.description}
                  </Typography.Text>
                ) : null}
                {metaLine(item)}
                <Typography.Paragraph
                  type="secondary"
                  ellipsis={{ rows: 3 }}
                  style={{ marginBottom: 0 }}
                >
                  {item.body}
                </Typography.Paragraph>
                {item.variables.length > 0 ? (
                  <Space size={4} wrap>
                    <Typography.Text type="secondary">
                      {t('promptLibrary.variables.label')}
                    </Typography.Text>
                    {item.variables.map((name) => (
                      <Tag key={name}>{'{{' + name + '}}'}</Tag>
                    ))}
                  </Space>
                ) : (
                  <Typography.Text type="secondary">
                    {t('promptLibrary.variables.none')}
                  </Typography.Text>
                )}
                {renderActions(item)}
              </Space>
            </Card>
          ))}
        </div>
      )}

      {total > PAGE_SIZE ? (
        <Pagination
          current={page}
          pageSize={PAGE_SIZE}
          total={total}
          showSizeChanger={false}
          onChange={setPage}
        />
      ) : null}

      <PromptTemplateFormDrawer
        open={formOpen}
        template={editing}
        onClose={() => {
          setFormOpen(false);
          setEditing(null);
        }}
        onSaved={handleSaved}
      />

      <RenderPreviewModal
        open={renderTarget !== null}
        template={renderTarget}
        onClose={() => setRenderTarget(null)}
        onUsed={handleUsed(renderTarget?.id ?? '')}
      />
    </Space>
  );
}
