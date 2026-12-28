import { useEffect, useState } from 'react';
import { Button, Card, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { fetchKbDocSource } from '../../api/kbRetrieval';
import type { KbRetrievalCitation } from './types';
import { citationAnchorId } from './types';
import { sliceSourceContext } from './view-utils';

export interface CitationCardProps {
  citation: KbRetrievalCitation;
  expanded: boolean;
  active: boolean;
  onToggle: () => void;
}

/**
 * 来源引用卡片（标题 + 匹配片段 + 段落号），点击展开原文锚点并高亮对应区间。
 */
export function CitationCard({ citation, expanded, active, onToggle }: CitationCardProps) {
  const { t } = useTranslation();
  const [sourceContent, setSourceContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    if (!expanded || sourceContent !== null) return;
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    fetchKbDocSource(citation.docId)
      .then((doc) => {
        if (!cancelled) setSourceContent(doc.content ?? '');
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, citation.docId, sourceContent]);

  const slice =
    sourceContent !== null
      ? sliceSourceContext(sourceContent, citation.startOffset, citation.endOffset)
      : null;

  return (
    <div id={citationAnchorId(citation.citationNo)}>
      <Card
        size="small"
        data-testid={`kb-citation-card-${citation.citationNo}`}
        style={{
          marginBottom: 12,
          borderColor: active ? 'var(--ant-color-primary)' : undefined,
        }}
      >
        <Space wrap align="center" style={{ marginBottom: 8 }}>
          <Tag color="blue">[{citation.citationNo}]</Tag>
          <Typography.Text strong>{citation.title}</Typography.Text>
          <Tag data-testid={`kb-citation-ordinal-${citation.citationNo}`}>
            {t('kbRetrieval.paragraphTag', { ordinal: citation.ordinal })}
          </Tag>
          <Typography.Text type="secondary">
            {t('kbRetrieval.scoreLabel', { score: citation.score })}
          </Typography.Text>
        </Space>

        <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 8 }}>
          {citation.snippet}
        </Typography.Paragraph>

        <Button size="small" type="link" onClick={onToggle} style={{ paddingLeft: 0 }}>
          {expanded ? t('kbRetrieval.collapseOriginal') : t('kbRetrieval.expandOriginal')}
        </Button>

        {expanded && (
          <div
            data-testid={`kb-citation-anchor-${citation.citationNo}`}
            style={{
              marginTop: 8,
              padding: 12,
              background: 'var(--ant-color-fill-quaternary)',
              borderRadius: 6,
            }}
          >
            {loading && <Typography.Text type="secondary">{t('kbRetrieval.anchorLoading')}</Typography.Text>}
            {loadFailed && (
              <Typography.Paragraph type="secondary">
                {t('kbRetrieval.anchorLoadFailed')}
              </Typography.Paragraph>
            )}
            {!loading && slice && (
              <>
                <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 4 }}>
                  {t('kbRetrieval.anchorHint', { start: citation.startOffset, end: citation.endOffset })}
                </Typography.Paragraph>
                <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 0 }}>
                  {slice.before}
                  <mark>{slice.hit}</mark>
                  {slice.after}
                </Typography.Paragraph>
              </>
            )}
            {!loading && !slice && (
              <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>
                {citation.snippet}
              </Typography.Paragraph>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
