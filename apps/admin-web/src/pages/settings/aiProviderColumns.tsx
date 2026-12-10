/**
 * 设置 · AI 提供方表格列定义（从 AiProvidersSettings 外提）。
 *
 * 页面已入体量基线；列内的状态 Tag、编辑/删除动作保持页面原实现，仅通过回调注入。
 */
import { Button, Space, Tag, Typography } from 'antd';
import { DeleteOutlined, EditOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import type { TFunction } from 'i18next';
// MODAL-01：命令式 Modal.* 必须从 utils/modal 取（App 上下文的主题化实例）。
// antd 静态 Modal.confirm 渲染在 React 树外，不消费 ConfigProvider 的 theme——
// 暗色主题下确认框仍是白底（R282 真机实测 rgb(255,255,255)；主题化出口同期
// 实测 rgb(26,30,47)）。本列是设置区最后一个漏网的静态调用点。
import { Modal } from '../../utils/modal';
import type { AiProviderView } from '../../api/ai';

export function buildAiProviderColumns(
  t: TFunction,
  openEditor: (row: AiProviderView) => void,
  remove: (id: string) => void,
): ColumnsType<AiProviderView> {
  return [
    {
      title: t('aiProviders.col.id'),
      dataIndex: 'id',
      width: 150,
      render: (id: string, row) => (
        <Space size={4} wrap>
          {row.label ? <Typography.Text strong>{row.label}</Typography.Text> : null}
          <Typography.Text code>{id}</Typography.Text>
          {row.legacy ? <Tag color="default">{t('aiProviders.legacy')}</Tag> : null}
        </Space>
      ),
    },
    { title: t('aiProviders.col.model'), dataIndex: 'model', width: 160 },
    { title: 'baseUrl', dataIndex: 'baseUrl', ellipsis: true },
    {
      title: t('aiProviders.col.video'),
      dataIndex: 'supportsVideo',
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
      width: 108,
      render: (v: boolean) => (v ? t('aiProviders.enabled') : t('aiProviders.disabled')),
    },
    {
      title: t('aiProviders.col.actions'),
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
              Modal.confirm({
                title: t('aiProviders.deleteConfirm', { id: row.id }),
                okButtonProps: { danger: true },
                onOk: () => remove(row.id),
              });
            }}
          >
            {t('aiProviders.delete')}
          </Button>
        </Space>
      ),
    },
  ];
}
