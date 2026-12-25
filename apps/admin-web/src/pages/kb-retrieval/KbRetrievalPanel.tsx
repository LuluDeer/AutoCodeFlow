import { useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Card, Empty, Input, Select, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { answerKbRetrieval, rebuildKbDocChunks } from '../../api/kbRetrieval';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { CitationCard } from './CitationCard';
import type { KbRetrievalAnswerResult } from './types';
import { citationAnchorId } from './types';
import { parseDocIds } from './view-utils';

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIMIT_OPTIONS = [5, 10, 15, 20];

export default function KbRetrievalPanel() {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [docIdsRaw, setDocIdsRaw] = useState('');
  const [limit, setLimit] = useState(5);
  const [rebuildDocId, setRebuildDocId] = useState('');
  const [loading, setLoading] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [result, setResult] = useState<KbRetrievalAnswerResult | null>(null);
  const [activeNo, setActiveNo] = useState<number | null>(null);
  const [expandedChunks, setExpandedChunks] = useState<Record<string, boolean>>({});
  const abortRef = useRef<AbortController | null>(null);

  const handleSubmit = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      message.warning(t('kbRetrieval.queryRequired'));
      return;
    }
    const docIds = parseDocIds(docIdsRaw);
    if (docIdsRaw.trim() && !docIds) {
      message.warning(t('kbRetrieval.docIdsInvalid'));
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setActiveNo(null);
    setExpandedChunks({});
    try {
      const res = await answerKbRetrieval(
        { query: trimmed, limit, ...(docIds ? { docIds } : {}) },
        controller.signal,
      );
      if (!controller.signal.aborted) setResult(res);
    } catch (err: unknown) {
      if (!controller.signal.aborted) showApiError(err, t('kbRetrieval.queryFailed'));
    } finally {
      if (abortRef.current === controller) setLoading(false);
    }
  };

  const handleRebuild = async () => {
    const docId = rebuildDocId.trim();
    if (!UUID_SHAPE.test(docId)) {
      message.warning(t('kbRetrieval.rebuildDocIdInvalid'));
      return;
    }
    setRebuilding(true);
    try {
      const res = await rebuildKbDocChunks(docId);
      message.success(t('kbRetrieval.rebuildSuccess', { count: res.chunkCount }));
    } catch (err: unknown) {
      showApiError(err, t('kbRetrieval.rebuildFailed'));
    } finally {
      setRebuilding(false);
    }
  };

  const jumpToCitation = (citationNo: number, chunkId: string) => {
    setActiveNo(citationNo);
    setExpandedChunks((prev) => ({ ...prev, [chunkId]: true }));
    document.getElementById(citationAnchorId(citationNo))?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  };

  return (
    <div data-testid="kb-retrieval-panel">
      <Card size="small" style={{ marginBottom: 16 }}>
        <form onSubmit={handleSubmit}>
          <Space orientation="vertical" style={{ width: '100%' }} size="middle">
            <div>
              <Typography.Text strong>{t('kbRetrieval.queryLabel')}</Typography.Text>
              <Input.TextArea
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('kbRetrieval.queryPlaceholder')}
                autoSize={{ minRows: 3, maxRows: 6 }}
                maxLength={500}
                showCount
                style={{ marginTop: 6 }}
              />
            </div>

            <Space wrap size="middle">
              <Space size={8}>
                <Typography.Text type="secondary">
                  {t('kbRetrieval.limitLabel')}
                </Typography.Text>
                <Select
                  aria-label={t('kbRetrieval.limitLabel')}
                  value={limit}
                  onChange={(n) => setLimit(n)}
                  options={LIMIT_OPTIONS.map((n) => ({ value: n, label: String(n) }))}
                  style={{ width: 88 }}
                />
              </Space>

              <div style={{ minWidth: 280, flex: 1 }}>
                <Typography.Text type="secondary" style={{ marginRight: 8 }}>
                  {t('kbRetrieval.docIdsLabel')}
                </Typography.Text>
                <Input
                  value={docIdsRaw}
                  onChange={(e) => setDocIdsRaw(e.target.value)}
                  placeholder={t('kbRetrieval.docIdsPlaceholder')}
                  allowClear
                  style={{ width: 360, maxWidth: '100%' }}
                />
              </div>

              <Button type="primary" htmlType="submit" loading={loading}>
                {loading ? t('kbRetrieval.searching') : t('kbRetrieval.submit')}
              </Button>
            </Space>
          </Space>
        </form>
      </Card>

      <Card size="small" title={t('kbRetrieval.rebuildTitle')} style={{ marginBottom: 16 }}>
        <Space wrap style={{ width: '100%' }}>
          <Input
            value={rebuildDocId}
            onChange={(e) => setRebuildDocId(e.target.value)}
            placeholder={t('kbRetrieval.rebuildDocIdPlaceholder')}
            allowClear
            style={{ width: 360, maxWidth: '100%' }}
          />
          <Button onClick={handleRebuild} loading={rebuilding}>
            {t('kbRetrieval.rebuildSubmit')}
          </Button>
        </Space>
      </Card>

      {!result && (
        <Empty
          description={
            <div>
              <div>{t('kbRetrieval.initialEmptyTitle')}</div>
              <Typography.Text type="secondary">{t('kbRetrieval.initialEmptyDesc')}</Typography.Text>
            </div>
          }
        />
      )}

      {result && !result.grounded && (
        <Alert
          type="info"
          showIcon
          title={t('kbRetrieval.noHitTitle')}
          description={
            <div data-testid="kb-retrieval-no-hit">
              <div>{result.answer}</div>
              <div style={{ marginTop: 4 }}>{t('kbRetrieval.noHitDesc')}</div>
            </div>
          }
        />
      )}

      {result && result.grounded && (
        <>
          <Card
            size="small"
            title={t('kbRetrieval.answerTitle')}
            extra={
              <Tag color="green">{t('kbRetrieval.groundedYes')}</Tag>
            }
            style={{ marginBottom: 16 }}
          >
            <div data-testid="kb-retrieval-answer">
              {result.citations.map((c) => (
                <div key={c.chunkId} style={{ marginBottom: 8, wordBreak: 'break-word' }}>
                  <Button
                    type="link"
                    size="small"
                    style={{ paddingLeft: 0 }}
                    onClick={() => jumpToCitation(c.citationNo, c.chunkId)}
                  >
                    [{c.citationNo}]
                  </Button>
                  <Typography.Text>{c.snippet}</Typography.Text>
                </div>
              ))}
            </div>
          </Card>

          <Typography.Title level={5}>
            {t('kbRetrieval.citationsTitle', { count: result.citations.length })}
          </Typography.Title>
          <div data-testid="kb-retrieval-citations">
            {result.citations.map((c) => (
              <CitationCard
                key={c.chunkId}
                citation={c}
                active={activeNo === c.citationNo}
                expanded={Boolean(expandedChunks[c.chunkId])}
                onToggle={() =>
                  setExpandedChunks((prev) => ({
                    ...prev,
                    [c.chunkId]: !prev[c.chunkId],
                  }))
                }
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
