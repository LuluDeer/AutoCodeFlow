/**
 * R40-S3 · 经验条目检索与沉淀区块。
 *
 * 读面走 `GET /memory/experiences`（ADMIN 或 active grant；q 匹配正文、outcome 收窄），
 * 写面走 `POST /memory/experiences` 手动沉淀一条经验。区块整体由 UnitBoundary 包裹。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import {
  Button,
  Input,
  Modal as AntModal,
  Select,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import { createExperience, listExperiences } from '../../../api/memories';
import StateError from '../../StateError';
import { message } from '../../../utils/toast';
import { showApiError } from '../../../utils/error';
import { formatDateTime } from '../../../utils/timeFormat';
import UnitBoundary from '../../../i18n/UnitBoundary';
import type { ExperienceItem, ExperiencePage, MemoryOutcome } from './types';

const PAGE_SIZE = 20;
const MAX_CONTENT_LENGTH = 4000;
const MAX_TAGS_LENGTH = 500;

interface ExperienceHubProps {
  employeeId: string;
}

function outcomeColor(outcome?: string | null): string {
  if (outcome === 'succeeded') return 'green';
  if (outcome === 'failed') return 'red';
  return 'default';
}

/** 沉淀经验弹窗。 */
function CreateExperienceModal({
  employeeId,
  onClose,
  onSaved,
}: {
  employeeId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [content, setContent] = useState('');
  const [tags, setTags] = useState('');
  const [outcome, setOutcome] = useState<MemoryOutcome | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);

  const submit = () => {
    if (submitting) return;
    const trimmed = content.trim();
    if (!trimmed) {
      showApiError(new Error(t('memoryHub.experience.contentRequired')));
      return;
    }
    setSubmitting(true);
    void createExperience(employeeId, {
      employeeId,
      content: trimmed,
      tags: tags.trim(),
      outcome,
    })
      .then(() => {
        message.success(t('memoryHub.experience.saved'));
        onSaved();
      })
      .catch((error: unknown) => {
        showApiError(error, t('memoryHub.experience.saveFail'));
      })
      .finally(() => setSubmitting(false));
  };

  return (
    <AntModal
      open
      title={t('memoryHub.experience.title')}
      onCancel={() => {
        if (!submitting) onClose();
      }}
      footer={[
        <Button key="cancel" disabled={submitting} onClick={onClose}>
          {t('memoryHub.experience.cancel')}
        </Button>,
        <Button key="ok" type="primary" loading={submitting} onClick={submit}>
          {t('memoryHub.experience.save')}
        </Button>,
      ]}
      destroyOnHidden
    >
      <div data-testid="memory-hub-experience-dialog">
        <Typography.Text
          type="secondary"
          style={{ display: 'block', marginBottom: 8 }}
        >
          {t('memoryHub.experience.desc')}
        </Typography.Text>
        <Input.TextArea
          aria-label={t('memoryHub.experience.contentLabel')}
          maxLength={MAX_CONTENT_LENGTH}
          showCount
          rows={4}
          value={content}
          onChange={(event) => setContent(event.target.value)}
          data-testid="memory-hub-experience-content"
        />
        <div
          style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}
        >
          <Input
            aria-label={t('memoryHub.experience.tagsLabel')}
            placeholder={t('memoryHub.experience.tagsPlaceholder')}
            maxLength={MAX_TAGS_LENGTH}
            value={tags}
            onChange={(event) => setTags(event.target.value)}
            style={{ flex: 1, minWidth: 160 }}
            data-testid="memory-hub-experience-tags"
          />
          <Select<MemoryOutcome | undefined>
            allowClear
            aria-label={t('memoryHub.experience.outcomeLabel')}
            placeholder={t('memoryHub.experience.outcomePlaceholder')}
            value={outcome}
            onChange={setOutcome}
            style={{ width: 140 }}
            options={[
              { value: 'succeeded', label: t('memoryHub.outcome.succeeded') },
              { value: 'failed', label: t('memoryHub.outcome.failed') },
              { value: 'cancelled', label: t('memoryHub.outcome.cancelled') },
            ]}
          />
        </div>
      </div>
    </AntModal>
  );
}

