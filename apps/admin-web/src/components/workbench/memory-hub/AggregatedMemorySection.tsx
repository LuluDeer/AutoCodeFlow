/**
 * R40-S3 · 四域记忆聚合分组视图。
 *
 * 消费既有聚合端点 `GET /employee-desk/:employeeId/memories`，按
 * 私人 / 团队 / 角色 / 任务 四个域分组展示；只有私人域行开放「编辑 / 删除」，
 * 其余域只读。聚合端点对部分域授权失败时由后端裁剪，前端不按本地角色伪造数据。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { DeleteOutlined, EditOutlined } from '@ant-design/icons';
import {
  Button,
  Input,
  Modal as AntModal,
  Select,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import {
  listDeskMemories,
  updatePrivateMemory,
  deleteMemory,
} from '../../../api/memories';
import StateError from '../../StateError';
import { message } from '../../../utils/toast';
import { Modal } from '../../../utils/modal';
import { showApiError } from '../../../utils/error';
import { formatDateTime } from '../../../utils/timeFormat';
import UnitBoundary from '../../../i18n/UnitBoundary';
import type { DeskMemoryItem, DeskMemoryScope } from './types';

const PAGE_SIZE = 100;
const MAX_CONTENT_LENGTH = 8000;
const MAX_TAGS_LENGTH = 500;

const SCOPE_ORDER: DeskMemoryScope[] = ['private', 'team', 'role', 'task'];

interface AggregatedMemorySectionProps {
  employeeId: string;
}

function scopeKey(scope: DeskMemoryScope): string {
  return `memoryHub.scope.${scope}`;
}

function outcomeColor(outcome?: string | null): string {
  if (outcome === 'succeeded') return 'green';
  if (outcome === 'failed') return 'red';
  if (outcome === 'cancelled') return 'default';
  return 'default';
}

interface EditModalProps {
  memory: DeskMemoryItem | null;
  onClose: () => void;
  onSaved: () => void;
}

/** 私人记忆编辑弹窗：content / tags / sensitivity，提交走 PATCH。 */
function EditPrivateModal({ memory, onClose, onSaved }: EditModalProps) {
  const { t } = useTranslation();
  const [content, setContent] = useState('');
  const [tags, setTags] = useState('');
  const [sensitivity, setSensitivity] = useState('internal');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (memory) {
      setContent(memory.content);
      setTags(memory.tags ?? '');
      setSensitivity(memory.sensitivity ?? 'internal');
    }
  }, [memory]);

  const submit = () => {
    if (!memory || submitting) return;
    const trimmed = content.trim();
    if (!trimmed) {
      showApiError(new Error(t('memoryHub.edit.contentRequired')));
      return;
    }
    setSubmitting(true);
    void updatePrivateMemory(memory.id, {
      content: trimmed,
      tags: tags.trim(),
      sensitivity,
    })
      .then(() => {
        message.success(t('memoryHub.edit.saved'));
        onSaved();
      })
      .catch((error: unknown) => {
        showApiError(error, t('memoryHub.edit.saveFail'));
      })
      .finally(() => setSubmitting(false));
  };

  return (
    <AntModal
      open={memory !== null}
      title={t('memoryHub.edit.title')}
      onCancel={() => {
        if (!submitting) onClose();
      }}
      footer={[
        <Button key="cancel" disabled={submitting} onClick={onClose}>
          {t('memoryHub.edit.cancel')}
        </Button>,
        <Button key="ok" type="primary" loading={submitting} onClick={submit}>
          {t('memoryHub.edit.save')}
        </Button>,
      ]}
      destroyOnHidden
    >
      <div data-testid="memory-hub-edit-dialog">
        <Typography.Text
          type="secondary"
          style={{ display: 'block', marginBottom: 8 }}
        >
          {t('memoryHub.edit.desc')}
        </Typography.Text>
        <Input.TextArea
          aria-label={t('memoryHub.edit.contentLabel')}
          maxLength={MAX_CONTENT_LENGTH}
          showCount
          rows={4}
          value={content}
          onChange={(event) => setContent(event.target.value)}
          data-testid="memory-hub-edit-content"
        />
        <div
          style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}
        >
          <Input
            aria-label={t('memoryHub.edit.tagsLabel')}
            placeholder={t('memoryHub.edit.tagsPlaceholder')}
            maxLength={MAX_TAGS_LENGTH}
            value={tags}
            onChange={(event) => setTags(event.target.value)}
            style={{ flex: 1, minWidth: 160 }}
            data-testid="memory-hub-edit-tags"
          />
          <Select
            aria-label={t('memoryHub.edit.sensitivityLabel')}
            value={sensitivity}
            onChange={setSensitivity}
            style={{ width: 120 }}
            options={[
              { value: 'public', label: t('memoryHub.sensitivity.public') },
              { value: 'internal', label: t('memoryHub.sensitivity.internal') },
              {
                value: 'sensitive',
                label: t('memoryHub.sensitivity.sensitive'),
              },
            ]}
          />
        </div>
      </div>
    </AntModal>
  );
}

