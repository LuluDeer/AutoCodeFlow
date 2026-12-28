import { Popover, Button, Typography, Space } from 'antd';
import { SettingOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

const { Text } = Typography;

/**
 * 游标分页语义透明化：不再是开发者开关，而是可发现的说明弹层。
 * 当前能力保留（capability 仍在），默认文案清晰解释「上一页/下一页 + 无页码跳转」。
 * 需要排障/兼容旧 OFFSET 行为时，可在弹层内显式切换。
 */
export default function PagingModePopover({
  stablePaging,
  onChange,
}: {
  stablePaging: boolean;
  onChange: (next: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Popover
      trigger="click"
      placement="top"
      content={
        <Space orientation="vertical" size={8} style={{ maxWidth: 'min(320px, 100vw - 48px)' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('execs.stablePaging.hint')}
          </Text>
          <Space size={8} wrap>
            <Button
              size="small"
              type={stablePaging ? 'primary' : 'default'}
              onClick={() => { if (!stablePaging) onChange(true); }}
              disabled={stablePaging}
            >
              {t('execs.stablePaging')}
            </Button>
            <Button
              size="small"
              type={stablePaging ? 'default' : 'primary'}
              onClick={() => { if (stablePaging) onChange(false); }}
              disabled={!stablePaging}
            >
              {t('columns.reset')}
            </Button>
          </Space>
        </Space>
      }
    >
      <Button type={stablePaging ? 'primary' : 'text'} size="small" icon={<SettingOutlined aria-hidden />} aria-pressed={stablePaging} aria-label={t('execs.stablePaging.aria')}>
        {t('execs.stablePaging')}
      </Button>
    </Popover>
  );
}
