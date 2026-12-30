// ALLOW: Wave 44–58 功能与测试集中本文件（KnowledgeBasePage@L56 函数体 445 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * R40-S4 KB Docs：团队知识库 / 业务手册页面。
 *
 * 布局：左侧目录筛选列表 + 顶部搜索工具栏（关键词 / 标签 / 可见范围）+
 * 文档卡片列表；右侧抽屉阅读详情、编辑表单与历史版本。
 *
 * 安全约束：正文不引入 markdown 渲染依赖，纯文本 `<pre>` 白名单预览，
 * 不使用 dangerouslySetInnerHTML。
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Col,
  Divider,
  Empty,
  List,
  Pagination,
  Row,
  Segmented,
  Space,
  Tag,
  Typography,
} from 'antd';
import { FolderOpenOutlined, PlusOutlined, RadarChartOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';

import PageHeader from '../../components/PageHeader';
import PageSkeleton from '../../components/PageSkeleton';
import StateError from '../../components/StateError';
import { useAuthStore, isAdminUser } from '../../store/auth';
import { projectsApi } from '../../api/projects';
import { showApiError } from '../../utils/error';
import { confirmDanger } from '../../utils/confirmDanger';

import { kbDocsApi } from './api';
import './knowledge-base.css';
import DocDetailDrawer from './components/DocDetailDrawer';
import DocFilterBar from './components/DocFilterBar';
import ExportDocsButton from './components/ExportDocsButton';
import DocFormModal, { type DocFormValues } from './components/DocFormModal';
import DocHistoryDrawer from './components/DocHistoryDrawer';
import SensitivityTag from './components/SensitivityTag';
import type { KbDoc, KbDocVisibility, ProjectOption } from './types';

const PAGE_SIZE = 20;
const KbRetrievalInspectorDrawer = lazy(
  () => import('./KbRetrievalInspectorDrawer'),
);
const KbFreshnessRadarPanel = lazy(
  () => import('../../components/kb/KbFreshnessRadarPanel'),
);
const KbBatchUploadAndTreePanel = lazy(
  () => import('./KbBatchUploadAndTreePanel'),
);

export function KnowledgeBasePage() {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const [searchParams, setSearchParams] = useSearchParams();
  const user = useAuthStore((s) => s.user);
  const admin = isAdminUser(user);

  const [docs, setDocs] = useState<KbDoc[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [keyword, setKeyword] = useState('');
  const [folder, setFolder] = useState<string | undefined>();
  const [tag, setTag] = useState<string | undefined>();
  const [visibility, setVisibility] = useState<KbDocVisibility | undefined>();

  const [projects, setProjects] = useState<ProjectOption[]>([]);

  const [detailDoc, setDetailDoc] = useState<KbDoc | null>(null);
  const [historyDoc, setHistoryDoc] = useState<KbDoc | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<'create' | 'edit'>('create');
  const [formDoc, setFormDoc] = useState<KbDoc | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [activeView, setActiveView] = useState<'docs' | 'freshness' | 'batch'>('docs');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const pageData = await kbDocsApi.list({
        keyword: keyword.trim() || undefined,
        folder,
        tag,
        visibility,
        page,
        pageSize: PAGE_SIZE,
      });
      const fallbackItems = (pageData as unknown as { items?: KbDoc[] })?.items;
      const nextDocs = Array.isArray(pageData?.data)
        ? pageData.data
        : Array.isArray(fallbackItems)
          ? fallbackItems
          : [];
      setDocs(nextDocs);
      setTotal(typeof pageData?.total === 'number' ? pageData.total : nextDocs.length);
    } catch (err) {
      setLoadError(err);
      showApiError(err, t('knowledgeBase.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [keyword, folder, tag, visibility, page, t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    projectsApi
      .list()
      .then((rows) => {
        if (!cancelled) {
          const list = Array.isArray(rows) ? rows : [];
          setProjects(list.map((p) => ({ id: p.id, name: p.name })));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const folders = useMemo(() => {
    if (!Array.isArray(docs)) return [];
    const set = new Set<string>();
    for (const d of docs) if (d?.folder) set.add(d.folder);
    return [...set].sort();
  }, [docs]);

  const allTags = useMemo(() => {
    if (!Array.isArray(docs)) return [];
    const set = new Set<string>();
    for (const d of docs) {
      if (Array.isArray(d?.tags)) {
        d.tags.forEach((tg) => set.add(tg));
      }
    }
    return [...set].sort();
  }, [docs]);

  const canWrite = useCallback(
    (doc: KbDoc): boolean => {
      if (admin) return true;
      if (user && doc.ownerUserId === user.id) return true;
      return false;
    },
    [admin, user],
  );

  const canWriteRef = useRef(canWrite);
  canWriteRef.current = canWrite;

  const rawDocIdParam = searchParams.get('docId');
  const deepLinkDocId = rawDocIdParam?.trim() ?? '';
  const deepLinkEdit =
    searchParams.get('edit') === '1' || searchParams.get('edit') === 'true';

  useEffect(() => {
    const clearDocParams = () => {
      setSearchParams(
        (prev) => {
          if (!prev.has('docId') && !prev.has('edit')) return prev;
          const next = new URLSearchParams(prev);
          next.delete('docId');
          next.delete('edit');
          return next;
        },
        { replace: true },
      );
    };

    if (rawDocIdParam !== null && !deepLinkDocId) {
      clearDocParams();
      return;
    }
    if (!deepLinkDocId) return;

    let cancelled = false;
    kbDocsApi
      .get(encodeURIComponent(deepLinkDocId))
      .then((doc) => {
        if (cancelled) return;
        if (deepLinkEdit && canWriteRef.current(doc)) {
          setDetailDoc(null);
          setFormMode('edit');
          setFormDoc(doc);
          setFormOpen(true);
        } else {
          setDetailDoc(doc);
        }
        clearDocParams();
      })
      .catch((err) => {
        if (cancelled) return;
        showApiError(err, t('knowledgeBase.loadFailed'));
        clearDocParams();
      });

    return () => {
      cancelled = true;
    };
  }, [rawDocIdParam, deepLinkDocId, deepLinkEdit, setSearchParams, t]);

  const openCreate = () => {
    setFormMode('create');
    setFormDoc(null);
    setFormOpen(true);
  };

  const openEdit = (doc: KbDoc) => {
    setFormMode('edit');
    setFormDoc(doc);
    setDetailDoc(null);
    setFormOpen(true);
  };

  const handleSubmit = async (values: DocFormValues) => {
    setSubmitting(true);
    try {
      if (formMode === 'create') {
        await kbDocsApi.create(values);
      } else if (formDoc) {
        await kbDocsApi.update(formDoc.id, {
          ...values,
          version: formDoc.version,
        });
      }
      setFormOpen(false);
      setFormDoc(null);
      void load();
    } catch (err) {
      showApiError(err, t('knowledgeBase.form.submitFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenInspectedDoc = useCallback(
    (docId: string) => {
      const existing = docs.find((d) => d.id === docId);
      if (existing) {
        setInspectorOpen(false);
        setDetailDoc(existing);
        return;
      }
      void kbDocsApi
        .get(encodeURIComponent(docId))
        .then((doc) => {
          setInspectorOpen(false);
          setDetailDoc(doc);
        })
        .catch((err) => {
          showApiError(err, t('knowledgeBase.loadFailed'));
        });
    },
    [docs, t],
  );

  const handleArchive = (doc: KbDoc) => {
    void confirmDanger({
      title: t('knowledgeBase.archive.confirmTitle'),
      content: t('knowledgeBase.archive.confirmDesc'),
      confirmText: t('knowledgeBase.archive.okBtn'),
      cancelText: t('knowledgeBase.form.cancel'),
    }).then(async (confirmed) => {
      if (!confirmed) return;
        try {
          await kbDocsApi.archive(doc.id);
          setDetailDoc(null);
          void load();
        } catch (err) {
          showApiError(err, t('knowledgeBase.archive.failed'));
        }
    });
  };

  return (
    <div className="knowledge-base-page">
      <PageHeader
        title={t('knowledgeBase.title')}
        description={t('knowledgeBase.description')}
        extra={
          <Space wrap>
            <Segmented<'docs' | 'freshness' | 'batch'>
              value={activeView}
              onChange={(val) => setActiveView(val)}
              data-testid="kb-view-toggle"
              options={[
                {
                  value: 'docs',
                  label: isEn ? 'Documents' : '文档库',
                },
                {
                  value: 'freshness',
                  label: (
                    <Space size={4}>
                      <RadarChartOutlined aria-hidden="true" />
                      <span>{isEn ? 'Freshness Radar' : '新鲜度雷达'}</span>
                    </Space>
                  ),
                },
                {
                  value: 'batch',
                  label: (
                    <Space size={4}>
                      <FolderOpenOutlined aria-hidden="true" />
                      <span>{isEn ? 'Batch & Folders' : '批量上传与目录'}</span>
                    </Space>
                  ),
                },
              ]}
            />
            <Button icon={<ReloadOutlined />} onClick={() => void load()}>
              {t('knowledgeBase.refresh')}
            </Button>
            <Button
              icon={<SearchOutlined />}
              data-testid="kb-open-retrieval-inspector-btn"
              onClick={() => setInspectorOpen(true)}
            >
              {isEn ? 'Retrieval Inspector' : '检索诊断'}
            </Button>
            <ExportDocsButton />
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
              {t('knowledgeBase.createBtn')}
            </Button>
          </Space>
        }
      />

      {activeView === 'freshness' ? (
        <Suspense fallback={<PageSkeleton />}>
          <KbFreshnessRadarPanel
            canManage={admin}
            onOpenDoc={handleOpenInspectedDoc}
          />
        </Suspense>
      ) : activeView === 'batch' ? (
        <Suspense fallback={<PageSkeleton />}>
          <KbBatchUploadAndTreePanel
            canManage={admin}
            selectedFolderPath={folder ?? null}
            onSelectFolder={(nextFolder) => {
              setFolder(nextFolder ?? undefined);
              setPage(1);
            }}
            onUploaded={() => void load()}
          />
        </Suspense>
      ) : (
      <Row gutter={16}>
        <Col xs={24} md={6}>
          <Typography.Text type="secondary">
            {t('knowledgeBase.folderTitle')}
          </Typography.Text>
          <Divider style={{ margin: '8px 0' }} />
          <Space orientation="vertical" size={4}>
            <Button
              type={!folder ? 'primary' : 'text'}
              block
              onClick={() => setFolder(undefined)}
            >
              {t('knowledgeBase.folderAll')}
            </Button>
            {folders.map((f) => (
              <Button
                key={f}
                type={folder === f ? 'primary' : 'text'}
                block
                onClick={() => setFolder(f)}
              >
                {f}
              </Button>
            ))}
          </Space>
        </Col>

        <Col xs={24} md={18}>
          <DocFilterBar
            keyword={keyword}
            onKeywordChange={(v) => {
              setKeyword(v);
              setPage(1);
            }}
            tag={tag}
            onTagChange={(v) => {
              setTag(v);
              setPage(1);
            }}
            allTags={allTags}
            visibility={visibility}
            onVisibilityChange={(v) => {
              setVisibility(v);
              setPage(1);
            }}
          />

          {loadError ? (
            <StateError error={loadError} onRetry={() => void load()} />
          ) : loading ? (
            <PageSkeleton />
          ) : docs.length === 0 ? (
            <Empty description={t('knowledgeBase.empty')} />
          ) : (
            <>
              <List
                dataSource={docs}
                rowKey="id"
                renderItem={(doc) => (
                  <List.Item
                    onClick={() => setDetailDoc(doc)}
                    style={{ cursor: 'pointer' }}
                  >
                    <List.Item.Meta
                      title={
                        <Space wrap>
                          <span>{doc.title}</span>
                          {doc.visibility ? (
                            <Tag>
                              {t(`knowledgeBase.visibility.${doc.visibility}`)}
                            </Tag>
                          ) : null}
                          <SensitivityTag value={doc.sensitivity} />
                          {(Array.isArray(doc.tags) ? doc.tags : []).map((tg) => (
                            <Tag key={tg}>{tg}</Tag>
                          ))}
                        </Space>
                      }
                      description={
                        <Space orientation="vertical" size={2}>
                          {doc.folder ? (
                            <Typography.Text type="secondary">
                              {doc.folder}
                            </Typography.Text>
                          ) : null}
                          <Typography.Text type="secondary">
                            {t('knowledgeBase.list.meta', {
                              version: doc.version,
                              updatedAt: doc.updatedAt,
                            })}
                          </Typography.Text>
                        </Space>
                      }
                    />
                  </List.Item>
                )}
              />
              <Pagination
                current={page}
                pageSize={PAGE_SIZE}
                total={total}
                showTotal={(n) => t('knowledgeBase.total', { n })}
                onChange={(p) => setPage(p)}
                style={{ marginTop: 16 }}
              />
            </>
          )}
        </Col>
      </Row>
      )}

      <DocDetailDrawer
        doc={detailDoc}
        canWrite={detailDoc ? canWrite(detailDoc) : false}
        onClose={() => setDetailDoc(null)}
        onEdit={openEdit}
        onArchive={handleArchive}
        onShowHistory={(doc) => setHistoryDoc(doc)}
      />

      <DocHistoryDrawer
        doc={historyDoc}
        canWrite={historyDoc ? canWrite(historyDoc) : false}
        onClose={() => setHistoryDoc(null)}
        onRestored={() => void load()}
      />

      <DocFormModal
        open={formOpen}
        mode={formMode}
        doc={formDoc}
        projects={projects}
        submitting={submitting}
        onClose={() => {
          setFormOpen(false);
          setFormDoc(null);
        }}
        onSubmit={handleSubmit}
      />

      {inspectorOpen ? (
        <Suspense fallback={null}>
          <KbRetrievalInspectorDrawer
            open={inspectorOpen}
            onClose={() => setInspectorOpen(false)}
            initialQuery={keyword.trim() || undefined}
            onOpenDoc={handleOpenInspectedDoc}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

export default KnowledgeBasePage;
