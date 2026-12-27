// ALLOW: Wave 44–58 功能与测试集中本文件（TemplateListSidebar@L54 函数体 302 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Empty,
  Input,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  CheckCircleOutlined,
  FilterOutlined,
  SearchOutlined,
  StopOutlined,
} from '@ant-design/icons';
import type {
  NotificationTemplateChannel,
  NotificationTemplateView,
} from '../../api/notificationTemplates';
import {
  channelTagColor,
  eventCategoryTagColor,
  type EventListRow,
} from './helpers';
import { useNotificationTemplatesLocale } from './locale';

const { Text } = Typography;

export interface TemplateListSidebarProps {
  rows: readonly EventListRow[];
  allItems: readonly NotificationTemplateView[];
  channels: readonly NotificationTemplateChannel[];
  selectedEventType: string;
  selectedChannel: NotificationTemplateChannel;
  dirtyEventKey: string | null;
  onSelectChannel: (channel: NotificationTemplateChannel) => void;
  onSelectEvent: (eventType: string) => void;
}

export default function TemplateListSidebar({
  rows,
  allItems,
  channels,
  selectedEventType,
  selectedChannel,
  dirtyEventKey,
  onSelectChannel,
  onSelectEvent,
}: TemplateListSidebarProps) {
  const { token } = theme.useToken();
  const {
    text,
    channelLabel,
    eventLabel,
    eventCategoryLabel,
  } = useNotificationTemplatesLocale();

  const [keyword, setKeyword] = useState('');
  const [onlyCustomized, setOnlyCustomized] = useState(false);

  // Count how many saved custom templates exist per channel for quick visibility.
  const customCountByChannel = useMemo(() => {
    const counts = new Map<NotificationTemplateChannel, number>();
    for (const ch of channels) counts.set(ch, 0);
    for (const item of allItems) {
      if (item.source === 'custom') {
        counts.set(item.channel, (counts.get(item.channel) ?? 0) + 1);
      }
    }
    return counts;
  }, [allItems, channels]);

  const filteredRows = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return rows.filter((row) => {
      if (onlyCustomized && !row.resolved.hasExactCustom) {
        return false;
      }
      if (!q) return true;
      const zhLabel = row.catalog?.label?.toLowerCase() ?? '';
      const enLabel = row.catalog?.labelEn?.toLowerCase() ?? '';
      const desc = row.catalog?.description?.toLowerCase() ?? '';
      const descEn = row.catalog?.descriptionEn?.toLowerCase() ?? '';
      return (
        row.eventType.toLowerCase().includes(q) ||
        zhLabel.includes(q) ||
        enLabel.includes(q) ||
        desc.includes(q) ||
        descEn.includes(q)
      );
    });
  }, [rows, keyword, onlyCustomized]);

  const coreRows = useMemo(
    () => filteredRows.filter((row) => row.isCore),
    [filteredRows],
  );
  const extendedRows = useMemo(
    () => filteredRows.filter((row) => !row.isCore),
    [filteredRows],
  );

  const renderEventCard = (row: EventListRow) => {
    const isSelected = row.eventType === selectedEventType;
    const { hasExactCustom, effectiveTemplate, isInherited } = row.resolved;
    const isEnabled = effectiveTemplate ? effectiveTemplate.enabled : true;
    const itemKey = `${row.eventType}::${selectedChannel}`;
    const isDirtyHere = dirtyEventKey === itemKey;

    return (
      <button
        key={row.eventType}
        type="button"
        data-testid={`nt-event-item-${row.eventType}`}
        aria-pressed={isSelected}
        onClick={() => onSelectEvent(row.eventType)}
        className={`acf-nt-event-item${isSelected ? ' is-selected' : ''}`}
        style={{
          border: `1px solid ${isSelected ? token.colorPrimary : token.colorBorderSecondary}`,
          background: isSelected ? token.colorPrimaryBg : token.colorBgContainer,
          borderRadius: token.borderRadius,
        }}
      >
        <div className="acf-nt-event-item-top">
          <div className="acf-nt-event-title-wrap">
            <span
              className="acf-nt-event-name"
              style={{ color: isSelected ? token.colorPrimaryText : token.colorTextHeading }}
            >
              {eventLabel(row.eventType, row.catalog)}
            </span>
            {isDirtyHere && (
              <Badge
                status="warning"
                text={
                  <Text type="warning" style={{ fontSize: 11 }}>
                    {text('unsavedChanges')}
                  </Text>
                }
              />
            )}
          </div>
          <Tag
            color={eventCategoryTagColor(row.eventType)}
            style={{ margin: 0, fontSize: 11, lineHeight: '18px' }}
          >
            {eventCategoryLabel(row.eventType)}
          </Tag>
        </div>

        <div className="acf-nt-event-code" style={{ color: token.colorTextTertiary }}>
          <code>{row.eventType}</code>
        </div>

        <div className="acf-nt-event-badges">
          <Space size={4} wrap>
            {hasExactCustom ? (
              <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>
                {text('statusCustom')}
              </Tag>
            ) : (
              <Tooltip
                title={
                  isInherited
                    ? text('inheritedBannerDesc', { channel: channelLabel(selectedChannel) })
                    : text('builtinBannerDesc')
                }
              >
                <Tag style={{ margin: 0, fontSize: 11 }}>
                  {text('statusBuiltin')}
                </Tag>
              </Tooltip>
            )}

            <Tag
              color={isEnabled ? 'success' : 'default'}
              icon={isEnabled ? <CheckCircleOutlined /> : <StopOutlined />}
              style={{ margin: 0, fontSize: 11 }}
            >
              {isEnabled ? text('statusEnabled') : text('statusDisabled')}
            </Tag>
          </Space>
        </div>

        {row.customChannels.length > 0 && (
          <div className="acf-nt-event-overrides">
            <Text type="secondary" style={{ fontSize: 11 }}>
              {text('overridesCount', { count: row.customChannels.length })}:
            </Text>
            <Space size={3} wrap style={{ marginTop: 2 }}>
              {row.customChannels.map((ch) => (
                <Tag
                  key={ch}
                  color={channelTagColor(ch)}
                  style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}
                >
                  {channelLabel(ch)}
                </Tag>
              ))}
            </Space>
          </div>
        )}
      </button>
    );
  };

  return (
    <Card
      size="small"
      className="acf-nt-sidebar-card"
      data-testid="nt-sidebar"
      title={
        <Space size={6}>
          <FilterOutlined style={{ color: token.colorPrimary }} />
          <span>{text('sidebarTitle')}</span>
        </Space>
      }
      extra={
        <Text type="secondary" style={{ fontSize: 12 }}>
          {filteredRows.length}/{rows.length}
        </Text>
      }
      styles={{ body: { padding: 12 } }}
    >
      {/* Channel Filter Chips */}
      <div className="acf-nt-channel-filter" data-testid="nt-channel-filter">
        <Text
          type="secondary"
          style={{ fontSize: 12, display: 'block', marginBottom: 6 }}
        >
          {text('channelFilterLabel')}
        </Text>
        <div className="acf-nt-channel-chips">
          {channels.map((ch) => {
            const active = ch === selectedChannel;
            const customCount = customCountByChannel.get(ch) ?? 0;
            return (
              <button
                key={ch}
                type="button"
                data-testid={`nt-channel-chip-${ch}`}
                aria-pressed={active}
                onClick={() => onSelectChannel(ch)}
                className={`acf-nt-channel-chip${active ? ' is-active' : ''}`}
                style={{
                  border: `1px solid ${active ? token.colorPrimary : token.colorBorder}`,
                  background: active ? token.colorPrimary : token.colorBgContainer,
                  color: active ? token.colorTextLightSolid : token.colorText,
                  borderRadius: token.borderRadiusSM,
                }}
              >
                <span>{channelLabel(ch)}</span>
                {customCount > 0 && (
                  <span
                    className="acf-nt-channel-chip-count"
                    style={{
                      background: active
                        ? 'rgba(255,255,255,0.22)'
                        : token.colorFillSecondary,
                      color: active ? token.colorTextLightSolid : token.colorTextSecondary,
                    }}
                  >
                    {customCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Search & Customized-only filter */}
      <div className="acf-nt-search-row">
        <Input
          allowClear
          size="small"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          prefix={<SearchOutlined style={{ color: token.colorTextQuaternary }} />}
          placeholder={text('searchPlaceholder')}
          data-testid="nt-event-search"
        />
        <div className="acf-nt-toggle-row">
          <Text type="secondary" style={{ fontSize: 12 }}>
            {text('onlyCustomized')}
          </Text>
          <Switch
            size="small"
            checked={onlyCustomized}
            onChange={setOnlyCustomized}
            data-testid="nt-only-customized-switch"
          />
        </div>
      </div>

      {/* Event List */}
      <div className="acf-nt-event-list" role="listbox" aria-label={text('sidebarTitle')}>
        {filteredRows.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={text('noMatchingEvents')}
            style={{ marginBlock: 24 }}
          >
            <Button
              size="small"
              onClick={() => {
                setKeyword('');
                setOnlyCustomized(false);
              }}
            >
              {text('resetFilter')}
            </Button>
          </Empty>
        ) : (
          <>
            {coreRows.length > 0 && (
              <div className="acf-nt-event-group">
                <Text
                  type="secondary"
                  className="acf-nt-event-group-label"
                  style={{ fontSize: 11 }}
                >
                  {text('coreEventsGroup')} ({coreRows.length})
                </Text>
                <div className="acf-nt-event-group-items">
                  {coreRows.map(renderEventCard)}
                </div>
              </div>
            )}

            {extendedRows.length > 0 && (
              <div className="acf-nt-event-group" style={{ marginTop: 12 }}>
                <Text
                  type="secondary"
                  className="acf-nt-event-group-label"
                  style={{ fontSize: 11 }}
                >
                  {text('extendedEventsGroup')} ({extendedRows.length})
                </Text>
                <div className="acf-nt-event-group-items">
                  {extendedRows.map(renderEventCard)}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