export default function ExperienceHub({ employeeId }: ExperienceHubProps) {
  const { t } = useTranslation();
  const [items, setItems] = useState<ExperienceItem[]>([]);
  const [total, setTotal] = useState(0);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [outcome, setOutcome] = useState<string | undefined>(undefined);
  const [createOpen, setCreateOpen] = useState(false);
  const seqRef = useRef(0);

  const load = useCallback(
    (q: string, outcomeFilter?: string) => {
      const seq = ++seqRef.current;
      setState('loading');
      setLoadError(null);
      void listExperiences(employeeId, {
        ...(q ? { q } : {}),
        ...(outcomeFilter ? { outcome: outcomeFilter } : {}),
        page: 1,
        pageSize: PAGE_SIZE,
      })
        .then((result: ExperiencePage) => {
          if (seq !== seqRef.current) return;
          setItems(result.data ?? []);
          setTotal(result.total ?? 0);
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
    load('', undefined);
    return () => {
      seqRef.current += 1;
    };
  }, [load]);

  const applySearch = () => {
    const q = queryInput.trim();
    setActiveQuery(q);
    load(q, outcome);
  };

  const applyOutcome = (value?: string) => {
    setOutcome(value);
    load(activeQuery, value);
  };

  return (
    <UnitBoundary unit="memoryHub">
      <div data-testid="memory-hub-experiences">
        <div
          style={{
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            marginBottom: 8,
          }}
        >
          <Input
            data-testid="memory-hub-experience-search"
            aria-label={t('memoryHub.experience.searchPlaceholder')}
            placeholder={t('memoryHub.experience.searchPlaceholder')}
            value={queryInput}
            allowClear
            onChange={(event) => setQueryInput(event.target.value)}
            onPressEnter={applySearch}
          />
          <Button
            icon={<SearchOutlined aria-hidden />}
            data-testid="memory-hub-experience-search-submit"
            onClick={applySearch}
          >
            {t('memoryHub.experience.search')}
          </Button>
          <Select
            allowClear
            aria-label={t('memoryHub.experience.outcomeLabel')}
            placeholder={t('memoryHub.experience.outcomePlaceholder')}
            value={outcome}
            onChange={applyOutcome}
            style={{ width: 140 }}
            options={[
              { value: 'succeeded', label: t('memoryHub.outcome.succeeded') },
              { value: 'failed', label: t('memoryHub.outcome.failed') },
              { value: 'cancelled', label: t('memoryHub.outcome.cancelled') },
            ]}
          />
          <Button
            type="primary"
            icon={<PlusOutlined aria-hidden />}
            data-testid="memory-hub-experience-create"
            onClick={() => setCreateOpen(true)}
          >
            {t('memoryHub.experience.create')}
          </Button>
        </div>

        <Typography.Text
          type="secondary"
          data-testid="memory-hub-experience-total"
        >
          {t('memoryHub.total', { count: total })}
        </Typography.Text>

        {state === 'error' ? (
          <StateError
            error={loadError}
            title={t('memoryHub.loadError')}
            onRetry={() => load(activeQuery, outcome)}
          />
        ) : items.length === 0 ? (
          <Typography.Text
            type="secondary"
            style={{
              display: 'block',
              padding: '24px 8px',
              textAlign: 'center',
            }}
          >
            {t('memoryHub.experience.empty')}
          </Typography.Text>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {items.map((item) => (
              <li
                key={item.id}
                data-testid="memory-hub-experience-item"
                style={{
                  padding: '10px 0',
                  borderBottom: '1px solid var(--border-color, #f0f0f0)',
                }}
              >
                <div
                  title={item.content}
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
                  {item.content}
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  {item.outcome ? (
                    <Tag color={outcomeColor(item.outcome)}>
                      {t(`memoryHub.outcome.${item.outcome}`)}
                    </Tag>
                  ) : null}
                  {item.tags
                    ? item.tags
                        .split(',')
                        .filter(Boolean)
                        .map((tag) => <Tag key={tag}>{tag.trim()}</Tag>)
                    : null}
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {formatDateTime(item.updatedAt ?? item.createdAt)}
                  </Typography.Text>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {createOpen ? (
        <CreateExperienceModal
          employeeId={employeeId}
          onClose={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            load(activeQuery, outcome);
          }}
        />
      ) : null}
    </UnitBoundary>
  );
}
