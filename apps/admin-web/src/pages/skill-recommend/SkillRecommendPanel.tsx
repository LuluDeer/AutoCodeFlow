/**
 * 团队技能推荐 / 已装技能升级提醒面板。
 *
 * 上半区：同项目成员的高评分 / 高收藏 / 在装而本人未装的技能推荐；
 * 下半区：本人已安装但落后于已发布版本的技能列表，以及手动触发升级提醒扫描。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Button, Card, Empty, List, Space, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';

import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  checkUpgrades,
  listRecommendations,
  listUpgrades,
  type CheckUpgradesResult,
  type RecommendationItem,
  type UpgradeItem,
} from './api';

/** 面板可选 props：`compact` 紧凑模式，无必填 props。 */
export interface SkillRecommendPanelProps {
  compact?: boolean;
}

/** 技能大厅真实路由（见 `src/router.tsx`：`skill-hub`）。 */
const SKILL_HUB_PATH = '/skill-hub';

function ReasonTag({ code }: { code: RecommendationItem['reasonCode'] }) {
  const { t } = useTranslation();
  return <Tag color="blue">{t(`skillRecommend.reason.${code}`)}</Tag>;
}

export function SkillRecommendPanel({ compact = false }: SkillRecommendPanelProps) {
  const { t } = useTranslation();
  const [recommendations, setRecommendations] = useState<RecommendationItem[]>([]);
  const [upgrades, setUpgrades] = useState<UpgradeItem[]>([]);
  const [loadingRecs, setLoadingRecs] = useState(true);
  const [loadingUpgrades, setLoadingUpgrades] = useState(true);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<CheckUpgradesResult | null>(null);

  useEffect(() => {
    let mounted = true;
    setLoadingRecs(true);
    listRecommendations({ page: 1, pageSize: 20 })
      .then((res) => {
        if (mounted) setRecommendations(res.data);
      })
      .catch((err: unknown) => {
        if (mounted) showApiError(err);
      })
      .finally(() => {
        if (mounted) setLoadingRecs(false);
      });

    setLoadingUpgrades(true);
    listUpgrades()
      .then((rows) => {
        if (mounted) setUpgrades(rows);
      })
      .catch((err: unknown) => {
        if (mounted) showApiError(err);
      })
      .finally(() => {
        if (mounted) setLoadingUpgrades(false);
      });

    return () => {
      mounted = false;
    };
  }, []);

  async function onCheckUpgrades(): Promise<void> {
    setChecking(true);
    try {
      const result = await checkUpgrades();
      setCheckResult(result);
      message.success(
        t('skillRecommend.checkDone', { checked: result.checked, notified: result.notified }),
      );
    } catch (err: unknown) {
      showApiError(err);
    } finally {
      setChecking(false);
    }
  }

  return (
    <Space orientation="vertical" size={compact ? 12 : 16} style={{ width: '100%' }}>
      <Card
        title={t('skillRecommend.recommendationTitle')}
        size={compact ? 'small' : undefined}
        loading={loadingRecs}
        data-testid="skill-recommend-panel"
      >
        {recommendations.length === 0 ? (
          <Empty description={t('skillRecommend.recommendationEmpty')} />
        ) : (
          <List
            dataSource={recommendations}
            rowKey={(item) => item.id}
            renderItem={(item) => (
              <List.Item data-testid={`skill-recommend-item-${item.key}`}>
                <List.Item.Meta
                  title={
                    <Space wrap>
                      <Typography.Text strong>{item.label}</Typography.Text>
                      <ReasonTag code={item.reasonCode} />
                    </Space>
                  }
                  description={
                    <Space wrap size="small">
                      <span>
                        {t('skillRecommend.rating', {
                          avg: item.ratingAvg != null ? item.ratingAvg.toFixed(1) : '—',
                          count: item.reviewCount,
                        })}
                      </span>
                      <span>
                        {t('skillRecommend.teamInstalls', { count: item.teamInstallCount })}
                      </span>
                      <span>
                        {t('skillRecommend.teamFavorites', { count: item.teamFavoriteCount })}
                      </span>
                    </Space>
                  }
                />
                <Link to={SKILL_HUB_PATH} data-testid={`skill-recommend-link-${item.key}`}>
                  {t('skillRecommend.goToHub')}
                </Link>
              </List.Item>
            )}
          />
        )}
      </Card>

      <Card
        title={t('skillRecommend.upgradeTitle')}
        size={compact ? 'small' : undefined}
        loading={loadingUpgrades}
        extra={
          <Button
            icon={<ReloadOutlined />}
            loading={checking}
            onClick={onCheckUpgrades}
            data-testid="skill-recommend-check"
          >
            {t('skillRecommend.checkUpgrades')}
          </Button>
        }
      >
        {checkResult ? (
          <div data-testid="skill-recommend-check-result">
            {t('skillRecommend.checkDone', {
              checked: checkResult.checked,
              notified: checkResult.notified,
            })}
          </div>
        ) : null}

        {upgrades.length === 0 ? (
          <Empty description={t('skillRecommend.upgradeEmpty')} />
        ) : (
          <List
            dataSource={upgrades}
            rowKey={(item) => item.capabilityId}
            renderItem={(item) => (
              <List.Item data-testid={`skill-recommend-upgrade-${item.capabilityKey}`}>
                <List.Item.Meta
                  title={<Typography.Text strong>{item.label}</Typography.Text>}
                  description={
                    <Space wrap size="small">
                      <Tag>{t('skillRecommend.currentVersion', { version: item.installedVersion })}</Tag>
                      <span>→</span>
                      <Tag color="green">
                        {t('skillRecommend.latestVersion', { version: item.latestVersion })}
                      </Tag>
                    </Space>
                  }
                />
                <Link to={SKILL_HUB_PATH}>{t('skillRecommend.goToHub')}</Link>
              </List.Item>
            )}
          />
        )}
      </Card>
    </Space>
  );
}

export default SkillRecommendPanel;
