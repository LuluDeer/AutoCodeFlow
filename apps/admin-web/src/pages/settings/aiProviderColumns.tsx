/**
 * 设置 · AI 提供方表格列定义（从 AiProvidersSettings 外提）。
 *
 * 页面已入体量基线；列内的状态 Tag、编辑/删除动作保持页面原实现，仅通过回调注入。
 */
import { Button, Space, Tag, Typography } from 'antd';
import { DeleteOutlined, EditOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import type { TFunction } from 'i18next';
// MODAL-01 / R92-F1：破坏性确认统一走 confirmDanger（内部经 utils/modal 的主题化实例）。
import { confirmDanger } from '../../utils/confirmDanger';
import type { AiProviderView } from '../../api/ai';
import { omitColumns, resizeColumns } from './tableColumns';

export function buildAiProviderColumns(
  t: TFunction,
  openEditor: (row: AiProviderView) => void,
  remove: (id: string) => void,
  compact = false,
): ColumnsType<AiProviderView> {
  const columns: ColumnsType<AiProviderView> = [
    {
      title: t('aiProviders.col.id'),
      dataIndex: 'id',
      key: 'id',
      width: 150,
      render: (id: string, row) => (
        <Space size={4} wrap>
          {row.label ? <Typography.Text strong>{row.label}</Typography.Text> : null}
          <Typography.Text code>{id}</Typography.Text>
          {row.legacy ? <Tag color="default">{t('aiProviders.legacy')}</Tag> : null}
        </Space>
      ),
    },
    { title: t('aiProviders.col.model'), dataIndex: 'model', key: 'model', width: 160 },
    { title: 'baseUrl', dataIndex: 'baseUrl', key: 'baseUrl', ellipsis: true },
    {
      title: t('aiProviders.col.video'),
      dataIndex: 'supportsVideo',
      key: 'supportsVideo',
      width: 108,
      render: (v: boolean) => (
        <Tag color={v ? 'green' : 'default'}>
          {v ? t('aiProviders.videoYes') : t('aiProviders.videoNo')}
        </Tag>
      ),
    },
    {
      title: t('aiProviders.col.key'),
      dataIndex: 'hasApiKey',
      key: 'hasApiKey',
      width: 108,
      render: (v: boolean) => (
        <Tag color={v ? 'blue' : 'orange'}>
          {v ? t('aiProviders.keyConfigured') : t('aiProviders.keyMissing')}
        </Tag>
      ),
    },
    {
      title: t('aiProviders.col.status'),
      dataIndex: 'enabled',
      key: 'enabled',
      width: 108,
      render: (v: boolean) => (v ? t('aiProviders.enabled') : t('aiProviders.disabled')),
    },
    {
      title: t('aiProviders.col.actions'),
      key: 'actions',
      width: 150,
      render: (_v, row) => (
        <Space size={4}>
          <Button size="small" icon={<EditOutlined aria-hidden />} onClick={() => openEditor(row)}>
            {t('aiProviders.edit')}
          </Button>
          <Button
            size="small"
            danger
            icon={<DeleteOutlined aria-hidden />}
            onClick={() => {
              void confirmDanger({
                title: t('aiProviders.deleteConfirm', { id: row.id }),
                noDefaultButton: true,
              }).then((confirmed) => {
                if (confirmed) remove(row.id);
              });
            }}
          >
            {t('aiProviders.delete')}
          </Button>
        </Space>
      ),
    },
  ];
  if (!compact) return columns;
  // AR-389-01：1024/820 收掉「模型 / 支持视频」两列（页面仍可在编辑弹窗里改），
  // 其余列收紧但保留标识、baseUrl、密钥状态、启停状态与操作入口。
  return resizeColumns(omitColumns(columns, ['model', 'supportsVideo']), {
    id: 140,
    baseUrl: 150,
    hasApiKey: 100,
    enabled: 100,
    actions: 140,
  });
}
