/**
 * W5-6 个人工作台置顶快捷入口面板。
 *
 * 数据只来自 `/api/workbench-pins`；归属由后端按当前用户隔离，前端不接收 / 传入
 * 用户标识。支持新增、取消置顶、上移 / 下移重排；`compact` 模式只展示列表，
 * 用于工作台首页等窄场景。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Empty, Input, Select, Space, Spin, Tag } from 'antd';
import { useTranslation } from 'react-i18next';

import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { createPin, deletePin, listPins, reorderPins } from './api';
import { PIN_TYPE_LABEL_KEYS, PIN_TYPE_OPTIONS } from './labels';
import type { WorkbenchPinTargetType, WorkbenchPinView } from './types';

interface WorkbenchPinsPanelProps {
  /** 紧凑模式：隐藏新增表单，仅展示置顶列表。 */
  compact?: boolean;
}

export default function WorkbenchPinsPanel({ compact = false }: WorkbenchPinsPanelProps) {
  const { t } = useTranslation();

  const [pins, setPins] = useState<WorkbenchPinView[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [targetType, setTargetType] = useState<WorkbenchPinTargetType>('page');
  const [targetRef, setTargetRef] = useState('');
  const [title, setTitle] = useState('');

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const data = await listPins(signal);
      setPins(data.items);
    } catch (error: unknown) {
      if (signal?.aborted) return;
      showApiError(error, t('workbenchPins.loadFailed'));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const handleAdd = useCallback(async () => {
    const ref = targetRef.trim();
    if (!ref) return;
    setSaving(true);
    try {
      const created = await createPin({
        targetType,
        targetRef: ref,
        title: title.trim() || undefined,
      });
      setPins((prev) => {
        const exists = prev.some((p) => p.id === created.id);
        return exists ? prev : [...prev, created];
      });
      setTargetRef('');
      setTitle('');
      message.success(t('workbenchPins.addSuccess'));
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setSaving(false);
    }
  }, [targetType, targetRef, title, t]);

  const handleRemove = useCallback(
    async (id: string) => {
      try {
        await deletePin(id);
        setPins((prev) => prev.filter((p) => p.id !== id));
        message.success(t('workbenchPins.removeSuccess'));
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [t],
  );

  const move = useCallback(
    async (index: number, direction: -1 | 1) => {
      const next = [...pins];
      const target = index + direction;
      if (target < 0 || target >= next.length) return;
      [next[index], next[target]] = [next[target], next[index]];
      try {
        const data = await reorderPins({ ids: next.map((p) => p.id) });
        setPins(data.items);
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [pins],
  );

  const renderTypeTag = (pin: WorkbenchPinView) => (
    <Tag>{t(PIN_TYPE_LABEL_KEYS[pin.targetType])}</Tag>
  );

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
        <Spin />
      </div>
    );
  }

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      {!compact ? (
        <Space orientation="horizontal" size="middle" wrap>
          <Select<WorkbenchPinTargetType>
            value={targetType}
            onChange={setTargetType}
            options={PIN_TYPE_OPTIONS.map((type) => ({
              value: type,
              label: t(PIN_TYPE_LABEL_KEYS[type]),
            }))}
            aria-label={t('workbenchPins.targetType')}
          />
          <Input
            style={{ minWidth: 220 }}
            value={targetRef}
            onChange={(e) => setTargetRef(e.target.value)}
            placeholder={t('workbenchPins.refPlaceholder')}
            aria-label={t('workbenchPins.targetRef')}
          />
          <Input
            style={{ minWidth: 160 }}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('workbenchPins.titlePlaceholder')}
            aria-label={t('workbenchPins.titleLabel')}
          />
          <Button type="primary" loading={saving} onClick={() => void handleAdd()}>
            {t('workbenchPins.addLabel')}
          </Button>
        </Space>
      ) : null}

      {pins.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('workbenchPins.empty')} />
      ) : (
        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          {pins.map((pin, index) => (
            <Space
              key={pin.id}
              orientation="horizontal"
              size="middle"
              style={{ width: '100%', justifyContent: 'space-between' }}
            >
              <Space orientation="horizontal" size="small">
                {renderTypeTag(pin)}
                <span>{pin.title || pin.targetRef}</span>
              </Space>
              <Space orientation="horizontal" size="small">
                <Button
                  size="small"
                  disabled={index === 0}
                  onClick={() => void move(index, -1)}
                >
                  {t('workbenchPins.moveUp')}
                </Button>
                <Button
                  size="small"
                  disabled={index === pins.length - 1}
                  onClick={() => void move(index, 1)}
                >
                  {t('workbenchPins.moveDown')}
                </Button>
                <Button
                  size="small"
                  danger
                  onClick={(event) => {
                    void dangerPopconfirm({
                      title: t('workbenchPins.removeConfirm'),
                      okText: t('workbenchPins.confirmUnpin'),
                      cancelText: t('workbenchPins.cancelLabel'),
                      event,
                    }).then((confirmed) => {
                      if (confirmed) void handleRemove(pin.id);
                    });
                  }}
                >
                  {t('workbenchPins.removeLabel')}
                </Button>
              </Space>
            </Space>
          ))}
        </Space>
      )}
    </Space>
  );
}