/** 四域聚合抽屉区块。 */
export default function AggregatedMemorySection({
  employeeId,
}: AggregatedMemorySectionProps) {
  const { t } = useTranslation();
  const [groups, setGroups] = useState<
    Record<DeskMemoryScope, DeskMemoryItem[]>
  >({
    private: [],
    team: [],
    role: [],
    task: [],
  });
  const [total, setTotal] = useState(0);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [editing, setEditing] = useState<DeskMemoryItem | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(() => {
    const seq = ++seqRef.current;
    setState('loading');
    setLoadError(null);
    void listDeskMemories(employeeId, { page: 1, pageSize: PAGE_SIZE })
      .then((result) => {
        if (seq !== seqRef.current) return;
        const next: Record<DeskMemoryScope, DeskMemoryItem[]> = {
          private: [],
          team: [],
          role: [],
          task: [],
        };
        for (const item of result.data ?? []) {
          if (next[item.scope]) next[item.scope].push(item);
        }
        setGroups(next);
        setTotal(result.total ?? 0);
        setState('ready');
      })
      .catch((error: unknown) => {
        if (seq !== seqRef.current) return;
        setLoadError(error);
        setState('error');
      });
  }, [employeeId]);

  useEffect(() => {
    load();
    return () => {
      seqRef.current += 1;
    };
  }, [load]);

  const confirmDelete = (memory: DeskMemoryItem) => {
    Modal.confirm({
      title: t('memoryHub.delete.title'),
      content: t('memoryHub.delete.desc'),
      okText: t('memoryHub.delete.ok'),
      cancelText: t('memoryHub.delete.cancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deleteMemory(memory.id);
          message.success(t('memoryHub.delete.success'));
          load();
        } catch (error) {
          showApiError(error, t('memoryHub.delete.fail'));
          throw error;
        }
      },
    });
  };

  if (state === 'error') {
    return (
      <UnitBoundary unit="memoryHub">
        <StateError
          error={loadError}
          title={t('memoryHub.loadError')}
          onRetry={load}
        />
      </UnitBoundary>
    );
  }

  return (
    <UnitBoundary unit="memoryHub">
      <div data-testid="memory-hub-aggregated">
        <Typography.Text type="secondary" data-testid="memory-hub-total">
          {t('memoryHub.total', { count: total })}
        </Typography.Text>
        {SCOPE_ORDER.map((scope) => {
          const items = groups[scope];
          const isPrivate = scope === 'private';
          return (
            <section key={scope} style={{ marginTop: 12 }}>
              <div className="cxwb-group-label" style={{ marginBottom: 6 }}>
                <span>
                  {t(scopeKey(scope))}（{items.length}）
                </span>
              </div>
              {items.length === 0 ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('memoryHub.empty.scope')}
                </Typography.Text>
              ) : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {items.map((memory) => (
                    <li
                      key={memory.id}
                      data-testid="memory-hub-item"
                      style={{
                        padding: '10px 0',
                        borderBottom: '1px solid var(--border-color, #f0f0f0)',
                      }}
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
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        {memory.outcome ? (
                          <Tag color={outcomeColor(memory.outcome)}>
                            {t(`memoryHub.outcome.${memory.outcome}`)}
                          </Tag>
                        ) : null}
                        {memory.tags
                          ? memory.tags
                              .split(',')
                              .filter(Boolean)
                              .map((tag) => <Tag key={tag}>{tag.trim()}</Tag>)
                          : null}
                        <Typography.Text
                          type="secondary"
                          style={{ fontSize: 12 }}
                        >
                          {formatDateTime(memory.updatedAt ?? memory.createdAt)}
                        </Typography.Text>
                        {isPrivate ? (
                          <>
                            <Button
                              type="link"
                              size="small"
                              icon={<EditOutlined aria-hidden />}
                              data-testid="memory-hub-edit"
                              onClick={() => setEditing(memory)}
                            >
                              {t('memoryHub.edit.action')}
                            </Button>
                            <Button
                              type="link"
                              danger
                              size="small"
                              icon={<DeleteOutlined aria-hidden />}
                              data-testid="memory-hub-delete"
                              onClick={() => confirmDelete(memory)}
                            >
                              {t('memoryHub.delete.action')}
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
      <EditPrivateModal
        memory={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          load();
        }}
      />
    </UnitBoundary>
  );
}
