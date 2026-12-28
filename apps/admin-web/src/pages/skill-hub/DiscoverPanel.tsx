/**
 * R40-S7：「发现技能」面板——筛选栏 + 卡片栅格 + 分页。
 *
 * 数据与写面都由父页面编排，本组件只负责展示与回调上抛。
 */
import { Alert, Button, Col, Row, Select, Space, Typography } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type {
  InstallationItem,
  ReviewSummary,
  SkillHubCapability,
} from './types';
import { SkillHubCard } from './SkillHubCard';
import { SkillHubPagination } from './SkillHubPagination';

const { Text } = Typography;

interface DiscoverPanelProps {
  rows: SkillHubCapability[];
  page: number;
  pageSize: number;
  total: number;
  error: boolean;
  kind: string;
  kindOptions: { value: string; label: string }[];
  onKindChange: (value: string) => void;
  onReset: () => void;
  favMap: Record<string, boolean>;
  summaryMap: Record<string, ReviewSummary>;
  installMap: Record<string, InstallationItem>;
  installingKey?: string;
  onToggleFavorite: (cap: SkillHubCapability) => void;
  onInstall: (cap: SkillHubCapability) => void;
  onOpen: (cap: SkillHubCapability) => void;
  onPageChange: (page: number, pageSize: number) => void;
}

export function DiscoverPanel({
  rows,
  page,
  pageSize,
  total,
  error,
  kind,
  kindOptions,
  onKindChange,
  onReset,
  favMap,
  summaryMap,
  installMap,
  installingKey,
  onToggleFavorite,
  onInstall,
  onOpen,
  onPageChange,
}: DiscoverPanelProps) {
  const { t } = useTranslation();

  return (
    <>
      <div
        className="sys-form-row"
        style={{ marginBottom: 16, flexWrap: 'wrap' }}
      >
        <Space size={8} wrap>
          <Select
            allowClear
            value={kind || undefined}
            placeholder={t('skillHub.filter.kind')}
            options={kindOptions}
            onChange={(value) => onKindChange(value ?? '')}
            style={{ width: 160 }}
            data-testid="skill-hub-kind"
          />
          <Button onClick={onReset}>{t('skillHub.filter.reset')}</Button>
        </Space>
        <Space size={8} style={{ marginLeft: 'auto' }}>
          <SearchOutlined />
          <Text type="secondary">{t('skillHub.filter.searchHint')}</Text>
        </Space>
      </div>

      {error ? (
        <Alert
          type="error"
          showIcon
          title={t('skillHub.loadFailed')}
          style={{ marginBottom: 16 }}
        />
      ) : null}

      <Row gutter={[16, 16]}>
        {rows.map((cap) => (
          <Col xs={24} sm={12} lg={8} xl={6} key={cap.id}>
            <SkillHubCard
              cap={cap}
              favored={!!favMap[cap.key]}
              summary={summaryMap[cap.key]}
              installRow={installMap[cap.key]}
              installing={installingKey === cap.key}
              onToggleFavorite={onToggleFavorite}
              onInstall={onInstall}
              onOpen={onOpen}
            />
          </Col>
        ))}
      </Row>

      {rows.length > 0 ? (
        <SkillHubPagination
          current={page}
          pageSize={pageSize}
          total={total}
          onChange={onPageChange}
        />
      ) : null}
    </>
  );
}
