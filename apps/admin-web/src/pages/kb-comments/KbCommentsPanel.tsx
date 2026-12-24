/**
 * W7-7：知识库文档评论与批注面板。
 *
 * 数据只来自 `/api/kb-comments`（后端按当前 JWT 用户隔离写权限）；支持按
 * 文档 id / 状态 / 只看我的过滤、新建评论与一层回复、@ 提及（逗号分隔用户 id）、
 * 解决 / 重开 / 编辑 / 删除。回复按父评论分组展示，可展开 / 收起。
 * 文案全走 i18n（unit `kbComments`）。
 *
 * ALLOW: 过滤条 + 统计卡 + 评论卡片树 + 新建/编辑/回复抽屉集中在同一面板，
 * 拆分属独立重构任务。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Card,
  Col,
  Drawer,
  Empty,
  Input,
  Pagination,
  Popconfirm,
  Row,
  Select,
  Space,
  Spin,
  Statistic,
  Switch,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { isAdminUser, useAuthStore } from '../../store/auth';
import {
  createKbComment,
  deleteKbComment,
  getKbCommentAnnotationSummary,
  getKbCommentSummary,
  listKbComments,
  reopenKbComment,
  resolveKbComment,
  updateKbComment,
} from '../../api/kbComments';
import {
  KB_COMMENT_STATUSES,
  type KbAnnotationSummary,
  type KbCommentListItem,
  type KbCommentSortMode,
  type KbCommentStatus,
  type KbCommentSummary,
} from './types';

const PAGE_SIZE = 100;

type StatusFilter = KbCommentStatus | 'all';
type DrawerMode = 'create' | 'edit' | 'reply';

export default function KbCommentsPanel() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const admin = isAdminUser(user);

  const [docIdInput, setDocIdInput] = useState('');
  const [activeDocId, setActiveDocId] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [mine, setMine] = useState(false);
  const [sortMode, setSortMode] = useState<KbCommentSortMode>('unresolvedFirst');
  const [page, setPage] = useState(1);
  const [reloadSeq, setReloadSeq] = useState(0);

  const [rows, setRows] = useState<KbCommentListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<KbCommentSummary | null>(null);
  const [annotationSummary, setAnnotationSummary] =
    useState<KbAnnotationSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<DrawerMode>('create');
  const [drawerDocId, setDrawerDocId] = useState('');
  const [editing, setEditing] = useState<KbCommentListItem | null>(null);
  const [replyParent, setReplyParent] = useState<KbCommentListItem | null>(null);
  const [formContent, setFormContent] = useState('');
  const [formAnchor, setFormAnchor] = useState('');
  const [formMentions, setFormMentions] = useState('');
  const [saving, setSaving] = useState(false);

  const reload = useCallback(() => {
    setReloadSeq((value) => value + 1);
  }, []);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await listKbComments(
          {
            docId: activeDocId.trim() || undefined,
            status: statusFilter === 'all' ? undefined : statusFilter,
            mine: mine || undefined,
            page,
            pageSize: PAGE_SIZE,
          },
          signal,
        );
        if (signal?.aborted) return;
        setRows(data.items);
        setTotal(data.total);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
        showApiError(error, t('kbComments.loadFailed'));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [activeDocId, statusFilter, mine, page, t],
  );

  const loadSummary = useCallback(
    async (signal?: AbortSignal) => {
      const docId = activeDocId.trim();
      if (!docId) {
        setSummary(null);
        return;
      }
      try {
        const data = await getKbCommentSummary(docId, signal);
        if (!signal?.aborted) setSummary(data);
      } catch {
        // 统计失败不遮蔽列表：列表自身有错误态与重试。
        if (!signal?.aborted) setSummary(null);
      }
    },
    [activeDocId],
  );

  const loadAnnotationSummary = useCallback(
    async (signal?: AbortSignal) => {
      const docId = activeDocId.trim();
      if (!docId) {
        setAnnotationSummary(null);
        return;
      }
      try {
        const data = await getKbCommentAnnotationSummary(docId, signal);
        if (!signal?.aborted) setAnnotationSummary(data);
      } catch {
        // 健康度统计失败不遮蔽列表：列表自身有错误态与重试。
        if (!signal?.aborted) setAnnotationSummary(null);
      }
    },
    [activeDocId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    void loadSummary(controller.signal);
    void loadAnnotationSummary(controller.signal);
    return () => controller.abort();
  }, [load, loadSummary, loadAnnotationSummary, reloadSeq]);

  const handleQuery = useCallback(() => {
    setActiveDocId(docIdInput.trim());
    setPage(1);
    setExpandedIds({});
    reload();
  }, [docIdInput, reload]);

  const handleRefresh = useCallback(() => {
    reload();
  }, [reload]);

  const grouped = useMemo(() => {
    const knownIds = new Set(rows.map((row) => row.id));
    const byParent = new Map<string, KbCommentListItem[]>();
    const topLevel: KbCommentListItem[] = [];
    for (const row of rows) {
      if (row.parentId && knownIds.has(row.parentId)) {
        const list = byParent.get(row.parentId) ?? [];
        list.push(row);
        byParent.set(row.parentId, list);
      } else {
        topLevel.push(row);
      }
    }
    const comparator = (a: KbCommentListItem, b: KbCommentListItem) =>
      sortMode === 'unresolvedFirst'
        ? Number(b.status === 'open') - Number(a.status === 'open') ||
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        : new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    topLevel.sort(comparator);
    for (const list of byParent.values()) list.sort(comparator);
    return { topLevel, byParent };
  }, [rows, sortMode]);

  const toggleExpand = useCallback((id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const openCreate = useCallback(() => {
    const docId = activeDocId.trim() || docIdInput.trim();
    if (!docId) {
      message.error(t('kbComments.docIdRequired'));
      return;
    }
    setDrawerMode('create');
    setDrawerDocId(docId);
    setEditing(null);
    setReplyParent(null);
    setFormContent('');
    setFormAnchor('');
    setFormMentions('');
    setDrawerOpen(true);
  }, [activeDocId, docIdInput, t]);

  const openEdit = useCallback((row: KbCommentListItem) => {
    setDrawerMode('edit');
    setDrawerDocId(row.docId);
    setEditing(row);
    setReplyParent(null);
    setFormContent(row.content);
    setFormAnchor(row.anchor ?? '');
    setFormMentions('');
    setDrawerOpen(true);
  }, []);

  const openReply = useCallback((row: KbCommentListItem) => {
    setDrawerMode('reply');
    setDrawerDocId(row.docId);
    setEditing(null);
    setReplyParent(row);
    setFormContent('');
    setFormAnchor('');
    setFormMentions('');
    setDrawerOpen(true);
  }, []);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    setEditing(null);
    setReplyParent(null);
  }, []);

  const handleSubmit = useCallback(async () => {
    const content = formContent.trim();
    if (!content) {
      message.error(t('kbComments.form.contentRequired'));
      return;
    }
    const anchor = formAnchor.trim() || null;
    const mentionUserIds = formMentions
      .split(/[,\n，]/)
      .map((item) => item.trim())
      .filter(Boolean);

    setSaving(true);
    try {
      if (drawerMode === 'create') {
        await createKbComment({
          docId: drawerDocId,
          content,
          anchor,
          mentionUserIds,
        });
        message.success(t('kbComments.createSuccess'));
      } else if (drawerMode === 'edit' && editing) {
        await updateKbComment(editing.id, { content, anchor });
        message.success(t('kbComments.updateSuccess'));
      } else if (drawerMode === 'reply' && replyParent) {
        await createKbComment({
          docId: replyParent.docId,
          parentId: replyParent.id,
          content,
          anchor,
          mentionUserIds,
        });
        message.success(t('kbComments.createSuccess'));
      }
      closeDrawer();
      reload();
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setSaving(false);
    }
  }, [
    closeDrawer,
    drawerDocId,
    drawerMode,
    editing,
    formAnchor,
    formContent,
    formMentions,
    reload,
    replyParent,
    t,
  ]);

  const handleResolve = useCallback(
    async (row: KbCommentListItem) => {
      try {
        await resolveKbComment(row.id);
        message.success(t('kbComments.resolveSuccess'));
        reload();
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [reload, t],
  );

  const handleReopen = useCallback(
    async (row: KbCommentListItem) => {
      try {
        await reopenKbComment(row.id);
        message.success(t('kbComments.reopenSuccess'));
        reload();
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [reload, t],
  );

  const handleDelete = useCallback(
    async (row: KbCommentListItem) => {
      try {
        await deleteKbComment(row.id);
        message.success(t('kbComments.deleteSuccess'));
        reload();
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [reload, t],
  );

  const drawerTitle =
    drawerMode === 'edit'
      ? t('kbComments.editTitle')
      : drawerMode === 'reply'
        ? t('kbComments.replyTitle')
        : t('kbComments.createTitle');

  const renderComment = (row: KbCommentListItem, isReply: boolean) => {
    const canManage = admin || (user != null && String(user.id) === row.authorUserId);
    const replies = grouped.byParent.get(row.id) ?? [];
    const replyCount = Math.max(row.replyCount ?? 0, replies.length);
    const expanded = expandedIds[row.id] === true;
    const showReplyToggle = !isReply && replyCount > 0;
    const canReply = !isReply && row.parentId === null;

    return (
      <Card
        key={row.id}
        size="small"
        style={{ marginBottom: 12, marginLeft: isReply ? 24 : 0 }}
      >
        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          <Space wrap size="small">
            <Tag color={row.status === 'resolved' ? 'green' : 'gold'}>
              {t(
                row.status === 'resolved'
                  ? 'kbComments.status.resolved'
                  : 'kbComments.status.open',
              )}
            </Tag>
            {!activeDocId ? <Tag>{row.docId}</Tag> : null}
            {row.parentId ? (
              <Tag>
                {isReply
                  ? t('kbComments.replyTo', { id: row.parentId })
                  : t('kbComments.replyToMissing')}
              </Tag>
            ) : null}
            {row.anchor ? (
              <Tag color="blue">
                {t('kbComments.anchorLabel')}: {row.anchor}
              </Tag>
            ) : (
              <Typography.Text type="secondary">
                {t('kbComments.anchorMissing')}
              </Typography.Text>
            )}
            <Typography.Text type="secondary">#{row.authorUserId}</Typography.Text>
            <Typography.Text type="secondary">
              {formatDateTime(row.createdAt)}
            </Typography.Text>
            {row.status === 'resolved' && row.resolvedByUserId ? (
              <Typography.Text type="secondary">
                {t('kbComments.resolvedBy', { id: row.resolvedByUserId })}
              </Typography.Text>
            ) : null}
          </Space>

          <Typography.Paragraph style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>
            {row.content}
          </Typography.Paragraph>

          {row.mentionUserIds.length > 0 ? (
            <Space wrap size={4}>
              <Typography.Text type="secondary">
                {t('kbComments.mentionsLabel')}:
              </Typography.Text>
              {row.mentionUserIds.map((uid) => (
                <Tag key={uid}>@{uid}</Tag>
              ))}
            </Space>
          ) : null}

          <Space wrap size="small">
            {canReply ? (
              <Button size="small" onClick={() => openReply(row)}>
                {t('kbComments.replyLabel')}
              </Button>
            ) : null}
            {canManage && row.status === 'open' ? (
              <Button size="small" onClick={() => openEdit(row)}>
                {t('kbComments.editLabel')}
              </Button>
            ) : null}
            {canManage && row.status === 'open' ? (
              <Popconfirm
                title={t('kbComments.resolveLabel')}
                okText={t('kbComments.resolveLabel')}
                cancelText={t('kbComments.cancelLabel')}
                onConfirm={() => void handleResolve(row)}
              >
                <Button size="small">{t('kbComments.resolveLabel')}</Button>
              </Popconfirm>
            ) : null}
            {canManage && row.status === 'resolved' ? (
              <Button size="small" onClick={() => void handleReopen(row)}>
                {t('kbComments.reopenLabel')}
              </Button>
            ) : null}
            {canManage ? (
              <Popconfirm
                title={t('kbComments.deleteConfirm')}
                okText={t('kbComments.deleteLabel')}
                cancelText={t('kbComments.cancelLabel')}
                onConfirm={() => void handleDelete(row)}
              >
                <Button size="small" danger>
                  {t('kbComments.deleteLabel')}
                </Button>
              </Popconfirm>
            ) : null}
            {showReplyToggle ? (
              <Button size="small" type="link" onClick={() => toggleExpand(row.id)}>
                {expanded
                  ? t('kbComments.repliesHide')
                  : t('kbComments.repliesShow', { count: replyCount })}
              </Button>
            ) : null}
          </Space>

          {showReplyToggle && expanded && replies.length > 0 ? (
            <div>{replies.map((reply) => renderComment(reply, true))}</div>
          ) : null}
        </Space>
      </Card>
    );
  };

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap size="middle">
        <Input
          value={docIdInput}
          onChange={(event) => setDocIdInput(event.target.value)}
          onPressEnter={handleQuery}
          placeholder={t('kbComments.docIdPlaceholder')}
          aria-label={t('kbComments.docIdLabel')}
          style={{ width: 340 }}
          allowClear
        />
        <Button onClick={handleQuery}>{t('kbComments.loadLabel')}</Button>
        <Select<StatusFilter>
          value={statusFilter}
          onChange={(value) => {
            setStatusFilter(value);
            setPage(1);
            setExpandedIds({});
          }}
          options={[
            { value: 'all', label: t('kbComments.allStatuses') },
            ...KB_COMMENT_STATUSES.map((status) => ({
              value: status,
              label: t(
                status === 'resolved'
                  ? 'kbComments.status.resolved'
                  : 'kbComments.status.open',
              ),
            })),
          ]}
          style={{ minWidth: 150 }}
          aria-label={t('kbComments.statusFilter')}
        />
        <Select<KbCommentSortMode>
          value={sortMode}
          onChange={(value) => {
            setSortMode(value);
            setPage(1);
            setExpandedIds({});
          }}
          options={[
            {
              value: 'unresolvedFirst',
              label: t('kbComments.sort.unresolvedFirst'),
            },
            {
              value: 'newestFirst',
              label: t('kbComments.sort.newestFirst'),
            },
          ]}
          style={{ minWidth: 150 }}
          aria-label={t('kbComments.sortLabel')}
        />
        <Space size="small">
          <Switch
            checked={mine}
            onChange={(checked) => {
              setMine(checked);
              setPage(1);
              setExpandedIds({});
            }}
            aria-label={t('kbComments.mineOnly')}
          />
          <Typography.Text>{t('kbComments.mineOnly')}</Typography.Text>
        </Space>
        <Button icon={<ReloadOutlined />} onClick={handleRefresh}>
          {t('kbComments.refreshLabel')}
        </Button>
        <Button type="primary" onClick={openCreate}>
          {t('kbComments.createLabel')}
        </Button>
      </Space>

      {activeDocId ? (
        <>
          <Card size="small" title={t('kbComments.annotationHealth.title')}>
            <Row gutter={16}>
              <Col xs={8} md={8}>
                <Statistic
                  title={t('kbComments.annotationHealth.open')}
                  value={annotationSummary?.open ?? 0}
                />
              </Col>
              <Col xs={8} md={8}>
                <Statistic
                  title={t('kbComments.annotationHealth.stale')}
                  value={annotationSummary?.staleAnchors ?? 0}
                />
              </Col>
              <Col xs={8} md={8}>
                <Statistic
                  title={t('kbComments.annotationHealth.needsAttention')}
                  value={annotationSummary?.needsAttention ?? 0}
                />
              </Col>
            </Row>
          </Card>
          <Row gutter={16}>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic
                title={t('kbComments.summary.total')}
                value={summary?.total ?? 0}
              />
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic
                title={t('kbComments.summary.open')}
                value={summary?.open ?? 0}
              />
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic
                title={t('kbComments.summary.resolved')}
                value={summary?.resolved ?? 0}
              />
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic
                title={t('kbComments.summary.participants')}
                value={summary?.participants ?? 0}
              />
            </Card>
          </Col>
        </Row>
        </>
      ) : null}

      {loadError ? (
        <StateError error={loadError} onRetry={handleRefresh} />
      ) : loading ? (
        <div style={{ textAlign: 'center', padding: 40 }}>
          <Spin />
        </div>
      ) : grouped.topLevel.length === 0 ? (
        <Empty description={t('kbComments.empty')} />
      ) : (
        <>
          <div>{grouped.topLevel.map((row) => renderComment(row, false))}</div>
          {total > PAGE_SIZE ? (
            <Pagination
              current={page}
              pageSize={PAGE_SIZE}
              total={total}
              onChange={(nextPage) => {
                setPage(nextPage);
                setExpandedIds({});
              }}
              showTotal={(count) => t('kbComments.totalItems', { total: count })}
            />
          ) : null}
        </>
      )}

      <Drawer
        open={drawerOpen}
        size="large"
        title={drawerTitle}
        onClose={closeDrawer}
        footer={
          <Space>
            <Button onClick={closeDrawer}>{t('kbComments.cancelLabel')}</Button>
            <Button type="primary" loading={saving} onClick={() => void handleSubmit()}>
              {t('kbComments.saveLabel')}
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <div>
            <Typography.Text type="secondary">
              {t('kbComments.form.docId')}
            </Typography.Text>
            <div>{drawerDocId}</div>
          </div>
          {drawerMode === 'reply' && replyParent ? (
            <div>
              <Typography.Text type="secondary">
                {t('kbComments.form.parent')}
              </Typography.Text>
              <div>{t('kbComments.replyTo', { id: replyParent.id })}</div>
            </div>
          ) : null}
          <div>
            <Typography.Text type="secondary">
              {t('kbComments.form.content')}
            </Typography.Text>
            <Input.TextArea
              rows={6}
              value={formContent}
              onChange={(event) => setFormContent(event.target.value)}
              placeholder={t('kbComments.form.contentPlaceholder')}
              aria-label={t('kbComments.form.content')}
              maxLength={10000}
            />
          </div>
          <div>
            <Typography.Text type="secondary">
              {t('kbComments.form.anchor')}
            </Typography.Text>
            <Input
              value={formAnchor}
              onChange={(event) => setFormAnchor(event.target.value)}
              placeholder={t('kbComments.form.anchorPlaceholder')}
              aria-label={t('kbComments.form.anchor')}
              maxLength={500}
            />
          </div>
          {drawerMode !== 'edit' ? (
            <div>
              <Typography.Text type="secondary">
                {t('kbComments.form.mentions')}
              </Typography.Text>
              <Input
                value={formMentions}
                onChange={(event) => setFormMentions(event.target.value)}
                placeholder={t('kbComments.form.mentionsPlaceholder')}
                aria-label={t('kbComments.form.mentions')}
              />
            </div>
          ) : null}
        </Space>
      </Drawer>
    </Space>
  );
}
